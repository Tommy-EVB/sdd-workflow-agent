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
  // 新链路：需求采集 → SRS 分析 → SDD 生成 → 导出（模块一/二/三）
  if (p.intakeStatus !== undefined && p.intakeStatus !== null) {
    const s = [
      { k: 'intake', t: '需求采集', on: true },
      { k: 'intakeDone', t: '采集完成', on: !!p.intakeConfirmed },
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

// ---------- 渲染入口 ----------
function render() {
  if (!state.boot) { $app.innerHTML = '<div class="empty"><span class="spin"></span>加载中…</div>'; return; }
  if (!state.boot.initialized) return renderInit();
  if (!state.boot.user) return renderLogin();
  if (state.view === 'home') return renderHome();
  if (state.view === 'intake') return renderIntakeWizard();
  if (state.view === 'settings') return renderSettings();
  return renderProject();
}

// ---------- 引导页：设置唯一管理员 ----------
function renderInit() {
  $app.innerHTML = `
  <div class="topbar"><div class="title">SDD 立项工作室</div><div class="right"><span class="tag">个人模式</span></div></div>
  <div class="card">
    <h2>初始化管理员账户</h2>
    <p class="notice">当前部署为「个人自用」模式：仅一个管理员账户，注册入口永久关闭。该账户拥有全部权限。</p>
    <label>邮箱</label><input class="input" id="init-email" type="email" placeholder="you@example.com">
    <label>密码（至少 6 位）</label><input class="input" id="init-pwd" type="password" placeholder="••••••">
    <label>显示名称</label><input class="input" id="init-name" placeholder="管理员">
    ${state.error ? `<p style="color:var(--danger);font-size:13px">${esc(state.error)}</p>` : ''}
    <div style="margin-top:16px"><button class="btn primary" id="btn-init">创建并进入</button></div>
  </div>`;
  document.getElementById('btn-init').onclick = async () => {
    state.error = '';
    try {
      await api('/admin/init', { method: 'POST', body: {
        email: document.getElementById('init-email').value.trim(),
        password: document.getElementById('init-pwd').value,
        displayName: document.getElementById('init-name').value.trim() || '管理员',
      }});
      await boot(); state.view = 'home'; render();
    } catch (e) { state.error = e.message; render(); }
  };
}

// ---------- 登录 ----------
function renderLogin() {
  $app.innerHTML = `
  <div class="topbar"><div class="title">SDD 立项工作室</div><div class="right"><span class="tag">个人模式</span></div></div>
  <div class="card" style="max-width:420px;margin:40px auto">
    <h2>管理员登录</h2>
    <p class="notice">本部署未开放注册。</p>
    <label>邮箱</label><input class="input" id="lg-email" type="email">
    <label>密码</label><input class="input" id="lg-pwd" type="password">
    ${state.error ? `<p style="color:var(--danger);font-size:13px">${esc(state.error)}</p>` : ''}
    <div style="margin-top:16px"><button class="btn primary" id="btn-login">登录</button></div>
  </div>`;
  const go = async () => {
    state.error = '';
    try {
      await api('/login', { method: 'POST', body: {
        email: document.getElementById('lg-email').value.trim(),
        password: document.getElementById('lg-pwd').value,
      }});
      await boot(); state.view = 'home'; render();
    } catch (e) { state.error = e.message; render(); }
  };
  document.getElementById('btn-login').onclick = go;
  document.getElementById('lg-pwd').onkeydown = e => { if (e.key === 'Enter') go(); };
}

// ---------- 首页：项目列表 + 新建 ----------
function renderHome() {
  $app.innerHTML = `
  <div class="topbar">
    <div class="title">SDD 立项工作室</div>
    <div class="right">
      <span>${esc(state.boot.user.displayName)}</span>
      <button class="btn sm ghost" id="btn-settings">LLM 配置</button>
      <button class="btn sm ghost" id="btn-logout">退出</button>
    </div>
  </div>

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

  document.getElementById('btn-logout').onclick = async () => {
    await api('/logout', { method: 'POST' }); await boot(); render();
  };
  document.getElementById('btn-settings').onclick = () => {
    state.view = 'settings'; render();
  };
  document.getElementById('btn-create').onclick = async () => {
    const title = document.getElementById('np-title').value.trim();
    const problem = document.getElementById('np-problem').value.trim();
    if (!title || !problem) { alert('标题与初始描述都需要填写'); return; }
    try {
      const { project } = await api('/projects', { method: 'POST', body: {
        title, type: document.getElementById('np-type').value, problemStatement: problem,
      }});
      state.project = project; state.view = 'intake';
      state.intake = { projectId: project.id, initialText: problem, deliverForm: '', tpl: null, spec: null, missing: [], stopReady: false };
      await loadIntakeTemplate();
      render();
    } catch (e) { alert(e.message); }
  };

  loadProjects();
}

async function loadIntakeTemplate() {
  try {
    const { template } = await api('/intake/template');
    state.intake.tpl = template;
  } catch (e) {
    alert('加载需求模板失败：' + e.message);
  }
}

// ---------- 需求采集向导（needs-intake）----------
function renderIntakeWizard() {
  const it = state.intake;
  if (!it || !it.tpl) { $app.innerHTML = '<div class="empty"><span class="spin"></span>加载中…</div>'; return; }

  // 分步：1=自由描述  2=补齐表单  3=劝退
  if (it.rejected) {
    // vibecoding 劝退页
    $app.innerHTML = `
    <div class="topbar">
      <div class="title" id="btn-back" style="cursor:pointer">← 返回</div>
      <div class="right"><span class="tag danger">不适用</span></div>
    </div>
    <div class="card">
      <h2>⚠️ 本流程暂不支持该类项目</h2>
      <p class="notice">${esc(it.rejectMessage || '本流程只服务软件应用。')}</p>
      <div style="margin-top:14px"><button class="btn primary" id="btn-retry">重新描述</button></div>
    </div>`;
    document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
    document.getElementById('btn-retry').onclick = () => { state.view = 'home'; render(); };
    return;
  }

  const items = it.tpl.items || [];
  const turnData = it.turn;
  const asks = (turnData && turnData.asks) || [];

  // 如果还有定向追问（blockers 未清零），渲染追问界面
  if (!it.stopReady && asks.length > 0) {
    // 已识别条目概览（折叠展示，让用户看到已确认了哪些）
    const confirmedSpec = (it.spec?.items || []).filter(s => s.status === 'confirmed');
    const ownerLabel = { product: '产品视角', architecture: '架构视角' };
    const kindLabel = { conflict: '矛盾裁决', inferred: '推断确认', missing: '待补充' };
    $app.innerHTML = `
    <div class="topbar">
      <div class="title" id="btn-back" style="cursor:pointer">← ${esc(state.project?.title || '立项')}</div>
      <div class="right"><span class="tag muted">需求采集</span></div>
    </div>
    ${steps({ intake: true })}
    <div class="card">
      <h2>AI 追问（${asks.length} 条）</h2>
      <p class="notice">追问的是「这条哪里有缺陷 / 合不符合你的本意」，不是简单填空。
      复杂度 <strong>${esc(turnData.gearLabel || '')}</strong>（${(turnData.gear || 0).toFixed(2)}），已激活 ${(turnData.activeCount || 0)} 个信息位。</p>
      ${confirmedSpec.length ? `<h3>✓ 已确认</h3>` + confirmedSpec.map(s => {
        const t = items.find(i => i.id === s.id);
        return `<div class="q"><div class="qgroup">${esc(t ? t.label : s.id)} <span class="tag ok">已确认</span></div><div class="qtext">${esc(s.value)}</div></div>`;
      }).join('') : ''}

      <h3>追问（${asks.length} 条）</h3>
      ${asks.map(a => renderAsk(a)).join('')}

      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button class="btn primary" id="btn-intake-submit">提交，AI 继续识别</button>
        ${it.spec?.vibecodingOk === false ? '<span class="tag warn">当前产品形式非软件，可能被劝退</span>' : ''}
      </div>
    </div>`;

    document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
    document.getElementById('btn-intake-submit').onclick = submitIntakeAnswers;
    bindAskDecisionButtons();
    return;
  }

  // stopReady → 展示完整 NeedsSpec 概览，可进入下一步
  if (it.stopReady) {
    const specItems = it.spec?.items || [];
    $app.innerHTML = `
    <div class="topbar">
      <div class="title" id="btn-back" style="cursor:pointer">← ${esc(state.project?.title || '立项')}</div>
      <div class="right"><span class="tag ok">需求采集完成</span></div>
    </div>
    ${steps({ intake: true, intakeDone: true })}
    <div class="card">
      <h2>✅ 需求采集完成</h2>
      <p class="notice">AI 已从你的描述中提取出以下信息，确认无误后进入下一步（前后对比确认 → 冲刺 → SDD）。</p>
      <div style="margin-top:12px">
      ${items.filter(i => i.required).map(i => {
        const specItem = specItems.find(s => s.id === i.id);
        const val = specItem ? specItem.value : '（未填写）';
        return `<div class="q"><div class="qgroup">${esc(i.label)} ${i.owner === 'architecture' ? '<span class="tag warn">架构</span>' : '<span class="tag">产品</span>'}</div><div class="qtext">${esc(val)}</div></div>`;
      }).join('')}
      </div>
      <div style="margin-top:16px"><button class="btn primary" id="btn-intake-done">确认，进入对比确认</button></div>
    </div>`;
    document.getElementById('btn-back').onclick = () => { state.view = 'home'; render(); };
    document.getElementById('btn-intake-done').onclick = async () => {
      try {
        await api('/intake/complete', { method: 'POST', body: { projectId: it.projectId } });
        state.view = 'project';
        await loadDetail(it.projectId);
        render();
      } catch (e) { alert(e.message); }
    };
    return;
  }

  // 没有初始化，显示起始页
  $app.innerHTML = '<div class="empty">请先从首页创建一个立项。</div>';
}

// 渲染单个追问（定向追问：问的是"这条哪里有缺陷"，不是"还缺哪条"）
function renderAsk(a) {
  const ownerTag = a.target === 'architecture'
    ? '<span class="tag warn">架构视角</span>'
    : '<span class="tag">产品视角</span>';
  const kindTag = a.kind === 'conflict'
    ? '<span class="tag danger">矛盾裁决</span>'
    : a.kind === 'inferred'
      ? '<span class="tag warn">推断确认</span>'
      : '<span class="tag muted">待补充</span>';
  const example = a.hint ? `<div class="dtext" style="margin:4px 0 6px;font-size:12px;color:var(--muted)">${esc(a.hint)}</div>` : '';

  // choice 类型：渲染可选项按钮
  let inputHtml = '';
  if (a.kind === 'inferred') {
    inputHtml = `<div data-ask-decision-group="${esc(a.blockerId)}">
      <div class="pill-row" style="margin-top:6px">
        <button class="btn sm" data-ask-decision="accept" data-iid="${esc(a.itemId)}" data-blocker="${esc(a.blockerId)}">对，就是这个意思</button>
        <button class="btn sm" data-ask-decision="reject" data-iid="${esc(a.itemId)}" data-blocker="${esc(a.blockerId)}">不对，我来纠正</button>
      </div>
      <div class="dtext" style="margin-top:6px;font-size:12px;color:var(--muted)">选了"不对"可在此填写正确说法（留空则清空该项）：</div>
      <input class="input" id="intake-${esc(a.itemId)}" data-iid="${esc(a.itemId)}" data-blocker="${esc(a.blockerId)}" style="margin-top:4px" placeholder="请写入你的原话…">
    </div>`;
  } else if (a.options && a.options.length) {
    inputHtml = `<select class="sel" id="intake-${esc(a.itemId)}" data-iid="${esc(a.itemId)}" data-blocker="${esc(a.blockerId)}">
      <option value="">— 请选择 —</option>
      ${a.options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}
    </select>`;
  } else {
    inputHtml = `<input class="input" id="intake-${esc(a.itemId)}" data-iid="${esc(a.itemId)}" data-blocker="${esc(a.blockerId)}" placeholder="${esc(a.example || '按实际情况写，越具体越好')}">`;
  }

  return `<div class="q" data-ask-kind="${esc(a.kind)}">
    <div class="qgroup">${ownerTag} ${kindTag} <span class="tag muted">${esc(a.itemId)}</span></div>
    <div class="qtext"><strong>${esc(a.question)}</strong></div>
    ${example}
    ${inputHtml}
  </div>`;
}

// 绑定裁决按钮交互：点击后高亮标记，提交时才收集已裁决的项
function bindAskDecisionButtons() {
  document.querySelectorAll('[data-ask-decision-group]').forEach(group => {
    group.querySelectorAll('[data-ask-decision]').forEach(btn => {
      btn.onclick = () => {
        // 单选：组内互斥高亮
        group.querySelectorAll('[data-ask-decision]').forEach(b => b.classList.remove('primary'));
        btn.classList.add('primary');
        btn.setAttribute('data-decision-made', '1');
      };
    });
  });
}

// 渲染单个采集条目（text/textarea/choice）—— 保留用于旧路径兼容
function renderIntakeItem(item) {
  const specItem = (state.intake.spec?.items || []).find(s => s.id === item.id);
  const current = specItem ? specItem.value : '';
  const example = item.example ? `<div class="dtext" style="margin:4px 0 6px;font-size:12px;color:var(--muted)">例如：${esc(item.example)}</div>` : '';
  const reqTag = item.required ? '<span class="tag danger">必填</span>' : '<span class="tag muted">可选</span>';
  const ownerTag = item.owner === 'architecture' ? '<span class="tag warn">架构</span>' : '<span class="tag">产品</span>';

  let inputHtml = '';
  if (item.kind === 'choice' && item.options) {
    inputHtml = `<select class="sel" id="intake-${item.id}" data-iid="${item.id}">
      <option value="">— 请选择 —</option>
      ${item.options.map(o => `<option value="${o.value}" ${current === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
    </select>`;
  } else if (item.kind === 'textarea') {
    inputHtml = `<textarea class="input" id="intake-${item.id}" data-iid="${item.id}" rows="3" placeholder="${esc(item.example || '')}">${esc(current)}</textarea>`;
  } else {
    inputHtml = `<input class="input" id="intake-${item.id}" data-iid="${item.id}" placeholder="${esc(item.example || '')}" value="${esc(current)}">`;
  }

  return `<div class="q">
    <div class="qgroup">${ownerTag} ${reqTag}</div>
    <div class="qtext"><strong>${esc(item.label)}</strong> · ${esc(item.ask)}</div>
    ${example}
    ${inputHtml}
  </div>`;
}

async function submitIntakeAnswers() {
  const it = state.intake;
  const answers = [];
  const blockerResolutions = [];

  // 1. 收集文本 / choice 类补答（missing + conflict 选项）
  document.querySelectorAll('[data-iid]').forEach(el => {
    const val = el.value.trim();
    if (!val) return;
    const askCard = el.closest('[data-ask-kind]');
    if (askCard && askCard.dataset.askKind === 'inferred') return; // inferred 用按钮，不读 value
    answers.push({ id: el.dataset.iid, value: val });
  });

  // 2. 收集 inferred 裁决（用户点了 accept / reject 按钮），reject 时带上纠正值
  document.querySelectorAll('[data-ask-decision][data-decision-made]').forEach(btn => {
    const accept = btn.dataset.askDecision === 'accept';
    const correctedInput = document.getElementById('intake-' + btn.dataset.iid);
    const revised = correctedInput ? correctedInput.value.trim() : '';
    const res = { id: btn.dataset.blocker, accept };
    // accept：若用户填了纠正值就用纠正值，否则用原推断值
    // reject：传 revised（若填了就当作正确说法保留，没填则清空该项）
    if (revised) res.revisedValue = revised;
    blockerResolutions.push(res);
  });

  if (!answers.length && !blockerResolutions.length) { alert('至少填写一项'); return; }

  try {
    // 第一次：先走 start（还没有 spec）
    if (!it.spec || !it.spec.items?.length) {
      const r = await api('/intake/start', { method: 'POST', body: {
        projectId: it.projectId,
        initialText: it.initialText,
        deliverForm: it.deliverForm || '',
      }});
      if (r.rejected) {
        it.rejected = true;
        it.rejectMessage = r.rejectMessage;
        render(); return;
      }
      it.spec = r.spec; it.turn = r.turn; it.stopReady = r.stopReady;
    }
    // 补答（missing / conflict 填写值）
    if (answers.length) {
      const r = await api('/intake/answer', { method: 'POST', body: { projectId: it.projectId, answers } });
      it.spec = r.spec; it.turn = r.turn; it.stopReady = r.stopReady;
    }
    // 裁决（inferred accept / reject）
    if (blockerResolutions.length) {
      const r = await api('/intake/blockers', { method: 'POST', body: { projectId: it.projectId, blockers: blockerResolutions } });
      it.spec = r.spec; it.stopReady = r.stopReady;
      // blockers 端点不返回 turn，这里补生成
      it.turn = buildTurnClient(it.spec);
    }
    // 处理 reject 的条目：提示用户补充（下轮再答）
    render();
  } catch (e) { alert(e.message); }
}

// 前端简易 turn 生成（用于 blockers 裁决后无 turn 返回的场景）
function buildTurnClient(spec) {
  const asks = [];
  for (const b of (spec.blockers || [])) {
    if (b.type === 'required_missing') {
      const t = (state.intake.tpl.items || []).find(i => i.id === b.itemId);
      asks.push({
        kind: 'missing', itemId: b.itemId, blockerId: b.id,
        target: t ? t.owner : 'product',
        question: t ? t.ask : `关于「${b.itemId}」具体是什么？`,
        hint: t ? (t.example ? `例如：${t.example}` : '') : '',
        options: t && t.kind === 'choice' ? t.options : undefined,
      });
    }
  }
  return { asks, stopReady: spec.stopReady || asks.length === 0, blockersLeft: asks.length };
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
  // 新链路项目（有 intake 状态）走模块一→二→三；只有老项目（无 intakeStatus）才走旧版 clarify
  if (!state.detail.project.intakeStatus && !state.detail.clarify) await startClarify(id);
  else render();
};

async function loadDetail(id) {
  const d = await api('/projects/' + id);
  state.detail = d; state.project = d.project;
}

// ---------- 项目页 ----------
function renderProject() {
  const p = state.detail.project;
  const c = state.detail.clarify;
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
    <h3 style="margin-top:0">初始需求（基准，只读）</h3>
    <div class="dtext" style="white-space:pre-wrap">${esc(p.problemStatement)}</div>
    ${c ? `<div class="pill-row">
      <span class="tag">动机：${c.motive.type === 'outcome_driven' ? '结果驱动' : '问题驱动'}</span>
      <span class="tag">问诊完成度 ${Math.round((c.completeness || 0) * 100)}%</span>
      <span class="tag muted">已问 ${c.rounds || 0} 轮</span>
    </div>` : ''}
    <div class="progress"><div style="width:${Math.round((c ? c.completeness : 0) * 100)}%"></div></div>
  </div>

  <!-- ===== 模块一 · 需求采集状态 ===== -->
  ${p.intakeStatus ? `<div class="card">
    <h2 style="margin-top:0">模块一 · 需求采集 <span class="tag ${p.intakeConfirmed ? 'ok' : 'warn'}">${p.intakeConfirmed ? '已确认' : '进行中'}</span></h2>
    <div class="dtext">复杂度刻度已按你的描述自动评估；共 ${p.intakeHistoryCount || 0} 条采集记录。</div>
    ${p.intakeConfirmed
      ? `<div class="pill-row" style="margin-top:10px"><span class="tag ok">NeedsSpec 已确认，可进入 SRS 分析</span></div>`
      : `<div class="pill-row" style="margin-top:10px"><button class="btn" id="btn-goto-intake">继续需求采集 →</button></div>`}
  </div>` : ''}

  <!-- ===== 模块二 · SRS 分析 ===== -->
  ${p.intakeConfirmed ? `<div class="card">
    <h2 style="margin-top:0">模块二 · SRS 分析 <span class="tag ${p.srsConfirmed ? 'ok' : p.srsReady ? 'warn' : 'muted'}">${p.srsConfirmed ? '已确认' : p.srsReady ? '待确认' : '未开始'}</span></h2>
    <p class="notice">PM + 架构师 双子 agent 消费需求采集结果，产出结构化 SRS（用户故事 / 功能需求 / 验收准则 / 架构决策 / 模块边界）。</p>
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

  // ===== 模块一 · 继续需求采集 =====
  const bgIntake = document.getElementById('btn-goto-intake');
  if (bgIntake) bgIntake.onclick = () => {
    state.view = 'intake';
    state.intake = { projectId: p.id, initialText: p.problemStatement || '', deliverForm: '', tpl: state.intake?.tpl || null, spec: p.intake || null, turn: null, stopReady: !!(p.intake && p.intake.allConfirmed) };
    if (!state.intake.tpl) { loadIntakeTemplate().then(() => render()); } else render();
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

async function startClarify(id) {
  try {
    const r = await api(`/projects/${id}/clarify/start`, { method: 'POST' });
    await refresh(); render();
  } catch (e) {
    await refresh(); render();
  }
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
      <button class="btn sm ghost" id="btn-back">← 返回</button>
    </div>
  </div>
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
  try { await boot(); render(); }
  catch (e) { $app.innerHTML = `<div class="card">启动失败：${esc(e.message)}</div>`; }
})();
