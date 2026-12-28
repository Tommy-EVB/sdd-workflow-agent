'use strict';
// 数据层：JSON 文件存储（沙箱无外部数据库）。
// 文件：data/db.json。写入带节流防抖。
// 关键设计：单例缓存（_cache）——所有模块 require 本模块后拿到的 db 是同一个对象，
// 子路由的写入（intake/srs/sdd）对主服务路由立即可见，避免 stale-read。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

let _cache = null;   // 进程内单例缓存

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({
      config: { admin: null, llm: { baseUrl: '', apiKey: '', model: '' } },
      users: {}, sessions: {}, projects: {}, llmTrace: {}, userSecrets: {},
      intakeSessions: {},   // 需求输入历史（按 userId+projectId 隔离）
    }, null, 2), 'utf8');
  }
}

// 返回进程内单例缓存（同一 Node 进程内所有调用者共享同一对象）。
// 若缓存尚未初始化则从磁盘读一次并缓存；后续调用直接返回缓存。
function load() {
  ensureDataDir();
  if (_cache) return _cache;
  _cache = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  return _cache;
}

let saveTimer = null;
function save(db) {
  // 确保缓存引用与最新写入一致（若调用者传入的 db 对象与 _cache 不同，同步指针）
  _cache = db;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
    } catch (e) {
      console.error('[db] save failed:', e.message);
    }
  }, 150);
}

function uuid() { return crypto.randomUUID(); }

module.exports = { load, save, uuid, ensureDataDir };
