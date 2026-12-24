// @ts-check
/**
 * Multi-Provider OpenAI-Compatible Registry & Env Auto-Discovery for QuestionFlow.
 *
 * Convention:
 *   Any `<PREFIX>_API_KEY` environment variable is auto-discovered as a provider.
 *   Optional companion variables:
 *     - `<PREFIX>_BASE_URL`      (defaults to known preset URL when available)
 *     - `<PREFIX>_MODEL`         (single default model ID)
 *     - `<PREFIX>_MODELS`        (comma-separated model IDs)
 *     - `<PREFIX>_DISPLAY_NAME`  (display label in UI / Admin)
 *     - `<PREFIX>_ENABLED`       ("false" to disable at startup)
 *
 *   Global defaults:
 *     - `DEFAULT_PROVIDER`       (e.g. "stepfun", "deepseek", "glm")
 *     - `DEFAULT_MODEL`          (e.g. "step-2-mini")
 *     - `DEFAULT_BRANCH_MODEL`   (optional lighter model for branch/squash)
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describeTokenDanceRecovery } from './tokendance-oauth.mjs';

/**
 * Built-in presets for common OpenAI-compatible providers.
 * Users can override any field via `<PREFIX>_BASE_URL` / `<PREFIX>_MODELS` / `<PREFIX>_DISPLAY_NAME`.
 */
export const PROVIDER_PRESETS = {
  stepfun: {
    displayName: 'StepFun 阶跃星辰',
    baseUrl: 'https://api.stepfun.com/v1',
    defaultModels: ['step-2-mini', 'step-1v-8k', 'step-2-16k', 'step-1-8k'],
  },
  deepseek: {
    displayName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  glm: {
    displayName: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModels: ['glm-4.5-air', 'glm-4.7', 'glm-5'],
  },
  zhipu: {
    displayName: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModels: ['glm-4.5-air', 'glm-4.7'],
  },
  openai: {
    displayName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModels: ['gpt-4o-mini', 'gpt-4o'],
  },
  gemini: {
    displayName: 'Google Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  kimi: {
    displayName: 'Kimi / Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModels: ['kimi-k2.5', 'moonshot-v1-8k'],
  },
  moonshot: {
    displayName: 'Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModels: ['kimi-k2.5', 'moonshot-v1-8k'],
  },
  minimax: {
    displayName: 'MiniMax',
    baseUrl: 'https://api.minimax.chat/v1',
    defaultModels: ['MiniMax-Text-01'],
  },
  qwen: {
    displayName: '通义千问 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen-plus', 'qwen-turbo'],
  },
  dashscope: {
    displayName: '阿里云百炼 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen-plus', 'qwen-turbo'],
  },
  openrouter: {
    displayName: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: ['deepseek/deepseek-chat'],
  },
  tokendance: {
    displayName: 'TokenDance 网关',
    baseUrl: 'https://tokendance.space/gateway/v1',
    defaultModels: ['deepseek-v4.1-flash-1017', 'minimax-m4', 'kimi-k3.1-pro'],
  },
};

const IGNORED_ENV_PREFIXES = new Set([
  'ADMIN',
  'SESSION',
  'COOKIE',
  'JWT',
  'HMAC',
  'SHARE',
  'WEBHOOK',
]);

/**
 * Zero-dependency `.env` file parser. Loads variables into `targetEnv`
 * without overriding already-set environment variables.
 *
 * @param {string} filePath
 * @param {Record<string, string | undefined>} [targetEnv]
 * @returns {number} Number of loaded variables
 */
export function loadDotEnvFile(filePath, targetEnv = process.env) {
  if (!filePath || !existsSync(filePath)) return 0;
  const raw = readFileSync(filePath, 'utf8');
  let count = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim().replace(/^export\s+/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (targetEnv[key] !== undefined && targetEnv[key] !== '') continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    targetEnv[key] = val;
    count += 1;
  }
  return count;
}

/**
 * Mask an API key for safe display in Admin UI / logs.
 * @param {string} key
 */
export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

/**
 * Parse comma/newline separated model list into deduplicated non-empty strings.
 * @param {string | string[] | undefined} raw
 * @returns {string[]}
 */
