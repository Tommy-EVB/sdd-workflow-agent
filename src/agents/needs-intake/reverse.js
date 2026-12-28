'use strict';
// ============================================================================
// 模块一 · brownfield 导入 · 逆向分析 agent（reverse）
// ----------------------------------------------------------------------------
// 职责：用户要「参照某个现有应用生成/改进产品」时，先把现有项目反推成一份
//       「现状基线 NeedsSpec」，作为模块一的初始输入（而不是从零开始）。
//       这是 brownfield（存量项目）模式的入口。
//
// 输入档位（本次实现 L1 + L2）：
//   L1 描述式 —— 用户一段话描述现有应用（description）
//   L2 文件式 —— 用户上传 README / 粘贴关键文件内容（files: [{ name, content }]）
//              可选附目录树 tree（纯文本，作轻量"RAG-lite"上下文，不依赖 embedding）
//
// 输出：needsSpec（现状基线）
//   - items 带 source='existing'：这些是「从现有项目观察推断」的，非用户原话
//   - 因此全部进 blockers，需用户确认（避免把反推猜测当事实传下游）
//   - spec.importMode='brownfield' 标记来源
//
// 边界：
//   - 只读观察现有项目，不修改它；不做主观改进建议（改进由用户后续提 delta）
//   - 未知信息 → openQuestions，不编造
//   - 复杂度按现有项目实际评估（computeGear）
// ============================================================================
const { callStructured } = require('../../core/llm');
const spec = require('./spec');
const gate = require('./gate');

// 压缩 L2 文件内容（避免超长，每个文件截断）
function compactFiles(files) {
  if (!files || !files.length) return '（无文件内容）';
  return files.map(f => {
    const head = String(f.content || '').slice(0, 3000);
    return `### ${f.name}\n${head}${String(f.content || '').length > 3000 ? '\n…（已截断）' : ''}`;
  }).join('\n\n');
}

// 主入口：把现有项目反推成 NeedsSpec
async function reverseAnalyze({ projectId, description, files, tree, config, db, userId }) {
  const tpl = gate.loadTemplate();
  const schema = {
    version: 'v1',
    required: ['items', 'summary', 'openQuestions'],
    props: {
      items: { type: 'array' },   // [{ id, value, evidence }]
      summary: { type: 'string' },
      openQuestions: { type: 'array' },
    },
    banned: ['marketValidated', 'hasRealDemand'],
  };

  const itemLines = tpl.items.map(i => `- ${i.id}（${i.label}）｜${i.ask}`).join('\n');

  const messages = [
    {
      role: 'system',
      content: `你是需求逆向分析器。用户提供了一个**现有应用**的信息（描述 / 关键文件 / 目录树），请把它反推成一份「现状需求基线」，填到下面的需求模板条目上。

## 需求模板条目（只填能从现有项目观察到的）
${itemLines}

## 硬约束
1. 只能根据用户提供的信息观察推断，**不得凭空编造**现有项目没有的功能。
2. 每条 filled item 必须带 evidence（引用描述原文或文件里的依据），说明你为什么这么判断。
3. 模板里「notDo（这次先不做）」条目**不要填**——那是用户对**改进后**范围的定义，现状分析阶段无法得知，留空。
4. 「deliverForm」按现有应用的实际形态推断（web/app/agent/cli/browser_ext/mini_program/other）。
5. 无法从现有项目确定的信息，写入 openQuestions，绝不编造。
6. 禁止输出「市场已验证」类表述。
7. summary 用一句话概括这个现有应用是做什么的。

只输出 JSON：{"items":[{"id":"条目id","value":"内容","evidence":"观察依据"}],"summary":"一句话概括","openQuestions":["待确认"]}。不要输出任何其它文字。`,
    },
    {
      role: 'user',
      content: `## 用户对现有应用的描述（L1）
${description || '（无文字描述，仅提供文件）'}

## 用户提供的文件内容（L2）
${compactFiles(files)}

## 目录树（可选，作结构参考）
${tree || '（无）'}

请把现有项目反推成需求基线 JSON。`,
    },
  ];

  let data, degraded = false, traceId = null;
  try {
    const res = await callStructured(
      { config, messages, schema, tag: 'intake_reverse', projectId, userId }, db
    );
    data = res.data; traceId = res.trace.id;
  } catch (e) {
    data = reverseFallback(description, files);
    degraded = true;
  }

  // 构建现状基线 NeedsSpec
  let sp = spec.blankSpec(projectId, 'existing_project_v1');
  sp.importMode = 'brownfield';       // 标记 brownfield 导入
  sp.importSummary = data.summary || '';
  sp.baselineText = description || `（从 ${files ? files.length : 0} 个文件反推）`;

  // 填入反推条目：source='existing'，全部视为未确认（进 blockers）
  const validIds = new Set(tpl.items.map(i => i.id));
  for (const it of (data.items || [])) {
    if (!validIds.has(it.id)) continue;
    if (!it.value || !String(it.value).trim()) continue;
    // 复用 applyPairing 的逻辑：source='existing'（自定义），未确认
    spec.upsertItem(sp, {
      id: it.id,
      value: String(it.value).trim(),
      source: 'existing',
      evidence: it.evidence || '（从现有项目观察）',
      confirmedByUser: false,
    });
  }

  // deliverForm 单独走 vibecoding 闸门
  const df = sp.items.find(i => i.id === 'deliverForm');
  if (df && String(df.value || '').trim()) {
    const fit = gate.evaluateVibecodingFit(String(df.value).trim(), tpl);
    sp.projectKind = fit.projectKind;
    sp.deliverForm = fit.deliverForm;
  }

  // 计算复杂度 + blockers + 完成判定
  sp = spec.computeGear(sp, tpl);
  spec.collectBlockers(sp, tpl);
  sp = spec.deriveProfile(sp);
  sp = spec.evaluateCompletion(sp, tpl);

  // existing 来源的推断项必须进 blockers（与 inferred 一致：反推≠用户确认）
  for (const item of sp.items) {
    if (item.source === 'existing' && !item.confirmedByUser) {
      const has = sp.blockers.some(b => b.itemId === item.id && b.type === 'existing_unconfirmed');
      if (!has) {
        sp.blockers.push({
          id: require('crypto').randomUUID(),
          itemId: item.id,
          type: 'existing_unconfirmed',
          message: `「${item.value}」是从你提供的现有项目信息里反推的，请确认是否符合实际。`,
          askedAt: new Date().toISOString(),
        });
      }
    }
  }
  spec.collectBlockers(sp, tpl);
  sp = spec.evaluateCompletion(sp, tpl);

  sp.openQuestions = data.openQuestions || [];
  sp.degraded = degraded;
  sp.traceId = traceId;
  return sp;
}

// 降级：尽力从描述里抽点信息，其余留空
function reverseFallback(description, files) {
  const items = [];
  const desc = description || '';
  if (desc.trim()) {
    items.push({ id: 'whatItDoes', value: desc.slice(0, 200), evidence: desc.slice(0, 80) });
  }
  return { items, summary: desc.slice(0, 100) || '（信息不足）', openQuestions: ['信息不足，请补充现有应用的详细描述或文件'] };
}

module.exports = { reverseAnalyze, reverseFallback, compactFiles };
