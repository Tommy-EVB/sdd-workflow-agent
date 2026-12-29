# 旧版定向问诊模块（已停用）

> 本项目已取消问诊部分，改为**问卷模板驱动**的独立后端模块
> `src/agents/questionnaire/`。`/api/intake` 路由不再挂载，本目录文件仅供版本回溯。
> 现行提示词说明见 `prompts/agents/questionnaire/README.md`。

旧实现包含两个 agent（首输配对 `pair.js`、定向追问 `turn.js`），采用
「这条哪里有缺陷」的逐条审查范式，与现版「智能体比对问卷完整性、只问缺失题」
的范式不同。保留源码以便对照两次设计取舍，运行时不加载。
