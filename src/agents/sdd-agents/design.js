'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 设计官 agent（design）
// ----------------------------------------------------------------------------
// 职责：基于 SRS 的架构师结果，产出「技术设计」specs/design.md。
//
// 边界：
//   - 只读消费 SRS.arch（架构师视角），不修改它
//   - 不做需求提案（proposal.md 是提案官的活）
//   - 不编造数据字段/接口（未知 → openQuestions）
//   - 输出严格遵循文件路径白名单
//
// 输入：srs（含 arch + pm 用于对齐模块边界）
// 输出：files = [{ path: 'specs/design.md', content, agent: 'design' }]
// ============================================================================
const { callStructured } = require('../../core/llm');

function compactArch(arch) {
  return [
    `架构决策：**${arch.architectureDecision || '(未定)'}**`,
    `架构理由：${arch.architectureReason || '(未说明)'}`,
    ``,
    `模块边界（${(arch.modules || []).length} 个）：`,
    ...(arch.modules || []).map(m => `  - **${m.id}** ${m.name}：${m.responsibility}（边界：${m.boundary || '未定'}）`),
    ``,
    `数据实体（${(arch.dataEntities || []).length} 个）：`,
    ...((arch.dataEntities || []).length
      ? (arch.dataEntities || []).map(e => `  - **${e.id}** ${e.name}：字段=[${(e.fields || []).join('、')}]${e.note ? '（' + e.note + '）' : ''}`)
      : ['  （暂无明确数据实体）']),
    ``,
    `外部接口（${(arch.interfaces || []).length} 个）：`,
    ...((arch.interfaces || []).length
      ? (arch.interfaces || []).map(i => `  - **${i.id}** ${i.name}（${i.direction} · ${i.protocol} · ${i.partner}）`)
      : ['  （无外部接口）']),
    ``,
    `技术约束：${(arch.techConstraints || []).map(t => `- ${t}`).join('\n') || '(未定)'}`,
    ``,
    `非功能需求（${(arch.nonFunctional || []).length} 条）：`,
    ...(arch.nonFunctional || []).map(nf => `  - **${nf.id}** [${nf.category}] ${nf.requirement}（${nf.measurable}）`),
    ``,
    `风险（${(arch.risks || []).length} 条）：`,
    ...(arch.risks || []).map(r => `  - **${r.id}** [${r.severity}] ${r.description} → ${r.mitigation || '(待定)'}`),
  ].join('\n');
}

async function designGenerate({ srs, config, db, projectId, userId }) {
  const archText = compactArch(srs.arch || {});
  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的设计官。基于下面的架构师系统设计，产出 specs/design.md。

**格式**：
\`\`\`markdown
# 技术设计 · <产品名>

## 1. 架构决策
- **决策**：<monolith / modular_monolith / microservices>
- **理由**：<为什么选这个>

## 2. 模块设计
### M-1: <模块名>
- **职责**：<负责什么>
- **边界**：<与哪些模块交互，边界在哪>

### M-2: <模块名>
...

## 3. 数据模型
### E-1: <实体名>
| 字段 | 类型 | 说明 |
|------|------|------|
| id | string | 主键 |
| <字段> | <类型> | <说明> |

### E-2: <实体名>
...

## 4. 外部接口
### I-1: <接口名>
- **方向**：in / out
- **协议**：http / mq / websocket
- **对接方**：<第三方/内部服务>

### I-2: <接口名>
...

## 5. 技术约束
- <约束 1：如「必须支持离线」「数据不上传」>
- <约束 2>

## 6. 非功能需求
### NF-1: 性能
- **要求**：<具体指标>
- **可测量**：<如何验证>

### NF-2: 安全
...

## 7. 关键流程
<核心业务流程的文字描述，如「用户提交表单 → 后端校验 → 写库 → 返回结果」>

## 8. 风险与缓解
- **R-1** [severity] <风险描述> → <缓解措施>

## 9. Open Questions
- <待决技术问题>
\`\`\`

**硬约束**：
- 数据实体字段仅列出 SRS 里明确或可推知的，不编造（未知 → openQuestions）。
- 模块边界必须与 PM 的 scopeIn 对齐（不超出需求范围）。
- 禁止输出「市场已验证」类表述。
- 只输出 JSON：{"files":[{"path":"specs/design.md","content":"..."}]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目：${srs.projectTitle || '(未命名)'}
交付形式：${srs.deliverForm || '(未定)'}

架构师系统设计：
${archText}

请按上述约束输出 specs/design.md JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'sdd_design', projectId, userId }, db
    );
    const files = (data.files || []).map(f => ({
      path: f.path, content: f.content, agent: 'design', traceId: trace.id,
    }));
    return { files };
  } catch (e) {
    return designFallback(srs);
  }
}

// 降级：静态兜底
function designFallback(srs) {
  const arch = srs.arch || {};
  const modules = (arch.modules || []).map(m =>
    `### ${m.id}: ${m.name}\n- **职责**：${m.responsibility}\n- **边界**：${m.boundary || '未定'}\n`
  ).join('\n');
  const entities = (arch.dataEntities || []).length
    ? (arch.dataEntities || []).map(e =>
        `### ${e.id}: ${e.name}\n| 字段 | 类型 | 说明 |\n|------|------|------|\n${(e.fields || []).map(f => `| ${f} | string | 待定 |`).join('\n')}\n`
      ).join('\n')
    : '（暂无明确数据实体）\n';
  const interfaces = (arch.interfaces || []).length
    ? (arch.interfaces || []).map(i =>
        `### ${i.id}: ${i.name}\n- **方向**：${i.direction}\n- **协议**：${i.protocol}\n- **对接方**：${i.partner}\n`
      ).join('\n')
    : '（无外部接口）\n';
  const nf = (arch.nonFunctional || []).map(n =>
    `### ${n.id}: ${n.category}\n- **要求**：${n.requirement}\n- **可测量**：${n.measurable}\n`
  ).join('\n');
  const risks = (arch.risks || []).map(r =>
    `- **${r.id}** [${r.severity}] ${r.description} → ${r.mitigation || '(待定)'}`
  ).join('\n') || '- 待识别';

  const content = `# 技术设计 · ${srs.projectTitle || '项目'}

## 1. 架构决策
- **决策**：${arch.architectureDecision || 'monolith'}
- **理由**：${arch.architectureReason || '复杂度刻度较低，单体架构足够'}

## 2. 模块设计
${modules || '（暂无模块拆分）\n'}

## 3. 数据模型
${entities}

## 4. 外部接口
${interfaces}

## 5. 技术约束
${(arch.techConstraints || []).map(t => `- ${t}`).join('\n') || '- 待补充（需用户明确）'}

## 6. 非功能需求
${nf || '（暂无非功能需求）\n'}

## 7. 关键流程
（待编码 agent 细化）

## 8. 风险与缓解
${risks}

## 9. Open Questions
${(arch.openQuestions || []).map(q => `- ${q}`).join('\n') || '- 无'}
`;

  return {
    files: [
      { path: 'specs/design.md', content, agent: 'design', degraded: true },
    ],
  };
}

module.exports = { designGenerate, designFallback, compactArch };
