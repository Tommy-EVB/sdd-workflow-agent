'use strict';
// ============================================================================
// turn.js —— 定向追问（Direction A · 模块一质量提升核心）
// ----------------------------------------------------------------------------
// 设计转变（关键）：
//   旧问诊 = "还缺哪条？"   —— 按模板清单把空格填满，用户像填表。
//   新问诊 = "这条哪里有缺陷？" —— 逐条审查 blockers，追问的是缺陷/歧义/风险，
//                              不再是"你没答第 7 题"。
//
// 追问优先级（从最影响下游决策的阻塞开始）：
//   1. conflict          两条信息互斥，必须用户裁决（倾向哪个）
//   2. inferred_unconfirmed 模型推断（不是用户原话），问"符合你的本意吗"
//   3. required_missing  激活的必填项尚缺，问"这部分具体是什么"
//
// 输出 turn.asks[] 每条带：
//   kind       缺陷类型（决定追问话术与前端渲染）
//   itemId     指向的模板条目
//   target     产品视角 product / 架构视角 architecture
//   question   给用户看的追问句（不是"还缺哪条"，而是"这条怎么了"）
//   hint       话术提示（解释为什么要问这一条）
//   options?   choice 类条目的可选项
//
// 不变量：
//   - turn.js 只读消费 spec，绝不修改 spec（追问是"问"，不是"写"）。
//   - 只对激活条目（spec.activeItemIds）追问，未激活的条目不追问。
//   - 不再设固定轮次/条目数上限；追问到 blockers 清零（下游无阻塞）即停。
// ============================================================================

// ---- 追问话术模板：按 kind + 条目上下文生成"这条哪里有缺陷"式追问 ----

// 对 inferred_unconfirmed：追问核心是"这个推断符合你的本意吗"
function askForInferred(spec, b, tpl) {
  const item = spec.items.find(i => i.id === b.itemId);
  const t = (tpl.items || []).find(i => i.id === b.itemId);
  const label = (t && t.label) || b.itemId;
  const value = (item && item.value) || '';
  return {
    kind: 'inferred',
    itemId: b.itemId,
    target: (t && t.owner) || 'product',
    blockerId: b.id,
    question: `我从你的描述里推断「${label}」是「${value}」。这符合你的本意吗？`,
    hint: '这是我猜的，不是你的原话。确认后才会作为事实写入下游 SRS；如果不对，请直接纠正。',
    options: [
      { value: 'accept', label: '对，就是这个意思' },
      { value: 'reject', label: '不对，我来纠正' },
    ],
  };
}

// 对 required_missing：追问核心是"这部分具体是什么"，结合条目 ask
function askForMissing(spec, b, tpl) {
  const t = (tpl.items || []).find(i => i.id === b.itemId);
  const item = spec.items.find(i => i.id === b.itemId);
  const label = (t && t.label) || b.itemId;
  const example = t && t.example ? t.example : '';
  return {
    kind: 'missing',
    itemId: b.itemId,
    target: (t && t.owner) || 'product',
    blockerId: b.id,
    question: (t && t.ask) || `关于「${label}」具体是什么？`,
    hint: example ? `例如：${example}` : `「${label}」会影响下游方案设计，越具体越好。`,
    options: (t && t.kind === 'choice' && t.options) ? t.options : undefined,
  };
}

// 对 existing_unconfirmed（brownfield 反推）：追问"现有项目是否确实如此"
// 这跟 inferred 类似，但强调"从现有项目观察"，用户确认后作为基线，改进走 delta。
function askForExisting(spec, b, tpl) {
  const t = (tpl.items || []).find(i => i.id === b.itemId);
  const item = spec.items.find(i => i.id === b.itemId);
  const label = (t && t.label) || b.itemId;
  const value = (item && item.value) || '';
  return {
    kind: 'existing',
    itemId: b.itemId,
    target: (t && t.owner) || 'product',
    blockerId: b.id,
    question: `现有项目里「${label}」是「${value}」？这是从你提供的项目信息里观察到的，请确认。`,
    hint: '这是对现有项目的观察推断，不是你的新需求。确认后作为基线；若要改进，稍后用变更（delta）调整。',
    options: [
      { value: 'accept', label: '对，现有项目就是这样' },
      { value: 'reject', label: '不对，我纠正一下' },
    ],
  };
}

