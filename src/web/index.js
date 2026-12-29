'use strict';
// SDD 立项工作室 MVP · 个人模式（单管理员）单端口 Web 应用
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const dbm = require('../core/db');
const { canTransit, assertNotKilled, assertProceedGate, ERR } = require('../core/state');
const interview = require('../core/interview');
const sdd = require('../core/sdd');
const { encrypt, decrypt, resolveLlmConfig, maskKey, ensureStore, getProfileResolved, PROFILE_TIERS, AGENTS } = require('../core/secrets');

const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json({ limit: '4mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', '..', 'public')));

const db = dbm.load();
const uuid = dbm.uuid;
const persist = () => dbm.save(db);

// ---------- 本地免登录模式 ----------
// 取消登录页与初始化引导页：不再依赖 cookie/session，所有请求自动以本地默认用户执行。
// 保留 requireAuth 接口，各子路由的 req.user.id 仍用于项目归属与需求历史隔离。
const LOCAL_FALLBACK = { id: 'local-user', displayName: '本地用户', isPlatformAdmin: true };

function currentUser() {
  const adminId = db.config && db.config.admin;
  if (adminId && db.users && db.users[adminId]) return db.users[adminId];
  const first = db.users && Object.keys(db.users).length
    ? db.users[Object.keys(db.users)[0]] : null;
  return first || LOCAL_FALLBACK;
}

function requireAuth(req, res, next) {
  req.user = currentUser(req);
  next();
}

// 是否已有可用于真实调用的 LLM 接入（至少一个档位 Base URL / 模型 ID / API Key 齐全）
function llmReady() {
  ensureStore(db);
  return PROFILE_TIERS.some(t => {
    const p = db.llmProfiles[t.id];
    return !!(p && p.baseUrl && p.model && p.apiKey);
  });
}

// 启动状态查询（前端据此决定显示「LLM 接入配置」还是直接进入工作台）
app.get('/api/bootstrap', (req, res) => {
  const u = currentUser(req);
  ensureStore(db);
  const ready = llmReady();
  // 回填启动页表单用的已保存信息（绝不回显 API Key 明文）
  const p = db.llmProfiles.strong_1
    || PROFILE_TIERS.map(t => db.llmProfiles[t.id]).find(x => x && x.apiKey)
    || {};
  res.json({
    initialized: true,
    deploymentMode: 'local',
    registrationOpen: false,
    user: { id: u.id, displayName: u.displayName || '本地用户', isPlatformAdmin: !!u.isPlatformAdmin },
    hasLlmConfig: ready,
    llmReady: ready,
    llmSetup: {
      baseUrl: p.baseUrl || '',
      model: p.model || '',
      source: p.source || 'byok',
      name: p.name || '',
      hasKey: !!p.apiKey,
      apiKeyMasked: maskKey(p.apiKey ? decrypt(p.apiKey) : ''),
      configuredProfiles: PROFILE_TIERS.filter(t => {
        const x = db.llmProfiles[t.id];
        return !!(x && x.baseUrl && x.model && x.apiKey);
      }).length,
    },
  });
});

// 首次启动：设置唯一管理员
app.post('/api/admin/init', async (req, res) => {
  if (db.config.admin) return res.status(400).json({ error: '已初始化，注册入口已关闭' });
  const { email, password, displayName } = req.body || {};
  if (!email || !password || password.length < 6) {
    return res.status(400).json({ error: '邮箱与密码必填，密码至少 6 位' });
  }
  const id = uuid();
  const hash = await bcrypt.hash(password, 10);
  db.users[id] = {
    id, authType: 'password', email, passwordHash: hash,
    displayName: displayName || '管理员', isPlatformAdmin: true,
    status: 'active', createdAt: new Date().toISOString(), lastLoginAt: null,
  };
  db.config.admin = id;
  const sid = crypto.randomBytes(24).toString('hex');
  db.sessions[sid] = { userId: id, expiresAt: Date.now() + 30 * 864e5 };
  persist();
  res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', maxAge: 30 * 864e5 });
  res.json({ ok: true, user: { id, displayName: db.users[id].displayName } });
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  const admin = db.config.admin ? db.users[db.config.admin] : null;
  if (!admin || admin.email !== email) return res.status(401).json({ error: '邮箱或密码错误' });
  const ok = await bcrypt.compare(password || '', admin.passwordHash);
  if (!ok) return res.status(401).json({ error: '邮箱或密码错误' });
  admin.lastLoginAt = new Date().toISOString();
  const sid = crypto.randomBytes(24).toString('hex');
  db.sessions[sid] = { userId: admin.id, expiresAt: Date.now() + 30 * 864e5 };
  persist();
  res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', maxAge: 30 * 864e5 });
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  const sid = req.cookies && req.cookies.sid;
  if (sid) delete db.sessions[sid];
  persist();
  res.clearCookie('sid');
  res.json({ ok: true });
});

