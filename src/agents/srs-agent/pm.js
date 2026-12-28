'use strict';
// ============================================================================
// 模块二 · SRS 分析模块 · 产品经理 agent（PM）
// ----------------------------------------------------------------------------
// 职责：把需求输入模块产出的 NeedsSpec，翻译成「软件需求规格说明」的产品侧。
//       输出：用户故事 + 功能需求 + 验收准则（可测试）+ 范围与非目标。
//
// 边界：
//   - 只读消费 NeedsSpec（模块一输出契约），绝不改写用户原话
//   - 不做系统设计（数据实体/状态机/接口）——那是架构师 agent 的活
//   - 输出强 schema，禁止编造「市场已验证」类表述
//
// 输入：needsSpec（模块一输出契约）
// 输出：pmResult = {
//   userStories: [{ id, as, want, so, priority }],
//   functionalRequirements: [{ id, title, description, sourceItemId }],
//   acceptanceCriteria: [{ id, frId, given, when, then }],
//   scopeIn: string[],
//   scopeOut: string[],
//   openQuestions: string[],
// }
// ============================================================================
const { callStructured } = require('../../core/llm');

// 把 NeedsSpec 的 items 压成紧凑上下文（只取已确认项）
function compactItems(needsSpec) {
  const items = (needsSpec.items || [])
    .filter(i => i.value && i.confirmedByUser !== false)
    .map(i => `- ${i.id}（${i.label || i.id}）：${i.value}`)
    .join('\n');
  return items || '（无已确认信息位）';
}

// 主入口：PM 视角分析
async function pmAnalyze({ needsSpec, config, db, projectId, userId }) {
  const itemsText = compactItems(needsSpec);
  const gear = needsSpec.gear || 0;

  const schema = {
    version: 'v1',
    required: ['userStories', 'functionalRequirements', 'acceptanceCriteria', 'scopeIn', 'scopeOut', 'openQuestions'],
    props: {
      userStories: { type: 'array' },
      functionalRequirements: { type: 'array' },
      acceptanceCriteria: { type: 'array' },
      scopeIn: { type: 'array' },
      scopeOut: { type: 'array' },
      openQuestions: { type: 'array' },
    },
    banned: ['marketValidated', 'hasRealDemand', '已验证市场需求', '真实市场需求'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是软件需求分析的产品经理。基于下面的「需求输入集」（用户明确表达的信息位），产出一份产品视角的需求分析。
硬性约束：
1. 只使用输入里已有信息，不得凭空补充用户没说的功能或需求。
2. 每条功能需求必须能溯源到某个 sourceItemId（输入里的条目 id）。
3. 验收准则必须可测试（given/when/then 结构），不许「我觉得有用」。
4. scopeOut（范围外/不做）至少 3 条，明确边界。
5. 禁止输出「市场已验证 / hasRealDemand / marketValidated」类表述。
6. openQuestions 只列出真实存在的待决问题，不要编造。
只输出 JSON：{"userStories":[{"id":"US-1","as":"角色","want":"...","so":"...","priority":"P0|P1|P2"}],"functionalRequirements":[{"id":"FR-1","title":"...","description":"...","sourceItemId":"条目id"}],"acceptanceCriteria":[{"id":"AC-1","frId":"FR-1","given":"...","when":"...","then":"..."}],"scopeIn":["..."],"scopeOut":["..."],"openQuestions":["..."]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目标题：${needsSpec.projectTitle || '(未命名)'}
产品名：${(needsSpec.profileDraft && needsSpec.profileDraft.productName) || '(未定)'}
交付形式：${needsSpec.deliverForm || '(未定)'}
复杂度刻度：${gear.toFixed(2)}（0~1，越大越复杂）

已确认需求信息位：
${itemsText}

请按上述约束输出产品视角需求分析 JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'srs_pm', projectId, userId }, db
    );
    return { ...data, traceId: trace.id };
  } catch (e) {
    // 降级：结构化静态兜底（保证链路不因 LLM 失败而断）
    return pmFallback(needsSpec);
  }
}

// 降级：PM 视角静态兜底
function pmFallback(needsSpec) {
  const p = needsSpec.profileDraft || {};
  const what = p.what || '（未描述）';
  return {
    userStories: [
      { id: 'US-1', as: p.who || '用户', want: what, so: p.goal || '解决痛点', priority: 'P0' },
    ],
    functionalRequirements: [
      { id: 'FR-1', title: p.productName || '核心功能', description: what, sourceItemId: 'whatItDoes' },
    ],
    acceptanceCriteria: [
      { id: 'AC-1', frId: 'FR-1', given: '用户已登录', when: '使用核心功能', then: p.goal || '达到预期' },
    ],
    scopeIn: [what],
    scopeOut: p.notDo ? [p.notDo] : ['不做超出明确范围的功能'],
    openQuestions: [],
    degraded: true,
  };
}

module.exports = { pmAnalyze, pmFallback, compactItems };
