'use strict';
// 鉴权中间件（个人模式：单管理员）
// 独立模块供 needs-intake 等子模块复用；db 通过 dbm 惰性加载。
const dbm = require('./db');

function currentUser(req) {
  const sid = req.cookies && req.cookies.sid;
  if (!sid) return null;
  const db = dbm.load();
  const s = db.sessions && db.sessions[sid];
  if (!s || s.expiresAt < Date.now()) return null;
  return (db.users && db.users[s.userId]) || null;
}

function requireAuth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: '未登录', code: 'NO_AUTH' });
  req.user = u;
  next();
}

module.exports = { currentUser, requireAuth };
