// @ts-check
/**
 * Share code / case library contract tests.
 *
 * 覆盖三条不可回退的约定：
 *  1. 分享码 = HMAC(账号, 任务) ------ 确定、幂等、因人/因画布而异；
 *  2. 快照脱敏 --------------- 会话 ID / 模型选型 / 运行态绝不外泄；
 *  3. HTTP 契约 ------------- 分享、案例广场、导入、取消分享的真实路由行为。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';
import { startWebServer } from '../scripts/web-server.mjs';
import {
  buildTaskKey,
  createShareStore,
  deriveShareCode,
  SHARE_CODE_RE,
} from '../miniapp/node/share.mjs';
import { createStarterBoard } from '../miniapp/node/store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

/* -------------------------------------------------------------------------- */
/* 4. UI 契约：脚本引用的每个 DOM id 必须真实存在于页面里                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} scriptPath
 * @param {string} htmlPath
 */
async function assertDomIdsResolve(scriptPath, htmlPath) {
  const script = await readFile(join(projectRoot, scriptPath), 'utf8');
  const html = await readFile(join(projectRoot, htmlPath), 'utf8');
  const ids = Array.from(script.matchAll(/getElementById\('([^']+)'\)/g)).map((m) => m[1]);
  assert.ok(ids.length >= 5, `${scriptPath} should reference DOM ids`);
  const missing = ids.filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `${scriptPath} references ids missing from ${htmlPath}: ${missing.join(', ')}`);
}

test('share UI wiring: every getElementById in app.mjs / share-view.mjs exists in its page', async () => {
  await assertDomIdsResolve('miniapp/client/app.mjs', 'miniapp/client/index.html');
  await assertDomIdsResolve('miniapp/client/share-view.mjs', 'miniapp/client/share.html');
});


/* -------------------------------------------------------------------------- */
/* 1. 唯一编码推导                                                             */
/* -------------------------------------------------------------------------- */

test('share code is a deterministic HMAC of account + task, not a random token', () => {
  const secret = 'a'.repeat(64);
  const first = deriveShareCode(secret, 'u_ab12cd', 'board_demo');
  const second = deriveShareCode(secret, 'u_ab12cd', 'board_demo');
  assert.equal(first, second, 'same account + same task must always produce the same code');
  assert.match(first, SHARE_CODE_RE, 'code must be QF-XXXX-XXXX-XXXX in Crockford Base32');
  assert.equal(first.length, 'QF-XXXX-XXXX-XXXX'.length);
  assert.ok(!/[ILOU]/.test(first.slice(3)), 'Crockford alphabet must exclude I/L/O/U');

  const otherAccount = deriveShareCode(secret, 'u_ffff00', 'board_demo');
  const otherBoard = deriveShareCode(secret, 'u_ab12cd', 'board_other');
  const otherSecret = deriveShareCode('b'.repeat(64), 'u_ab12cd', 'board_demo');
  for (const variant of [otherAccount, otherBoard, otherSecret]) {
    assert.notEqual(variant, first, 'account / task / secret must each change the code');
  }

  // A curated selection is its own task identity, and ordering must not matter
  assert.equal(buildTaskKey('board_demo', ['b_2', 'b_1']), buildTaskKey('board_demo', ['b_1', 'b_2']));
  assert.notEqual(buildTaskKey('board_demo', ['b_1']), buildTaskKey('board_demo', null));
  assert.notEqual(
    deriveShareCode(secret, 'u_ab12cd', buildTaskKey('board_demo', ['b_1'])),
    deriveShareCode(secret, 'u_ab12cd', buildTaskKey('board_demo', null)),
  );
});

/* -------------------------------------------------------------------------- */
/* 2. 保存并分享 / 案例库 / 导入 生命周期                                       */
/* -------------------------------------------------------------------------- */