// ---------- LLM 配置：Profile（强度档）+ Agent 绑定 ----------
// 用户决策：按功能强度分档。strong 主备 2 份可互换（不降级），medium/fast 各 1 份。
// Profile 固定 4 档；每个 Agent 绑定一个档位；strong 档主备互为 failover。

// 列出所有 Profile（掩码显示 key）
app.get('/api/llm-profiles', requireAuth, (req, res) => {
  ensureStore(db);
  const profiles = PROFILE_TIERS.map(t => {
    const p = db.llmProfiles[t.id] || {};
    return {
      id: t.id, tier: t.tier, role: t.role, label: t.label, desc: t.desc,
      name: p.name || '', source: p.source || '', baseUrl: p.baseUrl || '', model: p.model || '',
      apiKeyMasked: maskKey(p.apiKey ? decrypt(p.apiKey) : ''),
      hasKey: !!p.apiKey,
      createdAt: p.createdAt, updatedAt: p.updatedAt,
    };
  });
  res.json({ ok: true, profiles });
});

// 新增 / 更新 Profile
app.post('/api/llm-profiles', requireAuth, (req, res) => {
  const { id, name, source, baseUrl, apiKey, model } = req.body || {};
  const valid = PROFILE_TIERS.some(t => t.id === id);
  if (!valid) return res.status(400).json({ error: '无效 profile id' });
  if (!source || !baseUrl || !model) {
    return res.status(400).json({ error: 'source/baseUrl/model 必填' });
  }
  ensureStore(db);
  const now = new Date().toISOString();
  const prev = db.llmProfiles[id] || {};
  db.llmProfiles[id] = {
    ...prev, id, name: name || prev.name || id,
    source, baseUrl, model,
    apiKey: apiKey ? encrypt(apiKey) : (prev.apiKey || ''),
    createdAt: prev.createdAt || now, updatedAt: now,
  };
  persist();
  res.json({ ok: true });
});

// 读取 Agent 绑定表
app.get('/api/agent-bindings', requireAuth, (req, res) => {
  ensureStore(db);
  res.json({
    ok: true,
    agents: AGENTS.map(a => ({
      key: a.key, label: a.label, tier: a.tier, desc: a.desc,
      profileId: (db.agentBindings[a.key] && db.agentBindings[a.key].profileId) || (a.tier === 'strong' ? 'strong_1' : a.tier),
    })),
  });
});

// 更新 Agent 绑定
app.post('/api/agent-bindings', requireAuth, (req, res) => {
  const { bindings } = req.body || {};
  ensureStore(db);
  for (const b of (bindings || [])) {
    if (!b || !b.agentKey) continue;
    const agent = AGENTS.find(a => a.key === b.agentKey);
    if (!agent) continue;
    const profileId = b.profileId || (agent.tier === 'strong' ? 'strong_1' : agent.tier);
    // 校验 profile 存在
    if (!db.llmProfiles[profileId]) continue;
    db.agentBindings[b.agentKey] = { profileId };
  }
  persist();
  res.json({ ok: true });
});

