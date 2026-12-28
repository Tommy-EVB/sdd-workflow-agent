'use strict';
// 问诊引擎：MotiveCore 动机分型 + 槽位清单 + AnchorMap + 矛盾检测 + ClarifyResult。
// 设计依据：问诊式需求澄清与商业验证知识库设计.md §1.2 / §1.2.5 / §1.6 / §1.7
// 问诊循环由独立智能体模块（agent.js，双视角内化）驱动，本模块负责病历结构与矛盾检测。
const { callStructured } = require('./llm');
const agent = require('./agent');

// ---- 槽位清单（顶层=主诉/现病史/既往史/系统回顾/检查/鉴别）----
const SLOTS = [
  // 现病史（behavior-anchored）
  { key: 'history.trigger', group: '现病史', block: 3, question: '上一次这个问题发生是什么时候？当时你在做什么？', kind: 'event' },
  { key: 'history.frequency', group: '现病史', block: 3, question: '这种情况一周大概出现几次？每次大约花多久？', kind: 'event' },
  { key: 'history.currentWorkaround', group: '现病史', block: 3, question: '现在你是怎么解决/凑合的？用了什么工具、几张表、谁在帮忙？', kind: 'event' },
  { key: 'history.costOfFailure', group: '现病史', block: 2, question: '如果这件事处理不好，会出什么后果？谁来承担？', kind: 'event' },
  // 既往史
  { key: 'pastAttempts', group: '既往史', block: 2, question: '以前试过什么办法？为什么没继续用下去？', kind: 'event' },
  // 系统回顾（防漏盲区的固定清单）
  { key: 'reviewOfSystems.input', group: '系统回顾', block: 3, question: '你要处理的东西从哪里来？是什么格式？', kind: 'event' },
  { key: 'reviewOfSystems.output', group: '系统回顾', block: 3, question: '做完之后要给谁？要什么形式？', kind: 'event' },
  { key: 'reviewOfSystems.actors', group: '系统回顾', block: 2, question: '除了你，还有谁参与？他们愿意学新工具吗？', kind: 'event' },
  { key: 'reviewOfSystems.privacy', group: '系统回顾', block: 1, question: '涉及公司数据或客户信息吗？', kind: 'event' },
  { key: 'reviewOfSystems.scale', group: '系统回顾', block: 1, question: '一次要处理多少条？能等多久出结果？', kind: 'event' },
  { key: 'reviewOfSystems.constraints', group: '系统回顾', block: 1, question: '有没有必须用的技术，或必须避开的平台？', kind: 'event' },
  // 检查（最有力的纠偏）
  { key: 'artifacts', group: '检查', block: 2, question: '能不能贴一份你现在用的表格、文档或截图给我看看？', kind: 'artifact' },
  // 鉴别诊断
  { key: 'differentials', group: '鉴别', block: 3, question: '', kind: 'choice' }, // 由引擎动态填充
];

// 下游契约：proposal 必须有的维度（diff 对比基准）
const CONTRACT_DIMS = ['痛点', '目标判据', '范围In', '范围Out', '用户与场景', '验收标准', '风险与未知'];

// ---- 构建 ClarifyResult（需求病历）----
function blankMotive() {
  return {
    type: '', // 'problem_driven' | 'outcome_driven'
    statement: '',
    successMetric: { expression: '', measurable: false },
    acceptedCost: { maxSetupMinutes: null, maxStepsPerUse: null, budget: '' },
    constraints: [],
  };
}

function blankClarifyResult() {
  return {
    chiefComplaint: '',
    motive: blankMotive(),
    history: { trigger: '', frequency: '', currentWorkaround: '', costOfFailure: '' },
    pastAttempts: [],
    reviewOfSystems: { input: '', output: '', actors: [], privacy: '', scale: '', constraints: [] },
    artifacts: [],
    differentials: [],
    redFlags: [],
    assertions: [],
    groupSatisfied: {}, // 关键项满足状态（agent.js 可注册扩展的三组 + 后续组）
    completeness: 0,
    openQuestions: [],
    rounds: 0,
    lastAskRound: null, // 最近一次智能体返回的 { asks, stopReady, satisfiedGroups, degraded }
    anchorMap: null,
  };
}

// 计算槽位填充率 → completeness
function computeCompleteness(cr) {
  let filled = 0, total = SLOTS.length;
  const isFilled = v => Array.isArray(v) ? v.length > 0 : (typeof v === 'string' ? v.trim() !== '' : !!v);
  for (const s of SLOTS) {
    const val = s.key.split('.').reduce((o, k) => (o == null ? o : o[k]), cr);
    if (isFilled(val)) filled++;
  }
  return Math.round((filled / total) * 100) / 100;
}

