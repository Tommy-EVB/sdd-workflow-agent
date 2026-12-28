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
│       ├── needs-intake/      # 模块一：需求输入（配对/追问/收敛/历史/Diff）
│       ├── srs-agent/         # 模块二：PM + 架构师双子协作
│       └── sdd-agents/        # 模块三：五 agent + 增量 + 三层验收
├── prompts/                   # 提示词可审阅副本与模板变量说明
├── data/                      # JSON 存储（db.json，含脱敏示例项目）
├── templates/                 # 需求模板 needs-intake-v1.json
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

不复制 `db.example.json` 也能启动（程序自动建空库），此时在引导页创建管理员
并用界面新建项目。若载入了演示数据，可用 `demo@example.com` / `demo1234` 登录。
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
| 1 | `POST /api/intake/start` | 返回 NeedsSpec，gear 与激活条目数 |
| 2 | `POST /api/intake/answer` | `stopReady=true`、`blockers=0` |
| 3 | `POST /api/intake/complete` | `allConfirmed=true`，提示进入模块二 |
| 4 | `POST /api/srs/analyze` | PM 用户故事/FR/AC + 架构师 monolith 决策 |
| 5 | `POST /api/sdd/generate` | 7 份规范文档（白名单 8 路径） |
| 6 | `POST /api/sdd/delta` + `/delta/apply` | pending → applied，章节级合并 |
| 7 | `POST /api/sdd/verify` | 三层逐条 PASS/FAIL/PARTIAL |
| 8 | `GET /api/sdd/:id/export` | 导出 8 个文件 |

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
| `src/agents/needs-intake/` | 自主开发 | gear 连续刻度、信号检出、定向追问、append-only 历史 |
| `src/agents/sdd-agents/` | 自主开发（借鉴 OpenSpec delta 思想） | 五 agent 流水线、增量合并、三层验收 |
| `src/core/` | 自主开发 | 4 档 LLM 绑定与主备 failover、AES 加密、db 单例缓存、schema 重试环 |

参考：黄佳《SDD实战：规范驱动开发之道》，人民邮电出版社，2026。
