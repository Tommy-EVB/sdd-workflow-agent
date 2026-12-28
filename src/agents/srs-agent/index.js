'use strict';
// ============================================================================
// 模块二 · SRS 分析模块（srs-agent）—— 路由入口
// ----------------------------------------------------------------------------
// 对外 3 个端点：
//   POST /api/srs/analyze   —— 触发 PM+架构师 双子 agent，产出 SRS 文档群
//   GET  /api/srs/:id       —— 查询某次 SRS 分析结果
//   POST /api/srs/confirm   —— 用户确认 SRS（进入 SDD 生成前置）
//
// 接口契约（与模块一的衔接）：
//   输入：NeedsSpec（模块一输出契约，p.intake）
//   输出：srsResult（SRS 文档群 + 双子 agent 分析结果）
//
// 不变量：本模块只读消费 NeedsSpec，不修改它；SRS 结果写入 p.srs。
// ============================================================================
const express = require('express');
const router = express.Router();
const dbm = require('../../core/db');
const { resolveLlmConfig } = require('../../core/secrets');
const { requireAuth } = require('../../core/auth');
const { orchestrate } = require('./orchestrate');

function persist(db) { dbm.save(db); }

// ---- POST /api/srs/analyze —— 触发双子 agent，产出 SRS ----
// body: { projectId }
router.post('/analyze', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    // 前置：必须先有确认过的 NeedsSpec（模块一已放行）
    if (!p.intake || !p.intake.allConfirmed) {
      return res.status(400).json({
        error: '需先完成需求输入模块（NeedsSpec 已确认）才能做 SRS 分析',
        code: 'NEEDSSPEC_NOT_CONFIRMED',
      });
    }

    const cfg = resolveLlmConfig(db, p, 'srs_pm');
    const srs = await orchestrate({ needsSpec: p.intake, project: p, config: cfg, db, userId: req.user.id });

    p.srs = srs;
    p.updatedAt = new Date().toISOString();
    persist(db);

    res.json({ ok: true, srs });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/srs/:id —— 查询 SRS 结果 ----
router.get('/:id', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = db.projects[req.params.id];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.srs) return res.status(404).json({ error: '尚无 SRS 分析结果', code: 'NO_SRS' });
    res.json({ ok: true, srs: p.srs });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/srs/confirm —— 用户确认 SRS ----
router.post('/confirm', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.srs) return res.status(400).json({ error: '尚无 SRS 分析结果', code: 'NO_SRS' });
    p.srs.confirmedBy = req.user.id;
    p.srs.confirmedAt = new Date().toISOString();
    p.updatedAt = new Date().toISOString();
    persist(db);
    res.json({ ok: true, srs: p.srs, note: 'SRS 已确认，可进入 SDD 生成阶段' });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

module.exports = router;
