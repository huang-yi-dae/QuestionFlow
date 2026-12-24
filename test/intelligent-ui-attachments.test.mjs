// @ts-check
/**
 * Intelligent UI (Declarative `qf-ui` + Sandboxed `qf-widget`),
 * Multimodal & Document Attachments (StepFun / DeepSeek / Local Fallback),
 * and Compact Hover Rail + Homepage Settings Contract Tests.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import {
  buildSandboxedWidgetSrcdoc,
  decodeUtf8Base64,
  renderDeclarativeUiBlock,
} from '../miniapp/client/intelligent-ui.mjs';
import { renderAnswerHtml } from '../miniapp/client/kp-parser.mjs';
import {
  classifyAttachment,
  extractBasicPdfText,
  extractOfficeXmlText,
} from '../miniapp/node/attachments.mjs';
import { compileTurnPlan, extractKeypointsFromText } from '../miniapp/node/context-compiler.mjs';
import { startWebServer } from '../scripts/web-server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');

/**
 * Minimal zero-dependency ZIP builder for creating real `.docx` / `.xlsx` buffers in tests.
 * @param {Record<string, string | Buffer>} files
 */
function buildTestZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const compBuf = deflateRawSync(dataBuf);

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8); // deflate
    lfh.writeUInt32LE(0, 14); // crc ignored by reader
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, compBuf);

    // Central directory header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeOpenAiSseResponse(replyText) {
  const encoder = new TextEncoder();
  const payload =
    `data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}\n\n` +
    `data: [DONE]\n\n`;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function extractCookiePair(setCookie) {
  return String(setCookie || '').split(';')[0].trim();
}

