'use strict';
// ============================================================================
// NeedsSpec —— 需求输入模块（Module 1）的唯一输出契约
// ============================================================================
// 模块二（SRS 分析模块）只消费它，模块一内部怎么改都不影响模块二。
//
// 核心字段：
//   items[]           每条需求信息位，含证据链（source/evidence/confirmedByUser）
//   blockers[]        阻塞项：模型推断未确认项（模块一不能直接放行）
//   gear              复杂度刻度（0~1，连续）
//   confirmedByUser   用户是否已复述确认（Stage 4 前后对比通过后置 true）
//
// 不变量：
//   1. 凡 source='inferred'（模型推断，非用户原话）的 item，必须进 blockers 并
//      经用户确认才能进 confirmed 状态，否则下游会把模型猜测当用户事实写进 SRS。
//   2. 模块一不读需求、不生成 SRS。它只输出这份 NeedsSpec。
// ============================================================================
const crypto = require('crypto');
const gate = require('./gate');

// ============================================================================
// 条目池化 · 条件激活
// ----------------------------------------------------------------------------
// 每个模板条目带：
//   activatesAt  0~1 连续刻度，gear >= activatesAt 时该条目「激活」
//   requires     声明式条件依赖（见 requiresSatisfied），激活后仍须条件成立才强制
// 复杂度越高（gear 越大）→ 激活条目越多。轻量工具只回答核心 7 条，
// 关键业务系统才会被问到外部接口/合规/审计。
//
// 信号（由 requires.signal 声明，从全量文本 + 已答条目中检出）：
//   hasExternalSystem  存在外部系统/第三方接口/支付/推送对接
//   hasHardConstraint  存在硬约束（不上传、必须离线、一定要）
//   hasCompliance      存在合规/审计/监管/法务要求
//
// 注意：信号是布尔检出，与 gear 连续刻度**独立**——gear 决定"问多少"，
// 信号决定"这条该不该问"。两者都满足，条目才真正强制。
// ============================================================================
const SIGNAL_PATTERNS = {
  hasExternalSystem: /api|接口|第三方|对接|集成|webhook|sdk|推送|回调|拉取|同步|支付|oauth|sso|爬虫|交易所|券商|外部系统|第三方系统/i,
  hasHardConstraint: /不上传|不上云|必须离线|离线用|离线|加密存储|本地存储|不能联网|内网|一定要|硬性|不可妥协|数据不出|隐私不/i,
  hasCompliance: /合规|审计|监管|法务|等保|iso|gdpr|个人信息保护|留存|留痕|审计日志|风控|脱敏|敏感数据/i,
};

function detectSignals(spec) {
  const text = [spec.baselineText || ''].concat(
    (spec.items || []).map(i => `${i.value || ''} ${i.evidence || ''}`)
  ).join(' ');
  const signals = {};
  for (const [name, re] of Object.entries(SIGNAL_PATTERNS)) {
    signals[name] = re.test(text);
  }
  return signals;
}

// requires 条件是否满足
// 支持两种写法：
//   { "signal": "hasExternalSystem" }                      → 信号为真才强制
//   { "id": "deliverForm", "optionSoftware": true }       → 依赖某条目的选项属性
function requiresSatisfied(requires, spec, tpl, signals) {
  if (!requires) return true;
  if (requires.signal) {
    return signals ? !!signals[requires.signal] : !!detectSignals(spec)[requires.signal];
  }
  if (requires.id) {
    const dep = (spec.items || []).find(i => i.id === requires.id);
    if (!dep || !String(dep.value || '').trim()) return false;
    if (requires.optionSoftware !== undefined) {
      const item = (tpl.items || []).find(i => i.id === requires.id);
      const opt = ((item && item.options) || []).find(o => o.value === dep.value);
      if (!opt) return false;
      return opt.software === !!requires.optionSoftware;
    }
    return true;
  }
  return true;
}

// 返回「激活且强制」的条目（required 且 gear 达到刻度 且 requires 成立）
// 未激活的条目不生成 required_missing 阻塞项 → 不再逼用户答无关问题。
function activeItems(spec, tpl) {
  const signals = detectSignals(spec);
  const gear = spec.gear || 0;
  return (tpl.items || []).filter(i => {
    const activatesAt = typeof i.activatesAt === 'number' ? i.activatesAt : 0;
    if (gear < activatesAt) return false;
    return requiresSatisfied(i.requires, spec, tpl, signals);
  });
}

// 复杂度档位标签（仅用于展示，不参与判定；判定一律用 gear 连续值）
function gearLabel(gear) {
  if (gear < 0.45) return '轻量小工具';
  if (gear < 0.75) return '多模块应用';
  return '关键业务系统';
}

