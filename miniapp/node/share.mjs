// @ts-check
/**
 * Sharing & Case Library (分享 / 案例库) for QuestionFlow.
 *
 * 唯一编码设计（Share Code）
 * --------------------------
 * 编码完全由「账号」+「任务」两个维度哈希得到，不做随机生成：
 *
 *   code = BASE32( HMAC-SHA256(accountSecret, accountId + '\u0000' + taskKey) )[0..60bit]
 *   taskKey = boardId                     // 整份画布（默认）
 *           = boardId + '#' + nodeIds...  // 仅精选部分节点
 *
 * 由此得到三条工程性质：
 *   1. 幂等：同一账号重复分享同一份画布 → 永远是同一个码，可以放心「保存并分享」多次，
 *      每次都只是刷新快照，不会产生重复案例。
 *   2. 不可伪造：码由本地账号密钥 HMAC 出来，其他人无法通过改 URL 猜出别人的码；
 *      同时 accountSecret 只存在于本机 dataDir，不上传、不落日志。
 *   3. 可校验：60 bit ≈ 1.15e18 空间，配合 QF-XXXX-XXXX-XXXX 的 Crockford Base32
 *      （已剔除 I/L/O/U，肉眼不会混淆），足以支撑「口头/截图传递分享码」。
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { assertSafeId, writeTextAtomic } from './store.mjs';

/** Crockford Base32: no I, L, O, U — a human can retype the code from a screenshot. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_BODY = 12;

export const SHARE_CODE_RE = /^QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/**
 * @param {string} id
 */
export function assertShareCode(id) {
  if (typeof id !== 'string' || !SHARE_CODE_RE.test(id)) {
    const err = new Error(`Invalid share code: ${String(id)}`);
    // @ts-ignore
    err.code = 'INVALID_ARGUMENTS';
    throw err;
  }
}

/**
 * Stable task key: one board is one learning task; an explicit node selection is a sub-task.
 * @param {string} boardId
 * @param {string[] | null | undefined} nodeIds
 */
export function buildTaskKey(boardId, nodeIds) {
  assertSafeId(boardId, 'boardId');
  if (!Array.isArray(nodeIds) || nodeIds.length === 0) return boardId;
  const unique = Array.from(new Set(nodeIds.map((n) => String(n)).filter((n) => /^[a-zA-Z0-9_-]{1,64}$/.test(n))));
  unique.sort();
  return unique.length === 0 ? boardId : `${boardId}#${unique.join(',')}`;
}

/**
 * Derive the deterministic share code from account identity + task identity.
 * @param {string} accountSecret hex secret kept only in `dataDir`
 * @param {string} accountId
 * @param {string} taskKey
 * @returns {string} `QF-XXXX-XXXX-XXXX`
 */
