# 面向软件立项的规范驱动开发（SDD）工作流智能体

国家开放大学《智能体基础》结课实验 · 实验 17（数字员工方向）

## 1. 功能与项目目录

把一句模糊的软件需求，经**多智能体协作**逐步收敛为可验证的规范文档群：
需求输入（NeedsSpec）→ SRS 分析（PM + 架构师）→ SDD 生成（五 agent）
→ 增量维护（delta）→ 三层验收（L1 需求 / L2 契约 / L3 架构）。

```
.
├── README.md                  # 本文件
├── package.json               # 依赖清单（Node.js 等价 requirements.txt）
├── config.yaml.example        # 配置样例（4 档 LLM 分档 + Agent 绑定）
├── .gitignore
├── src/
│   ├── web/index.js           # 主服务入口（Express 单端口）
│   ├── core/                  # db / secrets / llm / agent / state / interview / sdd
│   └── agents/
│       ├── questionnaire/     # 模块一：立项问卷（模板 CRUD / 完整性检查智能体 / NeedsSpec 组装）
│       ├── needs-intake/      # 旧版定向问诊实现（已停用，仅供版本回溯）
│       ├── srs-agent/         # 模块二：PM + 架构师双子协作
│       └── sdd-agents/        # 模块三：五 agent + 增量 + 三层验收
├── prompts/                   # 提示词可审阅副本与模板变量说明
├── data/                      # JSON 存储（db.json + 运行时问卷模板 questionnaire-template.json）
├── templates/                 # 出厂问卷模板 questionnaire-v1.json（3 个基础问题）
├── public/                    # 原生 HTML/CSS/JS 单页前端
├── docs/screenshots/run.png   # 核心功能运行截图（脱敏）
└── output/                    # 运行产物目录
```

## 2. Python 版本和依赖（本项目为 Node.js）

| 项 | 版本 |
|---|---|
| 运行时 | Node.js >= 18（验证环境 20.20.2）、npm 10.8.2 |
| 依赖 | express 4.19、cookie-parser 1.4、bcryptjs 2.4 |

> 本项目采用 Node.js/Express，因为 SDD 工作流涉及 Web 交互与单端口部署；
> 与前序 Python 实验不同，但智能体设计与课程框架一致。

## 3. 配置与启动

在**项目根目录**执行（注意：`src/` 内相对路径不同，请勿在 `src/` 下运行）：

```bash
npm install
cp config.yaml.example config.yaml     # 编辑填入各档 base_url / model / api_key
cp data/db.example.json data/db.json   # 可选：载入脱敏演示项目（含已生成的 SDD 文件群）
npm start                               # 等价于 node src/web/index.js
# 浏览器访问 http://localhost:3000
```

**本地免登录模式**：不再设登录页与管理员初始化引导页，启动后直接进入
「LLM 接入配置」页（未配置时为首屏）。必须填写的信息：

| 字段 | 说明 |
|---|---|
| Base URL | OpenAI 兼容地址，如 `https://ark.cn-beijing.volces.com/api/v3` |
| 模型名称 / Model Name | 服务商的模型 ID，如 `doubao-seed-1-6` |
| API Key | 调用凭据，AES 加密后仅存本地 `data/db.json`，不回显明文 |

页面提供「**测试 API Key 是否可用**」按钮：把表单值直接送到后端
`POST /api/llm-test` 发起一次真实 `/chat/completions` 调用，返回连通耗时、
模型回复，或 401（Key 无效）/ 404（地址或模型不存在）/ 网络错误等明确提示。
「保存并进入工作台」调用 `POST /api/llm-setup`，把这一组配置应用到全部 4 个
强度档位，使各 Agent 都能真实调用；也可进「高级配置（四档位）」逐档更换模型。

`POST /api/login`、`/api/admin/init` 等旧接口保留仅为兼容，前端不再调用。
仓库不含真实密钥：`.gitignore` 已排除 `config.yaml` 与 `data/db.json`。

Windows 用户可复制配置样例后手动改名。
`SDD_SECRET` 用于加密存储 API Key（默认 `sdd-studio-mvp-secret`），
修改后旧密钥将无法解密。
**未配置真实密钥时系统自动走降级路径**（规则式抽取 + 通用解释），
仍可完整演示核心链路，适合答辩兜底。

## 4. 示例输入与预期输出

内置脱敏示例项目「AI 旅行规划画布」。示例输入：

