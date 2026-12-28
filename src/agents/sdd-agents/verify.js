'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 验证模块（verify）
// ----------------------------------------------------------------------------
// 职责：AI 编码完成后，对照规范做三层验收，产出 verification.md。
//   这是对标 OpenSpec /opsx:verify 的关键环节——规范不能只用来生成代码，
//   还要用来「验收代码是否真的符合规范」。规范是验收标准，不是一次性模板。
//
// 三层验证（用户拍板）：
//   L1 · 需求验收   —— 对照 specs/proposal.md：每条验收准则（AC）是否被实现覆盖
//   L2 · 契约测试   —— 对照 specs/api-spec.yaml：实际 API 是否符合接口契约
//   L3 · 架构审查   —— 对照 specs/design.md：实现是否遵循架构决策/模块边界
//
// 重要：验证不是 LLM「想象」代码，而是消费「编码 agent 提交的实现摘要 + 实际产物」，
//   逐条判定 PASS / FAIL / PARTIAL，FAIL 给出差距和修复建议。绝不编造「已通过」。
//
// 输入：
//   srs      —— 模块二产出（需求真相来源）
//   sdd      —— 模块三产出的规范文件群（proposal/design/api-spec/data-model）
//   impl     —— 编码侧回传的实现情况 { summary, endpoints[], entities[], modules[], notes[] }
//
// 输出：{ files: [{ path: 'verification.md', ... }], verdict: 'pass'|'fail'|'partial' }
// ============================================================================
const { callStructured } = require('../../core/llm');

// 从 SDD 文件群里抽出验证所需的规范
function pickSpecs(sdd) {
  const get = p => (sdd.files || []).find(f => f.path === p);
  return {
    proposal: (get('specs/proposal.md') || {}).content || '',
    design: (get('specs/design.md') || {}).content || '',
    apiSpec: (get('specs/api-spec.yaml') || {}).content || '',
    dataModel: (get('specs/data-model.md') || {}).content || '',
  };
}

// 压缩实现情况（编码侧回传）
function compactImpl(impl) {
  if (!impl) return '（编码侧未回传实现情况，无法做真实验收）';
  return [
    `## 实现摘要`,
    impl.summary || '(无)',
    ``,
    `## 实现的 API 端点（${(impl.endpoints || []).length}）`,
    ...(impl.endpoints || []).map(e => `- ${e.method || 'GET'} ${e.path}${e.note ? ' — ' + e.note : ''}`),
    ``,
    `## 实现的数据实体（${(impl.entities || []).length}）`,
    ...(impl.entities || []).map(e => `- **${e.name}**：字段=[${(e.fields || []).join('、')}]`),
    ``,
    `## 实现的模块（${(impl.modules || []).length}）`,
    ...(impl.modules || []).map(m => `- **${m.id || ''}** ${m.name}：${m.responsibility || ''}`),
    ``,
    `## 备注 / 已知缺口`,
    ...(impl.notes || []).map(n => `- ${n}`),
  ].join('\n');
}

// 三层验证 schema：每层产出检查项列表
const VERDICT_SCHEMA = {
  version: 'v1',
  required: ['layers', 'overall'],
  props: {
    layers: { type: 'array' },
    overall: { type: 'string' },
  },
  banned: ['marketValidated', '已验证市场需求'],
};

async function verifyGenerate({ srs, sdd, impl, config, db, projectId, userId }) {
  const specs = pickSpecs(sdd);
  const implText = compactImpl(impl);

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的验收官。AI 已经根据规范完成编码，现在请对照规范做三层验收，
产出一份 verification.md，并给出结构化判定。

## 三层验证（必须逐条判定，绝不编造「已通过」）
**L1 · 需求验收**（对照 specs/proposal.md）
  - 逐条检查每条验收准则（AC-x），判断：PASS（实现覆盖）/ FAIL（未实现）/ PARTIAL（部分实现）
  - 检查范围 Out 是否被误实现（超出范围）
**L2 · 契约测试**（对照 specs/api-spec.yaml）
  - 逐个端点检查：实现是否提供该端点、方法/路径/响应是否一致
  - 数据字段是否与 specs/data-model.md 一致
**L3 · 架构审查**（对照 specs/design.md）
  - 架构决策是否被遵循（如 monolith 就不该出现微服务拆分）
  - 模块边界是否与 design.md 一致
  - 非功能需求（NF）是否有对应实现措施

## 判定规则
- 每个检查项必须标 verdict: PASS | FAIL | PARTIAL
- FAIL/PARTIAL 必须给 gap（差距）+ fix（修复建议）
- overall = pass（全 PASS）| partial（有 PARTIAL）| fail（有 FAIL）
- 不确定/无法验证的，标 verdict: FAIL 且 gap 写明「无法从实现摘要确认」，绝不标 PASS
- 禁止输出「市场已验证」类表述

## 输出
只输出 JSON：
{
  "layers": [
    { "id":"L1", "name":"需求验收","specRef":"specs/proposal.md","checks":[{"ref":"AC-1","verdict":"PASS","note":"...","gap":"","fix":""}] },
    { "id":"L2","name":"契约测试","specRef":"specs/api-spec.yaml","checks":[...] },
    { "id":"L3","name":"架构审查","specRef":"specs/design.md","checks":[...] }
  ],
  "overall":"pass|partial|fail",
  "summary":"一句话总评"
}`,
    },
    {
      role: 'user',
      content: `# 规范文件（真相来源）

## specs/proposal.md（节选）
${specs.proposal.slice(0, 3000)}

## specs/design.md（节选）
${specs.design.slice(0, 2500)}

## specs/api-spec.yaml（节选）
${specs.apiSpec.slice(0, 2500)}

## specs/data-model.md（节选）
${specs.dataModel.slice(0, 2000)}

# 编码侧实现情况
${implText}

请逐条做三层验收，输出 JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema: VERDICT_SCHEMA, tag: 'sdd_verify', projectId, userId }, db
    );
    return { verdict: data, traceId: trace.id, degraded: false };
  } catch (e) {
    return { verdict: verifyFallback(srs, sdd, impl), traceId: null, degraded: true };
  }
}