// 对 conflict：追问核心是"两个说法矛盾，倾向哪个"
function askForConflict(spec, b, tpl) {
  const t = (tpl.items || []).find(i => i.id === b.itemId);
  return {
    kind: 'conflict',
    itemId: b.itemId,
    target: (t && t.owner) || 'product',
    blockerId: b.id,
    question: b.message || `关于「${b.itemId}」发现一处矛盾，请裁决。`,
    hint: b.hint || '两条信息互斥，需要你定哪个为准，否则下游会做错方向。',
    options: b.options || [
      { value: 'keep_first', label: '按前一种理解' },
      { value: 'keep_second', label: '按后一种理解' },
    ],
  };
}

// 冲突检测：同一 itemId 有多条冲突值 / 值之间语义矛盾
// 当前实现：检测同一 item 被推断成不同值（多轮推断值不一致）→ conflict 阻塞
function detectConflicts(spec) {
  const byItem = {};
  for (const it of (spec.items || [])) {
    if (!byItem[it.id]) byItem[it.id] = [];
    byItem[it.id].push(it);
  }
  const conflicts = [];
  for (const [itemId, entries] of Object.entries(byItem)) {
    // 同一 item 的 evidence 指向明显不同的片段且值不一致 → 视为潜在矛盾
    const vals = new Set(entries.map(e => String(e.value || '').trim()));
    if (entries.length > 1 && vals.size > 1) {
      conflicts.push(itemId);
    }
  }
  return conflicts;
}

// ----------------------------------------------------------------------------
// 主入口：buildTurn(spec, tpl) → { asks, stopReady, blockersLeft, conflicts, gear }
// 追问的是"缺陷"，不是"还缺哪条"。
// ----------------------------------------------------------------------------
function buildTurn(spec, tpl) {
  const blockers = (spec.blockers || []).slice();
  const conflicts = detectConflicts(spec);

  // 把冲突条目升级为 conflict 阻塞（若无现成 conflict 阻塞）
  const existingConflictIds = new Set(blockers.filter(b => b.type === 'conflict').map(b => b.itemId));
  for (const itemId of conflicts) {
    if (!existingConflictIds.has(itemId)) {
      blockers.unshift({
        id: `conflict_${itemId}`,
        itemId,
        type: 'conflict',
        message: `关于「${itemId}」检测到不一致的多条信息，需要你裁决哪个为准。`,
        hint: '两条描述互斥，会误导下游设计。',
        askedAt: new Date().toISOString(),
      });
    }
  }

  // 排序：conflict > existing > inferred > required_missing（先解最影响决策的）
  const order = { conflict: 0, existing_unconfirmed: 1, inferred_unconfirmed: 2, required_missing: 3 };
  blockers.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  // 生成追问（每个 blocker 一条 ask）
  const asks = blockers.map(b => {
    if (b.type === 'inferred_unconfirmed') return askForInferred(spec, b, tpl);
    if (b.type === 'existing_unconfirmed') return askForExisting(spec, b, tpl);
    if (b.type === 'conflict') return askForConflict(spec, b, tpl);
    return askForMissing(spec, b, tpl);
  });

  return {
    asks,
    stopReady: (spec.vibecodingOk === true) && blockers.length === 0,
    blockersLeft: blockers.length,
    conflicts,
    gear: spec.gear || 0,
    gearLabel: spec.gearLabel || '',
    signals: spec.signals || {},
    // 轮次无上限——追问到无阻塞为止
    activeCount: (spec.activeItemIds || []).length,
  };
}

module.exports = { buildTurn, detectConflicts };
