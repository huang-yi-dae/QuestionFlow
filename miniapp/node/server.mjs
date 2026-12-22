// @ts-check
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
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
  'canvas-layout-lasso.mjs',
]);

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
  const store = createBoardStore(context.dataDir);
  const shareStore = createShareStore(context.dataDir);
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

  /** @type {Set<{ res: import('node:http').ServerResponse, boardId: string | null }>} */
  const sseClients = new Set();
  /** @type {Set<import('node:net').Socket>} */
  const openSockets = new Set();

  /**
   * Broadcast real-time update to open pages watching `boardId`.
   * @param {string} boardId
   * @param {any} payload
   */
  function broadcast(boardId, payload) {
    const frame = `data: ${JSON.stringify({ boardId, ...payload })}\n\n`;
    for (const client of sseClients) {
      if (!client.boardId || client.boardId === boardId) {
        try {
          client.res.write(frame);
        } catch {
          sseClients.delete(client);
        }
      }
    }
  }

  const turnRunner = createTurnRunner({ context, store, broadcast });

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
        const html = await readFile(join(clientDir, 'index.html'));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(html);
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
        const html = await readFile(join(clientDir, 'share.html'));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(html);
        return;
      }

      if (method === 'GET' && pathname === '/icon.png') {
        const icon = await readFile(join(context.pluginRoot, 'icon.png'));
        response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=300' });
        response.end(icon);
        return;
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const cleanName = normalize(pathname.replace(/^\/+/, '')).replace(/\\/g, '/');
        if (STATIC_CLIENT_ALLOWLIST.has(cleanName)) {
          const content = await readFile(join(clientDir, cleanName));
          const mime = MIME_TYPES[extname(cleanName)] || 'application/octet-stream';
          response.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
          response.end(content);
          return;
        }
      }

      // 2. SSE Stream (`/api/events?boardId=...`)
      if (method === 'GET' && pathname === '/api/events') {
        const boardId = url.searchParams.get('boardId') || null;
        if (boardId) assertSafeId(boardId, 'boardId');
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        response.write(`data: ${JSON.stringify({ type: 'connected', boardId })}\n\n`);
        const entry = { res: response, boardId };
        sseClients.add(entry);
        request.on('close', () => {
          sseClients.delete(entry);
        });
        return;
      }

      // 3. Bootstrap & Model Catalog (`/api/bootstrap`, `/api/models`)
      if (method === 'GET' && pathname === '/api/bootstrap') {
        const [modelInfo, boardList, activeBoard] = await Promise.all([
          turnRunner.listModels(),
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
        const modelInfo = await turnRunner.listModels();
        sendJson(response, 200, modelInfo);
        return;
      }

      // 4. Board CRUD (`/api/boards`, `/api/boards/:id`)
      if (pathname === '/api/boards' && method === 'GET') {
        const listing = await store.listBoards();
        sendJson(response, 200, listing);
        return;
      }

      if (pathname === '/api/boards' && method === 'POST') {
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

      const boardMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})$/);
      if (boardMatch) {
        const boardId = boardMatch[1];
        if (method === 'GET') {
          const select = url.searchParams.get('activate') === '1';
          const board = select ? await store.setActiveBoard(boardId) : await store.getBoard(boardId);
          if (!board) {
            sendJson(response, 404, { error: 'board_not_found' });
            return;
          }
          sendJson(response, 200, { board });
          return;
        }

        if (method === 'PATCH') {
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
        if (!question) {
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

        const plan = compileTurnPlan(board, {
          kind,
          question,
          parentId,
          anchorKeypoint,
          mergedFromIds,
          mergeMode,
          excludeNodeId: existingNode?.id ?? null,
        });

        const explicitModel = sanitizeModelSelection(body.model);
        const trunkModel = sanitizeModelSelection(board.models?.trunk);
        const branchModel = sanitizeModelSelection(board.models?.branch);
        const chosenModel =
          explicitModel || (kind === 'branch' ? branchModel || trunkModel : trunkModel);

        let targetNode = existingNode;
        if (targetNode) {
          targetNode.question = question;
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
            question,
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
            board.title = question.replace(/\s+/g, ' ').slice(0, 26);
          }
        }

        // Durable commit before launching async turn (`security-and-state.md`)
        await store.saveBoard(board);
        const listing = await store.listBoards();
        broadcast(boardId, { type: 'node.created', node: targetNode, boardTitle: board.title });

        const run = turnRunner.startNodeTurn({
          boardId,
          nodeId: targetNode.id,
          plan,
          model: chosenModel,
          squashModel: branchModel || chosenModel,
        });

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
          turnRunner.cancelNodeRuns(boardId, id);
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
        broadcast(boardId, { type: 'board.synced', board });
        sendJson(response, 200, { board, boards: listing.boards });
        return;
      }

      // 7. Run Snapshot, Cancel, Permission Reply & Questionnaire Answer (`/api/runs/:runId/*`)
      const runMatch = pathname.match(
        /^\/api\/runs\/([a-zA-Z0-9_-]{1,64})(?:\/(cancel|permission|answer))?$/,
      );
      if (runMatch) {
        const [, runId, action] = runMatch;
        if (!action && method === 'GET') {
          const snapshot = turnRunner.getRunSnapshot(runId);
          if (!snapshot) {
            sendJson(response, 404, { error: 'REQUEST_NOT_FOUND' });
            return;
          }
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'cancel' && method === 'POST') {
          const snapshot = turnRunner.cancelRun(runId);
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'permission' && method === 'POST') {
          const body = await readJsonBody(request);
          const snapshot = await turnRunner.replyPermission(runId, {
            sessionId: String(body.sessionId || ''),
            requestId: String(body.requestId || ''),
            decision: body.decision === 'allowOnce' ? 'allowOnce' : 'deny',
          });
          sendJson(response, 200, { run: snapshot });
          return;
        }
        if (action === 'answer' && method === 'POST') {
          const body = await readJsonBody(request);
          const snapshot = await turnRunner.answerQuestion(runId, {
            answers: Array.isArray(body.answers) ? body.answers : [],
            model: body.model,
          });
          sendJson(response, 200, { run: snapshot });
          return;
        }
      }


      // 8. Sharing & Case Library (`/api/boards/:id/share`, `/api/cases`, `/api/shares/:code`)
      const sharePublishMatch = pathname.match(/^\/api\/boards\/([a-zA-Z0-9_-]{1,64})\/share$/);
      if (sharePublishMatch && method === 'POST') {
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
        const published = await shareStore.publish(board, { nodeIds });
        sendJson(response, 200, {
          ...published,
          account: await shareStore.whoAmI(),
        });
        return;
      }

      if (pathname === '/api/cases' && method === 'GET') {
        const [cases, account] = await Promise.all([shareStore.listCases(), shareStore.whoAmI()]);
        sendJson(response, 200, { cases, account });
        return;
      }

      const caseImportMatch = pathname.match(/^\/api\/cases\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})\/import$/);
      if (caseImportMatch && method === 'POST') {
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
          account: await shareStore.whoAmI(),
        });
        return;
      }

      const shareDeleteMatch = pathname.match(/^\/api\/shares\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})$/);
      if (shareDeleteMatch && method === 'DELETE') {
        const removed = await shareStore.unpublish(shareDeleteMatch[1]);
        if (!removed) {
          sendJson(response, 404, { error: 'case_not_found' });
          return;
        }
        sendJson(response, 200, { cases: await shareStore.listCases() });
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
