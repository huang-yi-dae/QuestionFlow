// @ts-check
/**
 * TokenDance S256 PKCE OAuth Flow & OpenAI-Compatible Model Catalog Sync.
 *
 * Follows https://tokendance.space/docs/api-key-oauth.md & quickstart.md:
 *  1. Authorize: https://tokendance.space/auth?callback_url=...&code_challenge=...&code_challenge_method=S256
 *  2. Exchange : POST https://tokendance.space/portal/api/v1/auth/keys { code, code_verifier, code_challenge_method: 'S256' }
 *  3. Models   : GET https://tokendance.space/gateway/v1/models (no auth needed; filters openai:chat-completions)
 *  4. Invoke   : https://tokendance.space/gateway/v1/chat/completions
 */

import { createHash, randomBytes } from 'node:crypto';

const TX_TTL_MS = 10 * 60 * 1000;
const MODELS_CACHE_TTL_MS = 10 * 60 * 1000;

export const TOKENDANCE_FALLBACK_MODELS = [
  { id: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
  { id: 'minimax-m2.5', name: 'MiniMax M2.5' },
  { id: 'kimi-k2.5', name: 'Kimi K2.5' },
];

/**
 * Generate a standards-compliant S256 PKCE pair (`code_verifier` length = 43 chars).
 */
export function generatePkcePair() {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
  return {
    codeVerifier,
    codeChallenge,
    method: 'S256',
  };
}

/**
 * Map `TokenDance-Recovery-Action` response header into structured error code & Chinese guidance.
 * @param {string | null | undefined} recoveryAction
 */
export function describeTokenDanceRecovery(recoveryAction) {
  const action = String(recoveryAction || '').trim().toLowerCase();
  if (action === 'top_up_balance') {
    return {
      code: 'TOKENDANCE_TOP_UP',
      message: 'TokenDance 账户余额不足，请前往 TokenDance 控制台充值后重试（原授权密钥仍有效）。',
    };
  }
  if (action === 'reauthorize_api_key') {
    return {
      code: 'TOKENDANCE_REAUTH',
      message: 'TokenDance 授权密钥已失效、过期或用尽总额度，请在「模型与 API 接入」中重新一键授权。',
    };
  }
  if (action === 'api_key_quota') {
    return {
      code: 'TOKENDANCE_QUOTA',
      message: '已达到当前 TokenDance 密钥的周期限额，请等待重置或在「模型与 API 接入」中重新授权。',
    };
  }
  return null;
}

/**
 * Create TokenDance OAuth & Model Catalog helper.
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export function createTokenDanceOAuth({ env = process.env, fetchImpl = fetch } = {}) {
  const authBaseUrl = String(env.TOKENDANCE_AUTH_URL || 'https://tokendance.space/auth').replace(
    /\/+$/,
    '',
  );
  const portalBaseUrl = String(
    env.TOKENDANCE_PORTAL_URL || 'https://tokendance.space/portal',
  ).replace(/\/+$/, '');
  const gatewayBaseUrl = String(
    env.TOKENDANCE_GATEWAY_URL || 'https://tokendance.space/gateway/v1',
  ).replace(/\/+$/, '');

  /** @type {Map<string, { userId: string, codeVerifier: string, expiresAtMs: number }>} */
  const pendingTx = new Map();

  /** @type {{ fetchedAtMs: number, models: Array<{ id: string, name: string }>, fallback: boolean } | null} */
  let cachedModels = null;

  function pruneExpiredTx() {
    const now = Date.now();
    for (const [id, rec] of pendingTx) {
      if (rec.expiresAtMs <= now) {
        pendingTx.delete(id);
      }
    }
  }

  /**
   * Initiate an S256 PKCE authorization transaction bound to `userId`.
   * @param {{ userId: string, callbackUrl: string, keyName?: string }} params
   */
  function startAuthorization({ userId, callbackUrl, keyName = 'QuestionFlow' }) {
    pruneExpiredTx();
    const txId = randomBytes(24).toString('base64url');
    const pkce = generatePkcePair();
    pendingTx.set(txId, {
      userId,
      codeVerifier: pkce.codeVerifier,
      expiresAtMs: Date.now() + TX_TTL_MS,
    });

    const url = new URL(authBaseUrl);
    url.searchParams.set('callback_url', callbackUrl);
    url.searchParams.set('code_challenge', pkce.codeChallenge);
    url.searchParams.set('code_challenge_method', pkce.method);
    if (keyName) {
      url.searchParams.set('key_name', keyName);
    }

    return {
      txId,
      authorizeUrl: url.toString(),
      expiresInSec: Math.floor(TX_TTL_MS / 1000),
    };
  }

  /**
   * Consume a single-use PKCE transaction and exchange the authorization code for an API key.
   * @param {{ txId: string | undefined, userId: string, code: string }} params
   */
  async function exchangeCallback({ txId, userId, code }) {
    pruneExpiredTx();
    const cleanCode = String(code || '').trim();
    if (!cleanCode) {
      const err = new Error('缺少 TokenDance 授权码（code），请重新发起授权。');
      // @ts-ignore
      err.code = 'INVALID_OAUTH_CODE';
      throw err;
    }
    const tx = txId ? pendingTx.get(txId) : null;
    if (txId) {
      pendingTx.delete(txId);
    }
    if (!tx || tx.expiresAtMs <= Date.now() || tx.userId !== userId) {
      const err = new Error('TokenDance 授权会话已过期或与当前登录账号不匹配，请重新发起授权。');
      // @ts-ignore
      err.code = 'INVALID_OAUTH_STATE';
      throw err;
    }

    const res = await fetchImpl(`${portalBaseUrl}/api/v1/auth/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: cleanCode,
        code_verifier: tx.codeVerifier,
        code_challenge_method: 'S256',
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(
        `换取 TokenDance API Key 失败（HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ''}）`,
      );
      // @ts-ignore
      err.code = 'TOKENDANCE_EXCHANGE_FAILED';
      // @ts-ignore
      err.status = res.status;
      throw err;
    }

    const payload = await res.json().catch(() => ({}));
    const apiKey = typeof payload?.key === 'string' ? payload.key.trim() : '';
    if (!apiKey) {
      const err = new Error('TokenDance 返回的数据中缺少有效的 API Key。');
      // @ts-ignore
      err.code = 'TOKENDANCE_EXCHANGE_FAILED';
      throw err;
    }

    return { apiKey };
  }

  /**
   * Fetch TokenDance OpenAI-compatible models (cached for 10 min; falls back to presets offline).
   * @param {{ forceRefresh?: boolean }} [opts]
   */
  async function listModels(opts = {}) {
    const now = Date.now();
    if (!opts.forceRefresh && cachedModels && now - cachedModels.fetchedAtMs < MODELS_CACHE_TTL_MS) {
      return {
        models: cachedModels.models,
        fromCache: true,
        fallback: cachedModels.fallback,
      };
    }

    try {
      const res = await fetchImpl(`${gatewayBaseUrl}/models`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      const rawList = Array.isArray(json?.data) ? json.data : [];
      /** @type {Array<{ id: string, name: string }>} */
      const models = [];
      const seen = new Set();
      for (const item of rawList) {
        const id = typeof item?.id === 'string' ? item.id.trim() : '';
        if (!id || seen.has(id)) continue;
        const protocols = Array.isArray(item?.supported_protocols) ? item.supported_protocols : null;
        if (protocols && !protocols.includes('openai:chat-completions')) continue;
        seen.add(id);
        models.push({
          id,
          name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : id,
        });
      }
      if (models.length === 0) {
        throw new Error('empty_models');
      }
      cachedModels = { fetchedAtMs: now, models, fallback: false };
      return { models, fromCache: false, fallback: false };
    } catch {
      const fallback = cachedModels?.models?.length ? cachedModels.models : TOKENDANCE_FALLBACK_MODELS;
      cachedModels = { fetchedAtMs: now, models: fallback, fallback: true };
      return { models: fallback, fromCache: false, fallback: true };
    }
  }

  return {
    get gatewayBaseUrl() {
      return gatewayBaseUrl;
    },
    startAuthorization,
    exchangeCallback,
    listModels,
  };
}
