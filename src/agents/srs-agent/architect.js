'use strict';
// ============================================================================
// 模块二 · SRS 分析模块 · 架构师 agent
// ----------------------------------------------------------------------------
// 职责：把 NeedsSpec + PM 分析结果，翻译成「系统设计视角」。
//       输出：数据实体 + 模块边界 + 接口/服务划分 + 技术约束 + 非功能需求。
//
// 边界：
//   - 只读消费 NeedsSpec + pmResult，不改写用户原话
//   - 不做产品需求（用户故事/验收准则）——那是 PM agent 的活
//   - 输出强 schema；对未知信息显式标 openQuestions，不编造参数
//
// 输入：needsSpec（模块一输出契约）、pmResult（PM 视角分析）
// 输出：archResult = {
//   architectureDecision: 'monolith' | 'modular_monolith' | 'microservices',
//   architectureReason: string,
//   modules: [{ id, name, responsibility, boundary }],
//   dataEntities: [{ id, name, fields, note }],
//   interfaces: [{ id, name, direction, protocol, partner }],
//   techConstraints: string[],
//   nonFunctional: [{ id, category, requirement, measurable }],
//   risks: [{ id, description, severity, mitigation }],
//   openQuestions: string[],
// }
// ============================================================================
const { callStructured } = require('../../core/llm');

function compactItems(needsSpec) {
  const items = (needsSpec.items || [])
    .filter(i => i.value && i.confirmedByUser !== false)
    .map(i => `- ${i.id}（${i.label || i.id}）：${i.value}`)
    .join('\n');
  return items || '（无已确认信息位）';
}

// 主入口：架构师视角分析
async function archAnalyze({ needsSpec, pmResult, config, db, projectId, userId }) {
  const itemsText = compactItems(needsSpec);
  const gear = needsSpec.gear || 0;

  const schema = {
    version: 'v1',
    required: ['architectureDecision', 'architectureReason', 'modules', 'dataEntities', 'interfaces', 'techConstraints', 'nonFunctional', 'risks', 'openQuestions'],
    props: {
      architectureDecision: { type: 'string' },
      architectureReason: { type: 'string' },
      modules: { type: 'array' },
      dataEntities: { type: 'array' },
      interfaces: { type: 'array' },
      techConstraints: { type: 'array' },
      nonFunctional: { type: 'array' },
      risks: { type: 'array' },
      openQuestions: { type: 'array' },
    },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是软件需求分析的架构师。基于「需求输入集」+「PM 产品视角分析」，产出系统设计视角。
硬性约束：
1. architectureDecision 从 monolith / modular_monolith / microservices 中选。
2. modules 覆盖核心功能模块，每条含 boundary（职责边界，与 PM 的 scopeIn 对齐）。
3. dataEntities 仅列出输入里明确或可推知的实体，不编造字段。
4. interfaces 仅列出外部依赖（如第三方 API、数据库、消息队列），无则留空数组。
5. techConstraints 从输入里的 constraint / deliverDetail 提取。
6. 对无法确定的信息，写入 openQuestions（如「最大回撤」「券商接口」），绝不编造参数。
7. 禁止输出「市场已验证」类表述。
只输出 JSON：{"architectureDecision":"monolith|modular_monolith|microservices","architectureReason":"...","modules":[{"id":"M-1","name":"...","responsibility":"...","boundary":"..."}],"dataEntities":[{"id":"E-1","name":"...","fields":["..."],"note":"..."}],"interfaces":[{"id":"I-1","name":"...","direction":"in|out","protocol":"http|mq|...","partner":"..."}],"techConstraints":["..."],"nonFunctional":[{"id":"NF-1","category":"performance|security|availability|scalability|compliance","requirement":"...","measurable":"..."}],"risks":[{"id":"R-1","description":"...","severity":"low|medium|high","mitigation":"..."}],"openQuestions":["..."]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目标题：${needsSpec.projectTitle || '(未命名)'}
交付形式：${needsSpec.deliverForm || '(未定)'}
复杂度刻度：${gear.toFixed(2)}（0~1，越大越复杂）

已确认需求信息位：
${itemsText}

PM 产品视角分析：
${JSON.stringify(pmResult, null, 2).slice(0, 4000)}

请按上述约束输出系统设计视角 JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'srs_arch', projectId, userId }, db
    );
    return { ...data, traceId: trace.id };
  } catch (e) {
    return archFallback(needsSpec, pmResult);
  }
}

// 降级：架构师视角静态兜底
function archFallback(needsSpec, pmResult) {
  const gear = needsSpec.gear || 0;
  const decision = gear >= 0.75 ? 'microservices' : (gear >= 0.45 ? 'modular_monolith' : 'monolith');
  return {
    architectureDecision: decision,
    architectureReason: `复杂度刻度 ${gear.toFixed(2)}，按${decision === 'monolith' ? '单体' : decision === 'modular_monolith' ? '模块化单体' : '微服务'}处理。`,
    modules: (pmResult && pmResult.functionalRequirements || []).map(f => ({
      id: 'M-' + (f.id || '1'),
      name: f.title,
      responsibility: f.description,
      boundary: f.sourceItemId || '',
    })),
    dataEntities: [],
    interfaces: [],
    techConstraints: [],
    nonFunctional: [],
    risks: [],
    openQuestions: [],
    degraded: true,
  };
}

module.exports = { archAnalyze, archFallback, compactItems };
