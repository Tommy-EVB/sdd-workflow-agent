'use strict';
// ============================================================================
// 问卷模板存储（独立后端模块 · questionnaire）
// ----------------------------------------------------------------------------
// 设计：
//   - 出厂模板：templates/questionnaire-v1.json（随代码分发，含 3 个基础问题）
//   - 运行时模板：data/questionnaire-template.json（首次启动自动从出厂模板初始化）
//   - 所有增删改查都落在运行时文件；每次读取都从磁盘加载（热生效，无需重启）
//   - 通过 POST /api/questionnaire/questions 即可「通过后端增加问卷问题」
// 不变量：id 唯一且为合法标识符；kind ∈ text/textarea/choice；choice 必须带 options。
// ============================================================================
const fs = require('fs');
const path = require('path');

const FACTORY_FILE = path.join(__dirname, '..', '..', '..', 'templates', 'questionnaire-v1.json');
const DATA_DIR = path.join(__dirname, '..', '..', '..', 'data');
const RUNTIME_FILE = path.join(DATA_DIR, 'questionnaire-template.json');

const KINDS = ['text', 'textarea', 'choice'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 出厂模板（只读，用于初始化与「恢复默认」）
function factoryTemplate() {
  return readJson(FACTORY_FILE);
}

// 校验 + 归一化模板结构
function normalize(tpl) {
  if (!tpl || typeof tpl !== 'object') throw Object.assign(new Error('模板必须是对象'), { code: 'BAD_TEMPLATE' });
  const out = {
    templateVersion: tpl.templateVersion || 'questionnaire-v1',
    title: tpl.title || '项目立项问卷',
    intro: tpl.intro || '',
    questions: [],
  };
  const seen = new Set();
  for (const q of (tpl.questions || [])) {
    if (!q || !q.id) continue;
    const id = String(q.id).trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) throw Object.assign(new Error(`问题 id 非法：${id}`), { code: 'BAD_QUESTION_ID' });
    if (seen.has(id)) throw Object.assign(new Error(`问题 id 重复：${id}`), { code: 'DUP_QUESTION_ID' });
    seen.add(id);
    const kind = KINDS.includes(q.kind) ? q.kind : 'text';
    const item = {
      id,
      label: String(q.label || id).trim(),
      question: String(q.question || q.label || id).trim(),
      hint: String(q.hint || '').trim(),
      kind,
      required: q.required !== false,
      builtin: !!q.builtin,
      order: Number.isFinite(q.order) ? q.order : 0,
      keywords: Array.isArray(q.keywords) ? q.keywords.map(String) : [],
      feeds: Array.isArray(q.feeds) ? q.feeds.map(String) : [],
    };
    if (kind === 'choice') {
      item.options = (q.options || []).map(o => ({
        value: String(o.value).trim(),
        label: String(o.label || o.value).trim(),
        aliases: Array.isArray(o.aliases) ? o.aliases.map(String) : [],
      }));
      if (!item.options.length) throw Object.assign(new Error(`choice 问题 ${id} 缺少 options`), { code: 'BAD_OPTIONS' });
    }
    out.questions.push(item);
  }
  out.questions.sort((a, b) => a.order - b.order);
  return out;
}

// 读取运行时模板（不存在则从出厂模板初始化）
function loadTemplate() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(RUNTIME_FILE)) {
    const tpl = normalize(factoryTemplate());
    fs.writeFileSync(RUNTIME_FILE, JSON.stringify(tpl, null, 2), 'utf8');
    return tpl;
  }
  return normalize(readJson(RUNTIME_FILE));
}

function saveTemplate(tpl) {
  const n = normalize(tpl);
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(RUNTIME_FILE, JSON.stringify(n, null, 2), 'utf8');
  return n;
}

function slugify(s) {
  const base = String(s || '').toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')
    .replace(/^_+|_+$/g, '');
  // 中文转拼音不可靠 → 生成 q_ 前缀 + 时间戳尾码，保证合法且唯一
  if (!/^[a-z]/i.test(base)) return 'q_' + Date.now().toString(36);
  return base.replace(/[\u4e00-\u9fa5]/g, '').slice(0, 40) || 'q_' + Date.now().toString(36);
}

// 新增问题（后端扩展问卷的入口）
function addQuestion(input) {
  const tpl = loadTemplate();
  const label = String(input.label || input.question || '').trim();
  if (!label) throw Object.assign(new Error('label / question 不能为空'), { code: 'BAD_QUESTION' });
  let id = String(input.id || '').trim() || slugify(label);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(id)) id = 'q_' + Date.now().toString(36);
  if (tpl.questions.some(q => q.id === id)) id = id + '_' + Date.now().toString(36).slice(-4);

  const q = {
    id,
    label,
    question: String(input.question || label).trim(),
    hint: String(input.hint || '').trim(),
    kind: KINDS.includes(input.kind) ? input.kind : 'text',
    required: input.required !== false,
    builtin: false,
    order: Number.isFinite(input.order) ? input.order : tpl.questions.length + 1,
    keywords: Array.isArray(input.keywords) ? input.keywords.map(String) : [],
    feeds: Array.isArray(input.feeds) ? input.feeds.map(String) : [],
  };
  if (q.kind === 'choice') q.options = (input.options || []).map(o => ({
    value: String(o.value).trim(), label: String(o.label || o.value).trim(),
    aliases: Array.isArray(o.aliases) ? o.aliases.map(String) : [],
  }));
  tpl.questions.push(q);
  return { template: saveTemplate(tpl), question: normalize(tpl).questions.find(x => x.id === q.id) };
}

// 修改问题（id 不可改）
function updateQuestion(id, patch) {
  const tpl = loadTemplate();
  const q = tpl.questions.find(x => x.id === id);
  if (!q) return null;
  for (const k of ['label', 'question', 'hint', 'kind', 'required', 'order', 'keywords', 'feeds', 'options']) {
    if (patch[k] !== undefined) q[k] = patch[k];
  }
  const saved = saveTemplate(tpl);
  return saved.questions.find(x => x.id === id);
}

// 删除问题；内置基础题默认保护，force=true 可删
function removeQuestion(id, force = false) {
  const tpl = loadTemplate();
  const q = tpl.questions.find(x => x.id === id);
  if (!q) return { ok: false, code: 'NOT_FOUND' };
  if (q.builtin && !force) return { ok: false, code: 'BUILTIN_PROTECTED' };
  tpl.questions = tpl.questions.filter(x => x.id !== id);
  return { ok: true, template: saveTemplate(tpl) };
}

// 恢复出厂 3 个基础问题
function resetTemplate() {
  const tpl = normalize(factoryTemplate());
  fs.writeFileSync(RUNTIME_FILE, JSON.stringify(tpl, null, 2), 'utf8');
  return tpl;
}

module.exports = {
  loadTemplate, saveTemplate, factoryTemplate, normalize,
  addQuestion, updateQuestion, removeQuestion, resetTemplate,
  FACTORY_FILE, RUNTIME_FILE, KINDS,
};