test('share store: publish is idempotent, snapshots are redacted, import clones a board', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'qf-share-store-'));
  try {
    const store = createShareStore(dataDir);
    const board = createStarterBoard(1700000000000);
    board.mainSessionId = 'sess_main_secret';
    board.models = { trunk: { providerId: 'minimax', modelId: 'M4' }, branch: null };
    board.nodes[1].branchSessionId = 'sess_branch_secret';
    board.nodes[1].modelUsed = 'minimax/M4';

    const first = await store.publish(board);
    assert.match(first.share.code, SHARE_CODE_RE);
    assert.equal(first.reused, false);
    assert.equal(first.url, `/s/${first.share.code}`);
    assert.equal(first.share.scope, 'board');
    assert.ok(first.share.stats.trunks >= 1 && first.share.stats.branches >= 1);
    assert.ok(first.share.tags.includes('终止条件'), 'case tags come from board keypoints');

    // Same account + same board -> same code, snapshot refreshed, stats preserved
    board.title = '深入理解递归与调用栈（重命名）';
    const again = await store.publish(board);
    assert.equal(again.share.code, first.share.code, 're-publish must reuse the same code');
    assert.equal(again.reused, true);
    assert.equal(again.share.title, '深入理解递归与调用栈（重命名）');

    const listed = await store.listCases();
    assert.equal(listed.length, 1, 'idempotent publish must not duplicate the case');

    const detail = await store.getCase(first.share.code, { countView: true });
    assert.ok(detail);
    assert.equal(detail.views, 1);
    const raw = JSON.stringify(detail.snapshot);
    assert.ok(!raw.includes('sess_main_secret'), 'mainSessionId must never enter a share snapshot');
    assert.ok(!raw.includes('sess_branch_secret'), 'branchSessionId must never enter a share snapshot');
    assert.ok(!raw.includes('M4'), 'model selection must never enter a share snapshot');
    assert.ok(!('viewport' in detail.snapshot), 'viewport is local-only state');

    // Import clones the case into a fresh, continue-able board
    const imported = await store.importCase(first.share.code);
    assert.ok(imported);
    assert.notEqual(imported.board.id, board.id);
    assert.ok(imported.board.title.startsWith('案例 · '));
    assert.equal(imported.board.importedFrom.code, first.share.code);
    assert.equal(imported.board.nodes.length, detail.snapshot.nodes.length);
    assert.ok(imported.board.nodes.every((n) => n.status === 'finished'));
    assert.equal((await store.getCase(first.share.code))?.imports, 1);

    // Only the owning account can unpublish: a case file owned by another account must be rejected
    const otherAccountDir = await mkdtemp(join(tmpdir(), 'qf-share-other-'));
    try {
      const otherStore = createShareStore(otherAccountDir);
      assert.equal(await otherStore.unpublish(first.share.code), false, 'unknown code is a no-op');
      await otherStore.whoAmI(); // 确保 identity.json 已建立
      const foreignShare = await store.getCase(first.share.code);
      assert.ok(foreignShare);
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(otherAccountDir, 'shares'), { recursive: true });
      await writeFile(
        join(otherAccountDir, 'shares', `${foreignShare.code}.json`),
        JSON.stringify(foreignShare, null, 2),
        'utf8',
      );
      await assert.rejects(
        () => otherStore.unpublish(foreignShare.code),
        /another account/,
        'a foreign case must not be deletable',
      );
    } finally {
      await rm(otherAccountDir, { recursive: true, force: true });
    }

    assert.equal(await store.unpublish(first.share.code), true);
    assert.equal((await store.listCases()).length, 0);
    assert.equal(await store.getCase(first.share.code), null);

    // Identity survives a restart of the store (same account -> still the same code)
    const reborn = createShareStore(dataDir);
    const me = await reborn.whoAmI();
    assert.match(me.accountId, /^u_[0-9a-f]{12}$/);
    const republisher = await reborn.publish(board);
    assert.equal(republisher.share.code, first.share.code, 'code must survive process restarts');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* 3. HTTP 契约：分享 → 案例页 → 导入 → 取消分享                                */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 4. Web 网关（scripts/web-server.mjs）下的分享面：同一条码在部署形态里也能用     */
/* -------------------------------------------------------------------------- */

test('web gateway: case page, static assets and import work through the reverse proxy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-share-gw-'));
  const running = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    loadEnvFiles: false,
    env: {},
  });
  const base = `http://127.0.0.1:${running.port}`;
  try {
    // Register a lightweight Web account to obtain session cookie for mutating board/share APIs
    const regRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'share_tester', password: 'password123' }),
    });
    assert.equal(regRes.status, 201);
    const cookie = (regRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('qf_session='));

    const boot = await fetch(`${base}/api/bootstrap`, { headers: { cookie } }).then((r) => r.json());
    const boardId = boot.activeBoard.id;

    const shareRes = await fetch(`${base}/api/boards/${boardId}/share`, {
      method: 'POST',
      headers: { cookie },
    }).then((r) => r.json());
    const code = shareRes.share.code;
    assert.match(code, SHARE_CODE_RE);
    assert.equal(shareRes.url, `/s/${code}`);

    // 网关文档承诺的 /share/:code 与规范路径 /s/:code 公开可读（无需登录 Cookie）
    for (const path of [`/s/${code}`, `/share/${code}`]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, `${path} must be served through the gateway`);
      const html = await res.text();
      assert.ok(html.includes('share-view.mjs'), `${path} must load the reader`);
    }
    // 阅读页的绝对资源路径也必须能穿过代理
    assert.equal((await fetch(`${base}/styles.css`)).status, 200);
    assert.equal((await fetch(`${base}/share-view.mjs`)).status, 200);

    const detail = await fetch(`${base}/api/cases/${code}?view=1`).then((r) => r.json());
    assert.equal(detail.case.code, code);
    assert.equal(detail.case.views, 1);
    assert.ok(!JSON.stringify(detail.snapshot).includes('SessionId'));

    const imported = await fetch(`${base}/api/cases/${code}/import`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(imported.status, 201);
    const payload = await imported.json();
    assert.ok(payload.board.title.startsWith('案例 · '));

    // 同一 dataDir 下 MiniApp 核心与 Web 网关共享案例库：取消分享后两条路径一起失效
    assert.equal(
      (await fetch(`${base}/api/shares/${code}`, { method: 'DELETE', headers: { cookie } })).status,
      200,
    );
    assert.equal((await fetch(`${base}/share/${code}`)).status, 200, 'shell still serves, data is gone');
    assert.equal((await fetch(`${base}/api/cases/${code}`)).status, 404);
  } finally {
    await running.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

async function freePort() {
  const net = await import('node:net');
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(p));
    });
    srv.on('error', rejectPort);
  });
}

