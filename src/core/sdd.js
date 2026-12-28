'use strict';
// 前后对比确认（§1.7）+ 基石冲刺 + 阶段1 SDD 生成（Task 6、7）。
// DiffRecord：baseline_v1 vs ClarifyResult 逐维度对比，每条变化带证据，无证据 AI 改写标红。
const crypto = require('crypto');
const { callStructured } = require('./llm');

// ---- 对比维度（对齐 proposal 下游契约）----
const DIMENSIONS = [
  { key: '痛点', field: 'chiefComplaint', type: 'text' },
  { key: '目标判据', field: 'motive.successMetric', type: 'metric' },
  { key: '范围In', field: 'reviewOfSystems.input', type: 'text' },
  { key: '范围Out', field: 'reviewOfSystems.constraints', type: 'text' },
  { key: '用户与场景', field: 'reviewOfSystems.actors', type: 'array' },
  { key: '验收标准', field: 'acceptanceDraft', type: 'array' },
];

// 从 cr 取嵌套字段
function getField(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

// 生成 DiffRecord（baseline=首次输入原文，target=当前病历）
function buildDiff(baselineText, cr) {
  const items = [];
  for (const d of DIMENSIONS) {
    const val = getField(cr, d.field);
    let finalText = Array.isArray(val) ? val.join('；') : (typeof val === 'string' ? val : JSON.stringify(val || ''));
    finalText = (finalText || '').trim();

    let changeType = 'unchanged';
    let evidence = { kind: 'baseline', ref: 'initial_input_v1', quote: baselineText };
    let changedBy = 'user_stated';

    if (!finalText) {
      // 病历里没有 → 视为 AI 未补全，标红待确认
      changeType = 'added';
      evidence = null; // 无证据
      changedBy = 'ai_suggestion';
    } else if (d.key === '目标判据' && cr.motive && cr.motive.successMetric && cr.motive.successMetric.expression) {
      // 判据细化：从病历的 successMetric 提取
      changeType = 'clarified';
      evidence = { kind: 'qa', ref: 'round_metric', quote: cr.motive.successMetric.expression };
      changedBy = 'derived';
    }

    items.push({
      dimension: d.key,
      changeType,
      initialText: baselineText,
      finalText: finalText || '（待补充）',
      evidence,
      changedBy,
      verdict: 'pending', // pending | keep_new | revert | edited
      verdictText: '',
      decidedAt: null,
    });
  }
  return {
    diffId: crypto.randomUUID(),
    baseline: 'initial_input_v1',
    target: 'clarifyResult_current',
    items,
    unchangedCount: items.filter(i => i.changeType === 'unchanged').length,
    allConfirmed: false,
  };
}

// 用户裁决后更新 diff
function applyVerdicts(diff, verdicts) {
  for (const v of verdicts) {
    const item = diff.items.find(i => i.dimension === v.dimension);
    if (!item) continue;
    item.verdict = v.verdict; // keep_new | revert | edited
    item.verdictText = v.verdictText || '';
    item.decidedAt = new Date().toISOString();
  }
  diff.allConfirmed = diff.items.every(i => i.verdict !== 'pending');
  return diff;
}

// ---- 基石冲刺（§1.6 病历 + 知识库 → 假设/实验 + disclaimer）----
async function generateSprint(project, cr, config, db, userId) {
  const schema = {
    version: 'v1',
    required: ['foundingHypothesis', 'basics', 'assumptions', 'experiments', 'disclaimer'],
    props: {
      foundingHypothesis: { type: 'string' },
      basics: { type: 'object' },
      assumptions: { type: 'array' },
      experiments: { type: 'array' },
      disclaimer: { type: 'string', const: '本结论由模型结构化整理，不构成市场需求实证。' },
    },
    banned: ['marketValidated', 'hasRealDemand', '已验证市场需求', '真实市场需求'],
  };
  const brief = [
    `项目类型：${project.type}`,
    `主诉：${cr.chiefComplaint}`,
    `动机类型：${cr.motive.type}`,
    `成功判据：${cr.motive.successMetric.expression || '（未定）'}`,
    `现状替代：${cr.history.currentWorkaround || '（未答）'}`,
    `已确认事实：${cr.assertions.map(a => `${a.predicate}=${a.value}`).join(', ') || '（无）'}`,
  ].join('\n');

  const messages = [
    {
      role: 'system',
      content: `你是精益立项助手。基于下面的需求病历，产出一份「创始假设 + 验证实验」结构化结论。
硬性约束：
1. foundingHypothesis 必须一句说清：谁 + 什么问题 + 差异化 + 路径。
2. assumptions 每条含 {id, claim, evidenceStatus:"unevidenced", relatedExperimentId}。
3. experiments 每条含 {id, method, audience, successCriteria, stopCondition}。
4. disclaimer 必须是固定值：本结论由模型结构化整理，不构成市场需求实证。
5. 禁止输出任何「市场需求已验证 / hasRealDemand / marketValidated」类表述。
只输出 JSON，不要任何其它文字。`,
    },
    { role: 'user', content: brief },
  ];

  const { data, trace } = await callStructured(
    { config, messages, schema, tag: 'sprint', projectId: project.id, userId }, db
  );
  return {
    id: crypto.randomUUID(),
    projectId: project.id,
    version: 1,
    ...data,
    userDecision: 'pending', // 仅用户可写
    decidedBy: null,
    decidedAt: null,
    traceId: trace.id,
  };
}

// Pivot 增量 diff：v_n vs v_n+1
function pivotDiff(prev, next) {
  return {
    from: prev.version, to: next.version,
    changed: [
      prev.foundingHypothesis !== next.foundingHypothesis ? 'foundingHypothesis' : null,
      JSON.stringify(prev.assumptions) !== JSON.stringify(next.assumptions) ? 'assumptions' : null,
      JSON.stringify(prev.experiments) !== JSON.stringify(next.experiments) ? 'experiments' : null,
    ].filter(Boolean),
  };
}

// ---- 阶段1 SDD 生成（AGENTS.md + specs/proposal.md）----
async function generateStage1(project, cr, sprint, config, db, userId) {
  const brief = [
    `项目标题：${project.title}`,
    `类型：${project.type}`,
    `主诉：${cr.chiefComplaint}`,
    `成功判据：${cr.motive.successMetric.expression || '（未定）'}`,
    `现状替代方案：${cr.history.currentWorkaround || '（未答）'}`,
    `触发场景：${cr.history.trigger || '（未答）'}`,
    `输入：${cr.reviewOfSystems.input || '（未答）'}`,
    `输出：${cr.reviewOfSystems.output || '（未答）'}`,
    `协作人：${(cr.reviewOfSystems.actors || []).join('、') || '仅自己'}`,
    `隐私：${cr.reviewOfSystems.privacy || '（未答）'}`,
    sprint ? `创始假设：${sprint.foundingHypothesis}` : '（自用项目，无冲刺）',
    `验证实验：${sprint ? sprint.experiments.map(e => `${e.method}（${e.successCriteria}）`).join('；') : ''}`,
  ].join('\n');

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 立项助手。基于需求病历，产出阶段1 两份文件：
1. AGENTS.md：给编码 agent（扣子/Cursor/Trae）读的指令，含「项目一句话 / 要做什么 / 不做什么 / 用户与场景 / 成功标准 / 工作方式 / 技术偏好」。
2. specs/proposal.md：需求说明书，含「背景 Why / 目标 What / 范围 In / 范围 Out / 用户与场景 / 验收标准(A1-A4 可测试) / 风险与未知 / Open Questions / 非目标」。
硬约束：
- 验收标准每条必须可测试（给定/当/则 结构），不许「我觉得有用」。
- 「不做什么」必须明确，范围 Out 至少 3 条。
- 禁止把「我觉得有用」写成「市场已验证」。
- 不要生成 design.md / tasks.md 正文，不要编造执行日志。
- 中文输出。
只输出 JSON：{"files":[{"path":"AGENTS.md","content":"..."},{"path":"specs/proposal.md","content":"..."}]}`,
    },
    { role: 'user', content: brief },
  ];

  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const { data, trace } = await callStructured(
    { config, messages, schema, tag: 'stage1', projectId: project.id, userId }, db
  );

  // path 白名单校验（阶段1 只允许这些文件）
  const ALLOWED = ['AGENTS.md', 'specs/proposal.md', 'specs/README.md'];
  const files = (data.files || [])
    .filter(f => ALLOWED.includes(f.path))
    .map(f => ({ path: f.path, content: f.content, confirmed: false, generatedAt: new Date().toISOString() }));

  return {
    id: crypto.randomUUID(),
    projectId: project.id,
    stage: 1,
    files,
    generatedBy: { provider: config.source, modelId: config.model, promptVersion: 'v1' },
    stage1ConfirmedBy: null,
    executeLogMode: 'template_only',
    traceId: trace.id,
  };
}

// 导出为 zip 内容（返回文件数组，由路由打包）
function artifactFiles(artifact) {
  return artifact.files.map(f => ({ path: f.path, content: f.content }));
}

module.exports = {
  DIMENSIONS, buildDiff, applyVerdicts,
  generateSprint, pivotDiff,
  generateStage1, artifactFiles,
};
