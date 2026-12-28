'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 编排器（orchestrate）
// ----------------------------------------------------------------------------
// 职责：串行调度 5 个 agent，产出完整 SDD 文件群；并支持 delta（增量）+ archive（回写）。
//
// 生成流水线（串行，借鉴 OpenSpec proposal→specs→design→tasks 依赖关系）：
//   ① 文档官   doc       → AGENTS.md, specs/README.md
//   ② 提案官   proposal  → specs/proposal.md        （消费 pm）
//   ③ 契约官   contract  → specs/data-model.md, specs/api-spec.yaml （消费 arch+pm）
//   ④ 设计官   design    → specs/design.md          （消费 arch；引用 data-model/api-spec）
//   ⑤ 规划官   tasks     → specs/tasks.md           （消费前三份结构）
//
// 为什么这个顺序：
//   proposal 先定「做什么」，contract 把「数据/接口」钉成可校验契约，
//   design 才有依据做技术设计，tasks 最后拆解执行。
//
// 增量机制（借鉴 OpenSpec delta + archive）：
//   - buildDelta(...)：把「实现中发现的规范变更」构造成 ADDED/MODIFIED/REMOVED 增量
//   - applyDelta(...)：确认后把增量合并回主规范文件，spec 始终反映系统真实状态
//
// 不变量：
//   - 只读消费 SRS，不修改它；产出写入 p.sdd
//   - 文件路径白名单：只允许 8 个路径（含 verification.md 由 verify 单独产出）
//   - 每个 agent 失败走各自降级，整体链路不因单个 agent 断
// ============================================================================
const crypto = require('crypto');
const doc = require('./doc');
const proposal = require('./proposal');
const contract = require('./contract');
const design = require('./design');
const tasks = require('./tasks');

// 文件路径白名单（SDD 文件群 + 验收报告）
const ALLOWED_PATHS = [
  'AGENTS.md',
  'specs/README.md',
  'specs/proposal.md',
  'specs/data-model.md',
  'specs/api-spec.yaml',
  'specs/design.md',
  'specs/tasks.md',
  'verification.md',
];

function isAllowed(path) { return ALLOWED_PATHS.includes(path); }

// 文件群排序（按阅读顺序，前端展示/导出 zip 都用这个顺序）
const PATH_ORDER = Object.fromEntries(ALLOWED_PATHS.map((p, i) => [p, i]));
function sortFiles(files) {
  return files.slice().sort((a, b) => (PATH_ORDER[a.path] ?? 99) - (PATH_ORDER[b.path] ?? 99));
}

