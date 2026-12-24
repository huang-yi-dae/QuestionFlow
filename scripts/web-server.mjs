// @ts-check
/**
 * Deployable Multi-Provider Web Server, Lightweight Auth, 20-Turn Free Quota,
 * TokenDance S256 PKCE OAuth, Custom API (BYOK) & Admin Console for QuestionFlow.
 *
 * - Auto-discovers `<PREFIX>_API_KEY` site providers (StepFun, DeepSeek, GLM, OpenAI, etc.)
 *   from `.env` / process.env, defaulting to StepFun when configured.
 * - Keeps `miniapp/node/server.mjs` 100% compatible with MiniMax Code Mini App Host.
 * - Exposes:
 *     - `/api/runtime`, `/api/account/status`    -> Web mode capability, auth, quota & provider summary
 *     - `/api/auth/register|login|logout`        -> Zero-dependency scrypt + HttpOnly cookie auth
 *     - `/auth/tokendance/start|callback`        -> TokenDance S256 PKCE OAuth flow
 *     - `/api/user/providers*`                   -> User TokenDance & multi custom OpenAI-compatible APIs
 *     - `/board`, `/`, `/s/:code`, `/share/:code`, `/api/*` -> Proxied to QuestionFlow core (with SSE)
 *     - `/admin`, `/admin/api/*`                 -> Site Provider & Default Model Management Console
 *     - `/healthz`                               -> Health check for Docker / Render / HF Spaces
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Agent as HttpAgent, createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start as startMiniApp } from '../miniapp/node/server.mjs';
import { createNeonKvStore, resolveDatabaseUrl } from './neon-kv.mjs';
import { buildProviderUserMessageContent } from './provider-attachments.mjs';
import {
  createProviderRegistry,
  fetchOpenAiCompatibleModels,
  loadDotEnvFile,
  streamOpenAiCompatible,
  syncProviderToVercelEnv,
  testOpenAiCompatibleEndpoint,
} from './provider-registry.mjs';
import { createTokenDanceOAuth } from './tokendance-oauth.mjs';
import {
  createUserStore,
  parseCookies,
  serializeCookie,
  validateCustomBaseUrl,
} from './user-store.mjs';
import {
  buildDemoReply,
  checkAdminAuth,
  findFreePort,
  readJsonBody,
  readRawBody,
  renderOAuthCallbackHtml,
  sendJson,
} from './web-http-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(__dirname, '..');

const SESSION_COOKIE_NAME = 'qf_session';
const TD_TX_COOKIE_NAME = 'qf_td_tx';

/**
 * Create the QuestionFlow Web request handler (used by both `startWebServer` and Vercel `api/index.mjs`).
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   dataDir?: string,
 *   env?: Record<string, string | undefined>,
 *   loadEnvFiles?: boolean,
 *   fetchImpl?: typeof fetch,
 *   kvStore?: any,
 *   awaitTurnCompletion?: boolean,
 * }} [opts]
 */
