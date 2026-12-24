// @ts-check
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Validate a board or node identifier to prevent path traversal.
 * @param {string} id
 * @param {string} label
 */
export function assertSafeId(id, label = 'id') {
  if (typeof id !== 'string' || !SAFE_ID_RE.test(id)) {
    const err = new Error(`Invalid ${label}: ${String(id)}`);
    // @ts-ignore
    err.code = 'INVALID_ARGUMENTS';
    throw err;
  }
}

/**
 * Atomic file write (tmp in same dir -> rename) with brief Windows lock retry.
 * Satisfies security-and-state.md reclaim durability rules.
 * @param {string} filePath
 * @param {string} content
 */
export async function writeTextAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  await writeFile(tmpPath, content, 'utf8');
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await rename(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') break;
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  await rm(tmpPath, { force: true }).catch(() => {});
  throw lastError;
}

/**
 * Build an instructive starter board so first-time users immediately see
 * Trunk keypoints, isolated Branch micro-nodes, sub-branches, and can test Lasso merge.
 * @param {number} [nowMs]
 */
export function createStarterBoard(nowMs = Date.now()) {
  const boardId = 'board_starter_recursion';
  return {
    schemaVersion: 1,
    id: boardId,
    title: '深入理解递归与调用栈（示例）',
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    trunkDirection: 'vertical',
    theme: 'blueprint',
    viewMode: 'canvas',
    mainSessionId: null,
    models: {
      trunk: null,
      branch: null,
    },
    viewport: { x: 72, y: 56, k: 1 },
    nodes: [
      {
        id: 'm_1',
        kind: 'trunk',
        parentId: null,
        trunkRootId: 'm_1',
        mergedFromIds: [],
        mergeMode: null,
        mergedSummary: null,
        question: '帮我讲讲什么是递归？为什么写不好就会栈溢出？',
        answerRaw: [
          '递归（Recursion）是指函数在定义中直接或间接调用自身，把一个大问题拆解成结构相同的更小子问题。',
          '',
          '掌握递归只需要盯紧两个核心考点：',
          '1. <kp>终止条件</kp>（Base Case）：问题缩小到无需再递归即可直接返回答案的边界出口；',
          '2. <kp>递推关系</kp>（Recursive Step）：如何把规模为 `n` 的问题归约为规模更小的 `n - 1` 子问题。',
          '',
          '### 为什么会爆栈？',
          '每次函数调用尚未返回就进入下一层时，操作系统都会在内存里压入一帧 <kp>调用栈帧</kp>（保存局部变量、参数和返回地址）。如果缺少终止条件或递归深度过大，栈空间耗尽就会触发 <kp>栈溢出</kp>（Stack Overflow）。工程上常通过显式栈迭代或特定语言下的 <kp>尾递归优化</kp> 来规避。',
        ].join('\n'),
        keypoints: ['终止条件', '递推关系', '调用栈帧', '栈溢出', '尾递归优化'],
        status: 'finished',
        modelUsed: '示例预置',
        collapsedBranches: false,
        createdAtMs: nowMs - 30000,
      },
      {
        id: 'b_1',
        kind: 'branch',
        parentId: 'm_1',
        trunkRootId: 'm_1',
        anchorKeypoint: '调用栈帧',
        branchSessionId: null,
        branchSessionTurn: 1,
        question: '请结合上文详细解释一下「调用栈帧」里面具体存了什么？',
        answerRaw: [
          '每一层 <kp>调用栈帧</kp> 就像一张贴在草稿纸上的便签，主要存三样东西：',
          '- **函数参数与局部变量**：当前这一层独享的数据（例如 `n = 3` 与下一层 `n = 2` 互不覆盖）；',
          '- <kp>返回地址</kp>：子调用算完之后，CPU 该回到父函数哪一行指令接着往下跑；',
          '- **保存的栈基址指针**：用于函数结束时恢复上一层栈帧现场。',
        ].join('\n'),
        keypoints: ['调用栈帧', '返回地址'],
        status: 'finished',
        modelUsed: '示例预置',
        offsetDelta: { dx: 0, dy: 0 },
        createdAtMs: nowMs - 20000,
      },
      {
        id: 'b_1_1',
        kind: 'branch',
        parentId: 'b_1',
        trunkRootId: 'm_1',
        anchorKeypoint: '返回地址',
        branchSessionId: null,
        branchSessionTurn: 2,
        question: '那函数 return 的时候，栈帧是怎么释放的？需要垃圾回收器吗？',
        answerRaw: [
          '不需要垃圾回收（GC）！调用栈遵循严格的 <kp>后进先出 (LIFO)</kp> 顺序：函数 `return` 时只需移动一下 CPU 的 <kp>栈顶指针 (SP)</kp>，这帧空间瞬间就被回收复用了，开销几乎是 O(1)。',
        ].join('\n'),
        keypoints: ['后进先出 (LIFO)', '栈顶指针 (SP)'],
        status: 'finished',
        modelUsed: '示例预置',
        offsetDelta: { dx: 0, dy: 0 },
        createdAtMs: nowMs - 12000,
      },
      {
        id: 'b_2',
        kind: 'branch',
        parentId: 'm_1',
        trunkRootId: 'm_1',
        anchorKeypoint: '终止条件',
        branchSessionId: null,
        branchSessionTurn: 1,
        question: '如果终止条件写成了浮点数 `x == 0.0` 会有什么坑？',
        answerRaw: [
          '这是经典事故！由于 IEEE 754 <kp>浮点精度误差</kp>，递减步长（如每次减 `0.1`）很可能刚好跨过 `0.0` 变成 `-1e-16`，导致永远命不中 `x == 0.0` 而无限递归爆栈。数值递归的终止条件必须用区间不等式（如 `x <= 1e-6`）。',
        ].join('\n'),
        keypoints: ['浮点精度误差'],
        status: 'finished',
        modelUsed: '示例预置',
        offsetDelta: { dx: 0, dy: 0 },
        createdAtMs: nowMs - 6000,
      },
    ],
  };
}

