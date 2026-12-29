'use strict';
// ============================================================================
// 独立后端模块 · 项目立项问卷（questionnaire）
// ----------------------------------------------------------------------------
// 取代原「needs-intake 定向问诊」：取消逐轮追问/推断裁决，改为问卷模板驱动。
//
// 流程：
//   1. 用户提交初始输入 → POST /start
//   2. 智能体把初始输入与问卷逐题比对（LLM 优先，规则兜底），
//      判断问卷是否完整；**只把用户没提供资料的问题返回给前端**
//   3. 用户补齐 → POST /answer 复核完整性
//   4. 完整 → POST /complete 产出 NeedsSpec（p.intake），放行 SRS 分析
//
// 问卷模板独立存储于 data/questionnaire-template.json，可通过后端端点增删改。
// 下游契约不变：模块二仍消费 p.intake（NeedsSpec）。
// ============================================================================
const express = require('express');
const router = express.Router();
const dbm = require('../../core/db');
const { requireAuth } = require('../../core/auth');
const { resolveLlmConfig } = require('../../core/secrets');
const tplStore = require('./template');
const { compare, checkCompleteness } = require('./compare');
const { buildNeedsSpec, markConfirmed } = require('./build');

function persist(db) { dbm.save(db); }
function getProject(db, req, res) {
  const p = db.projects[req.params.projectId || req.body?.projectId];
  if (!p || p.ownerId !== req.user.id) { res.status(404).json({ error: '项目不存在' }); return null; }
  return p;
}
function decorate(questions, reasons) {
  return questions.map(q => ({ ...q, reason: (reasons && reasons[q.id]) || '' }));
}

// ===========================================================================
// 一、问卷模板管理（后端可扩展问题）
// ===========================================================================

