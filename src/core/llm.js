'use strict';
// 模型网关 P0：OpenAI 兼容调用 + schema 校验环 + 重试/熔断 + LLMCallTrace。
// 支持来源：platform_ark / platform_hunyuan / byok。
// 不变量：BYOK 失败不得静默切平台源（不替用户付费）；平台源失败才切备源。
const crypto = require('crypto');

// 轻量 schema 校验（针对本应用结构化输出）
function validateJson(output, schema) {
  const errs = [];
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    errs.push('输出必须是 JSON 对象');
    return { ok: false, errors: errs };
  }
  for (const f of (schema.required || [])) {
    if (output[f] === undefined) errs.push(`缺少必填字段 ${f}`);
  }
  for (const [k, v] of Object.entries(schema.props || {})) {
    const got = output[k];
    if (got === undefined) continue;
    if (v.type === 'string' && typeof got !== 'string') errs.push(`${k} 应为字符串`);
    if (v.type === 'number' && typeof got !== 'number') errs.push(`${k} 应为数字`);
    if (v.type === 'boolean' && typeof got !== 'boolean') errs.push(`${k} 应为布尔`);
    if (v.type === 'array' && !Array.isArray(got)) errs.push(`${k} 应为数组`);
    if (v.type === 'object' && (typeof got !== 'object' || got === null)) errs.push(`${k} 应为对象`);
    if (v.enum && !v.enum.includes(got)) errs.push(`${k} 取值应在 [${v.enum.join(',')}] 内`);
    if (v.const && got !== v.const) errs.push(`${k} 必须为固定值 ${JSON.stringify(v.const)}`);
  }
  for (const banned of (schema.banned || [])) {
    if (JSON.stringify(output).includes(banned)) errs.push(`输出含禁止字段/表述 "${banned}"`);
  }
  return { ok: errs.length === 0, errors: errs };
}

// OpenAI 兼容 chat
async function rawChat({ baseUrl, apiKey, model, messages }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature: 0.4, response_format: { type: 'json_object' } }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw Object.assign(new Error(`LLM HTTP ${res.status}: ${body.slice(0, 300)}`), { status: res.status });
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

// 从文本中解析 JSON（兼容模型在 JSON 外多话的情况）
function extractJson(text) {
  try { return JSON.parse(text); } catch (_) {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (_) {} }
  return null;
}

// 指数退避
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 熔断器：某源 5 分钟内失败率 > 30% 则切备源（简单时间戳版）
const breaker = {};
function recordBreak(source, ok) {
  const now = Date.now();
  const arr = (breaker[source] = breaker[source] || []);
  arr.push({ t: now, ok });
  while (arr.length && now - arr[0].t > 5 * 60000) arr.shift();
  const recent = arr.slice(-20);
  const fails = recent.filter(r => !r.ok).length;
  const failRate = recent.length >= 5 ? fails / recent.length : 0;
  return failRate > 0.3; // 返回是否应降级
}

// 主入口：带校验环的调用。config = { source, baseUrl, apiKey, model, failover }
// 返回 { data, trace }
async function callStructured({ config, messages, schema, tag, projectId, userId }, db) {
  let attempt = 0;
  let lastError = null;
  let failoverFrom = null;

  while (attempt < 4) {
    attempt++;
    // 决定当前源：平台源失败且熔断 → 切备源；BYOK 失败不切
    let cur = { ...config };
    if (cur.source !== 'byok' && recordBreak(config.source, false)) {
      failoverFrom = config.source;
      cur = config.failover && typeof config.failover === 'object'
        ? { ...config.failover }
        : { ...config, source: 'platform_hunyuan', failover: null };
    }

    try {
      // 首次带校验错误重试时，把错误拼回 prompt
      const msgs = lastError
        ? [...messages, { role: 'user', content: `上一次输出的校验错误：${lastError}\n请修正后仅输出符合 schema 的 JSON，不要输出任何其它文字。` }]
        : messages;

      const raw = await rawChat({ baseUrl: cur.baseUrl, apiKey: cur.apiKey, model: cur.model, messages: msgs });
      const data = extractJson(raw);
      const v = validateJson(data, schema);

      recordBreak(cur.source, v.ok);
      if (!v.ok) {
        lastError = v.errors.join('; ');
        continue; // 校验环：自动修正（≤2 次有效循环）
      }

      // trace 落库
      const trace = {
        id: crypto.randomUUID(),
        projectId, userId, tag,
        source: cur.source, modelId: cur.model,
        promptVersion: schema.version || 'v1',
        status: 'ok', retryCount: attempt - 1, failoverFrom,
        ts: new Date().toISOString(),
      };
      db.llmTrace[trace.id] = trace;
      return { data, trace };
    } catch (e) {
      recordBreak(cur.source, false);
      lastError = e.message;
      // 429/5xx/超时 → 退避重试；其它错误直接抛出
      const retryable = e.status === 429 || (e.status >= 500 && e.status < 600) || e.name === 'AbortError';
      if (!retryable) throw e;
      await sleep(1000 * Math.pow(2, attempt - 1));
      if (attempt >= 4) throw e;
    }
  }
  throw Object.assign(new Error(`结构校验未通过：${lastError}`), { code: 'SCHEMA_FAILED' });
}

module.exports = { callStructured, validateJson, extractJson };