/**
 * Create a new blank board document.
 * @param {{ title?: string, trunkModel?: any, branchModel?: any }} [opts]
 */
export function createBlankBoard(opts = {}) {
  const nowMs = Date.now();
  const shortId = randomUUID().replace(/-/g, '').slice(0, 10);
  return {
    schemaVersion: 1,
    id: `board_${shortId}`,
    title: (opts.title && String(opts.title).trim()) || '新建学习画布',
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    trunkDirection: opts.trunkDirection === 'horizontal' ? 'horizontal' : 'vertical',
    theme: opts.theme === 'marker' ? 'marker' : 'blueprint',
    viewMode:
      opts.viewMode === 'radial' || opts.viewMode === 'columns' ? opts.viewMode : 'canvas',
    mainSessionId: null,
    models: {
      trunk: opts.trunkModel ?? null,
      branch: opts.branchModel ?? null,
    },
    viewport: { x: 88, y: 64, k: 1 },
    nodes: [],
  };
}

/**
 * Persistent board store backed by `context.dataDir` (and optional external KV `storage`).
 * @param {string} dataDir
 * @param {{
 *   storage?: {
 *     get: (k: string) => Promise<any>,
 *     set: (k: string, v: any) => Promise<void>,
 *     del: (k: string) => Promise<void>,
 *     list: (prefix: string) => Promise<Array<{ key: string, value: any }>>,
 *   } | null,
 *   storagePrefix?: string,
 * }} [opts]
 */
