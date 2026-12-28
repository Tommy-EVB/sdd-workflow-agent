# 提示词设计与模板变量说明

本目录是**运行时提示词的可审阅副本与设计说明**。实际提示词以内联模板字符串形式
写在 `src/agents/` 对应模块中（Node.js 项目无需 Jinja2 渲染器），此处按课程
`prompts/agents/<角色>/` 规范整理，便于查阅与核对。

## 1. 分档绑定（提示词工程的核心决策）

按「功能强度」分 4 档，而非按 Agent 逐个配 Key（避免槽位爆炸）：

| 档位 | 绑定 Agent | 说明 |
|---|---|---|
| `fast` | `intake_pairing` | 首输配对、结构化抽取 |
| `medium` | `intake_wording` | 自然追问与示例措辞 |
| `strong_1` | `srs_pm` / `srs_architect` / `sdd_generation` | 复杂推理；主备互换不降级 |
| `strong_2` | 上者 failover | 主不可用时互换 |

实现见 `src/core/secrets.js`（`PROFILE_TIERS`、`AGENTS`、`resolveLlmConfig`）。

## 2. 各角色提示词位置

| 角色 | 运行时文件 | 本目录副本 |
|---|---|---|
| 产品经理 PM | `src/agents/srs-agent/pm.js` | `agents/srs_pm/system.j2`、`task.j2` |
| 架构师 | `src/agents/srs-agent/architect.js` | `agents/srs_architect/system.j2` |
| 首输配对 | `src/agents/needs-intake/pair.js` | 说明见 `agents/needs_intake/README.md` |
| 定向追问 | `src/agents/needs-intake/turn.js` | 说明见 `agents/needs_intake/README.md` |
| SDD 五 agent | `src/agents/sdd-agents/{doc,proposal,contract,design,tasks}.js` | 各文件头部注释含硬性约束 |
| 三层验收 | `src/agents/sdd-agents/verify.js` | 文件头部注释含"绝不编造已通过"红线 |

## 3. 三条通用硬约束

1. **强 schema 输出**：每个 agent 都声明 JSON schema，模型网关
   `src/core/llm.js` 做 schema 校验重试环，失败则熔断降级。
2. **禁止编造**：PM 提示词明令禁止 `marketValidated` / `hasRealDemand`
   等表述；验收 agent 禁止在无实现摘要时输出"已通过"。
3. **可溯源**：功能需求必须带 `sourceItemId` 指回 NeedsSpec 条目；
   未知信息显式写入 `openQuestions`，不猜测参数。

## 4. 模板变量（以 PM 为例）

`projectTitle`、`productName`、`deliverForm`、`gear`、`itemsText`。
所有变量均来自 `NeedsSpec`，不引入外部假设。