export async function createWebHandler(opts = {}) {
  const env = opts.env || process.env;
  if (opts.loadEnvFiles !== false) {
    loadDotEnvFile(join(pluginRoot, '.env.local'), env);
    loadDotEnvFile(join(pluginRoot, '.env'), env);
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const host = opts.host || env.HOST || '0.0.0.0';
  const port = Number(opts.port ?? env.PORT ?? 4320);
  const dataDir =
    opts.dataDir || env.QUESTIONFLOW_DATA_DIR || join(tmpdir(), 'questionflow-web-data');
  const adminToken = String(env.ADMIN_TOKEN || '').trim();
  const publicBaseUrl = String(env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  const allowLocalCustomApi =
    String(env.ALLOW_LOCAL_CUSTOM_API || '').trim().toLowerCase() === '1' ||
    String(env.ALLOW_LOCAL_CUSTOM_API || '').trim().toLowerCase() === 'true';

  const databaseUrl = resolveDatabaseUrl(env);
  const kvStore =
    opts.kvStore !== undefined
      ? opts.kvStore
      : databaseUrl
        ? createNeonKvStore({ databaseUrl, fetchImpl })
        : null;

  const registry = createProviderRegistry({ dataDir, env, kvStore });
  const userStore = createUserStore({ dataDir, env, kvStore });
  const tdOAuth = createTokenDanceOAuth({ env, fetchImpl });
  const internalBridgeSecret = randomBytes(32).toString('hex');
  const awaitTurnCompletion =
    typeof opts.awaitTurnCompletion === 'boolean'
      ? opts.awaitTurnCompletion
      : Boolean(env.VERCEL || env.QUESTIONFLOW_AWAIT_TURN === '1');

  /** @type {Map<string, Array<{ role: 'user' | 'assistant', content: string | Array<any> }>>} */
  const memorySessions = new Map();
  const abortRoot = new AbortController();
  const internalPort = await findFreePort();

  /** @param {string | null | undefined} actorId */
  function isAccountActor(actorId) {
    return Boolean(actorId && (actorId.startsWith('usr_') || actorId.startsWith('gst_')));
  }

  /**
   * Build the effective model catalog for a given Web user (site default + TokenDance + user custom APIs).
   * @param {string | null | undefined} actorId
   */
  async function getUserModelCatalog(actorId) {
    const siteCat = await registry.getModelCatalog();
    const models = siteCat.models.map((m) => ({
      ...m,
      source: 'site',
    }));

    /** @type {any[]} */
    const userOwnModels = [];
    let account = null;

    if (isAccountActor(actorId)) {
      account = await userStore.getAccountById(actorId);
      if (account?.tokendance?.connected) {
        const tdList = await tdOAuth.listModels();
        for (const m of tdList.models) {
          userOwnModels.push({
            providerId: 'user-tokendance',
            modelId: m.id,
            displayName: `${m.name} (TokenDance)`,
            source: 'tokendance',
          });
        }
      }
      if (account?.customProviders?.length) {
        for (const cp of account.customProviders) {
          if (!cp.enabled) continue;
          for (const modelId of cp.models) {
            userOwnModels.push({
              providerId: `user-custom:${cp.id}`,
              modelId,
              displayName: `${modelId} (${cp.displayName})`,
              source: 'custom',
            });
          }
        }
      }
    }

    const combined = [...models, ...userOwnModels];
    let defaultModel = siteCat.default;
    if (account && account.quota.remaining <= 0 && userOwnModels.length > 0) {
      defaultModel = {
        providerId: userOwnModels[0].providerId,
        modelId: userOwnModels[0].modelId,
      };
    }

    return {
      live: siteCat.live || userOwnModels.length > 0,
      models: combined,
      default: defaultModel,
      siteDefault: siteCat.default,
    };
  }

  /**
   * Resolve concrete upstream target (site, user TokenDance, or user custom API) for an invocation.
   * @param {{ providerId?: string, modelId?: string } | null | undefined} selection
   * @param {string | null | undefined} actorId
   */
  async function resolveInvocationTarget(selection, actorId) {
    const provId = selection?.providerId || '';

    // 1. User's TokenDance account
    if (provId === 'user-tokendance') {
      if (!actorId || !actorId.startsWith('usr_')) {
        const err = new Error('请先登录后再使用 TokenDance 模型。');
        // @ts-ignore
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
      const apiKey = await userStore.getTokenDanceApiKey(actorId);
      if (!apiKey) {
        const err = new Error('尚未接入 TokenDance 或密钥已解绑，请先完成一键授权。');
        // @ts-ignore
        err.code = 'TOKENDANCE_REAUTH';
        throw err;
      }
      const tdList = await tdOAuth.listModels();
      const modelId = selection?.modelId || tdList.models[0]?.id || 'deepseek-v3.2';
      return {
        source: 'tokendance',
        demo: false,
        providerId: 'user-tokendance',
        displayName: 'TokenDance',
        baseUrl: tdOAuth.gatewayBaseUrl,
        apiKey,
        modelId,
      };
    }

    // 2. User's Custom OpenAI-compatible API
    if (provId.startsWith('user-custom:')) {
      if (!actorId || !actorId.startsWith('usr_')) {
        const err = new Error('请先登录后再使用自定义 API。');
        // @ts-ignore
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
      const customId = provId.slice('user-custom:'.length);
      const target = await userStore.resolveCustomProviderTarget(actorId, customId, selection?.modelId);
      if (!target) {
        const err = new Error('所选自定义 API 已删除或不可用，请在「模型与 API 接入」中重新配置。');
        // @ts-ignore
        err.code = 'INVALID_ARGUMENTS';
        throw err;
      }
      return { ...target, demo: false };
    }

    // 3. No explicit selection: if free quota is exhausted and user has connected own channel, auto-route
    if (!provId && actorId && actorId.startsWith('usr_')) {
      const account = await userStore.getAccountById(actorId);
      if (account && account.quota.remaining <= 0) {
        if (account.tokendance?.connected) {
          return resolveInvocationTarget({ providerId: 'user-tokendance' }, actorId);
        }
        const firstCustom = account.customProviders.find((p) => p.enabled && p.models.length > 0);
        if (firstCustom) {
          return resolveInvocationTarget(
            { providerId: `user-custom:${firstCustom.id}`, modelId: firstCustom.models[0] },
            actorId,
          );
        }
      }
    }

    // 4. Site default / configured provider (subject to 20-turn free quota in Web mode)
    const siteTarget = await registry.resolveTarget(selection || undefined);
    if (siteTarget) {
      return { ...siteTarget, source: 'site', demo: false };
    }
    return {
      source: 'site',
      demo: true,
      providerId: 'demo',
      displayName: 'Demo-Tutor',
      baseUrl: '',
      apiKey: '',
      modelId: 'Demo-Tutor',
    };
  }

  /**
   * Read the effective model selection for an incoming `/api/boards/:id/ask` pre-check.
   * @param {string} userId
   * @param {string} boardId
   * @param {any} body
   */
  async function resolveAskModelSelection(userId, boardId, body) {
    if (body?.model && typeof body.model === 'object' && body.model.providerId) {
      return body.model;
    }
    try {
      const boardPath = join(dataDir, 'users', userId, 'boards', `${boardId}.json`);
      const board = JSON.parse(await readFile(boardPath, 'utf8'));
      let kind = body?.kind === 'branch' ? 'branch' : 'trunk';
      if (typeof body?.retryNodeId === 'string' && Array.isArray(board?.nodes)) {
        const existing = board.nodes.find((n) => n.id === body.retryNodeId);
        if (existing) kind = existing.kind === 'branch' ? 'branch' : 'trunk';
      }
      const trunkModel = board?.models?.trunk || null;
      const branchModel = board?.models?.branch || null;
      return kind === 'branch' ? branchModel || trunkModel : trunkModel;
    } catch {
      return null;
    }
  }

  /** @type {any} */
  const miniAppContext = {
    pluginId: 'question-flow',
    pluginRoot,
    dataDir,
    storage: kvStore,
    awaitTurnCompletion,
    internalBridgeSecret,
    listen: { host: '127.0.0.1', port: internalPort },
    signal: abortRoot.signal,
    logger: {
      debug: (m, f) => env.DEBUG && console.debug('[debug]', m, f || ''),
      info: (m, f) => console.log('[info]', m, f || ''),
      warn: (m, f) => console.warn('[warn]', m, f || ''),
      error: (m, f) => console.error('[error]', m, f || ''),
    },
    capabilities: {
      has: (name) =>
        ['agent.run', 'agent.models', 'agent.create', 'agent.reply', 'agent.answer'].includes(name),
    },
    connector: {
      list: async () => ({ tools: [], partial: false }),
      call: async () => {
        throw new Error('NOT_PERMITTED');
      },
    },
    hostConnector: {
      list: async () => ({ tools: [], partial: false }),
      call: async () => {
        throw new Error('NOT_PERMITTED');
      },
    },
    tool: {
      list: async () => ({ tools: [], partial: false }),
      call: async () => {
        throw new Error('NOT_PERMITTED');
      },
      request: async () => ({}),
    },
    session: {
      list: async () => ({ sessions: [] }),
      get: async () => {
        throw new Error('SESSION_NOT_FOUND');
      },
      observe: async () => {},
    },
    agent: {
      models: async (optsArg) => {
        const catalog = await getUserModelCatalog(optsArg?.actorId);
        return {
          models: catalog.models,
          default: catalog.default,
        };
      },
      list: async () => ({
        agents: [{ name: 'primary', displayName: 'QuestionFlow Tutor', primary: true }],
      }),
      agents: async () => ({
        agents: [{ name: 'primary', displayName: 'QuestionFlow Tutor', primary: true }],
      }),
      create: async () => {
        const sessionId = `sess_${randomUUID().slice(0, 10)}`;
        memorySessions.set(sessionId, []);
        return { sessionId };
      },
      reply: async () => {},
      answer: async () => ({
        sessionId: 'sess_noop',
        status: 'finished',
        text: '',
      }),
      run: async (input, options = {}) => {
        const actorId = typeof options.actorId === 'string' ? options.actorId : null;
        const isInternalPrepass = Boolean(options.isInternalPrepass);
        const sessionId = input.sessionId || `sess_${randomUUID().slice(0, 10)}`;
        const turnId = `turn_${randomUUID().slice(0, 8)}`;
        const target = await resolveInvocationTarget(input.model, actorId);
        const chosenModel = {
          providerId: target.providerId,
          modelId: target.modelId,
        };

        /** @type {{ release: (commit: boolean) => Promise<any> } | null} */
        let quotaReservation = null;
        if (isAccountActor(actorId) && target.source === 'site' && !isInternalPrepass) {
          quotaReservation = await userStore.reserveFreeTurn(actorId);
        }

        if (!memorySessions.has(sessionId)) {
          memorySessions.set(sessionId, []);
        }
        const history = memorySessions.get(sessionId) || [];
        const userContent = await buildProviderUserMessageContent({
          text: input.text,
          attachments: Array.isArray(options.attachments) ? options.attachments : [],
          target,
          fetchImpl,
        });
        history.push({ role: 'user', content: userContent });

        options.onEvent?.({
          type: 'turn.started',
          sessionId,
          turnId,
          model: chosenModel,
        });

        try {
          if (!target.demo) {
            const text = await streamOpenAiCompatible({
              baseUrl: target.baseUrl,
              apiKey: target.apiKey,
              modelId: target.modelId,
              messages: history,
              signal: options.signal,
              fetchImpl,
              onDelta: (delta) => {
                options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: delta });
              },
            });
            history.push({ role: 'assistant', content: text });
            if (quotaReservation) {
              const updatedQuota = await quotaReservation.release(true);
              options.onEvent?.({ type: 'quota.updated', quota: updatedQuota });
            }
            options.onEvent?.({ type: 'turn.finished', sessionId, turnId, status: 'finished', text });
            return { sessionId, turnId, model: chosenModel, status: 'finished', text };
          }

          // Fallback Demo Tutor when no site provider API key is configured
          const fullReply = buildDemoReply(input.text);
          const chunks = fullReply.match(/.{1,4}/gs) || [fullReply];
          let built = '';
          for (const piece of chunks) {
            if (options.signal?.aborted) {
              if (quotaReservation) await quotaReservation.release(false);
              return { sessionId, turnId, model: chosenModel, status: 'aborted', text: built };
            }
            await new Promise((r) => setTimeout(r, 8));
            built += piece;
            options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: piece });
          }
          history.push({ role: 'assistant', content: fullReply });
          if (quotaReservation) {
            const updatedQuota = await quotaReservation.release(true);
            options.onEvent?.({ type: 'quota.updated', quota: updatedQuota });
          }
          options.onEvent?.({
            type: 'turn.finished',
            sessionId,
            turnId,
            status: 'finished',
            text: fullReply,
          });
          return { sessionId, turnId, model: chosenModel, status: 'finished', text: fullReply };
        } catch (err) {
          if (quotaReservation) {
            await quotaReservation.release(false);
          }
          throw err;
        }
      },
    },
  };

  const miniAppLifecycle = await startMiniApp(miniAppContext);
  const proxyAgent = new HttpAgent({
    keepAlive: true,
    maxSockets: 32,
    keepAliveMsecs: 15000,
  });

  /** @param {import('node:http').IncomingMessage} req */
  function isSecureReq(req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return proto === 'https' || publicBaseUrl.startsWith('https://');
  }

  /** @param {import('node:http').IncomingMessage} req */
  function resolveOrigin(req) {
    if (publicBaseUrl) return publicBaseUrl;
    const proto = isSecureReq(req) ? 'https' : 'http';
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (hostHeader) return `${proto}://${hostHeader}`;
    return `http://127.0.0.1:${actualPort}`;
  }

  /** @param {import('node:http').IncomingMessage} req */
  async function getSessionAccount(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return null;
    return userStore.getAccountBySessionToken(token);
  }

  /** @param {any} account */
  async function buildRuntimeStatus(account) {
    let tokendanceModels = [];
    if (account?.tokendance?.connected) {
      const list = await tdOAuth.listModels();
      tokendanceModels = list.models;
    }
    const siteCat = await registry.getModelCatalog();
    return {
      mode: 'web',
      authRequired: true,
      quotaEnabled: true,
      customApiEnabled: true,
      tokendanceEnabled: true,
      freeQuotaLimit: userStore.defaultFreeQuotaLimit,
      guestQuotaLimit: userStore.defaultGuestQuotaLimit,
      dailyQuotaLimit: userStore.defaultDailyQuotaLimit,
      authenticated: Boolean(account),
      user: account?.user || null,
      quota: account?.quota || null,
      tokendance: account
        ? {
            ...account.tokendance,
            modelCount: tokendanceModels.length,
            models: tokendanceModels,
          }
        : null,
      customProviders: account?.customProviders || [],
      siteDefaultModel: siteCat.default,
    };
  }

  /**
   * Forward request to internal QuestionFlow core with stripped client `x-qf-*` headers
   * and signed `x-qf-bridge-secret` + `x-qf-actor-id`.
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} actorId
   * @param {Buffer | null} [bufferedBody]
   */
  function proxyToCore(req, res, actorId, bufferedBody = null) {
    /** @type {Record<string, any>} */
    const fwdHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (k.toLowerCase().startsWith('x-qf-')) continue;
      fwdHeaders[k] = v;
    }
    fwdHeaders.host = `127.0.0.1:${internalPort}`;
    fwdHeaders['x-qf-bridge-secret'] = internalBridgeSecret;
    fwdHeaders['x-qf-actor-id'] = actorId;
    if (bufferedBody !== null) {
      fwdHeaders['content-length'] = String(bufferedBody.length);
    }

    const proxyReq = httpRequest(
      {
        hostname: '127.0.0.1',
        port: internalPort,
        path: req.url ?? '/',
        method: req.method ?? 'GET',
        headers: fwdHeaders,
        agent: req.url?.startsWith('/api/events') ? false : proxyAgent,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'upstream_error', message: err.message });
      } else {
        res.end();
      }
    });

    res.on('close', () => {
      if (!res.writableEnded && !proxyReq.destroyed) proxyReq.destroy();
    });

    if (bufferedBody !== null) {
      proxyReq.end(bufferedBody);
    } else {
      req.pipe(proxyReq);
    }
  }

  let actualPort = port;

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  const handleRequest = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://questionflow.local');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    try {
      // 1. Health endpoint
      if (method === 'GET' && pathname === '/healthz') {
        const catalog = await registry.getModelCatalog();
        /** @type {any} */
        const health = {
          ok: true,
          mode: 'web',
          storage: kvStore ? kvStore.kind || 'neon' : 'fs',
          live: catalog.live,
          modelCount: catalog.models.length,
          defaultModel: catalog.default,
        };
        if (url.searchParams.get('db') === '1' && kvStore && typeof kvStore.ping === 'function') {
          try {
            const ping = await kvStore.ping();
            health.dbOk = Boolean(ping?.ok);
            health.dbLatencyMs = ping?.latencyMs ?? null;
          } catch (err) {
            health.dbOk = false;
            health.dbError = err instanceof Error ? err.message : 'db_ping_failed';
          }
        }
        sendJson(res, 200, health);
        return;
      }

      // 2. Runtime Capability & Account Status (`/api/runtime`, `/api/account/status`)
      if (method === 'GET' && (pathname === '/api/runtime' || pathname === '/api/account/status')) {
        const account = await getSessionAccount(req);
        sendJson(res, 200, await buildRuntimeStatus(account));
        return;
      }

      // 3. Lightweight Auth Routes (`/api/auth/register`, `/api/auth/login`, `/api/auth/logout`)
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const result = await userStore.register({
          username: String(body.username || ''),
          password: String(body.password || ''),
        });
        const cookie = serializeCookie(SESSION_COOKIE_NAME, result.sessionToken, {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/',
          maxAge: 30 * 24 * 60 * 60,
        });
        sendJson(res, 201, await buildRuntimeStatus(result.account), { 'set-cookie': cookie });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const result = await userStore.login({
          username: String(body.username || ''),
          password: String(body.password || ''),
        });
        const cookie = serializeCookie(SESSION_COOKIE_NAME, result.sessionToken, {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/',
          maxAge: 30 * 24 * 60 * 60,
        });
        sendJson(res, 200, await buildRuntimeStatus(result.account), { 'set-cookie': cookie });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/guest') {
        const result = await userStore.createGuestSession();
        const cookie = serializeCookie(SESSION_COOKIE_NAME, result.sessionToken, {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/',
          maxAge: 30 * 24 * 60 * 60,
        });
        sendJson(res, 201, await buildRuntimeStatus(result.account), { 'set-cookie': cookie });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const cookies = parseCookies(req.headers.cookie);
        await userStore.logout(cookies[SESSION_COOKIE_NAME]);
        const clearCookie = serializeCookie(SESSION_COOKIE_NAME, '', {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/',
          maxAge: 0,
        });
        sendJson(res, 200, await buildRuntimeStatus(null), { 'set-cookie': clearCookie });
        return;
      }

      // 4. TokenDance S256 PKCE OAuth Flow (`/auth/tokendance/start`, `/auth/tokendance/callback`)
      if (method === 'GET' && pathname === '/auth/tokendance/start') {
        const account = await getSessionAccount(req);
        if (!account) {
          const html = renderOAuthCallbackHtml({
            ok: false,
            title: '请先登录',
            message: '请先在 QuestionFlow 中登录或注册账号，再发起 TokenDance 授权。',
            queryFlag: 'td=auth_required',
          });
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
          return;
        }
        const callbackUrl = `${resolveOrigin(req)}/auth/tokendance/callback`;
        const started = tdOAuth.startAuthorization({
          userId: account.user.id,
          callbackUrl,
          keyName: 'QuestionFlow',
        });
        const txCookie = serializeCookie(TD_TX_COOKIE_NAME, started.txId, {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/auth/tokendance',
          maxAge: started.expiresInSec,
        });
        res.writeHead(302, {
          location: started.authorizeUrl,
          'set-cookie': txCookie,
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/auth/tokendance/callback') {
        const clearTxCookie = serializeCookie(TD_TX_COOKIE_NAME, '', {
          httpOnly: true,
          sameSite: 'Lax',
          secure: isSecureReq(req),
          path: '/auth/tokendance',
          maxAge: 0,
        });

        const errParam = url.searchParams.get('error');
        if (errParam) {
          const html = renderOAuthCallbackHtml({
            ok: false,
            title: '已取消 TokenDance 授权',
            message: errParam === 'access_denied' ? '你取消了本次 TokenDance 授权。' : `授权失败：${errParam}`,
            queryFlag: 'td=cancelled',
          });
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': clearTxCookie,
            'cache-control': 'no-store',
          });
          res.end(html);
          return;
        }

        const account = await getSessionAccount(req);
        if (!account) {
          const html = renderOAuthCallbackHtml({
            ok: false,
            title: '登录状态已失效',
            message: '请先回到 QuestionFlow 重新登录后，再发起 TokenDance 授权。',
            queryFlag: 'td=auth_required',
          });
          res.writeHead(401, {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': clearTxCookie,
            'cache-control': 'no-store',
          });
          res.end(html);
          return;
        }

        const cookies = parseCookies(req.headers.cookie);
        const txId = cookies[TD_TX_COOKIE_NAME];
        const code = url.searchParams.get('code') || '';
        try {
          const { apiKey } = await tdOAuth.exchangeCallback({
            txId,
            userId: account.user.id,
            code,
          });
          await userStore.setTokenDanceKey(account.user.id, apiKey, 'oauth');
          await tdOAuth.listModels({ forceRefresh: true }).catch(() => {});
          const html = renderOAuthCallbackHtml({
            ok: true,
            title: 'TokenDance 接入成功',
            message: '密钥已在服务端加密保存，即将回到画布并自动同步可用模型。',
            queryFlag: 'td=connected',
          });
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': clearTxCookie,
            'cache-control': 'no-store',
          });
          res.end(html);
        } catch (err) {
          const html = renderOAuthCallbackHtml({
            ok: false,
            title: 'TokenDance 授权失败',
            message: err instanceof Error ? err.message : '换取 API Key 失败，请重试。',
            queryFlag: 'td=error',
          });
          res.writeHead(400, {
            'content-type': 'text/html; charset=utf-8',
            'set-cookie': clearTxCookie,
            'cache-control': 'no-store',
          });
          res.end(html);
        }
        return;
      }

      // 5. User-Scoped Provider Management (`/api/user/providers*`)
      if (pathname.startsWith('/api/user/providers')) {
        const account = await getSessionAccount(req);
        if (!account) {
          sendJson(res, 401, { error: 'AUTH_REQUIRED', message: '请先登录账号后再管理模型接入。' });
          return;
        }
        const userId = account.user.id;

        if (method === 'GET' && pathname === '/api/user/providers') {
          sendJson(res, 200, await buildRuntimeStatus(account));
          return;
        }

        if (method === 'POST' && pathname === '/api/user/providers/tokendance/manual') {
          const body = await readJsonBody(req);
          const updated = await userStore.setTokenDanceKey(userId, String(body.apiKey || ''), 'manual');
          await tdOAuth.listModels({ forceRefresh: true }).catch(() => {});
          sendJson(res, 200, await buildRuntimeStatus(updated));
          return;
        }

        if (method === 'POST' && pathname === '/api/user/providers/tokendance/refresh') {
          await tdOAuth.listModels({ forceRefresh: true });
          const refreshed = await userStore.getAccountById(userId);
          sendJson(res, 200, await buildRuntimeStatus(refreshed));
          return;
        }

        if (method === 'DELETE' && pathname === '/api/user/providers/tokendance') {
          const updated = await userStore.removeTokenDanceKey(userId);
          sendJson(res, 200, await buildRuntimeStatus(updated));
          return;
        }

        if (method === 'POST' && pathname === '/api/user/providers/custom/test') {
          const body = await readJsonBody(req);
          let baseUrl = '';
          let apiKey = '';
          let modelId = String(body.modelId || '').trim();

          if (body.id && !body.apiKey) {
            const target = await userStore.resolveCustomProviderTarget(
              userId,
              String(body.id),
              modelId || undefined,
            );
            if (!target) {
              sendJson(res, 404, { ok: false, error: '未找到该自定义 API 配置' });
              return;
            }
            baseUrl = body.baseUrl
              ? validateCustomBaseUrl(String(body.baseUrl), { allowLocal: allowLocalCustomApi })
              : target.baseUrl;
            apiKey = target.apiKey;
            modelId = modelId || target.modelId;
          } else {
            baseUrl = validateCustomBaseUrl(String(body.baseUrl || ''), {
              allowLocal: allowLocalCustomApi,
            });
            apiKey = String(body.apiKey || '').trim();
            if (!apiKey || !modelId) {
              sendJson(res, 400, { ok: false, error: '请填写 Base URL、API Key 与至少一个模型 ID' });
              return;
            }
          }

          const testRes = await testOpenAiCompatibleEndpoint({
            baseUrl,
            apiKey,
            modelId,
            providerId: 'user-custom',
            fetchImpl,
          });
          sendJson(res, 200, testRes);
          return;
        }

        if (method === 'POST' && pathname === '/api/user/providers/custom') {
          const body = await readJsonBody(req);
          const saved = await userStore.upsertCustomProvider(userId, body, {
            allowLocal: allowLocalCustomApi,
          });
          sendJson(res, 200, {
            provider: saved.provider,
            ...(await buildRuntimeStatus(saved.account)),
          });
          return;
        }

        const customDelMatch = pathname.match(/^\/api\/user\/providers\/custom\/([a-zA-Z0-9_-]{1,64})$/);
        if (customDelMatch && method === 'DELETE') {
          const updated = await userStore.deleteCustomProvider(userId, customDelMatch[1]);
          sendJson(res, 200, await buildRuntimeStatus(updated));
          return;
        }

        sendJson(res, 404, { error: 'user_provider_route_not_found' });
        return;
      }

      // 6. Admin UI page
      if (method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
        const html = await readFile(join(__dirname, 'admin-ui.html'), 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(html);
        return;
      }

      // 7. Admin APIs (`/admin/api/*`)
      if (pathname.startsWith('/admin/api/')) {
        const auth = checkAdminAuth(req, adminToken);
        if (!auth.ok) {
          sendJson(res, auth.status || 401, { error: auth.error, message: auth.message });
          return;
        }

        if (method === 'GET' && pathname === '/admin/api/providers') {
          const snapshot = await registry.getAdminSnapshot();
          const vercelConfigured = Boolean(
            String(env.VERCEL_TOKEN || '').trim() && String(env.VERCEL_PROJECT_ID || '').trim(),
          );
          sendJson(res, 200, { ...snapshot, authMode: auth.mode, vercelConfigured });
          return;
        }

        if (method === 'POST' && pathname === '/admin/api/providers/models') {
          const body = await readJsonBody(req);
          let baseUrl = String(body.baseUrl || '').trim();
          let apiKey = String(body.apiKey || '').trim();
          const providerId = String(body.id || body.providerId || '').trim().toLowerCase();
          if (providerId && (!baseUrl || !apiKey)) {
            const existing = (await registry.getResolvedProviders()).find((p) => p.id === providerId);
            if (existing) {
              if (!baseUrl) baseUrl = existing.baseUrl;
              if (!apiKey) apiKey = existing.apiKey;
            }
          }
          const result = await fetchOpenAiCompatibleModels({ baseUrl, apiKey, fetchImpl });
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/admin/api/providers') {
          const body = await readJsonBody(req);
          const snapshot = await registry.upsertProvider(body);
          let vercelSync = null;
          if (body.syncVercel !== false) {
            const resolved = (await registry.getResolvedProviders()).find(
              (p) => p.id === String(body.id || '').trim().toLowerCase(),
            );
            vercelSync = await syncProviderToVercelEnv({
              provider: resolved || body,
              env,
              fetchImpl,
            });
          }
          const vercelConfigured = Boolean(
            String(env.VERCEL_TOKEN || '').trim() && String(env.VERCEL_PROJECT_ID || '').trim(),
          );
          sendJson(res, 200, { ...snapshot, vercelConfigured, vercelSync });
          return;
        }

        const delMatch = pathname.match(/^\/admin\/api\/providers\/([a-zA-Z0-9_-]{1,64})$/);
        if (delMatch && method === 'DELETE') {
          const snapshot = await registry.deleteOrResetProvider(delMatch[1]);
          sendJson(res, 200, snapshot);
          return;
        }

        if (method === 'POST' && pathname === '/admin/api/defaults') {
          const body = await readJsonBody(req);
          const snapshot = await registry.setDefaults(body);
          sendJson(res, 200, snapshot);
          return;
        }

        if (method === 'POST' && pathname === '/admin/api/providers/test') {
          const body = await readJsonBody(req);
          const result = await registry.testProvider({
            providerId: String(body.providerId || ''),
            modelId: body.modelId ? String(body.modelId) : undefined,
          });
          sendJson(res, 200, result);
          return;
        }

        sendJson(res, 404, { error: 'admin_route_not_found' });
        return;
      }

      // 8. Pre-check Ask Quota & Auth before proxying (`POST /api/boards/:id/ask`)
      const askMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})\/ask$/);
      if (askMatch && method === 'POST') {
        const account = await getSessionAccount(req);
        if (!account) {
          sendJson(res, 401, {
            error: 'AUTH_REQUIRED',
            message: '请先登录或注册以开始对话（新账号赠送 20 次免费对话）。',
          });
          return;
        }
        const rawBody = await readRawBody(req, 512 * 1024);
        let parsedBody = {};
        if (rawBody.length > 0) {
          try {
            parsedBody = JSON.parse(rawBody.toString('utf8'));
          } catch {
            sendJson(res, 400, { error: 'INVALID_ARGUMENTS', message: '请求 JSON 格式错误' });
            return;
          }
        }
        const selection = await resolveAskModelSelection(account.user.id, askMatch[1], parsedBody);
        const target = await resolveInvocationTarget(selection, account.user.id);
        if (target.source === 'site') {
          const check = await userStore.checkFreeQuota(account.user.id);
          if (!check.allowed) {
            const msg = account.user.isGuest
              ? `游客体验额度（${check.quota.limit} 次）已用完，注册账号赠送 ${userStore.defaultFreeQuotaLimit} 次免费对话，用完后每日再送 ${userStore.defaultDailyQuotaLimit} 次。`
              : `免费对话额度（${check.quota.limit} 次）已用完，明日 0 点将自动补充 ${userStore.defaultDailyQuotaLimit} 次每日额度，或立即接入 TokenDance / 自定义 API。`;
            sendJson(res, 402, {
              error: 'QUOTA_EXCEEDED',
              message: msg,
              quota: check.quota,
            });
            return;
          }
        }
        proxyToCore(req, res, account.user.id, rawBody);
        return;
      }

      // 9. Reverse proxy all other routes (including SSE `/api/events`) to QuestionFlow core
      const account = await getSessionAccount(req);
      proxyToCore(req, res, account?.user?.id || 'guest');
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error ? String(error.code) : 'INTERNAL_ERROR';
      const explicitStatus =
        error && typeof error === 'object' && 'status' in error && Number.isInteger(error.status)
          ? Number(error.status)
          : null;
      const status =
        explicitStatus ||
        (code === 'INVALID_ARGUMENTS'
          ? 400
          : code === 'AUTH_REQUIRED' || code === 'INVALID_CREDENTIALS'
            ? 401
            : code === 'QUOTA_EXCEEDED'
              ? 402
              : code === 'USER_EXISTS'
                ? 409
                : code === 'PAYLOAD_TOO_LARGE'
                  ? 413
                  : 500);
      sendJson(res, status, {
        error: code,
        message: error instanceof Error ? error.message : 'Server error',
        ...(error && typeof error === 'object' && 'quota' in error ? { quota: error.quota } : {}),
      });
    }
  };

  const dispose = async () => {
    abortRoot.abort();
    proxyAgent.destroy();
    await miniAppLifecycle?.dispose?.();
  };

  return {
    host,
    port: actualPort,
    setActualPort: (p) => {
      actualPort = p;
    },
    registry,
    userStore,
    tdOAuth,
    kvStore,
    handleRequest,
    dispose,
  };
}

