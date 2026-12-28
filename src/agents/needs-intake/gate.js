'use strict';
// vibecoding 适配闸门：本模块只服务「软件应用」。
// deliverForm 选中的 option.software=false（如实体/硬件/其它）→ 硬终止，不出问诊、不出 SDD。
const fs = require('fs');
const path = require('path');

const TEMPLATE_PATH = path.join(__dirname, '..', '..', '..', 'templates', 'needs-intake-v1.json');
let CACHE = null;

// 加载模板（带缓存；文件变更时下次调用刷新）
function loadTemplate() {
  try {
    const raw = fs.readFileSync(TEMPLATE_PATH, 'utf8');
    const tpl = JSON.parse(raw);
    if (!CACHE || CACHE.raw !== raw) CACHE = { raw, tpl };
    return CACHE.tpl;
  } catch (e) {
    throw Object.assign(new Error('需求模板加载失败：' + e.message), { code: 'TEMPLATE_LOAD_FAILED' });
  }
}

// 取某个条目
function getItem(tpl, id) {
  return (tpl.items || []).find(i => i.id === id) || null;
}

// vibecoding 适配判定
// 返回 { software: bool, projectKind, deliverForm, rejectMessage? }
function evaluateVibecodingFit(deliverFormValue, tpl) {
  tpl = tpl || loadTemplate();
  const item = getItem(tpl, 'deliverForm');
  const opt = ((item && item.options) || []).find(o => o.value === deliverFormValue);
  if (!opt) {
    return {
      software: false,
      projectKind: 'unknown',
      deliverForm: deliverFormValue,
      rejectMessage: '未识别的产品形式，请从列表中选择。',
    };
  }
  if (opt.software === true) {
    return { software: true, projectKind: 'software', deliverForm: deliverFormValue };
  }
  // 非软件 → 硬劝退
  const gate = tpl.vibecodingGate || {};
  return {
    software: false,
    projectKind: 'non_software',
    deliverForm: deliverFormValue,
    rejectMessage: gate.rejectMessage || '本流程只服务软件应用。',
  };
}

// 是否所有 required 条目都满足（完成判定）
function requiredSatisfied(tpl, specItems) {
  const by = {};
  for (const it of (specItems || [])) by[it.id] = it;
  return (tpl.items || []).filter(i => i.required).every(i => {
    const s = by[i.id];
    return s && s.status === 'confirmed' && String(s.value || '').trim() !== '';
  });
}

// 未满足的 required 条目 id 列表
function missingRequired(tpl, specItems) {
  const by = {};
  for (const it of (specItems || [])) by[it.id] = it;
  return (tpl.items || []).filter(i => i.required).filter(i => {
    const s = by[i.id];
    return !(s && s.status === 'confirmed' && String(s.value || '').trim() !== '');
  }).map(i => i.id);
}

module.exports = {
  loadTemplate,
  getItem,
  evaluateVibecodingFit,
  requiredSatisfied,
  missingRequired,
};
