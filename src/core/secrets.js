'use strict';
// ============================================================================
// LLM 配置模型：Profile（功能强度档） + Agent 绑定
// ----------------------------------------------------------------------------
// 用户决策：按「功能强度」分档，而不是按 Agent 逐个配 key。
//   强推理（strong）  —— 主备 2 份，可互换，不降级
//   中等（medium）    —— 1 份
//   快速（fast）      —— 1 份
//
// 存储：
//   db.llmProfiles = {
//     strong_1: { id, name, source, baseUrl, apiKey(加密), model, tier:'strong', role:'primary', ... },
//     strong_2: { id, name, source, baseUrl, apiKey(加密), model, tier:'strong', role:'backup',  ... },
//     medium:   { id, name, source, baseUrl, apiKey(加密), model, tier:'medium', role:'solo',    ... },
//     fast:     { id, name, source, baseUrl, apiKey(加密), model, tier:'fast',   role:'solo',    ... },
//   }
//   db.agentBindings = {
//     intake_pairing:  { profileId: 'fast' },   // 模块一：首输配对
//     intake_wording:  { profileId: 'medium' }, // 模块一：措辞器/追问
//     srs_pm:          { profileId: 'strong_1' }, // 模块二：产品经理
//     srs_architect:   { profileId: 'strong_1' }, // 模块二：架构师
//     sdd_generation:  { profileId: 'strong_1' }, // 后续 SDD
//   }
//
// 解析规则 resolveLlmConfig(db, project, agentKey):
//   1. agentKey → agentBindings → profileId → 取 profile。
//   2. tier='strong'：主备互换。返回主 profile + failover=备 profile。
//      主不可用 → 切备（互为 failover，绝不降级到 medium/fast）。
//   3. tier='medium'/'fast'：返回自身，无 failover（或按来源配置）。
//   4. 未绑定 agent / profile 未配置 → 兜底平台默认源。
//
// 不变量：apiKey 绝不回显明文（只回 masked），绝不进日志。
// ============================================================================
const crypto = require('crypto');
const SECRET = process.env.SDD_SECRET || 'sdd-studio-mvp-secret';

function encrypt(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(16);
  const key = crypto.createHash('sha256').update(SECRET).digest(); // 32 字节，适配 aes-256-cbc
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  return iv.toString('base64') + '.' + cipher.update(plain, 'utf8', 'base64') + cipher.final('base64');
}

function decrypt(token) {
  if (!token) return '';
  const [ivB6, dataB6] = token.split('.');
  if (!ivB6 || !dataB6) return '';
  try {
    const key = crypto.createHash('sha256').update(SECRET).digest();
    const d = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from(ivB6, 'base64'));
    return d.update(dataB6, 'base64', 'utf8') + d.final('utf8');
  } catch (_) { return ''; }
}

// 默认平台源（方舟主源，OpenAI 兼容）
const PLATFORM_DEFAULT = {
  source: 'platform_ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  apiKey: '',
  model: 'doubao-seed-1-6',
};

// Profile 档位定义（固定 4 档，前端据此渲染）
const PROFILE_TIERS = [
  { id: 'strong_1', tier: 'strong', role: 'primary', label: '强推理 · 主', desc: 'PM / 架构师 / SDD 生成等复杂推理' },
  { id: 'strong_2', tier: 'strong', role: 'backup', label: '强推理 · 备', desc: '主不可用时互换，不降级' },
  { id: 'medium', tier: 'medium', role: 'solo', label: '中等强度', desc: '措辞 / 追问生成' },
  { id: 'fast', tier: 'fast', role: 'solo', label: '快速', desc: '首输配对 / 结构化抽取' },
];

// Agent 绑定表（每个 Agent 声明用哪个档位；前端渲染绑定下拉）
const AGENTS = [
  { key: 'intake_pairing', label: '需求输入 · 首输配对', tier: 'fast', desc: '模块一：把初始描述配到模板条目' },
  { key: 'intake_wording', label: '需求输入 · 措辞/追问', tier: 'medium', desc: '模块一：生成自然追问与示例' },
  { key: 'srs_pm', label: 'SRS · 产品经理', tier: 'strong', desc: '模块二：用户故事/功能需求/验收准则' },
  { key: 'srs_architect', label: 'SRS · 架构师', tier: 'strong', desc: '模块二：架构决策/模块边界/接口' },
  { key: 'sdd_generation', label: 'SDD · 生成', tier: 'strong', desc: '后续：AGENTS.md + specs/ 文档群' },
];

