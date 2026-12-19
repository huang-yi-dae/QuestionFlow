// @ts-check
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeBoardLayout,
  computeRadialLayout,
  hitTestLassoPolygon,
  LAYOUT_METRICS,
} from '../miniapp/client/canvas-layout-lasso.mjs';
import { normalizeStreamingKpText, renderAnswerHtml } from '../miniapp/client/kp-parser.mjs';
import {
  compileTurnPlan,
  extractKeypointsFromText,
  resolveMergedBranches,
} from '../miniapp/node/context-compiler.mjs';
import { start } from '../miniapp/node/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

/* -------------------------------------------------------------------------- */
/* 1. MiniMax Code Package Manifest Contract Tests                            */
/* -------------------------------------------------------------------------- */

test('MiniMax Code Mini App manifests satisfy strict schemaVersion 2 & 3.1.20+ rules', async () => {
  const pkg = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg), ['mcode'], 'Root package.json must only contain mcode block');
  assert.equal(pkg.mcode.schemaVersion, 2);
  assert.equal(pkg.mcode.miniApp, './miniapp/miniapp.json');

  const pluginManifest = JSON.parse(
    await readFile(join(projectRoot, '.minimax-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(pluginManifest.schemaVersion, 1);
  assert.match(pluginManifest.name, /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
  assert.equal(pluginManifest.icon, 'icon.png');
  assert.ok(existsSync(join(projectRoot, 'icon.png')), 'icon.png must exist at package root');

  const iconBytes = await readFile(join(projectRoot, 'icon.png'));
  assert.deepEqual(
    Array.from(iconBytes.subarray(0, 8)),
    [137, 80, 78, 71, 13, 10, 26, 10],
    'icon.png must have valid PNG magic signature',
  );

  const miniappManifest = JSON.parse(
    await readFile(join(projectRoot, 'miniapp', 'miniapp.json'), 'utf8'),
  );
  assert.equal(miniappManifest.schemaVersion, 1);
  assert.equal(miniappManifest.engines?.mcode, '>=3.1.20');
  assert.deepEqual(miniappManifest.permissions, { agent: ['run'] });
  assert.equal(miniappManifest.surface.path, '/board');
  assert.ok(existsSync(join(projectRoot, miniappManifest.runtime.entry)));
});

/* -------------------------------------------------------------------------- */
/* 2. Streaming `<kp>` Keypoint Parser & XSS Safety Tests                     */
/* -------------------------------------------------------------------------- */

test('kp-parser handles arbitrary streaming tag splits without leaking raw `<kp` tags', () => {
  const target = '递归的核心是 <kp>终止条件</kp> 与 <kp>调用栈帧</kp>！';
  for (let cut = 1; cut <= target.length; cut++) {
    const partial = target.slice(0, cut);
    const html = renderAnswerHtml(partial, { isStreaming: cut < target.length });
    assert.ok(!html.includes('&lt;kp'), `Leaked escaped <kp at cut=${cut}: ${html}`);
    assert.ok(!html.includes('<kp>'), `Leaked raw <kp> at cut=${cut}: ${html}`);
    assert.ok(!html.includes('&lt;/kp'), `Leaked escaped </kp at cut=${cut}: ${html}`);
  }

  // Preserves math inequalities `<` when not a `<kp>` tag
  const mathHtml = renderAnswerHtml('当 `x < 0` 或 a < b 时停止，<script>alert(1)</script>', {
    isStreaming: false,
  });
  assert.ok(mathHtml.includes('a &lt; b'));
  assert.ok(!mathHtml.includes('<script>'), 'XSS script tag must be escaped');

  // Keypoint extraction ignores `<kp>` inside fenced code blocks
  const extracted = extractKeypointsFromText(
    '正文考点 <kp>尾递归</kp>\n```js\nconst s = "<kp>代码内伪考点</kp>";\n```\n以及 <kp>尾递归</kp>、<kp>栈帧</kp>',
  );
  assert.deepEqual(extracted, ['尾递归', '栈帧']);
  assert.equal(normalizeStreamingKpText('测试 <k', true), '测试 ');
});

/* -------------------------------------------------------------------------- */
/* 3. Dual-Tier Session Isolation & DAG Context Compiler Tests                */
/* -------------------------------------------------------------------------- */

test('context-compiler isolates branch sessions from mainSessionId and adds orphan breadcrumbs on merge', () => {
  const board = {
    id: 'board_t1',
    mainSessionId: 'sess_main_001',
    nodes: [
      {
        id: 'm_1',
        kind: 'trunk',
        parentId: null,
        trunkRootId: 'm_1',
        question: '讲讲 Raft 选举',
        answerRaw: 'Raft 包含 <kp>Term 任期</kp> 和 <kp>心跳超时</kp>。',
        status: 'finished',
        createdAtMs: 1000,
      },
      {
        id: 'b_1',
        kind: 'branch',
        parentId: 'm_1',
        trunkRootId: 'm_1',
        anchorKeypoint: 'Term 任期',
        branchSessionId: 'sess_branch_a',
        branchSessionTurn: 1,
        question: 'Term 任期号是怎么递增的？',
        answerRaw: '每次发起选举时递增 1。',
        status: 'finished',
        createdAtMs: 2000,
      },
      {
        id: 'b_1_1',
        kind: 'branch',
        parentId: 'b_1',
        trunkRootId: 'm_1',
        anchorKeypoint: null,
        branchSessionId: 'sess_branch_a',
        branchSessionTurn: 2,
        question: '那遇到更高任期号它会怎么办？',
        answerRaw: '立即退回 Follower 并更新本地 Term。',
        status: 'finished',
        createdAtMs: 3000,
      },
      {
        id: 'm_2',
        kind: 'trunk',
        parentId: 'm_1',
        trunkRootId: 'm_2',
        question: '接着讲日志复制',
        answerRaw: 'Leader 接收客户端写入并广播 AppendEntries。',
        status: 'finished',
        createdAtMs: 4000,
      },
    ],
  };

  // A. Forking a new branch from earlier Trunk `m_1` MUST NOT leak `m_2` and MUST NOT touch `sess_main_001`
  const forkFromM1 = compileTurnPlan(board, {
    kind: 'branch',
    parentId: 'm_1',
    anchorKeypoint: '心跳超时',
    question: '心跳超时为什么要随机化？',
  });
  assert.equal(forkFromM1.reuseSessionId, undefined, 'Must create isolated branch session');
  assert.equal(forkFromM1.trunkRootId, 'm_1');
  const forkPrompt = forkFromM1.buildPrompt();
  assert.ok(forkPrompt.includes('讲讲 Raft 选举'));
  assert.ok(!forkPrompt.includes('接着讲日志复制'), 'Must not leak later trunk m_2 into m_1 branch');

  // B. Continuing linearly from leaf `b_1_1` reuses `sess_branch_a`
  const continueLeaf = compileTurnPlan(board, {
    kind: 'branch',
    parentId: 'b_1_1',
    question: '退回 Follower 后投票记录清空吗？',
  });
  assert.equal(continueLeaf.reuseSessionId, 'sess_branch_a');
  assert.equal(continueLeaf.nextSessionTurn, 3);

  // C. Forking a SECOND parallel sibling child from `b_1` (already advanced by `b_1_1`) starts a fresh session!
  const parallelSubFork = compileTurnPlan(board, {
    kind: 'branch',
    parentId: 'b_1',
    question: '任期号会溢出吗？',
  });
  assert.equal(
    parallelSubFork.reuseSessionId,
    undefined,
    'Parallel sibling sub-branch must not collide with b_1_1 session',
  );
  assert.ok(parallelSubFork.buildPrompt().includes('Term 任期号是怎么递增的？'));

  // D. Fast-Forward Trunk `m_3` reuses `sess_main_001` with zero branch noise
  const fastForwardTrunk = compileTurnPlan(board, {
    kind: 'trunk',
    question: '安全性约束有哪些？',
    mergedFromIds: [],
  });
  assert.equal(fastForwardTrunk.reuseSessionId, 'sess_main_001');
  assert.ok(!fastForwardTrunk.buildPrompt().includes('merged_branch_notes'));

  // E. Orphan Lasso Cherry-Pick: user circles ONLY grandchild `b_1_1` (skipping `b_1`)
  const resolved = resolveMergedBranches(board, ['b_1_1']);
  assert.equal(resolved.length, 1);
  assert.ok(
    resolved[0].breadcrumb.includes('Term 任期') &&
      resolved[0].breadcrumb.includes('Term 任期号是怎么递增的'),
    `Orphan grandchild must carry ancestor breadcrumb, got: ${resolved[0].breadcrumb}`,
  );
});

/* -------------------------------------------------------------------------- */
/* 4. Spine Auto-Layout Non-Overlap & Polygon Lasso Geometry Tests            */
/* -------------------------------------------------------------------------- */

test('canvas-layout-lasso prevents trunk/branch overlap and accurately hit-tests lasso polygons', () => {
  const nodes = [
    { id: 'm_1', kind: 'trunk', parentId: null, trunkRootId: 'm_1', collapsedBranches: false },
    { id: 'b_1', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1' },
    { id: 'b_2', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1' },
    { id: 'b_2_1', kind: 'branch', parentId: 'b_2', trunkRootId: 'm_1' },
    {
      id: 'm_2',
      kind: 'trunk',
      parentId: 'm_1',
      trunkRootId: 'm_2',
      mergedFromIds: ['b_2_1'],
      collapsedBranches: false,
    },
  ];
  const heights = new Map([
    ['m_1', 220],
    ['b_1', 200],
    ['b_2', 240],
    ['b_2_1', 260],
    ['m_2', 210],
  ]);

  const layout = computeBoardLayout(nodes, heights);
  const m1 = layout.boxes.get('m_1');
  const b1 = layout.boxes.get('b_1');
  const b21 = layout.boxes.get('b_2_1');
  const m2 = layout.boxes.get('m_2');

  assert.ok(m1 && b1 && b21 && m2);
  // 92px corridor preserved between Trunk right edge and Depth-1 Branch left edge
  assert.equal(b1.x - (m1.x + m1.width), LAYOUT_METRICS.CORRIDOR_GAP_X);
  // m_2 pushed strictly below the entire tall branch subtree of m_1
  assert.ok(
    m2.y >= b21.y + b21.height + LAYOUT_METRICS.TRUNK_GAP_Y,
    `m_2.y (${m2.y}) must be below tallest branch bottom (${b21.y + b21.height})`,
  );
  assert.ok(layout.edges.some((e) => e.kind === 'merge' && e.fromId === 'b_2_1' && e.toId === 'm_2'));

  // Freehand Lasso polygon covering `b_2_1` and sweeping across `m_1`
  const lassoOverAll = [
    { x: -20, y: -20 },
    { x: 1600, y: -20 },
    { x: 1600, y: 900 },
    { x: -20, y: 900 },
  ];
  const hitsAll = hitTestLassoPolygon(lassoOverAll, layout.boxes);
  assert.deepEqual(
    hitsAll.sort(),
    ['b_1', 'b_2', 'b_2_1'],
    'Lasso must capture branch micro-nodes and exclude trunk nodes',
  );

  // Narrow lasso circling only `b_2_1`
  const lassoOnlyGrandchild = [
    { x: b21.x - 10, y: b21.y - 10 },
    { x: b21.x + b21.width + 10, y: b21.y - 10 },
    { x: b21.x + b21.width + 10, y: b21.y + b21.height + 10 },
    { x: b21.x - 10, y: b21.y + b21.height + 10 },
  ];
  assert.deepEqual(hitTestLassoPolygon(lassoOnlyGrandchild, layout.boxes), ['b_2_1']);

  // Horizontal trunk mode verification
  const hLayout = computeBoardLayout(nodes, heights, 'horizontal');
  const hm1 = hLayout.boxes.get('m_1');
  const hm2 = hLayout.boxes.get('m_2');
  const hb1 = hLayout.boxes.get('b_1');
  assert.ok(hm1 && hm2 && hb1);
  assert.ok(hm2.x > hm1.x + hm1.width, 'Horizontal trunk must place m_2 strictly to the right of m_1');
  assert.ok(hb1.y > hm1.y + hm1.height, 'Horizontal trunk must place branches below the trunk rail');
});

test('computeRadialLayout keeps newest 1st-ring branch on the right and pushes older branches left', () => {
  const nodes = [
    { id: 'm_1', kind: 'trunk', parentId: null, trunkRootId: 'm_1', createdAtMs: 100 },
    { id: 'b_1', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1', createdAtMs: 200 },
    { id: 'b_2', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1', createdAtMs: 300 },
    { id: 'b_3', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1', createdAtMs: 400 },
  ];

  // With 3 branches: newest (b_3) is on RIGHT, older (b_1, b_2) are pushed LEFT
  const r3 = computeRadialLayout(nodes, new Map(), 'vertical');
  const tm = r3.boxes.get('m_1');
  const b1 = r3.boxes.get('b_1');
  const b2 = r3.boxes.get('b_2');
  const b3 = r3.boxes.get('b_3');
  assert.ok(tm && b1 && b2 && b3);
  assert.ok(b3.x > tm.x + tm.width, 'Newest branch b_3 must stay strictly on the right of trunk');
  assert.ok(b1.x + b1.width < tm.x, 'Older branch b_1 must be pushed to the left of trunk');
  assert.ok(b2.x + b2.width < tm.x, 'Older branch b_2 must be pushed to the left of trunk');

  // Adding a 4th branch (b_4): b_4 takes RIGHT, and previous newest b_3 shifts LEFT automatically
  nodes.push({ id: 'b_4', kind: 'branch', parentId: 'm_1', trunkRootId: 'm_1', createdAtMs: 500 });
  const r4 = computeRadialLayout(nodes, new Map(), 'vertical');
  const b3After = r4.boxes.get('b_3');
  const b4After = r4.boxes.get('b_4');
  assert.ok(b3After && b4After);
  assert.ok(b4After.x > tm.x + tm.width, 'Newest branch b_4 must always take the rightmost position');
  assert.ok(b3After.x + b3After.width < tm.x, 'Previous newest b_3 must automatically shift left');
});

/* -------------------------------------------------------------------------- */
/* 5. End-to-End Node Server + Simulated Host Context Lifecycle Test          */
/* -------------------------------------------------------------------------- */

test('server.mjs end-to-end: bootstrap, fork isolation, child permission reply, lasso squash merge & persistence', async () => {
  const tempDataDir = await mkdtemp(join(tmpdir(), 'qf-e2e-'));
  /** @type {Array<{ sessionId?: string, text: string, model?: any }>} */
  const agentCalls = [];
  /** @type {Array<{ sessionId: string, requestId: string, decision: string }>} */
  const permissionReplies = [];
  let sessionCounter = 0;

  // Pick a random high loopback port via temporary net server
  const net = await import('node:net');
  const freePort = await new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(p));
    });
    srv.on('error', rejectPort);
  });

  const abortController = new AbortController();
  /** @type {any} */
  const mockContext = {
    pluginId: 'question-flow',
    pluginRoot: projectRoot,
    dataDir: tempDataDir,
    listen: { host: '127.0.0.1', port: freePort },
    signal: abortController.signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    capabilities: { has: () => true },
    connector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ invocationId: '1', value: null }) },
    hostConnector: { list: async () => ({ tools: [], partial: false }), call: async () => ({ invocationId: '1', value: null }) },
    tool: { list: async () => ({ tools: [], partial: false }), call: async () => ({ invocationId: '1', kind: 'connector', value: null }), request: async () => ({}) },
    session: { list: async () => ({ sessions: [] }), get: async () => { throw new Error('N/A'); }, observe: async () => {} },
    agent: {
      models: async () => ({
        models: [
          { providerId: 'minimax', modelId: 'MiniMax-M4', displayName: 'MiniMax-M4' },
          { providerId: 'deepseek', modelId: 'DeepSeek-V4.1-Flash', displayName: 'DeepSeek-V4.1-Flash' },
        ],
        default: { providerId: 'minimax', modelId: 'MiniMax-M4' },
      }),
      list: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      agents: async () => ({ agents: [{ name: 'coder', displayName: 'Coder', primary: true }] }),
      create: async () => ({ sessionId: `sess_created_${++sessionCounter}` }),
      reply: async (payload) => {
        permissionReplies.push(payload);
      },
      answer: async () => ({ sessionId: 'sess_1', status: 'finished', text: 'ok' }),
      run: async (input, options = {}) => {
        agentCalls.push({ sessionId: input.sessionId, text: input.text, model: input.model });
        const sid = input.sessionId || `sess_auto_${++sessionCounter}`;
        const tid = `turn_${sessionCounter}`;
        options.onEvent?.({
          type: 'turn.started',
          sessionId: sid,
          turnId: tid,
          model: input.model || { providerId: 'minimax', modelId: 'MiniMax-M4' },
        });

        // Simulate a delegated child permission prompt on the very first trunk turn
        if (agentCalls.length === 1) {
          await new Promise((resolvePerm) => {
            const origReply = mockContext.agent.reply;
            mockContext.agent.reply = async (p) => {
              permissionReplies.push(p);
              mockContext.agent.reply = origReply;
              resolvePerm(undefined);
            };
            options.onEvent?.({
              type: 'permission.requested',
              sessionId: 'child_subagent_session_99',
              turnId: 'child_turn_1',
              requestId: 'perm_req_1',
              toolName: 'bash',
              reason: '尝试查看目录',
            });
          });
        }

        const reply = input.text.includes('浓缩提炼')
          ? '- 已浓缩要点：B+ 树叶子节点双向链表加速范围查询。'
          : '讲解完成：核心考点是 <kp>聚簇索引</kp> 与 <kp>页分裂</kp>。';
        options.onEvent?.({ type: 'text.delta', sessionId: sid, turnId: tid, text: reply.slice(0, 12) });
        options.onEvent?.({ type: 'text.delta', sessionId: sid, turnId: tid, text: reply.slice(12) });
        options.onEvent?.({ type: 'turn.finished', sessionId: sid, turnId: tid, status: 'finished', text: reply });
        return { sessionId: sid, turnId: tid, status: 'finished', text: reply };
      },
    },
  };

  const base = `http://127.0.0.1:${freePort}`;
  let lifecycle = await start(mockContext);

  try {
    // 1. Bootstrap seeds starter board & returns Host model catalog
    const bootRes = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
    assert.equal(bootRes.models.models.length, 2);
    assert.ok(bootRes.activeBoard.nodes.length >= 3);

    // 2. Create fresh board with dual-model assignment (M4 for trunk, DS-Flash for branch)
    const createRes = await fetch(`${base}/api/boards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'MySQL 索引学习',
        trunkModel: { providerId: 'minimax', modelId: 'MiniMax-M4' },
        branchModel: { providerId: 'deepseek', modelId: 'DeepSeek-V4.1-Flash' },
      }),
    }).then((r) => r.json());
    const boardId = createRes.board.id;

    // 3. Start Trunk M1 -> receives child permission ask -> reply `deny` preserving child sessionId without corrupting mainSessionId!
    const askM1 = await fetch(`${base}/api/boards/${boardId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'trunk', question: '为什么 InnoDB 用 B+ 树？' }),
    }).then((r) => r.json());

    // Wait briefly for permission to be registered, then reply `deny`
    await new Promise((r) => setTimeout(r, 35));
    const snapDuringPerm = await fetch(`${base}/api/runs/${askM1.run.runId}`).then((r) => r.json());
    assert.equal(snapDuringPerm.run.pendingPermissions.length, 1);
    assert.equal(snapDuringPerm.run.pendingPermissions[0].sessionId, 'child_subagent_session_99');

    await fetch(`${base}/api/runs/${askM1.run.runId}/permission`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'child_subagent_session_99',
        requestId: 'perm_req_1',
        decision: 'deny',
      }),
    });
    assert.equal(permissionReplies[0].sessionId, 'child_subagent_session_99');

    // Wait for M1 turn settlement
    await waitForRunSettled(base, askM1.run.runId);
    const afterM1 = await fetch(`${base}/api/boards/${boardId}`).then((r) => r.json());
    const mainSessionId = afterM1.board.mainSessionId;
    assert.equal(mainSessionId, 'sess_auto_1', 'Root mainSessionId must not be overwritten by child permission sessionId');
    assert.deepEqual(afterM1.board.nodes[0].keypoints, ['聚簇索引', '页分裂']);

    // 4. Fork two isolated Branch micro-nodes from M1 -> verify they use DS-Flash and DO NOT pass mainSessionId
    const askB1 = await fetch(`${base}/api/boards/${boardId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'branch',
        parentId: askM1.node.id,
        anchorKeypoint: '聚簇索引',
        question: '聚簇索引叶子节点存的是整行数据吗？',
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, askB1.run.runId);

    const askB2 = await fetch(`${base}/api/boards/${boardId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'branch',
        parentId: askM1.node.id,
        anchorKeypoint: '页分裂',
        question: '自增主键能减少页分裂吗？',
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, askB2.run.runId);

    assert.equal(agentCalls[1].sessionId, undefined, 'Branch B1 must not mutate mainSessionId');
    assert.equal(agentCalls[1].model?.modelId, 'DeepSeek-V4.1-Flash', 'Branch must route to configured fast branch model');

    // 5. Lasso Squash Merge `[B1, B2]` back into Trunk M2 -> runs squash pre-pass + continues `mainSessionId`!
    const askM2 = await fetch(`${base}/api/boards/${boardId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'trunk',
        question: '那联合索引的最左前缀原则又是什么？',
        mergedFromIds: [askB1.node.id, askB2.node.id],
        mergeMode: 'squash',
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, askM2.run.runId);

    const m2Call = agentCalls[agentCalls.length - 1];
    assert.equal(m2Call.sessionId, mainSessionId, 'Merged M2 must continue original mainSessionId');
    assert.ok(m2Call.text.includes('<merged_branch_notes mode="squash" count="2">'));
    assert.ok(m2Call.text.includes('已浓缩要点'));

    // 6. Verify Host Reclaim Durability: dispose server (< 2s SLA) & restart on a newly assigned Host port with same `dataDir`
    const t0 = Date.now();
    await lifecycle.dispose();
    assert.ok(Date.now() - t0 < 1800, 'dispose() must complete within Host 2-second limit');

    const freePort2 = await new Promise((resolvePort, rejectPort) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const p = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close(() => resolvePort(p));
      });
      srv.on('error', rejectPort);
    });
    const restartedContext = {
      ...mockContext,
      listen: { host: '127.0.0.1', port: freePort2 },
    };
    lifecycle = await start(restartedContext);
    const restored = await fetch(`http://127.0.0.1:${freePort2}/api/boards/${boardId}`).then((r) =>
      r.json(),
    );
    assert.equal(restored.board.nodes.length, 4);
    assert.equal(restored.board.mainSessionId, mainSessionId);
  } finally {
    await lifecycle.dispose();
    await rm(tempDataDir, { recursive: true, force: true });
  }
});

async function waitForRunSettled(base, runId) {
  for (let i = 0; i < 60; i++) {
    const { run } = await fetch(`${base}/api/runs/${runId}`).then((r) => r.json());
    if (!run.busy) return run;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Run ${runId} did not settle in time`);
}