// 查看各 Agent 最终解析结果（预览，含 failover 状态）
app.get('/api/llm-resolved', requireAuth, (req, res) => {
  const out = AGENTS.map(a => {
    const cfg = resolveLlmConfig(db, null, a.key);
    return {
      agentKey: a.key, label: a.label,
      profileId: cfg.profileId, tier: cfg.tier,
      source: cfg.source, baseUrl: cfg.baseUrl, model: cfg.model,
      hasApiKey: !!cfg.apiKey,
      hasFailover: !!(cfg.failover && cfg.failover.apiKey),
      failoverProfileId: cfg.failover ? cfg.failover.profileId : null,
    };
  });
  res.json({ ok: true, resolved: out });
});

// 连通性测试：配 Key 后一键验证是否可用（无需先保存，也支持测已保存档位）
//   { profileId } → 测已保存档位；{ baseUrl, apiKey, model } → 测表单里未保存的值
app.post('/api/llm-test', requireAuth, async (req, res) => {
  const { profileId, baseUrl, apiKey, model } = req.body || {};
  let cfg = null;

  if (profileId) {
    const p = getProfileResolved(db, profileId);
    if (p && p.apiKey && p.baseUrl && p.model) cfg = { baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, label: profileId };
  } else if (baseUrl && model && apiKey) {
    cfg = { baseUrl, apiKey, model, label: '未保存的配置' };
  }

  if (!cfg) {
    return res.json({ ok: false, code: 'NOT_CONFIGURED', error: '该档位尚未配置完整（需 Base URL / 模型 ID / API Key）' });
  }

  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const res2 = await fetch(`${String(cfg.baseUrl).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'user', content: '回复 OK' }],
        max_tokens: 8, temperature: 0,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const ms = Date.now() - started;

    if (!res2.ok) {
      const body = (await res2.text().catch(() => '')).slice(0, 200);
      const hint = res2.status === 401 || res2.status === 403
        ? 'Key 无效或无权限（检查是否复制完整、是否已过期）'
        : res2.status === 404 ? 'Base URL 或模型 ID 不存在（检查路径是否带 /v1 或 /api/v3）'
        : `HTTP ${res2.status}`;
      return res.json({ ok: false, code: `HTTP_${res2.status}`, status: res2.status, error: `${hint} · ${body}` });
    }

    const data = await res2.json().catch(() => ({}));
    const content = data.choices?.[0]?.message?.content || '';
    return res.json({ ok: true, model: cfg.model, reply: content.slice(0, 50), ms });
  } catch (e) {
    const ms = Date.now() - started;
    const hint = e.name === 'AbortError' ? '请求超时（>30s），检查网络或 Base URL'
      : /fetch failed|ENOTFOUND|ECONN/i.test(e.message) ? '无法连接到 Base URL，检查地址与网络'
      : e.message;
    return res.json({ ok: false, code: 'NETWORK', error: `${hint}（${ms}ms）` });
  }
});

// 启动页一次性接入：一组 Base URL / 模型 ID / API Key 应用到全部 4 个档位，
// 使各 Agent（fast / medium / strong）都能真实调用；之后可在高级配置里逐档调整模型。
app.post('/api/llm-setup', requireAuth, (req, res) => {
  const { baseUrl, model, apiKey, source, name } = req.body || {};
  if (!baseUrl || !model) {
    return res.status(400).json({ error: 'Base URL 与模型 ID（Model Name）必填' });
  }
  ensureStore(db);
  const url = String(baseUrl).trim().replace(/\/+$/, '');
  const mdl = String(model).trim();
  const src = source || 'byok';
  const now = new Date().toISOString();

  for (const t of PROFILE_TIERS) {
    const prev = db.llmProfiles[t.id] || {};
    db.llmProfiles[t.id] = {
      ...prev, id: t.id, tier: t.tier, role: t.role,
      name: name || prev.name || `${t.label} · 本地接入`,
      source: src, baseUrl: url, model: mdl,
      apiKey: apiKey ? encrypt(apiKey) : (prev.apiKey || ''),
      createdAt: prev.createdAt || now, updatedAt: now,
    };
  }
  // 平台兜底同步写入，保证未绑定档位的 Agent 也能拿到同一组凭据
  db.config.llm = {
    ...(db.config.llm || {}),
    baseUrl: url, model: mdl,
    apiKey: apiKey ? encrypt(apiKey) : (db.config.llm?.apiKey || ''),
  };
  persist();
  res.json({
    ok: true,
    llmReady: llmReady(),
    appliedProfiles: PROFILE_TIERS.map(t => t.id),
    baseUrl: url, model: mdl, source: src,
  });
});

// 向后兼容：旧 /api/llm-config（读取当前用户 key 状态）
app.get('/api/llm-config', requireAuth, (req, res) => {
  const sec = db.userSecrets[req.user.id];
  res.json({
    source: sec ? sec.source : 'platform_ark',
    baseUrl: sec ? sec.baseUrl : '',
    model: sec ? sec.model : '',
    hasKey: !!(sec && sec.apiKey) || !!(db.config.llm && db.config.llm.apiKey),
    platformConfigured: !!(db.config.llm && db.config.llm.apiKey),
  });
});

// 向后兼容：旧 /api/llm-config POST（写 per-user BYOK）
app.post('/api/llm-config', requireAuth, (req, res) => {
  const { source, baseUrl, apiKey, model } = req.body || {};
  if (source === 'platform_ark') {
    if (apiKey) db.config.llm = { ...(db.config.llm || {}), apiKey: encrypt(apiKey) };
    if (model) db.config.llm = { ...(db.config.llm || {}), model };
  } else {
    if (!baseUrl || !model) return res.status(400).json({ error: 'BYOK 需填 Base URL 与模型 ID' });
    const prev = db.userSecrets[req.user.id] || {};
    db.userSecrets[req.user.id] = {
      source: 'byok', baseUrl, model,
      apiKey: apiKey ? encrypt(apiKey) : prev.apiKey || '',
    };
  }
  persist();
  res.json({ ok: true });
});

// ---------- 项目 ----------
function projectView(p) {
  return {
    id: p.id, title: p.title, type: p.type, status: p.status,
    problemStatement: p.problemStatement, createdAt: p.createdAt, updatedAt: p.updatedAt,
    hasClarify: !!p.clarify,
    clarityComplete: p.diff ? p.diff.allConfirmed : false,
    sprintDecision: p.sprint ? p.sprint.userDecision : null,
    hasArtifact: !!p.artifact,
    stage1Confirmed: !!(p.artifact && p.artifact.stage1ConfirmedBy),
    // 模块一：需求输入
    intakeStatus: p.intake ? (p.intake.status || 'in_progress') : null,
    intakeConfirmed: !!(p.intake && p.intake.allConfirmed),
    intakeHistoryCount: Object.values(db.intakeSessions || {})
      .filter(s => s.projectId === p.id && s.userId === p.ownerId).length,
    // 模块二：SRS 分析
    srsReady: !!p.srs,
    srsConfirmed: !!(p.srs && p.srs.confirmedBy),
    // 模块三：SDD 生成
    sddReady: !!p.sdd,
    sddConfirmed: !!(p.sdd && p.sdd.sddConfirmedBy),
    sddFileCount: p.sdd ? (p.sdd.files || []).length : 0,
    sddLastVerification: p.sdd && p.sdd.lastVerification ? p.sdd.lastVerification.overall : null,
    sddPendingDeltas: p.sdd ? (p.sdd.deltas || []).filter(d => d.status === 'pending').length : 0,
  };
}

app.get('/api/projects', requireAuth, (req, res) => {
  const list = Object.values(db.projects)
    .filter(p => p.ownerId === req.user.id)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .map(projectView);
  res.json({ projects: list });
});

app.post('/api/projects', requireAuth, (req, res) => {
  const { title, type, problemStatement } = req.body || {};
  if (!title || !problemStatement) return res.status(400).json({ error: '标题与初始需求必填' });
  const types = ['personal', 'internal', 'external', 'brownfield'];
  const id = uuid();
  const now = new Date().toISOString();
  db.projects[id] = {
    id, title,
    type: types.includes(type) ? type : 'personal',
    status: 'draft',
    ownerId: req.user.id,
    problemStatement, // baseline_v1 原文，只读
    baselineText: problemStatement,
    createdAt: now, updatedAt: now,
    clarify: null, sprint: null, artifact: null, diff: null, gitRemote: null,
    intake: null, srs: null,
    stateHistory: [{ at: now, from: null, to: 'draft' }],
  };
  persist();
  res.json({ ok: true, project: projectView(db.projects[id]) });
});

app.get('/api/projects/:id', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  res.json({
    project: projectView(p),
    clarify: p.clarify,
    diff: p.diff,
    sprint: p.sprint,
    artifact: p.artifact,
    intake: p.intake,
    srs: p.srs,
    sdd: p.sdd,   // 模块三：SDD 文件群（含 files / deltas / lastVerification）
    questions: p.clarify ? interview.currentQuestions(p.clarify.anchorMap) : [],
    contradictions: p.clarify ? interview.detectContradictions(p.clarify) : [],
  });
});

function transition(p, to) {
  if (!canTransit(p.status, to)) throw ERR('BAD_TRANSITION', `不能从 ${p.status} 转到 ${to}`);
  p.stateHistory.push({ at: new Date().toISOString(), from: p.status, to });
  p.status = to;
  p.updatedAt = new Date().toISOString();
}

// 开始问诊：MotiveCore 分型 + 假设空间 + 双视角智能体生成首轮问卷
app.post('/api/projects/:id/clarify/start', requireAuth, async (req, res) => {
  try {
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (p.status === 'draft') transition(p, 'clarifying');

    const cr = interview.blankClarifyResult();
    cr.chiefComplaint = p.baselineText;
    cr.motive.type = interview.classifyMotive(p.baselineText);
    cr.motive.statement = p.baselineText;

    const cfg = resolveLlmConfig(db, p);
    const hyp = await interview.generateHypotheses(p.baselineText, cfg, db, p.id, req.user.id);
    cr.differentialHypotheses = hyp;
    cr.anchorMap = interview.buildAnchorMap(cr, hyp);
    cr.completeness = interview.computeCompleteness(cr);

    // 双视角智能体：根据主诉 + 当前关键项满足状态，生成本轮个性化问诊
    const askRound = await interview.agent.askRound(cr, cfg, db, p.id, req.user.id);
    cr.lastAskRound = askRound;
    // 若某关键项已满足，标记
    for (const g of askRound.satisfiedGroups || []) interview.agent.markGroupSatisfied(cr, g);

    p.clarify = cr;
    persist();
    res.json({
      ok: true,
      clarify: cr,
      questions: askRound.asks,
      stopReady: askRound.stopReady,
      satisfiedGroups: askRound.satisfiedGroups,
      unmetGroups: askRound.unmetGroups,
      degraded: askRound.degraded || false,
      motiveType: cr.motive.type,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// 回答一轮（智能体驱动循环：回填 → 重算关键项 → 生成下一轮 → 未停则继续）
app.post('/api/projects/:id/clarify/answer', requireAuth, async (req, res) => {
  try {
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.clarify) return res.status(400).json({ error: '尚未开始问诊' });
    const { answers } = req.body || {}; // [{ id, value }]
    const cr = p.clarify;

    // 回填：智能体问句以 targetGroup/targetSection 定位，回填到对应槽位/断言
    for (const a of (answers || [])) {
      if (!a || !a.id) continue;
      const ask = (cr.lastAskRound && cr.lastAskRound.asks || []).find(x => x.id === a.id);
      const val = String(a.value || '').trim();
      if (!val) continue;
      const group = a.targetGroup || (ask ? ask.targetGroup : 'boundary');
      fillByGroup(cr, group, ask, val, a);
      // 通用：追加为断言（供矛盾检测 + 满足度判定）
      cr.assertions.push({ subject: group, predicate: ask ? ask.targetSection : 'free', value: val, source: 'round', askId: a.id });
    }
    cr.assertions = cr.assertions.concat(extractMetricAssertions(cr));

    cr.completeness = interview.computeCompleteness(cr);
    cr.rounds = (cr.rounds || 0) + 1;

    // 双视角智能体：基于最新病历重新评估，生成下一轮（决策稳定即停）
    const cfg = resolveLlmConfig(db, p);
    const askRound = await interview.agent.askRound(cr, cfg, db, p.id, req.user.id);
    cr.lastAskRound = askRound;
    for (const g of askRound.satisfiedGroups || []) interview.agent.markGroupSatisfied(cr, g);

    p.updatedAt = new Date().toISOString();
    persist();

    res.json({
      ok: true,
      clarify: cr,
      questions: askRound.asks,
      stopReady: askRound.stopReady,
      satisfiedGroups: askRound.satisfiedGroups,
      unmetGroups: askRound.unmetGroups,
      degraded: askRound.degraded || false,
      contradictions: interview.detectContradictions(cr),
      decisionStable: interview.isDecisionStable(cr),
      completeness: cr.completeness,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// 按智能体问句的目标关键项回填病历槽位
function fillByGroup(cr, group, ask, value, raw) {
  const sec = (ask && ask.targetSection) || '';
  if (group === 'acceptance') {
    // 验收判据 → 写入 successMetric（保留用户原话）
    cr.motive.successMetric = { expression: value, measurable: true };
    const m = value.match(/(\d+)\s*分钟/);
    if (m) cr.motive.successMetric.targetMin = Number(m[1]);
  } else if (group === 'boundary') {
    // 范围边界：一句话可能同时含输入与输出，按关键词分别回填，未命中则归 input
    if (/输出|给谁|交付|Markdown|模板/i.test(value)) {
      cr.reviewOfSystems.output = cr.reviewOfSystems.output ? `${cr.reviewOfSystems.output}；${value}` : value;
    }
    if (/输入|来源|日历|聊天记录|文档/i.test(value)) {
      cr.reviewOfSystems.input = cr.reviewOfSystems.input ? `${cr.reviewOfSystems.input}；${value}` : value;
    }
    if (!/输出|给谁|交付|Markdown|模板/i.test(value) && !/输入|来源|日历|聊天记录|文档/i.test(value)) {
      cr.reviewOfSystems.input = cr.reviewOfSystems.input ? `${cr.reviewOfSystems.input}；${value}` : value;
    }
  } else if (group === 'constraint') {
    // 技术约束 → 架构视角
    cr.motive.constraints = cr.motive.constraints || [];
    cr.motive.constraints.push(value);
    cr.reviewOfSystems.constraints = cr.reviewOfSystems.constraints || [];
    cr.reviewOfSystems.constraints.push(value);
  }
}

// 规则式断言抽取（数值/枚举）
function asStr(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.join(' ');
  return String(v);
}
function extractAssertions(cr) {
  const out = [];
  const freq = asStr(cr.history.frequency);
  const wm = freq.match(/(\d+)\s*分钟/);
  if (wm) out.push({ subject: 'current', predicate: 'weekly_min', value: Number(wm[1]), source: 'round' });
  const wk = freq.match(/(\d+)\s*次/);
  if (wk) out.push({ subject: 'current', predicate: 'weekly_times', value: Number(wk[1]), source: 'round' });
  if (Array.isArray(cr.reviewOfSystems.actors) && cr.reviewOfSystems.actors.length === 0) {
    out.push({ subject: 'user', predicate: 'single_user', value: true });
  }
  if (asStr(cr.reviewOfSystems.privacy).match(/隐私|敏感|客户/)) {
    out.push({ subject: 'privacy', predicate: 'privacy_strict', value: true });
  }
  if (asStr(cr.reviewOfSystems.constraints).match(/两周|一周|尽快|很紧|deadline/i)) {
    out.push({ subject: 'plan', predicate: 'tight_deadline', value: true });
  }
  return out;
}

function extractMetricAssertions(cr) {
  const out = [];
  const expr = (cr.motive.successMetric && cr.motive.successMetric.expression) || '';
  const m = expr.match(/(\d+)\s*分钟/);
  if (m) out.push({ subject: 'metric_target', predicate: 'save_min', value: Number(m[1]), source: 'metric' });
  const steps = (cr.motive.acceptedCost && cr.motive.acceptedCost.maxStepsPerUse);
  if (steps) out.push({ subject: 'new_tool', predicate: 'steps_per_use', value: Number(steps), source: 'metric' });
  return out;
}

// 设置判据（用户直接填）
app.post('/api/projects/:id/clarify/metric', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  if (!p.clarify) return res.status(400).json({ error: '尚未开始问诊' });
  const { expression, maxStepsPerUse } = req.body || {};
  const cr = p.clarify;
  cr.motive.successMetric = { expression: expression || '', measurable: !!expression };
  cr.motive.acceptedCost = { ...(cr.motive.acceptedCost || {}), maxStepsPerUse: maxStepsPerUse || null };
  cr.assertions = extractAssertions(cr).concat(extractMetricAssertions(cr));
  cr.completeness = interview.computeCompleteness(cr);
  p.updatedAt = new Date().toISOString();
  persist();
  res.json({ ok: true, clarify: cr, contradictions: interview.detectContradictions(cr) });
});

// 矛盾解释消除
app.post('/api/projects/:id/clarify/resolve', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  const { message, slot } = req.body || {};
  if (!p.clarify) return res.status(400).json({ error: '尚未开始问诊' });
  p.clarify.assertions.push({ subject: 'resolution', predicate: 'explained', value: message, slot });
  persist();
  res.json({ ok: true, contradictions: interview.detectContradictions(p.clarify) });
});

// 生成对比确认（首输 vs 病历）
app.post('/api/projects/:id/diff', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  if (!p.clarify) return res.status(400).json({ error: '尚未开始问诊' });
  p.diff = sdd.buildDiff(p.baselineText, p.clarify);
  p.updatedAt = new Date().toISOString();
  persist();
  res.json({ ok: true, diff: p.diff });
});

// 逐条裁决
app.post('/api/projects/:id/diff/verdicts', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  if (!p.diff) return res.status(400).json({ error: '尚无对比记录' });
  const { verdicts } = req.body || [];
  p.diff = sdd.applyVerdicts(p.diff, verdicts || []);
  p.updatedAt = new Date().toISOString();
  persist();
  res.json({ ok: true, diff: p.diff });
});

// 进冲刺（对外项目必做；personal 可跳过）
app.post('/api/projects/:id/sprint', requireAuth, async (req, res) => {
  try {
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.diff || !p.diff.allConfirmed) {
      return res.status(400).json({ error: '需先完成前后对比确认（allConfirmed）', code: 'DIFF_NOT_CONFIRMED' });
    }
    if (p.status === 'clarifying') transition(p, 'sprint');
    const cfg = resolveLlmConfig(db, p);
    const sprint = await sdd.generateSprint(p, p.clarify, cfg, db, req.user.id);
    p.sprint = sprint;
    transition(p, 'awaiting_decision');
    persist();
    res.json({ ok: true, sprint });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// 用户裁决：kill / pivot / proceed（仅用户可写）
app.post('/api/projects/:id/sprint/decision', requireAuth, async (req, res) => {
  try {
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sprint) return res.status(400).json({ error: '尚无冲刺结论' });
    const { decision } = req.body || {};
    if (!['kill', 'pivot', 'proceed'].includes(decision)) return res.status(400).json({ error: '无效裁决' });
    p.sprint.userDecision = decision;
    p.sprint.decidedBy = req.user.id;
    p.sprint.decidedAt = new Date().toISOString();

    if (decision === 'kill') {
      transition(p, 'killed');
      persist();
      return res.json({ ok: true, status: p.status, note: '已 Kill，该项目禁止生成 SDD' });
    }
    if (decision === 'pivot') {
      const cfg = resolveLlmConfig(db, p);
      const next = await sdd.generateSprint(p, p.clarify, cfg, db, req.user.id);
      next.version = (p.sprint.version || 1) + 1;
      next.pivotFrom = sdd.pivotDiff(p.sprint, next);
      p.sprint = next;
      transition(p, 'sprint');
      persist();
      return res.json({ ok: true, sprint: next });
    }
    // proceed
    persist();
    res.json({ ok: true, note: '可进入阶段1 生成' });
  } catch (e) {
    res.status(400).json({ error: e.message, code: e.code });
  }
});

// 直接生成阶段1（personal/internal 可跳过冲刺）
app.post('/api/projects/:id/stage1', requireAuth, async (req, res) => {
  try {
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    assertNotKilled(p); // 不变量：Kill 终态禁止生成 SDD
    if (!p.diff || !p.diff.allConfirmed) {
      return res.status(400).json({ error: '需先完成前后对比确认（allConfirmed）', code: 'DIFF_NOT_CONFIRMED' });
    }
    // Proceed 门禁
    if (p.type === 'external') {
      if (!p.sprint) return res.status(400).json({ error: '对外项目必须先完成基石冲刺', code: 'NO_SPRINT' });
      if (p.sprint.userDecision !== 'proceed') {
        return res.status(400).json({ error: '仅用户点 Proceed 后才能生成', code: 'NOT_PROCEED' });
      }
    }
    if (p.status === 'clarifying') transition(p, 'sdd_stage1');
    else if (p.status === 'awaiting_decision') transition(p, 'sdd_stage1');
    else if (p.status !== 'sdd_stage1') throw ERR('BAD_TRANSITION', `当前状态 ${p.status} 不能生成阶段1`);

    const cfg = resolveLlmConfig(db, p);
    const artifact = await sdd.generateStage1(p, p.clarify, p.sprint, cfg, db, req.user.id);
    p.artifact = artifact;
    persist();
    res.json({ ok: true, artifact });
  } catch (e) {
    res.status(400).json({ error: e.message, code: e.code });
  }
});

// 确认阶段1
app.post('/api/projects/:id/stage1/confirm', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  if (!p.artifact) return res.status(400).json({ error: '尚无阶段1 产物' });
  if (!p.diff || !p.diff.allConfirmed) return res.status(400).json({ error: '对比确认未完成' });
  p.artifact.stage1ConfirmedBy = req.user.id;
  transition(p, 'exported');
  persist();
  res.json({ ok: true, status: p.status });
});

// 导出：返回文件内容（前端下载）
app.get('/api/projects/:id/export', requireAuth, (req, res) => {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
  if (!p.artifact) return res.status(400).json({ error: '尚无阶段1 产物' });
  res.json({
    ok: true,
    files: sdd.artifactFiles(p.artifact),
    note: p.artifact.stage1ConfirmedBy ? '已确认，可导出' : '未确认（仅预览）',
  });
});

// 调用追踪（管理员可查）
app.get('/api/trace', requireAuth, (req, res) => {
  const list = Object.values(db.llmTrace)
    .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
    .slice(0, 100);
  res.json({ traces: list, count: Object.keys(db.llmTrace).length });
});

// ---------- 需求输入模块（Module 1 · questionnaire）----------
// 问卷模板驱动的独立模块：初始输入 → 智能体比对完整性 → 只补缺失题 → NeedsSpec。
// 模板独立存储于 data/questionnaire-template.json，后端可增删改问题。
// 取代原 needs-intake 的定向问诊（逐轮追问/推断裁决）。
const questionnaire = require('../agents/questionnaire');
app.use('/api/questionnaire', questionnaire);

// 旧问诊模块 needs-intake（定向追问 / 推断裁决）已取消，不再挂载 /api/intake。
// 源码保留在 src/agents/needs-intake/ 仅供版本回溯，运行时不再加载。

// ---------- SRS 分析模块（Module 2 · srs-agent）----------
// 读 NeedsSpec → PM+架构师 双子 agent → SRS 文档群。
// 接口契约：模块一 /api/questionnaire/complete 确认后，模块二 /api/srs/analyze 消费 p.intake。
const srsAgent = require('../agents/srs-agent');
app.use('/api/srs', srsAgent);

// ---------- SDD 生成模块（Module 3 · sdd-agents）----------
// 读 SRS → 文档官/提案官/契约官/设计官/规划官 五 agent 串行 → SDD 文件群。
// 支持规范增量（delta/archive，借鉴 OpenSpec 边实现边补充规范）+ AI 编码后三层验收（verify）。
// 接口契约：模块二 /api/srs/analyze 产出 p.srs 后，模块三 /api/sdd/generate 消费 p.srs。
const sddAgents = require('../agents/sdd-agents');
app.use('/api/sdd', sddAgents);

// 统一错误处理
app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(err.code === 'BAD_TRANSITION' ? 400 : 500).json({ error: err.message, code: err.code });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SDD Studio MVP running on http://0.0.0.0:${PORT}`);
});
