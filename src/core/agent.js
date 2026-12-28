'use strict';
// 双视角问诊智能体（独立模块，可演进为双专家/专家组）。
// 设计依据：用户决策——产品视角为第一序列（主驱动），架构视角为约束校验层；
// 三组关键项（acceptance/boundary/constraint）判满足度，且关键项可注册扩展。
//
// 演进接口（当前为单 prompt 内化双视角；升级时只改本模块，外部仍通过 askRound 调用）：
//   - splitExperts()：把双视角拆成两个专家，各自产出待问项再仲裁合并
//   - expertPool()：扩展为专家组（产品/架构/数据/合规），按主诉激活
// 外部依赖：本模块只依赖 llm.callStructured，不依赖 interview.js（避免循环依赖）。
const { callStructured } = require('./llm');

// ---- 关键项（可注册扩展）：三组 + 预留 ----
// 每组 { id, label, owner: 'product'|'architecture'|'both', check(cr):boolean }
const CRITICAL_GROUPS = [
  {
    id: 'acceptance', label: '验收判据', owner: 'product',
    check: cr => !!(cr.motive && cr.motive.successMetric && cr.motive.successMetric.expression.trim()),
  },
  {
    id: 'boundary', label: '范围边界', owner: 'product',
    check: cr => {
      // 满足度判定：reviewOfSystems.input/output 有值，或 assertions 里有 boundary 断言（鲁棒：一句话可能同时讲输入输出）
      const ios = cr.reviewOfSystems || {};
      const hasField = (ios.input && String(ios.input).trim()) || (ios.output && String(ios.output).trim());
      const hasAssert = (cr.assertions || []).some(a => a.subject === 'boundary');
      return !!(hasField || hasAssert);
    },
  },
  {
    id: 'constraint', label: '技术约束', owner: 'architecture',
    check: cr => {
      const c = cr.motive && cr.motive.constraints;
      const cs = cr.reviewOfSystems && cr.reviewOfSystems.constraints;
      const all = [...(Array.isArray(c) ? c : c ? [String(c)] : []),
                  ...(Array.isArray(cs) ? cs : cs ? [String(cs)] : [])].join(' ');
      return all.trim().length > 0;
    },
  },
  // 预留：后续可注册更多组，例如
  // { id: 'data_sensitivity', label: '数据敏感', owner: 'both', check: cr => ... }
];

// ---- 满足度：哪几组还没满足 ----
function unmetGroups(cr) {
  return CRITICAL_GROUPS.filter(g => !(g.check(cr) || (cr.groupSatisfied && cr.groupSatisfied[g.id])))
    .map(g => ({ id: g.id, label: g.label, owner: g.owner }));
}

// ---- 双视角 system prompt（产品为主、架构为约束层）----
function buildSystemPrompt() {
  return `你是「SDD 立项问诊」智能体，同时具备系统架构师与产品经理两种知识。你的任务：
基于用户初始输入与已确认事实，判断离「生成 SDD 阶段1 文件目录（AGENTS.md + specs/proposal.md）」还缺什么，并产出本轮 3~5 个最该问的问题。

视角分工（严格）：
- 产品视角（第一序列，主驱动）：负责找出真实痛点、可验收的成功判据、范围 In/Out、用户场景。这是提问的主力。
- 架构视角（约束校验层）：只在产品视角结论触碰技术约束时才介入——数据能否出域/是否跑本机/能否集成现有工具/性能与时效/权限边界。不要预设技术选型，选型留给阶段2。

硬性规则：
1. 每个问题必须挂到「目标关键项」（acceptance / boundary / constraint 之一）与「目标 proposal 章节」。
2. 问题必须锚定用户主诉里的具体名词（工具、动作、数据源、时间），像医生结合病史提问，不念通用问卷。
3. 已确认事实不要再问；若需追问，措辞体现"你说过 X，我想确认/细化的是…"。
4. 单句不超过 30 字，口语，不编造主诉没有的事实。
5. 若用户输入已足以覆盖某个关键项，则该关键项不要再产问题。
6. 禁止输出「市场需求已验证」类表述。

只输出 JSON，结构：
{
  "rounds_left_estimate": 数字,
  "satisfied": ["已满足的关键项 id"],
  "asks": [
    {
      "id": "唯一短 id",
      "question": "面向用户的问诊句",
      "targetGroup": "acceptance|boundary|constraint",
      "targetSection": "proposal 章节名，如 验收标准/范围In/范围Out/风险与未知",
      "view": "product|architecture",
      "reason": "为什么现在要问（一句话，引用主诉或已确认事实）"
    }
  ],
  "stopReady": 布尔 // 三组关键项都已满足且无新信息价值时为 true
}
不要输出 JSON 以外的任何文字。`;
}

