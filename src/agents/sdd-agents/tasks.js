'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 · 规划官 agent（tasks）
// ----------------------------------------------------------------------------
// 职责：基于前面三个 agent 的产出（AGENTS.md / proposal.md / design.md），产出
//       「任务拆解」specs/tasks.md，把需求转化为可执行的开发任务清单。
//
// 边界：
//   - 消费前三份文件的内容（但只关心结构化信息：功能需求 / 模块 / 接口 / 验收准则）
//   - 不做需求提案（proposal.md）、不做技术设计（design.md）
//   - 任务必须可勾选（- [ ] checkbox），每条有阶段归属 + 依赖关系
//   - 输出严格遵循文件路径白名单
//
// 输入：srs（PM + 架构师）
// 输出：files = [{ path: 'specs/tasks.md', content, agent: 'tasks' }]
// ============================================================================
const { callStructured } = require('../../core/llm');

function compactAll(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  return [
    `## 功能需求（${(pm.functionalRequirements || []).length} 条）`,
    ...(pm.functionalRequirements || []).map(f => `- **${f.id}** ${f.title}（溯源：${f.sourceItemId || '无'}）`),
    ``,
    `## 模块边界（${(arch.modules || []).length} 个）`,
    ...(arch.modules || []).map(m => `- **${m.id}** ${m.name}：${m.responsibility}`),
    ``,
    `## 验收准则（${(pm.acceptanceCriteria || []).length} 条）`,
    ...(pm.acceptanceCriteria || []).map(a => `- **${a.id}** [${a.frId}] then ${a.then}`),
    ``,
    `## 架构决策：${arch.architectureDecision || 'monolith'}`,
    `## 外部接口：${(arch.interfaces || []).length} 个`,
    ...(arch.interfaces || []).map(i => `  - ${i.id}: ${i.name}（${i.direction}/${i.protocol}）`),
    ``,
    `## 非功能需求（${(arch.nonFunctional || []).length} 条）`,
    ...(arch.nonFunctional || []).map(nf => `- **${nf.id}** ${nf.requirement}`),
  ].join('\n');
}

