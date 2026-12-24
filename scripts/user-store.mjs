// @ts-check
/**
 * Zero-dependency Web User Account Store, Free Quota Ledger & AES-256-GCM Key Vault.
 *
 * Strictly scoped to Web Gateway (`scripts/`):
 *  - Lightweight username/email + password auth (`scrypt` + random salt + `timingSafeEqual`)
 *  - HttpOnly session tokens (stored as SHA-256 hashes, 30-day TTL)
 *  - AES-256-GCM encrypted at-rest vault for user TokenDance & Custom OpenAI-compatible API keys
 *  - Per-user 20-turn free quota ledger with in-flight concurrency guard (`inFlightFreeTurns`)
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { maskApiKey, parseModelList } from './provider-registry.mjs';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_FREE_QUOTA_LIMIT = 20;
const DEFAULT_GUEST_QUOTA_LIMIT = 5;
const DEFAULT_DAILY_QUOTA_LIMIT = 10;

/**
 * Create an error with a structured `.code` property.
 * @param {string} code
 * @param {string} message
 * @param {number} [status]
 */
function makeError(code, message, status = 400) {
  const err = new Error(message);
  // @ts-ignore
  err.code = code;
  // @ts-ignore
  err.status = status;
  return err;
}

/**
 * Parse a `Cookie` HTTP header into a key/value map.
 * @param {string | undefined} header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Serialize a `Set-Cookie` header string.
 * @param {string} name
 * @param {string} value
 * @param {{
 *   httpOnly?: boolean,
 *   sameSite?: 'Lax' | 'Strict' | 'None',
 *   secure?: boolean,
 *   path?: string,
 *   maxAge?: number,
 * }} [opts]
 */
