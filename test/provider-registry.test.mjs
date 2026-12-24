// @ts-check
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createProviderRegistry,
  discoverProvidersFromEnv,
  loadDotEnvFile,
  maskApiKey,
} from '../scripts/provider-registry.mjs';
import { startWebServer } from '../scripts/web-server.mjs';

test('discoverProvidersFromEnv auto-discovers STEPFUN, DEEPSEEK, GLM, and custom <PREFIX>_API_KEY', () => {
  const env = {
    DEEPSEEK_API_KEY: 'sk-deepseek-12345678',
    STEPFUN_API_KEY: 'sk-stepfun-98765432',
    STEPFUN_MODEL: 'step-2-mini',
    GLM_API_KEY: 'glm-key-abcdef1234',
    MYCUSTOM_API_KEY: 'custom-secret-9999',
    MYCUSTOM_BASE_URL: 'https://llm.example.com/v1/',
    MYCUSTOM_MODELS: 'my-chat-v1, my-chat-v2',
    MYCUSTOM_DISPLAY_NAME: 'My Custom LLM',
    ADMIN_API_KEY: 'should-be-ignored',
  };

  const providers = discoverProvidersFromEnv(env);
  const ids = providers.map((p) => p.id);

  // StepFun sorted first by default, ADMIN_* ignored
  assert.deepEqual(ids, ['stepfun', 'deepseek', 'glm', 'mycustom']);
  assert.equal(providers[0].baseUrl, 'https://api.stepfun.com/v1');
  assert.equal(providers[0].models[0], 'step-2-mini');

  const custom = providers.find((p) => p.id === 'mycustom');
  assert.ok(custom);
  assert.equal(custom.baseUrl, 'https://llm.example.com/v1');
  assert.deepEqual(custom.models, ['my-chat-v1', 'my-chat-v2']);
  assert.equal(custom.displayName, 'My Custom LLM');
});