// 把判定渲染成 verification.md
function renderVerificationMd(srs, verdict) {
  const layers = verdict.layers || [];
  const layerMd = layers.map(L => {
    const checks = (L.checks || []).map(c => {
      const v = c.verdict;
      const tag = v === 'PASS' ? '✅ PASS' : v === 'PARTIAL' ? '⚠️ PARTIAL' : '❌ FAIL';
      let line = `- ${tag} **${c.ref}** — ${c.note || ''}`;
      if (v !== 'PASS') {
        if (c.gap) line += `\n  - 差距：${c.gap}`;
        if (c.fix) line += `\n  - 修复建议：${c.fix}`;
      }
      return line;
    }).join('\n');
    return `## ${L.id} · ${L.name}\n> 规范来源：\`${L.specRef}\`\n\n${checks || '（无检查项）'}\n`;
  }).join('\n');

  const ov = verdict.overall;
  const badge = ov === 'pass' ? '✅ 全部通过' : ov === 'partial' ? '⚠️ 部分通过' : '❌ 存在失败';
  const counts = { pass: 0, partial: 0, fail: 0 };
  layers.forEach(L => (L.checks || []).forEach(c => { counts[(c.verdict || '').toLowerCase()]++; }));

  return `# 验收报告 · ${srs.projectTitle || '项目'}

> 总判定：**${badge}**（${ov}）
> 检查项：PASS ${counts.pass} · PARTIAL ${counts.partial} · FAIL ${counts.fail}
${verdict.degraded ? '> ⚠️ 本报告由降级路径生成（LLM 不可用），需人工复核。' : ''}

## 总评
${verdict.summary || '(无)'}

---

${layerMd}

## 下一步
- FAIL 项需修复后重新验证（可回到对应规范确认是否规范本身需调整——这正是「边实现边补充规范」）。
- 规范需要变更时，提交 delta（增量变更），确认后合并回主规范。
`;
}

// 降级：只做结构化占位，明确标注未真正验收
function verifyFallback(srs, sdd, impl) {
  const specs = pickSpecs(sdd);
  const checks = (srs.pm && srs.pm.acceptanceCriteria || []).map(a => ({
    ref: a.id, verdict: 'FAIL',
    note: '降级模式未做真实验收',
    gap: 'LLM 验收官不可用，无法判定实现是否覆盖此验收准则',
    fix: '配置强推理 LLM 后重新验证，或人工对照 specs/proposal.md 检查',
  }));
  return {
    layers: [
      { id: 'L1', name: '需求验收', specRef: 'specs/proposal.md', checks },
      { id: 'L2', name: '契约测试', specRef: 'specs/api-spec.yaml', checks: specs.apiSpec ? [{
        ref: 'api-spec', verdict: 'FAIL', note: '降级模式未做契约测试',
        gap: '无法从实现摘要自动比对 OpenAPI 契约', fix: '配置 LLM 后重跑，或用 swagger/契约测试工具人工校验',
      }] : [] },
      { id: 'L3', name: '架构审查', specRef: 'specs/design.md', checks: [{
        ref: 'architecture', verdict: 'FAIL', note: '降级模式未做架构审查',
        gap: '无法确认实现是否遵循架构决策', fix: '配置 LLM 后重跑，或人工对照 design.md 审查',
      }] },
    ],
    overall: 'fail',
    summary: '降级模式：未完成真实验收，所有项标记为待验证（FAIL）。需配置 LLM 或人工复核。',
    degraded: true,
  };
}

module.exports = { verifyGenerate, renderVerificationMd, verifyFallback, pickSpecs };
