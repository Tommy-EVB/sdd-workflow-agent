'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 文档官 agent（doc）
// ----------------------------------------------------------------------------
// 职责：基于 SRS 的整体信息，产出「编码 agent 的总指令」和「文档群索引」。
//       输出：AGENTS.md（总指令）+ specs/README.md（文档群索引）
//
// 边界：
//   - 只读消费 SRS（模块二输出），不修改它
//   - 不做需求提案（proposal.md）—— 那是提案官的活
//   - 不做技术设计（design.md）—— 那是设计官的活
//   - 输出严格遵循文件路径白名单
//
// 输入：srs（模块二 SRS 对象，含 pm + arch）
// 输出：files = [
//   { path: 'AGENTS.md', content, agent: 'doc' },
//   { path: 'specs/README.md', content, agent: 'doc' },
// ]
// ============================================================================
const { callStructured } = require('../../core/llm');

// 压缩 SRS 上下文（文档官只关心顶层元信息 + PM 的用户故事/验收）
function compactSrs(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  return [
    `项目：${srs.projectTitle || '(未命名)'}`,
    `交付形式：${srs.deliverForm || '(未定)'}`,
    `架构决策：${arch.architectureDecision || '(未定)'} — ${arch.architectureReason || ''}`,
    `用户故事（${(pm.userStories || []).length} 条）：`,
    ...(pm.userStories || []).slice(0, 5).map(u => `  - [${u.priority}] ${u.as} → ${u.want} → ${u.so}`),
    `验收准则（${(pm.acceptanceCriteria || []).length} 条）：`,
    ...(pm.acceptanceCriteria || []).slice(0, 5).map(a => `  - ${a.id}: given ${a.given} when ${a.when} then ${a.then}`),
    `范围 In：${(pm.scopeIn || []).join('；') || '(未定)'}`,
    `范围 Out：${(pm.scopeOut || []).join('；') || '(未定)'}`,
  ].join('\n');
}

async function docGenerate({ srs, config, db, projectId, userId }) {
  const srsText = compactSrs(srs);
  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的文档官。基于下面的 SRS 需求，产出两份文件：

1. **AGENTS.md**（编码 agent 的总指令，给 Cursor/Trae/扣子 直接读）
   格式：
   \`\`\`markdown
   # AGENTS.md · <产品名>

   ## 项目一句话
   <一句话说清这是什么>

   ## 要做什么
   - <功能 1>
   - <功能 2>
   ...

   ## 不做什么
   - <范围外 1>
   - <范围外 2>
   - <范围外 3>

   ## 用户与场景
   <谁在什么场景用>

   ## 成功标准
   - <可测试的验收准则>

   ## 工作方式
   <代码风格/目录约定/技术约束>

   ## 技术偏好
   - <架构决策 / 技术栈约束>
   \`\`\`

2. **specs/README.md**（文档群索引）
   格式：
   \`\`\`markdown
   # 规格文档群

   ## 阅读顺序
   1. [AGENTS.md](../AGENTS.md) — 总指令
   2. [proposal.md](./proposal.md) — 需求提案
   3. [design.md](./design.md) — 技术设计
   4. [tasks.md](./tasks.md) — 任务拆解

   ## 当前状态
   - 版本：v1
   - 生成时间：<ISO 时间>
   - 复杂度：<gear 标签>
   \`\`\`

硬约束：
- AGENTS.md 必须让编码 agent 看完就知道「做什么/不做什么/怎么算成功」。
- 「不做什么」至少 3 条（范围 Out）。
- 禁止输出「市场已验证 / hasRealDemand」类表述。
- 只输出 JSON：{"files":[{"path":"AGENTS.md","content":"..."},{"path":"specs/README.md","content":"..."}]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `SRS 需求概要：
${srsText}

请按上述约束输出 AGENTS.md + specs/README.md JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'sdd_doc', projectId, userId }, db
    );
    const files = (data.files || []).map(f => ({
      path: f.path, content: f.content, agent: 'doc', traceId: trace.id,
    }));
    return { files };
  } catch (e) {
    return docFallback(srs);
  }
}

// 降级：静态兜底
function docFallback(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  const what = (pm.functionalRequirements || []).map(f => f.title).join(' / ') || '核心功能';
  const out = (pm.scopeOut || []).slice(0, 3).join('\n- ') || '- 不做超出明确范围的功能';
  const inScope = (pm.scopeIn || []).map(s => `- ${s}`).join('\n') || `- ${what}`;

  const userScenes = (pm.userStories || []).slice(0, 1).map(u => u.as + ' 使用 ' + u.want).join('') || '用户使用核心功能';
  const successItems = (pm.acceptanceCriteria || []).slice(0, 3).map(a => '- ' + a.id + ': ' + a.then).join('\n') || '- 核心流程跑通';

  const agentsMd = `# AGENTS.md · ${srs.projectTitle || '项目'}

## 项目一句话
${srs.deliverForm || '软件'}，核心是：${what}

## 要做什么
${inScope}

## 不做什么
- ${out}

## 用户与场景
${userScenes}

## 成功标准
${successItems}

## 工作方式
（待编码 agent 自定义）

## 技术偏好
架构：${arch.architectureDecision || 'monolith'}
`;

  const readmeMd = `# 规格文档群

## 阅读顺序
1. [AGENTS.md](../AGENTS.md) — 总指令
2. [proposal.md](./proposal.md) — 需求提案
3. [design.md](./design.md) — 技术设计
4. [tasks.md](./tasks.md) — 任务拆解

## 当前状态
- 版本：v1
- 复杂度：${srs.gearLabel || '未知'}
- 降级模式（LLM 不可用）
`;

  return {
    files: [
      { path: 'AGENTS.md', content: agentsMd, agent: 'doc', degraded: true },
      { path: 'specs/README.md', content: readmeMd, agent: 'doc', degraded: true },
    ],
  };
}

module.exports = { docGenerate, docFallback, compactSrs };
