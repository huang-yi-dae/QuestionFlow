// @ts-check
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createAttachmentStore, formatAttachmentsTextBlock } from './attachments.mjs';
import { compileTurnPlan } from './context-compiler.mjs';
import { createShareStore } from './share.mjs';
import { assertSafeId, createBoardStore } from './store.mjs';
import { createTurnRunner, sanitizeModelSelection } from './turn-runner.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
};

const STATIC_CLIENT_ALLOWLIST = new Set([
  'index.html',
  'share.html',
  'styles.css',
  'app.mjs',
  'share-view.mjs',
  'kp-parser.mjs',
  'intelligent-ui.mjs',
  'markdown-export.mjs',
  'study-tools.mjs',
  'onboarding.mjs',
  'web-account-ui.mjs',
  'canvas-layout-lasso.mjs',
]);

/**
 * In-memory static asset cache with mtime validation, Weak ETag (304), and gzip compression.
 * Dramatically reduces first-load latency while immediately picking up local file edits.
 */
function createStaticAssetResponder() {
  /** @type {Map<string, { mtimeMs: number, size: number, etag: string, raw: Buffer, gz: Buffer | null }>} */
  const cache = new Map();

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} filePath
   * @param {string} contentType
   * @param {{ cacheControl?: string, compressible?: boolean }} [opts]
   */
  async function serve(req, res, filePath, contentType, opts = {}) {
    const st = await stat(filePath);
    let entry = cache.get(filePath);
    if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
      const raw = await readFile(filePath);
      const etag = `W/"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
      const gz = opts.compressible !== false && raw.length >= 1024 ? gzipSync(raw, { level: 6 }) : null;
      entry = { mtimeMs: st.mtimeMs, size: st.size, etag, raw, gz };
      cache.set(filePath, entry);
    }

    const baseHeaders = {
      'content-type': contentType,
      'cache-control': opts.cacheControl || 'no-cache',
      etag: entry.etag,
      vary: 'Accept-Encoding',
    };

    if (String(req.headers['if-none-match'] || '').trim() === entry.etag) {
      res.writeHead(304, baseHeaders);
      res.end();
      return;
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (entry.gz && /\bgzip\b/i.test(acceptEnc)) {
      res.writeHead(200, {
        ...baseHeaders,
        'content-encoding': 'gzip',
        'content-length': String(entry.gz.length),
      });
      res.end(entry.gz);
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      'content-length': String(entry.raw.length),
    });
    res.end(entry.raw);
  }

  return { serve };
}

/**
 * Read bounded JSON request body safely.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<any>}
 */
function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Request payload too large');
        // @ts-ignore
        err.code = 'PAYLOAD_TOO_LARGE';
        req.destroy(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const err = new Error('Malformed JSON body');
        // @ts-ignore
        err.code = 'INVALID_ARGUMENTS';
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

/**
 * Send JSON HTTP response.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {any} payload
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

/**
 * Collect all descendant branch IDs of a deleted node.
 * @param {any[]} nodes
 * @param {string} rootNodeId
 * @returns {Set<string>}
 */
function collectSubtreeIds(nodes, rootNodeId) {
  const toDelete = new Set([rootNodeId]);
  let added = true;
  while (added) {
    added = false;
    for (const n of nodes) {
      if (n.parentId && toDelete.has(n.parentId) && !toDelete.has(n.id)) {
        toDelete.add(n.id);
        added = true;
      }
      if (n.trunkRootId && toDelete.has(n.trunkRootId) && !toDelete.has(n.id)) {
        toDelete.add(n.id);
        added = true;
      }
    }
  }
  return toDelete;
}

/**
 * Mini App Node Runtime Entry (`runtime.entry` in `miniapp/miniapp.json`).
 * Follows `node-entry.mjs`, `runtime-api.md`, and `security-and-state.md`.
 *
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const staticAssets = createStaticAssetResponder();
  const externalStorage = /** @type {any} */ (context).storage || null;
  const awaitTurnCompletion = Boolean(/** @type {any} */ (context).awaitTurnCompletion);
  const defaultStore = createBoardStore(context.dataDir, {
    storage: externalStorage,
    storagePrefix: 'boards/default',
  });
  const shareStore = createShareStore(context.dataDir, {
    storage: externalStorage,
  });
  /** @type {string | null} */
  const bridgeSecret =
    typeof (/** @type {any} */ (context).internalBridgeSecret) === 'string' &&
    /** @type {any} */ (context).internalBridgeSecret.length > 0
      ? String(/** @type {any} */ (context).internalBridgeSecret)
      : null;

  /** @type {Map<string, ReturnType<typeof createBoardStore>>} */
  const scopedStores = new Map();
  const defaultAttachmentStore = createAttachmentStore(context.dataDir);
  /** @type {Map<string, ReturnType<typeof createAttachmentStore>>} */
  const scopedAttachmentStores = new Map();

  /** @param {string | null | undefined} actorId */
  function resolveAttachmentStore(actorId) {
    if (!actorId) return defaultAttachmentStore;
    if (actorId === 'guest') return null;
    assertSafeId(actorId, 'actorId');
    let attStore = scopedAttachmentStores.get(actorId);
    if (!attStore) {
      attStore = createAttachmentStore(join(context.dataDir, 'users', actorId));
      scopedAttachmentStores.set(actorId, attStore);
    }
    return attStore;
  }

  /** @param {string | null | undefined} actorId */
  function resolveStore(actorId) {
    if (!actorId) return defaultStore;
    if (actorId === 'guest') {
      let guestStore = scopedStores.get('guest');
      if (!guestStore) {
        guestStore = createBoardStore(join(context.dataDir, 'guest-preview'));
        scopedStores.set('guest', guestStore);
      }
      return guestStore;
    }
    assertSafeId(actorId, 'actorId');
    let userStore = scopedStores.get(actorId);
    if (!userStore) {
      userStore = createBoardStore(join(context.dataDir, 'users', actorId), {
        storage: externalStorage,
        storagePrefix: `boards/${actorId}`,
      });
      scopedStores.set(actorId, userStore);
    }
    return userStore;
  }

  /**
   * Resolve trusted actor injected by Web Gateway (`scripts/web-server.mjs`).
   * Completely inactive in MiniMax Code Host (`bridgeSecret === null`).
   * @param {import('node:http').IncomingMessage} req
   * @returns {{ actorId: string | null, isGuest: boolean }}
   */
  function resolveRequestActor(req) {
    if (!bridgeSecret) return { actorId: null, isGuest: false };
    const provided = String(req.headers['x-qf-bridge-secret'] || '');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(bridgeSecret, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { actorId: null, isGuest: false };
    }
    const rawActor = String(req.headers['x-qf-actor-id'] || '').trim();
    if (!rawActor || rawActor === 'guest') {
      return { actorId: 'guest', isGuest: true };
    }
    assertSafeId(rawActor, 'actorId');
    return { actorId: rawActor, isGuest: false };
  }
  let pluginVersion = '0.2.0';
  try {
    const manifestRaw = await readFile(
      join(context.pluginRoot, '.minimax-plugin', 'plugin.json'),
      'utf8',
    );
    const parsedManifest = JSON.parse(manifestRaw);
    if (typeof parsedManifest.version === 'string' && parsedManifest.version) {
      pluginVersion = parsedManifest.version;
    }
  } catch {}

  /** @type {Set<{ res: import('node:http').ServerResponse, boardId: string | null, actorId: string | null }>} */
  const sseClients = new Set();
  /** @type {Set<import('node:net').Socket>} */
  const openSockets = new Set();

  /**
   * Broadcast real-time update to open pages watching `boardId` (scoped by `actorId` in Web mode).
   * @param {string} boardId
   * @param {any} payload
   * @param {string | null} [actorId]
   */
  function broadcast(boardId, payload, actorId = null) {
    const frame = `data: ${JSON.stringify({ boardId, ...payload })}\n\n`;
    for (const client of sseClients) {
      if (actorId && client.actorId !== actorId) continue;
      if (!client.boardId || client.boardId === boardId) {
        try {
          client.res.write(frame);
        } catch {
          sseClients.delete(client);
        }
      }
    }
  }

  const turnRunner = createTurnRunner({ context, store: defaultStore, resolveStore, broadcast });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = request.method ?? 'GET';

    // Reserved Host namespace (`/ __mavis/`): never intercept (`runtime-api.md`)
    if (pathname.startsWith('/__mavis/')) {
      sendJson(response, 404, { error: 'reserved_host_prefix' });
      return;
    }

    try {
      // 1. Static Client Surface (`/board`, `/`, `/icon.png`, and whitelisted ESM/CSS assets)
      if (method === 'GET' && (pathname === '/' || pathname === '/board' || pathname.startsWith('/board/'))) {
        await staticAssets.serve(request, response, join(clientDir, 'index.html'), 'text/html; charset=utf-8');
        return;
      }

      // 1b. Public Case Reader — canonical `/s/<code>`, long alias `/share/<code>` (web gateway contract)
      //     The page reads the code from the URL, so both prefixes serve the same shell.
      if (
        method === 'GET' &&
        (pathname === '/s' ||
          pathname.startsWith('/s/') ||
          pathname === '/share' ||
          pathname.startsWith('/share/'))
      ) {
        await staticAssets.serve(request, response, join(clientDir, 'share.html'), 'text/html; charset=utf-8');
        return;
      }

      if (method === 'GET' && (pathname === '/icon.png' || pathname === '/favicon.ico')) {
        await staticAssets.serve(request, response, join(context.pluginRoot, 'icon.png'), 'image/png', {
          cacheControl: 'max-age=300',
          compressible: false,
        });
        return;
      }

      if (method === 'GET' && pathname === '/icon.svg') {
        await staticAssets.serve(request, response, join(context.pluginRoot, 'icon.svg'), 'image/svg+xml; charset=utf-8', {
          cacheControl: 'max-age=300',
        });
        return;
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const cleanName = normalize(pathname.replace(/^\/+/, '')).replace(/\\/g, '/');
        if (STATIC_CLIENT_ALLOWLIST.has(cleanName)) {
          const mime = MIME_TYPES[extname(cleanName)] || 'application/octet-stream';
          await staticAssets.serve(request, response, join(clientDir, cleanName), mime, {
            compressible: extname(cleanName) !== '.png',
          });
          return;
        }
      }

      // 2. Runtime Capability Probe (`/api/runtime`) & SSE Stream (`/api/events?boardId=...`)
      if (method === 'GET' && pathname === '/api/runtime') {
        sendJson(response, 200, {
          mode: 'host',
          authRequired: false,
          quotaEnabled: false,
          customApiEnabled: false,
          tokendanceEnabled: false,
        });
        return;
      }

      const actor = resolveRequestActor(request);
      const store = resolveStore(actor.actorId);
      const ownerId = actor.actorId && !actor.isGuest ? actor.actorId : null;
      const requireSignedIn = () => {
        if (actor.isGuest) {
          sendJson(response, 401, {
            error: 'AUTH_REQUIRED',
            message: '请先登录或注册账号后再操作（新账号赠送 20 次免费对话）。',
          });
          return false;
        }
        return true;
      };

      if (method === 'GET' && pathname === '/api/events') {
        const boardId = url.searchParams.get('boardId') || null;
        if (boardId) assertSafeId(boardId, 'boardId');
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        response.write(`data: ${JSON.stringify({ type: 'connected', boardId })}\n\n`);
        const entry = { res: response, boardId, actorId: actor.actorId };
        sseClients.add(entry);
        request.on('close', () => {
          sseClients.delete(entry);
        });
        return;
      }

      // 3. Bootstrap & Model Catalog (`/api/bootstrap`, `/api/models`)
      if (method === 'GET' && pathname === '/api/bootstrap') {
        const [modelInfo, boardList, activeBoard] = await Promise.all([
          turnRunner.listModels(ownerId ? { actorId: ownerId } : undefined),
          store.listBoards(),
          store.getActiveOrFirstBoard(),
        ]);
        sendJson(response, 200, {
          models: modelInfo,
          boards: boardList.boards,
          activeBoard,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/models') {
        const modelInfo = await turnRunner.listModels(ownerId ? { actorId: ownerId } : undefined);
        sendJson(response, 200, modelInfo);
        return;
      }

      // 3b. Multimodal & Document Attachments (`/api/attachments`, `/api/attachments/:attId`)
      if (pathname === '/api/attachments' && method === 'POST') {
        if (!requireSignedIn()) return;
        const attStore = resolveAttachmentStore(ownerId);
        if (!attStore) {
          sendJson(response, 401, { error: 'AUTH_REQUIRED', message: '请先登录账号后再上传附件。' });
          return;
        }
        const body = await readJsonBody(request, 22 * 1024 * 1024);
        const attachment = await attStore.saveBase64({
          name: String(body.name || ''),
          mimeType: String(body.mimeType || ''),
          dataBase64: String(body.dataBase64 || ''),
        });
        sendJson(response, 201, { attachment });
        return;
      }

      const attMatch = pathname.match(/^\/api\/attachments\/(att_[a-zA-Z0-9_-]{6,40})$/);
      if (attMatch && method === 'GET') {
        if (!requireSignedIn()) return;
        const attStore = resolveAttachmentStore(ownerId);
        const found = attStore ? await attStore.getAttachment(attMatch[1]) : null;
        if (!found) {
          sendJson(response, 404, { error: 'attachment_not_found' });
          return;
        }
        const bytes = await found.readBuffer();
        response.writeHead(200, {
          'content-type': found.meta.mimeType || 'application/octet-stream',
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, max-age=3600',
        });
        response.end(bytes);
        return;
      }

      // 4. Board CRUD (`/api/boards`, `/api/boards/:id`)
      if (pathname === '/api/boards' && method === 'GET') {
        const listing = await store.listBoards();
        sendJson(response, 200, listing);
        return;
      }

      if (pathname === '/api/boards' && method === 'POST') {
        if (!requireSignedIn()) return;
        const body = await readJsonBody(request);
        const board = await store.createBoard({
          title: body.title,
          template: body.template === 'starter' ? 'starter' : 'blank',
          trunkDirection: body.trunkDirection,
          theme: body.theme,
          viewMode: body.viewMode,
          trunkModel: sanitizeModelSelection(body.trunkModel) ?? null,
          branchModel: sanitizeModelSelection(body.branchModel) ?? null,
        });
        const listing = await store.listBoards();
        sendJson(response, 201, { board, boards: listing.boards });
        return;
      }

      if (pathname === '/api/boards/import' && method === 'POST') {
        if (!requireSignedIn()) return;
        const body = await readJsonBody(request, 2 * 1024 * 1024);
        const src = body?.board && typeof body.board === 'object' ? body.board : body;
        if (!src || typeof src !== 'object' || !Array.isArray(src.nodes)) {
          sendJson(response, 400, { error: 'INVALID_ARGUMENTS', message: '无效的 QuestionFlow 画布 JSON 备份文件' });
          return;
        }
        const nowMs = Date.now();
        const rawNodes = src.nodes.slice(0, 200);
        const seenIds = new Set();
        const safeNodes = [];
        for (const n of rawNodes) {
          if (!n || typeof n !== 'object') continue;
          let id = typeof n.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(n.id)
            ? n.id
            : `${n.kind === 'branch' ? 'b' : 'm'}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
          if (seenIds.has(id)) {
            id = `${n.kind === 'branch' ? 'b' : 'm'}_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
          }
          seenIds.add(id);
          const isTrunk = n.kind !== 'branch';
          safeNodes.push({
            id,
            kind: isTrunk ? 'trunk' : 'branch',
            parentId: typeof n.parentId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(n.parentId) ? n.parentId : null,
            trunkRootId: typeof n.trunkRootId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(n.trunkRootId) ? n.trunkRootId : (isTrunk ? id : null),
            anchorKeypoint: typeof n.anchorKeypoint === 'string' ? n.anchorKeypoint.slice(0, 80) : null,
            mergedFromIds: Array.isArray(n.mergedFromIds)
              ? n.mergedFromIds.filter((x) => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(x)).slice(0, 50)
              : [],
            mergeMode: n.mergeMode === 'raw' ? 'raw' : n.mergeMode === 'squash' ? 'squash' : null,
            mergedSummary: typeof n.mergedSummary === 'string' ? n.mergedSummary.slice(0, 8000) : null,
            branchSessionId: isTrunk ? undefined : null,
            branchSessionTurn: isTrunk ? undefined : 0,
            question: String(n.question || '').slice(0, 4000),
            answerRaw: String(n.answerRaw || '').slice(0, 60000),
            keypoints: Array.isArray(n.keypoints)
              ? n.keypoints.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 32)
              : [],
            starred: Boolean(n.starred),
            userNote: typeof n.userNote === 'string' ? n.userNote.trim().slice(0, 2000) : '',
            status: 'finished',
            errorText: null,
            modelUsed: typeof n.modelUsed === 'string' ? n.modelUsed.slice(0, 80) : '导入备份',
            collapsedBranches: isTrunk ? Boolean(n.collapsedBranches) : undefined,
            offsetDelta: isTrunk ? undefined : { dx: Number(n.offsetDelta?.dx) || 0, dy: Number(n.offsetDelta?.dy) || 0 },
            createdAtMs: Number(n.createdAtMs) || nowMs,
          });
        }
        const newBoard = {
          schemaVersion: 1,
          id: `board_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
          title: String(src.title || '导入的学习画布').trim().slice(0, 80) || '导入的学习画布',
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          trunkDirection: src.trunkDirection === 'horizontal' ? 'horizontal' : 'vertical',
          theme: src.theme === 'marker' ? 'marker' : 'blueprint',
          viewMode: src.viewMode === 'radial' || src.viewMode === 'columns' ? src.viewMode : 'canvas',
          mainSessionId: null,
          models: { trunk: null, branch: null },
          viewport: { x: 88, y: 64, k: 1 },
          nodes: safeNodes,
        };
        await store.saveBoard(newBoard, { setActive: true });
        const listing = await store.listBoards();
        sendJson(response, 201, { board: newBoard, boards: listing.boards });
        return;
      }

      const boardMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})$/);
      if (boardMatch) {
        const boardId = boardMatch[1];
        if (method === 'GET') {
          const select = url.searchParams.get('activate') === '1' && !actor.isGuest;
          const board = select ? await store.setActiveBoard(boardId) : await store.getBoard(boardId);
          if (!board) {
            sendJson(response, 404, { error: 'board_not_found' });
            return;
          }
          sendJson(response, 200, { board });
          return;
        }

        if (method === 'PATCH') {
          if (!requireSignedIn()) return;
          const board = await store.getBoard(boardId);
          if (!board) {
            sendJson(response, 404, { error: 'board_not_found' });
            return;
          }
          const body = await readJsonBody(request);
          let touchUpdated = false;

          if (typeof body.title === 'string' && body.title.trim()) {
            board.title = body.title.trim().slice(0, 80);
            touchUpdated = true;
          }
          if (body.trunkDirection === 'vertical' || body.trunkDirection === 'horizontal') {
            board.trunkDirection = body.trunkDirection;
          }
          if (body.theme === 'blueprint' || body.theme === 'marker') {
            board.theme = body.theme;
          }
          if (body.viewMode === 'canvas' || body.viewMode === 'radial' || body.viewMode === 'columns') {
            board.viewMode = body.viewMode;
          }
          if (typeof body.intelligentUi === 'boolean') {
            board.intelligentUi = body.intelligentUi;
          }
          if (body.viewport && typeof body.viewport === 'object') {
            const { x, y, k } = body.viewport;
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(k)) {
              board.viewport = {
                x: Math.round(x * 10) / 10,
                y: Math.round(y * 10) / 10,
                k: Math.max(0.2, Math.min(2.5, Math.round(k * 1000) / 1000)),
              };
            }
          }
          if (body.models && typeof body.models === 'object') {
            if ('trunk' in body.models) {
              board.models.trunk = sanitizeModelSelection(body.models.trunk) ?? null;
              touchUpdated = true;
            }
            if ('branch' in body.models) {
              board.models.branch = sanitizeModelSelection(body.models.branch) ?? null;
              touchUpdated = true;
            }
          }
          if (Array.isArray(body.nodeUpdates)) {
            for (const patch of body.nodeUpdates) {
              if (!patch || typeof patch.id !== 'string') continue;
              const node = board.nodes.find((n) => n.id === patch.id);
              if (!node) continue;
              if (typeof patch.collapsedBranches === 'boolean' && node.kind === 'trunk') {
                node.collapsedBranches = patch.collapsedBranches;
              }
              if (typeof patch.starred === 'boolean') {
                node.starred = patch.starred;
              }
              if (typeof patch.userNote === 'string') {
                node.userNote = patch.userNote.trim().slice(0, 2000);
              }
              if (patch.offsetDelta && typeof patch.offsetDelta === 'object') {
                const dx = Number(patch.offsetDelta.dx) || 0;
                const dy = Number(patch.offsetDelta.dy) || 0;
                node.offsetDelta = { dx: Math.round(dx), dy: Math.round(dy) };
              }
            }
          }

          await store.saveBoard(board, { touchUpdated });
          const listing = await store.listBoards();
          sendJson(response, 200, { board, boards: listing.boards });
          return;
        }

        if (method === 'DELETE') {
          if (!requireSignedIn()) return;
          const ok = await store.deleteBoard(boardId);
          if (!ok) {
            sendJson(response, 404, { error: 'board_not_found' });
            return;
          }
          const [listing, activeBoard] = await Promise.all([
            store.listBoards(),
            store.getActiveOrFirstBoard(),
          ]);
          sendJson(response, 200, { boards: listing.boards, activeBoard });
          return;
        }
      }

      // 5. Ask / Fork / Lasso Merge / Retry (`/api/boards/:id/ask`)
      const askMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})\/ask$/);
      if (askMatch && method === 'POST') {
        if (!requireSignedIn()) return;
        const boardId = askMatch[1];
        const board = await store.getBoard(boardId);
        if (!board) {
          sendJson(response, 404, { error: 'board_not_found' });
          return;
        }
        const body = await readJsonBody(request);

        // Retry mode: reuse existing errored/aborted node
        let existingNode = null;
        if (typeof body.retryNodeId === 'string' && body.retryNodeId) {
          existingNode = board.nodes.find((n) => n.id === body.retryNodeId) ?? null;
          if (!existingNode) {
            sendJson(response, 404, { error: 'node_not_found' });
            return;
          }
          if (existingNode.status === 'streaming') {
            sendJson(response, 409, { error: 'node_busy', message: '该节点正在生成中' });
            return;
          }
        }

        const kind = existingNode
          ? existingNode.kind
          : body.kind === 'branch'
            ? 'branch'
            : 'trunk';
        const question = String(
          (typeof body.question === 'string' && body.question.trim()) ||
            existingNode?.question ||
            '',
        ).trim();
        const attStore = resolveAttachmentStore(ownerId);
        const rawAttachmentIds = existingNode
          ? (existingNode.attachments || []).map((a) => a.id).filter(Boolean)
          : Array.isArray(body.attachmentIds)
            ? body.attachmentIds
            : [];
        const resolvedAttachments =
          attStore && rawAttachmentIds.length > 0
            ? await attStore.resolveAttachments(rawAttachmentIds)
            : [];
        const effectiveQuestion =
          question ||
          (resolvedAttachments.length > 0
            ? `请帮我分析这些附件：${resolvedAttachments.map((a) => a.meta.name).join('、')}`
            : '');
        if (!effectiveQuestion) {
          sendJson(response, 400, { error: 'INVALID_ARGUMENTS', message: '问题内容不能为空' });
          return;
        }

        const parentId = existingNode ? existingNode.parentId : (body.parentId ?? null);
        const anchorKeypoint = existingNode
          ? existingNode.anchorKeypoint
          : (body.anchorKeypoint ?? null);
        const mergedFromIds = existingNode
          ? existingNode.mergedFromIds || []
          : Array.isArray(body.mergedFromIds)
            ? body.mergedFromIds.filter((id) => typeof id === 'string')
            : [];
        const mergeMode = existingNode
          ? existingNode.mergeMode
          : mergedFromIds.length > 0
            ? body.mergeMode === 'raw'
              ? 'raw'
              : 'squash'
            : null;
        const intelligentUi =
          typeof body.intelligentUi === 'boolean'
            ? body.intelligentUi
            : board.intelligentUi !== false;

        // In Host mode (`!ownerId`), embed extracted text & local image hint directly in prompt text;
        // In Web mode (`ownerId`), forward resolved attachments to gateway for native image_url / Files API.
        const hostAttachmentsTextBlock =
          !ownerId && resolvedAttachments.length > 0
            ? formatAttachmentsTextBlock(resolvedAttachments, { includeImageHint: true })
            : null;

        const plan = compileTurnPlan(board, {
          kind,
          question: effectiveQuestion,
          parentId,
          anchorKeypoint,
          mergedFromIds,
          mergeMode,
          excludeNodeId: existingNode?.id ?? null,
          intelligentUi,
          attachmentsTextBlock: hostAttachmentsTextBlock,
        });

        const explicitModel = sanitizeModelSelection(body.model);
        const trunkModel = sanitizeModelSelection(board.models?.trunk);
        const branchModel = sanitizeModelSelection(board.models?.branch);
        const chosenModel =
          explicitModel || (kind === 'branch' ? branchModel || trunkModel : trunkModel);

        let targetNode = existingNode;
        if (targetNode) {
          targetNode.question = effectiveQuestion;
          targetNode.answerRaw = '';
          targetNode.keypoints = [];
          targetNode.status = 'streaming';
          targetNode.errorText = null;
          targetNode.pendingQuestion = null;
        } else {
          const shortSeq = randomUUID().replace(/-/g, '').slice(0, 8);
          const nodeId = `${kind === 'trunk' ? 'm' : 'b'}_${shortSeq}`;
          targetNode = {
            id: nodeId,
            kind,
            parentId: plan.parentId,
            trunkRootId: kind === 'trunk' ? nodeId : plan.trunkRootId,
            anchorKeypoint: kind === 'branch' ? anchorKeypoint : null,
            mergedFromIds: kind === 'trunk' ? mergedFromIds : [],
            mergeMode: kind === 'trunk' ? mergeMode : null,
            mergedSummary: null,
            branchSessionId: kind === 'branch' ? (plan.reuseSessionId ?? null) : undefined,
            branchSessionTurn: kind === 'branch' ? plan.nextSessionTurn : undefined,
            question: effectiveQuestion,
            attachments: resolvedAttachments.map((a) => a.summary),
            answerRaw: '',
            keypoints: [],
            status: 'streaming',
            errorText: null,
            modelUsed: chosenModel?.modelId ?? '默认模型',
            collapsedBranches: kind === 'trunk' ? false : undefined,
            offsetDelta: kind === 'branch' ? { dx: 0, dy: 0 } : undefined,
            createdAtMs: Date.now(),
          };
          board.nodes.push(targetNode);

          // Auto-name a brand-new untitled board from its very first Trunk question
          if (
            kind === 'trunk' &&
            board.nodes.filter((n) => n.kind === 'trunk').length === 1 &&
            (board.title === '新建学习画布' || !board.title)
          ) {
            board.title = effectiveQuestion.replace(/\s+/g, ' ').slice(0, 26);
          }
        }

        // Durable commit before launching async turn (`security-and-state.md`)
        await store.saveBoard(board);
        const listing = await store.listBoards();
        broadcast(boardId, { type: 'node.created', node: targetNode, boardTitle: board.title }, ownerId);

        const run = turnRunner.startNodeTurn({
          boardId,
          nodeId: targetNode.id,
          plan,
          model: chosenModel,
          squashModel: branchModel || chosenModel,
          actorId: ownerId,
          attachments: ownerId ? resolvedAttachments : undefined,
        });

        if (awaitTurnCompletion) {
          const settledRun = await turnRunner.waitForRun(run.runId, ownerId);
          const freshBoard = (await store.getBoard(boardId)) || board;
          const freshNode = freshBoard.nodes.find((n) => n.id === targetNode.id) || targetNode;
          const freshListing = await store.listBoards();
          sendJson(response, 200, {
            run: settledRun || run,
            node: freshNode,
            board: freshBoard,
            boards: freshListing.boards,
          });
          return;
        }

        sendJson(response, 200, {
          run,
          node: targetNode,
          board,
          boards: listing.boards,
        });
        return;
      }

      // 6. Delete Node & Descendant Branch Subtree (`/api/boards/:id/nodes/:nodeId`)
      const delNodeMatch = pathname.match(
        /^\/api\/boards\/([a-zA-Z0-9_-]{1,64})\/nodes\/([a-zA-Z0-9_-]{1,64})$/,
      );
      if (delNodeMatch && method === 'DELETE') {
        if (!requireSignedIn()) return;
        const [, boardId, nodeId] = delNodeMatch;
        const board = await store.getBoard(boardId);
        if (!board) {
          sendJson(response, 404, { error: 'board_not_found' });
          return;
        }
        const target = board.nodes.find((n) => n.id === nodeId);
        if (!target) {
          sendJson(response, 404, { error: 'node_not_found' });
          return;
        }
        // Only allow deleting a trunk node if it is the tail trunk node (so trunk spine never breaks mid-chain)
        if (target.kind === 'trunk') {
          const trunks = board.nodes.filter((n) => n.kind === 'trunk');
          if (trunks[trunks.length - 1]?.id !== target.id) {
            sendJson(response, 400, {
              error: 'TRUNK_NOT_TAIL',
              message: '为保持主线上下文连续，仅支持删除最后一个主线大节点（旁路小节点可任意删除）。',
            });
            return;
          }
        }
        const doomed = collectSubtreeIds(board.nodes, nodeId);
        for (const id of doomed) {
          turnRunner.cancelNodeRuns(boardId, id, ownerId);
        }
        board.nodes = board.nodes.filter((n) => !doomed.has(n.id));
        // Clean dangling mergedFromIds references
        for (const n of board.nodes) {
          if (Array.isArray(n.mergedFromIds) && n.mergedFromIds.length) {
            n.mergedFromIds = n.mergedFromIds.filter((id) => !doomed.has(id));
          }
        }
        if (board.nodes.filter((n) => n.kind === 'trunk').length === 0) {
          board.mainSessionId = null;
        }
        await store.saveBoard(board);
        const listing = await store.listBoards();
        broadcast(boardId, { type: 'board.synced', board }, ownerId);
        sendJson(response, 200, { board, boards: listing.boards });
        return;
      }

      // 7. Run Snapshot, Cancel, Permission Reply & Questionnaire Answer (`/api/runs/:runId/*`)
      const runMatch = pathname.match(
        /^\/api\/runs\/([a-zA-Z0-9_-]{1,64})(?:\/(cancel|permission|answer))?$/,
      );
      if (runMatch) {
        if (!requireSignedIn()) return;
        const [, runId, action] = runMatch;
        if (!action && method === 'GET') {
          const snapshot = turnRunner.getRunSnapshot(runId, ownerId);
          if (!snapshot) {
            sendJson(response, 404, { error: 'REQUEST_NOT_FOUND' });
            return;
          }
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'cancel' && method === 'POST') {
          const snapshot = turnRunner.cancelRun(runId, ownerId);
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'permission' && method === 'POST') {
          const body = await readJsonBody(request);
          const snapshot = await turnRunner.replyPermission(
            runId,
            {
              sessionId: String(body.sessionId || ''),
              requestId: String(body.requestId || ''),
              decision: body.decision === 'allowOnce' ? 'allowOnce' : 'deny',
            },
            ownerId,
          );
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'answer' && method === 'POST') {
          const body = await readJsonBody(request);
          const snapshot = await turnRunner.answerQuestion(
            runId,
            {
              answers: Array.isArray(body.answers) ? body.answers : [],
              model: body.model,
            },
            ownerId,
          );
          sendJson(response, 200, { run: snapshot });
          return;
        }
      }


      // 8. Sharing & Case Library (`/api/boards/:id/share`, `/api/cases`, `/api/shares/:code`)
      const sharePublishMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})\/share$/);
      if (sharePublishMatch && method === 'POST') {
        if (!requireSignedIn()) return;
        const board = await store.getBoard(sharePublishMatch[1]);
        if (!board) {
          sendJson(response, 404, { error: 'board_not_found' });
          return;
        }
        const body = await readJsonBody(request);
        const nodeIds = Array.isArray(body.nodeIds)
          ? body.nodeIds.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id))
          : null;
        // 保存并分享：同一 (账号, 任务) 幂等复用同一个分享码
        const published = await shareStore.publish(board, { nodeIds, ownerId });
        sendJson(response, 200, {
          ...published,
          account: await shareStore.whoAmI({ ownerId }),
        });
        return;
      }

      if (pathname === '/api/cases' && method === 'GET') {
        if (actor.isGuest) {
          sendJson(response, 200, { cases: [], account: null });
          return;
        }
        const [cases, account] = await Promise.all([
          ownerId ? shareStore.listCases({ ownerId }) : shareStore.listCases(),
          shareStore.whoAmI({ ownerId }),
        ]);
        sendJson(response, 200, { cases, account });
        return;
      }

      const caseImportMatch = pathname.match(/^\/api\/cases\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})\/import$/);
      if (caseImportMatch && method === 'POST') {
        if (!requireSignedIn()) return;
        const imported = await shareStore.importCase(caseImportMatch[1]);
        if (!imported) {
          sendJson(response, 404, { error: 'case_not_found' });
          return;
        }
        await store.saveBoard(imported.board, { setActive: true });
        const listing = await store.listBoards();
        sendJson(response, 201, {
          board: imported.board,
          boards: listing.boards,
          share: imported.share,
        });
        return;
      }

      const caseMatch = pathname.match(/^\/api\/cases\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})$/);
      if (caseMatch && method === 'GET') {
        const countView = url.searchParams.get('view') === '1';
        const share = await shareStore.getCase(caseMatch[1], { countView });
        if (!share) {
          sendJson(response, 404, { error: 'case_not_found' });
          return;
        }
        sendJson(response, 200, {
          case: {
            code: share.code,
            title: share.title,
            summary: share.summary,
            tags: share.tags,
            stats: share.stats,
            cover: share.cover,
            publisher: share.publisher,
            createdAtMs: share.createdAtMs,
            updatedAtMs: share.updatedAtMs,
            views: share.views,
            imports: share.imports,
          },
          snapshot: share.snapshot,
          account: await shareStore.whoAmI({ ownerId }),
        });
        return;
      }

      const shareDeleteMatch = pathname.match(/^\/api\/shares\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})$/);
      if (shareDeleteMatch && method === 'DELETE') {
        if (!requireSignedIn()) return;
        const removed = await shareStore.unpublish(shareDeleteMatch[1], { ownerId });
        if (!removed) {
          sendJson(response, 404, { error: 'case_not_found' });
          return;
        }
        sendJson(response, 200, {
          cases: ownerId ? await shareStore.listCases({ ownerId }) : await shareStore.listCases(),
        });
        return;
      }

      sendJson(response, 404, { error: 'not_found', path: pathname });
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error ? String(error.code) : 'INTERNAL_ERROR';
      const status =
        code === 'INVALID_ARGUMENTS'
          ? 400
          : code === 'PERMISSION_DENIED'
            ? 403
            : code === 'REQUEST_NOT_FOUND'
              ? 404
            : code === 'BUSY'
              ? 409
              : code === 'PAYLOAD_TOO_LARGE'
                ? 413
                : 500;
      context.logger.error('questionflow.http.error', {
        code,
        path: pathname,
      });
      sendJson(response, status, {
        error: code,
        message: error instanceof Error ? error.message : 'Server error',
      });
    }
  });

  server.on('connection', (socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('questionflow.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    turnRunner.disposeAll();
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {}
    }
    sseClients.clear();
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    for (const socket of openSockets) {
      try {
        socket.destroy();
      } catch {}
    }
    openSockets.clear();
    await close(server);
  };

  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}