// 构建空 NeedsSpec
function blankSpec(projectId, baseline) {
  return {
    specVersion: 'v1',
    id: crypto.randomUUID(),
    projectId,
    // ---- 基线 ----
    baseline: baseline || 'initial_input_v1',
    baselineText: '',
    // ---- 复杂度刻度（连续值，非档位）----
    gear: 0,            // 0~1 连续值，由 computeGear 计算
    gearReason: '',     // 分级依据（给用户看）
    gearLabel: '轻量小工具', // 展示用，不参与判定
    signals: {},        // 检出信号（供 requires 判定 + 前端展示）
    // ---- 核心信息位（带证据链）----
    items: [],          // [{ id, value, evidence, source, confirmedByUser, status }]
    projectKind: null,   // software | non_software | unknown
    deliverForm: null,
    profileDraft: {},   // 侧写档案（由 items 派生，供模块二 SRS 分析）
    // ---- 阻塞项（模块二放行的前置）----
    blockers: [],        // [{ id, itemId?, type, message, askedAt }]
    // ---- 控制位 ----
    allConfirmed: false, // 用户是否已复述确认（Stage 4）
    openQuestions: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

// ---- 证据链：写入/更新 item ----
function upsertItem(spec, { id, value, source = 'initial', evidence = '', confirmedByUser = false }) {
  if (!id || value == null || String(value).trim() === '') return spec;
  const v = String(value).trim();
  const idx = spec.items.findIndex(i => i.id === id);
  const entry = {
    id,
    value: v,
    source: source,             // 'initial' | 'answer' | 'inferred'
    evidence: evidence || '',   // 用户原话片段
    confirmedByUser: !!confirmedByUser,
    // 与 confirmedByUser 保持一致：用户已确认才算 confirmed，供 gate 完成判定用
    status: confirmedByUser ? 'confirmed' : 'pending',
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) spec.items[idx] = { ...spec.items[idx], ...entry };
  else spec.items.push(entry);
  return spec;
}

// 用配对结果更新 spec（首输配对）
function applyPairing(spec, tpl, pairing) {
  const byId = {};
  for (const it of spec.items) byId[it.id] = it;

  for (const s of (pairing.satisfied || [])) {
    upsertItem(spec, {
      id: s.id,
      value: s.value,
      source: 'initial',      // 首输来自用户原话
      evidence: s.evidence || '',
      confirmedByUser: false, // 待 Stage 4 确认
    });
  }
  spec.items = Object.values(byId).concat(
    spec.items.filter(i => !byId[i.id]) // 保留原有 items
  );

  // deliverForm 有值时才判 vibecoding 闸门；否则留给用户补选
  const df = spec.items.find(i => i.id === 'deliverForm');
  if (df && String(df.value || '').trim()) {
    const fit = gate.evaluateVibecodingFit(df.value, tpl);
    spec.projectKind = fit.projectKind;
    spec.deliverForm = fit.deliverForm;
  }
  spec.updatedAt = new Date().toISOString();
  return spec;
}

// 用户补答某条目（source='answer'，用户显式回答）
function applyAnswer(spec, { id, value }) {
  if (!id || value == null || String(value).trim() === '') return spec;
  upsertItem(spec, {
    id,
    value,
    source: 'answer',
    evidence: String(value).trim(),
    confirmedByUser: true, // 用户当场答的，即已确认
  });
  // deliverForm 变更时重算闸门
  if (id === 'deliverForm') {
    const tpl = gate.loadTemplate();
    const fit = gate.evaluateVibecodingFit(String(value).trim(), tpl);
    spec.projectKind = fit.projectKind;
    spec.deliverForm = fit.deliverForm;
  }
  spec.updatedAt = new Date().toISOString();
  return spec;
}

// 模型推断写入（配对器从原文里"猜"出来的，非用户原话）
// 必须进 blockers 等用户确认，否则会被下游当用户事实。
function applyInferred(spec, { id, value, evidence = '' }) {
  if (!id || value == null || String(value).trim() === '') return spec;
  const v = String(value).trim();
  upsertItem(spec, { id, value: v, source: 'inferred', evidence, confirmedByUser: false });
  const b = spec.blockers.find(x => x.itemId === id);
  if (!b) {
    spec.blockers.push({
      id: crypto.randomUUID(),
      itemId: id,
      type: 'inferred_unconfirmed',
      message: `「${v}」是根据你的描述推断的，不是你的原话。请确认。`,
      askedAt: new Date().toISOString(),
    });
  }
  spec.updatedAt = new Date().toISOString();
  return spec;
}

// 用户确认/否定某个推断项
function resolveBlocker(spec, blockerId, { accept = false, revisedValue = '' }) {
  const b = spec.blockers.find(x => x.id === blockerId);
  if (!b) return spec;
  const item = spec.items.find(i => i.id === b.itemId);
  if (!item) {
    spec.blockers = spec.blockers.filter(x => x.id !== blockerId);
    return spec;
  }
  if (accept) {
    item.source = 'answer'; // 用户确认后升级为「用户确认」
    item.confirmedByUser = true;
    item.status = 'confirmed';
    if (revisedValue) item.value = String(revisedValue).trim();
  } else if (revisedValue) {
    // 用户否定推断，但给了正确说法 → 直接作为用户确认保留（避免下一轮重复追问）
    item.source = 'answer';
    item.value = String(revisedValue).trim();
    item.evidence = String(revisedValue).trim();
    item.confirmedByUser = true;
    item.status = 'confirmed';
  } else {
    // 用户否定且未给纠正 → 清空该信息位，进 missing
    item.value = '';
    item.confirmedByUser = false;
    item.status = 'pending';
  }
  spec.blockers = spec.blockers.filter(x => x.id !== blockerId);
  spec.updatedAt = new Date().toISOString();
  return spec;
}

// 派生侧写档案（从已确认 items 提取，供 SRS 分析模块的「用户与场景」章节）
function deriveProfile(spec) {
  const get = id => {
    const it = spec.items.find(i => i.id === id);
    return it && it.value ? it.value : '';
  };
  spec.profileDraft = {
    who: get('targetUsers'),
    what: get('whatItDoes'),
    pain: get('pain'),
    goal: get('successLook'),
    notDo: get('notDo'),
    constraint: get('constraint'),
    context: get('deliverDetail'),
    productName: get('productName'),
    solveWhat: get('solveWhat'),
  };
  return spec;
}

// 计算 blockers：推断未确认项 + 激活的 required 缺失项
// 已被用户确认（confirmedByUser=true）的推断项 blockers 必须清除。
// 只对「激活且强制」的条目生成 required_missing——未激活的条目不逼用户答。
function collectBlockers(spec, tpl) {
  const out = [];
  // 1. 推断未确认 —— 过滤掉已 confirmed 的
  for (const b of spec.blockers) {
    const item = spec.items.find(i => i.id === b.itemId);
    if (item && item.confirmedByUser) continue; // 用户已确认，不再是阻塞
    out.push(b);
  }
  // 2. 激活且强制条目缺失（基于 gear 刻度 + requires 信号，非固定条目数）
  const actives = activeItems(spec, tpl);
  for (const i of actives) {
    if (!i.required) continue;
    const item = (spec.items || []).find(s => s.id === i.id);
    const satisfied = item && item.status === 'confirmed' && String(item.value || '').trim() !== '';
    if (satisfied) continue;
    const dup = out.find(x => x.itemId === i.id && x.type === 'required_missing');
    if (!dup) {
      out.push({
        id: crypto.randomUUID(),
        itemId: i.id,
        type: 'required_missing',
        message: i.ask || `缺少必需项 ${i.id}`,
        askedAt: new Date().toISOString(),
      });
    }
  }
  // 3. 移除已不再激活条目的 missing blocker（gear 降了/信号没了 → 不该再阻塞）
  const activeIds = new Set(actives.map(i => i.id));
  spec.blockers = out.filter(b => {
    if (b.type === 'required_missing') return activeIds.has(b.itemId);
    return true;
  });
  return spec.blockers;
}

// 完成判定：vibecoding 适配 + 下游决策无阻塞（blockers 清零）
// 关键变化：不再以「收齐 N 条 / 问满 M 轮」为完成，而以「下游做关键决策时
// 无需再猜」为完成。stopReady = vibecodingOk && blockers.length === 0。
function evaluateCompletion(spec, tpl) {
  const vibecodingOk = spec.projectKind === 'software';
  const blockers = spec.blockers || [];
  // 仅统计仍生效的阻塞项（防 stale）
  const liveBlockers = blockers.filter(b => {
    if (b.type === 'required_missing') {
      const t = (tpl.items || []).find(i => i.id === b.itemId);
      return !!(t && t.required);
    }
    return true;
  });
  spec.stopReady = vibecodingOk && liveBlockers.length === 0;
  spec.vibecodingOk = vibecodingOk;
  spec.activeItemIds = activeItems(spec, tpl).map(i => i.id);
  spec.activeCount = spec.activeItemIds.length;
  spec.missingRequired = liveBlockers.filter(b => b.type === 'required_missing').map(b => b.itemId);
  spec.blockers = liveBlockers;
  return spec;
}

// ---- 复杂度刻度计算（连续值，不是档位标签）----
// 信号：交付形态、外部依赖、角色数、非功能词、失败代价
function computeGear(spec, tpl) {
  const text = [spec.baselineText].concat(
    spec.items.map(i => i.value || '')
  ).join(' ').toLowerCase();

  let score = 0;
  // 外部接口（+3）
  if (/api|接口|第三方|对接|集成|webhook|sdk|推送|爬虫|交易所|券商|支付/i.test(text)) score += 3;
  // 多角色 / 权限（+2）
  if (/角色|权限|管理员|审批|审计|多用户|团队|部门|组织/i.test(text)) score += 2;
  // 多服务 / 分布式（+3）
  if (/微服务|分布式|多服务|集群|k8s|docker|消息队列|mq|kafka|redis/i.test(text)) score += 3;
  // 非功能词（+2）
  if (/高可用|容灾|秒级|实时|并发|吞吐量|qps|响应时间|p99|延迟|性能/i.test(text)) score += 2;
  // 失败代价（+3）
  if (/资金|实盘|交易|亏|不可逆|生产|合规|审计|监管|法务|审计日志|风控/i.test(text)) score += 3;
  // 多页 / 多模块（+1）
  if (/多页|多页面|后台|管理端|工作台|仪表盘|报表/i.test(text)) score += 1;

  const gear = Math.min(1, Math.max(0, score / 14));
  const reason = [];
  if (/api|接口|第三方|对接|集成/i.test(text)) reason.push('含外部接口');
  if (/角色|权限|多用户|团队/i.test(text)) reason.push('含多角色/权限');
  if (/微服务|分布式|多服务|消息队列/i.test(text)) reason.push('含多服务/分布式');
  if (/高可用|容灾|实时|并发|延迟/i.test(text)) reason.push('含非功能要求');
  if (/资金|实盘|交易|生产|合规|风控/i.test(text)) reason.push('含失败代价/合规');
  if (/多页|后台|管理端|报表/i.test(text)) reason.push('含多页/管理端');

  spec.gear = gear;
  spec.gearReason = reason.join('；') || '未检出升级信号，按轻量小工具处理';
  spec.gearLabel = gearLabel(gear);
  spec.signals = detectSignals(spec);
  spec.updatedAt = new Date().toISOString();
  return spec;
}

// ============================================================================
// brownfield 变更：把用户对「现有项目」的改进意见应用到基线 NeedsSpec 上
// ----------------------------------------------------------------------------
// 用户说「把 X 换成 Y」「新增 Z」「删掉 W」，这里转成对基线 items 的操作：
//   MODIFIED —— 改某条目的值（用户明确说了新的值，source='answer'，已确认）
//   ADDED    —— 新增某条目值（source='answer'，已确认）
//   REMOVED  —— 删除某条目（value 清空，status='pending'，进 missing 需重新答或确认删除）
// 返回 { spec, applied[] }：applied 列出成功应用的变更，供前端展示。
// 注意：REMOVED 只清空并置 pending，不物理删条目——保留历史，靠 blockers 驱动补全。
// ============================================================================
function applyImportDelta(sp, deltas, tpl) {
  const applied = [];
  for (const d of (deltas || [])) {
    if (!d || !d.itemId || !d.op) continue;
    const op = d.op;       // MODIFIED | ADDED | REMOVED
    const id = d.itemId;   // 模板条目 id
    const value = d.value || '';
    const item = (sp.items || []).find(i => i.id === id);

    if (op === 'REMOVED') {
      if (!item) { applied.push({ op, itemId: id, ok: false, reason: '条目不存在' }); continue; }
      item.value = '';
      item.confirmedByUser = false;
      item.status = 'pending';
      item.removeRequested = true;   // 标记用户要删除
      item.updatedAt = new Date().toISOString();
      applied.push({ op, itemId: id, ok: true });
      continue;
    }

    // MODIFIED / ADDED：写入用户确认的新值
    if (!value || !String(value).trim()) {
      applied.push({ op, itemId: id, ok: false, reason: '新值为空' });
      continue;
    }
    const v = String(value).trim();
    if (op === 'ADDED' && item && item.status === 'confirmed') {
      // 已存在且已确认 → 视为 MODIFIED（幂等）
      upsertItem(sp, { id, value: v, source: 'answer', evidence: v, confirmedByUser: true });
      applied.push({ op: 'MODIFIED', itemId: id, ok: true });
    } else {
      upsertItem(sp, { id, value: v, source: 'answer', evidence: v, confirmedByUser: true });
      applied.push({ op, itemId: id, ok: true });
    }
  }
  sp.importDeltas = (sp.importDeltas || []).concat(applied.filter(a => a.ok));
  sp.updatedAt = new Date().toISOString();
  return { spec: sp, applied };
}

module.exports = {
  blankSpec,
  applyPairing,
  applyAnswer,
  applyInferred,
  resolveBlocker,
  deriveProfile,
  evaluateCompletion,
  collectBlockers,
  computeGear,
  // 条目池化（方向 A）
  activeItems,
  detectSignals,
  requiresSatisfied,
  SIGNAL_PATTERNS,
  upsertItem,
  // brownfield 变更（本次新增）
  applyImportDelta,
};