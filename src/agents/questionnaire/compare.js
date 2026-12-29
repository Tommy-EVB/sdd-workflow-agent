'use strict';
// ============================================================================
// 问卷完整性检查智能体（compare）
// ----------------------------------------------------------------------------
// 职责：用户提交初始描述后，**不直接弹出整份问卷**，而是先把初始描述与问卷
//       逐题比对，判断哪些题已被覆盖、哪些题还缺资料，只把缺失题返回给用户。
//
// 策略：
//   1. LLM 智能体比对（callStructured + schema 校验环）→ 带 evidence 的可溯源判定
//   2. LLM 不可用 / 未配置 Key → 规则比对兜底（关键词 + 选项别名 + 分句取证）
//      降级路径同样能真实判断完整性，不会退化成「全部题目都问一遍」。
// 不变量：只从用户原文取值，不得凭空生成事实；choice 题只能映射到既有 option。
// ============================================================================
const { callStructured } = require('../../core/llm');

// ---------- 工具 ----------
function splitSentences(text) {
  return String(text || '')
    .split(/[\n。！？；;!?，,、]+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function findSentence(sentences, words) {
  const low = sentences.map(s => s.toLowerCase());
  for (const w of words) {
    const k = String(w).toLowerCase().trim();
    if (!k) continue;
    const idx = low.findIndex(s => s.includes(k));
    if (idx >= 0) return { sentence: sentences[idx], hit: String(w) };
  }
  return null;
}

// ---------- 规则兜底比对 ----------
function ruleCompare({ text, questions }) {
  const sentences = splitSentences(text);
  const answered = [];
  const missing = [];

  for (const q of (questions || [])) {
    if (q.kind === 'choice') {
      // 只用选项自身的说法（长词优先），避免泛关键词把「某某助手」误判成「智能体」
      const words = [];
      for (const o of (q.options || [])) {
        words.push(o.label, o.value, ...(o.aliases || []));
      }
      words.sort((a, b) => String(b).length - String(a).length);
      const found = findSentence(sentences, words);
      if (found) {
        // 把命中的说法映射到某个 option 的 value
        const low = found.hit.toLowerCase();
        const opt = (q.options || []).find(o =>
          [o.value, o.label, ...(o.aliases || [])].some(w => String(w).toLowerCase() === low)
        ) || (q.options || []).find(o =>
          [o.value, o.label, ...(o.aliases || [])].some(w => low.includes(String(w).toLowerCase()))
        );
        if (opt) {
          answered.push({
            id: q.id, value: opt.value, label: opt.label,
            evidence: found.sentence.slice(0, 120),
            reason: `初始描述中出现「${found.hit}」，对应选项「${opt.label}」`,
            mode: 'rule',
          });
          continue;
        }
      }
      missing.push({ id: q.id, reason: `初始描述中没有明确交付形态（可选：${(q.options || []).map(o => o.label).join(' / ')}）` });
      continue;
    }

    const kw = (q.keywords || []).length ? q.keywords : [q.label, q.question];
    const found = findSentence(sentences, kw);
    if (found) {
      answered.push({
        id: q.id,
        value: found.sentence.slice(0, 140),
        evidence: found.sentence.slice(0, 120),
        reason: `初始描述中出现「${found.hit}」，已覆盖「${q.label}」`,
        mode: 'rule',
      });
    } else {
      missing.push({ id: q.id, reason: `初始描述里没有提到「${q.label}」，需要补充：${q.question}` });
    }
  }
  return { mode: 'rule', answered, missing };
}

// ---------- LLM 智能体比对 ----------
async function llmCompare({ text, questions, config, db, projectId, userId }) {
  // 未配置 Key / 无可用网关 → 直接走规则兜底，不发起必然失败的网络调用
  if (!config || !config.apiKey || !config.baseUrl || !config.model) return null;

  const lines = (questions || []).map((q, i) => {
    const opts = q.kind === 'choice'
      ? `；可选值：${(q.options || []).map(o => `${o.value}=${o.label}`).join(' / ')}`
      : '';
    return `${i + 1}. id=${q.id}｜${q.label}｜问题：${q.question}｜类型：${q.kind}${opts}`;
  }).join('\n');

  const schema = {
    version: 'v1',
    required: ['answered', 'missing'],
    props: { answered: { type: 'array' }, missing: { type: 'array' } },
  };
  const messages = [
    {
      role: 'system',
      content: `你是「问卷完整性检查智能体」。用户写了一段项目初始描述，你的任务是把它与问卷题目逐题比对，判断每道题是否已经被这段描述覆盖。
规则：
1. 只能从用户原文中提取或归纳内容，严禁凭空生成用户没说的事实。
2. 已覆盖的题放进 answered，每题给：id、value（一句话内的归纳）、evidence（用户原文里的原句或短语，用于溯源）、reason（为什么算已覆盖）。
3. 未被覆盖、或描述含糊到无法回答的题放进 missing，给 id 与 reason（说明还缺什么）。
4. choice 类型的题：value 必须是 options 里给出的某个 value，不得自造选项；原文有别名说法时映射到最接近的 value。
5. 不要因为题目之间存在语义关联就算覆盖；必须原文里有对应信息才算。
6. 只输出 JSON：{"answered":[{"id":"...","value":"...","evidence":"...","reason":"..."}],"missing":[{"id":"...","reason":"..."}]}，不要输出其它文字。`,
    },
    {
      role: 'user',
      content: `用户初始描述：\n${text}\n\n问卷题目：\n${lines}`,
    },
  ];

  try {
    const { data } = await callStructured(
      { config, messages, schema, tag: 'questionnaire_compare', projectId, userId }, db
    );
    const byId = new Map((questions || []).map(q => [q.id, q]));
    const answered = [];
    const done = new Set();
    for (const a of (data.answered || [])) {
      const q = byId.get(a.id);
      if (!q || !String(a.value || '').trim()) continue;
      let value = String(a.value).trim();
      let label = value;
      if (q.kind === 'choice') {
        const opt = (q.options || []).find(o => o.value === value)
          || (q.options || []).find(o => String(o.label) === value);
        if (!opt) continue; // 非法选项视为未覆盖
        value = opt.value; label = opt.label;
      }
      answered.push({
        id: q.id, value, label,
        evidence: String(a.evidence || '').trim() || text.slice(0, 80),
        reason: String(a.reason || '').trim(),
        mode: 'llm',
      });
      done.add(q.id);
    }
    const missing = [];
    for (const m of (data.missing || [])) {
      if (byId.has(m.id) && !done.has(m.id)) {
        missing.push({ id: m.id, reason: String(m.reason || '').trim() || '初始描述未覆盖该题' });
      }
    }
    // 模型漏判的题一律视为缺失（宁可多问一题，不可把空白传给下游）
    for (const q of (questions || [])) {
      if (!done.has(q.id) && !missing.some(m => m.id === q.id)) {
        missing.push({ id: q.id, reason: '智能体未判定该题已覆盖，需用户补充' });
      }
    }
    return { mode: 'llm', answered, missing };
  } catch (_) {
    return null; // LLM 失败 → 规则兜底
  }
}

// 主入口
async function compare({ text, questions, config, db, projectId, userId }) {
  const viaLlm = await llmCompare({ text, questions, config, db, projectId, userId });
  if (viaLlm) return viaLlm;
  return ruleCompare({ text, questions });
}

// 补答后的完整性复核：答案是结构化事实，只需确定性检查必填题是否齐全
function checkCompleteness({ questions, answers }) {
  const map = new Map();
  for (const a of (answers || [])) {
    if (a && a.id && String(a.value || '').trim()) map.set(a.id, String(a.value).trim());
  }
  const remaining = [];
  for (const q of (questions || [])) {
    const v = map.get(q.id);
    if (q.required && !v) remaining.push({ id: q.id, reason: `「${q.label}」必填且尚未提供` });
    if (q.kind === 'choice' && v && !(q.options || []).some(o => o.value === v)) {
      remaining.push({ id: q.id, reason: `「${q.label}」的取值 ${v} 不在可选项内` });
    }
  }
  return { complete: remaining.length === 0, remaining };
}

module.exports = { compare, llmCompare, ruleCompare, checkCompleteness, splitSentences };
