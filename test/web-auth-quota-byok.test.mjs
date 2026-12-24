// @ts-check
/**
 * Web Auth, 20-Turn Free Quota, TokenDance S256 PKCE OAuth, Custom API (BYOK),
 * Per-User Board Isolation & MiniMax Code Host Zero-Regression Tests.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { start as startMiniApp } from '../miniapp/node/server.mjs';
import {
  createTokenDanceOAuth,
  describeTokenDanceRecovery,
  generatePkcePair,
} from '../scripts/tokendance-oauth.mjs';
import { createUserStore, validateCustomBaseUrl } from '../scripts/user-store.mjs';
import { startWebServer } from '../scripts/web-server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

/**
 * Helper to create a mock SSE Response matching OpenAI `/chat/completions` streaming format.
 * @param {string} replyText
 */
function makeOpenAiSseResponse(replyText) {
  const encoder = new TextEncoder();
  const payload =
    `data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}\n\n` +
    `data: [DONE]\n\n`;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** @param {string | null} setCookie */
function extractCookiePair(setCookie) {
  return String(setCookie || '').split(';')[0].trim();
}

async function waitForRunSettled(base, runId, cookie) {
  for (let i = 0; i < 80; i++) {
    const res = await fetch(`${base}/api/runs/${runId}`, {
      headers: cookie ? { cookie } : {},
    });
    if (res.ok) {
      const { run } = await res.json();
      if (run && !run.busy) return run;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Run ${runId} did not settle in time`);
}

/* -------------------------------------------------------------------------- */
/* 1. User Store, AES-256-GCM Vault & SSRF Guard Unit Tests                   */
/* -------------------------------------------------------------------------- */

test('user-store encrypts API keys at rest with AES-256-GCM and survives reloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-userstore-'));
  try {
    const store1 = createUserStore({ dataDir: dir, env: { FREE_QUOTA_LIMIT: '20' } });
    const reg = await store1.register({ username: 'Alice@Example.com', password: 'secret-password' });
    assert.equal(reg.account.user.username, 'Alice@Example.com');
    assert.equal(reg.account.quota.limit, 20);
    assert.equal(reg.account.quota.remaining, 20);

    // Duplicate registration (case-insensitive) fails with USER_EXISTS
    await assert.rejects(
      () => store1.register({ username: 'alice@example.com', password: 'another-password' }),
      (err) => err.code === 'USER_EXISTS',
    );

    // Wrong password rejected
    await assert.rejects(
      () => store1.login({ username: 'alice@example.com', password: 'wrong-password' }),
      (err) => err.code === 'INVALID_CREDENTIALS',
    );

    // Save TokenDance key & custom API key
    const tdSecret = 'td-live-secret-key-xyz-9999';
    const customSecret = 'sk-custom-openai-secret-7777';
    await store1.setTokenDanceKey(reg.account.user.id, tdSecret, 'oauth');
    const savedCustom = await store1.upsertCustomProvider(
      reg.account.user.id,
      {
        displayName: 'My OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1/',
        apiKey: customSecret,
        models: 'openai/gpt-4o-mini, deepseek/deepseek-chat',
      },
      { allowLocal: false },
    );
    assert.ok(savedCustom.provider?.id);

    // Raw keys MUST NOT appear in users-auth.json on disk or in public account status
    const rawDisk = await readFile(join(dir, 'users-auth.json'), 'utf8');
    assert.ok(!rawDisk.includes(tdSecret), 'TokenDance key must be encrypted at rest');
    assert.ok(!rawDisk.includes(customSecret), 'Custom API key must be encrypted at rest');
    assert.ok(!rawDisk.includes('secret-password'), 'Password must be scrypt-hashed');
    assert.ok(!JSON.stringify(savedCustom.account).includes(customSecret));

    // Reload store from disk and verify decryption works identically
    const store2 = createUserStore({ dataDir: dir, env: { FREE_QUOTA_LIMIT: '20' } });
    assert.equal(await store2.getTokenDanceApiKey(reg.account.user.id), tdSecret);
    const resolved = await store2.resolveCustomProviderTarget(
      reg.account.user.id,
      savedCustom.provider.id,
      'deepseek/deepseek-chat',
    );
    assert.equal(resolved?.apiKey, customSecret);
    assert.equal(resolved?.baseUrl, 'https://openrouter.ai/api/v1');

    // Logout revokes session
    await store2.logout(reg.sessionToken);
    assert.equal(await store2.getAccountBySessionToken(reg.sessionToken), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('validateCustomBaseUrl blocks SSRF metadata/private URLs unless allowLocal is enabled', () => {
  assert.equal(
    validateCustomBaseUrl('https://api.deepseek.com/v1///', { allowLocal: false }),
    'https://api.deepseek.com/v1',
  );
  assert.throws(() => validateCustomBaseUrl('file:///etc/passwd', { allowLocal: true }));
  assert.throws(() => validateCustomBaseUrl('http://169.254.169.254/latest/meta-data', { allowLocal: true }));
  assert.throws(() => validateCustomBaseUrl('http://127.0.0.1:11434/v1', { allowLocal: false }));
  assert.throws(() => validateCustomBaseUrl('http://192.168.1.10:8000/v1', { allowLocal: false }));
  assert.equal(
    validateCustomBaseUrl('http://127.0.0.1:11434/v1', { allowLocal: true }),
    'http://127.0.0.1:11434/v1',
  );
});

/* -------------------------------------------------------------------------- */
/* 2. TokenDance S256 PKCE Unit Tests                                         */
/* -------------------------------------------------------------------------- */

test('tokendance-oauth enforces S256 PKCE, user binding, single-use state & recovery headers', async () => {
  const pair = generatePkcePair();
  assert.ok(pair.codeVerifier.length >= 43);
  const expectedChallenge = createHash('sha256').update(pair.codeVerifier, 'utf8').digest('base64url');
  assert.equal(pair.codeChallenge, expectedChallenge);

  let seenBody = null;
  const mockFetch = async (url, init) => {
    if (String(url).endsWith('/api/v1/auth/keys')) {
      seenBody = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify({ key: 'td-issued-key-123456' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  const td = createTokenDanceOAuth({ fetchImpl: /** @type {any} */ (mockFetch) });
  const started = td.startAuthorization({
    userId: 'usr_alice',
    callbackUrl: 'https://qf.example.com/auth/tokendance/callback',
  });
  const parsedUrl = new URL(started.authorizeUrl);
  assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsedUrl.searchParams.get('callback_url'), 'https://qf.example.com/auth/tokendance/callback');

  // Cross-user CSRF attempt fails AND invalidates the transaction
  await assert.rejects(
    () => td.exchangeCallback({ txId: started.txId, userId: 'usr_mallory', code: 'auth_code_1' }),
    (err) => err.code === 'INVALID_OAUTH_STATE',
  );

  // Fresh start + valid exchange succeeds once, replay fails
  const started2 = td.startAuthorization({
    userId: 'usr_alice',
    callbackUrl: 'https://qf.example.com/auth/tokendance/callback',
  });
  const exchanged = await td.exchangeCallback({
    txId: started2.txId,
    userId: 'usr_alice',
    code: 'auth_code_2',
  });
  assert.equal(exchanged.apiKey, 'td-issued-key-123456');
  assert.equal(seenBody.code, 'auth_code_2');
  assert.equal(seenBody.code_challenge_method, 'S256');
  assert.ok(typeof seenBody.code_verifier === 'string' && seenBody.code_verifier.length >= 43);

  await assert.rejects(
    () => td.exchangeCallback({ txId: started2.txId, userId: 'usr_alice', code: 'auth_code_2' }),
    (err) => err.code === 'INVALID_OAUTH_STATE',
  );

  assert.equal(describeTokenDanceRecovery('top_up_balance')?.code, 'TOKENDANCE_TOP_UP');
  assert.equal(describeTokenDanceRecovery('reauthorize_api_key')?.code, 'TOKENDANCE_REAUTH');
  assert.equal(describeTokenDanceRecovery('api_key_quota')?.code, 'TOKENDANCE_QUOTA');
});

/* -------------------------------------------------------------------------- */
/* 3. End-to-End Web Server: Auth, 20-Turn Quota, TokenDance OAuth & Custom   */
/* -------------------------------------------------------------------------- */

test('Web Server e2e: quota gating (errors/squash unbilled), TokenDance PKCE, Custom API & user isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-web-e2e-'));
  let failNextSiteCall = false;
  let tdReturnTopUpError = false;
  /** @type {Array<{ url: string, auth: string, model: string }>} */
  const upstreamCalls = [];

  const mockFetch = async (url, init) => {
    const u = String(url);
    const headers = /** @type {Record<string, string>} */ (init?.headers || {});
    const auth = headers.authorization || headers.Authorization || '';

    // TokenDance OAuth key exchange
    if (u.includes('/portal/api/v1/auth/keys')) {
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.code_challenge_method, 'S256');
      assert.ok(body.code && body.code_verifier);
      return new Response(JSON.stringify({ key: 'td-user-a-oauth-secret-8888' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // TokenDance model catalog
    if (u.endsWith('/gateway/v1/models')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'deepseek-v3.2',
              name: 'DeepSeek V3.2',
              supported_protocols: ['openai:chat-completions'],
            },
            {
              id: 'anthropic-only-model',
              name: 'Anthropic Only',
              supported_protocols: ['anthropic:messages'],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    // Chat completions (site StepFun, TokenDance, or User Custom API)
    if (u.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init?.body || '{}'));
      upstreamCalls.push({ url: u, auth, model: body.model });

      // Non-streaming connectivity test
      if (body.stream === false) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (u.includes('api.stepfun.com') && failNextSiteCall) {
        failNextSiteCall = false;
        return new Response('Upstream temporary 503', { status: 503 });
      }

      if (u.includes('tokendance.space/gateway/v1') && tdReturnTopUpError) {
        tdReturnTopUpError = false;
        return new Response('Insufficient balance', {
          status: 402,
          headers: { 'TokenDance-Recovery-Action': 'top_up_balance' },
        });
      }

      const lastMsg = body.messages?.[body.messages.length - 1]?.content || '';
      const reply = lastMsg.includes('浓缩提炼')
        ? '- 提炼要点：状态机与边界检查。'
        : `来自 ${body.model} 的回答：核心考点是 <kp>上下文隔离</kp>。`;
      return makeOpenAiSseResponse(reply);
    }

    return new Response('not mocked', { status: 404 });
  };

  const running = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    loadEnvFiles: false,
    fetchImpl: /** @type {any} */ (mockFetch),
    env: {
      STEPFUN_API_KEY: 'sk-site-stepfun-key-1111',
      FREE_QUOTA_LIMIT: '2',
      AUTH_SECRET: 'test-vault-master-secret',
    },
  });

  const base = `http://127.0.0.1:${running.port}`;

  try {
    // 1. Guest sees Web runtime + starter preview, but cannot ask (401 AUTH_REQUIRED)
    const guestRt = await fetch(`${base}/api/runtime`).then((r) => r.json());
    assert.equal(guestRt.mode, 'web');
    assert.equal(guestRt.authenticated, false);
    assert.equal(guestRt.freeQuotaLimit, 2);

    const guestBoot = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.ok(guestBoot.activeBoard.nodes.length >= 3);

    const guestAsk = await fetch(`${base}/api/boards/${guestBoot.activeBoard.id}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'trunk', question: '游客尝试提问' }),
    });
    assert.equal(guestAsk.status, 401);
    assert.equal((await guestAsk.json()).error, 'AUTH_REQUIRED');

    // 2. Register User A & User B -> verify board isolation & spoofed x-qf-actor-id stripped
    const regA = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'user_a', password: 'passwordA123' }),
    });
    assert.equal(regA.status, 201);
    const cookieA = extractCookiePair(regA.headers.get('set-cookie'));
    const statusA = await regA.json();
    assert.equal(statusA.quota.limit, 2);
    assert.equal(statusA.quota.remaining, 2);

    const regB = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'user_b', password: 'passwordB123' }),
    });
    const cookieB = extractCookiePair(regB.headers.get('set-cookie'));

    const createdA = await fetch(`${base}/api/boards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ title: 'User A 私有画布' }),
    }).then((r) => r.json());
    const boardAId = createdA.board.id;

    // User B tries to access User A's board (even attempting to spoof internal bridge headers)
    const spoofRes = await fetch(`${base}/api/boards/${boardAId}`, {
      headers: {
        cookie: cookieB,
        'x-qf-actor-id': statusA.user.id,
        'x-qf-bridge-secret': 'forged-secret',
      },
    });
    assert.equal(spoofRes.status, 404, 'User B must never see User A private boards');

    // 3. Turn 1 (site default model) succeeds -> quota becomes 1/2
    const ask1 = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ kind: 'trunk', question: '第一题：什么是分支画布？' }),
    }).then((r) => r.json());
    await waitForRunSettled(base, ask1.run.runId, cookieA);

    let accA = await fetch(`${base}/api/account/status`, { headers: { cookie: cookieA } }).then((r) =>
      r.json(),
    );
    assert.equal(accA.quota.used, 1);
    assert.equal(accA.quota.remaining, 1);

    // 4. Failed upstream turn MUST NOT consume quota!
    failNextSiteCall = true;
    const askErr = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'branch',
        parentId: ask1.node.id,
        anchorKeypoint: '上下文隔离',
        question: '失败回合不扣次测试',
      }),
    }).then((r) => r.json());
    const errSettled = await waitForRunSettled(base, askErr.run.runId, cookieA);
    assert.equal(errSettled.status, 'error');

    accA = await fetch(`${base}/api/account/status`, { headers: { cookie: cookieA } }).then((r) =>
      r.json(),
    );
    assert.equal(accA.quota.used, 1, 'Failed turn must not decrement free quota');

    // 5. Turn 2 with Squash merge (2 LLM calls: internal squash pre-pass + main turn) MUST debit ONLY 1 turn!
    const ask2 = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '第二题：合并追问继续主线',
        mergedFromIds: [askErr.node.id],
        mergeMode: 'squash',
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, ask2.run.runId, cookieA);

    accA = await fetch(`${base}/api/account/status`, { headers: { cookie: cookieA } }).then((r) =>
      r.json(),
    );
    assert.equal(accA.quota.used, 2, 'Squash pre-pass must not double-charge free quota');
    assert.equal(accA.quota.remaining, 0);

    // 6. Turn 3 on default site model MUST be blocked pre-creation with 402 QUOTA_EXCEEDED!
    const nodesBeforeBlocked = (
      await fetch(`${base}/api/boards/${boardAId}`, { headers: { cookie: cookieA } }).then((r) =>
        r.json(),
      )
    ).board.nodes.length;

    const blockedAsk = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ kind: 'trunk', question: '超出免费额度的第三题' }),
    });
    assert.equal(blockedAsk.status, 402);
    const blockedJson = await blockedAsk.json();
    assert.equal(blockedJson.error, 'QUOTA_EXCEEDED');
    assert.equal(blockedJson.quota.used, 2);

    const nodesAfterBlocked = (
      await fetch(`${base}/api/boards/${boardAId}`, { headers: { cookie: cookieA } }).then((r) =>
        r.json(),
      )
    ).board.nodes.length;
    assert.equal(nodesAfterBlocked, nodesBeforeBlocked, '402 pre-check must not leave dangling node');

    // 7. TokenDance S256 PKCE OAuth Flow -> binds encrypted key -> unlocks unlimited calls!
    const startOAuthRes = await fetch(`${base}/auth/tokendance/start`, {
      headers: { cookie: cookieA },
      redirect: 'manual',
    });
    assert.equal(startOAuthRes.status, 302);
    const loc = startOAuthRes.headers.get('location') || '';
    assert.ok(loc.startsWith('https://tokendance.space/auth?'));
    assert.ok(loc.includes('code_challenge_method=S256'));
    const tdTxCookie = extractCookiePair(startOAuthRes.headers.get('set-cookie'));
    assert.ok(tdTxCookie.startsWith('qf_td_tx='));

    const cbRes = await fetch(`${base}/auth/tokendance/callback?code=mock_td_code_ok`, {
      headers: { cookie: `${cookieA}; ${tdTxCookie}` },
    });
    assert.equal(cbRes.status, 200);
    const cbHtml = await cbRes.text();
    assert.ok(cbHtml.includes('qf.tokendance.connected'));

    accA = await fetch(`${base}/api/account/status`, { headers: { cookie: cookieA } }).then((r) =>
      r.json(),
    );
    assert.equal(accA.tokendance.connected, true);
    assert.ok(!JSON.stringify(accA).includes('td-user-a-oauth-secret-8888'));

    const modelsA = await fetch(`${base}/api/models`, { headers: { cookie: cookieA } }).then((r) =>
      r.json(),
    );
    assert.ok(
      modelsA.models.some((m) => m.providerId === 'user-tokendance' && m.modelId === 'deepseek-v3.2'),
    );
    assert.ok(
      !modelsA.models.some((m) => m.modelId === 'anthropic-only-model'),
      'Only openai:chat-completions models should appear',
    );

    // Invoke via TokenDance -> succeeds with 0 free quota remaining!
    const askTd = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '通过 TokenDance 继续提问',
        model: { providerId: 'user-tokendance', modelId: 'deepseek-v3.2' },
      }),
    }).then((r) => r.json());
    const tdSettled = await waitForRunSettled(base, askTd.run.runId, cookieA);
    assert.equal(tdSettled.status, 'finished');
    assert.equal(
      upstreamCalls[upstreamCalls.length - 1].auth,
      'Bearer td-user-a-oauth-secret-8888',
    );

    // Verify TokenDance-Recovery-Action header produces actionable Chinese recovery error
    tdReturnTopUpError = true;
    const askTdTopUp = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '触发余额不足恢复头测试',
        model: { providerId: 'user-tokendance', modelId: 'deepseek-v3.2' },
      }),
    }).then((r) => r.json());
    const topUpSettled = await waitForRunSettled(base, askTdTopUp.run.runId, cookieA);
    assert.equal(topUpSettled.status, 'error');
    assert.equal(topUpSettled.errorCode, 'TOKENDANCE_TOP_UP');
    assert.ok(topUpSettled.errorMessage.includes('充值'));

    // 8. Custom OpenAI-Compatible API -> test + save + invoke without consuming free quota
    const customTest = await fetch(`${base}/api/user/providers/custom/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        baseUrl: 'https://custom-llm.example.com/v1',
        apiKey: 'sk-user-custom-key-4321',
        modelId: 'my-custom-v1',
      }),
    }).then((r) => r.json());
    assert.equal(customTest.ok, true);

    const customSave = await fetch(`${base}/api/user/providers/custom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        displayName: '我的自定义模型',
        baseUrl: 'https://custom-llm.example.com/v1',
        apiKey: 'sk-user-custom-key-4321',
        models: 'my-custom-v1, my-custom-v2',
      }),
    }).then((r) => r.json());
    const customId = customSave.provider.id;
    assert.ok(customId);

    const askCustom = await fetch(`${base}/api/boards/${boardAId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '通过自定义 API 继续提问',
        model: { providerId: `user-custom:${customId}`, modelId: 'my-custom-v2' },
      }),
    }).then((r) => r.json());
    const customSettled = await waitForRunSettled(base, askCustom.run.runId, cookieA);
    assert.equal(customSettled.status, 'finished');
    assert.equal(upstreamCalls[upstreamCalls.length - 1].url, 'https://custom-llm.example.com/v1/chat/completions');
    assert.equal(upstreamCalls[upstreamCalls.length - 1].auth, 'Bearer sk-user-custom-key-4321');
    assert.equal(upstreamCalls[upstreamCalls.length - 1].model, 'my-custom-v2');
  } finally {
    await running.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* 4. MiniMax Code Host Mode Zero-Regression Test                             */
/* -------------------------------------------------------------------------- */

test('MiniMax Code Host mode stays auth-free, quota-free and passes zero extra args to host APIs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-host-compat-'));
  const port = await new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(p));
    });
    srv.on('error', rejectPort);
  });

  let modelsArgCount = -1;
  let runOptionKeys = [];
  const abort = new AbortController();
  /** @type {any} */
  const hostContext = {
    pluginId: 'question-flow',
    pluginRoot: projectRoot,
    dataDir: dir,
    listen: { host: '127.0.0.1', port },
    signal: abort.signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    capabilities: { has: () => true },
    connector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }) },
    hostConnector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }) },
    tool: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }), request: async () => ({}) },
    session: { list: async () => ({ sessions: [] }), get: async () => { throw new Error('N/A'); }, observe: async () => {} },
    agent: {
      models: async (...args) => {
        modelsArgCount = args.length;
        return {
          models: [{ providerId: 'minimax', modelId: 'MiniMax-M4', displayName: 'MiniMax-M4' }],
          default: { providerId: 'minimax', modelId: 'MiniMax-M4' },
        };
      },
      list: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      agents: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      create: async () => ({ sessionId: 'sess_host_1' }),
      reply: async () => {},
      answer: async () => ({ sessionId: 'sess_host_1', status: 'finished', text: 'ok' }),
      run: async (input, options = {}) => {
        runOptionKeys = Object.keys(options).sort();
        const sid = input.sessionId || 'sess_host_1';
        options.onEvent?.({ type: 'turn.started', sessionId: sid, turnId: 't1', model: { providerId: 'minimax', modelId: 'MiniMax-M4' } });
        options.onEvent?.({ type: 'text.delta', sessionId: sid, turnId: 't1', text: '宿主直连回复 <kp>零冲突</kp>' });
        options.onEvent?.({ type: 'turn.finished', sessionId: sid, turnId: 't1', status: 'finished', text: '宿主直连回复 <kp>零冲突</kp>' });
        return { sessionId: sid, turnId: 't1', status: 'finished', text: '宿主直连回复 <kp>零冲突</kp>' };
      },
    },
  };

  const lifecycle = await startMiniApp(hostContext);
  const base = `http://127.0.0.1:${port}`;
  try {
    const rt = await fetch(`${base}/api/runtime`).then((r) => r.json());
    assert.deepEqual(rt, {
      mode: 'host',
      authRequired: false,
      quotaEnabled: false,
      customApiEnabled: false,
      tokendanceEnabled: false,
    });

    const boot = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.equal(modelsArgCount, 0, 'Host mode must call context.agent.models() with 0 args');

    const askRes = await fetch(`${base}/api/boards/${boot.activeBoard.id}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'trunk', question: '宿主直接对话测试' }),
    });
    assert.equal(askRes.status, 200);
    const askJson = await askRes.json();
    const settled = await waitForRunSettled(base, askJson.run.runId, '');
    assert.equal(settled.status, 'finished');
    assert.deepEqual(runOptionKeys, ['onEvent', 'signal'], 'Host mode must not inject Web-only run options');
  } finally {
    await lifecycle.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Guest gets 5 turns; registered user gets 20 welcome turns then 10 daily turns after exhaustion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-daily-quota-'));
  try {
    let fakeNowMs = Date.parse('2026-12-24T04:00:00Z'); // 12:00 UTC+8 Day 1
    const store = createUserStore({
      dataDir: dir,
      env: { AUTH_SECRET: 'daily-test-secret', FREE_QUOTA_LIMIT: '20', GUEST_QUOTA_LIMIT: '5', DAILY_QUOTA_LIMIT: '10' },
      nowFn: () => fakeNowMs,
    });

    // 1. Guest gets 5 turns, 6th rejected with QUOTA_EXCEEDED
    const guest = await store.createGuestSession();
    assert.equal(guest.account.user.isGuest, true);
    assert.equal(guest.account.quota.pool, 'guest');
    assert.equal(guest.account.quota.limit, 5);
    assert.equal(guest.account.quota.remaining, 5);
    for (let i = 0; i < 5; i++) {
      const r = await store.reserveFreeTurn(guest.account.user.id);
      await r.release(true);
    }
    await assert.rejects(
      () => store.reserveFreeTurn(guest.account.user.id),
      (err) => err.code === 'QUOTA_EXCEEDED',
    );

    // 2. Registered user gets 20 welcome turns on Day 1
    const reg = await store.register({ username: 'daily_user', password: 'password123' });
    assert.equal(reg.account.user.isGuest, false);
    assert.equal(reg.account.quota.pool, 'welcome');
    assert.equal(reg.account.quota.limit, 20);
    for (let i = 0; i < 20; i++) {
      const r = await store.reserveFreeTurn(reg.account.user.id);
      await r.release(true);
    }
    // Exhausted on Day 1 -> 402
    await assert.rejects(
      () => store.reserveFreeTurn(reg.account.user.id),
      (err) => err.code === 'QUOTA_EXCEEDED',
    );

    // 3. Advance to Day 2 -> automatically gets 10 daily turns
    fakeNowMs += 24 * 60 * 60 * 1000;
    const day2Account = await store.getAccountById(reg.account.user.id);
    assert.equal(day2Account.quota.pool, 'daily');
    assert.equal(day2Account.quota.limit, 10);
    assert.equal(day2Account.quota.remaining, 10);
    for (let i = 0; i < 10; i++) {
      const r = await store.reserveFreeTurn(reg.account.user.id);
      await r.release(true);
    }
    // Exhausted on Day 2 -> 402
    await assert.rejects(
      () => store.reserveFreeTurn(reg.account.user.id),
      (err) => err.code === 'QUOTA_EXCEEDED',
    );

    // 4. Advance to Day 3 -> automatically gets 10 daily turns again
    fakeNowMs += 24 * 60 * 60 * 1000;
    const day3Account = await store.getAccountById(reg.account.user.id);
    assert.equal(day3Account.quota.pool, 'daily');
    assert.equal(day3Account.quota.limit, 10);
    assert.equal(day3Account.quota.remaining, 10);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