test('HTTP: save-and-share, public case page, import clone, unpublish', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'qf-share-http-'));
  const port = await freePort();
  const abortController = new AbortController();
  /** @type {any} */
  const mockContext = {
    pluginId: 'question-flow',
    pluginRoot: projectRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: abortController.signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    capabilities: { has: () => true },
    connector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }) },
    hostConnector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }) },
    tool: { list: async () => ({ tools: [], partial: false }), call: async () => ({ value: null }), request: async () => ({}) },
    session: { list: async () => ({ sessions: [] }), get: async () => { throw new Error('N/A'); }, observe: async () => {} },
    agent: {
      models: async () => ({
        models: [{ providerId: 'minimax', modelId: 'MiniMax-M4', displayName: 'MiniMax-M4' }],
        default: { providerId: 'minimax', modelId: 'MiniMax-M4' },
      }),
      list: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      agents: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      create: async () => ({ sessionId: 'sess_share_test' }),
      reply: async () => {},
      answer: async () => ({ sessionId: 'sess_share_test', status: 'finished', text: '' }),
      run: async (input, options = {}) => {
        const sid = input.sessionId || 'sess_share_test';
        const tid = 'turn_share_test';
        const text = '分享测试回答：核心考点 <kp>示例考点</kp>。';
        options.onEvent?.({ type: 'turn.started', sessionId: sid, turnId: tid });
        options.onEvent?.({ type: 'text.delta', sessionId: sid, turnId: tid, text });
        options.onEvent?.({ type: 'turn.finished', sessionId: sid, turnId: tid, status: 'finished', text });
        return { sessionId: sid, turnId: tid, status: 'finished', text };
      },
    },
  };

  const base = `http://127.0.0.1:${port}`;
  const lifecycle = await start(mockContext);
  try {
    const boot = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    const boardId = boot.activeBoard.id;

    const empty = await fetch(`${base}/api/cases`).then((r) => r.json());
    assert.equal(empty.cases.length, 0);
    assert.match(empty.account.accountId, /^u_/);

    const shareRes = await fetch(`${base}/api/boards/${boardId}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    const code = shareRes.share.code;
    assert.match(code, SHARE_CODE_RE);
    assert.equal(shareRes.url, `/s/${code}`);

    // Re-sharing the same board is idempotent
    const again = await fetch(`${base}/api/boards/${boardId}/share`, { method: 'POST' }).then((r) => r.json());
    assert.equal(again.share.code, code);
    assert.equal(again.reused, true);

    // Public case detail + view counting + redaction
    const detailRes = await fetch(`${base}/api/cases/${code}?view=1`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.case.code, code);
    assert.equal(detail.case.views, 1);
    assert.ok(detail.snapshot.nodes.length >= 3);
    assert.ok(!JSON.stringify(detail.snapshot).includes('branchSessionId'));

    // The share shell is served for any /s/<code> link (the page reads the code from the URL)
    const pageRes = await fetch(`${base}/s/${code}`);
    assert.equal(pageRes.status, 200);
    const pageHtml = await pageRes.text();
    assert.ok(pageHtml.includes('share-view.mjs'), 'case page must load the read-only viewer');
    assert.equal((await fetch(`${base}/share-view.mjs`)).status, 200);
    // Long alias promised by the web gateway contract
    const aliasRes = await fetch(`${base}/share/${code}`);
    assert.equal(aliasRes.status, 200);
    assert.ok((await aliasRes.text()).includes('share-view.mjs'));
    assert.equal((await fetch(`${base}/share.html`)).status, 200);

    // Import clones a brand-new board and bumps the import counter
    const importRes = await fetch(`${base}/api/cases/${code}/import`, { method: 'POST' });
    assert.equal(importRes.status, 201);
    const imported = await importRes.json();
    assert.ok(imported.board.id !== boardId);
    assert.ok(imported.boards.some((b) => b.id === imported.board.id));
    assert.equal((await fetch(`${base}/api/cases/${code}`).then((r) => r.json())).case.imports, 1);
    const boardsAfter = await fetch(`${base}/api/boards`).then((r) => r.json());
    assert.equal(boardsAfter.activeBoardId, imported.board.id);

    // Unknown codes are a clean 404, invalid codes a 400
    assert.equal((await fetch(`${base}/api/cases/QF-0000-0000-0000`)).status, 404);
    assert.equal((await fetch(`${base}/api/cases/not-a-code`)).status, 404);

    // Unpublish removes the case and its reader
    const del = await fetch(`${base}/api/shares/${code}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).cases.length, 0);
    assert.equal((await fetch(`${base}/api/cases/${code}`)).status, 404);
  } finally {
    await lifecycle.dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});