// 确保 db.llmProfiles / db.agentBindings 存在，且预置 4 档
function ensureStore(db) {
  if (!db.llmProfiles) db.llmProfiles = {};
  if (!db.agentBindings) db.agentBindings = {};
  // 预置 4 档空 profile（仅结构，不含 key）
  for (const t of PROFILE_TIERS) {
    if (!db.llmProfiles[t.id]) {
      db.llmProfiles[t.id] = {
        id: t.id, name: '', source: '', baseUrl: '', apiKey: '', model: '',
        tier: t.tier, role: t.role,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
    }
  }
  return { profiles: db.llmProfiles, bindings: db.agentBindings };
}

// 取 Agent 绑定的档位 id（未绑定则按 AGENTS 声明默认档）
function getBinding(db, agentKey) {
  const { bindings } = ensureStore(db);
  const agent = AGENTS.find(a => a.key === agentKey);
  if (bindings[agentKey] && db.llmProfiles[bindings[agentKey].profileId]) {
    return bindings[agentKey].profileId;
  }
  return agent ? agent.tier + (agent.tier === 'strong' ? '_1' : '') : 'strong_1';
}

// 取某 profile（解密 apiKey）
function getProfileResolved(db, profileId) {
  const { profiles } = ensureStore(db);
  const p = profiles[profileId];
  if (!p) return null;
  return {
    id: p.id, name: p.name, source: p.source,
    baseUrl: p.baseUrl, apiKey: p.apiKey ? decrypt(p.apiKey) : '',
    model: p.model, tier: p.tier, role: p.role,
  };
}

// 主备互换：strong 主/备互为 failover
function strongFailover(pair) {
  if (pair.length < 2) return null;
  const [a, b] = pair;
  return { profileId: b.id, source: b.source, baseUrl: b.baseUrl, apiKey: b.apiKey, model: b.model };
}

// 解析 Agent 实际用哪个 profile
function resolveLlmConfig(db, project, agentKey) {
  const profileId = getBinding(db, agentKey);
  const p = getProfileResolved(db, profileId);

  // 该档已配置完整 → 使用
  if (p && p.apiKey && p.baseUrl && p.model) {
    const cfg = {
      source: p.source, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model,
      profileId, tier: p.tier, role: p.role, agentKey: agentKey || null,
    };
    // 强推理 → 挂主备 failover（互为备份，不降级）
    if (p.tier === 'strong') {
      const backupId = profileId === 'strong_1' ? 'strong_2' : 'strong_1';
      const backup = getProfileResolved(db, backupId);
      if (backup && backup.apiKey && backup.baseUrl && backup.model) {
        cfg.failover = {
          profileId: backup.id, source: backup.source, baseUrl: backup.baseUrl,
          apiKey: backup.apiKey, model: backup.model, tier: 'strong', role: backup.role,
        };
      } else {
        cfg.failover = null; // 备未配置 → 无 failover（不降级到 medium/fast）
      }
    }
    return cfg;
  }

  // 档未配置 → 向后兼容 per-user BYOK
  if (project && project.ownerId) {
    const sec = db.userSecrets && db.userSecrets[project.ownerId];
    if (sec && sec.source === 'byok' && sec.baseUrl && sec.model) {
      return {
        source: 'byok', baseUrl: sec.baseUrl, apiKey: decrypt(sec.apiKey), model: sec.model,
        profileId: null, tier: null, role: null, agentKey: agentKey || null, failover: null,
      };
    }
  }

  // 兜底平台默认源
  const base = PLATFORM_DEFAULT;
  return {
    source: base.source, baseUrl: base.baseUrl,
    apiKey: decrypt(db.config?.llm?.apiKey) || base.apiKey, model: base.model,
    profileId: null, tier: null, role: null, agentKey: agentKey || null,
    failover: null,
  };
}

// 掩码显示 key
function maskKey(apiKey) {
  if (!apiKey) return '';
  const s = String(apiKey);
  if (s.length <= 8) return '••••';
  return s.slice(0, 4) + '••••' + s.slice(-4);
}

module.exports = {
  encrypt, decrypt,
  resolveLlmConfig, maskKey,
  getBinding, getProfileResolved, ensureStore,
  PLATFORM_DEFAULT, PROFILE_TIERS, AGENTS,
};