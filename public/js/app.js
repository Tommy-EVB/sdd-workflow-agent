'use strict';
// SDD 立项工作室 MVP · 前端单页应用

const $app = document.getElementById('app');
const state = { boot: null, view: 'home', project: null, detail: null, loading: '', error: '', notice: '' };

// ---------- 工具 ----------
async function api(path, opts = {}) {
  const res = await fetch('api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_LABEL = {
  draft: '草稿', clarifying: '问诊中', sprint: '冲刺中', awaiting_decision: '待裁决',
  sdd_stage1: '阶段1', sdd_stage2: '阶段2', exported: '已导出', killed: '已 Kill',
};
const TYPE_LABEL = { personal: '自用', internal: '内部', external: '对外', brownfield: '已有项目' };
const CHANGE_LABEL = { unchanged: '未变化', clarified: '细化', narrowed: '收窄', expanded: '扩展', rewritten: '改写', added: 'AI 新增', dropped: '缺失' };
const BY_LABEL = { user_stated: '你亲口说', ai_suggestion: 'AI 建议', derived: '推算' };

function steps(p) {
  // 新链路：立项问卷 → SRS 分析 → SDD 生成 → 导出（模块一/二/三）
  if (p.intakeConfirmed !== undefined) {
    const s = [
      { k: 'intake', t: '立项问卷', on: true },
      { k: 'intakeDone', t: '问卷完成', on: !!p.intakeConfirmed },
      { k: 'srs', t: 'SRS 分析', on: !!p.srsReady },
      { k: 'srsDone', t: 'SRS 确认', on: !!p.srsConfirmed },
      { k: 'sdd', t: 'SDD 生成', on: !!p.sddReady },
      { k: 'sddDone', t: 'SDD 确认', on: !!p.sddConfirmed },
      { k: 'export', t: '导出', on: p.status === 'exported' },
    ];
    return `<div class="stepbar">${s.map(x => `<span class="${x.on ? 'on' : ''}">${x.t}</span>`).join('')}</div>`;
  }
  // 旧版流程（向后兼容老项目）
  if (p.intake) {
    const done = !!p.intakeDone;
    const s = [
      { k: 'intake', t: '需求采集', on: true },
      { k: 'intakeDone', t: '采集完成', on: done },
      { k: 'clarify', t: '细化问诊', on: !!p.clarify },
      { k: 'diff', t: '对比确认', on: !!(p.diff && p.diff.allConfirmed) },
      { k: 'sprint', t: '冲刺', on: !!p.sprint },
      { k: 'stage1', t: '阶段1', on: !!p.artifact },
      { k: 'export', t: '导出', on: p.status === 'exported' },
    ];
    return `<div class="stepbar">${s.map(x => `<span class="${x.on ? 'on' : ''}">${x.t}</span>`).join('')}</div>`;
  }
  const s = [
    { k: 'input', t: '初始需求', on: true },
    { k: 'clarify', t: '问诊', on: !!p.clarify },
    { k: 'diff', t: '对比确认', on: !!(p.diff && p.diff.allConfirmed) },
    { k: 'sprint', t: '冲刺', on: !!p.sprint },
    { k: 'stage1', t: '阶段1', on: !!p.artifact },
    { k: 'export', t: '导出', on: p.status === 'exported' },
  ];
  return `<div class="stepbar">${s.map(x => `<span class="${x.on ? 'on' : ''}">${x.t}</span>`).join('')}</div>`;
}

// ---------- 渲染入口（本地免登录：首屏直接进入 LLM 接入配置或工作台）----------
function render() {
  if (!state.boot) { $app.innerHTML = '<div class="empty"><span class="spin"></span>加载中…</div>'; return; }
  if (state.view === 'setup') return renderSetup();
  if (state.view === 'home') return renderHome();
  if (state.view === 'intake') return renderIntakeWizard();
  if (state.view === 'settings') return renderSettings();
  return renderProject();
}

// ---------- 启动页：LLM 接入配置（取代原登录页 / 初始化引导页）----------
function renderSetup() {
  const s = (state.boot && state.boot.llmSetup) || {};
  const ready = !!(state.boot && state.boot.llmReady);
  const sources = [
    ['byok', '自定义 BYOK（OpenAI 兼容）'],
    ['platform_ark', '方舟（Volces）'],
    ['platform_hunyuan', '混元（Tencent）'],
  ];

  $app.innerHTML = `
  <div class="topbar">
    <div class="title">SDD 立项工作室 · LLM 接入配置</div>
    <div class="right"><span class="tag">本地免登录模式</span></div>
  </div>

  <div class="card" style="max-width:760px;margin:24px auto">
    <h2>${ready ? 'LLM 接入信息' : '首次启动 · 请填写 LLM 接入信息'}</h2>
    <p class="notice">需求采集、SRS 分析与 SDD 生成都需要调用大模型。请填写服务商提供的
      <b>Base URL</b>、<b>模型名称（Model Name / 模型 ID）</b> 与 <b>API Key</b>，
      保存后即可进入工作台。API Key 仅保存在本地 <code>data/db.json</code>，加密存储且不回显明文。</p>

    <label>Base URL <span style="color:var(--danger)">* 必填</span></label>
    <input class="input" id="st-url" value="${esc(s.baseUrl)}" placeholder="https://api.example.com/v1">
    <p class="notice" style="margin:4px 0 10px">OpenAI 兼容地址，程序自动拼接 <code>/chat/completions</code>；末尾斜杠会自动去除。</p>

    <label>模型名称 / Model Name <span style="color:var(--danger)">* 必填</span></label>
    <input class="input" id="st-model" value="${esc(s.model)}" placeholder="例如 doubao-seed-1-6 / deepseek-chat / gpt-4o-mini">

    <label>API Key <span style="color:var(--danger)">* ${s.hasKey ? '留空则沿用已保存的 Key' : '必填'}</span></label>
    <input class="input" id="st-key" type="password" autocomplete="off"
           placeholder="${s.hasKey ? '已保存 ' + esc(s.apiKeyMasked) + '，留空则不修改' : 'sk-...'}">

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px">
      <div><label>服务商来源</label>
        <select class="sel" id="st-source">
          ${sources.map(([k, v]) => `<option value="${k}" ${s.source === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>
      <div><label>配置名称（可选）</label>
        <input class="input" id="st-name" value="${esc(s.name)}" placeholder="如 我的方舟 Key">
      </div>
    </div>

    <div id="st-result" class="notice" style="margin-top:12px;min-height:20px"></div>

    <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn primary" id="btn-st-test">① 测试 API Key 是否可用</button>
      <button class="btn primary" id="btn-st-save">② 保存并进入工作台 →</button>
      <button class="btn sm ghost" id="btn-st-settings">高级配置（四档位）</button>
      <button class="btn sm ghost" id="btn-st-skip">${ready ? '返回工作台' : '跳过，稍后配置'}</button>
    </div>
    <p class="notice" style="margin-top:14px">保存会把这组信息应用到全部 <b>4 个强度档位</b>
      （强推理主 / 备、中等、快速），使各 Agent 都能真实调用；之后可在「高级配置」里逐档更换模型。
      当前已配置完整档位：${s.configuredProfiles || 0} / 4。</p>
  </div>`;

  const vals = () => ({
    baseUrl: document.getElementById('st-url').value.trim(),
    model: document.getElementById('st-model').value.trim(),
    apiKey: document.getElementById('st-key').value.trim(),
    source: document.getElementById('st-source').value,
    name: document.getElementById('st-name').value.trim(),
  });
  const result = (msg, ok) => {
    const el = document.getElementById('st-result');
    if (el) { el.textContent = msg; el.style.color = ok ? 'var(--success)' : 'var(--danger)'; }
  };

  // 测试按钮：直接把表单值发给后端真实调用一次 /chat/completions，验证 Key 是否可用
  document.getElementById('btn-st-test').onclick = async () => {
    const v = vals();
    const btn = document.getElementById('btn-st-test');
    if (!v.baseUrl || !v.model) { result('✗ 请先填写 Base URL 与模型名称', false); return; }
    if (!v.apiKey && !s.hasKey) { result('✗ 请先填写 API Key', false); return; }
    result('测试中…（最长 30 秒）', true);
    btn.disabled = true;
    try {
      const body = v.apiKey
        ? { baseUrl: v.baseUrl, model: v.model, apiKey: v.apiKey }
        : { profileId: 'strong_1' }; // 未填新 Key → 测已保存的档位
      const r = await api('/llm-test', { method: 'POST', body });
      if (r.ok) {
        result(`✓ API Key 可用 · 连通 ${r.ms}ms · 模型 ${r.model || v.model} 回复：${r.reply || 'OK'}${v.apiKey ? '' : '（使用已保存的 Key）'}`, true);
      } else {
        const hint = r.code === 'HTTP_401' || r.code === 'HTTP_403' ? '（Key 无效或已过期，请检查是否复制完整）'
          : r.code === 'HTTP_404' ? '（Base URL 或模型名称不存在，检查路径是否带 /v1 或 /api/v3）'
          : r.code === 'NETWORK' ? '（地址不可达，检查网络与代理）' : '';
        result(`✗ ${r.code || 'FAIL'} · ${r.error || '未知错误'} ${hint}`, false);
      }
    } catch (e) { result('✗ 测试请求失败：' + e.message, false); }
    finally { btn.disabled = false; }
  };

  document.getElementById('btn-st-save').onclick = async () => {
    const v = vals();
    if (!v.baseUrl || !v.model) { result('✗ Base URL 与模型名称必填', false); return; }
    if (!v.apiKey && !s.hasKey) { result('✗ 首次接入必须填写 API Key', false); return; }
    try {
      const r = await api('/llm-setup', { method: 'POST', body: v });
      if (!r.ok) { result('✗ 保存失败', false); return; }
      state.notice = 'LLM 接入信息已保存';
      await boot();
      state.view = 'home'; render();
    } catch (e) { result('✗ 保存失败：' + e.message, false); }
  };

  document.getElementById('btn-st-settings').onclick = () => { state.view = 'settings'; render(); };
  document.getElementById('btn-st-skip').onclick = () => { state.view = 'home'; render(); };
}

// ---------- 首页：项目列表 + 新建 ----------
function renderHome() {
  $app.innerHTML = `
  <div class="topbar">
    <div class="title">SDD 立项工作室</div>
    <div class="right">
      <span>${esc((state.boot.user && state.boot.user.displayName) || '本地用户')}</span>
      <button class="btn sm ghost" id="btn-settings">LLM 接入配置</button>
    </div>
  </div>

  ${!state.boot.llmReady ? `
  <div class="card" style="border-left:3px solid var(--danger)">
    <strong>尚未配置 LLM 接入信息</strong>
    <p class="notice">需求采集、SRS 分析与 SDD 生成需要调用大模型，请先填写 Base URL、模型名称与 API Key，并用「测试 API Key 是否可用」按钮验证。</p>
    <button class="btn sm primary" id="btn-goto-setup">去配置</button>
  </div>` : ''}

  <div class="card">
    <h2>新建立项</h2>
    <label>项目标题（内部标识，不对外）</label>
    <input class="input" id="np-title" placeholder="例如：周报小助手">
    <label>项目类型</label>
    <select class="sel" id="np-type">
      <option value="personal">自用 · 自己用的小工具，不做市场冲刺</option>
      <option value="internal">内部 · 团队内部使用</option>
      <option value="external">对外 · 要给外部用户（必须先冲刺 + Proceed）</option>
      <option value="brownfield">已有项目 · 在旧仓库/旧文档上继续</option>
    </select>
    <label>初始描述（用你自己的话说清楚：做什么、给谁用、解决什么）</label>
    <textarea id="np-problem" rows="4" placeholder="例如：我想做一个周报小助手，是一个网页，打开后把一周要点粘进去，点生成，就得到符合公司模板的四段周报。给每周要交周报的上班族用，解决手抄慢、容易漏项、格式不统一的问题。"></textarea>
    <div style="margin-top:14px"><button class="btn primary" id="btn-create">开始需求采集 →</button></div>
    <p class="notice">提交后 AI 会自动识别你已说清楚的信息，缺什么再问你——不是固定问卷。</p>
  </div>

  <div class="card">
    <h2>我的立项</h2>
    <div id="plist" class="empty">加载中…</div>
  </div>`;

  document.getElementById('btn-settings').onclick = () => {
    state.view = 'settings'; render();
  };
  const goSetup = document.getElementById('btn-goto-setup');
  if (goSetup) goSetup.onclick = () => { state.view = 'setup'; render(); };
  document.getElementById('btn-create').onclick = async () => {
    const title = document.getElementById('np-title').value.trim();
    const problem = document.getElementById('np-problem').value.trim();
    if (!title || !problem) { alert('标题与初始描述都需要填写'); return; }
    try {
      const { project } = await api('/projects', { method: 'POST', body: {
        title, type: document.getElementById('np-type').value, problemStatement: problem,
      }});
      state.project = project; state.view = 'intake';
      state.intake = {
        projectId: project.id, initialText: problem, tpl: null,
        started: false, covered: [], questions: [], reasons: {}, answers: [],
        completeness: null, complete: false, spec: null, note: '',
      };
      await loadQuestionnaireTemplate();
      render();
    } catch (e) { alert(e.message); }
  };

  loadProjects();
}

async function loadQuestionnaireTemplate() {
  try {
    const { template } = await api('/questionnaire/template');
    state.intake.tpl = template;
  } catch (e) {
    alert('加载问卷模板失败：' + e.message);
  }
}

// ---------- 模块一 · 立项问卷向导（取代原 needs-intake 定向问诊）----------
// 流程：初始输入 → 智能体与问卷逐题比对完整性 → 只补缺失题 → 确认生成 NeedsSpec
function renderIntakeWizard() {
  const it = state.intake;
  if (!it) { $app.innerHTML = '<div class="empty">请先从首页创建一个立项。</div>'; return; }
  const title = esc(state.project?.title || '立项');
  const covered = it.covered || [];
  const tplQuestions = (it.tpl && it.tpl.questions) || [];

  // 完成页：问卷已完整，展示逐题结果并生成 NeedsSpec
  if (it.complete) {
    const items = tplQuestions.map(q => {
      const a = (it.answers || []).find(x => x.id === q.id);
      const c = covered.find(x => x.id === q.id);
      const opt = q.kind === 'choice' ? (q.options || []).find(o => o.value === (a && a.value)) : null;
      const val = a ? (opt ? opt.label : a.value) : '';
      return { q, val, fromInitial: !!(c && (!a || a.evidence)), evidence: c ? c.evidence : '' };
    }).filter(x => x.val);
    $app.innerHTML = `
    <div class="topbar">
      <div class="title" id="btn-back" style="cursor:pointer">← ${title}</div>
      <div class="right"><span class="tag ok">问卷完整</span></div>
    </div>
    ${steps({ intakeConfirmed: true })}
    <div class="card">
      <h2>✅ 问卷完整，NeedsSpec 已就绪</h2>
      <p class="notice">智能体比对模式：<strong>${esc(it.mode === 'llm' ? 'LLM 智能体语义比对' : '规则比对智能体（降级路径）')}</strong>；
      问卷共 ${it.questionCount || tplQuestions.length} 题，初始输入已覆盖 ${covered.length} 题，
      用户补答 ${(it.answers || []).length - covered.length >= 0 ? (it.answers || []).length - covered.length : 0} 题。</p>
      ${items.map(x => `<div class="q">
        <div class="qgroup">${esc(x.q.label)} ${x.fromInitial ? '<span class="tag ok">初始输入已提供</span>' : '<span class="tag">问卷补答</span>'}</div>
        <div class="qtext">${esc(x.val)}</div>
        ${x.evidence ? `<div class="dtext" style="font-size:12px;color:var(--muted)">原文依据：${esc(x.evidence)}</div>` : ''}
      </div>`).join('')}
      <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn primary" id="btn-intake-done">确认，进入 SRS 分析 →</button>
        <button class="btn sm ghost" id="btn-intake-restart">重新比对</button>
      </div>
    </div>`;
    document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
    document.getElementById('btn-intake-restart').onclick = restartQuestionnaire;
    document.getElementById('btn-intake-done').onclick = async () => {
      try {
        await api('/questionnaire/complete', { method: 'POST', body: { projectId: it.projectId } });
        state.view = 'project';
        await loadDetail(it.projectId);
        render();
      } catch (e) { alert(e.message); }
    };
    return;
  }

  // 比对结果页：只渲染智能体判定「用户还没提供资料」的问题
  if (it.started && (it.questions || []).length) {
    $app.innerHTML = `
    <div class="topbar">
      <div class="title" id="btn-back" style="cursor:pointer">← ${title}</div>
      <div class="right"><span class="tag muted">立项问卷 · 智能体比对完成</span></div>
    </div>
    ${steps({ intakeConfirmed: false })}
    <div class="card">
      <h2>智能体比对结果：还需补充 ${it.questions.length} 题</h2>
      <p class="notice">${esc(it.note || '')} 问卷共 ${it.questionCount || tplQuestions.length} 题，
      初始输入已覆盖 <strong>${covered.length}</strong> 题；下面<strong>只列出你还缺的信息</strong>。</p>
      ${covered.length ? `<h3>✓ 初始输入已提供（${covered.length}）</h3>` + covered.map(c => {
        const q = tplQuestions.find(x => x.id === c.id);
        const opt = q && q.kind === 'choice' ? (q.options || []).find(o => o.value === c.value) : null;
        return `<div class="q"><div class="qgroup">${esc(q ? q.label : c.id)} <span class="tag ok">已覆盖</span></div>
          <div class="qtext">${esc(opt ? opt.label : c.value)}</div>
          <div class="dtext" style="font-size:12px;color:var(--muted)">原文依据：${esc(c.evidence || '')}${c.reason ? ' · ' + esc(c.reason) : ''}</div></div>`;
      }).join('') : ''}

      <h3>请补充以下资料（${it.questions.length} 题）</h3>
      ${it.questions.map(renderQuestionnaireItem).join('')}

      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn primary" id="btn-intake-submit">提交，检查问卷完整性</button>
        <button class="btn sm ghost" id="btn-intake-restart">重新比对</button>
      </div>
    </div>`;
    document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
    document.getElementById('btn-intake-submit').onclick = submitQuestionnaireAnswers;
    document.getElementById('btn-intake-restart').onclick = restartQuestionnaire;
    return;
  }

  // 起始页：只有初始输入，先让智能体比对，不直接弹问卷
  $app.innerHTML = `
  <div class="topbar">
    <div class="title" id="btn-back" style="cursor:pointer">← ${title}</div>
    <div class="right"><span class="tag muted">立项问卷</span></div>
  </div>
  ${steps({ intakeConfirmed: false })}
  <div class="card">
    <h2>开始立项问卷</h2>
    <p class="notice">先由智能体把你的初始描述与问卷模板逐题比对，检查问卷是否完整；
    只有<strong>你没提供的资料</strong>才会作为问题提出，不会先弹出整份问卷。</p>
    <div class="q"><div class="qgroup">你的初始描述</div><div class="qtext">${esc(it.initialText || '')}</div></div>
    <p class="dtext" style="margin-top:10px;color:var(--muted)">当前问卷模板：${esc(it.tpl?.title || '项目立项问卷')}
      （${tplQuestions.length} 题${tplQuestions.length ? '：' + tplQuestions.map(q => esc(q.label)).join(' / ') : ''}）</p>
    <div style="margin-top:14px"><button class="btn primary" id="btn-intake-start">开始，让智能体比对问卷 →</button></div>
  </div>`;
  document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
  document.getElementById('btn-intake-start').onclick = startIntake;
}

// 渲染单道问卷题（text / textarea / choice）
function renderQuestionnaireItem(q) {
  const current = ((state.intake.answers || []).find(a => a.id === q.id) || {}).value || '';
  let inputHtml;
  if (q.kind === 'choice') {
    inputHtml = `<select class="sel" data-qid="${esc(q.id)}">
      <option value="">— 请选择 —</option>
      ${(q.options || []).map(o => `<option value="${esc(o.value)}" ${current === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
    </select>`;
  } else if (q.kind === 'textarea') {
    inputHtml = `<textarea class="input" data-qid="${esc(q.id)}" rows="3" placeholder="${esc(q.hint || '')}">${esc(current)}</textarea>`;
  } else {
    inputHtml = `<input class="input" data-qid="${esc(q.id)}" placeholder="${esc(q.hint || '')}" value="${esc(current)}">`;
  }
  return `<div class="q" data-qcard="${esc(q.id)}">
    <div class="qgroup"><span class="tag danger">待补充</span> <span class="tag muted">${esc(q.label)}</span></div>
    <div class="qtext"><strong>${esc(q.question)}</strong></div>
    ${q.reason ? `<div class="dtext" style="margin:4px 0 6px;font-size:12px;color:var(--muted)">智能体判断：${esc(q.reason)}</div>` : ''}
    ${q.hint ? `<div class="dtext" style="margin:4px 0 6px;font-size:12px;color:var(--muted)">例如：${esc(q.hint)}</div>` : ''}
    ${inputHtml}
  </div>`;
}

// 第一次进入：初始输入 → 智能体比对完整性 → 只返回缺失题
async function startIntake() {
  const it = state.intake;
  const btn = document.getElementById('btn-intake-start');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>智能体比对中…'; }
  try {
    const r = await api('/questionnaire/start', { method: 'POST', body: {
      projectId: it.projectId, initialText: it.initialText,
    }});
    Object.assign(it, {
      started: true, mode: r.mode, note: r.note,
      templateVersion: r.templateVersion, questionCount: r.questionCount,
      covered: r.covered || [], questions: r.questions || [], reasons: r.reasons || {},
      answers: r.answers || [], completeness: r.completeness,
      complete: r.completeness.complete, spec: null,
    });
    render();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '开始，让智能体比对问卷 →'; }
    alert('问卷比对失败：' + e.message);
  }
}

// 提交补答 → 后端复核问卷完整性；仍有缺失则继续只问缺失题
async function submitQuestionnaireAnswers() {
  const it = state.intake;
  const answers = [];
  document.querySelectorAll('[data-qid]').forEach(el => {
    const v = (el.value || '').trim();
    if (v) answers.push({ id: el.dataset.qid, value: v });
  });
  if (!answers.length) { alert('请至少填写一题'); return; }
  const btn = document.getElementById('btn-intake-submit');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>复核中…'; }
  try {
    const r = await api('/questionnaire/answer', { method: 'POST', body: { projectId: it.projectId, answers } });
    it.answers = r.answers || [];
    it.questions = r.questions || [];
    it.reasons = r.reasons || {};
    it.completeness = r.completeness;
    it.complete = r.completeness.complete;
    it.spec = r.spec;
    render();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '提交，检查问卷完整性'; }
    alert(e.message);
  }
}

async function restartQuestionnaire() {
  const it = state.intake;
  try {
    await api('/questionnaire/restart', { method: 'POST', body: { projectId: it.projectId } });
    Object.assign(it, {
      started: false, covered: [], questions: [], reasons: {}, answers: [],
      completeness: null, complete: false, spec: null, note: '',
    });
    render();
  } catch (e) { alert(e.message); }
}

async function loadProjects() {
  try {
    const { projects } = await api('/projects');
    const el = document.getElementById('plist');
    if (!projects.length) { el.className = 'empty'; el.textContent = '还没有立项。先在上面创建一个。'; return; }
    el.className = '';
    el.innerHTML = projects.map(p => `
      <div class="q" style="cursor:pointer" onclick="openProject('${p.id}')">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div><strong>${esc(p.title)}</strong> <span class="tag muted">${TYPE_LABEL[p.type] || p.type}</span></div>
          <span class="tag ${p.status === 'killed' ? 'danger' : p.status === 'exported' ? 'ok' : ''}">${STATUS_LABEL[p.status] || p.status}</span>
        </div>
        <div class="dtext" style="margin-top:4px">${esc((p.problemStatement || '').slice(0, 80))}${(p.problemStatement || '').length > 80 ? '…' : ''}</div>
      </div>`).join('');
  } catch (e) {
    document.getElementById('plist').textContent = e.message;
  }
}

window.openProject = async (id) => {
  state.view = 'project'; state.project = { id };
  await loadDetail(id);
  // 统一走「立项问卷 → SRS 分析 → SDD 生成」链路，不再触发旧版问诊（clarify）
  render();
};

async function loadDetail(id) {
  const d = await api('/projects/' + id);
  state.detail = d; state.project = d.project;
}

// ---------- 项目页 ----------
function renderProject() {
  const p = state.detail.project;
  // 旧版细化问诊（clarify）UI 已停用，保留模板代码仅为极老项目数据兼容
  const c = null;
  const diff = state.detail.diff;
  const sprint = state.detail.sprint;
  const art = state.detail.artifact;
  const qs = state.detail.questions || [];
  const contras = state.detail.contradictions || [];

  $app.innerHTML = `
  <div class="topbar">
    <div class="title" style="cursor:pointer" id="btn-back">← ${esc(p.title)}</div>
    <div class="right">
      <span class="tag muted">${TYPE_LABEL[p.type]}</span>
      <span class="tag ${p.status === 'killed' ? 'danger' : p.status === 'exported' ? 'ok' : ''}">${STATUS_LABEL[p.status]}</span>
    </div>
  </div>
  ${steps(p)}

  <div class="card">
    <h3 style="margin-top:0">初始描述（基准，只读）</h3>
    <div class="dtext" style="white-space:pre-wrap">${esc(p.problemStatement)}</div>
    ${(state.detail.intake && state.detail.intake.questionnaire) ? (() => {
      const q = state.detail.intake.questionnaire;
      return `<div class="pill-row" style="margin-top:8px">
        <span class="tag">立项问卷 ${q.questionCount} 题</span>
        <span class="tag ok">初始输入覆盖 ${(q.initialCovered || []).length} 题</span>
        <span class="tag muted">补答 ${(q.answersFromUser || []).length} 题</span>
        <span class="tag muted">${q.compareMode === 'llm' ? 'LLM 智能体比对' : '规则比对（降级）'}</span>
      </div>`;
    })() : ''}
  </div>

  <!-- ===== 模块一 · 立项问卷状态 ===== -->
  <div class="card">
    <h2 style="margin-top:0">模块一 · 立项问卷 <span class="tag ${p.intakeConfirmed ? 'ok' : p.intakeStatus ? 'warn' : 'muted'}">${p.intakeConfirmed ? '已确认' : p.intakeStatus ? '进行中' : '未开始'}</span></h2>
    <div class="dtext">智能体比对初始描述与问卷完整性，只追问缺失信息；共 ${p.intakeHistoryCount || 0} 条记录。</div>
    ${p.intakeConfirmed
      ? `<div class="pill-row" style="margin-top:10px"><span class="tag ok">NeedsSpec 已确认，可进入 SRS 分析</span></div>`
      : `<div class="pill-row" style="margin-top:10px"><button class="btn" id="btn-goto-intake">${p.intakeStatus ? '继续填写问卷' : '开始填写问卷'} →</button></div>`}
  </div>

  <!-- ===== 模块二 · SRS 分析 ===== -->
  ${p.intakeConfirmed ? `<div class="card">
    <h2 style="margin-top:0">模块二 · SRS 分析 <span class="tag ${p.srsConfirmed ? 'ok' : p.srsReady ? 'warn' : 'muted'}">${p.srsConfirmed ? '已确认' : p.srsReady ? '待确认' : '未开始'}</span></h2>
    <p class="notice">PM + 架构师 双子 agent 消费立项问卷成果（NeedsSpec），产出结构化 SRS（用户故事 / 功能需求 / 验收准则 / 架构决策 / 模块边界）。</p>
    ${renderSrsSummary()}
    <div class="pill-row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
      ${!p.srsReady ? `<button class="btn primary" id="btn-srs-analyze">开始 SRS 分析 →</button>`
        : p.srsConfirmed
          ? `<span class="tag ok">SRS 已确认，可生成 SDD</span>`
          : `<button class="btn primary" id="btn-srs-confirm">确认 SRS，进入 SDD →</button>
             <button class="btn" id="btn-srs-view">查看完整 SRS</button>`}
    </div>
  </div>` : ''}

  <!-- ===== 模块三 · SDD 文件群 ===== -->
  ${p.srsReady ? `<div class="card">
    <h2 style="margin-top:0">模块三 · SDD 文件群 <span class="tag ${p.sddConfirmed ? 'ok' : p.sddReady ? 'warn' : 'muted'}">${p.sddConfirmed ? '已确认' : p.sddReady ? '待确认' : '未开始'}</span></h2>
    <p class="notice">5 个专职 agent（文档/提案/契约/设计/规划）串行产出编码级文件群：AGENTS.md + specs/（README/proposal/data-model/api-spec/design/tasks）。</p>
    ${renderSddSummary()}
    <div class="pill-row" style="margin-top:12px;flex-wrap:wrap;gap:10px">
      ${!p.sddReady ? `<button class="btn primary" id="btn-sdd-generate">生成 SDD 文件群 →</button>`
        : `<button class="btn" id="btn-sdd-view">查看文件群</button>
           ${p.sddConfirmed
             ? `<span class="tag ok">已确认</span>
                <button class="btn primary" id="btn-sdd-export">导出全部文件</button>
                <button class="btn" id="btn-sdd-verify">AI 编码后验收 →</button>
                <button class="btn" id="btn-sdd-delta">提交规范增量</button>`
             : `<button class="btn primary" id="btn-sdd-confirm">确认 SDD，标记可导出</button>`}`}
    </div>
    ${p.sddLastVerification ? `<div class="dtext" style="margin-top:10px">最近验收：<span class="tag ${p.sddLastVerification === 'pass' ? 'ok' : 'warn'}">${p.sddLastVerification}</span></div>` : ''}
    ${p.sddPendingDeltas ? `<div class="dtext" style="margin-top:6px;color:var(--warn)">待合并增量：${p.sddPendingDeltas} 条</div>` : ''}
  </div>` : ''}

  ${p.status === 'killed' ? `<div class="card"><span class="tag danger">已 Kill</span> <span class="dtext">该项目已终止，按设计禁止生成 SDD。</span></div>` : ''}

  <!-- 问诊区 -->
  ${c && !diff ? `
  <div class="card">
    <h2>问诊 · 第 ${(c.rounds || 0) + 1} 轮</h2>

    <div class="notice" style="margin-bottom:10px">
      <strong>关键项满足度</strong>（三组全满足即停止）：
      <div class="pill-row" style="margin-top:6px">
        ${['acceptance', 'boundary', 'constraint'].map(g => {
          const label = { acceptance: '验收判据', boundary: '范围边界', constraint: '技术约束' }[g];
          const owner = g === 'constraint' ? '架构视角' : '产品视角';
          const sat = (state.detail.satisfiedGroups || []).includes(g);
          return `<span class="tag ${sat ? 'ok' : 'warn'}" title="${owner}">${owner} · ${label}：${sat ? '已满足' : '未满足'}</span>`;
        }).join('')}
      </div>
      ${(state.detail.stopReady) ? '<div class="notice" style="color:var(--ok);margin-top:8px">三组关键项已满足，可以生成前后对比了。</div>' : ''}
      ${state.detail.degraded ? '<div class="notice" style="color:var(--warn);margin-top:6px">模型不可用，本轮使用降级模板问句（配置 LLM 后自动个性化）。</div>' : ''}
    </div>

    <label>你的目标判据（怎么算做成了？要可量化）</label>
    <div class="row">
      <input class="input" id="metric-expr" placeholder="例如：每周净省时 ≥ 30 分钟" value="${esc(c.motive.successMetric.expression || '')}">
      <input class="input" id="metric-steps" type="number" placeholder="可接受最多几步操作" value="${c.motive.acceptedCost.maxStepsPerUse || ''}">
    </div>
    <button class="btn sm" id="btn-metric" style="margin-top:8px">设定判据</button>

    ${contras.length ? `<h3>发现的矛盾（需你裁决）</h3>` + contras.map((x, i) => `
      <div class="contra ${x.severity === 'soft' ? 'soft' : ''}">
        <div class="ct">${x.severity === 'hard' ? '硬冲突' : '需注意'} · ${esc(x.message)}</div>
        ${(x.options || []).map(o => `<div class="opt"><button class="btn sm" onclick="resolveContra(${i},'${esc(o.text)}')">${esc(o.text)}</button></div>`).join('')}
      </div>`).join('') : ''}

    <h3>智能体提问（按你这项需求定制，双视角：产品为主、架构为约束）</h3>
    ${qs.length ? qs.map(q => `
      <div class="q">
        <div class="qgroup">
          <span class="tag ${q.view === 'architecture' ? 'warn' : ''}">${q.view === 'architecture' ? '架构视角' : '产品视角'}</span>
          <span class="tag muted">${{acceptance:'验收判据',boundary:'范围边界',constraint:'技术约束'}[q.targetGroup] || q.targetGroup}</span>
          ${q.targetSection ? `<span class="dtext">→ ${esc(q.targetSection)}</span>` : ''}
        </div>
        <div class="qtext">${esc(q.question)}</div>
        ${q.reason ? `<div class="dtext" style="margin:2px 0 6px;font-size:12px">${esc(q.reason)}</div>` : ''}
        <input class="input" data-qid="${esc(q.id)}" data-target-group="${esc(q.targetGroup)}" placeholder="按实际情况写，越具体越好">
      </div>`).join('') : '<div class="empty">本轮无新问题，可以生成对比确认了。</div>'}

    <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn primary" id="btn-answer">提交本轮回答（智能体生成下一轮）</button>
      <button class="btn" id="btn-makediff">生成前后对比 →</button>
    </div>
    <p class="notice">循环直到三组关键项全满足；停止后进入前后对比确认。</p>
  </div>` : ''}

  <!-- 对比确认区 -->
  ${diff ? `
  <div class="card">
    <h2>前后对比确认</h2>
    <p class="notice">初始需求 → 当前病历，共 ${diff.items.length} 项，其中 ${diff.items.length - diff.unchangedCount} 项有变化。每条变化必须带证据；无证据的 AI 改写会标红。</p>
    ${diff.items.map(it => `
      <div class="diffitem ${!it.evidence ? 'red' : ''}">
        <div class="head">
          <span class="dim">${esc(it.dimension)}</span>
          <span>
            <span class="tag ${!it.evidence ? 'danger' : it.changeType === 'unchanged' ? 'muted' : ''}">${CHANGE_LABEL[it.changeType] || it.changeType}</span>
            <span class="tag muted">${BY_LABEL[it.changedBy] || it.changedBy}</span>
            ${it.verdict !== 'pending' ? `<span class="tag ok">${it.verdict === 'keep_new' ? '已保留' : it.verdict === 'revert' ? '已回退' : '已修改'}</span>` : ''}
          </span>
        </div>
        <div class="dtext">初始：${esc(it.initialText)}</div>
        <div class="dtext final">最终：${esc(it.finalText)}</div>
        ${it.evidence ? `<div class="ev">证据：${esc(it.evidence.kind)} · ${esc(it.evidence.quote || it.evidence.ref)}</div>` : `<div class="ev" style="color:var(--danger)">无证据引用 —— 此为 AI 自行改写，需你裁决</div>`}
        ${it.verdict === 'pending' ? `<div class="pill-row" style="margin-top:8px">
          <button class="btn sm" onclick="verdict('${esc(it.dimension)}','keep_new')">保留新表述</button>
          <button class="btn sm" onclick="verdict('${esc(it.dimension)}','revert')">回退原表述</button>
          <button class="btn sm" onclick="verdictEdit('${esc(it.dimension)}')">我要改</button>
        </div>` : ''}
      </div>`).join('')}
    <div style="margin-top:12px">
      ${diff.allConfirmed
        ? `<span class="tag ok">全部已确认</span> <button class="btn primary" id="btn-gosprint" style="margin-left:8px">进入下一步 →</button>`
        : `<span class="tag warn">还有 ${diff.items.filter(i => i.verdict === 'pending').length} 项待确认，全部确认后才能继续</span>`}
    </div>
  </div>` : ''}

  <!-- 冲刺区 -->
  ${sprint && p.status !== 'killed' ? `
  <div class="card">
    <h2>基石冲刺结论 <span class="tag muted">v${sprint.version}</span></h2>
    <h3>创始假设</h3>
    <div class="dtext final" style="background:#f8f9fa;padding:10px;border-radius:8px">${esc(sprint.foundingHypothesis)}</div>
    <h3>假设（未验证）</h3>
    ${(sprint.assumptions || []).map(a => `<div class="q"><strong>${esc(a.id)}</strong> ${esc(a.claim)} <span class="tag warn">${esc(a.evidenceStatus)}</span></div>`).join('')}
    <h3>验证实验</h3>
    ${(sprint.experiments || []).map(e => `<div class="q">
      <div><strong>${esc(e.id)}</strong> ${esc(e.method)}</div>
      <div class="dtext">对象：${esc(e.audience)}</div>
      <div class="dtext">成功判据：${esc(e.successCriteria)}</div>
      <div class="dtext">止损条件：${esc(e.stopCondition)}</div>
    </div>`).join('')}
    <p class="notice" style="color:var(--warn)">${esc(sprint.disclaimer)}</p>
    <h3>你的裁决（仅你可写）</h3>
    ${sprint.userDecision === 'pending' ? `<div class="pill-row">
      <button class="btn" onclick="decide('pivot')">Pivot · 换假设重来</button>
      <button class="btn danger" onclick="decide('kill')">Kill · 终止</button>
      <button class="btn primary" onclick="decide('proceed')">Proceed · 进入 SDD</button>
    </div>` : `<div><span class="tag ${sprint.userDecision === 'proceed' ? 'ok' : sprint.userDecision === 'kill' ? 'danger' : ''}">你已裁决：${sprint.userDecision}</span></div>`}
  </div>` : ''}

  <!-- 生成 / 导出区 -->
  ${diff && diff.allConfirmed && p.status !== 'killed' ? `
  <div class="card">
    <h2>阶段1 SDD</h2>
    ${art ? `
      ${art.files.map(f => `<div class="filehead">${esc(f.path)}</div><div class="filepreview">${esc(f.content)}</div>`).join('')}
      <div class="pill-row">
        ${art.stage1ConfirmedBy
          ? `<span class="tag ok">已确认，可导出</span>
             <button class="btn primary" onclick="downloadFiles()">下载全部文件</button>`
          : `<button class="btn primary" id="btn-confirm">确认阶段1 并标记可导出</button>`}
      </div>
    ` : `
      <p class="notice">将生成 AGENTS.md 与 specs/proposal.md（阶段1 白名单文件）。</p>
      ${p.type === 'external' && (!sprint || sprint.userDecision !== 'proceed')
        ? `<span class="tag warn">对外项目需先完成冲刺并点 Proceed</span>`
        : `<button class="btn primary" id="btn-gen1">生成阶段1</button>`}
      ${p.type !== 'external' && !sprint ? `<button class="btn" id="btn-sprint" style="margin-left:8px">先做基石冲刺（可选）</button>` : ''}
    `}
  </div>` : ''}

  <!-- 调用追踪 -->
  <div class="card">
    <h2>模型调用记录（LLMCallTrace）</h2>
    <div id="tracebox" class="dtext">加载中…</div>
  </div>`;

  document.getElementById('btn-back').onclick = () => { state.view = 'home'; state.detail = null; render(); };

  // ===== 模块一 · 继续填写立项问卷（从服务端恢复问卷会话）=====
  const bgIntake = document.getElementById('btn-goto-intake');
  if (bgIntake) bgIntake.onclick = async () => {
    state.view = 'intake';
    state.intake = {
      projectId: p.id, initialText: p.problemStatement || '', tpl: state.intake?.tpl || null,
      started: false, covered: [], questions: [], reasons: {}, answers: [],
      completeness: null, complete: false, spec: null, note: '',
    };
    try {
      const s = await api('/questionnaire/state/' + p.id);
      if (s.started) {
        Object.assign(state.intake, {
          started: true, mode: s.session.compareMode,
          note: '已从服务端恢复问卷会话，可继续补充缺失信息。',
          templateVersion: s.session.templateVersion,
          questionCount: (s.session.answers || []).length + (s.questions || []).length,
          covered: (s.session.compareResult || {}).answered || [],
          answers: s.session.answers || [], questions: s.questions || [],
          reasons: {}, completeness: s.completeness, complete: s.completeness.complete,
        });
      }
    } catch (e) { /* 未开始比对则走起始页 */ }
    if (!state.intake.tpl) await loadQuestionnaireTemplate();
    render();
  };

  // ===== 模块二 · SRS 分析 =====
  const bsrs = document.getElementById('btn-srs-analyze');
  if (bsrs) bsrs.onclick = async () => {
    bsrs.disabled = true; bsrs.innerHTML = '<span class="spin"></span>双子 agent 分析中…';
    try { await api('/srs/analyze', { method: 'POST', body: { projectId: p.id } }); await refresh(); render(); }
    catch (e) { alert(e.message); bsrs.disabled = false; bsrs.textContent = '开始 SRS 分析 →'; }
  };
  const bsrsC = document.getElementById('btn-srs-confirm');
  if (bsrsC) bsrsC.onclick = async () => {
    try { await api('/srs/confirm', { method: 'POST', body: { projectId: p.id } }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };
  const bsrsV = document.getElementById('btn-srs-view');
  if (bsrsV) bsrsV.onclick = () => { viewSrsModal(); };

  // ===== 模块三 · SDD 文件群 =====
  const bsdd = document.getElementById('btn-sdd-generate');
  if (bsdd) bsdd.onclick = async () => {
    bsdd.disabled = true; bsdd.innerHTML = '<span class="spin"></span>5 agent 流水线生成中…';
    try { await api('/sdd/generate', { method: 'POST', body: { projectId: p.id } }); await refresh(); render(); }
    catch (e) { alert(e.message); bsdd.disabled = false; bsdd.textContent = '生成 SDD 文件群 →'; }
  };
  const bsddC = document.getElementById('btn-sdd-confirm');
  if (bsddC) bsddC.onclick = async () => {
    try { await api('/sdd/confirm', { method: 'POST', body: { projectId: p.id } }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };
  const bsddV = document.getElementById('btn-sdd-view');
  if (bsddV) bsddV.onclick = () => { viewSddModal(); };
  const bsddE = document.getElementById('btn-sdd-export');
  if (bsddE) bsddE.onclick = () => { downloadSdd(); };
  const bsddVf = document.getElementById('btn-sdd-verify');
  if (bsddVf) bsddVf.onclick = () => { viewVerifyModal(); };
  const bsddD = document.getElementById('btn-sdd-delta');
  if (bsddD) bsddD.onclick = () => { viewDeltaModal(); };

  const bm = document.getElementById('btn-metric');
  if (bm) bm.onclick = async () => {
    try {
      await api(`/projects/${p.id}/clarify/metric`, { method: 'POST', body: {
        expression: document.getElementById('metric-expr').value.trim(),
        maxStepsPerUse: Number(document.getElementById('metric-steps').value) || null,
      }});
      await refresh(); render();
    } catch (e) { alert(e.message); }
  };

  const ba = document.getElementById('btn-answer');
  if (ba) ba.onclick = async () => {
    const inputs = document.querySelectorAll('[data-qid]');
    const answers = [];
    inputs.forEach(el => { if (el.value.trim()) answers.push({ id: el.dataset.qid, value: el.value.trim(), targetGroup: el.dataset.targetGroup || '' }); });
    if (!answers.length) { alert('至少回答一个问题'); return; }
    try {
      await api(`/projects/${p.id}/clarify/answer`, { method: 'POST', body: { answers } });
      await refresh(); render();
    } catch (e) { alert(e.message); }
  };

  const bd = document.getElementById('btn-makediff');
  if (bd) bd.onclick = async () => {
    try { await api(`/projects/${p.id}/diff`, { method: 'POST' }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };

  const bg = document.getElementById('btn-gosprint');
  if (bg) bg.onclick = async () => {
    try { await api(`/projects/${p.id}/sprint`, { method: 'POST' }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };

  const bs = document.getElementById('btn-sprint');
  if (bs) bs.onclick = async () => {
    try { await api(`/projects/${p.id}/sprint`, { method: 'POST' }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };

  const bg1 = document.getElementById('btn-gen1');
  if (bg1) bg1.onclick = async () => {
    bg1.disabled = true; bg1.innerHTML = '<span class="spin"></span>生成中（含 schema 校验重试）…';
    try { await api(`/projects/${p.id}/stage1`, { method: 'POST' }); await refresh(); render(); }
    catch (e) { alert(e.message); bg1.disabled = false; bg1.textContent = '生成阶段1'; }
  };

  const bc = document.getElementById('btn-confirm');
  if (bc) bc.onclick = async () => {
    try { await api(`/projects/${p.id}/stage1/confirm`, { method: 'POST' }); await refresh(); render(); }
    catch (e) { alert(e.message); }
  };

  loadTrace();
}

async function refresh() {
  const id = state.project.id;
  await loadDetail(id);
  state.detail = await api('/projects/' + id);
  state.project = state.detail.project;
}

// ---------- 模块二/三 · 内联摘要渲染 ----------
function renderSrsSummary() {
  const srs = state.detail.srs;
  if (!srs) return '<div class="dtext" style="color:var(--muted)">尚未生成 SRS。</div>';
  const pm = srs.pm || {}, arch = srs.arch || {};
  const rows = [
    ['交付形式', srs.deliverForm || '—'],
    ['复杂度', (srs.gearLabel || '') + ' (' + (srs.gear ?? 0).toFixed(2) + ')'],
    ['架构决策', (arch.architectureDecision || '—') + (arch.architectureReason ? ' · ' + arch.architectureReason : '')],
    ['用户故事', (pm.userStories || []).length + ' 条'],
    ['功能需求', (pm.functionalRequirements || []).length + ' 条'],
    ['验收准则', (pm.acceptanceCriteria || []).length + ' 条'],
    ['模块', (arch.modules || []).length + ' 个'],
    ['数据实体', (arch.dataEntities || []).length + ' 个'],
    ['风险', (arch.risks || []).length + ' 项'],
  ];
  const scopeOut = pm.scopeOut || [];
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin-top:8px">
      ${rows.map(([k, v]) => `<div><div style="font-size:12px;color:var(--muted)">${esc(k)}</div><div style="font-size:13px">${esc(v)}</div></div>`).join('')}
    </div>
    ${srs.degraded ? '<div class="notice" style="color:var(--warn);margin-top:8px">⚠️ 模型不可用，本版为降级模板输出（配置 LLM 后重新分析可获个性化结果）。</div>' : ''}
    ${scopeOut.length ? `<div style="margin-top:8px"><span style="font-size:12px;color:var(--muted)">范围外：</span>${scopeOut.map(s => `<span class="tag muted">${esc(s)}</span>`).join(' ')}</div>` : ''}
  `;
}

function renderSddSummary() {
  const sdd = state.detail.sdd;
  if (!sdd) return '<div class="dtext" style="color:var(--muted)">尚未生成 SDD 文件群。</div>';
  const files = sdd.files || [];
  const agentLabel = { doc: '文档官', proposal: '提案官', contract: '契约官', design: '设计官', tasks: '规划官', verify: '验收官' };
  return `
    <div style="margin-top:8px;font-size:13px">共 <strong>${files.length}</strong> 份文件${sdd.degraded ? ' <span class="tag warn">降级</span>' : ''}</div>
    <div style="margin-top:6px">${files.map(f => `<div style="padding:3px 0;border-bottom:1px solid var(--border-tertiary)"><span class="tag muted">${agentLabel[f.agent] || f.agent}</span> <span style="font-family:monospace;font-size:12px">${esc(f.path)}</span> <span style="color:var(--muted);font-size:12px">(${f.content.length} 字)</span></div>`).join('')}</div>
  `;
}

window.verdict = async (dimension, v) => {
  try {
    await api(`/projects/${state.project.id}/diff/verdicts`, { method: 'POST', body: { verdicts: [{ dimension, verdict: v }] } });
    await refresh(); render();
  } catch (e) { alert(e.message); }
};

window.verdictEdit = async (dimension) => {
  const txt = prompt('请输入你希望的表述：');
  if (!txt) return;
  try {
    await api(`/projects/${state.project.id}/diff/verdicts`, { method: 'POST', body: { verdicts: [{ dimension, verdict: 'edited', verdictText: txt }] } });
    await refresh(); render();
  } catch (e) { alert(e.message); }
};

window.resolveContra = async (idx, text) => {
  try {
    await api(`/projects/${state.project.id}/clarify/resolve`, { method: 'POST', body: { message: text } });
    await refresh(); render();
  } catch (e) { alert(e.message); }
};

window.decide = async (d) => {
  const msg = d === 'kill' ? '确定终止该项目？此操作不可撤销，且该项目禁止再生成 SDD。' :
              d === 'proceed' ? '确认进入 SDD 阶段1？' : '确认 Pivot，重新生成一版假设？';
  if (!confirm(msg)) return;
  try { await api(`/projects/${state.project.id}/sprint/decision`, { method: 'POST', body: { decision: d } }); await refresh(); render(); }
  catch (e) { alert(e.message); }
};

window.downloadFiles = async () => {
  try {
    const { files } = await api(`/projects/${state.project.id}/export`);
    for (const f of files) {
      const name = f.path.replace(/\//g, '_');
      const blob = new Blob([f.content], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      URL.revokeObjectURL(a.href);
      await new Promise(r => setTimeout(r, 300));
    }
  } catch (e) { alert(e.message); }
};

// ---------- 模块二/三 · 模态查看与操作 ----------
function showModal(html) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.innerHTML = `<div class="modal">${html}</div>`;
  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  document.body.appendChild(modal);
  const close = modal.querySelector('[data-close]');
  if (close) close.onclick = () => modal.remove();
  return modal;
}

function viewSrsModal() {
  const srs = state.detail.srs;
  if (!srs) return alert('尚无 SRS');
  const files = srs.files || [];
  showModal(`
    <div class="modal-head"><strong>SRS 文档群</strong><button class="btn sm ghost" data-close>✕</button></div>
    <div class="modal-body">
      ${files.map(f => `<div class="filehead">${esc(f.path)}</div><div class="filepreview">${esc(f.content)}</div>`).join('')}
    </div>`);
}

function viewSddModal() {
  const sdd = state.detail.sdd;
  if (!sdd) return alert('尚无 SDD');
  const files = sdd.files || [];
  showModal(`
    <div class="modal-head"><strong>SDD 文件群（${files.length} 份）</strong><button class="btn sm ghost" data-close>✕</button></div>
    <div class="modal-body">
      ${files.map(f => `<div class="filehead">${esc(f.path)} <span class="tag muted">${esc(f.agent || '')}</span></div><div class="filepreview">${esc(f.content)}</div>`).join('')}
      ${(sdd.deltas || []).length ? `<div class="dtext" style="margin-top:10px;color:var(--muted)">增量：${sdd.deltas.length} 条（${sdd.deltas.filter(d => d.status === 'applied').length} 已应用）</div>` : ''}
    </div>`);
}

async function downloadSdd() {
  try {
    const r = await api(`/sdd/${state.project.id}/export`);
    const all = [...(r.files || []), ...(r.srsFiles || [])];
    if (!all.length) return alert('无文件可导出');
    for (const f of all) {
      const name = f.path.replace(/\//g, '_');
      const blob = new Blob([f.content], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.click();
      URL.revokeObjectURL(a.href);
      await new Promise(r => setTimeout(r, 250));
    }
  } catch (e) { alert(e.message); }
}

function viewVerifyModal() {
  const modal = showModal(`
    <div class="modal-head"><strong>AI 编码后三层验收</strong><button class="btn sm ghost" data-close>✕</button></div>
    <div class="modal-body">
      <p class="notice">对照 proposal.md 验收需求、api-spec.yaml 跑契约测试、design.md 做架构审查。填写编码后的实现情况，验收官逐条判定 PASS/FAIL/PARTIAL。</p>
      <label>实现摘要</label><textarea class="input" id="vf-summary" rows="3" placeholder="例如：已实现粘贴要点和生成周报，导出功能未做"></textarea>
      <label>已实现接口（每行一个，格式 method path）</label><textarea class="input" id="vf-endpoints" rows="2" placeholder="POST /api/report/generate&#10;GET /api/report/list"></textarea>
      <label>已实现数据实体（每行一个，格式 名称:字段1,字段2）</label><textarea class="input" id="vf-entities" rows="2" placeholder="周报记录:id,content,created_at"></textarea>
      <label>实现备注（每行一条）</label><textarea class="input" id="vf-notes" rows="2" placeholder="暂未实现导出"></textarea>
      <div style="margin-top:12px"><button class="btn primary" id="vf-run">运行三层验收</button></div>
      <div id="vf-result" style="margin-top:12px"></div>
    </div>`);
  document.getElementById('vf-run').onclick = async () => {
    const summary = document.getElementById('vf-summary').value.trim();
    if (!summary) return alert('请填写实现摘要');
    const endpoints = document.getElementById('vf-endpoints').value.split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { const [method, path] = l.split(/\s+/); return { method: method || 'GET', path: path || '' }; });
    const entities = document.getElementById('vf-entities').value.split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { const [name, fields] = l.split(':'); return { name: name || '', fields: (fields || '').split(',').map(s => s.trim()).filter(Boolean) }; });
    const notes = document.getElementById('vf-notes').value.split('\n').map(l => l.trim()).filter(Boolean);
    const btn = document.getElementById('vf-run');
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>验收中…';
    try {
      const r = await api('/sdd/verify', { method: 'POST', body: { projectId: state.project.id, impl: { summary, endpoints, entities, modules: [], notes } } });
      document.getElementById('vf-result').innerHTML = `
        <div class="tag ${r.verdict === 'pass' ? 'ok' : 'warn'}">总体：${r.verdict}</div>
        <div class="filepreview" style="margin-top:8px;max-height:300px;overflow:auto">${esc(r.verification)}</div>`;
      btn.disabled = false; btn.textContent = '运行三层验收';
      await refresh(); render();
    } catch (e) { alert(e.message); btn.disabled = false; btn.textContent = '运行三层验收'; }
  };
}

function viewDeltaModal() {
  const modal = showModal(`
    <div class="modal-head"><strong>提交规范增量（边实现边补充规范）</strong><button class="btn sm ghost" data-close>✕</button></div>
    <div class="modal-body">
      <p class="notice">实现中发现某规范要改，只提交变更部分，不重写全文。ADDED/MODIFIED/REMOVED 三种操作，章节级合并回主规范。</p>
      <div class="row">
        <select class="sel" id="dl-op"><option value="ADDED">ADDED 新增</option><option value="MODIFIED">MODIFIED 修改</option><option value="REMOVED">REMOVED 删除</option></select>
        <select class="sel" id="dl-file">
          <option value="specs/proposal.md">proposal.md</option>
          <option value="specs/data-model.md">data-model.md</option>
          <option value="specs/api-spec.yaml">api-spec.yaml</option>
          <option value="specs/design.md">design.md</option>
          <option value="specs/tasks.md">tasks.md</option>
        </select>
      </div>
      <label>章节（可选，定位插入点）</label><input class="input" id="dl-section" placeholder="例如：## 8. 风险与缓解">
      <label>变更内容</label><textarea class="input" id="dl-content" rows="4" placeholder="新增/修改/删除的具体内容"></textarea>
      <label>变更原因</label><input class="input" id="dl-reason" placeholder="例如：实现阶段发现性能瓶颈">
      <div style="margin-top:12px"><button class="btn primary" id="dl-submit">提交增量</button></div>
      <div id="dl-result" style="margin-top:10px"></div>
    </div>`);
  document.getElementById('dl-submit').onclick = async () => {
    const op = document.getElementById('dl-op').value;
    const file = document.getElementById('dl-file').value;
    const content = document.getElementById('dl-content').value.trim();
    if (!content) return alert('请填写变更内容');
    try {
      const r = await api('/sdd/delta', { method: 'POST', body: {
        projectId: state.project.id, op, file,
        section: document.getElementById('dl-section').value.trim() || undefined,
        content, reason: document.getElementById('dl-reason').value.trim() || '实现阶段发现', source: 'implementation',
      }});
      document.getElementById('dl-result').innerHTML = `<span class="tag ok">已提交</span> <span class="dtext">增量 ${r.delta.id.slice(0, 8)}（pending），确认后合并回主规范。</span>
        <div style="margin-top:8px"><button class="btn primary" id="dl-apply">合并到主规范</button></div>`;
      document.getElementById('dl-apply').onclick = async () => {
        try {
          await api('/sdd/delta/apply', { method: 'POST', body: { projectId: state.project.id, deltaId: r.delta.id } });
          document.getElementById('dl-result').innerHTML = '<span class="tag ok">已合并回主规范</span>';
          await refresh();
        } catch (e) { alert(e.message); }
      };
    } catch (e) { alert(e.message); }
  };
}

async function loadTrace() {
  try {
    const { traces, count } = await api('/trace');
    const el = document.getElementById('tracebox');
    if (!el) return;
    if (!traces.length) { el.textContent = '暂无调用。生成问诊/冲刺/SDD 时会记录模型、版本、重试次数与降级来源。'; return; }
    el.innerHTML = `<div class="notice">共 ${count} 次调用，最近 100 条：</div>` + traces.slice(0, 12).map(t => `
      <div style="font-size:12px;color:var(--muted);padding:4px 0;border-bottom:1px solid #f1f3f5">
        ${esc(t.ts.slice(0, 19).replace('T', ' '))} · ${esc(t.tag)} · ${esc(t.source)}/${esc(t.modelId)}
        · 重试 ${t.retryCount}${t.failoverFrom ? ` · 降级自 ${esc(t.failoverFrom)}` : ''}
      </div>`).join('');
  } catch (_) {}
}

async function boot() {
  state.boot = await api('/bootstrap');
}

// ---------- LLM 配置页：Profile（强度档）+ Agent 绑定 ----------
// 用户决策：按功能强度分档。strong 主备 2 份可互换（不降级），medium/fast 各 1 份。
// 每个 Agent 绑定一个档位；strong 主备互为 failover。
async function renderSettings() {
  state.loading = '加载配置中…';
  let profiles = [], agents = [], resolved = [];
  try {
    const p = await api('/llm-profiles'); profiles = p.profiles;
    const a = await api('/agent-bindings'); agents = a.agents;
    const r = await api('/llm-resolved'); resolved = r.resolved;
  } catch (e) { state.error = e.message; }
  state.loading = '';

  const sourceLabels = { platform_ark: '方舟（Volces）', platform_hunyuan: '混元（Tencent）', byok: '自定义 BYOK' };

  $app.innerHTML = `
  <div class="topbar">
    <div class="title">SDD 立项工作室</div>
    <div class="right">
      <button class="btn sm ghost" id="btn-to-setup">启动配置</button>
      <button class="btn sm ghost" id="btn-back">← 返回</button>
    </div>
  </div>
  ${state.notice ? `<p style="color:var(--success);font-size:13px;padding:0 16px">${esc(state.notice)}</p>` : ''}
  ${state.error ? `<p style="color:var(--danger);font-size:13px;padding:0 16px">${esc(state.error)}</p>` : ''}

  <div class="card">
    <h2>LLM 配置 · 按功能强度分档</h2>
    <p class="notice">强推理（PM/架构师/SDD）配主备 2 份可互换，不降级；中等（措辞/追问）与快速（配对/抽取）各 1 份。每个 Agent 绑定一个档位。</p>

    <h3 style="margin-top:18px">① 四个强度档位</h3>
    ${profiles.map(p => `
      <div style="border:1px solid var(--border-tertiary);border-radius:10px;padding:12px;margin:10px 0">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>${esc(p.label)}</strong>
          <span class="tag">${p.tier === 'strong' ? (p.role === 'primary' ? '主' : '备') : p.tier}</span>
          ${p.hasKey ? '<span class="tag" style="background:var(--success)">已配置</span>' : '<span class="tag">未配置</span>'}
        </div>
        <div style="font-size:12px;color:var(--muted)">${esc(p.desc)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
          <div><label>名称</label><input class="input" data-pf="${p.id}" data-f="name" value="${esc(p.name)}" placeholder="如 方舟-主"></div>
          <div><label>来源</label>
            <select class="sel" data-pf="${p.id}" data-f="source">
              ${Object.entries(sourceLabels).map(([k,v]) => `<option value="${k}" ${p.source===k?'selected':''}>${v}</option>`).join('')}
            </select>
          </div>
          <div style="grid-column:1/3"><label>Base URL</label><input class="input" data-pf="${p.id}" data-f="baseUrl" value="${esc(p.baseUrl)}" placeholder="https://.../v1"></div>
          <div><label>模型 ID</label><input class="input" data-pf="${p.id}" data-f="model" value="${esc(p.model)}" placeholder="doubao-seed-1-6"></div>
          <div><label>API Key ${p.hasKey ? `（当前 ${esc(p.apiKeyMasked)}）` : ''}</label><input class="input" type="password" data-pf="${p.id}" data-f="apiKey" placeholder="${p.hasKey ? '留空则不修改' : 'sk-...'}"></div>
        </div>
        <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button class="btn sm primary" data-save="${p.id}">保存档位</button>
          <button class="btn sm" data-test="${p.id}">测试连通</button>
          <span id="test-result-${p.id}" style="font-size:12px"></span>
        </div>
      </div>
    `).join('')}

    <h3 style="margin-top:24px">② Agent 绑定档位</h3>
    ${agents.map(a => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border-tertiary)">
        <div>
          <strong style="font-size:13px">${esc(a.label)}</strong>
          <div style="font-size:12px;color:var(--muted)">${esc(a.desc)} · 建议档：${a.tier}</div>
        </div>
        <select class="sel" data-agent="${a.key}" style="width:auto">
          ${profiles.map(p => `<option value="${p.id}" ${a.profileId===p.id?'selected':''}>${esc(p.label)}</option>`).join('')}
        </select>
      </div>
    `).join('')}
    <div style="margin-top:12px"><button class="btn primary" id="btn-save-agents">保存 Agent 绑定</button></div>

    <h3 style="margin-top:24px">③ 解析预览（各 Agent 实际用哪个）</h3>
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead><tr style="text-align:left;color:var(--muted)"><th>Agent</th><th>档位</th><th>源</th><th>模型</th><th>备</th></tr></thead>
      <tbody>
        ${resolved.map(r => `<tr style="border-top:1px solid var(--border-tertiary)">
          <td>${esc(r.label)}</td>
          <td>${esc(r.profileId || '兜底')}</td>
          <td>${esc(r.source)}</td>
          <td>${esc(r.model)}</td>
          <td>${r.hasFailover ? esc(r.failoverProfileId) : '—'}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <p class="notice" style="margin-top:8px">强推理档若主不可用，自动切到备档（互换），不会降级到中等/快速。</p>
  </div>`;

  document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
  const toSetup = document.getElementById('btn-to-setup');
  if (toSetup) toSetup.onclick = () => { state.view = 'setup'; render(); };

  // 保存单个档位
  document.querySelectorAll('[data-save]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.getAttribute('data-save');
      const get = f => (document.querySelector(`[data-pf="${id}"][data-f="${f}"]`) || {}).value || '';
      try {
        await api('/llm-profiles', { method: 'POST', body: {
          id, name: get('name'), source: get('source'),
          baseUrl: get('baseUrl'), model: get('model'),
          apiKey: get('apiKey'), // 留空则不改
        }});
        state.notice = '已保存'; renderSettings();
      } catch (e) { alert(e.message); }
    };
  });

  // 连通性测试：优先用表单里当前填的值（不强制先保存），没填 key 时回退到已保存档位
  document.querySelectorAll('[data-test]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.getAttribute('data-test');
      const out = document.getElementById('test-result-' + id);
      const get = f => (document.querySelector(`[data-pf="${id}"][data-f="${f}"]`) || {}).value || '';
      const saved = (profiles.find(x => x.id === id)) || {};
      const baseUrl = get('baseUrl') || saved.baseUrl;
      const model = get('model') || saved.model;
      const apiKey = get('apiKey'); // 留空则用已保存 key（后端 profileId 模式）

      if (out) { out.textContent = '测试中…'; out.style.color = 'var(--muted)'; }
      btn.disabled = true;

      try {
        let r;
        if (apiKey) {
          // 表单里填了新 key → 直接测这些值
          r = await api('/llm-test', { method: 'POST', body: { baseUrl, apiKey, model } });
        } else {
          // 没填新 key → 测已保存的档位
          r = await api('/llm-test', { method: 'POST', body: { profileId: id } });
        }
        if (out) {
          if (r.ok) {
            out.textContent = `✓ 连通（${r.ms}ms）· ${r.reply || 'OK'}`;
            out.style.color = 'var(--success)';
          } else {
            out.textContent = `✗ ${r.code || 'FAIL'} · ${r.error || '未知错误'}`;
            out.style.color = 'var(--danger)';
          }
        }
      } catch (e) {
        if (out) { out.textContent = '✗ ' + e.message; out.style.color = 'var(--danger)'; }
      } finally {
        btn.disabled = false;
      }
    };
  });

  // 保存 Agent 绑定
  document.getElementById('btn-save-agents').onclick = async () => {
    const bindings = agents.map(a => ({
      agentKey: a.key,
      profileId: (document.querySelector(`[data-agent="${a.key}"]`) || {}).value,
    }));
    try {
      await api('/agent-bindings', { method: 'POST', body: { bindings } });
      state.notice = 'Agent 绑定已保存'; renderSettings();
    } catch (e) { alert(e.message); }
  };
}

(async () => {
  try {
    await boot();
    // 免登录：未接入 LLM 时首屏显示接入配置页，已接入则直接进工作台
    state.view = state.boot.llmReady ? 'home' : 'setup';
    render();
  } catch (e) { $app.innerHTML = `<div class="card">启动失败：${esc(e.message)}</div>`; }
})();
