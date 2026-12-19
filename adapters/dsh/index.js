// @ts-check
/**
 * dsh-question-flow — Real DSH Cordis Host Adapter.
 *
 * Verified against local DSH host contracts (`llm`, `sessions`, `webServer`, optional `agentDefaultModel` / `modelDirectory`):
 * - Declares `export const inject = ['llm', 'sessions', 'webServer']` (Cordis throws without explicit inject).
 * - Adapts DSH `ctx.llm.stream` (with `resolveCallConfig` / `prepareCall` when present) into QuestionFlow's `agent` contract.
 * - Registers same-origin route prefix `/dsh-question-flow` via `ctx.webServer.register({ kind: 'prefix', path, handler })`
 *   (never under `/api`), proxying HTTP & SSE cleanly to the internal loopback `miniapp/node/server.mjs` runtime.
 * - Persists boards exclusively inside `~/.dsh/dsh-question-flow/`.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../../miniapp/node/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..');

export const name = 'dsh-question-flow';
export const inject = ['llm', 'sessions', 'webServer'];
export const ROUTE_PREFIX = '/dsh-question-flow';

/** @param {number} preferred */
function getFreePort(preferred = 0) {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.listen(preferred, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
    srv.on('error', () => {
      if (preferred !== 0) {
        getFreePort(0).then(resolvePort, rejectPort);
      } else {
        rejectPort(new Error('Failed to bind local loopback port'));
      }
    });
  });
}

/**
 * Adapt DSH `ctx.llm` + `ctx.sessions` + optional `modelDirectory` / `agentDefaultModel`
 * into the `agent` interface expected by `miniapp/node/server.mjs`.
 * @param {any} ctx
 */
function createDshAgentBridge(ctx) {
  /** @type {Map<string, Array<{ role: 'user' | 'assistant', content: Array<{ type: 'text', text: string }> }>>} */
  const histories = new Map();

  const getDefaultSelection = () => {
    const defSvc = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : ctx.agentDefaultModel;
    const cur = defSvc?.currentSelection?.();
    if (cur && cur.provider && cur.model) {
      return { providerId: cur.provider, modelId: cur.model };
    }
    return {
      providerId: process.env.DSH_DEFAULT_PROVIDER || 'deepseek',
      modelId: process.env.DSH_DEFAULT_MODEL || process.env.OPENAI_MODEL || 'deepseek-chat',
    };
  };

  return {
    async models() {
      const def = getDefaultSelection();
      const dirSvc = typeof ctx.get === 'function' ? ctx.get('modelDirectory') : ctx.modelDirectory;
      /** @type {Array<{ providerId: string, modelId: string, displayName: string }>} */
      const models = [];

      if (dirSvc && typeof dirSvc.listProviders === 'function' && typeof dirSvc.listModels === 'function') {
        try {
          const providers = dirSvc.listProviders() || [];
          for (const p of providers) {
            const list = (await dirSvc.listModels(p.id)) || [];
            for (const m of list) {
              models.push({
                providerId: p.id,
                modelId: m.id,
                displayName: m.name || m.id,
              });
            }
          }
        } catch (err) {
          ctx.logger?.warn?.(`[dsh-question-flow] listModels failed: ${String(err?.message || err)}`);
        }
      }

      if (models.length === 0) {
        models.push({
          providerId: def.providerId,
          modelId: def.modelId,
          displayName: `${def.modelId} (DSH Default)`,
        });
      }
      return { models, default: def };
    },

    async list() {
      return { agents: [{ name: 'primary', displayName: 'QuestionFlow', primary: true }] };
    },
    async agents() {
      return { agents: [{ name: 'primary', displayName: 'QuestionFlow', primary: true }] };
    },

    async create() {
      const id = `dsh_qf_${randomUUID().slice(0, 10)}`;
      try {
        const sess = ctx.sessions?.create?.(id, { meta: { createdAt: Date.now() } });
        histories.set(sess?.id || id, []);
        return { sessionId: sess?.id || id };
      } catch {
        histories.set(id, []);
        return { sessionId: id };
      }
    },

    async reply() {},
    async answer() {
      return { sessionId: 'dsh_qf_noop', status: 'finished', text: '' };
    },

    async run(input, options = {}) {
      const def = getDefaultSelection();
      const chosen = input.model || def;
      const sessionId = input.sessionId || `dsh_qf_${randomUUID().slice(0, 10)}`;
      const turnId = `turn_${randomUUID().slice(0, 8)}`;

      if (!histories.has(sessionId)) histories.set(sessionId, []);
      const messages = histories.get(sessionId);
      messages.push({ role: 'user', content: [{ type: 'text', text: input.text }] });

      options.onEvent?.({ type: 'turn.started', sessionId, turnId, model: chosen });

      let callConfig = {
        provider: chosen.providerId,
        model: chosen.modelId,
      };

      // Per verified DSH contract: materialize via `resolveCallConfig` before `prepareCall`
      if (typeof ctx.llm.resolveCallConfig === 'function') {
        callConfig = await ctx.llm.resolveCallConfig(callConfig, options.signal);
      }

      const reqOpts = {
        ...callConfig,
        messages,
        signal: options.signal,
        sessionId,
      };

      let iterable;
      if (typeof ctx.llm.prepareCall === 'function') {
        const prepared = await ctx.llm.prepareCall(callConfig, options.signal);
        iterable = prepared.stream(reqOpts);
      } else {
        iterable = ctx.llm.stream(reqOpts);
      }

      let fullText = '';
      let finalStatus = 'finished';

      for await (const chunk of iterable) {
        if (options.signal?.aborted) {
          finalStatus = 'aborted';
          break;
        }
        if (chunk.type === 'text-delta' && chunk.text) {
          fullText += chunk.text;
          options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: chunk.text });
        } else if (chunk.type === 'finish') {
          if (chunk.reason?.kind === 'aborted') finalStatus = 'aborted';
          else if (chunk.reason?.kind === 'error') {
            throw new Error(chunk.reason.failure?.message || 'DSH LLM stream error');
          }
        }
      }

      messages.push({ role: 'assistant', content: [{ type: 'text', text: fullText }] });
      options.onEvent?.({
        type: 'turn.finished',
        sessionId,
        turnId,
        status: finalStatus,
        text: fullText,
      });
      return { sessionId, turnId, model: chosen, status: finalStatus, text: fullText };
    },
  };
}