// ---- 锚点：从假设空间的判别特征里挑 Top N 问句 ----
// 返回本轮要问的问题列表（3~5 个，按 判别力×影响范围÷成本 排序）
function buildAnchorMap(cr, hypotheses) {
  const known = new Set();
  const isFilled = v => Array.isArray(v) ? v.length > 0 : (typeof v === 'string' ? v.trim() !== '' : !!v);
  for (const s of SLOTS) {
    const val = s.key.split('.').reduce((o, k) => (o == null ? o : o[k]), cr);
    if (isFilled(val)) known.add(s.key);
  }
  const anchors = [];
  for (const s of SLOTS) {
    if (known.has(s.key)) continue; // 已答的不复问
    anchors.push({
      id: s.key,
      slot: s.key,
      group: s.group,
      kind: s.kind,
      block: s.block,
      question: s.question,
      answered: false,
      value: s.block * 1.0, // 初值=阻塞度
    });
  }
  // 假设空间 → 判别特征：给每个假设生成 1 个鉴别题
  if (hypotheses && hypotheses.length) {
    const cand = hypotheses.slice(0, 4).map((h, i) => ({
      id: `diff_${i}`,
      slot: 'differentials',
      group: '鉴别',
      kind: 'choice',
      block: 3,
      question: `我理解你的情况可能是：「${h.reading}」。对吗？`,
      answered: false,
      value: 3,
      hypothesisId: h.id,
    }));
    anchors.push(...cand);
  }
  anchors.sort((a, b) => b.value - a.value);
  return { anchors, stopReason: null };
}

// 本轮问句（Top 3~5）
function currentQuestions(am) {
  if (!am) return [];
  return am.anchors.filter(a => !a.answered).slice(0, 5).map(a => ({
    id: a.id, question: a.question, kind: a.kind, group: a.group, hypothesisId: a.hypothesisId,
  }));
}

// 决策稳定即停：三组关键项（agent.js 可注册扩展）全部满足
function isDecisionStable(cr) {
  return agent.unmetGroups(cr).length === 0;
}

// ---- 矛盾检测（§1.6 双机制）----
// 机制 A：可计算矛盾（效率/成本类，数值断言由代码比较）
function detectNumericContradictions(cr) {
  const out = [];
  const m = cr.motive || {};
  if (!m.successMetric || !m.successMetric.expression) return out;
  // 从 assertions 里取 successMetric 的目标值和现状值
  const target = cr.assertions.find(a => a.subject === 'metric_target' && a.predicate === 'save_min');
  const current = cr.assertions.find(a => a.subject === 'current' && a.predicate === 'weekly_min');
  const newCost = cr.assertions.find(a => a.subject === 'new_tool' && a.predicate === 'steps_per_use');
  if (!target || !current) return out; // 数值不全 → 不判矛盾，只标张力
  // 估算新工具净省：现状 - (步骤数×单步成本)。单步成本默认 2 分钟
  const perStepMin = 2;
  const weeklyNet = current.value - (newCost ? newCost.value * perStepMin : 0);
  if (weeklyNet < target.value) {
    out.push({
      kind: 'numeric',
      slot: 'successMetric',
      severity: weeklyNet < target.value * 0.5 ? 'hard' : 'soft',
      message: `按当前方案，每周净省约 ${weeklyNet} 分钟，低于你设定的目标 ${target.value} 分钟。`,
      evidence: { current: current.value, newCost: newCost ? newCost.value : null, target: target.value },
      options: [
        { id: 'cut', text: `砍步骤：把使用步骤压到 ≤ ${Math.ceil(current.value / perStepMin) + 1} 步` },
        { id: 'lower', text: `接受较低目标（如 ${Math.max(0, Math.floor(weeklyNet))} 分钟/周）` },
        { id: 'explain', text: '我来解释为什么仍可达成' },
      ],
    });
  }
  return out;
}