test('loadDotEnvFile parses .env without overriding existing process env', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-dotenv-'));
  try {
    const envPath = join(dir, '.env');
    await writeFile(
      envPath,
      [
        '# comment line',
        'STEPFUN_API_KEY="sk-from-dotenv"',
        "DEEPSEEK_API_KEY='sk-ds-dotenv'",
        'DEFAULT_MODEL=step-2-mini',
      ].join('\n'),
      'utf8',
    );
    const target = { STEPFUN_API_KEY: 'sk-already-set' };
    const loaded = loadDotEnvFile(envPath, target);
    assert.equal(loaded, 2);
    assert.equal(target.STEPFUN_API_KEY, 'sk-already-set');
    assert.equal(target.DEEPSEEK_API_KEY, 'sk-ds-dotenv');
    assert.equal(target.DEFAULT_MODEL, 'step-2-mini');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createProviderRegistry prioritizes StepFun, masks keys, and persists admin overrides', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-reg-'));
  try {
    const env = {
      DEEPSEEK_API_KEY: 'sk-deepseek-secret-9999',
      STEPFUN_API_KEY: 'sk-stepfun-secret-1111',
    };
    const reg = createProviderRegistry({ dataDir: dir, env });

    const catalog = await reg.getModelCatalog();
    assert.equal(catalog.live, true);
    assert.equal(catalog.default.providerId, 'stepfun');
    assert.equal(catalog.default.modelId, 'step-2-mini');

    const snap = await reg.getAdminSnapshot();
    const sf = snap.providers.find((p) => p.id === 'stepfun');
    assert.ok(sf);
    assert.equal(sf.apiKeyMasked, maskApiKey('sk-stepfun-secret-1111'));
    assert.ok(!JSON.stringify(snap).includes('sk-stepfun-secret-1111'));

    // Switch default to DeepSeek via admin
    await reg.setDefaults({
      defaultTrunk: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    });

    // Reload from disk in a new registry instance
    const reg2 = createProviderRegistry({ dataDir: dir, env });
    const catalog2 = await reg2.getModelCatalog();
    assert.equal(catalog2.default.providerId, 'deepseek');
    assert.equal(catalog2.default.modelId, 'deepseek-chat');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('startWebServer serves /healthz, /api/models, and protects /admin/api/* with ADMIN_TOKEN', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-web-'));
  const running = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    loadEnvFiles: false,
    env: {
      STEPFUN_API_KEY: 'sk-stepfun-test-1234',
      DEEPSEEK_API_KEY: 'sk-deepseek-test-5678',
      ADMIN_TOKEN: 'super-secret-admin-token',
    },
  });

  try {
    const base = `http://127.0.0.1:${running.port}`;

    // 1. /healthz
    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.live, true);
    assert.equal(health.defaultModel.providerId, 'stepfun');

    // 2. Proxied /api/models from QuestionFlow core
    const modelsRes = await fetch(`${base}/api/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.ok, true);
    assert.equal(modelsJson.defaultModel.providerId, 'stepfun');
    assert.ok(modelsJson.models.some((m) => m.providerId === 'deepseek'));

    // 3. /admin/api/providers requires Bearer ADMIN_TOKEN
    const unauthRes = await fetch(`${base}/admin/api/providers`);
    assert.equal(unauthRes.status, 401);

    const authRes = await fetch(`${base}/admin/api/providers`, {
      headers: { authorization: 'Bearer super-secret-admin-token' },
    });
    assert.equal(authRes.status, 200);
    const adminData = await authRes.json();
    assert.equal(adminData.providers.length, 2);
    assert.equal(adminData.defaultTrunk.providerId, 'stepfun');

    // 4. /admin HTML page loads
    const adminPageRes = await fetch(`${base}/admin`);
    assert.equal(adminPageRes.status, 200);
    const adminHtml = await adminPageRes.text();
    assert.ok(adminHtml.includes('QuestionFlow · 模型与后台管理'));
    assert.ok(adminHtml.includes('btnFetchModels'));
    assert.ok(!adminHtml.includes('selDefaultBranch'));
    assert.ok(!adminHtml.includes('id="defaultHint"'));
  } finally {
    await running.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('admin API supports auto-fetching OpenAI-compatible /models and optional Vercel env sync', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-admin-sync-'));
  /** @type {Array<{ url: string, body?: any }>} */
  const vercelPosts = [];
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u === 'https://api.example.com/v1/models') {
      return new Response(
        JSON.stringify({ data: [{ id: 'model-alpha' }, { id: 'model-beta' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (u.startsWith('https://api.vercel.com/v10/projects/prj_123/env')) {
      vercelPosts.push({ url: u, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ created: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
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
      ADMIN_TOKEN: 'adm-tok',
      VERCEL_TOKEN: 'vrc-secret-token',
      VERCEL_PROJECT_ID: 'prj_123',
    },
  });

  try {
    const base = `http://127.0.0.1:${running.port}`;
    const headers = {
      'content-type': 'application/json',
      authorization: 'Bearer adm-tok',
    };

    const fetched = await fetch(`${base}/admin/api/providers/models`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-123' }),
    }).then((r) => r.json());
    assert.equal(fetched.ok, true);
    assert.deepEqual(fetched.models, ['model-alpha', 'model-beta']);

    const saved = await fetch(`${base}/admin/api/providers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'myvendor',
        displayName: 'My Vendor',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test-123',
        models: 'model-alpha, model-beta',
        syncVercel: true,
      }),
    }).then((r) => r.json());
    assert.equal(saved.vercelSync?.synced, true);
    assert.ok(vercelPosts.some((p) => p.body.key === 'MYVENDOR_API_KEY' && p.body.type === 'encrypted'));
    assert.ok(vercelPosts.some((p) => p.body.key === 'MYVENDOR_MODELS' && p.body.value === 'model-alpha,model-beta'));
  } finally {
    await running.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
