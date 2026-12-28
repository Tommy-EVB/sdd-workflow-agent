'use strict';
// ============================================================================
// 需求输入历史记录（IntakeHistory）
// ----------------------------------------------------------------------------
// 职责：为每个 (userId, projectId) 保留完整的「输入 → 交互 → 最终需求」轨迹。
//       每次交互 append 一条事件，不覆盖、不删除（append-only）。
//       按 (userId, projectId) 双键隔离，两种场景都支持：
//         场景 A：不同管理员各有各自项目，历史天然按用户分
//         场景 B：同一项目多人协作时，每个用户的轨迹各自成 session
//
// 存储：
//   db.intakeSessions = {
//     [sessionId]: {
//       id, userId, projectId,
//       events: [{ seq, type, userId, at, payload, snapshot }],
//       final: needsSpec | null,
//       status: 'in_progress' | 'ready' | 'confirmed',
//       createdAt, updatedAt,
//     }
//   }
//
// 不变量：
//   1. append-only：events 只追加，不修改历史条目。
//   2. 隔离：查询时必须同时校验 userId 与 projectId 归属。
//   3. 每次 append 后更新 session.status 和 final 快照。
// ============================================================================

const crypto = require('crypto');

// 确保全局 sessions 对象存在
function ensureStore(db) {
  if (!db.intakeSessions) db.intakeSessions = {};
  return db.intakeSessions;
}

// 新建 session（首次交互时创建）
function createSession(db, { userId, projectId }) {
  const store = ensureStore(db);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  store[id] = {
    id,
    userId,
    projectId,
    events: [],
    final: null,
    status: 'in_progress',
    createdAt: now,
    updatedAt: now,
  };
  return store[id];
}

// 取或建 session（同一 userId+projectId+in_progress 复用同一条链路）
function getOrCreateSession(db, { userId, projectId }) {
  const store = ensureStore(db);
  const existing = Object.values(store).find(
    s => s.userId === userId && s.projectId === projectId && s.status !== 'confirmed'
  );
  if (existing) return existing;
  return createSession(db, { userId, projectId });
}

// 按 session ID 取（用于裁决 / 补答时找回同一条链路）
function getSession(db, sessionId) {
  const store = ensureStore(db);
  return store[sessionId] || null;
}

// append 一条事件
function appendEvent(db, session, { type, userId, payload = {}, snapshot = null }) {
  session.events.push({
    seq: session.events.length + 1,
    type,
    userId,
    at: new Date().toISOString(),
    payload: JSON.parse(JSON.stringify(payload)),  // 深拷贝隔离
    snapshot: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null,  // 深拷贝快照，防止后续污染
  });
  session.updatedAt = new Date().toISOString();
}

// ---- 高层辅助函数（供模块一各端点直接调用）----

// 记录初始输入（/start 时调用）
function recordInitialInput(db, projectId, userId, data) {
  const session = getOrCreateSession(db, { userId, projectId });
  appendEvent(db, session, {
    type: 'initial_input',
    userId,
    payload: {
      initialText: data.initialText,
      deliverForm: data.deliverForm,
      rejected: data.rejected,
    },
    snapshot: data.specSnapshot,
  });
  return session;
}

// 记录交互补全（/answer 时调用）
function recordAnswer(db, projectId, userId, data) {
  const session = getOrCreateSession(db, { userId, projectId });
  appendEvent(db, session, {
    type: 'answer',
    userId,
    payload: {
      answers: data.answers,
    },
    snapshot: data.specSnapshot,
  });
  return session;
}

// 记录阻塞项裁决（/blockers 时调用）
function recordBlockers(db, projectId, userId, data) {
  const session = getOrCreateSession(db, { userId, projectId });
  appendEvent(db, session, {
    type: 'blockers_resolved',
    userId,
    payload: {
      resolutions: data.resolutions,
    },
    snapshot: data.specSnapshot,
  });
  return session;
}

// 记录完成（/complete 时调用，置 session 为 confirmed）
function recordComplete(db, projectId, userId, data) {
  const session = getOrCreateSession(db, { userId, projectId });
  appendEvent(db, session, {
    type: 'complete',
    userId,
    payload: {},
    snapshot: data.specSnapshot,
  });
  // 置最终状态与最终快照
  updateStatus(db, session, { status: 'confirmed', final: data.specSnapshot });
  return session;
}

// 更新 session 状态与最终快照
function updateStatus(db, session, { status, final }) {
  if (status) session.status = status;
  if (final !== undefined) session.final = final;
  session.updatedAt = new Date().toISOString();
}

// 列出某项目下的所有 session（按用户隔离，由上层调用方过滤）
function listByProject(db, projectId) {
  const store = ensureStore(db);
  return Object.values(store)
    .filter(s => s.projectId === projectId)
    .sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''));
}

// 列出某用户在某项目下的 session（双键隔离）
function listByUserAndProject(db, { userId, projectId }) {
  const store = ensureStore(db);
  return Object.values(store)
    .filter(s => s.userId === userId && s.projectId === projectId)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

module.exports = {
  ensureStore,
  createSession,
  getOrCreateSession,
  getSession,
  appendEvent,
  updateStatus,
  listByProject,
  listByUserAndProject,
  recordInitialInput,
  recordAnswer,
  recordBlockers,
  recordComplete,
};