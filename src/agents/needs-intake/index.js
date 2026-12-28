'use strict';
// ============================================================================
// 需求输入模块（Module 1 · needs-intake）
// ----------------------------------------------------------------------------
// 职责：把用户的「抽象/不完善输入」，通过交互，形成明确的「需求输入集 NeedsSpec」。
//       只负责需求获取与澄清，不做系统分析、不生成 SRS/SDD（那是模块二的活）。
//
// 边界：
//   - 输入：用户自由文本初始描述（baselineText）
//   - 输出：NeedsSpec（唯一输出契约，供模块二 SRS 分析模块消费）
//   - 禁止：本模块不读需求，不产出 SRS，不触碰数据库之外的业务模型
//
// 流程（4 阶段）：
//   Stage 1  首输配对 + vibecoding 闸门（non_software 硬终止）
//   Stage 2  交互补全循环（阻塞收敛：缺位 / 冲突 / 推断未确认）
//   Stage 3  完成判定（阻塞清零 + vibecoding 适配 + 证据链完整）
//   Stage 4  前后对比确认（DiffRecord，复用现有 sdd.js 逻辑）
//
// 模板可热更新：改 templates/needs-intake-v1.json 后无需重启即生效。
// ============================================================================

const express = require('express');
const router = express.Router();
const gate = require('./gate');
const pair = require('./pair');
const spec = require('./spec');
const turn = require('./turn');
const reverse = require('./reverse');
const history = require('./history');
const dbm = require('../../core/db');
const { resolveLlmConfig } = require('../../core/secrets');
const { requireAuth } = require('../../core/auth');

// ---- 工具 ----
function getProject(db, req, res) {
  const p = db.projects[req.params.id];
  if (!p || p.ownerId !== req.user.id) {
    res.status(404).json({ error: '项目不存在' });
    return null;
  }
  return p;
}

function persist(db) {
  dbm.save(db);
}

