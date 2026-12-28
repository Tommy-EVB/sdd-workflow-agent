'use strict';
// ============================================================================
// 模块三 · SDD 生成模块 —— 路由入口
// ----------------------------------------------------------------------------
// 端点：
//   POST /api/sdd/generate        —— 触发 5 agent 流水线，产出完整 SDD 文件群
//   GET  /api/sdd/:id             —— 查询 SDD 文件群
//   POST /api/sdd/confirm         —— 用户确认 SDD（进入导出前置）
//   POST /api/sdd/delta           —— 提交规范增量（边实现边补充规范）
//   POST /api/sdd/delta/apply     —— 确认并合并增量回主规范
//   POST /api/sdd/verify          —— AI 编码后三层验收，产出 verification.md
//   GET  /api/sdd/:id/export      —— 导出文件群（zip 内容，前端打包下载）
//
// 接口契约：
//   输入：项目 p.srs（模块二已确认 SRS）
//   输出：项目 p.sdd（SDD 文件群）
//
// 不变量：
//   - /generate 前置：p.srs 存在（建议已 confirmedByUser）
//   - /verify 前置：p.sdd 存在
//   - 文件路径白名单校验（防 LLM 越权写文件）
// ============================================================================
const express = require('express');
const router = express.Router();
const dbm = require('../../core/db');
const { resolveLlmConfig } = require('../../core/secrets');
const { requireAuth } = require('../../core/auth');
const { orchestrate, buildDelta, applyDelta, isAllowed, sortFiles } = require('./orchestrate');
const { verifyGenerate, renderVerificationMd } = require('./verify');

function persist(db) { dbm.save(db); }

function getProject(db, req, res) {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) {
    res.status(404).json({ error: '项目不存在' });
    return null;
  }
  return p;
}

// ---- POST /api/sdd/generate —— 触发流水线，产出 SDD 文件群 ----
// body: { projectId }
router.post('/generate', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    // 前置：必须先有 SRS（模块二产出）
    if (!p.srs) {
      return res.status(400).json({
        error: '需先完成 SRS 分析（模块二）才能生成 SDD',
        code: 'SRS_NOT_READY',
      });
    }

    const cfg = resolveLlmConfig(db, p, 'sdd_generation');
    const sdd = await orchestrate({ srs: p.srs, project: p, config: cfg, db, userId: req.user.id });

    // 保留已有确认状态（若重新生成，重置确认）
    p.sdd = sdd;
    p.updatedAt = new Date().toISOString();
    persist(db);

    res.json({ ok: true, sdd });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/sdd/:id —— 查询 SDD（:id 这里用 projectId，与 srs 路由一致）----
router.get('/:id', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(404).json({ error: '尚无 SDD 文件群', code: 'NO_SDD' });
    res.json({ ok: true, sdd: p.sdd });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/sdd/confirm —— 用户确认 SDD ----
// body: { projectId }
router.post('/confirm', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(400).json({ error: '尚无 SDD 文件群', code: 'NO_SDD' });
    p.sdd.sddConfirmedBy = req.user.id;
    p.sdd.sddConfirmedAt = new Date().toISOString();
    // 确认时把所有文件标 confirmed
    p.sdd.files = (p.sdd.files || []).map(f => ({ ...f, confirmed: true }));
    p.updatedAt = new Date().toISOString();
    persist(db);
    res.json({ ok: true, sdd: p.sdd, note: 'SDD 已确认，可导出；后续实现中可提交 delta 增量更新规范。' });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/sdd/delta —— 提交规范增量（边实现边补充规范）----
// body: { projectId, op, file, section?, content?, reason?, source? }
router.post('/delta', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, op, file, section, content, reason, source } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(400).json({ error: '尚无 SDD 文件群', code: 'NO_SDD' });

    const delta = buildDelta({ op, file, section, content, reason, source });
    p.sdd.deltas = p.sdd.deltas || [];
    p.sdd.deltas.push(delta);
    p.updatedAt = new Date().toISOString();
    persist(db);
    res.json({ ok: true, delta, note: '增量已记录（pending）。确认后调用 /delta/apply 合并回主规范。' });
  } catch (e) {
    res.status(e.code === 'PATH_NOT_ALLOWED' || e.code === 'BAD_DELTA_OP' || e.code === 'SECTION_REQUIRED' ? 400 : 500)
      .json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/sdd/delta/apply —— 确认并合并增量回主规范 ----
// body: { projectId, deltaId }
router.post('/delta/apply', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, deltaId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(400).json({ error: '尚无 SDD 文件群', code: 'NO_SDD' });

    const delta = (p.sdd.deltas || []).find(d => d.id === deltaId);
    if (!delta) return res.status(404).json({ error: '增量不存在', code: 'NO_DELTA' });
    if (delta.status === 'applied') return res.status(400).json({ error: '该增量已应用', code: 'ALREADY_APPLIED' });

    p.sdd.files = applyDelta(p.sdd.files, delta);
    delta.status = 'applied';
    delta.appliedAt = new Date().toISOString();
    p.sdd.updatedAt = new Date().toISOString();
    p.updatedAt = new Date().toISOString();
    persist(db);
    res.json({ ok: true, sdd: p.sdd, note: '增量已合并回主规范。' });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/sdd/verify —— AI 编码后三层验收 ----
// body: { projectId, impl: { summary, endpoints[], entities[], modules[], notes[] } }
router.post('/verify', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, impl } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(400).json({ error: '尚无 SDD 文件群，无法验收', code: 'NO_SDD' });
    if (!p.srs) return res.status(400).json({ error: '尚无 SRS，无法验收', code: 'NO_SRS' });

    const cfg = resolveLlmConfig(db, p, 'sdd_generation');
    const { verdict, degraded } = await verifyGenerate({ srs: p.srs, sdd: p.sdd, impl, config: cfg, db, userId: req.user.id });

    const md = renderVerificationMd(p.srs, verdict);
    // 移除旧的 verification.md 再加新的
    const files = (p.sdd.files || []).filter(f => f.path !== 'verification.md');
    files.push({
      path: 'verification.md', content: md, agent: 'verify',
      verdict: verdict.overall, degraded,
      generatedAt: new Date().toISOString(), confirmed: true,
    });
    p.sdd.files = sortFiles(files);
    p.sdd.lastVerification = { overall: verdict.overall, degraded, at: new Date().toISOString() };
    p.updatedAt = new Date().toISOString();
    persist(db);

    res.json({ ok: true, verdict: verdict.overall, verification: md, sdd: p.sdd });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/sdd/:id/export —— 导出文件群 ----
router.get('/:id/export', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.sdd) return res.status(400).json({ error: '尚无 SDD 文件群', code: 'NO_SDD' });
    const files = (p.sdd.files || []).map(f => ({ path: f.path, content: f.content }));
    res.json({
      ok: true,
      files,
      note: p.sdd.sddConfirmedBy ? '已确认，可导出' : '未确认（仅预览）',
      // 一并带上 SRS 文档（若有）
      srsFiles: (p.srs && p.srs.files || []).map(f => ({ path: f.path, content: f.content })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

module.exports = router;
