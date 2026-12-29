'use strict';
// ============================================================================
// 问卷结果 → NeedsSpec 组装器
// ----------------------------------------------------------------------------
// 保持与模块二（srs-agent）的输入契约一致：p.intake 仍是 NeedsSpec，
// 字段 items / profileDraft / deliverForm / projectTitle / gear / allConfirmed 等齐备，
// 因此取消问诊、改为问卷后，SRS 分析 → SDD 生成 → 导出链路无需改动。
// ============================================================================
const crypto = require('crypto');

// 复杂度刻度（与旧模块信号口径一致，独立实现以免依赖 needs-intake）
function computeGear(text) {
  const t = String(text || '').toLowerCase();
  let score = 0;
  const signals = {};
  if (/api|接口|第三方|对接|集成|webhook|sdk|推送|爬虫|支付/i.test(t)) { score += 3; signals.hasExternalSystem = true; }
  if (/角色|权限|管理员|审批|审计|多用户|团队|部门|组织/i.test(t)) { score += 2; signals.hasMultiRole = true; }
  if (/微服务|分布式|多服务|集群|k8s|docker|消息队列|kafka|redis/i.test(t)) { score += 3; signals.hasDistributed = true; }
  if (/高可用|容灾|秒级|实时|并发|吞吐量|qps|响应时间|p99|性能/i.test(t)) { score += 2; signals.hasNfr = true; }
  if (/资金|实盘|交易|不可逆|生产|合规|监管|法务|风控/i.test(t)) { score += 3; signals.hasHighStakes = true; }
  if (/多页|多页面|后台|管理端|工作台|仪表盘|报表/i.test(t)) { score += 1; signals.hasMultiPage = true; }
  const gear = Math.min(1, score / 14);
  const gearLabel = gear >= 0.75 ? '复杂系统' : gear >= 0.45 ? '中等规模应用' : '轻量小工具';
  return { gear, gearLabel, signals, gearReason: `信号计分 ${score}/14 → 刻度 ${gear.toFixed(2)}（${gearLabel}）` };
}

const DELIVER_LABEL = {
  agent: '智能体', web: 'Web 应用', app: 'App / 小程序', wechat_mini: '微信小程序',
};

// 组装 NeedsSpec
// 入参：{ project, questions, answers, initialText, compareResult, templateVersion }
function buildNeedsSpec({ project, questions, answers, initialText, compareResult, templateVersion }) {
  const amap = new Map();
  for (const a of (answers || [])) {
    if (a && a.id && String(a.value || '').trim()) amap.set(a.id, String(a.value).trim());
  }
  const byId = new Map((questions || []).map(q => [q.id, q]));
  const evidenceMap = new Map(((compareResult && compareResult.answered) || []).map(a => [a.id, a.evidence]));

  const items = [];
  for (const q of (questions || [])) {
    const v = amap.get(q.id);
    if (!v) continue;
    const opt = q.kind === 'choice' ? (q.options || []).find(o => o.value === v) : null;
    items.push({
      id: q.id,
      label: q.label,
      question: q.question,
      value: v,
      displayValue: opt ? opt.label : v,
      evidence: evidenceMap.get(q.id) || (answers || []).find(a => a.id === q.id && a.evidence)?.evidence || v,
      source: evidenceMap.has(q.id) ? 'initial' : 'answer',
      confirmedByUser: true,
      status: 'confirmed',
    });
  }

  const allText = [initialText, ...items.map(i => i.value)].join(' ');
  const { gear, gearLabel, signals, gearReason } = computeGear(allText);

  const get = id => amap.get(id) || '';
  const deliverForm = get('deliverForm') || null;
  const profileDraft = {
    productName: project.title || '(未命名)',
    what: get('solveWhat') || get('whatItDoes') || allText.slice(0, 100),
    who: get('targetUsers') || '用户',
    goal: get('solveWhat') || '解决痛点',
    notDo: get('notDo') || '',
    deliverFormLabel: DELIVER_LABEL[deliverForm] || deliverForm || '(未定)',
  };

  return {
    specVersion: 'v1',
    id: crypto.randomUUID(),
    projectId: project.id,
    baseline: 'questionnaire_v1',
    baselineText: initialText || '',
    projectTitle: project.title || '(未命名)',
    gear, gearReason, gearLabel, signals,
    items,
    projectKind: 'software',
    deliverForm,
    profileDraft,
    blockers: [],
    allConfirmed: false,
    openQuestions: [],
    stopReady: true,
    vibecodingOk: true,
    activeItemIds: items.map(i => i.id),
    activeCount: items.length,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    // 问卷模块元数据（供前端展示与溯源，下游忽略）
    questionnaire: {
      templateVersion: templateVersion || 'questionnaire-v1',
      questionCount: (questions || []).length,
      answeredCount: items.length,
      compareMode: (compareResult && compareResult.mode) || 'rule',
      initialCovered: ((compareResult && compareResult.answered) || []).map(a => a.id),
      asked: ((compareResult && compareResult.missing) || []).map(m => m.id),
      answersFromUser: items.filter(i => i.source === 'answer').map(i => i.id),
    },
  };
}

// 完成：置 allConfirmed / status，写入需求历史（保持 intakeSessions 双键隔离口径）
function markConfirmed(spec, db, userId) {
  spec.allConfirmed = true;
  spec.status = 'confirmed';
  spec.updatedAt = new Date().toISOString();
  if (!db.intakeSessions) db.intakeSessions = {};
  const sid = crypto.randomUUID();
  const now = new Date().toISOString();
  db.intakeSessions[sid] = {
    id: sid, projectId: spec.projectId, userId,
    status: 'confirmed', createdAt: now, updatedAt: now,
    events: [
      { seq: 1, type: 'initial_input', at: now, text: spec.baselineText },
      { seq: 2, type: 'questionnaire_compare', at: now, meta: spec.questionnaire },
      { seq: 3, type: 'complete', at: now },
    ],
    final: {
      projectKind: spec.projectKind, deliverForm: spec.deliverForm, gear: spec.gear,
      items: spec.items.map(i => ({ id: i.id, confirmedByUser: true })),
    },
  };
  return { spec, sessionId: sid };
}

module.exports = { buildNeedsSpec, markConfirmed, computeGear, DELIVER_LABEL };