// ---- GET /api/intake/template —— 返回当前模板（前端渲染用，支持热更新）----
router.get('/template', (req, res) => {
  try {
    const tpl = gate.loadTemplate();
    res.json({ ok: true, template: tpl });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ============================================================================
// brownfield 导入：参照现有项目生成/改进产品（OpenSpec brownfield-first 思路）
// ----------------------------------------------------------------------------
// POST /api/intake/import —— 逆向分析现有项目 → 现状基线 NeedsSpec
//   body: { projectId, description?, files?: [{name,content}], tree? }
//   支持 L1（描述式）+ L2（文件/README + 目录树）。
//   产出 p.intake（importMode='brownfield'），items 标 source='existing' 全进 blockers。
//
// POST /api/intake/delta —— 用户对现有项目的改进意见 → 应用到基线
//   body: { projectId, deltas: [{ op:'MODIFIED|ADDED|REMOVED', itemId, value? }] }
//   复用 applyImportDelta；然后重算 gear/blockers/completion，返回 turn 追问。
// ============================================================================

// ---- POST /api/intake/import —— 逆向分析现有项目 ----
router.post('/import', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, description, files, tree } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!description && !(files && files.length)) {
      return res.status(400).json({ error: '需提供现有项目的描述或文件（L1 或 L2 输入）' });
    }

    const cfg = resolveLlmConfig(db, p, 'intake_pairing');
    const sp = await reverse.reverseAnalyze({
      projectId, description, files, tree,
      config: cfg, db, userId: req.user.id,
    });

    p.intake = { ...sp, status: 'in_progress' };
    p.updatedAt = new Date().toISOString();

    // 记录历史：brownfield 导入
    history.recordInitialInput(db, projectId, req.user.id, {
      initialText: sp.baselineText,
      deliverForm: sp.deliverForm,
      rejected: false,
      specSnapshot: sp,
    });
    persist(db);

    const tpl = gate.loadTemplate();
    const turnResult = turn.buildTurn(sp, tpl);
    res.json({
      ok: true,
      importMode: 'brownfield',
      spec: sp,
      summary: sp.importSummary,
      blockers: sp.blockers || [],
      gear: sp.gear,
      gearLabel: sp.gearLabel,
      activeCount: sp.activeCount,
      turn: turnResult,
      stopReady: turnResult.stopReady,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/intake/delta —— 应用用户对现有项目的改进意见 ----
router.post('/delta', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, deltas } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.intake || p.intake.importMode !== 'brownfield') {
      return res.status(400).json({ error: '仅 brownfield 导入项目支持 delta 变更', code: 'NOT_BROWNFIELD' });
    }
    if (!deltas || !deltas.length) {
      return res.status(400).json({ error: '需提供至少一条变更' });
    }

    const tpl = gate.loadTemplate();
    const { spec: sp, applied } = spec.applyImportDelta(p.intake, deltas, tpl);

    // 重算
    const updated = spec.computeGear(sp, tpl);
    spec.collectBlockers(updated, tpl);
    spec.deriveProfile(updated);
    spec.evaluateCompletion(updated, tpl);

    p.intake = { ...updated, status: updated.stopReady ? 'ready' : 'in_progress' };
    p.updatedAt = new Date().toISOString();

    history.recordAnswer(db, projectId, req.user.id, {
      answers: applied.map(a => ({ id: a.itemId, value: a.ok ? '变更' : '' })),
      specSnapshot: updated,
    });
    persist(db);

    const turnResult = turn.buildTurn(updated, tpl);
    res.json({
      ok: true,
      applied,
      spec: updated,
      blockers: updated.blockers || [],
      gear: updated.gear,
      gearLabel: updated.gearLabel,
      activeCount: updated.activeCount,
      turn: turnResult,
      stopReady: turnResult.stopReady,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/intake/start —— 首输配对 + vibecoding 闸门 ----
// body: { projectId, initialText, deliverForm? }
router.post('/start', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, initialText, deliverForm } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (!initialText || !String(initialText).trim()) {
      return res.status(400).json({ error: '初始描述不能为空' });
    }
    const text = String(initialText).trim();

    const tpl = gate.loadTemplate();
    const cfg = resolveLlmConfig(db, p, 'intake_pairing');

    // 配对
    const pairing = await pair.pair({ text, tpl, config: cfg, db, projectId, userId: req.user.id });

    // 构建 NeedsSpec
    let sp = spec.blankSpec(projectId, 'initial_input_v1');
    sp.baselineText = text;
    sp = spec.applyPairing(sp, tpl, pairing);

    // 前端决策树已选 deliverForm → 注入
    if (deliverForm && String(deliverForm).trim()) {
      sp = spec.applyAnswer(sp, { id: 'deliverForm', value: String(deliverForm).trim() });
    }

    // 计算复杂度刻度 + 阻塞项
    sp = spec.computeGear(sp, tpl);
    spec.collectBlockers(sp, tpl);
    sp = spec.deriveProfile(sp);
    sp = spec.evaluateCompletion(sp, tpl);

    // vibecoding 闸门：仅在用户显式选了非软件形式时劝退；未选/待补则继续
    if (sp.projectKind === 'non_software') {
      p.intake = { ...sp, status: 'rejected', rejectMessage: gate.evaluateVibecodingFit(sp.deliverForm, tpl).rejectMessage };
      // 记录历史：初始输入（被劝退）
      history.recordInitialInput(db, projectId, req.user.id, {
        initialText: text,
        deliverForm: deliverForm || null,
        pairing,
        rejected: true,
        specSnapshot: sp,
      });
      persist(db);
      return res.json({
        ok: false,
        rejected: true,
        projectKind: sp.projectKind,
        rejectMessage: p.intake.rejectMessage,
      });
    }

    // 存入项目
    p.intake = { ...sp, status: 'in_progress' };
    p.updatedAt = new Date().toISOString();

    // 记录历史：初始输入（含首输配对结果与复杂度刻度），按 userId 隔离
    history.recordInitialInput(db, projectId, req.user.id, {
      initialText: text,
      deliverForm: deliverForm || null,
      pairing,
      rejected: false,
      specSnapshot: sp,
    });
    persist(db);

    // 返回当前状态（含定向追问 turn）
    const turnResult = turn.buildTurn(sp, tpl);
    res.json({
      ok: true,
      rejected: false,
      spec: sp,
      blockers: sp.blockers || [],
      gear: sp.gear,
      gearReason: sp.gearReason,
      gearLabel: sp.gearLabel,
      signals: sp.signals || {},
      activeCount: sp.activeCount,
      // 定向追问：追问的是"缺陷"，不是"还缺哪条"
      turn: turnResult,
      stopReady: turnResult.stopReady,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/intake/answer —— 用户补答 → 重新配对 → 返回下一轮 ----
// body: { projectId, answers: [{ id, value }] }
router.post('/answer', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, answers } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (!p.intake || p.intake.status === 'rejected') {
      return res.status(400).json({ error: '尚无有效初始配对' });
    }

    let sp = p.intake;
    for (const a of (answers || [])) {
      if (a && a.id && String(a.value || '').trim()) {
        sp = spec.applyAnswer(sp, a);
      }
    }
    sp = spec.computeGear(sp, gate.loadTemplate());
    spec.collectBlockers(sp, gate.loadTemplate());
    sp = spec.deriveProfile(sp);
    sp = spec.evaluateCompletion(sp, gate.loadTemplate());

    p.intake = { ...sp, status: sp.stopReady ? 'ready' : 'in_progress' };
    p.updatedAt = new Date().toISOString();

    // 记录历史：交互补全
    history.recordAnswer(db, projectId, req.user.id, {
      answers: answers || [],
      specSnapshot: sp,
    });
    persist(db);

    // 定向追问（追问的是"缺陷"，不是"还缺哪条"）
    const tpl = gate.loadTemplate();
    const turnResult = turn.buildTurn(sp, tpl);
    res.json({
      ok: true,
      spec: sp,
      blockers: sp.blockers || [],
      gear: sp.gear,
      gearReason: sp.gearReason,
      gearLabel: sp.gearLabel,
      signals: sp.signals || {},
      activeCount: sp.activeCount,
      turn: turnResult,
      stopReady: turnResult.stopReady,
      // 兼容字段：保留 missing 供旧前端渐变迁移
      missing: [],
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/intake/blockers —— 用户裁决推断项（确认/否定）----
// body: { projectId, blockers: [{ id, accept: bool, revisedValue? }] }
router.post('/blockers', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, blockers } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (!p.intake) {
      return res.status(400).json({ error: '尚无需求采集记录' });
    }

    let sp = p.intake;
    for (const b of (blockers || [])) {
      if (!b || !b.id) continue;
      sp = spec.resolveBlocker(sp, b.id, {
        accept: !!b.accept,
        revisedValue: b.revisedValue || '',
      });
    }

    const tpl = gate.loadTemplate();
    spec.collectBlockers(sp, tpl);
    sp = spec.deriveProfile(sp);
    sp = spec.evaluateCompletion(sp, tpl);

    p.intake = { ...sp, status: sp.stopReady ? 'ready' : 'in_progress' };
    p.updatedAt = new Date().toISOString();

    // 记录历史：阻塞项裁决
    history.recordBlockers(db, projectId, req.user.id, {
      resolutions: blockers || [],
      specSnapshot: sp,
    });
    persist(db);

    res.json({
      ok: true,
      spec: sp,
      blockers: sp.blockers || [],
      stopReady: sp.stopReady,
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- POST /api/intake/complete —— 生成 NeedsSpec + DiffRecord → 过闸 ----
// 前置：stopReady=true 且 blockers 全清零。
// 通过后：置 confirmed，并触发模块二 SRS 分析（PM+架构师双子 agent）。
// body: { projectId }
router.post('/complete', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (!p.intake || !p.intake.stopReady) {
      return res.status(400).json({ error: '需求信息尚未满足完成条件', code: 'INTAKE_NOT_READY' });
    }
    // blockers 必须清零，否则模块一会把模型推断当用户事实传给下游
    if ((p.intake.blockers || []).length > 0) {
      return res.status(400).json({
        error: '尚有未确认的推断项，请逐条确认或否定后再放行',
        code: 'BLOCKERS_PENDING',
        blockers: p.intake.blockers,
      });
    }

    const sp = p.intake;
    sp.allConfirmed = true;
    sp.status = 'confirmed';
    p.intake = sp;
    p.updatedAt = new Date().toISOString();

    // 记录历史：完成（置 session 为 confirmed，写入最终需求快照）
    history.recordComplete(db, projectId, req.user.id, {
      specSnapshot: sp,
    });
    persist(db);

    // 触发模块二：SRS 分析模块（产品经理 + 架构师 双子 agent）
    // 通过读取 p.intake（即 NeedsSpec）触发，不直接调用于此处。
    // 模块二路由 /api/srs/analyze 会由前端在 complete 成功后调用。

    res.json({
      ok: true,
      spec: sp,
      nextStep: {
        module: 'srs-analysis',
        endpoint: `/api/srs/analyze`,
        note: '需求输入模块已完成，可进入模块二 SRS 分析（PM+架构师双子 agent 生成 SRS 文档群）。',
      },
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/intake/state —— 查询当前采集状态（供前端向导渲染）----
router.get('/state/:projectId', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = db.projects[req.params.projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (!p.intake) return res.json({ ok: true, hasIntake: false });
    res.json({ ok: true, hasIntake: true, spec: p.intake });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/intake/history/:projectId —— 查询需求输入历史 ----
// 按 userId 隔离：只能看到自己的历史；支持 ?userId= 查看全部（同项目多人场景，可扩展为 admin 才可见）
// 返回 session 列表，每条含 userId/status/events 计数/最终需求摘要。
router.get('/history/:projectId', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const projectId = req.params.projectId;
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }

    // 列出该项目下当前用户的所有 session（双键隔离）
    const sessions = history.listByUserAndProject(db, {
      userId: req.user.id,
      projectId,
    });

    res.json({
      ok: true,
      projectId,
      sessions: sessions.map(s => ({
        id: s.id,
        userId: s.userId,
        status: s.status,
        eventCount: s.events.length,
        startedAt: s.createdAt,
        updatedAt: s.updatedAt,
        // 每条事件类型序列（时间线）
        timeline: s.events.map(e => ({
          seq: e.seq,
          type: e.type,
          at: e.at,
        })),
        // 最终需求摘要（只有 confirmed 才有 final）
        hasFinal: !!s.final,
        finalSummary: s.final ? {
          productKind: s.final.projectKind,
          deliverForm: s.final.deliverForm,
          gear: s.final.gear,
          itemNames: (s.final.items || []).filter(i => i.confirmedByUser).map(i => i.id),
        } : null,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// ---- GET /api/intake/history-detail/:projectId/:sessionId —— 查询单条 session 完整历史 ----
router.get('/history-detail/:projectId/:sessionId', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, sessionId } = req.params;
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) {
      return res.status(404).json({ error: '项目不存在' });
    }
    const session = history.getSession(db, sessionId);
    if (!session || session.projectId !== projectId || session.userId !== req.user.id) {
      return res.status(404).json({ error: '历史记录不存在或无权访问' });
    }
    res.json({ ok: true, session });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

module.exports = router;
