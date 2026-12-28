# 需求输入模块提示词说明

本模块两个 agent 的提示词内联于代码，均为**结构化抽取**任务，
输出受 JSON schema 约束（由 `src/core/llm.js` 校验重试）：

| Agent | 文件 | 任务 | 档位 |
|---|---|---|---|
| 首输配对 | `src/agents/needs-intake/pair.js` | 把初始描述配到模板条目，输出 items 数组与证据 | `fast` |
| 措辞/追问 | `src/agents/needs-intake/turn.js` | 按 blockers 生成定向追问（非填空清单） | `medium` |

## 追问范式的转变（提示词工程要点）

旧范式："还缺哪条？"（按清单填空）；
新范式："这条哪里有缺陷？"（逐条审查 blockers）。
`turn.js` 的追问优先级：

```
conflict（矛盾裁决） > inferred_unconfirmed（"我从你的描述里推断 X 是 Y，符合你的本意吗"） > required_missing（"这部分具体是什么"）
```

每条 ask 带 `kind / itemId / target / question / hint / options`，
只对激活条目追问，blockers 清零即停（无轮次上限）。

## 降级路径

未配置模型密钥时，`pair.js` 走规则式正则抽取，`turn.js` 由代码生成
通用追问文本，流程不中断，可完整演示需求澄清闭环。