export function deriveShareCode(accountSecret, accountId, taskKey) {
  const digest = createHmac('sha256', String(accountSecret))
    .update(`${accountId}\u0000${taskKey}`, 'utf8')
    .digest();
  let bits = '';
  for (const byte of digest.subarray(0, 8)) bits += byte.toString(2).padStart(8, '0');
  let body = '';
  for (let i = 0; i < CODE_BODY; i++) {
    body += CODE_ALPHABET[parseInt(bits.slice(i * 5, i * 5 + 5), 2)];
  }
  return `QF-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

/**
 * 案例标题/摘要/标签/统计 —— 只从画布内容推导，不引入任何额外输入。
 * @param {any} board
 */
export function summarizeBoard(board) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const trunks = nodes.filter((n) => n.kind === 'trunk');
  const branches = nodes.filter((n) => n.kind === 'branch');

  /** @type {Map<string, number>} */
  const kpCount = new Map();
  for (const n of nodes) {
    for (const kp of Array.isArray(n.keypoints) ? n.keypoints : []) {
      if (typeof kp !== 'string' || !kp.trim()) continue;
      kpCount.set(kp.trim(), (kpCount.get(kp.trim()) || 0) + 1);
    }
  }
  const tags = Array.from(kpCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([kp]) => kp);

  const firstTrunk = trunks[0];
  const mergedCount = trunks.reduce(
    (sum, n) => sum + (Array.isArray(n.mergedFromIds) ? n.mergedFromIds.length : 0),
    0,
  );

  const title = String(board?.title || '未命名画布').slice(0, 80);
  const summary = String(firstTrunk?.question || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

  return {
    title,
    summary: summary || title,
    tags,
    stats: {
      trunks: trunks.length,
      branches: branches.length,
      keypoints: kpCount.size,
      merges: mergedCount,
    },
  };
}

/**
 * Strip every runtime-only / privacy-sensitive field before a board leaves this machine.
 * 会话 ID、模型选型、视口、运行状态都不进快照。
 * @param {any} board
 * @param {{ nodeIds?: string[] | null }} [opts]
 */
export function buildShareSnapshot(board, opts = {}) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const picked =
    Array.isArray(opts.nodeIds) && opts.nodeIds.length > 0
      ? nodes.filter((n) => opts.nodeIds.includes(n.id))
      : nodes;

  return {
    title: String(board?.title || '未命名画布').slice(0, 80),
    cover: {
      theme: board?.theme === 'marker' ? 'marker' : 'blueprint',
      viewMode:
        board?.viewMode === 'radial' || board?.viewMode === 'columns' ? board.viewMode : 'canvas',
      trunkDirection: board?.trunkDirection === 'horizontal' ? 'horizontal' : 'vertical',
    },
    nodes: picked.map((n) => ({
      id: String(n.id),
      kind: n.kind === 'trunk' ? 'trunk' : 'branch',
      parentId: n.parentId ?? null,
      trunkRootId: n.trunkRootId ?? null,
      anchorKeypoint: n.anchorKeypoint ?? null,
      mergedFromIds: Array.isArray(n.mergedFromIds) ? n.mergedFromIds.map(String) : [],
      mergeMode: n.mergeMode === 'raw' ? 'raw' : n.mergeMode === 'squash' ? 'squash' : null,
      mergedSummary: n.mergedSummary ? String(n.mergedSummary).slice(0, 4000) : null,
      question: String(n.question || ''),
      attachments: Array.isArray(n.attachments)
        ? n.attachments.slice(0, 4).map((a) => ({
            name: String(a?.name || '附件').slice(0, 120),
            kind: a?.kind === 'image' ? 'image' : a?.kind === 'document' ? 'document' : 'text',
            sizeBytes: Number(a?.sizeBytes) || 0,
          }))
        : [],
      answerRaw: String(n.answerRaw || '').slice(0, 20000),
      keypoints: Array.isArray(n.keypoints) ? n.keypoints.map(String).slice(0, 40) : [],
      createdAtMs: Number(n.createdAtMs) || null,
    })),
  };
}

/**
 * Rebuild a writable board document from a case snapshot (案例 → 我的画布).
 * @param {any} share
 */
export function boardFromShare(share) {
  const nowMs = Date.now();
  const snapshot = share?.snapshot || {};
  const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  return {
    schemaVersion: 1,
    id: `board_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    title: `案例 · ${String(snapshot.title || share?.title || '未命名画布').slice(0, 70)}`,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    trunkDirection: snapshot.cover?.trunkDirection === 'horizontal' ? 'horizontal' : 'vertical',
    theme: snapshot.cover?.theme === 'marker' ? 'marker' : 'blueprint',
    viewMode:
      snapshot.cover?.viewMode === 'radial' || snapshot.cover?.viewMode === 'columns'
        ? snapshot.cover.viewMode
        : 'canvas',
    mainSessionId: null,
    models: { trunk: null, branch: null },
    viewport: { x: 88, y: 64, k: 1 },
    importedFrom: { code: share.code, title: snapshot.title || null },
    nodes: nodes.map((n) => ({
      id: String(n.id),
      kind: n.kind === 'trunk' ? 'trunk' : 'branch',
      parentId: n.parentId ?? null,
      trunkRootId: n.trunkRootId ?? null,
      anchorKeypoint: n.anchorKeypoint ?? null,
      mergedFromIds: Array.isArray(n.mergedFromIds) ? n.mergedFromIds.map(String) : [],
      mergeMode: n.mergeMode ?? null,
      mergedSummary: n.mergedSummary ?? null,
      branchSessionId: n.kind === 'trunk' ? undefined : null,
      branchSessionTurn: n.kind === 'trunk' ? undefined : 0,
      question: String(n.question || ''),
      answerRaw: String(n.answerRaw || ''),
      keypoints: Array.isArray(n.keypoints) ? n.keypoints.map(String) : [],
      status: 'finished',
      errorText: null,
      modelUsed: null,
      collapsedBranches: n.kind === 'trunk' ? false : undefined,
      offsetDelta: n.kind === 'branch' ? { dx: 0, dy: 0 } : undefined,
      createdAtMs: Number(n.createdAtMs) || nowMs,
    })),
  };
}

/**
 * @param {string} accountId
 */
function makeAccountId(accountId) {
  return String(accountId).slice(0, 16);
}