// GET /api/questionnaire/template
router.get('/template', (req, res) => {
  try { res.json({ ok: true, template: tplStore.loadTemplate() }); }
  catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// POST /api/questionnaire/questions —— 增加问卷问题
// body: { label, question?, kind?, required?, hint?, options?, keywords?, order?, id? }
router.post('/questions', requireAuth, (req, res) => {
  try {
    const r = tplStore.addQuestion(req.body || {});
    res.json({ ok: true, question: r.question, template: r.template });
  } catch (e) { res.status(400).json({ error: e.message, code: e.code || 'BAD_QUESTION' }); }
});

// POST /api/questionnaire/questions/reset —— 恢复出厂 3 个基础问题
router.post('/questions/reset', requireAuth, (req, res) => {
  try { res.json({ ok: true, template: tplStore.resetTemplate() }); }
  catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// PUT /api/questionnaire/questions/:id —— 修改问题
router.put('/questions/:id', requireAuth, (req, res) => {
  try {
    const q = tplStore.updateQuestion(req.params.id, req.body || {});
    if (!q) return res.status(404).json({ error: '问题不存在', code: 'NOT_FOUND' });
    res.json({ ok: true, question: q, template: tplStore.loadTemplate() });
  } catch (e) { res.status(400).json({ error: e.message, code: e.code || 'BAD_QUESTION' }); }
});

// DELETE /api/questionnaire/questions/:id?force=1 —— 删除问题（内置基础题需 force）
router.delete('/questions/:id', requireAuth, (req, res) => {
  try {
    const r = tplStore.removeQuestion(req.params.id, req.query.force === '1');
    if (!r.ok) return res.status(400).json({ error: r.code === 'BUILTIN_PROTECTED' ? '内置基础问题受保护，需 force=1' : '问题不存在', code: r.code });
    res.json({ ok: true, template: r.template });
  } catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// ===========================================================================
// 二、问卷流程
// ===========================================================================

// POST /api/questionnaire/start —— 智能体比对初始输入与问卷，只返回缺失问题
// body: { projectId, initialText? }
router.post('/start', requireAuth, async (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    const text = String((req.body.initialText || p.problemStatement || '')).trim();
    if (!text) return res.status(400).json({ error: '初始描述不能为空', code: 'EMPTY_INPUT' });

    const template = tplStore.loadTemplate();
    const questions = template.questions;
    const config = resolveLlmConfig(db, p, 'questionnaire_compare');

    // 核心：先智能体比对，再决定问什么
    const result = await compare({
      text, questions, config, db, projectId, userId: req.user.id,
    });

    const answers = result.answered.map(a => ({ id: a.id, value: a.value, evidence: a.evidence }));
    const completeness = checkCompleteness({ questions, answers });
    const reasons = {};
    for (const m of result.missing) reasons[m.id] = m.reason;
    const pending = questions.filter(q => completeness.remaining.some(r => r.id === q.id));

    p.questionnaire = {
      status: completeness.complete ? 'ready' : 'in_progress',
      initialText: text,
      templateVersion: template.templateVersion,
      compareMode: result.mode,
      compareResult: result,
      answers,
      askedIds: pending.map(q => q.id),
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    p.updatedAt = new Date().toISOString();
    // 重新比对时清掉旧的已确认 NeedsSpec，避免下游读到过期数据
    if (p.intake && p.intake.baseline === 'questionnaire_v1') p.intake = null;
    persist(db);

    res.json({
      ok: true,
      mode: result.mode,                 // llm | rule（智能体降级路径）
      initialText: text,
      templateVersion: template.templateVersion,
      questionCount: questions.length,
      covered: result.answered,          // 已覆盖题（含 evidence，可溯源）
      questions: decorate(pending, reasons), // 只返回缺失题，不弹整份问卷
      reasons,
      answers,
      completeness,
      note: result.mode === 'rule'
        ? '模型不可用，本轮由规则比对智能体完成完整性检查（配置 LLM 后可获得语义级判定）。'
        : '智能体已完成初始输入与问卷的逐题比对。',
    });
  } catch (e) {
    res.status(500).json({ error: e.message, code: e.code });
  }
});

// POST /api/questionnaire/answer —— 提交补答并复核完整性
// body: { projectId, answers: [{ id, value }] }
router.post('/answer', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId, answers } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.questionnaire) return res.status(400).json({ error: '请先提交初始输入完成比对', code: 'NOT_STARTED' });
    const template = tplStore.loadTemplate();
    const questions = template.questions;

    const map = new Map((p.questionnaire.answers || []).map(a => [a.id, a]));
    for (const a of (answers || [])) {
      if (a && a.id && String(a.value || '').trim()) {
        map.set(a.id, { id: a.id, value: String(a.value).trim(), evidence: a.evidence || '' });
      }
    }
    const merged = [...map.values()];
    const completeness = checkCompleteness({ questions, answers: merged });
    const remainingDefs = questions.filter(q => completeness.remaining.some(r => r.id === q.id));
    const reasons = {};
    for (const r of completeness.remaining) reasons[r.id] = r.reason;

    p.questionnaire.answers = merged;
    p.questionnaire.askedIds = remainingDefs.map(q => q.id);
    p.questionnaire.status = completeness.complete ? 'ready' : 'in_progress';
    p.questionnaire.updatedAt = new Date().toISOString();
    p.updatedAt = new Date().toISOString();
    persist(db);

    res.json({
      ok: true,
      answers: merged,
      questions: decorate(remainingDefs, reasons),
      reasons,
      completeness,
      spec: completeness.complete
        ? buildNeedsSpec({ project: p, questions, answers: merged, initialText: p.questionnaire.initialText,
            compareResult: p.questionnaire.compareResult, templateVersion: template.templateVersion })
        : null,
    });
  } catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// POST /api/questionnaire/complete —— 问卷完整 → 生成 NeedsSpec，放行模块二
// body: { projectId }
router.post('/complete', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const { projectId } = req.body || {};
    const p = db.projects[projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    if (!p.questionnaire) return res.status(400).json({ error: '请先完成问卷比对', code: 'NOT_STARTED' });

    const template = tplStore.loadTemplate();
    const answers = p.questionnaire.answers || [];
    const completeness = checkCompleteness({ questions: template.questions, answers });
    if (!completeness.complete) {
      return res.status(400).json({
        error: '问卷尚未完整，不能放行', code: 'QUESTIONNAIRE_INCOMPLETE',
        remaining: completeness.remaining,
      });
    }

    const spec = buildNeedsSpec({
      project: p, questions: template.questions, answers,
      initialText: p.questionnaire.initialText,
      compareResult: p.questionnaire.compareResult,
      templateVersion: template.templateVersion,
    });
    markConfirmed(spec, db, req.user.id);
    p.intake = spec;
    p.questionnaire.status = 'completed';
    p.questionnaire.updatedAt = new Date().toISOString();
    p.updatedAt = new Date().toISOString();
    persist(db);

    res.json({
      ok: true, spec,
      nextStep: {
        module: 'srs-analysis',
        endpoint: '/api/srs/analyze',
        note: '问卷已完成并生成 NeedsSpec，可进入模块二 SRS 分析（PM + 架构师双子 agent）。',
      },
    });
  } catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// GET /api/questionnaire/state/:projectId —— 查询问卷会话状态
router.get('/state/:projectId', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = getProject(db, req, res);
    if (!p) return;
    if (!p.questionnaire) return res.json({ ok: true, started: false, hasIntake: !!p.intake });
    const template = tplStore.loadTemplate();
    const questions = template.questions;
    const completeness = checkCompleteness({ questions, answers: p.questionnaire.answers || [] });
    const pending = questions.filter(q => (p.questionnaire.askedIds || []).includes(q.id));
    res.json({
      ok: true, started: true,
      session: p.questionnaire,
      questions: pending,
      completeness,
      hasIntake: !!p.intake,
    });
  } catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

// POST /api/questionnaire/restart —— 清空当前问卷会话（重新比对）
router.post('/restart', requireAuth, (req, res) => {
  try {
    const db = dbm.load();
    const p = db.projects[(req.body || {}).projectId];
    if (!p || p.ownerId !== req.user.id) return res.status(404).json({ error: '项目不存在' });
    p.questionnaire = null;
    if (p.intake && p.intake.baseline === 'questionnaire_v1') p.intake = null;
    p.updatedAt = new Date().toISOString();
    persist(db);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message, code: e.code }); }
});

module.exports = router;