// 主入口：生成完整 SDD 文件群
// config 由路由按 agentKey='sdd_generation' 解析传入（strong 档，主备 failover）
async function orchestrate({ srs, project, config, db, userId }) {
  const projectId = project ? project.id : srs.projectId;
  const ctx = { srs, config, db, projectId, userId };

  // ① 文档官（AGENTS.md + README.md）
  const docRes = await doc.docGenerate(ctx);
  // ② 提案官（proposal.md）
  const propRes = await proposal.proposalGenerate(ctx);
  // ③ 契约官（data-model.md + api-spec.yaml）
  const contractRes = await contract.contractGenerate(ctx);
  // ④ 设计官（design.md）—— 此时可把已产出的 contract 文件喂给它增强一致性
  const designCtx = {
    ...ctx,
    contractFiles: contractRes.files,
  };
  const designRes = await design.designGenerate(designCtx);
  // ⑤ 规划官（tasks.md）—— 喂入 proposal + design + contract 的结构
  const tasksCtx = {
    ...ctx,
    proposalFiles: propRes.files,
    designFiles: designRes.files,
    contractFiles: contractRes.files,
  };
  const tasksRes = await tasks.tasksGenerate(tasksCtx);

  // 合并 + 白名单过滤 + 标记时间
  const all = [docRes, propRes, contractRes, designRes, tasksRes]
    .flatMap(r => r.files || [])
    .filter(f => f && f.path && isAllowed(f.path) && typeof f.content === 'string')
    .map(f => ({ ...f, generatedAt: new Date().toISOString(), confirmed: false }));

  const degraded = all.some(f => f.degraded);

  const sdd = {
    id: crypto.randomUUID(),
    projectId,
    version: 1,
    files: sortFiles(all),
    generatedBy: { source: config.source, modelId: config.model, promptVersion: 'v1' },
    sddConfirmedBy: null,
    sddConfirmedAt: null,
    // 规范增量历史（借鉴 OpenSpec：spec 是活文档）
    deltas: [],
    degraded,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return sdd;
}

// ---- 增量机制（边实现边补充规范）----

// 构造一条规范 delta
// op: 'ADDED' | 'MODIFIED' | 'REMOVED'
// body: { file: 'specs/design.md', section?: '## 3. 数据模型', content, reason, source }
//   - MODIFIED 必须带 section（定位被改的章节）+ fullNewContent（改后全文，OpenSpec 要求保留历史）
function buildDelta({ op, file, section, content, reason, source }) {
  if (!isAllowed(file)) {
    throw Object.assign(new Error('不允许修改该文件：' + file), { code: 'PATH_NOT_ALLOWED' });
  }
  if (!['ADDED', 'MODIFIED', 'REMOVED'].includes(op)) {
    throw Object.assign(new Error('无效 delta 操作：' + op), { code: 'BAD_DELTA_OP' });
  }
  if (op === 'MODIFIED' && !section) {
    throw Object.assign(new Error('MODIFIED 必须指定 section'), { code: 'SECTION_REQUIRED' });
  }
  return {
    id: crypto.randomUUID(),
    op, file, section: section || null,
    content: content || '',
    reason: reason || '',
    source: source || 'implementation', // implementation | review | user
    status: 'pending', // pending | applied
    createdAt: new Date().toISOString(),
  };
}

// 把已确认的 delta 应用到主规范文件内容（纯字符串合并，不调 LLM）
// 返回新的 files 数组（不修改入参）
function applyDelta(files, delta) {
  const idx = files.findIndex(f => f.path === delta.file);
  if (idx < 0) {
    // 文件不存在且是 ADDED → 新建
    if (delta.op === 'ADDED') {
      return files.concat({
        path: delta.file, content: delta.content, agent: 'delta',
        generatedAt: new Date().toISOString(), confirmed: true, deltaApplied: delta.id,
      });
    }
    return files;
  }
  const target = files[idx];
  let newContent = target.content;
  if (delta.op === 'MODIFIED' && delta.section) {
    // 章节级替换：找到该 section 到下一个同级/更高级标题之间的内容整体替换
    newContent = replaceSection(target.content, delta.section, delta.content);
  } else if (delta.op === 'ADDED') {
    // 追加到文末
    newContent = target.content.trimEnd() + '\n\n' + delta.content + '\n';
  } else if (delta.op === 'REMOVED' && delta.section) {
    newContent = removeSection(target.content, delta.section);
  }
  const next = files.slice();
  next[idx] = {
    ...target,
    content: newContent,
    updatedAt: new Date().toISOString(),
    deltaApplied: delta.id,
  };
  return next;
}

// 替换 markdown 章节：从 `## <section 标题>` 到下一个同级或更高级标题前
function replaceSection(md, section, newSectionContent) {
  const esc = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 匹配该标题（允许 ## / ### 等，按 section 前缀的 # 数量定级别）
  const levelMatch = section.match(/^#+/);
  const level = levelMatch ? levelMatch[0].length : 2;
  const re = new RegExp(`^${'#{' + level + ',' + '}'}\\s+`, 'm');
  const headingRe = new RegExp(`(^|\\n)(#+)\\s+${esc.replace(/^#+\s*/, '')}\\s*$`, 'i');
  const startMatch = md.match(headingRe);
  if (!startMatch) {
    // 没找到章节 → 追加
    return md.trimEnd() + '\n\n' + section + '\n' + newSectionContent + '\n';
  }
  const startIdx = startMatch.index + startMatch[1].length;
  // 从标题后找下一个同级或更高级标题
  const after = md.slice(startIdx);
  const nextHeadingRe = new RegExp(`\\n#{1,${level}}\\s+`, 'm');
  const nm = after.slice(section.length).match(nextHeadingRe);
  const endIdx = nm ? startIdx + section.length + nm.index + 1 : md.length;
  return md.slice(0, startIdx) + section + '\n' + newSectionContent + '\n' + md.slice(endIdx);
}

// 移除章节
function removeSection(md, section) {
  const levelMatch = section.match(/^#+/);
  const level = levelMatch ? levelMatch[0].length : 2;
  const headingRe = new RegExp(`(^|\\n)(#+)\\s+${section.replace(/^#+\s*/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
  const sm = md.match(headingRe);
  if (!sm) return md;
  const startIdx = sm.index + sm[1].length;
  const after = md.slice(startIdx);
  const nm = after.slice(section.length).match(new RegExp(`\\n#{1,${level}}\\s+`, 'm'));
  const endIdx = nm ? startIdx + section.length + nm.index + 1 : md.length;
  return md.slice(0, startIdx) + md.slice(endIdx);
}

module.exports = {
  orchestrate, buildDelta, applyDelta,
  ALLOWED_PATHS, isAllowed, sortFiles,
  replaceSection, removeSection, // 供测试
};