> 我想做一个旅行画布，根据出行日期、目的地、出行方式、人数和天气规划行程，
> 以画布形式按天展示路线。

一次完整链路与预期结果：

| 步骤 | 端点 | 预期 |
|---|---|---|
| 1 | `POST /api/questionnaire/start` | 智能体比对初始输入与问卷，只返回缺失题 |
| 2 | `POST /api/questionnaire/answer` | 补答并复核完整性，`complete=true` |
| 3 | `POST /api/questionnaire/complete` | 生成 NeedsSpec，`allConfirmed=true`，放行模块二 |
| 4 | `POST /api/srs/analyze` | PM 用户故事/FR/AC + 架构师 monolith 决策 |
| 5 | `POST /api/sdd/generate` | 7 份规范文档（白名单 8 路径） |
| 6 | `POST /api/sdd/delta` + `/delta/apply` | pending → applied，章节级合并 |
| 7 | `POST /api/sdd/verify` | 三层逐条 PASS/FAIL/PARTIAL |
| 8 | `GET /api/sdd/:id/export` | 导出 8 个文件 |

### 4.1 立项问卷模块（取代原定向问诊）

问卷模板是**独立的后端模块**：出厂模板在 `templates/questionnaire-v1.json`，
运行时模板在 `data/questionnaire-template.json`（首次启动自动初始化，热生效）。
基础问题 3 个：

1. 做这项目是为了解决什么问题？
2. 是给谁用的？
3. 要做成什么去实现（智能体 / Web 应用 / App / 小程序 / 微信小程序）？

**核心行为**：用户提交初始输入后不直接弹出问卷，先由
`questionnaire_compare` 智能体（`POST /api/questionnaire/start`）把初始输入与
问卷逐题比对，输出带原文 `evidence` 的已覆盖题，并**只把用户还没提供资料的
问题**返回前端；未配置 LLM 时自动降级为规则比对智能体（关键词 + 选项别名 +
分句取证），同样能判断完整性。

**通过后端扩展问卷**：

| 操作 | 端点 |
|---|---|
| 查看模板 | `GET /api/questionnaire/template` |
| 增加问题 | `POST /api/questionnaire/questions` （`label/question/kind/required/options/keywords`） |
| 修改问题 | `PUT /api/questionnaire/questions/:id` |
| 删除问题 | `DELETE /api/questionnaire/questions/:id`（内置基础题需 `?force=1`） |
| 恢复出厂 | `POST /api/questionnaire/questions/reset` |
| 查询会话 | `GET /api/questionnaire/state/:projectId` |
| 重新比对 | `POST /api/questionnaire/restart` |

新增的问题会自动参与下一轮智能体比对，并进入生成的 NeedsSpec。

回读 `GET /api/projects/:id` 应得到
`intakeStatus=confirmed / srsReady=true / sddReady=true / sddFileCount=7`。

## 5. 测试方法和运行截图

- 全量语法检查：`find src -name "*.js" -exec node --check {} \;`
- 端到端：按上表顺序调用端点，每步断言状态码与关键字段；
  生成后**回读**项目状态并导出文件核验，不只看接口 200。
- 越权负例：向 `/api/sdd/delta` 传 `file=../../etc/passwd`，预期 400
  `PATH_NOT_ALLOWED`。
- 运行截图：`docs/screenshots/run.png`（脱敏，含真实 HTTP 响应记录）。
- 测试用例与结果见实验报告第 3.3 节（5/5 通过，另记录两次失败边界情况）。

## 6. 课程代码复用与自主开发

| 模块 | 来源 | 本人工作 |
|---|---|---|
| `src/agents/srs-agent/` | 参考课程 ch05-writing-studio「数字团队」角色分工思想 | 双子串行编排与 SRS 组装为自主实现 |
| `src/agents/questionnaire/` | 自主开发 | 问卷模板独立存储与 CRUD、完整性检查智能体（LLM + 规则降级）、只问缺失题、NeedsSpec 组装 |
| `src/agents/sdd-agents/` | 自主开发（借鉴 OpenSpec delta 思想） | 五 agent 流水线、增量合并、三层验收 |
| `src/core/` | 自主开发 | 4 档 LLM 绑定与主备 failover、AES 加密、db 单例缓存、schema 重试环 |

参考：黄佳《SDD实战：规范驱动开发之道》，人民邮电出版社，2026。