export function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || '/'}`);
  if (typeof opts.maxAge === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`);
  }
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${opts.sameSite || 'Lax'}`);
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Validate a user-supplied OpenAI-compatible Base URL against protocol & SSRF rules.
 * @param {string} rawUrl
 * @param {{ allowLocal?: boolean }} [opts]
 * @returns {string} normalized URL without trailing slashes
 */
export function validateCustomBaseUrl(rawUrl, opts = {}) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw makeError('INVALID_ARGUMENTS', 'Base URL 不能为空', 400);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw makeError('INVALID_ARGUMENTS', 'Base URL 格式不正确，请以 https:// 或 http:// 开头', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw makeError('INVALID_ARGUMENTS', 'Base URL 仅支持 http:// 或 https:// 协议', 400);
  }
  if (parsed.username || parsed.password) {
    throw makeError('INVALID_ARGUMENTS', 'Base URL 不允许内嵌用户名或密码', 400);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // Always block cloud metadata endpoints
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host.startsWith('169.254.')
  ) {
    throw makeError('INVALID_ARGUMENTS', '不允许访问云元数据内网地址', 400);
  }

  if (!opts.allowLocal) {
    const isLoopback =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('127.') ||
      host.endsWith('.local');
    const isPrivateV4 =
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    if (isLoopback || isPrivateV4) {
      throw makeError(
        'INVALID_ARGUMENTS',
        '当前部署禁止自定义 API 指向本机或内网地址（如需本地调试请设置 ALLOW_LOCAL_CUSTOM_API=1）',
        400,
      );
    }
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Hash a raw session token for storage.
 * @param {string} token
 */
function hashToken(token) {
  return createHash('sha256').update(String(token), 'utf8').digest('hex');
}

/**
 * Hash a password with scrypt + random salt.
 * @param {string} password
 * @param {string} saltHex
 */
function derivePasswordHash(password, saltHex) {
  return scryptSync(password, saltHex, 64).toString('hex');
}

/**
 * Atomic UTF-8 JSON file write (`tmp -> rename`).
 * @param {string} filePath
 * @param {string} content
 */
async function writeAtomic(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Create the Web User Account, Quota & Encrypted Key Vault store.
 *
 * @param {{
 *   dataDir: string,
 *   env?: Record<string, string | undefined>,
 *   kvStore?: { get: (k: string) => Promise<any>, set: (k: string, v: any) => Promise<void> } | null,
 *   nowFn?: () => number,
 * }} options
 */
export function createUserStore({ dataDir, env = process.env, kvStore = null, nowFn = Date.now }) {
  const authFilePath = join(dataDir, 'users-auth.json');
  const secretKeyPath = join(dataDir, 'auth-secret.key');
  const KV_AUTH_KEY = 'auth/users-auth';
  const parsedLimit = Number.parseInt(String(env.FREE_QUOTA_LIMIT ?? DEFAULT_FREE_QUOTA_LIMIT), 10);
  const defaultFreeQuotaLimit =
    Number.isFinite(parsedLimit) && parsedLimit >= 0 ? parsedLimit : DEFAULT_FREE_QUOTA_LIMIT;
  const parsedGuestLimit = Number.parseInt(String(env.GUEST_QUOTA_LIMIT ?? DEFAULT_GUEST_QUOTA_LIMIT), 10);
  const defaultGuestQuotaLimit =
    Number.isFinite(parsedGuestLimit) && parsedGuestLimit >= 0 ? parsedGuestLimit : DEFAULT_GUEST_QUOTA_LIMIT;
  const parsedDailyLimit = Number.parseInt(String(env.DAILY_QUOTA_LIMIT ?? DEFAULT_DAILY_QUOTA_LIMIT), 10);
  const defaultDailyQuotaLimit =
    Number.isFinite(parsedDailyLimit) && parsedDailyLimit >= 0 ? parsedDailyLimit : DEFAULT_DAILY_QUOTA_LIMIT;

  /** UTC+8 calendar day key (`YYYY-MM-DD`) for daily quota reset */
  function getTodayKey() {
    return new Date(nowFn() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  /** @type {Buffer | null} */
  let masterKey = null;
  let loaded = false;
  /** @type {Promise<any>} */
  let writeChain = Promise.resolve();
  /** @type {Map<string, number>} userId -> in-flight free turns */
  const inFlightFreeTurns = new Map();

  /** @type {{ schemaVersion: number, users: Record<string, any>, sessions: Record<string, any> }} */
  let db = {
    schemaVersion: 1,
    users: {},
    sessions: {},
  };

  /**
   * Run mutating store operations serially to prevent lost updates.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function withLock(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  }

  async function ensureMasterKey() {
    if (masterKey) return masterKey;
    const fromEnv = String(env.AUTH_SECRET || '').trim();
    if (fromEnv) {
      masterKey = createHash('sha256').update(fromEnv, 'utf8').digest();
      return masterKey;
    }
    if (existsSync(secretKeyPath)) {
      const hex = (await readFile(secretKeyPath, 'utf8')).trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        masterKey = Buffer.from(hex, 'hex');
        return masterKey;
      }
    }
    const generated = randomBytes(32);
    await writeAtomic(secretKeyPath, `${generated.toString('hex')}\n`);
    try {
      await chmod(secretKeyPath, 0o600);
    } catch {
      // Windows does not enforce POSIX chmod bits; ignore
    }
    masterKey = generated;
    return masterKey;
  }

  async function ensureLoaded() {
    if (loaded && !kvStore) return;
    await ensureMasterKey();
    if (kvStore) {
      try {
        const remote = await kvStore.get(KV_AUTH_KEY);
        if (remote && typeof remote === 'object') {
          db = {
            schemaVersion: 1,
            users: remote.users && typeof remote.users === 'object' ? remote.users : {},
            sessions: remote.sessions && typeof remote.sessions === 'object' ? remote.sessions : {},
          };
          loaded = true;
          return;
        }
      } catch {
        // Fall back to local cache if already loaded
        if (loaded) return;
      }
    }
    if (loaded) return;
    loaded = true;
    try {
      const raw = await readFile(authFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        db = {
          schemaVersion: 1,
          users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
          sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        };
      }
    } catch {
      db = { schemaVersion: 1, users: {}, sessions: {} };
    }
  }

  async function persist() {
    // Prune expired sessions before writing
    const now = Date.now();
    for (const [hash, sess] of Object.entries(db.sessions)) {
      if (!sess || Number(sess.expiresAtMs) <= now) {
        delete db.sessions[hash];
      }
    }
    if (kvStore) {
      await kvStore.set(KV_AUTH_KEY, db);
    }
    await writeAtomic(authFilePath, JSON.stringify(db, null, 2));
  }

  /**
   * @param {string} plaintext
   */
  async function encryptSecret(plaintext) {
    const key = await ensureMasterKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: 1,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ct: ct.toString('base64'),
    };
  }

  /**
   * @param {{ v?: number, iv: string, tag: string, ct: string } | null | undefined} box
   * @returns {Promise<string | null>}
   */
  async function decryptSecret(box) {
    if (!box || !box.iv || !box.tag || !box.ct) return null;
    const key = await ensureMasterKey();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(box.ct, 'base64')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  }

  /**
   * Build public quota snapshot for a user (guest 5-turn pool, welcome 20-turn pool, or daily 10-turn pool).
   * @param {any} user
   */
  function buildQuotaSnapshot(user) {
    const inFlight = inFlightFreeTurns.get(user.id) || 0;
    if (user.isGuest) {
      const limit = Number.isFinite(user.freeQuotaLimit)
        ? Number(user.freeQuotaLimit)
        : defaultGuestQuotaLimit;
      const used = Math.max(0, Number(user.freeQuotaUsed) || 0);
      return {
        used,
        limit,
        remaining: Math.max(0, limit - used),
        inFlight,
        plan: 'guest',
        pool: 'guest',
        dailyLimit: 0,
        welcomeLimit: defaultFreeQuotaLimit,
        guestLimit: defaultGuestQuotaLimit,
      };
    }

    const welcomeLimit = Number.isFinite(user.freeQuotaLimit)
      ? Number(user.freeQuotaLimit)
      : defaultFreeQuotaLimit;
    const welcomeUsed = Math.max(0, Number(user.freeQuotaUsed) || 0);
    const today = getTodayKey();

    if (welcomeUsed < welcomeLimit) {
      return {
        used: welcomeUsed,
        limit: welcomeLimit,
        remaining: Math.max(0, welcomeLimit - welcomeUsed),
        inFlight,
        plan: user.plan || 'free',
        pool: 'welcome',
        dailyLimit: defaultDailyQuotaLimit,
        welcomeLimit,
        guestLimit: defaultGuestQuotaLimit,
      };
    }

    const exhaustedDate = typeof user.welcomeExhaustedDate === 'string' ? user.welcomeExhaustedDate : today;
    if (defaultDailyQuotaLimit > 0 && today > exhaustedDate) {
      const dailyUsed = user.dailyQuotaDate === today ? Math.max(0, Number(user.dailyQuotaUsed) || 0) : 0;
      return {
        used: dailyUsed,
        limit: defaultDailyQuotaLimit,
        remaining: Math.max(0, defaultDailyQuotaLimit - dailyUsed),
        inFlight,
        plan: user.plan || 'free',
        pool: 'daily',
        dailyLimit: defaultDailyQuotaLimit,
        welcomeLimit,
        guestLimit: defaultGuestQuotaLimit,
      };
    }

    return {
      used: welcomeUsed,
      limit: welcomeLimit,
      remaining: 0,
      inFlight,
      plan: user.plan || 'free',
      pool: 'welcome',
      dailyLimit: defaultDailyQuotaLimit,
      welcomeLimit,
      guestLimit: defaultGuestQuotaLimit,
    };
  }

  /**
   * Safe public custom provider list (never exposes raw API keys).
   * @param {any} user
   */
  function buildPublicCustomProviders(user) {
    const map = user?.customProviders && typeof user.customProviders === 'object' ? user.customProviders : {};
    return Object.values(map)
      .filter((p) => p && typeof p === 'object')
      .map((p) => ({
        id: String(p.id),
        displayName: String(p.displayName || p.id),
        baseUrl: String(p.baseUrl || ''),
        apiKeyMasked: String(p.apiKeyMasked || '••••'),
        hasApiKey: Boolean(p.apiKeyEnc),
        models: Array.isArray(p.models) ? p.models : [],
        enabled: p.enabled !== false,
        updatedAtMs: Number(p.updatedAtMs) || 0,
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  /**
   * Safe account status payload (never exposes raw API keys or password hashes).
   * @param {any} user
   */
  function buildAccountSnapshot(user) {
    if (!user) return null;
    return {
      user: {
        id: user.id,
        username: user.username,
        isGuest: Boolean(user.isGuest),
        createdAtMs: user.createdAtMs,
      },
      quota: buildQuotaSnapshot(user),
      tokendance: user.tokendance?.apiKeyEnc
        ? {
            connected: true,
            apiKeyMasked: String(user.tokendance.apiKeyMasked || '••••'),
            connectedAtMs: Number(user.tokendance.connectedAtMs) || 0,
            source: String(user.tokendance.source || 'oauth'),
          }
        : {
            connected: false,
            apiKeyMasked: '',
            connectedAtMs: 0,
            source: null,
          },
      customProviders: buildPublicCustomProviders(user),
    };
  }

  /**
   * @param {string} userId
   */
  function issueSessionFor(userId) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAtMs = now + SESSION_TTL_MS;
    db.sessions[hashToken(token)] = {
      userId,
      createdAtMs: now,
      expiresAtMs,
    };
    return { sessionToken: token, expiresAtMs };
  }

  return {
    get defaultFreeQuotaLimit() {
      return defaultFreeQuotaLimit;
    },
    get defaultGuestQuotaLimit() {
      return defaultGuestQuotaLimit;
    },
    get defaultDailyQuotaLimit() {
      return defaultDailyQuotaLimit;
    },

    /**
     * Create an isolated guest trial session (default 5 free turns).
     */
    async createGuestSession() {
      return withLock(async () => {
        await ensureLoaded();
        const userId = `gst_${randomBytes(6).toString('hex')}`;
        const now = nowFn();
        const user = {
          id: userId,
          username: '游客',
          usernameKey: userId,
          isGuest: true,
          createdAtMs: now,
          plan: 'guest',
          freeQuotaLimit: defaultGuestQuotaLimit,
          freeQuotaUsed: 0,
          tokendance: null,
          customProviders: {},
        };
        db.users[userId] = user;
        const { sessionToken, expiresAtMs } = issueSessionFor(userId);
        await persist();
        return {
          account: buildAccountSnapshot(user),
          sessionToken,
          expiresAtMs,
        };
      });
    },

    /**
     * Register a new lightweight Web user account (starts with 20 free turns).
     * @param {{ username: string, password: string }} input
     */
    async register({ username, password }) {
      const cleanName = String(username || '').trim();
      const rawPassword = String(password || '');
      if (cleanName.length < 3 || cleanName.length > 64 || /[\r\n\t\0]/.test(cleanName)) {
        throw makeError('INVALID_ARGUMENTS', '用户名或邮箱长度需为 3～64 个字符', 400);
      }
      if (rawPassword.length < 6 || rawPassword.length > 128) {
        throw makeError('INVALID_ARGUMENTS', '密码长度需为 6～128 位', 400);
      }

      return withLock(async () => {
        await ensureLoaded();
        const usernameKey = cleanName.toLowerCase();
        const exists = Object.values(db.users).some((u) => u && u.usernameKey === usernameKey);
        if (exists) {
          throw makeError('USER_EXISTS', '该用户名或邮箱已被注册，请直接登录', 409);
        }

        const userId = `usr_${randomBytes(6).toString('hex')}`;
        const saltHex = randomBytes(16).toString('hex');
        const passwordHash = derivePasswordHash(rawPassword, saltHex);
        const now = Date.now();

        const user = {
          id: userId,
          username: cleanName,
          usernameKey,
          passwordSalt: saltHex,
          passwordHash,
          createdAtMs: now,
          plan: 'free',
          freeQuotaLimit: defaultFreeQuotaLimit,
          freeQuotaUsed: 0,
          tokendance: null,
          customProviders: {},
        };
        db.users[userId] = user;
        const { sessionToken, expiresAtMs } = issueSessionFor(userId);
        await persist();
        return {
          account: buildAccountSnapshot(user),
          sessionToken,
          expiresAtMs,
        };
      });
    },

    /**
     * Log in with username/email + password.
     * @param {{ username: string, password: string }} input
     */
    async login({ username, password }) {
      const cleanName = String(username || '').trim();
      const rawPassword = String(password || '');
      if (!cleanName || !rawPassword) {
        throw makeError('INVALID_ARGUMENTS', '请输入用户名/邮箱和密码', 400);
      }

      return withLock(async () => {
        await ensureLoaded();
        const usernameKey = cleanName.toLowerCase();
        const user = Object.values(db.users).find((u) => u && u.usernameKey === usernameKey);
        if (!user) {
          throw makeError('USER_NOT_FOUND', '未找到该账号', 404);
        }
        if (!user.passwordSalt || !user.passwordHash) {
          throw makeError('INVALID_CREDENTIALS', '用户名或密码不正确', 401);
        }
        const computed = Buffer.from(derivePasswordHash(rawPassword, user.passwordSalt), 'hex');
        const expected = Buffer.from(user.passwordHash, 'hex');
        if (computed.length !== expected.length || !timingSafeEqual(computed, expected)) {
          throw makeError('INVALID_CREDENTIALS', '用户名或密码不正确', 401);
        }
        const { sessionToken, expiresAtMs } = issueSessionFor(user.id);
        await persist();
        return {
          account: buildAccountSnapshot(user),
          sessionToken,
          expiresAtMs,
        };
      });
    },

    /**
     * Revoke a session token.
     * @param {string | undefined} sessionToken
     */
    async logout(sessionToken) {
      if (!sessionToken) return;
      await withLock(async () => {
        await ensureLoaded();
        delete db.sessions[hashToken(sessionToken)];
        await persist();
      });
    },

    /**
     * Resolve user account snapshot from a raw session token.
     * @param {string | undefined} sessionToken
     */
    async getAccountBySessionToken(sessionToken) {
      if (!sessionToken) return null;
      await ensureLoaded();
      const sess = db.sessions[hashToken(sessionToken)];
      if (!sess || Number(sess.expiresAtMs) <= Date.now()) {
        return null;
      }
      const user = db.users[sess.userId];
      if (!user) return null;
      return buildAccountSnapshot(user);
    },

    /**
     * Resolve user account snapshot by userId.
     * @param {string | undefined} userId
     */
    async getAccountById(userId) {
      if (!userId) return null;
      await ensureLoaded();
      const user = db.users[userId];
      return user ? buildAccountSnapshot(user) : null;
    },

    /**
     * Check whether a user still has available free quota (accounting for in-flight turns).
     * @param {string} userId
     */
    async checkFreeQuota(userId) {
      await ensureLoaded();
      const user = db.users[userId];
      if (!user) {
        throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
      }
      const quota = buildQuotaSnapshot(user);
      const allowed = quota.used + quota.inFlight < quota.limit;
      return { allowed, quota };
    },

    /**
     * Reserve an in-flight free turn slot. Call `release(true)` ONLY after a successful turn
     * to atomically debit 1 turn; call `release(false)` on error/abort so no turn is consumed.
     *
     * @param {string} userId
     */
    async reserveFreeTurn(userId) {
      await ensureLoaded();
      const user = db.users[userId];
      if (!user) {
        throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
      }
      const quota = buildQuotaSnapshot(user);
      if (quota.used + quota.inFlight >= quota.limit) {
        const msg = user.isGuest
          ? `游客体验额度（${quota.limit} 次）已用完，注册账号赠送 ${defaultFreeQuotaLimit} 次免费对话，用完后每日再送 ${defaultDailyQuotaLimit} 次。`
          : `免费对话额度（${quota.limit} 次）已用完，明日 0 点将自动补充 ${defaultDailyQuotaLimit} 次每日额度，或立即接入 TokenDance / 自定义 API。`;
        const err = makeError('QUOTA_EXCEEDED', msg, 402);
        // @ts-ignore
        err.quota = quota;
        throw err;
      }

      inFlightFreeTurns.set(userId, (inFlightFreeTurns.get(userId) || 0) + 1);
      let released = false;

      /**
       * @param {boolean} commit
       */
      const release = async (commit) => {
        if (released) return buildQuotaSnapshot(db.users[userId] || user);
        released = true;
        if (commit) {
          return withLock(async () => {
            await ensureLoaded();
            const current = db.users[userId];
            if (current) {
              if (current.isGuest) {
                current.freeQuotaUsed = Math.max(0, Number(current.freeQuotaUsed) || 0) + 1;
              } else {
                const wLimit = Number.isFinite(current.freeQuotaLimit)
                  ? Number(current.freeQuotaLimit)
                  : defaultFreeQuotaLimit;
                const wUsed = Math.max(0, Number(current.freeQuotaUsed) || 0);
                const today = getTodayKey();
                if (wUsed < wLimit) {
                  current.freeQuotaUsed = wUsed + 1;
                  if (current.freeQuotaUsed >= wLimit && !current.welcomeExhaustedDate) {
                    current.welcomeExhaustedDate = today;
                  }
                } else {
                  if (current.dailyQuotaDate !== today) {
                    current.dailyQuotaDate = today;
                    current.dailyQuotaUsed = 0;
                  }
                  current.dailyQuotaUsed = Math.max(0, Number(current.dailyQuotaUsed) || 0) + 1;
                }
              }
              await persist();
            }
            const nextInFlight = Math.max(0, (inFlightFreeTurns.get(userId) || 1) - 1);
            if (nextInFlight === 0) inFlightFreeTurns.delete(userId);
            else inFlightFreeTurns.set(userId, nextInFlight);
            return buildQuotaSnapshot(current || user);
          });
        }
        const nextInFlight = Math.max(0, (inFlightFreeTurns.get(userId) || 1) - 1);
        if (nextInFlight === 0) inFlightFreeTurns.delete(userId);
        else inFlightFreeTurns.set(userId, nextInFlight);
        return buildQuotaSnapshot(db.users[userId] || user);
      };

      return { release, quota: buildQuotaSnapshot(user) };
    },

    /**
     * Save (encrypt at rest) a user's TokenDance API key.
     * @param {string} userId
     * @param {string} apiKey
     * @param {'oauth' | 'manual'} [source]
     */
    async setTokenDanceKey(userId, apiKey, source = 'oauth') {
      const cleanKey = String(apiKey || '').trim();
      if (!cleanKey) {
        throw makeError('INVALID_ARGUMENTS', 'TokenDance API Key 不能为空', 400);
      }
      return withLock(async () => {
        await ensureLoaded();
        const user = db.users[userId];
        if (!user) throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
        user.tokendance = {
          apiKeyEnc: await encryptSecret(cleanKey),
          apiKeyMasked: maskApiKey(cleanKey),
          connectedAtMs: Date.now(),
          source,
        };
        await persist();
        return buildAccountSnapshot(user);
      });
    },

    /**
     * Disconnect and erase a user's stored TokenDance API key.
     * @param {string} userId
     */
    async removeTokenDanceKey(userId) {
      return withLock(async () => {
        await ensureLoaded();
        const user = db.users[userId];
        if (!user) throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
        user.tokendance = null;
        await persist();
        return buildAccountSnapshot(user);
      });
    },

    /**
     * Server-side only: decrypt the user's TokenDance API key for model invocation.
     * @param {string} userId
     * @returns {Promise<string | null>}
     */
    async getTokenDanceApiKey(userId) {
      await ensureLoaded();
      const user = db.users[userId];
      if (!user?.tokendance?.apiKeyEnc) return null;
      return decryptSecret(user.tokendance.apiKeyEnc);
    },

    /**
     * Add or update one of a user's custom OpenAI-compatible API configurations.
     * @param {string} userId
     * @param {{
     *   id?: string,
     *   displayName?: string,
     *   baseUrl: string,
     *   apiKey?: string,
     *   models: string | string[],
     *   enabled?: boolean,
     * }} input
     * @param {{ allowLocal?: boolean }} [opts]
     */
    async upsertCustomProvider(userId, input, opts = {}) {
      const normalizedUrl = validateCustomBaseUrl(input?.baseUrl, opts);
      const models = parseModelList(input?.models);
      if (models.length === 0) {
        throw makeError('INVALID_ARGUMENTS', '请至少填写一个模型 ID（多个模型可用逗号分隔）', 400);
      }

      return withLock(async () => {
        await ensureLoaded();
        const user = db.users[userId];
        if (!user) throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
        if (!user.customProviders || typeof user.customProviders !== 'object') {
          user.customProviders = {};
        }

        const requestedId = String(input?.id || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '');
        const existing = requestedId ? user.customProviders[requestedId] : null;
        const id = existing ? existing.id : requestedId || `cp_${randomBytes(4).toString('hex')}`;

        const rawKey = String(input?.apiKey || '').trim();
        let apiKeyEnc = existing?.apiKeyEnc || null;
        let apiKeyMasked = existing?.apiKeyMasked || '';
        if (rawKey) {
          apiKeyEnc = await encryptSecret(rawKey);
          apiKeyMasked = maskApiKey(rawKey);
        }
        if (!apiKeyEnc) {
          throw makeError('INVALID_ARGUMENTS', '自定义 API Key 不能为空', 400);
        }

        const displayName =
          String(input?.displayName || '').trim().slice(0, 48) ||
          new URL(normalizedUrl).hostname;

        user.customProviders[id] = {
          id,
          displayName,
          baseUrl: normalizedUrl,
          apiKeyEnc,
          apiKeyMasked,
          models,
          enabled: typeof input?.enabled === 'boolean' ? input.enabled : existing?.enabled !== false,
          updatedAtMs: Date.now(),
        };
        await persist();
        const account = buildAccountSnapshot(user);
        return {
          provider: account?.customProviders.find((p) => p.id === id) || null,
          account,
        };
      });
    },

    /**
     * Remove one of a user's custom API configurations.
     * @param {string} userId
     * @param {string} customId
     */
    async deleteCustomProvider(userId, customId) {
      const cleanId = String(customId || '').trim().toLowerCase();
      return withLock(async () => {
        await ensureLoaded();
        const user = db.users[userId];
        if (!user) throw makeError('AUTH_REQUIRED', '请先登录账号', 401);
        if (user.customProviders && cleanId in user.customProviders) {
          delete user.customProviders[cleanId];
          await persist();
        }
        return buildAccountSnapshot(user);
      });
    },

    /**
     * Server-side only: resolve decrypted credentials for a user's custom provider.
     * @param {string} userId
     * @param {string} customId
     * @param {string} [modelId]
     */
    async resolveCustomProviderTarget(userId, customId, modelId) {
      await ensureLoaded();
      const user = db.users[userId];
      const rec = user?.customProviders?.[customId];
      if (!rec || rec.enabled === false || !rec.apiKeyEnc || !rec.baseUrl) return null;
      const apiKey = await decryptSecret(rec.apiKeyEnc);
      if (!apiKey) return null;
      const resolvedModel =
        (modelId && rec.models.includes(modelId) ? modelId : null) ||
        modelId ||
        rec.models[0];
      if (!resolvedModel) return null;
      return {
        providerId: `user-custom:${rec.id}`,
        customId: rec.id,
        displayName: rec.displayName,
        baseUrl: rec.baseUrl,
        apiKey,
        modelId: resolvedModel,
        source: 'custom',
      };
    },
  };
}
