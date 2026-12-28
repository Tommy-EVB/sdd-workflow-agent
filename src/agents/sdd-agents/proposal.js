'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 提案官 agent（proposal）
// ----------------------------------------------------------------------------
// 职责：基于 SRS 的 PM 结果，产出「需求提案」specs/proposal.md。
//
// 边界：
//   - 只读消费 SRS.pm（PM 视角），不修改它
//   - 不做系统设计（design.md 是设计官的活）
//   - 输出严格遵循文件路径白名单
//
// 输入：srs（含 pm）
// 输出：files = [{ path: 'specs/proposal.md', content, agent: 'proposal' }]
// ============================================================================
const { callStructured } = require('../../core/llm');

// 压缩 PM 结果（提案官只关心需求侧，不关心架构）
function compactPm(pm) {
  return [
    `用户故事（${(pm.userStories || []).length} 条）：`,
    ...(pm.userStories || []).map(u => `  - [${u.priority}] **${u.id}** 作为 ${u.as}，我想要 ${u.want}，以便 ${u.so}`),
    ``,
    `功能需求（${(pm.functionalRequirements || []).length} 条）：`,
    ...(pm.functionalRequirements || []).map(f => `  - **${f.id}** ${f.title}：${f.description}（溯源：${f.sourceItemId || '无'}）`),
    ``,
    `验收准则（${(pm.acceptanceCriteria || []).length} 条）：`,
    ...(pm.acceptanceCriteria || []).map(a => `  - **${a.id}** [${a.frId}] given ${a.given} when ${a.when} then ${a.then}`),
    ``,
    `范围 In：${(pm.scopeIn || []).map(s => `- ${s}`).join('\n') || '(未定)'}`,
    `范围 Out：${(pm.scopeOut || []).map(s => `- ${s}`).join('\n') || '(未定)'}`,
    ``,
    `待决问题：${(pm.openQuestions || []).map(q => `- ${q}`).join('\n') || '(无)'}`,
  ].join('\n');
}

async function proposalGenerate({ srs, config, db, projectId, userId }) {
  const pmText = compactPm(srs.pm || {});
  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand', '已验证市场需求'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的提案官。基于下面的 PM 需求分析，产出 specs/proposal.md。

**格式**：
\`\`\`markdown
# 需求提案 · <产品名>

## 1. 背景（Why）
<为什么做这个，用户当前痛点>

## 2. 目标（What）
<做什么，达成什么效果>

## 3. 范围
### 3.1 范围内（In）
- <功能 1>
- <功能 2>

### 3.2 范围外（Out / 本次不做）
- <范围外 1>
- <范围外 2>
- <范围外 3>

## 4. 用户与场景
<谁在什么场景用>

## 5. 功能需求
### FR-1: <标题>
<描述>（溯源：<sourceItemId>）

### FR-2: <标题>
<描述>

## 6. 用户故事
### US-1 [P0]
作为 <角色>，我想要 <功能>，以便 <价值>

### US-2 [P1]
...

## 7. 验收准则
### AC-1 [FR-1]
- **给定** <前置条件>
- **当** <操作>
- **则** <预期结果>

### AC-2 [FR-1]
...

## 8. 风险与未知
- <风险 1>（严重度：<low/medium/high>）
- <风险 2>

## 9. Open Questions
- <待决问题 1>
- <待决问题 2>

## 10. 非目标
- <明确不做的事情 1>
- <明确不做的事情 2>
\`\`\`

**硬约束**：
- 验收准则必须可测试（given/when/then 结构），不许「我觉得有用」。
- 范围 Out 至少 3 条。
- 禁止把「我觉得有用」写成「市场已验证 / hasRealDemand / marketValidated」。
- 只输出 JSON：{"files":[{"path":"specs/proposal.md","content":"..."}]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目：${srs.projectTitle || '(未命名)'}
交付形式：${srs.deliverForm || '(未定)'}

PM 需求分析：
${pmText}

请按上述约束输出 specs/proposal.md JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'sdd_proposal', projectId, userId }, db
    );
    const files = (data.files || []).map(f => ({
      path: f.path, content: f.content, agent: 'proposal', traceId: trace.id,
    }));
    return { files };
  } catch (e) {
    return proposalFallback(srs);
  }
}

// 降级：静态兜底
function proposalFallback(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  const inScope = (pm.scopeIn || []).map(s => `- ${s}`).join('\n') || '- 核心功能';
  const outScope = (pm.scopeOut || []).map(s => `- ${s}`).join('\n') || '- 不做超出明确范围的功能\n- 不做多用户协作\n- 不做移动端原生应用';

  const frs = (pm.functionalRequirements || []).map(f => `### ${f.id}: ${f.title}\n${f.description}（溯源：${f.sourceItemId || '无'}）\n`).join('\n');
  const uss = (pm.userStories || []).map(u => `### ${u.id} [${u.priority}]\n作为 ${u.as}，我想要 ${u.want}，以便 ${u.so}\n`).join('\n');
  const acs = (pm.acceptanceCriteria || []).map(a => `### ${a.id} [${a.frId}]\n- **给定** ${a.given}\n- **当** ${a.when}\n- **则** ${a.then}\n`).join('\n');

  const content = `# 需求提案 · ${srs.projectTitle || '项目'}

## 1. 背景（Why）
${(pm.userStories || []).slice(0, 1).map(u => u.so).join('') || '解决用户当前痛点'}

## 2. 目标（What）
${(pm.functionalRequirements || []).slice(0, 1).map(f => f.description).join('') || '构建核心功能'}

## 3. 范围
### 3.1 范围内（In）
${inScope}

### 3.2 范围外（Out / 本次不做）
${outScope}

## 4. 用户与场景
${(pm.userStories || []).slice(0, 1).map(u => u.as).join('') || '用户'} 在日常工作中使用

## 5. 功能需求
${frs}

## 6. 用户故事
${uss}

## 7. 验收准则
${acs}

## 8. 风险与未知
${(arch.risks || []).map(r => `- ${r.description}（${r.severity}）→ ${r.mitigation}`).join('\n') || '- 待识别'}

## 9. Open Questions
${(pm.openQuestions || []).concat(arch.openQuestions || []).map(q => `- ${q}`).join('\n') || '- 无'}

## 10. 非目标
- 不做超出明确范围的功能
- 不做多用户协作（除非明确要求）
- 不做移动端原生应用（除非明确要求）
`;

  return {
    files: [
      { path: 'specs/proposal.md', content, agent: 'proposal', degraded: true },
    ],
  };
}

module.exports = { proposalGenerate, proposalFallback, compactPm };