// 机制 B：语义矛盾（原子断言对，先做 5 类）
function detectAssertionContradictions(cr) {
  const out = [];
  const has = (...preds) => cr.assertions.some(a => preds.includes(a.predicate));
  // 范围自斥：不做 X 但场景要求 X
  if (has('out_no_auto_read') && has('in_auto_summary')) {
    out.push({ kind: 'assertion', slot: 'scope', severity: 'hard', message: '你在「范围 Out」里写了不自动读取来源，但场景又要求自动汇总，二者冲突。', options: [{ id: 'drop_in', text: '移除自动汇总（改为手动粘贴）' }, { id: 'drop_out', text: '允许自动读取（补隐私授权）' }, { id: 'explain', text: '我来解释' }] });
  }
  // 角色 vs 权限：单人自用却要审批流
  if (has('single_user') && has('approval_flow')) {
    out.push({ kind: 'assertion', slot: 'actors', severity: 'soft', message: '这是单人自用工具，但出现了多人审批需求。', options: [{ id: 'drop_appr', text: '去掉审批流（单人决策）' }, { id: 'explain', text: '我解释为什么需要' }] });
  }
  // 价值 vs 手段：强调隐私却要自动抓聊天记录
  if (has('privacy_strict') && has('auto_grab_chat')) {
    out.push({ kind: 'assertion', slot: 'privacy', severity: 'hard', message: '你强调隐私优先，但方案要自动抓取聊天记录，二者冲突。', options: [{ id: 'drop_grab', text: '改为手动粘贴聊天记录' }, { id: 'explain', text: '我解释隐私边界' }] });
  }
  // 资源 vs 规模：极紧期限 + 极大范围
  if (has('tight_deadline') && has('large_scope')) {
    out.push({ kind: 'assertion', slot: 'constraints', severity: 'soft', message: '期限紧但范围大，可能无法兼顾，建议先砍到 MVP。', options: [{ id: 'cut_scope', text: '砍到单个核心功能' }, { id: 'extend', text: '延长交付时间' }] });
  }
  // 手段 vs 约束：使用步骤过多导致效率更低（效率类通用）
  if (has('efficiency_goal') && has('many_steps')) {
    out.push({ kind: 'assertion', slot: 'process', severity: 'soft', message: '你的目标是提效，但新工具使用步骤偏多，可能反而降低效率。', options: [{ id: 'reduce_steps', text: '减少操作步骤' }, { id: 'explain', text: '我解释为何值得' }] });
  }
  return out;
}

function detectContradictions(cr) {
  return [...detectNumericContradictions(cr), ...detectAssertionContradictions(cr)];
}

// ---- MotiveCore 分型（problem_driven / outcome_driven）----
function classifyMotive(text) {
  // 启发式：出现「结果/达到/实现/目标/希望省」→ outcome；「解决/痛点/麻烦/耗时」→ problem
  const outcome = /目标|达到|实现|希望|省|提升|更快|能/.test(text);
  const problem = /痛点|麻烦|耗时|难|漏|烦|容易错/.test(text);
  if (problem && !outcome) return 'problem_driven';
  if (outcome && !problem) return 'outcome_driven';
  if (problem && outcome) return 'outcome_driven'; // 双命中优先按结果判据收紧
  return 'problem_driven';
}

// ---- 假设空间（鉴别诊断）：用 LLM 生成 3~4 个候选解释 ----
async function generateHypotheses(chiefComplaint, config, db, projectId, userId) {
  const schema = {
    version: 'v1',
    required: ['hypotheses'],
    props: {
      hypotheses: { type: 'array' },
    },
  };
  const messages = [
    {
      role: 'system',
      content: '你是需求分析助手。根据用户的主诉，给出 3 个对用户真实处境最可能的候选解释（鉴别诊断）。只输出 JSON：{"hypotheses":[{"id":"H1","reading":"一句候选解释"}]}。每个 reading 必须具体、可被用户确认或否决，不要空泛。禁止输出市场需求已验证类表述。',
    },
    { role: 'user', content: `主诉：${chiefComplaint}` },
  ];
  try {
    const { data } = await callStructured(
      { config, messages, schema, tag: 'hypotheses', projectId, userId }, db
    );
    return (data.hypotheses || []).slice(0, 4).map((h, i) => ({ id: `H${i + 1}`, reading: h.reading || h.id }));
  } catch (_) {
    // 无 LLM 时的降级：给出 2 个通用解释
    return [
      { id: 'H1', reading: '信息收集耗时' },
      { id: 'H2', reading: '格式/整理耗时' },
    ];
  }
}

module.exports = {
  SLOTS, CONTRACT_DIMS,
  blankMotive, blankClarifyResult,
  computeCompleteness, buildAnchorMap, currentQuestions, isDecisionStable,
  detectContradictions, classifyMotive, generateHypotheses,
  agent, // 双视角智能体（独立模块，可演进）
};