export function parseModelList(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(/[\n,;]+/);
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const id = String(item || '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Discover all `<PREFIX>_API_KEY` providers from an env map.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function discoverProvidersFromEnv(env = process.env) {
  /** @type {Array<{
   *   id: string,
   *   envPrefix: string,
   *   displayName: string,
   *   baseUrl: string,
   *   apiKey: string,
   *   models: string[],
   *   enabled: boolean,
   *   source: 'env'
   * }>} */
  const discovered = [];
  const seenIds = new Set();

  for (const [key, value] of Object.entries(env)) {
    const match = key.match(/^([A-Z0-9][A-Z0-9_]*)_API_KEY$/);
    if (!match) continue;
    const prefix = match[1];
    if (IGNORED_ENV_PREFIXES.has(prefix)) continue;
    const apiKey = String(value || '').trim();
    if (!apiKey) continue;

    const id = prefix.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const preset = PROVIDER_PRESETS[id] || null;
    const rawBaseUrl = String(env[`${prefix}_BASE_URL`] || preset?.baseUrl || '').trim();
    const baseUrl = rawBaseUrl.replace(/\/+$/, '');

    const modelsFromEnv = parseModelList(env[`${prefix}_MODELS`] || env[`${prefix}_MODEL`]);
    const singleModel = String(env[`${prefix}_MODEL`] || '').trim();
    const mergedModels = parseModelList([
      ...(singleModel ? [singleModel] : []),
      ...modelsFromEnv,
      ...(modelsFromEnv.length === 0 && !singleModel && preset ? preset.defaultModels : []),
    ]);

    const displayName =
      String(env[`${prefix}_DISPLAY_NAME`] || '').trim() ||
      preset?.displayName ||
      prefix;
    const enabledRaw = String(env[`${prefix}_ENABLED`] ?? 'true').trim().toLowerCase();
    const enabled = enabledRaw !== 'false' && enabledRaw !== '0';

    discovered.push({
      id,
      envPrefix: prefix,
      displayName,
      baseUrl,
      apiKey,
      models: mergedModels,
      enabled,
      source: 'env',
    });
  }

  // Sort so StepFun comes first by default, then DeepSeek, then alphabetical
  const priority = { stepfun: 0, deepseek: 1, glm: 2, openai: 3 };
  discovered.sort((a, b) => {
    const pa = priority[a.id] ?? 100;
    const pb = priority[b.id] ?? 100;
    if (pa !== pb) return pa - pb;
    return a.id.localeCompare(b.id);
  });

  return discovered;
}

/**
 * Create a persistent multi-provider registry combining:
 *   1. Auto-discovered environment providers (`<PREFIX>_API_KEY`)
 *   2. Runtime Admin overrides & custom providers stored in `<dataDir>/provider-admin.json`
 *
 * @param {{
 *   dataDir: string,
 *   env?: Record<string, string | undefined>,
 *   kvStore?: { get: (k: string) => Promise<any>, set: (k: string, v: any) => Promise<void> } | null,
 * }} options
 */
export function createProviderRegistry({ dataDir, env = process.env, kvStore = null }) {
  const configPath = join(dataDir, 'provider-admin.json');
  const KV_ADMIN_KEY = 'admin/provider-admin';

  /** @type {{
   *   defaultTrunk: { providerId: string, modelId: string } | null,
   *   defaultBranch: { providerId: string, modelId: string } | null,
   *   overrides: Record<string, { enabled?: boolean, displayName?: string, baseUrl?: string, models?: string[], apiKey?: string }>,
   *   customProviders: Record<string, { id: string, displayName: string, baseUrl: string, apiKey: string, models: string[], enabled: boolean }>
   * }} */
  let adminState = {
    defaultTrunk: null,
    defaultBranch: null,
    overrides: {},
    customProviders: {},
  };

  let loaded = false;

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    if (kvStore) {
      try {
        const parsed = await kvStore.get(KV_ADMIN_KEY);
        if (parsed && typeof parsed === 'object') {
          adminState = {
            defaultTrunk: parsed.defaultTrunk ?? null,
            defaultBranch: parsed.defaultBranch ?? null,
            overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
            customProviders:
              parsed.customProviders && typeof parsed.customProviders === 'object'
                ? parsed.customProviders
                : {},
          };
          return;
        }
      } catch {
        // Fall through to local file
      }
    }
    try {
      const raw = await readFile(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        adminState = {
          defaultTrunk: parsed.defaultTrunk ?? null,
          defaultBranch: parsed.defaultBranch ?? null,
          overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
          customProviders:
            parsed.customProviders && typeof parsed.customProviders === 'object'
              ? parsed.customProviders
              : {},
        };
      }
    } catch {
      // No saved admin config yet; start clean
    }
  }

  async function persist() {
    if (kvStore) {
      await kvStore.set(KV_ADMIN_KEY, adminState);
    }
    await mkdir(dirname(configPath), { recursive: true });
    const tmpPath = `${configPath}.${Date.now()}.tmp`;
    await writeFile(tmpPath, JSON.stringify(adminState, null, 2), 'utf8');
    await rename(tmpPath, configPath);
  }

  /**
   * Build the effective merged provider list (env auto-discovered + admin overrides + custom providers).
   */
  async function getResolvedProviders() {
    await ensureLoaded();
    const envProviders = discoverProvidersFromEnv(env);
    /** @type {Map<string, any>} */
    const map = new Map();

    for (const p of envProviders) {
      const ov = adminState.overrides[p.id] || {};
      map.set(p.id, {
        ...p,
        displayName: ov.displayName ?? p.displayName,
        baseUrl: (ov.baseUrl ?? p.baseUrl).replace(/\/+$/, ''),
        apiKey: ov.apiKey || p.apiKey,
        models: Array.isArray(ov.models) && ov.models.length > 0 ? parseModelList(ov.models) : p.models,
        enabled: typeof ov.enabled === 'boolean' ? ov.enabled : p.enabled,
        source: 'env',
        hasAdminOverride: Object.keys(ov).length > 0,
      });
    }

    for (const [id, cp] of Object.entries(adminState.customProviders)) {
      if (!cp || typeof cp !== 'object') continue;
      map.set(id, {
        id,
        envPrefix: null,
        displayName: cp.displayName || id,
        baseUrl: String(cp.baseUrl || '').replace(/\/+$/, ''),
        apiKey: String(cp.apiKey || ''),
        models: parseModelList(cp.models),
        enabled: cp.enabled !== false,
        source: 'admin',
        hasAdminOverride: false,
      });
    }

    return Array.from(map.values());
  }

  /**
   * Build the public model catalog returned to QuestionFlow's `/api/models` & `context.agent.models()`.
   */
  async function getModelCatalog() {
    const providers = await getResolvedProviders();
    const activeProviders = providers.filter(
      (p) => p.enabled && p.apiKey && p.baseUrl && p.models.length > 0,
    );

    const models = [];
    for (const p of activeProviders) {
      for (const modelId of p.models) {
        models.push({
          providerId: p.id,
          modelId,
          displayName: `${modelId} (${p.displayName})`,
        });
      }
    }

    if (models.length === 0) {
      return {
        live: false,
        models: [
          {
            providerId: 'demo',
            modelId: 'Demo-Tutor',
            displayName: 'Demo-Tutor (未配置模型环境变量 · 本地演示)',
          },
        ],
        default: { providerId: 'demo', modelId: 'Demo-Tutor' },
        defaultBranch: { providerId: 'demo', modelId: 'Demo-Tutor' },
      };
    }

    // Resolve default trunk model:
    // 1) Admin saved defaultTrunk (if still active)
    // 2) Env DEFAULT_PROVIDER / DEFAULT_MODEL
    // 3) StepFun first model if active
    // 4) First available model
    let defaultTrunk = null;
    if (
      adminState.defaultTrunk &&
      models.some(
        (m) =>
          m.providerId === adminState.defaultTrunk.providerId &&
          m.modelId === adminState.defaultTrunk.modelId,
      )
    ) {
      defaultTrunk = adminState.defaultTrunk;
    }

    if (!defaultTrunk) {
      const envDefaultProvider = String(env.DEFAULT_PROVIDER || '').trim().toLowerCase();
      const envDefaultModel = String(env.DEFAULT_MODEL || '').trim();
      if (envDefaultProvider && envDefaultModel) {
        defaultTrunk =
          models.find(
            (m) => m.providerId === envDefaultProvider && m.modelId === envDefaultModel,
          ) || null;
      }
      if (!defaultTrunk && envDefaultModel) {
        defaultTrunk = models.find((m) => m.modelId === envDefaultModel) || null;
      }
      if (!defaultTrunk && envDefaultProvider) {
        defaultTrunk = models.find((m) => m.providerId === envDefaultProvider) || null;
      }
    }

    if (!defaultTrunk) {
      defaultTrunk = models.find((m) => m.providerId === 'stepfun') || models[0];
    }

    let defaultBranch = null;
    if (
      adminState.defaultBranch &&
      models.some(
        (m) =>
          m.providerId === adminState.defaultBranch.providerId &&
          m.modelId === adminState.defaultBranch.modelId,
      )
    ) {
      defaultBranch = adminState.defaultBranch;
    } else if (env.DEFAULT_BRANCH_MODEL) {
      const bm = String(env.DEFAULT_BRANCH_MODEL).trim();
      defaultBranch = models.find((m) => m.modelId === bm) || null;
    }

    return {
      live: true,
      models,
      default: { providerId: defaultTrunk.providerId, modelId: defaultTrunk.modelId },
      defaultBranch: defaultBranch
        ? { providerId: defaultBranch.providerId, modelId: defaultBranch.modelId }
        : { providerId: defaultTrunk.providerId, modelId: defaultTrunk.modelId },
    };
  }

  /**
   * Look up credentials for a specific `(providerId, modelId)` call.
   * @param {{ providerId?: string, modelId?: string } | undefined} selection
   */
  async function resolveTarget(selection) {
    const catalog = await getModelCatalog();
    if (!catalog.live) return null;

    const providers = await getResolvedProviders();
    const targetProviderId = selection?.providerId || catalog.default.providerId;
    let provider = providers.find((p) => p.id === targetProviderId && p.enabled && p.apiKey && p.baseUrl);
    if (!provider) {
      provider = providers.find((p) => p.id === catalog.default.providerId && p.enabled && p.apiKey && p.baseUrl);
    }
    if (!provider) return null;

    const modelId = selection?.modelId || provider.models[0] || catalog.default.modelId;
    return {
      providerId: provider.id,
      displayName: provider.displayName,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      modelId,
    };
  }

  /**
   * Safe snapshot for Admin UI (never exposes raw API keys).
   */
  async function getAdminSnapshot() {
    const [providers, catalog] = await Promise.all([getResolvedProviders(), getModelCatalog()]);
    return {
      live: catalog.live,
      defaultTrunk: catalog.default,
      defaultBranch: catalog.defaultBranch,
      providers: providers.map((p) => ({
        id: p.id,
        envPrefix: p.envPrefix,
        displayName: p.displayName,
        baseUrl: p.baseUrl,
        apiKeyMasked: maskApiKey(p.apiKey),
        hasApiKey: Boolean(p.apiKey),
        models: p.models,
        enabled: p.enabled,
        source: p.source,
        hasAdminOverride: p.hasAdminOverride,
      })),
    };
  }

  /**
   * Update an existing env provider override or create/update a runtime custom provider.
   * @param {any} input
   */
  async function upsertProvider(input) {
    await ensureLoaded();
    const id = String(input?.id || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
    if (!id) {
      const err = new Error('Provider ID 不能为空');
      // @ts-ignore
      err.code = 'INVALID_ARGUMENTS';
      throw err;
    }

    const envProviders = discoverProvidersFromEnv(env);
    const isEnvProvider = envProviders.some((p) => p.id === id);

    if (isEnvProvider) {
      const prev = adminState.overrides[id] || {};
      const next = { ...prev };
      if (typeof input.enabled === 'boolean') next.enabled = input.enabled;
      if (typeof input.displayName === 'string' && input.displayName.trim()) {
        next.displayName = input.displayName.trim();
      }
      if (typeof input.baseUrl === 'string' && input.baseUrl.trim()) {
        next.baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
      }
      if (input.models !== undefined) {
        const parsed = parseModelList(input.models);
        if (parsed.length > 0) next.models = parsed;
      }
      if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
        next.apiKey = input.apiKey.trim();
      }
      adminState.overrides[id] = next;
    } else {
      const prev = adminState.customProviders[id] || {
        id,
        displayName: id,
        baseUrl: '',
        apiKey: '',
        models: [],
        enabled: true,
      };
      const baseUrl = String(input.baseUrl ?? prev.baseUrl).trim().replace(/\/+$/, '');
      const apiKey = String(input.apiKey || prev.apiKey).trim();
      const models = input.models !== undefined ? parseModelList(input.models) : prev.models;
      if (!baseUrl || !apiKey || models.length === 0) {
        const err = new Error('自定义 Provider 需填写 Base URL、API Key 和至少一个模型名');
        // @ts-ignore
        err.code = 'INVALID_ARGUMENTS';
        throw err;
      }
      adminState.customProviders[id] = {
        id,
        displayName: String(input.displayName ?? prev.displayName).trim() || id,
        baseUrl,
        apiKey,
        models,
        enabled: typeof input.enabled === 'boolean' ? input.enabled : prev.enabled,
      };
    }

    await persist();
    return getAdminSnapshot();
  }

  /**
   * Remove a runtime custom provider or reset an env provider's admin overrides.
   * @param {string} id
   */
  async function deleteOrResetProvider(id) {
    await ensureLoaded();
    const cleanId = String(id || '').trim().toLowerCase();
    delete adminState.customProviders[cleanId];
    delete adminState.overrides[cleanId];
    await persist();
    return getAdminSnapshot();
  }

  /**
   * Set default trunk & branch models in Admin config.
   * @param {{ defaultTrunk?: { providerId: string, modelId: string } | null, defaultBranch?: { providerId: string, modelId: string } | null }} input
   */
  async function setDefaults(input) {
    await ensureLoaded();
    if ('defaultTrunk' in input) {
      adminState.defaultTrunk =
        input.defaultTrunk?.providerId && input.defaultTrunk?.modelId
          ? {
              providerId: String(input.defaultTrunk.providerId),
              modelId: String(input.defaultTrunk.modelId),
            }
          : null;
    }
    if ('defaultBranch' in input) {
      adminState.defaultBranch =
        input.defaultBranch?.providerId && input.defaultBranch?.modelId
          ? {
              providerId: String(input.defaultBranch.providerId),
              modelId: String(input.defaultBranch.modelId),
            }
          : null;
    }
    await persist();
    return getAdminSnapshot();
  }

  /**
   * Test connectivity against a provider/model using a minimal chat completion request.
   * @param {{ providerId: string, modelId?: string }} input
   */
  async function testProvider({ providerId, modelId }) {
    const target = await resolveTarget({ providerId, modelId });
    if (!target) {
      return { ok: false, error: '未找到可用的 Provider 或缺少 API Key / Base URL' };
    }
    const startedAt = Date.now();
    try {
      const res = await fetch(`${target.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
        },
        body: JSON.stringify({
          model: target.modelId,
          messages: [{ role: 'user', content: 'Reply with OK only.' }],
          max_tokens: 16,
          stream: false,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          status: res.status,
          latencyMs,
          providerId: target.providerId,
          modelId: target.modelId,
          error: `HTTP ${res.status}: ${errText.slice(0, 240)}`,
        };
      }
      const data = await res.json();
      const reply = data?.choices?.[0]?.message?.content ?? '';
      return {
        ok: true,
        status: res.status,
        latencyMs,
        providerId: target.providerId,
        modelId: target.modelId,
        reply: String(reply).trim().slice(0, 80),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        providerId: target.providerId,
        modelId: target.modelId,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    getResolvedProviders,
    getModelCatalog,
    resolveTarget,
    getAdminSnapshot,
    upsertProvider,
    deleteOrResetProvider,
    setDefaults,
    testProvider,
  };
}

/**
 * Fetch available model IDs from any OpenAI-compatible `GET /models` endpoint.
 *
 * @param {{
 *   baseUrl: string,
 *   apiKey?: string,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function fetchOpenAiCompatibleModels({ baseUrl, apiKey = '', fetchImpl = fetch }) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) {
    return { ok: false, models: [], error: '请先填写 Base URL' };
  }
  const startedAt = Date.now();
  try {
    /** @type {Record<string, string>} */
    const headers = { accept: 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const res = await fetchImpl(`${cleanBase}/models`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(12000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        error: `HTTP ${res.status}: ${errText.slice(0, 200)}`,
      };
    }
    const json = await res.json().catch(() => ({}));
    const rawItems = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : Array.isArray(json)
          ? json
          : [];
    const ids = parseModelList(
      rawItems
        .map((item) => (typeof item === 'string' ? item : item?.id || item?.name || ''))
        .filter(Boolean),
    );
    return {
      ok: true,
      status: res.status,
      latencyMs,
      models: ids,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      models: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Optionally sync an admin-saved provider into Vercel Project Environment Variables
 * when `VERCEL_TOKEN` and `VERCEL_PROJECT_ID` are configured.
 *
 * @param {{
 *   provider: { id: string, displayName?: string, baseUrl?: string, apiKey?: string, models?: string[] },
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function syncProviderToVercelEnv({ provider, env = process.env, fetchImpl = fetch }) {
  const token = String(env.VERCEL_TOKEN || '').trim();
  const projectId = String(env.VERCEL_PROJECT_ID || '').trim();
  const teamId = String(env.VERCEL_TEAM_ID || '').trim();
  if (!token || !projectId) {
    return {
      synced: false,
      configured: false,
      reason: '未配置 VERCEL_TOKEN / VERCEL_PROJECT_ID，已保存在管理员本地配置中',
    };
  }

  const prefix = String(provider.id || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_');
  if (!prefix) {
    return { synced: false, configured: true, reason: '无效的供应商 ID' };
  }

  const targetEnvs = ['production', 'preview', 'development'];
  /** @type {Array<{ key: string, value: string, type: 'encrypted' | 'plain' }>} */
  const vars = [];
  if (provider.apiKey) vars.push({ key: `${prefix}_API_KEY`, value: provider.apiKey, type: 'encrypted' });
  if (provider.baseUrl) vars.push({ key: `${prefix}_BASE_URL`, value: provider.baseUrl, type: 'plain' });
  if (Array.isArray(provider.models) && provider.models.length > 0) {
    vars.push({ key: `${prefix}_MODELS`, value: provider.models.join(','), type: 'plain' });
  }
  if (provider.displayName) {
    vars.push({ key: `${prefix}_DISPLAY_NAME`, value: provider.displayName, type: 'plain' });
  }

  const qs = new URLSearchParams({ upsert: 'true' });
  if (teamId) qs.set('teamId', teamId);
  const endpoint = `https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/env?${qs.toString()}`;

  /** @type {string[]} */
  const syncedKeys = [];
  for (const v of vars) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          key: v.key,
          value: v.value,
          type: v.type,
          target: targetEnvs,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          synced: false,
          configured: true,
          syncedKeys,
          reason: `Vercel 同步 ${v.key} 失败（HTTP ${res.status}）：${errText.slice(0, 140)}`,
        };
      }
      syncedKeys.push(v.key);
    } catch (err) {
      return {
        synced: false,
        configured: true,
        syncedKeys,
        reason: `Vercel 同步请求失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return {
    synced: true,
    configured: true,
    syncedKeys,
  };
}

/**
 * Test connectivity against any OpenAI-compatible `/chat/completions` endpoint.
 *
 * @param {{
 *   baseUrl: string,
 *   apiKey: string,
 *   modelId: string,
 *   providerId?: string,
 *   fetchImpl?: typeof fetch,
 * }} params
 */
export async function testOpenAiCompatibleEndpoint({
  baseUrl,
  apiKey,
  modelId,
  providerId = 'custom',
  fetchImpl = fetch,
}) {
  const startedAt = Date.now();
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        max_tokens: 16,
        stream: false,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const recovery = describeTokenDanceRecovery(res.headers.get('tokendance-recovery-action'));
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        latencyMs,
        providerId,
        modelId,
        code: recovery?.code || `HTTP_${res.status}`,
        error: recovery?.message || `HTTP ${res.status}: ${errText.slice(0, 240)}`,
      };
    }
    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content ?? '';
    return {
      ok: true,
      status: res.status,
      latencyMs,
      providerId,
      modelId,
      reply: String(reply).trim().slice(0, 80),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      providerId,
      modelId,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Stream a chat completion from any OpenAI-compatible `/chat/completions` endpoint.
 *
 * @param {{
 *   baseUrl: string,
 *   apiKey: string,
 *   modelId: string,
 *   messages: Array<{ role: 'system' | 'user' | 'assistant', content: string | Array<any> }>,
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 *   onDelta: (text: string) => void
 * }} params
 */
export async function streamOpenAiCompatible({
  baseUrl,
  apiKey,
  modelId,
  messages,
  signal,
  fetchImpl = fetch,
  onDelta,
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      messages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    const recoveryAction = res.headers.get('tokendance-recovery-action');
    const recovery = describeTokenDanceRecovery(recoveryAction);
    const errBody = await res.text().catch(() => '');
    const err = new Error(
      recovery?.message ||
        `模型接口返回 HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 240)}` : ''}`,
    );
    // @ts-ignore
    err.status = res.status;
    if (recovery) {
      // @ts-ignore
      err.code = recovery.code;
      // @ts-ignore
      err.recoveryAction = recoveryAction;
    }
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload);
        const piece = parsed.choices?.[0]?.delta?.content;
        if (typeof piece === 'string' && piece) {
          full += piece;
          onDelta(piece);
        }
      } catch {
        // Ignore non-JSON keepalive frames
      }
    }
  }

  return full;
}