export function createBoardStore(dataDir, opts = {}) {
  const storage = opts.storage || null;
  const storagePrefix = opts.storagePrefix || 'boards/default';
  const metaKey = `${storagePrefix}/_meta`;
  const boardKeyPrefix = `${storagePrefix}/doc/`;
  const boardsDir = join(dataDir, 'boards');
  const metaPath = join(dataDir, 'store-meta.json');
  /** @type {Map<string, any>} */
  const cache = new Map();
  let initialized = false;
  let activeBoardId = null;

  async function ensureInit() {
    if (initialized) return;
    await mkdir(boardsDir, { recursive: true });

    let meta = null;
    if (storage) {
      meta = await storage.get(metaKey);
      const entries = await storage.list(boardKeyPrefix);
      for (const entry of entries) {
        const doc = entry?.value;
        if (doc && typeof doc.id === 'string' && SAFE_ID_RE.test(doc.id)) {
          let dirty = false;
          for (const node of doc.nodes || []) {
            if (node.status === 'streaming' || node.status === 'pending') {
              node.status = node.answerRaw ? 'finished' : 'aborted';
              if (!node.answerRaw) {
                node.errorText = '上次宿主后台休眠或重启时该节点尚未生成完毕，可点击重试。';
              }
              dirty = true;
            }
          }
          cache.set(doc.id, doc);
          if (dirty) {
            await storage.set(`${boardKeyPrefix}${doc.id}`, doc);
          }
        }
      }
      if (cache.size === 0 && !(meta && meta.seededStarter)) {
        const starter = createStarterBoard();
        cache.set(starter.id, starter);
        activeBoardId = starter.id;
        await storage.set(`${boardKeyPrefix}${starter.id}`, starter);
        await storage.set(metaKey, { seededStarter: true, activeBoardId });
      } else {
        activeBoardId =
          meta && meta.activeBoardId && cache.has(meta.activeBoardId)
            ? meta.activeBoardId
            : listSummariesSync()[0]?.id ?? null;
      }
      initialized = true;
      return;
    }
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(await readFile(metaPath, 'utf8'));
      } catch {
        meta = null;
      }
    }

    const files = await readdir(boardsDir);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = await readFile(join(boardsDir, file), 'utf8');
        const doc = JSON.parse(raw);
        if (doc && typeof doc.id === 'string' && SAFE_ID_RE.test(doc.id)) {
          // Recover any interrupted in-flight nodes from a sudden Host reclaim
          let dirty = false;
          for (const node of doc.nodes || []) {
            if (node.status === 'streaming' || node.status === 'pending') {
              node.status = node.answerRaw ? 'finished' : 'aborted';
              if (!node.answerRaw) {
                node.errorText = '上次宿主后台休眠或重启时该节点尚未生成完毕，可点击重试。';
              }
              dirty = true;
            }
          }
          cache.set(doc.id, doc);
          if (dirty) {
            await writeTextAtomic(join(boardsDir, `${doc.id}.json`), JSON.stringify(doc, null, 2));
          }
        }
      } catch {
        // Ignore corrupted temp remnants
      }
    }

    if (cache.size === 0 && !(meta && meta.seededStarter)) {
      const starter = createStarterBoard();
      cache.set(starter.id, starter);
      activeBoardId = starter.id;
      await writeTextAtomic(join(boardsDir, `${starter.id}.json`), JSON.stringify(starter, null, 2));
      await writeTextAtomic(
        metaPath,
        JSON.stringify({ seededStarter: true, activeBoardId }, null, 2),
      );
    } else {
      activeBoardId =
        meta && meta.activeBoardId && cache.has(meta.activeBoardId)
          ? meta.activeBoardId
          : listSummariesSync()[0]?.id ?? null;
    }

    initialized = true;
  }

  function listSummariesSync() {
    return Array.from(cache.values())
      .map((b) => ({
        id: b.id,
        title: b.title,
        createdAtMs: b.createdAtMs,
        updatedAtMs: b.updatedAtMs,
        trunkCount: (b.nodes || []).filter((n) => n.kind === 'trunk').length,
        branchCount: (b.nodes || []).filter((n) => n.kind === 'branch').length,
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async function saveMeta() {
    const payload = { seededStarter: true, activeBoardId };
    if (storage) {
      await storage.set(metaKey, payload);
    }
    await writeTextAtomic(metaPath, JSON.stringify(payload, null, 2));
  }

  return {
    async listBoards() {
      await ensureInit();
      return {
        boards: listSummariesSync(),
        activeBoardId,
      };
    },

    async getBoard(boardId) {
      await ensureInit();
      assertSafeId(boardId, 'boardId');
      return cache.get(boardId) ?? null;
    },

    async getActiveOrFirstBoard() {
      await ensureInit();
      if (activeBoardId && cache.has(activeBoardId)) {
        return cache.get(activeBoardId);
      }
      const first = listSummariesSync()[0];
      if (first) {
        activeBoardId = first.id;
        return cache.get(first.id);
      }
      const blank = createBlankBoard();
      await this.saveBoard(blank, { setActive: true });
      return blank;
    },

    async setActiveBoard(boardId) {
      await ensureInit();
      assertSafeId(boardId, 'boardId');
      if (!cache.has(boardId)) return null;
      activeBoardId = boardId;
      await saveMeta();
      return cache.get(boardId);
    },

    /**
     * Atomically persist a board document.
     * @param {any} board
     * @param {{ setActive?: boolean, touchUpdated?: boolean }} [opts]
     */
    async saveBoard(board, opts = {}) {
      await ensureInit();
      assertSafeId(board.id, 'board.id');
      if (opts.touchUpdated !== false) {
        board.updatedAtMs = Date.now();
      }
      cache.set(board.id, board);
      if (storage) {
        await storage.set(`${boardKeyPrefix}${board.id}`, board);
      }
      await writeTextAtomic(join(boardsDir, `${board.id}.json`), JSON.stringify(board, null, 2));
      if (opts.setActive) {
        activeBoardId = board.id;
        await saveMeta();
      }
      return board;
    },

    async createBoard(opts = {}) {
      await ensureInit();
      const board = opts.template === 'starter' ? createStarterBoard() : createBlankBoard(opts);
      if (opts.template === 'starter' && cache.has(board.id)) {
        board.id = `board_starter_${randomUUID().slice(0, 6)}`;
      }
      await this.saveBoard(board, { setActive: true });
      return board;
    },

    async deleteBoard(boardId) {
      await ensureInit();
      assertSafeId(boardId, 'boardId');
      if (!cache.has(boardId)) return false;
      cache.delete(boardId);
      if (storage) {
        await storage.del(`${boardKeyPrefix}${boardId}`);
      }
      await rm(join(boardsDir, `${boardId}.json`), { force: true });
      if (activeBoardId === boardId) {
        activeBoardId = listSummariesSync()[0]?.id ?? null;
        if (!activeBoardId) {
          const fresh = createBlankBoard();
          cache.set(fresh.id, fresh);
          activeBoardId = fresh.id;
          if (storage) {
            await storage.set(`${boardKeyPrefix}${fresh.id}`, fresh);
          }
          await writeTextAtomic(
            join(boardsDir, `${fresh.id}.json`),
            JSON.stringify(fresh, null, 2),
          );
        }
        await saveMeta();
      }
      return true;
    },
  };
}