async function tasksGenerate({ srs, config, db, projectId, userId }) {
  const allText = compactAll(srs);
  const schema = {
    version: 'v1',
    required: ['files'],
    props: { files: { type: 'array' } },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const messages = [
    {
      role: 'system',
      content: `你是 Spec-Driven Development 的规划官。基于下面的需求与架构信息，产出 specs/tasks.md。

**格式**：
\`\`\`markdown
# 任务拆解 · <产品名>

> 按阶段执行，每条任务可勾选（- [ ] 未完成 / - [x] 已完成）。

## 阶段 1 · 基础设施（Foundation）
- [ ] 初始化项目结构（目录 / 依赖 / 配置）
- [ ] 设置数据库 / 存储层（表 / schema）
- [ ] 实现鉴权与用户管理（如需要）
- [ ] 搭建 HTTP 服务骨架 + 错误处理中间件

## 阶段 2 · 核心功能（Core）
- [ ] **FR-1** <功能 1 标题>
  - 依赖：<阶段 1 完成>
  - 验收：AC-1 / AC-2
- [ ] **FR-2** <功能 2 标题>
  - 依赖：<FR-1 完成>
  - 验收：AC-3

## 阶段 3 · 集成与外部接口（Integration）
- [ ] 对接 <外部服务 1>（I-1：<接口名>）
- [ ] 对接 <外部服务 2>（I-2：<接口名>）
- [ ] 实现 <模块间通信 / 状态同步>

## 阶段 4 · 优化与非功能（Polish）
- [ ] 实现 NF-1：<非功能需求 1>
- [ ] 实现 NF-2：<非功能需求 2>
- [ ] 性能测试 + 压力测试
- [ ] 安全审计（输入校验 / XSS / SQL 注入）

## 阶段 5 · 测试与交付（Testing & Delivery）
- [ ] 单元测试（覆盖率 ≥ 80%）
- [ ] 集成测试（关键路径）
- [ ] 用户验收测试（UAT）
- [ ] 编写部署文档 + 运维手册

## 依赖关系图
\`\`\`
阶段 1 → 阶段 2 → 阶段 3 → 阶段 4 → 阶段 5
              ↓
         （FR-1 → FR-2 → ...）
\`\`\`

## 风险与缓解
- **R-1** <高风险任务> → <缓解措施>
- **R-2** <中风险任务> → <缓解措施>
\`\`\`

**硬约束**：
- 每条任务必须是可执行的动作（不是「了解 X」而是「实现 X」）。
- 每条任务有明确的阶段归属（1~5）。
- 功能需求（FR）必须逐条出现在任务里，验收准则（AC）标注在对应任务下。
- 依赖关系必须清晰（哪些任务必须先完成）。
- 禁止输出「市场已验证」类表述。
- 只输出 JSON：{"files":[{"path":"specs/tasks.md","content":"..."}]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `项目：${srs.projectTitle || '(未命名)'}
架构决策：${srs.arch?.architectureDecision || 'monolith'}

需求与架构概要：
${allText}

请按上述约束输出 specs/tasks.md JSON。`,
    },
  ];

  try {
    const { data, trace } = await callStructured(
      { config, messages, schema, tag: 'sdd_tasks', projectId, userId }, db
    );
    const files = (data.files || []).map(f => ({
      path: f.path, content: f.content, agent: 'tasks', traceId: trace.id,
    }));
    return { files };
  } catch (e) {
    return tasksFallback(srs);
  }
}

// 降级：静态兜底
function tasksFallback(srs) {
  const pm = srs.pm || {};
  const arch = srs.arch || {};
  const frs = (pm.functionalRequirements || []).map(f =>
    `- [ ] **${f.id}** ${f.title}\n  - 验收：${(pm.acceptanceCriteria || []).filter(a => a.frId === f.id).map(a => a.id).join(' / ') || '(待定)'}`
  ).join('\n');
  const interfaces = (arch.interfaces || []).map(i =>
    `- [ ] 对接 ${i.name}（${i.id}：${i.direction}/${i.protocol}）`
  ).join('\n') || '- [ ] （无外部接口）';
  const nf = (arch.nonFunctional || []).map(n =>
    `- [ ] 实现 ${n.id}：${n.requirement}`
  ).join('\n') || '- [ ] （暂无非功能需求）';
  const risks = (arch.risks || []).map(r =>
    `- **${r.id}** [${r.severity}] ${r.description} → ${r.mitigation || '(待定)'}`
  ).join('\n') || '- 待识别';

  const content = `# 任务拆解 · ${srs.projectTitle || '项目'}

> 按阶段执行，每条任务可勾选（- [ ] 未完成 / - [x] 已完成）。

## 阶段 1 · 基础设施（Foundation）
- [ ] 初始化项目结构（目录 / 依赖 / 配置）
- [ ] 设置数据库 / 存储层
- [ ] 实现鉴权与用户管理（如需要）
- [ ] 搭建 HTTP 服务骨架 + 错误处理中间件

## 阶段 2 · 核心功能（Core）
${frs || '- [ ] （暂无功能需求）'}

## 阶段 3 · 集成与外部接口（Integration）
${interfaces}

## 阶段 4 · 优化与非功能（Polish）
${nf}

## 阶段 5 · 测试与交付（Testing & Delivery）
- [ ] 单元测试（覆盖率 ≥ 80%）
- [ ] 集成测试（关键路径）
- [ ] 用户验收测试（UAT）
- [ ] 编写部署文档 + 运维手册

## 依赖关系
\`\`\`
阶段 1 → 阶段 2 → 阶段 3 → 阶段 4 → 阶段 5
\`\`\`

## 风险与缓解
${risks}
`;

  return {
    files: [
      { path: 'specs/tasks.md', content, agent: 'tasks', degraded: true },
    ],
  };
}

module.exports = { tasksGenerate, tasksFallback, compactAll };