/**
 * Forward same-origin `/dsh-question-flow/*` requests from DSH `webServer`
 * to the internal loopback QuestionFlow Node server (preserving SSE streaming).
 * @param {number} port
 * @param {any} req
 * @param {any} res
 */
function proxyToLoopback(port, req, res) {
  const rawUrl = req.url || '/';
  const subPath = rawUrl.startsWith(ROUTE_PREFIX)
    ? rawUrl.slice(ROUTE_PREFIX.length) || '/board'
    : rawUrl;

  const isHtmlBoard = subPath === '/' || subPath === '/board' || subPath.startsWith('/board?');

  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: subPath,
      method: req.method || 'GET',
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    },
    (upRes) => {
      if (isHtmlBoard && (upRes.headers['content-type'] || '').includes('text/html')) {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          // Rewrite relative asset/API paths so same-origin `/dsh-question-flow/` works cleanly inside DSH iframe
          const html = Buffer.concat(chunks)
            .toString('utf8')
            .replace('<head>', `<head>\n    <base href="${ROUTE_PREFIX}/" />`)
            .replace(/fetch\('\/api\//g, `fetch('${ROUTE_PREFIX}/api/`)
            .replace(/fetch\(`\/api\//g, `fetch(\`${ROUTE_PREFIX}/api/`)
            .replace(/new EventSource\(`\/api\//g, `new EventSource(\`${ROUTE_PREFIX}/api/`);
          res.writeHead(upRes.statusCode || 200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(html);
        });
        return;
      }

      if (subPath.startsWith('/app.mjs') || subPath.startsWith('/styles.css')) {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          let text = Buffer.concat(chunks).toString('utf8');
          if (subPath.startsWith('/app.mjs')) {
            text = text
              .replace(/fetch\(`\/api\//g, `fetch(\`${ROUTE_PREFIX}/api/`)
              .replace(/apiFetch\(`\/api\//g, `apiFetch(\`${ROUTE_PREFIX}/api/`)
              .replace(/apiFetch\('\/api\//g, `apiFetch('${ROUTE_PREFIX}/api/`)
              .replace(/new EventSource\(`\/api\//g, `new EventSource(\`${ROUTE_PREFIX}/api/`);
          }
          res.writeHead(upRes.statusCode || 200, {
            'content-type': upRes.headers['content-type'] || 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(text);
        });
        return;
      }

      res.writeHead(upRes.statusCode || 200, upRes.headers);
      upRes.pipe(res);
    },
  );

  upstream.on('error', (err) => {
    try {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'qf_upstream_error', message: err.message }));
    } catch {}
  });

  if (typeof req.pipe === 'function') {
    req.pipe(upstream);
  } else {
    req.on('data', (chunk) => upstream.write(chunk));
    req.on('end', () => upstream.end());
  }
}

/**
 * Real Cordis plugin entry for DSH.
 * @param {any} ctx
 * @param {{ dataDir?: string, port?: number }} [config]
 */
export async function apply(ctx, config = {}) {
  const port = await getFreePort(Number(config.port || 0));
  const dataDir =
    config.dataDir || process.env.QF_DSH_DATA_DIR || join(homedir(), '.dsh', 'dsh-question-flow');
  const abortController = new AbortController();

  const lifecycle = await start({
    pluginId: 'dsh-question-flow',
    pluginRoot: repoRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: abortController.signal,
    logger: {
      debug: (m, f) => ctx.logger?.debug?.(`[dsh-question-flow] ${m}`, f),
      info: (m, f) => ctx.logger?.info?.(`[dsh-question-flow] ${m}`, f),
      warn: (m, f) => ctx.logger?.warn?.(`[dsh-question-flow] ${m}`, f),
      error: (m, f) => ctx.logger?.error?.(`[dsh-question-flow] ${m}`, f),
    },
    capabilities: { has: () => true },
    connector: { list: async () => ({ tools: [], partial: false }), call: async () => ({}) },
    hostConnector: { list: async () => ({ tools: [], partial: false }), call: async () => ({}) },
    tool: { list: async () => ({ tools: [], partial: false }), call: async () => ({}), request: async () => ({}) },
    session: { list: async () => ({ sessions: [] }), get: async () => { throw new Error('N/A'); }, observe: async () => {} },
    agent: createDshAgentBridge(ctx),
  });

  const unregisterRoute = ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: (req, res) => proxyToLoopback(port, req, res),
  });

  ctx.logger?.info?.(`[dsh-question-flow] mounted same-origin at ${ROUTE_PREFIX}/board (loopback:${port})`);

  const dispose = async () => {
    try {
      unregisterRoute?.();
    } catch {}
    abortController.abort();
    await lifecycle?.dispose?.();
  };

  if (typeof ctx.on === 'function') {
    ctx.on('dispose', dispose);
  }
  return { route: `${ROUTE_PREFIX}/board`, dispose };
}
