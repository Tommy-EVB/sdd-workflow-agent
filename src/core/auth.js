'use strict';
// 本地免登录模式：取消登录页，所有请求自动以「本地默认用户」身份执行。
// 仍保留 requireAuth 这个中间件接口，供 needs-intake / srs-agent / sdd-agents
// 等子模块复用——它们依赖 req.user.id 做项目归属校验与需求历史双键隔离。
// 各模块无需改动，也不会再出现 401 NO_AUTH。
const dbm = require('./db');

// 空库兜底：连 db.example.json 都没载入时也有一个稳定 id
const LOCAL_FALLBACK = {
  id: 'local-user',
  displayName: '本地用户',
  isPlatformAdmin: true,
};

function currentUser() {
  const db = dbm.load();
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

module.exports = { currentUser, requireAuth };
