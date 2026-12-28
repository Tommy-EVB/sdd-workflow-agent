'use strict';
// ============================================================================
// 模块二 · SRS 分析模块 · 双子协作编排
// ----------------------------------------------------------------------------
// PM + 架构师 两个 agent 顺序协作，产出完整 SRS 文档群。
// 顺序：PM 先（产品视角）→ 架构师再（系统设计视角，消费 PM 结果）。
// 这是刻意设计的串行依赖：架构师需要 PM 划定的功能范围作为边界。
//
// 不变量：
//   - PM 绝不改写用户原话（只做需求翻译与规格化）
//   - 架构师绝不编造参数（未知 → openQuestions）
//   - 两者都只读消费 NeedsSpec，不产生业务副作用
//
// 输出：srsResult = {
//   srsId, projectId, version,
//   pm: { userStories, functionalRequirements, acceptanceCriteria, scopeIn, scopeOut, openQuestions },
//   arch: { architectureDecision, architectureReason, modules, dataEntities, interfaces,
//           techConstraints, nonFunctional, risks, openQuestions },
//   files: [{ path, content, kind }],   // SRS 文档群
//   degraded: boolean,
// }
// ============================================================================
const crypto = require('crypto');
const pm = require('./pm');
const arch = require('./architect');

// 把 SRS 结果序列化成文件群（docs/srs/*.md）
function toFiles(srs, needsSpec) {
  const p = srs.pm || {};
  const a = srs.arch || {};
  const files = [];

  // 1. SRS 总览（软件需求规格说明）
  const overview = [
    `# 软件需求规格说明（SRS）`,
    ``,
    `> 项目：${needsSpec.projectTitle || '(未命名)'}`,
    `> 版本：v${srs.version} · 由 PM + 架构师 双子 agent 生成`,
    `> 需求输入集：${needsSpec.id || '(无)'}`,
    ``,
    `## 1. 概述`,
    ``,
    `- **交付形式**：${needsSpec.deliverForm || '(未定)'}`,
    `- **产品名**：${(needsSpec.profileDraft && needsSpec.profileDraft.productName) || '(未定)'}`,
    `- **复杂度刻度**：${(needsSpec.gear || 0).toFixed(2)}`,
    `- **架构决策**：${a.architectureDecision || '(待定)'} — ${a.architectureReason || ''}`,
    ``,
    `## 2. 范围`,
    ``,
    `### 2.1 范围内（In）`,
    ``,
    ...(p.scopeIn || []).map(s => `- ${s}`),
    ``,
    `### 2.2 范围外（Out / 本次不做）`,
    ``,
    ...(p.scopeOut || []).map(s => `- ${s}`),
    ``,
    `## 3. 用户故事`,
    ``,
    ...(p.userStories || []).map(u => `- **${u.id}** 作为 ${u.as}，我想要 ${u.want}，以便 ${u.so}（${u.priority}）`),
    ``,
    `## 4. 功能需求`,
    ``,
    ...(p.functionalRequirements || []).map(f => `- **${f.id}** ${f.title}：${f.description}`),
    ``,
    `## 5. 验收准则`,
    ``,
    ...(p.acceptanceCriteria || []).map(ac => `- **${ac.id}** [${ac.frId}] 给定 ${ac.given}，当 ${ac.when}，则 ${ac.then}`),
    ``,
    `## 6. 模块与边界`,
    ``,
    ...(a.modules || []).map(m => `- **${m.id}** ${m.name}：${m.responsibility}（边界：${m.boundary || '未定'}）`),
    ``,
    `## 7. 数据实体`,
    ``,
    ...(a.dataEntities || []).length
      ? (a.dataEntities || []).map(e => `- **${e.id}** ${e.name}：${(e.fields || []).join('、')}`)
      : ['（暂无明确数据实体）'],
    ``,
    `## 8. 外部接口`,
    ``,
    ...(a.interfaces || []).length
      ? (a.interfaces || []).map(i => `- **${i.id}** ${i.name}（${i.direction} · ${i.protocol} · ${i.partner}）`)
      : ['（无外部接口）'],
    ``,
    `## 9. 非功能需求`,
    ``,
    ...(a.nonFunctional || []).length
      ? (a.nonFunctional || []).map(nf => `- **${nf.id}** [${nf.category}] ${nf.requirement}（${nf.measurable}）`)
      : ['（暂无明确非功能需求）'],
    ``,
    `## 10. 风险`,
    ``,
    ...(a.risks || []).length
      ? (a.risks || []).map(r => `- **${r.id}** [${r.severity}] ${r.description} → ${r.mitigation || '（待定）'}`)
      : ['（暂无明确风险）'],
    ``,
    `## 11. 待决问题（Open Questions）`,
    ``,
    ...(p.openQuestions || []).concat(a.openQuestions || []).map(q => `- ${q}`),
    ``,
  ].join('\n');
  files.push({ path: 'docs/srs/README.md', content: overview, kind: 'srs' });

  return files;
}

// 主入口：双子协作编排
// config 由路由按 agentKey 解析传入；pm/arch 共用 config（同一 strong 档，带主备 failover）
async function orchestrate({ needsSpec, project, config, db, userId }) {
  const projectId = project ? project.id : needsSpec.projectId;

  // 1. PM 视角（先）
  const pmResult = await pm.pmAnalyze({ needsSpec, config, db, projectId, userId });

  // 2. 架构师视角（消费 PM 结果）
  const archResult = await arch.archAnalyze({ needsSpec, pmResult, config, db, projectId, userId });

  const srs = {
    srsId: crypto.randomUUID(),
    projectId,
    version: 1,
    pm: pmResult,
    arch: archResult,
    degraded: !!(pmResult.degraded || archResult.degraded),
    createdAt: new Date().toISOString(),
  };
  srs.files = toFiles(srs, needsSpec);
  return srs;
}

module.exports = { orchestrate, toFiles };