async function waitForRunSettled(base, runId, cookie) {
  for (let i = 0; i < 80; i++) {
    const res = await fetch(`${base}/api/runs/${runId}`, { headers: { cookie } });
    if (res.ok) {
      const { run } = await res.json();
      if (run && !run.busy) return run;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Run ${runId} did not settle`);
}

/* -------------------------------------------------------------------------- */
/* 1. Intelligent UI Streaming Zero-Leak, Declarative Render & Sandbox Tests  */
/* -------------------------------------------------------------------------- */

test('Intelligent UI streams without leaking raw qf-ui/qf-widget source and renders all 4 declarative types', () => {
  const fullAnswer = [
    '先掌握核心考点 <kp>调用栈帧</kp>：',
    '',
    '```qf-ui',
    JSON.stringify({
      type: 'quiz',
      title: '栈帧理解检验',
      question: '函数递归未返回前，栈帧如何管理？',
      options: [
        { id: 'A', text: '按 LIFO 持续压栈', correct: true },
        { id: 'B', text: '立即原地覆盖释放', correct: false },
      ],
      explanation: '每次子调用都会保留独立栈帧直到返回。',
    }),
    '```',
    '',
    '```qf-widget',
    '<!-- title: 递归深度模拟器 -->',
    '<div id="sim"><button onclick="window.qfBridge.askBranch({topic:\'栈溢出\',question:\'为什么会爆栈？\'})">模拟</button></div>',
    '<script>console.log("WIDGET_INTERNAL_SECRET_TOKEN")</script>',
    '```',
  ].join('\n');

  // Verify zero raw JSON/script leakage at EVERY single character cut while streaming!
  const widgetFenceEnd = fullAnswer.lastIndexOf('```');
  for (let cut = 1; cut < widgetFenceEnd; cut++) {
    const partial = fullAnswer.slice(0, cut);
    const html = renderAnswerHtml(partial, { isStreaming: true });
    assert.ok(
      !html.includes('WIDGET_INTERNAL_SECRET_TOKEN'),
      `Widget raw JS leaked while streaming at cut=${cut}`,
    );
    assert.ok(
      !html.includes('&quot;correct&quot;:true'),
      `Declarative JSON leaked while streaming at cut=${cut}`,
    );
  }

  // Final closed render contains interactive quiz + base64 sandboxed widget wrapper
  const finalHtml = renderAnswerHtml(fullAnswer, { isStreaming: false });
  assert.ok(finalHtml.includes('qf-iui-quiz'), 'Should render declarative quiz');
  assert.ok(finalHtml.includes('栈帧理解检验'));
  assert.ok(finalHtml.includes('qf-iui-widget-wrap'), 'Should render sandboxed widget container');
  assert.ok(finalHtml.includes('递归深度模拟器'));
  assert.ok(!finalHtml.includes('<script>console.log'), 'Raw widget script must never execute in parent DOM');

  const b64Match = finalHtml.match(/data-iui-widget-src="([^"]+)"/);
  assert.ok(b64Match?.[1]);
  const decoded = decodeUtf8Base64(b64Match[1]);
  assert.ok(decoded.includes('window.qfBridge.askBranch'));

  // Sandbox srcdoc includes strict offline CSP, theme vars, and qfBridge
  const srcdoc = buildSandboxedWidgetSrcdoc({
    rawHtml: decoded,
    widgetId: 'w_test_1',
    theme: 'marker',
  });
  assert.ok(srcdoc.includes("default-src 'none'"), 'Must enforce strict CSP');
  assert.ok(srcdoc.includes('--qf-indigo: #1d3587'), 'Must inject Marker skin tokens');
  assert.ok(srcdoc.includes('window.qfBridge'));

  // Other declarative types: compare, steps, chart, and malformed JSON graceful fallback
  const compareHtml = renderDeclarativeUiBlock(
    JSON.stringify({
      type: 'compare',
      title: '递归 vs 迭代',
      columns: ['维度', '递归', '迭代'],
      rows: [['空间', 'O(n) 栈帧', 'O(1)']],
      highlightCol: 2,
    }),
  );
  assert.ok(compareHtml.includes('qf-iui-compare') && compareHtml.includes('O(n) 栈帧'));

  const stepsHtml = renderDeclarativeUiBlock(
    JSON.stringify({
      type: 'steps',
      title: 'Raft 选举',
      steps: [
        { title: '超时触发', tag: 'Follower', summary: '心跳超时后转为 Candidate' },
        { title: '赢得多数票', tag: 'Leader', summary: '开始广播心跳' },
      ],
    }),
  );
  assert.ok(stepsHtml.includes('qf-iui-steps') && stepsHtml.includes('赢得多数票'));

  const chartHtml = renderDeclarativeUiBlock(
    JSON.stringify({
      type: 'chart',
      title: '延迟对比',
      unit: 'ms',
      items: [
        { label: '内存命中', value: 1 },
        { label: '磁盘 IO', value: 12 },
      ],
    }),
  );
  assert.ok(chartHtml.includes('qf-iui-chart') && chartHtml.includes('内存命中'));

  const fallbackHtml = renderDeclarativeUiBlock('{ invalid json !!!');
  assert.ok(fallbackHtml.includes('qf-iui-fallback'), 'Broken JSON must degrade gracefully');

  // Keypoints inside qf-ui/qf-widget must not leak into extracted keypoint index
  assert.deepEqual(extractKeypointsFromText(fullAnswer), ['调用栈帧']);

  // Intelligent UI toggle in context-compiler
  const planOn = compileTurnPlan({ nodes: [] }, { kind: 'trunk', question: '讲讲 Raft', intelligentUi: true });
  assert.ok(planOn.buildPrompt().includes('Intelligent UI'));
  const planOff = compileTurnPlan({ nodes: [] }, { kind: 'trunk', question: '讲讲 Raft', intelligentUi: false });
  assert.ok(!planOff.buildPrompt().includes('Intelligent UI'));
});

/* -------------------------------------------------------------------------- */
/* 2. Zero-Dependency Attachment Extraction Unit Tests                        */
/* -------------------------------------------------------------------------- */

test('attachments.mjs extracts text from real ZIP-based .docx/.xlsx and basic PDF without npm deps', () => {
  assert.equal(classifyAttachment('diagram.png', 'image/png').kind, 'image');
  assert.equal(classifyAttachment('paper.pdf', 'application/pdf').kind, 'document');
  assert.equal(classifyAttachment('notes.docx', '').kind, 'document');
  assert.equal(classifyAttachment('main.py', '').kind, 'text');
  assert.throws(() => classifyAttachment('malware.exe', 'application/octet-stream'));

  const docxBuf = buildTestZip({
    'word/document.xml':
      '<w:document><w:body><w:p><w:r><w:t>Hello &amp; 你好 DOCX</w:t></w:r></w:p><w:p><w:r><w:t>第二段要点</w:t></w:r></w:p></w:body></w:document>',
  });
  const docxText = extractOfficeXmlText(docxBuf, '.docx');
  assert.ok(docxText.includes('Hello & 你好 DOCX'));
  assert.ok(docxText.includes('第二段要点'));

  const xlsxBuf = buildTestZip({
    'xl/sharedStrings.xml': '<sst><si><t>指标</t></si><si><t>延迟</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>42</v></c><c><v>99</v></c></row></sheetData></worksheet>',
  });
  const xlsxText = extractOfficeXmlText(xlsxBuf, '.xlsx');
  assert.ok(xlsxText.includes('指标\t延迟'));
  assert.ok(xlsxText.includes('42\t99'));

  const pdfBuf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf (QuestionFlow PDF Text) Tj ET\nendstream\nendobj\n%%EOF',
    'latin1',
  );
  assert.ok(extractBasicPdfText(pdfBuf).includes('QuestionFlow PDF Text'));
});

