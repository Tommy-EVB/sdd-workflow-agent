'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 契约官 agent（contract）
// ----------------------------------------------------------------------------
// 职责：基于 SRS 的数据实体 + 外部接口 + PM 功能需求，产出两份「机器可校验契约」：
//   - specs/data-model.md   数据模型（实体关系 + 字段表）
//   - specs/api-spec.yaml   接口契约（OpenAPI 3.0，机器可读，可跑契约测试）
//
// 设计要点（对标 OpenSpec「行为契约」思想）：
//   - api-spec.yaml 是给契约测试用的硬约束，不是给人看的散文
//   - data-model.md 是数据库 schema 的唯一真相来源
//   - 两者都必须能溯源到 SRS（不编造字段/端点）
//
// 边界：
//   - 只读消费 SRS（arch.dataEntities / arch.interfaces / pm.functionalRequirements）
//   - 不做技术设计（design.md 是设计官的活），但设计会引用本 agent 产出
//   - 未知字段/端点 → openQuestions，绝不编造
//   - 输出严格遵循文件路径白名单
//
// 输入：srs（含 arch + pm）
// 输出：files = [
//   { path: 'specs/data-model.md', content, agent: 'contract' },
//   { path: 'specs/api-spec.yaml', content, agent: 'contract' },
// ]
// ============================================================================
const { callStructured } = require('../../core/llm');

// 压缩 SRS 里和契约相关的信息
function compactContract(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  return [
    `## 数据实体（${(arch.dataEntities || []).length} 个）`,
    ...((arch.dataEntities || []).length
      ? (arch.dataEntities || []).map(e => `- **${e.id}** ${e.name}：字段=[${(e.fields || []).join('、')}]${e.note ? '（' + e.note + '）' : ''}`)
      : ['（暂无明确数据实体，需从功能需求推知）']),
    ``,
    `## 外部接口（${(arch.interfaces || []).length} 个）`,
    ...((arch.interfaces || []).length
      ? (arch.interfaces || []).map(i => `- **${i.id}** ${i.name}（方向：${i.direction} · 协议：${i.protocol} · 对接方：${i.partner}）`)
      : ['（无外部接口，需从功能需求推知内部 API）']),
    ``,
    `## 功能需求（${(pm.functionalRequirements || []).length} 条，用于推知 API 端点）`,
    ...(pm.functionalRequirements || []).map(f => `- **${f.id}** ${f.title}：${f.description}`),
    ``,
    `## 交付形式：${srs.deliverForm || '(未定)'}  架构：${arch.architectureDecision || 'monolith'}`,
    `## 待决问题：${(pm.openQuestions || []).concat(arch.openQuestions || []).join('；') || '(无)'}`,
  ].join('\n');
}

async function contractGenerate({ srs, config, db, projectId, userId }) {
  const contractText = compactContract(srs);
  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的契约官。基于下面的 SRS 需求，产出两份机器可校验契约。

## 文件 1：specs/data-model.md（数据模型）
\`\`\`markdown
# 数据模型 · <产品名>

## 实体关系（ER 概览）
<用文字或 mermaid erDiagram 描述实体间关系>

## 实体定义
### E-1: <实体名>
| 字段 | 类型 | 约束 | 说明 |
|------|------|------|------|
| id | string(uuid) | PK | 主键 |
| created_at | datetime | NOT NULL | 创建时间 |
| <字段> | <类型> | <约束> | <说明> |

### E-2: <实体名>
...

## 索引与约束
- <唯一约束 / 外键 / 复合索引>

## Open Questions
- <待定的字段/关系>
\`\`\`

## 文件 2：specs/api-spec.yaml（接口契约，OpenAPI 3.0）
必须可被 swagger/openapi 工具解析、可跑契约测试。
\`\`\`yaml
openapi: 3.0.0
info:
  title: <产品名> API
  version: 1.0.0
paths:
  /api/<资源>:
    get:
      summary: <列出资源>
      responses:
        '200': { description: OK, content: { application/json: { schema: ... } } }
        '401': { description: Unauthorized }
    post:
      summary: <创建资源>
      requestBody: { ... }
      responses:
        '201': { description: Created }
        '400': { description: Bad Request }
  /api/<资源>/{id}:
    get: ...
    put: ...
    delete: ...
components:
  schemas:
    <Resource>: { ... }
\`\`\`

**硬约束**：
1. data-model 字段仅列出 SRS 里明确或可推知的，不编造（未知 → openQuestions）。
2. api-spec.yaml 必须是合法 OpenAPI 3.0（paths/components 至少覆盖核心资源的 CRUD）。
3. 每个端点尽量关联到功能需求（用 summary 或 description 标注 FR-id）。
4. 只用 SRS 里已有的信息，未知参数写 placeholder 并进 openQuestions，不编造具体业务值。
5. 禁止输出「市场已验证」类表述。
6. 只输出 JSON：{"files":[{"path":"specs/data-model.md","content":"..."},{"path":"specs/api-spec.yaml","content":"..."}]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目：${srs.projectTitle || '(未命名)'}

SRS 契约相关信息：
${contractText}

请按上述约束输出 specs/data-model.md + specs/api-spec.yaml JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'sdd_contract', projectId, userId }, db
    );
    const files = (data.files || []).map(f => ({
      path: f.path, content: f.content, agent: 'contract', traceId: trace.id,
    }));
    return { files };
  } catch (e) {
    return contractFallback(srs);
  }
}

// 降级：静态兜底
function contractFallback(srs) {
  const arch = srs.arch || {};
  const pm = srs.pm || {};
  const ents = (arch.dataEntities || []).length
    ? (arch.dataEntities || []).map(e =>
        `### ${e.id}: ${e.name}\n| 字段 | 类型 | 约束 | 说明 |\n|------|------|------|------|\n| id | string(uuid) | PK | 主键 |\n${(e.fields || []).filter(f => f !== 'id').map(f => `| ${f} | string | 待定 | ${e.note || ''} |`).join('\n')}\n`
      ).join('\n')
    : '（暂无明确数据实体，需实现阶段补充）\n';
  const frs = (pm.functionalRequirements || []);
  const paths = frs.map(f => `  /api/${f.id.toLowerCase()}:
    get:
      summary: "${f.title}（${f.id}）"
      responses:
        '200': { description: OK }
        '401': { description: Unauthorized }`).join('\n') || '  /api/health:\n    get:\n      summary: 健康检查\n      responses:\n        \'200\': { description: OK }';

  const dataModel = `# 数据模型 · ${srs.projectTitle || '项目'}

## 实体关系（ER 概览）
（待实现阶段细化）

## 实体定义
${ents}

## 索引与约束
- 待补充

## Open Questions
- ${(pm.openQuestions || []).concat(arch.openQuestions || []).join('\n- ') || '无'}
`;

  const apiSpec = `openapi: 3.0.0
info:
  title: ${srs.projectTitle || 'Project'} API
  version: 1.0.0
  description: 由 sdd-studio 契约官生成（降级模式，需人工复核）
paths:
${paths}
components:
  schemas: {}
`;

  return {
    files: [
      { path: 'specs/data-model.md', content: dataModel, agent: 'contract', degraded: true },
      { path: 'specs/api-spec.yaml', content: apiSpec, agent: 'contract', degraded: true },
    ],
  };
}

module.exports = { contractGenerate, contractFallback, compactContract };
