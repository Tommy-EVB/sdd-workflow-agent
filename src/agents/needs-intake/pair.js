'use strict';
// 首输配对器：把用户的自由文本，配对到需求模板的各个条目。
// 策略：LLM 配对（理解自然语言，一句话可拆多条目）+ 失败时规则兜底（全部标未满足）。
// 不变量：配对结果只能「引用主诉原文」作为证据，不得由模型凭空生成内容。
const { callStructured } = require('../../core/llm');

// LLM 配对：返回 { satisfied: [{id,value,evidence}], missing: [id] }
async function pairWithLlm({ text, tpl, config, db, projectId, userId }) {
  const items = tpl.items || [];
  const schema = {
    version: 'v1',
    required: ['satisfied', 'missing'],
    props: {
      satisfied: { type: 'array' },
      missing: { type: 'array' },
    },
  };

  const itemLines = items.map(i =>
    `- ${i.id}（${i.label}）｜${i.ask}${i.kind === 'choice' ? ' 选项：' + (i.options || []).map(o => o.label).join('/') : ''}`
  ).join('\n');

  const messages = [
    {
      role: 'system',
      content: `你是需求配对器。用户给出一段初始描述，请把它配对到下面的信息模板条目上。
规则：
1. 只能从用户原文中提取内容，不得凭空生成或补全用户没说的事实。
2. 每条已满足项必须带 evidence（用户原文里的原句或短语），用于后续溯源。
3. 模板里有 choice 类条目（如产品形式），按用户描述推断最接近的选项 value。
4. 用户没提到的条目，归入 missing。
5. 单条 value 控制在一句话内。
只输出 JSON：{"satisfied":[{"id":"条目id","value":"内容","evidence":"原文引用"}],"missing":["条目id"]}。不要输出其它文字。`,
    },
    {
      role: 'user',
      content: `用户初始描述：\n${text}\n\n信息模板条目：\n${itemLines}`,
    },
  ];

  try {
    const { data } = await callStructured(
      { config, messages, schema, tag: 'pair', projectId, userId }, db
    );
    const validIds = new Set(items.map(i => i.id));
    const satisfied = (data.satisfied || [])
      .filter(s => validIds.has(s.id) && s.value && String(s.value).trim())
      .map(s => ({
        id: s.id,
        value: String(s.value).trim(),
        evidence: s.evidence ? String(s.evidence).trim() : text.slice(0, 80),
      }));
    const missing = (data.missing || []).filter(id => validIds.has(id));
    return { satisfied, missing };
  } catch (_) {
    return null; // LLM 失败 → 交给规则兜底
  }
}

// 规则兜底：全部标未满足（保证流程不断，只是首轮体验稍差）
function pairFallback(tpl, text) {
  const missing = (tpl.items || []).map(i => i.id);
  return { satisfied: [], missing };
}

// 主入口：首输配对
async function pair({ text, tpl, config, db, projectId, userId }) {
  const viaLlm = await pairWithLlm({ text, tpl, config, db, projectId, userId });
  if (viaLlm) return viaLlm;
  return pairFallback(tpl, text);
}

module.exports = { pair, pairWithLlm, pairFallback };