// ---- 主入口：生成本轮问诊 ----
// cr = ClarifyResult（含 chiefComplaint/motive/assertions/reviewOfSystems）
// 返回 { asks, satisfied, stopReady, satisfiedGroups, unmetGroups }
async function askRound(cr, config, db, projectId, userId) {
  const groups = CRITICAL_GROUPS.map(g => ({ id: g.id, label: g.label, owner: g.owner }));
  const unmet = unmetGroups(cr);
  const confirmed = (cr.assertions || []).slice(0, 30).map(a => `${a.subject}.${a.predicate}=${a.value}`).join(', ');

  const user = [
    `用户初始输入（主诉）：${cr.chiefComplaint}`,
    `动机类型：${cr.motive.type}`,
    `已确认事实：${confirmed || '（暂无，这是第一轮）'}`,
    `三组关键项与满足状态：`,
    ...CRITICAL_GROUPS.map(g => `  - ${g.id}（${g.label}，${g.owner}视角）：${(g.check(cr) || (cr.groupSatisfied && cr.groupSatisfied[g.id])) ? '已满足' : '未满足'}`),
    `当前未满足：${unmet.map(u => u.id).join(', ') || '（无）'}`,
    `请产出本轮 3~5 个最该问的问题（优先针对未满足项；若无未满足项，可深挖验收判据的可测性）。`,
  ].join('\n');

  const schema = {
    version: 'v1',
    required: ['asks', 'stopReady'],
    props: {
      asks: { type: 'array' },
      stopReady: { type: 'boolean' },
      satisfied: { type: 'array' },
      rounds_left_estimate: { type: 'number' },
    },
  };

  try {
    const { data, trace } = await callStructured(
      {
        config,
        messages: [
          { role: 'system', content: buildSystemPrompt() },
          { role: 'user', content: user },
        ],
        schema, tag: 'askRound', projectId, userId,
      }, db
    );
    const asks = (data.asks || [])
      .filter(a => a && a.question && String(a.question).trim())
      .map(a => ({
        id: a.id || `ask_${Math.random().toString(36).slice(2, 8)}`,
        question: String(a.question).trim(),
        targetGroup: ['acceptance', 'boundary', 'constraint'].includes(a.targetGroup) ? a.targetGroup : 'acceptance',
        targetSection: a.targetSection || '',
        view: a.view === 'architecture' ? 'architecture' : 'product',
        reason: a.reason || '',
      }))
      .slice(0, 5);

    return {
      asks,
      satisfied: data.satisfied || [],
      stopReady: !!data.stopReady && asks.length === 0,
      satisfiedGroups: CRITICAL_GROUPS.filter(g => g.check(cr) || (cr.groupSatisfied && cr.groupSatisfied[g.id])).map(g => g.id),
      unmetGroups: unmet.map(u => u.id),
      allGroups: groups,
      traceId: trace.id,
    };
  } catch (_) {
    // 降级：无 LLM 时，按未满足关键项给出规则式问句（保证问诊可用）
    const fallbackAsks = unmet.map(u => ({
      id: `fb_${u.id}`,
      question: fallbackQuestion(u.id),
      targetGroup: u.id,
      targetSection: sectionOf(u.id),
      view: u.id === 'constraint' ? 'architecture' : 'product',
      reason: '关键项未满足（降级模板）',
    }));
    return {
      asks: fallbackAsks.slice(0, 5),
      satisfied: [],
      stopReady: false,
      satisfiedGroups: CRITICAL_GROUPS.filter(g => g.check(cr) || (cr.groupSatisfied && cr.groupSatisfied[g.id])).map(g => g.id),
      unmetGroups: unmet.map(u => u.id),
      allGroups: groups,
      degraded: true,
    };
  }
}

function fallbackQuestion(groupId) {
  switch (groupId) {
    case 'acceptance': return '怎么算做成了？给我一个可验收的判据（例如：省时多少 / 少漏多少项）。';
    case 'boundary': return '这次明确要做和不做哪些？哪些是输入、输出给谁？';
    case 'constraint': return '有没有技术上的硬约束：必须跑本机吗？数据能出域吗？要接现有工具吗？';
    default: return '';
  }
}
function sectionOf(groupId) {
  return { acceptance: '验收标准', boundary: '范围 In/Out', constraint: '风险与未知' }[groupId] || '';
}

// 标记某关键项已被用户确认满足（写入 cr.groupSatisfied）
function markGroupSatisfied(cr, groupId) {
  cr.groupSatisfied = cr.groupSatisfied || {};
  cr.groupSatisfied[groupId] = true;
}

module.exports = {
  askRound,
  unmetGroups,
  markGroupSatisfied,
  CRITICAL_GROUPS,
  // 演进预留（当前未用，导出供未来双专家/专家组替换）
  splitExperts: undefined,
  expertPool: undefined,
};
