// @ts-check
/**
 * Deployable Multi-Provider Web Server & Admin Console for QuestionFlow.
 *
 * - Auto-discovers `<PREFIX>_API_KEY` providers (StepFun, DeepSeek, GLM, OpenAI, etc.)
 *   from `.env` / process.env, defaulting to StepFun when configured.
 * - Keeps `miniapp/node/server.mjs` 100% untouched for MiniMax Code Mini App compatibility.
 * - Exposes:
 *     - `/board`, `/`, `/share/:code`, `/api/*`  -> proxied to QuestionFlow core (with SSE support)
 *     - `/admin`, `/admin/api/*`                 -> Provider & Default Model Management Console
 *     - `/healthz`                               -> Health check for Docker / Render / HF Spaces
 */

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start as startMiniApp } from '../miniapp/node/server.mjs';
import {
  createProviderRegistry,
  loadDotEnvFile,
  streamOpenAiCompatible,
} from './provider-registry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(__dirname, '..');

/**
 * Find an available ephemeral loopback port for the internal QuestionFlow server.
 * @returns {Promise<number>}
 */
function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function buildDemoReply(promptText) {
  if (promptText.includes('浓缩提炼为 3～5 条高信息密度的「已澄清认知要点」')) {
    return [
      '- **栈帧生命周期**：每次未返回的子调用压入独立栈帧，返回时按 LIFO O(1) 释放。',
      '- **数值终止边界**：浮点数存在舍入误差，递归出口应使用区间阈值而非精确判等。',
      '- **工程防爆栈方向**：深度不可控时改写为堆内存上的显式栈循环。',
    ].join('\n');
  }

  const hasMergedNotes = promptText.includes('<merged_branch_notes');
  const isBranch =
    promptText.includes('【当前小节点追问】') || promptText.includes('请针对这个追问简明扼要地解答');
  const anchorMatch = promptText.match(/锚定考点[」】：:\s]*「?([^」\n]+)」?/);
  const anchor = anchorMatch ? anchorMatch[1].trim() : '';

  if (isBranch) {
    const topic = anchor || '这个局部细节';
    return [
      `针对 **${topic}**，核心机制可以这样拆解：`,
      '',
      `1. **本质作用**：它在当前上下文中充当 <kp>状态隔离边界</kp>，确保每一层执行互不踩踏数据；`,
      `2. **常见盲区**：容易混淆它的 <kp>触发时机</kp> 与内存开销；`,
      `3. **快速自检**：确认每一步都在向 <kp>收敛阈值</kp> 单调逼近。`,
    ].join('\n');
  }

  if (hasMergedNotes) {
    return [
      '结合你刚才在旁路分支中圈选并澄清的前置知识点，我们把主线推进到**工程级落地**：',
      '',
      '- **第一步**：在堆内存中用数组模拟 <kp>显式工作栈</kp>，封装参数与阶段状态；',
      '- **第二步**：用主循环替代自调用，命中 <kp>安全收敛区间</kp> 时直接汇总结果；',
      '- **第三步**：加入 <kp>迭代深度熔断</kp> 与进度观测。',
    ].join('\n');
  }

  return [
    '下面我们沿着主线系统梳理这个主题的核心脉络（当前未配置模型 API Key，处于本地演示模式）：',
    '',
    '1. **核心定义**：理解机制首先要抓住 <kp>不变量约束</kp> 与状态流转规则；',
    '2. **运行代价**：重点关注 <kp>临界复杂度</kp> 与极端输入下的退化行为；',
    '3. **工程落地**：配合 <kp>边界防御策略</kp> 与可观测指标保证鲁棒性。',
    '',
    '> 提示：配置 `STEPFUN_API_KEY`（或任意 `<NAME>_API_KEY`）环境变量，或在 `/admin` 后台添加模型后即可切换为真实对话模型。',
  ].join('\n');
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Payload too large');
        // @ts-ignore
        err.code = 'PAYLOAD_TOO_LARGE';
        req.destroy(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolveBody({});
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('Malformed JSON');
        // @ts-ignore
        err.code = 'INVALID_ARGUMENTS';
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function isLoopbackAddress(remoteAddress) {
  const addr = String(remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function checkAdminAuth(req, adminToken) {
  if (!adminToken) {
    if (isLoopbackAddress(req.socket?.remoteAddress)) {
      return { ok: true, mode: 'local-open' };
    }
    return {
      ok: false,
      status: 403,
      error: 'ADMIN_TOKEN_REQUIRED',
      message: '公网访问后台管理必须先配置环境变量 ADMIN_TOKEN。',
    };
  }
  const auth = String(req.headers.authorization || '');
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!provided) {
    return {
      ok: false,
      status: 401,
      error: 'UNAUTHORIZED',
      message: '请输入后台管理口令（ADMIN_TOKEN）。',
    };
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(adminToken, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return {
      ok: false,
      status: 401,
      error: 'UNAUTHORIZED',
      message: '后台管理口令不正确。',
    };
  }
  return { ok: true, mode: 'token' };
}

/**
 * Start the QuestionFlow Web Server (can also be imported in tests).
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   dataDir?: string,
 *   env?: Record<string, string | undefined>,
 *   loadEnvFiles?: boolean,
 * }} [opts]
 */
export async function startWebServer(opts = {}) {
  const env = opts.env || process.env;
  if (opts.loadEnvFiles !== false) {
    loadDotEnvFile(join(pluginRoot, '.env.local'), env);
    loadDotEnvFile(join(pluginRoot, '.env'), env);
  }

  const host = opts.host || env.HOST || '0.0.0.0';
  const port = Number(opts.port ?? env.PORT ?? 4320);
  const dataDir =
    opts.dataDir || env.QUESTIONFLOW_DATA_DIR || join(tmpdir(), 'questionflow-web-data');
  const adminToken = String(env.ADMIN_TOKEN || '').trim();

  const registry = createProviderRegistry({ dataDir, env });
  /** @type {Map<string, Array<{ role: 'user' | 'assistant', content: string }>>} */
  const memorySessions = new Map();
  const abortRoot = new AbortController();
  const internalPort = await findFreePort();

  /** @type {any} */
  const miniAppContext = {
    pluginId: 'question-flow',
    pluginRoot,
    dataDir,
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
      models: async () => {
        const catalog = await registry.getModelCatalog();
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
        const sessionId = input.sessionId || `sess_${randomUUID().slice(0, 10)}`;
        const turnId = `turn_${randomUUID().slice(0, 8)}`;
        const target = await registry.resolveTarget(input.model);
        const chosenModel = target
          ? { providerId: target.providerId, modelId: target.modelId }
          : { providerId: 'demo', modelId: 'Demo-Tutor' };

        if (!memorySessions.has(sessionId)) {
          memorySessions.set(sessionId, []);
        }
        const history = memorySessions.get(sessionId) || [];
        history.push({ role: 'user', content: input.text });

        options.onEvent?.({
          type: 'turn.started',
          sessionId,
          turnId,
          model: chosenModel,
        });

        if (target) {
          const text = await streamOpenAiCompatible({
            baseUrl: target.baseUrl,
            apiKey: target.apiKey,
            modelId: target.modelId,
            messages: history,
            signal: options.signal,
            onDelta: (delta) => {
              options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: delta });
            },
          });
          history.push({ role: 'assistant', content: text });
          options.onEvent?.({ type: 'turn.finished', sessionId, turnId, status: 'finished', text });
          return { sessionId, turnId, model: chosenModel, status: 'finished', text };
        }

        // Fallback Demo Tutor when no provider API key is configured
        const fullReply = buildDemoReply(input.text);
        const chunks = fullReply.match(/.{1,4}/gs) || [fullReply];
        let built = '';
        for (const piece of chunks) {
          if (options.signal?.aborted) {
            return { sessionId, turnId, model: chosenModel, status: 'aborted', text: built };
          }
          await new Promise((r) => setTimeout(r, 14));
          built += piece;
          options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: piece });
        }
        history.push({ role: 'assistant', content: fullReply });
        options.onEvent?.({
          type: 'turn.finished',
          sessionId,
          turnId,
          status: 'finished',
          text: fullReply,
        });
        return { sessionId, turnId, model: chosenModel, status: 'finished', text: fullReply };
      },
    },
  };

  const miniAppLifecycle = await startMiniApp(miniAppContext);

  const gateway = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://questionflow.local');
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    try {
      // 1. Health endpoint
      if (method === 'GET' && pathname === '/healthz') {
        const catalog = await registry.getModelCatalog();
        sendJson(res, 200, {
          ok: true,
          live: catalog.live,
          modelCount: catalog.models.length,
          defaultModel: catalog.default,
        });
        return;
      }

      // 2. Admin UI page
      if (method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
        const html = await readFile(join(__dirname, 'admin-ui.html'), 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(html);
        return;
      }

      // 3. Admin APIs (`/admin/api/*`)
      if (pathname.startsWith('/admin/api/')) {
        const auth = checkAdminAuth(req, adminToken);
        if (!auth.ok) {
          sendJson(res, auth.status || 401, { error: auth.error, message: auth.message });
          return;
        }

        if (method === 'GET' && pathname === '/admin/api/providers') {
          const snapshot = await registry.getAdminSnapshot();
          sendJson(res, 200, { ...snapshot, authMode: auth.mode });
          return;
        }

        if (method === 'POST' && pathname === '/admin/api/providers') {
          const body = await readJsonBody(req);
          const snapshot = await registry.upsertProvider(body);
          sendJson(res, 200, snapshot);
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

      // 4. Reverse proxy all other routes (including SSE `/api/events`) to QuestionFlow core
      const proxyReq = httpRequest(
        {
          hostname: '127.0.0.1',
          port: internalPort,
          path: req.url ?? '/',
          method,
          headers: { ...req.headers, host: `127.0.0.1:${internalPort}` },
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

      req.pipe(proxyReq);
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error ? String(error.code) : 'INTERNAL_ERROR';
      const status = code === 'INVALID_ARGUMENTS' ? 400 : code === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      sendJson(res, status, {
        error: code,
        message: error instanceof Error ? error.message : 'Server error',
      });
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    gateway.once('error', rejectListen);
    gateway.listen(port, host, () => {
      gateway.off('error', rejectListen);
      resolveListen(undefined);
    });
  });

  const addr = gateway.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  const dispose = async () => {
    abortRoot.abort();
    await new Promise((r) => gateway.close(() => r(undefined)));
    await miniAppLifecycle?.dispose?.();
  };

  return { host, port: actualPort, registry, dispose };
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
