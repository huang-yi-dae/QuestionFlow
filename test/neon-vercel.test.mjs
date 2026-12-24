// @ts-check
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createMemoryKvStore,
  createNeonKvStore,
  deriveNeonSqlEndpoint,
} from '../scripts/neon-kv.mjs';
import { startWebServer } from '../scripts/web-server.mjs';

test('createNeonKvStore sends parameterized SQL over Neon HTTPS /sql endpoint with zero deps', async () => {
  const dbUrl = 'postgresql://neondb_owner:secret@ep-cool-pine-123456.us-east-2.aws.neon.tech/neondb?sslmode=require';
  assert.equal(
    deriveNeonSqlEndpoint(dbUrl),
    'https://ep-cool-pine-123456.us-east-2.aws.neon.tech/sql',
  );

  /** @type {Map<string, any>} */
  const table = new Map();
  let schemaCreated = false;
  /** @type {string[]} */
  const seenHeaders = [];

  /** @type {typeof fetch} */
  const mockFetch = async (input, init) => {
    assert.equal(String(input), 'https://ep-cool-pine-123456.us-east-2.aws.neon.tech/sql');
    const headers = /** @type {Record<string, string>} */ (init?.headers || {});
    seenHeaders.push(headers['neon-connection-string']);
    const body = JSON.parse(String(init?.body || '{}'));
    const q = String(body.query || '');
    const params = Array.isArray(body.params) ? body.params : [];

    if (/CREATE TABLE IF NOT EXISTS qf_kv_store/i.test(q)) {
      schemaCreated = true;
      return new Response(JSON.stringify({ rows: [], rowCount: 0 }), { status: 200 });
    }
    if (/SELECT 1 AS ok/i.test(q)) {
      return new Response(JSON.stringify({ rows: [{ ok: 1 }], rowCount: 1 }), { status: 200 });
    }
    if (/INSERT INTO qf_kv_store/i.test(q)) {
      table.set(params[0], JSON.parse(params[1]));
      return new Response(JSON.stringify({ rows: [], rowCount: 1 }), { status: 200 });
    }
    if (/SELECT value FROM qf_kv_store WHERE key = \$1/i.test(q)) {
      const has = table.has(params[0]);
      return new Response(
        JSON.stringify({ rows: has ? [{ value: table.get(params[0]) }] : [], rowCount: has ? 1 : 0 }),
        { status: 200 },
      );
    }
    if (/SELECT key, value FROM qf_kv_store WHERE key LIKE \$1/i.test(q)) {
      const prefix = String(params[0]).replace(/%$/, '').replace(/\\([%_\\])/g, '$1');
      const rows = [];
      for (const [k, v] of table.entries()) {
        if (k.startsWith(prefix)) rows.push({ key: k, value: v });
      }
      return new Response(JSON.stringify({ rows, rowCount: rows.length }), { status: 200 });
    }
    if (/DELETE FROM qf_kv_store WHERE key = \$1/i.test(q)) {
      table.delete(params[0]);
      return new Response(JSON.stringify({ rows: [], rowCount: 1 }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: `Unhandled query: ${q}` }), { status: 400 });
  };

  const kv = createNeonKvStore({ databaseUrl: dbUrl, fetchImpl: mockFetch });
  const ping = await kv.ping();
  assert.equal(ping.ok, true);
  assert.equal(typeof ping.latencyMs, 'number');

  await kv.set('boards/u1/doc/b1', { id: 'b1', title: 'Neon Board' });
  assert.equal(schemaCreated, true);
  assert.deepEqual(await kv.get('boards/u1/doc/b1'), { id: 'b1', title: 'Neon Board' });

  const listed = await kv.list('boards/u1/doc/');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].key, 'boards/u1/doc/b1');

  await kv.del('boards/u1/doc/b1');
  assert.equal(await kv.get('boards/u1/doc/b1'), null);
  assert.ok(seenHeaders.every((h) => h === dbUrl));
});

test('Serverless multi-instance persistence & awaitTurnCompletion survive cold-start swap', async () => {
  const kvStore = createMemoryKvStore();
  const dirA = await mkdtemp(join(tmpdir(), 'qf-vercel-a-'));
  const dirB = await mkdtemp(join(tmpdir(), 'qf-vercel-b-'));
  const sharedEnv = {
    AUTH_SECRET: 'test-vercel-shared-secret-123456',
    VERCEL: '1',
  };

  const srvA = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dirA,
    env: sharedEnv,
    loadEnvFiles: false,
    kvStore,
    awaitTurnCompletion: true,
  });

  let srvB = null;
  try {
    const baseA = `http://127.0.0.1:${srvA.port}`;

    // Health check with DB ping
    const healthRes = await fetch(`${baseA}/healthz?db=1`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.storage, 'memory');
    assert.equal(health.dbOk, true);

    // Register user on instance A
    const regRes = await fetch(`${baseA}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'vercel_user', password: 'password123' }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie') || '';
    const cookieHeader = setCookie.split(';')[0];
    assert.ok(cookieHeader.startsWith('qf_session='));

    // Create board and ask a question (awaitTurnCompletion returns finished node directly)
    const createRes = await fetch(`${baseA}/api/boards`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({ title: 'Neon 持久化测试' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const boardId = created.board.id;

    const askRes = await fetch(`${baseA}/api/boards/${boardId}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({ kind: 'trunk', question: '解释一下什么是事件循环？' }),
    });
    assert.equal(askRes.status, 200);
    const asked = await askRes.json();
    assert.equal(asked.node.status, 'finished');
    assert.ok(asked.node.answerRaw.length > 20);

    // Publish share on instance A
    const shareRes = await fetch(`${baseA}/api/boards/${boardId}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({}),
    });
    assert.equal(shareRes.status, 200);
    const shared = await shareRes.json();
    const code = shared.share.code;

    // Spin up a completely fresh instance B (new empty temp dir, same kvStore)
    srvB = await startWebServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: dirB,
      env: sharedEnv,
      loadEnvFiles: false,
      kvStore,
      awaitTurnCompletion: true,
    });
    const baseB = `http://127.0.0.1:${srvB.port}`;

    // Verify session, quota, board, finished node, and share case all survive on instance B
    const statusRes = await fetch(`${baseB}/api/account/status`, {
      headers: { cookie: cookieHeader },
    });
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.authenticated, true);
    assert.equal(status.user.username, 'vercel_user');
    assert.equal(status.quota.used, 1);

    const boardRes = await fetch(`${baseB}/api/boards/${boardId}`, {
      headers: { cookie: cookieHeader },
    });
    assert.equal(boardRes.status, 200);
    const boardB = await boardRes.json();
    assert.equal(boardB.board.nodes.length, 1);
    assert.equal(boardB.board.nodes[0].status, 'finished');

    const caseRes = await fetch(`${baseB}/api/cases/${code}`);
    assert.equal(caseRes.status, 200);
    const caseB = await caseRes.json();
    assert.equal(caseB.case.code, code);
  } finally {
    await srvA.dispose();
    if (srvB) await srvB.dispose();
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});