/* -------------------------------------------------------------------------- */
/* 3. End-to-End Web Server: StepFun / DeepSeek Multimodal & File Dispatch    */
/* -------------------------------------------------------------------------- */

test('Web Server e2e: image_url + StepFun file-extract + DeepSeek /files + isolation + share redaction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qf-att-e2e-'));
  /** @type {Array<{ url: string, messages?: any[] }>} */
  const chatRequests = [];
  let stepfunFilesUploaded = 0;
  let deepseekFilesUploaded = 0;

  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u === 'https://api.stepfun.com/v1/files' && init?.method === 'POST') {
      stepfunFilesUploaded += 1;
      return new Response(JSON.stringify({ id: 'sf-file-101' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u === 'https://api.stepfun.com/v1/files/sf-file-101/content') {
      return new Response(JSON.stringify({ content: '阶跃云端解析出的文档全文摘要' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u === 'https://api.deepseek.com/v1/files' && init?.method === 'POST') {
      deepseekFilesUploaded += 1;
      return new Response(JSON.stringify({ id: 'file-ds-999' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init?.body || '{}'));
      chatRequests.push({ url: u, messages: body.messages });
      return makeOpenAiSseResponse('已收到附件并完成分析：<kp>多模态上下文</kp>。');
    }
    return new Response('not mocked', { status: 404 });
  };

  const running = await startWebServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    loadEnvFiles: false,
    fetchImpl: /** @type {any} */ (mockFetch),
    env: {
      STEPFUN_API_KEY: 'sk-stepfun-mm-1111',
      DEEPSEEK_API_KEY: 'sk-deepseek-mm-2222',
      FREE_QUOTA_LIMIT: '20',
    },
  });
  const base = `http://127.0.0.1:${running.port}`;

  try {
    // Static allowlist serves all modularized client scripts + gzip & ETag 304 caching
    assert.equal((await fetch(`${base}/intelligent-ui.mjs`)).status, 200);
    assert.equal((await fetch(`${base}/onboarding.mjs`)).status, 200);
    assert.equal((await fetch(`${base}/web-account-ui.mjs`)).status, 200);

    const cssRes = await fetch(`${base}/styles.css`, {
      headers: { 'accept-encoding': 'gzip' },
    });
    assert.equal(cssRes.status, 200);
    const etag = cssRes.headers.get('etag');
    assert.ok(etag && etag.startsWith('W/"'), 'Static assets must emit weak ETag');
    const css304 = await fetch(`${base}/styles.css`, {
      headers: { 'if-none-match': etag },
    });
    assert.equal(css304.status, 304, 'Matching If-None-Match must return 304 Not Modified');

    // Guest cannot upload attachment
    const guestUp = await fetch(`${base}/api/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a.txt', dataBase64: Buffer.from('hi').toString('base64') }),
    });
    assert.equal(guestUp.status, 401);

    // Register User A and User B
    const regA = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'att_user_a', password: 'password123' }),
    });
    const cookieA = extractCookiePair(regA.headers.get('set-cookie'));

    const regB = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'att_user_b', password: 'password123' }),
    });
    const cookieB = extractCookiePair(regB.headers.get('set-cookie'));

    const boardA = (
      await fetch(`${base}/api/boards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieA },
        body: JSON.stringify({ title: '多模态附件画布' }),
      }).then((r) => r.json())
    ).board;

    // Upload 1x1 PNG + minimal DOCX
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const upPng = await fetch(`${base}/api/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        name: 'arch.png',
        mimeType: 'image/png',
        dataBase64: tinyPng.toString('base64'),
      }),
    }).then((r) => r.json());
    assert.equal(upPng.attachment.kind, 'image');

    const docxBuf = buildTestZip({
      'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>本地回退正文</w:t></w:r></w:p></w:body></w:document>',
    });
    const upDocx = await fetch(`${base}/api/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        name: 'design.docx',
        dataBase64: docxBuf.toString('base64'),
      }),
    }).then((r) => r.json());
    assert.equal(upDocx.attachment.kind, 'document');
    assert.equal(upDocx.attachment.hasExtractedText, true);

    // User A can fetch thumbnail; User B is isolated (404)
    assert.equal((await fetch(`${base}${upPng.attachment.previewUrl}`, { headers: { cookie: cookieA } })).status, 200);
    assert.equal((await fetch(`${base}${upPng.attachment.previewUrl}`, { headers: { cookie: cookieB } })).status, 404);

    // 1) Ask on StepFun with [PNG, DOCX] -> triggers StepFun file-extract + multimodal image_url
    const askSf = await fetch(`${base}/api/boards/${boardA.id}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '结合图和文档分析架构',
        model: { providerId: 'stepfun', modelId: 'step-1v-8k' },
        attachmentIds: [upPng.attachment.id, upDocx.attachment.id],
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, askSf.run.runId, cookieA);

    assert.equal(stepfunFilesUploaded, 1);
    const sfUserMsg = chatRequests[0].messages?.[0];
    assert.ok(Array.isArray(sfUserMsg.content), 'StepFun request must send OpenAI multimodal content array');
    assert.ok(
      sfUserMsg.content.some((p) => p.type === 'image_url' && p.image_url?.url?.startsWith('data:image/png;base64,')),
    );
    assert.ok(sfUserMsg.content[0].text.includes('阶跃云端解析出的文档全文摘要'));

    // 2) Ask on DeepSeek with [DOCX] -> triggers DeepSeek /files + `{ type: 'file', file: { file_id } }`
    const askDs = await fetch(`${base}/api/boards/${boardA.id}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({
        kind: 'trunk',
        question: '总结这份 Word 文档',
        model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
        attachmentIds: [upDocx.attachment.id],
      }),
    }).then((r) => r.json());
    await waitForRunSettled(base, askDs.run.runId, cookieA);

    assert.equal(deepseekFilesUploaded, 1);
    const dsLastMsg = chatRequests[1].messages?.[chatRequests[1].messages.length - 1];
    assert.ok(Array.isArray(dsLastMsg.content));
    assert.ok(dsLastMsg.content.some((p) => p.type === 'file' && p.file?.file_id === 'file-ds-999'));

    // 3) Share snapshot preserves lightweight attachment metadata and strips raw binary/previewUrl/id
    const shareRes = await fetch(`${base}/api/boards/${boardA.id}/share`, {
      method: 'POST',
      headers: { cookie: cookieA },
    }).then((r) => r.json());
    const caseDetail = await fetch(`${base}/api/cases/${shareRes.share.code}`).then((r) => r.json());
    const sharedAtts = caseDetail.snapshot.nodes[0].attachments;
    assert.equal(sharedAtts.length, 2);
    assert.equal(sharedAtts[0].name, 'arch.png');
    assert.ok(!('id' in sharedAtts[0]) && !('previewUrl' in sharedAtts[0]));
  } finally {
    await running.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* 4. Compact Left Hover Rail & Homepage Settings HTML Contract Test          */
/* -------------------------------------------------------------------------- */

test('index.html collapses sidebar by default and wires compact hover rail (New / History / Settings)', async () => {
  const html = await readFile(join(projectRoot, 'miniapp', 'client', 'index.html'), 'utf8');
  assert.match(html, /<aside[^>]*id="sidebar"[^>]*\bhidden\b/, 'Sidebar must be collapsed by default');
  assert.ok(html.includes('id="quickRail"'));
  assert.ok(html.includes('id="btnRailNew"') && html.includes('Alt+N'));
  assert.ok(html.includes('id="btnRailHistory"') && html.includes('Alt+H'));
  assert.ok(html.includes('id="btnRailSettings"') && html.includes('Alt+,'));
  assert.ok(html.includes('id="settingsModal"'));
  assert.ok(html.includes('id="btnReplayOnboarding"'));
  assert.ok(html.includes('id="onboardingOverlay"') && html.includes('id="onboardingSpotlight"'));
  assert.ok(html.includes('id="btnToggleIntelligentUi"'));
  assert.ok(html.includes('id="btnAttachFile"') && html.includes('id="trunkFileInput"'));
});
