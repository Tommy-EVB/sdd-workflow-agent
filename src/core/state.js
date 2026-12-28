'use strict';
// 状态机 + 不变量。状态转移函数是唯一合法入口。
const ERR = (code, msg) => Object.assign(new Error(msg), { code });

// 合法转移表（对应 docs/architecture.md 状态机 + 设计文档三道闸门）
const TRANSITIONS = {
  draft: ['clarifying'],
  clarifying: ['sprint', 'sdd_stage1', 'killed'],
  sprint: ['awaiting_decision'],
  awaiting_decision: ['sprint', 'sdd_stage1', 'killed'],
  sdd_stage1: ['sdd_stage2', 'exported'],
  sdd_stage2: ['exported'],
  exported: [],
  killed: [], // 终态，无出边
};

function canTransit(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

// 不变量：Kill 终态禁止生成 SDD
function assertNotKilled(project) {
  if (project.status === 'killed') throw ERR('KILLED_LOCK', '项目已 Kill，禁止生成 SDD');
}

// 不变量：Proceed 门禁 —— 外部项目或已有冲刺结论时，仅 proceed 可进 sdd_stage1
function assertProceedGate(project, sprints) {
  if (project.type === 'external' || project.sprintId) {
    const s = sprints[project.sprintId];
    if (!s) throw ERR('NO_SPRINT', '外部项目必须先完成基石冲刺');
    if (s.userDecision !== 'proceed') {
      throw ERR('NOT_PROCEED', `冲刺结论当前为 ${s.userDecision || 'pending'}，仅用户点 Proceed 后可进入 SDD`);
    }
  }
}

module.exports = { canTransit, assertNotKilled, assertProceedGate, ERR, TRANSITIONS };