/**
 * Start the QuestionFlow Web Server (can also be imported in tests).
 *
 * @param {Parameters<typeof createWebHandler>[0]} [opts]
 */
export async function startWebServer(opts = {}) {
  const web = await createWebHandler(opts);
  const gateway = createServer(web.handleRequest);

  await new Promise((resolveListen, rejectListen) => {
    gateway.once('error', rejectListen);
    gateway.listen(web.port, web.host, () => {
      gateway.off('error', rejectListen);
      resolveListen(undefined);
    });
  });

  const addr = gateway.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : web.port;
  web.setActualPort(actualPort);

  const dispose = async () => {
    await new Promise((r) => gateway.close(() => r(undefined)));
    await web.dispose();
  };

  return {
    host: web.host,
    port: actualPort,
    registry: web.registry,
    userStore: web.userStore,
    tdOAuth: web.tdOAuth,
    kvStore: web.kvStore,
    dispose,
  };
}

// Direct CLI execution
const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const running = await startWebServer();
  const catalog = await running.registry.getModelCatalog();
  const displayHost = running.host === '0.0.0.0' ? '127.0.0.1' : running.host;
  console.log(`\nQuestionFlow Web Server ready:`);
  console.log(`  Canvas : http://${displayHost}:${running.port}/board`);
  console.log(`  Admin  : http://${displayHost}:${running.port}/admin`);
  console.log(`  Health : http://${displayHost}:${running.port}/healthz`);
  console.log(
    `  Default: ${catalog.default.providerId}/${catalog.default.modelId} (${catalog.live ? 'LIVE' : 'DEMO'})\n`,
  );

  const shutdown = async () => {
    await running.dispose();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
