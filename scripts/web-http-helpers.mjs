// @ts-check
/**
 * Shared HTTP, Admin Auth, OAuth Callback HTML & Demo Tutor Helpers for Web Gateway.
 * Keeps `scripts/web-server.mjs` focused on routing, quota orchestration, and proxying.
 */

import { timingSafeEqual } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';

/**
 * Find an available ephemeral loopback port for the internal QuestionFlow server.
 * @returns {Promise<number>}
 */
export function findFreePort() {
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

/**
 * Built-in streaming Demo Tutor fallback when no site provider API key is configured.
 * @param {string} promptText
 */
export function buildDemoReply(promptText) {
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

  const iuiDemoBlock = promptText.includes('Intelligent UI')
    ? [
        '',
        '```qf-ui',
        JSON.stringify({
          type: 'steps',
          title: '机制三步演进（Intelligent UI 演示）',
          steps: [
            { title: '1. 确立不变量', tag: '核心前提', summary: '明确每一层状态转换前后必须恒成立的边界条件。' },
            { title: '2. 评估临界复杂度', tag: '性能拐点', summary: '观察输入规模放大时时间与空间开销的增长曲线。' },
            { title: '3. 工程边界防御', tag: '生产落地', summary: '补充超时、深度熔断与可观测指标，防止极端退化。' },
          ],
        }),
        '```',
      ].join('\n')
    : '';

  return [
    '下面我们沿着主线系统梳理这个主题的核心脉络（当前未配置站点模型 API Key，处于本地演示模式）：',
    '',
    '1. **核心定义**：理解机制首先要抓住 <kp>不变量约束</kp> 与状态流转规则；',
    '2. **运行代价**：重点关注 <kp>临界复杂度</kp> 与极端输入下的退化行为；',
    '3. **工程落地**：配合 <kp>边界防御策略</kp> 与可观测指标保证鲁棒性。',
    iuiDemoBlock,
    '',
    '> 提示：站长可在 `.env` 配置 `STEPFUN_API_KEY`（或任意 `<NAME>_API_KEY`），用户也可随时通过顶部「接入 API」绑定 TokenDance 或自定义 OpenAI 兼容 API。',
  ].join('\n');
}

/**
 * Send JSON response with `no-store` cache header.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {any} payload
 * @param {Record<string, any>} [extraHeaders]
 */
export function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

/**
 * Read bounded raw request body bytes.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<Buffer>}
 */
export function readRawBody(req, maxBytes = 512 * 1024) {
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
      resolveBody(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

/**
 * Read and parse bounded JSON request body.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes]
 */
export async function readJsonBody(req, maxBytes = 256 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('Malformed JSON');
    // @ts-ignore
    err.code = 'INVALID_ARGUMENTS';
    throw err;
  }
}

/** @param {string | undefined} remoteAddress */
export function isLoopbackAddress(remoteAddress) {
  const addr = String(remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * Verify `/admin/api/*` authorization (Bearer token via constant-time compare, or loopback when unset).
 * @param {import('node:http').IncomingMessage} req
 * @param {string} adminToken
 */
export function checkAdminAuth(req, adminToken) {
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

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render minimal OAuth callback completion page (notifies opener popup or redirects to `/board`).
 * @param {{ ok: boolean, title: string, message: string, queryFlag: string }} params
 */
export function renderOAuthCallbackHtml({ ok, title, message, queryFlag }) {
  const safeTitle = escapeHtmlBasic(title);
  const safeMsg = escapeHtmlBasic(message);
  const payload = JSON.stringify({
    type: ok ? 'qf.tokendance.connected' : 'qf.tokendance.error',
    ok,
    message,
  });
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} · QuestionFlow</title>
  <style>
    body { margin: 0; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f4f7fc; color: #161c2d; display: grid; place-items: center; min-height: 100vh; }
    .card { width: min(420px, calc(100% - 32px)); background: #fff; border: 1px solid #dce3f0; border-radius: 14px; padding: 24px 22px; box-shadow: 0 10px 30px rgba(22, 28, 45, 0.08); text-align: center; }
    h1 { margin: 0 0 8px; font-size: 18px; color: ${ok ? '#08a652' : '#df3b53'}; }
    p { margin: 0 0 18px; font-size: 14px; line-height: 1.6; color: #55607a; }
    a { display: inline-block; padding: 8px 18px; border-radius: 8px; background: #1d4ed8; color: #fff; text-decoration: none; font-size: 13.5px; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeMsg}</p>
    <a href="/board?${escapeHtmlBasic(queryFlag)}">返回 QuestionFlow 画布</a>
  </div>
  <script>
    (function () {
      var data = ${payload};
      if (window.opener && !window.opener.closed) {
        try { window.opener.postMessage(data, window.location.origin); } catch (e) {}
        setTimeout(function () { window.close(); }, ${ok ? 450 : 1800});
      } else {
        setTimeout(function () { window.location.replace('/board?${escapeHtmlBasic(queryFlag)}'); }, ${ok ? 650 : 2200});
      }
    })();
  </script>
</body>
</html>`;
}