/**
 * Share / case store backed by `context.dataDir` (and optional external KV `storage`).
 * @param {string} dataDir
 * @param {{
 *   storage?: {
 *     get: (k: string) => Promise<any>,
 *     set: (k: string, v: any) => Promise<void>,
 *     del: (k: string) => Promise<void>,
 *     list: (prefix: string) => Promise<Array<{ key: string, value: any }>>,
 *   } | null,
 * }} [opts]
 */
export function createShareStore(dataDir, opts = {}) {
  const storage = opts.storage || null;
  const SHARE_IDENTITY_KEY = 'shares/_identity';
  const SHARE_DOC_PREFIX = 'shares/doc/';
  const sharesDir = join(dataDir, 'shares');
  const identityPath = join(dataDir, 'identity.json');
  /** @type {{ accountId: string, accountSecret: string, createdAtMs: number } | null} */
  let identity = null;
  let initialized = false;

  async function ensureInit() {
    if (initialized) return;
    await mkdir(sharesDir, { recursive: true });
    if (storage) {
      const parsed = await storage.get(SHARE_IDENTITY_KEY);
      if (parsed && typeof parsed.accountId === 'string' && typeof parsed.accountSecret === 'string') {
        identity = {
          accountId: parsed.accountId,
          accountSecret: parsed.accountSecret,
          createdAtMs: Number(parsed.createdAtMs) || Date.now(),
        };
      }
    }
    if (!identity && existsSync(identityPath)) {
      try {
        const parsed = JSON.parse(await readFile(identityPath, 'utf8'));
        if (parsed && typeof parsed.accountId === 'string' && typeof parsed.accountSecret === 'string') {
          identity = {
            accountId: parsed.accountId,
            accountSecret: parsed.accountSecret,
            createdAtMs: Number(parsed.createdAtMs) || Date.now(),
          };
        }
      } catch {
        identity = null;
      }
    }
    if (!identity) {
      identity = {
        accountId: `u_${randomBytes(6).toString('hex')}`,
        accountSecret: randomBytes(32).toString('hex'),
        createdAtMs: Date.now(),
      };
      if (storage) {
        await storage.set(SHARE_IDENTITY_KEY, identity);
      }
      await writeTextAtomic(identityPath, JSON.stringify(identity, null, 2));
    }
    initialized = true;
  }

  /**
   * @returns {Promise<{ accountId: string, accountSecret: string, createdAtMs: number }>}
   */
  async function getIdentity() {
    await ensureInit();
    // @ts-ignore ensured above
    return identity;
  }

  /**
   * @param {string} code
   */
  async function readShare(code) {
    assertShareCode(code);
    if (storage) {
      const parsed = await storage.get(`${SHARE_DOC_PREFIX}${code}`);
      if (parsed && parsed.code === code) return parsed;
      return null;
    }
    try {
      const raw = await readFile(join(sharesDir, `${code}.json`), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.code === code) return parsed;
      return null;
    } catch {
      return null;
    }
  }

  /**
   * @param {any} share
   */
  async function writeShare(share) {
    assertShareCode(share.code);
    if (storage) {
      await storage.set(`${SHARE_DOC_PREFIX}${share.code}`, share);
    }
    await writeTextAtomic(join(sharesDir, `${share.code}.json`), JSON.stringify(share, null, 2));
    return share;
  }

  async function readAllShares() {
    await ensureInit();
    if (storage) {
      const entries = await storage.list(SHARE_DOC_PREFIX);
      const out = [];
      for (const entry of entries) {
        const parsed = entry?.value;
        if (parsed && typeof parsed.code === 'string' && SHARE_CODE_RE.test(parsed.code)) {
          out.push(parsed);
        }
      }
      return out.sort((a, b) => (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0));
    }
    const files = await readdir(sharesDir);
    /** @type {any[]} */
    const out = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(await readFile(join(sharesDir, file), 'utf8'));
        if (parsed && typeof parsed.code === 'string' && SHARE_CODE_RE.test(parsed.code)) {
          out.push(parsed);
        }
      } catch {
        // Ignore half-written temp remnants
      }
    }
    return out.sort((a, b) => (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0));
  }

  /**
   * Public card of a case — never includes the full snapshot.
   * @param {any} share
   */
  function toSummary(share) {
    return {
      code: share.code,
      title: share.title,
      summary: share.summary,
      tags: share.tags || [],
      stats: share.stats || { trunks: 0, branches: 0, keypoints: 0, merges: 0 },
      cover: share.cover || { theme: 'blueprint', viewMode: 'canvas', trunkDirection: 'vertical' },
      boardId: share.boardId,
      scope: share.scope,
      publisher: share.publisher,
      createdAtMs: share.createdAtMs,
      updatedAtMs: share.updatedAtMs,
      views: share.views || 0,
      imports: share.imports || 0,
    };
  }

  return {
    /**
     * @param {{ ownerId?: string | null }} [opts]
     * @returns {Promise<{ accountId: string, handle: string, createdAtMs: number }>}
     */
    async whoAmI(opts = {}) {
      const me = await getIdentity();
      const accountId = opts.ownerId || me.accountId;
      return {
        accountId,
        handle: makeAccountId(accountId),
        createdAtMs: me.createdAtMs,
      };
    },

    /**
     * 保存并分享：同一个 (账号, 任务) 永远返回同一个码，重复调用只刷新快照。
     * @param {any} board
     * @param {{ nodeIds?: string[] | null, ownerId?: string | null }} [opts]
     */
    async publish(board, opts = {}) {
      const me = await getIdentity();
      const accountId = opts.ownerId || me.accountId;
      const nodeIds = Array.isArray(opts.nodeIds) && opts.nodeIds.length > 0 ? opts.nodeIds : null;
      const taskKey = buildTaskKey(board.id, nodeIds);
      const code = deriveShareCode(me.accountSecret, accountId, taskKey);
      const existing = await readShare(code);
      const nowMs = Date.now();
      const summary = summarizeBoard(board);
      const snapshot = buildShareSnapshot(board, { nodeIds });

      const share = {
        schemaVersion: 1,
        code,
        accountId,
        taskKey,
        boardId: board.id,
        scope: nodeIds ? 'selection' : 'board',
        title: summary.title,
        summary: summary.summary,
        tags: summary.tags,
        stats: summary.stats,
        cover: snapshot.cover,
        publisher: {
          accountId,
          handle: makeAccountId(accountId),
        },
        createdAtMs: Number(existing?.createdAtMs) || nowMs,
        updatedAtMs: nowMs,
        publishedAtMs: nowMs,
        views: Number(existing?.views) || 0,
        imports: Number(existing?.imports) || 0,
        snapshot,
      };
      await writeShare(share);
      return { share: toSummary(share), url: `/s/${code}`, reused: Boolean(existing) };
    },

    /**
     * 我的案例（当前账号发布的全部案例）。
     * @param {{ ownerId?: string | null }} [opts]
     */
    async listMine(opts = {}) {
      const me = await getIdentity();
      const accountId = opts.ownerId || me.accountId;
      const all = await readAllShares();
      return all.filter((s) => s.accountId === accountId).map(toSummary);
    },

    /**
     * 案例广场（本机已发布案例，或按 ownerId 过滤）。
     * @param {{ ownerId?: string | null }} [opts]
     */
    async listCases(opts = {}) {
      const all = await readAllShares();
      if (opts.ownerId) {
        return all.filter((s) => s.accountId === opts.ownerId).map(toSummary);
      }
      return all.map(toSummary);
    },

    /**
     * @param {string} code
     * @param {{ countView?: boolean }} [opts]
     */
    async getCase(code, opts = {}) {
      const share = await readShare(code);
      if (!share) return null;
      if (opts.countView) {
        share.views = (Number(share.views) || 0) + 1;
        await writeShare(share).catch(() => {});
      }
      return share;
    },

    /**
     * 导入案例：复制成一份新的可继续对话画布，并给案例计一次导入。
     * @param {string} code
     */
    async importCase(code) {
      const share = await readShare(code);
      if (!share) return null;
      share.imports = (Number(share.imports) || 0) + 1;
      await writeShare(share).catch(() => {});
      return { board: boardFromShare(share), share: toSummary(share) };
    },

    /**
     * 取消分享（只允许撤销当前账号自己的案例）。
     * @param {string} code
     * @param {{ ownerId?: string | null }} [opts]
     */
    async unpublish(code, opts = {}) {
      const me = await getIdentity();
      const accountId = opts.ownerId || me.accountId;
      const share = await readShare(code);
      if (!share) return false;
      if (share.accountId !== accountId) {
        const err = new Error('Cannot unpublish a case published by another account');
        // @ts-ignore
        err.code = 'PERMISSION_DENIED';
        throw err;
      }
      if (storage) {
        await storage.del(`${SHARE_DOC_PREFIX}${code}`);
      }
      await rm(join(sharesDir, `${code}.json`), { force: true });
      return true;
    },
  };
}
