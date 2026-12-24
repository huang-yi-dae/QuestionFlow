// @ts-check
/**
 * Hybrid Dual-Layer Intelligent UI Renderer & Sandboxed Widget Bridge for QuestionFlow.
 *
 * Layer 1 (`qf-ui`): Theme-native declarative learning components (quiz, compare, steps, chart).
 *   Zero iframe, instant rendering, 100% Blueprint/Marker light-mode tokens.
 * Layer 2 (`qf-widget`): Free-form interactive HTML/CSS/SVG/JS widgets rendered inside
 *   `<iframe sandbox="allow-scripts">` (strictly NO `allow-same-origin`!) with injected theme
 *   tokens, ResizeObserver auto-height sync, and `window.qfBridge.askBranch()` canvas integration.
 *
 * Pure ES module: render functions are DOM-free so they run in both Browser and `node:test`.
 */

/**
 * Escape text safely for HTML insertion.
 * @param {any} str
 */
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return ch;
    }
  });
}

/**
 * Fast deterministic FNV-1a 32-bit hash for widget deduplication & iframe reuse across streaming updates.
 * @param {string} input
 */
export function hashUiSource(input) {
  let h = 0x811c9dc5;
  const s = String(input || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `iui_${(h >>> 0).toString(36)}`;
}

/**
 * UTF-8 safe base64 encoder/decoder working identically in Browser and Node.js.
 * @param {string} text
 */
export function encodeUtf8Base64(text) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(String(text || ''), 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(String(text || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

/**
 * @param {string} b64
 */
export function decodeUtf8Base64(b64) {
  if (!b64) return '';
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(b64, 'base64').toString('utf8');
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Streaming placeholder skeleton shown while a `qf-ui` or `qf-widget` fence is still open.
 * Guarantees zero raw JSON/HTML/JS leakage during live SSE token streaming.
 *
 * @param {'qf-ui' | 'qf-widget'} kind
 */
export function renderStreamingUiSkeleton(kind) {
  const isWidget = kind === 'qf-widget';
  const label = isWidget ? '正在构建交互式可视化演示…' : '正在构建交互式学习组件…';
  return `
    <div class="qf-iui-skeleton${isWidget ? ' is-widget' : ''}" role="status" aria-live="polite">
      <div class="qf-iui-skeleton-head">
        <span class="qf-pulse-dot"></span>
        <span>${label}</span>
      </div>
      <div class="qf-iui-skeleton-bars" aria-hidden="true">
        <span style="width: 72%"></span>
        <span style="width: 92%"></span>
        <span style="width: 56%"></span>
      </div>
    </div>
  `.trim();
}

/**
 * Forgiving JSON parser for `qf-ui` blocks (tolerates trailing commas or surrounding prose).
 * @param {string} raw
 * @returns {any | null}
 */
export function parseDeclarativeUiJson(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const cand of candidates) {
    try {
      return JSON.parse(cand);
    } catch {
      try {
        // Strip trailing commas before `}` or `]`
        const cleaned = cand.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(cleaned);
      } catch {}
    }
  }
  return null;
}

/**
 * Render a declarative `quiz` learning block.
 * @param {any} spec
 * @param {{ interactive?: boolean }} opts
 */
function renderQuizBlock(spec, opts) {
  const title = String(spec.title || '随堂自测').slice(0, 60);
  const question = String(spec.question || '').trim();
  const rawOptions = Array.isArray(spec.options) ? spec.options : [];
  if (!question || rawOptions.length < 2) return null;

  const multiple = Boolean(spec.multiple);
  const answerRaw = spec.answer;
  const answerSet = new Set(
    Array.isArray(answerRaw)
      ? answerRaw.map((a) => String(a).trim().toLowerCase())
      : answerRaw !== undefined && answerRaw !== null
        ? [String(answerRaw).trim().toLowerCase()]
        : [],
  );

  const normalizedOpts = rawOptions.slice(0, 8).map((opt, idx) => {
    const letter = String.fromCharCode(65 + idx);
    if (typeof opt === 'string') {
      const isCorrect =
        answerSet.has(letter.toLowerCase()) ||
        answerSet.has(String(idx)) ||
        answerSet.has(opt.trim().toLowerCase());
      return { id: letter, label: letter, text: opt, correct: isCorrect, explanation: '' };
    }
    const id = String(opt?.id || opt?.label || letter).trim() || letter;
    const text = String(opt?.text || opt?.content || opt?.label || '').trim();
    const isCorrect =
      Boolean(opt?.correct) ||
      answerSet.has(id.toLowerCase()) ||
      answerSet.has(letter.toLowerCase()) ||
      answerSet.has(String(idx));
    return {
      id,
      label: String(opt?.label || id).slice(0, 6),
      text,
      correct: isCorrect,
      explanation: String(opt?.explanation || '').trim(),
    };
  });

  const correctIds = normalizedOpts.filter((o) => o.correct).map((o) => o.id);
  const explanation = String(spec.explanation || '').trim();
  const canFork = opts.interactive !== false;
  const askPrompt = `请结合上一节内容，帮我拆解这道自测题为什么选 ${correctIds.join(' / ') || '正确答案'}：「${question}」`;

  return `
    <section class="qf-iui-card qf-iui-quiz" data-iui-type="quiz" data-multiple="${multiple ? '1' : '0'}" data-correct="${esc(correctIds.join(','))}" data-explanation="${esc(explanation)}">
      <header class="qf-iui-head">
        <span class="qf-iui-badge">自测</span>
        <strong class="qf-iui-title">${esc(title)}</strong>
        <span class="qf-iui-sub">${multiple ? '多选' : '单选'}</span>
      </header>
      <div class="qf-iui-quiz-q">${esc(question)}</div>
      <div class="qf-iui-quiz-opts" role="${multiple ? 'group' : 'radiogroup'}">
        ${normalizedOpts
          .map(
            (o) => `
          <button type="button" class="qf-iui-quiz-opt" data-iui-quiz-opt="${esc(o.id)}" data-opt-correct="${o.correct ? '1' : '0'}" data-opt-exp="${esc(o.explanation)}" aria-pressed="false">
            <span class="qf-iui-opt-key">${esc(o.label)}</span>
            <span class="qf-iui-opt-text">${esc(o.text)}</span>
          </button>
        `,
          )
          .join('')}
      </div>
      <div class="qf-iui-quiz-actions">
        <button type="button" class="qf-secondary-btn qf-iui-btn-sm" data-iui-quiz-check>提交检查</button>
        ${
          canFork
            ? `<button type="button" class="qf-ghost-sm" data-iui-ask-topic="${esc(title)}" data-iui-ask-question="${esc(askPrompt)}">围绕此题追问 →</button>`
            : ''
        }
      </div>
      <div class="qf-iui-quiz-feedback" hidden></div>
    </section>
  `.trim();
}

/**
 * Render a declarative `compare` concept matrix block.
 * @param {any} spec
 */
function renderCompareBlock(spec) {
  const title = String(spec.title || '核心概念对比').slice(0, 64);
  const cols = Array.isArray(spec.columns) ? spec.columns.map((c) => String(c || '').trim()).filter(Boolean) : [];
  const rawRows = Array.isArray(spec.rows) ? spec.rows : [];
  if (cols.length < 2 || rawRows.length === 0) return null;

  const highlightCol = Number.isInteger(spec.highlightCol) ? Number(spec.highlightCol) : -1;
  const note = String(spec.note || '').trim();

  const rowsHtml = rawRows
    .slice(0, 14)
    .map((row) => {
      const cells = Array.isArray(row)
        ? row.map((v) => String(v ?? ''))
        : [String(row?.label || row?.dimension || ''), ...(Array.isArray(row?.values) ? row.values.map((v) => String(v ?? '')) : [])];
      const padded = cols.map((_, i) => cells[i] ?? '');
      return `<tr>${padded
        .map(
          (val, idx) =>
            `<td class="${idx === 0 ? 'is-dim' : ''}${idx === highlightCol ? ' is-hl' : ''}">${esc(val)}</td>`,
        )
        .join('')}</tr>`;
    })
    .join('');

  return `
    <section class="qf-iui-card qf-iui-compare" data-iui-type="compare">
      <header class="qf-iui-head">
        <span class="qf-iui-badge">对比</span>
        <strong class="qf-iui-title">${esc(title)}</strong>
      </header>
      <div class="qf-iui-table-wrap">
        <table class="qf-iui-table">
          <thead>
            <tr>${cols
              .map((c, idx) => `<th class="${idx === highlightCol ? 'is-hl' : ''}">${esc(c)}</th>`)
              .join('')}</tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      ${note ? `<div class="qf-iui-note">${esc(note)}</div>` : ''}
    </section>
  `.trim();
}

/**
 * Render a declarative interactive `steps` timeline / state stepper block.
 * @param {any} spec
 * @param {{ interactive?: boolean }} opts
 */
function renderStepsBlock(spec, opts) {
  const title = String(spec.title || '分步演进演示').slice(0, 64);
  const rawSteps = Array.isArray(spec.steps) ? spec.steps : [];
  if (rawSteps.length === 0) return null;

  const steps = rawSteps.slice(0, 12).map((s, idx) => ({
    title: String(s?.title || `步骤 ${idx + 1}`).trim(),
    tag: String(s?.tag || '').trim(),
    summary: String(s?.summary || s?.description || s?.detail || '').trim(),
    code: String(s?.code || '').trim(),
  }));

  const canFork = opts.interactive !== false;

  return `
    <section class="qf-iui-card qf-iui-steps" data-iui-type="steps" data-step-active="0" data-step-total="${steps.length}">
      <header class="qf-iui-head">
        <span class="qf-iui-badge">演进</span>
        <strong class="qf-iui-title">${esc(title)}</strong>
        <span class="qf-iui-sub" data-iui-step-counter>1 / ${steps.length}</span>
      </header>
      <div class="qf-iui-step-tabs" role="tablist">
        ${steps
          .map(
            (s, idx) =>
              `<button type="button" class="qf-iui-step-tab${idx === 0 ? ' is-active' : ''}" data-iui-step-idx="${idx}" role="tab" aria-selected="${idx === 0 ? 'true' : 'false'}">${idx + 1}. ${esc(s.title)}</button>`,
          )
          .join('')}
      </div>
      <div class="qf-iui-step-panels">
        ${steps
          .map(
            (s, idx) => `
          <div class="qf-iui-step-panel" data-iui-step-panel="${idx}"${idx === 0 ? '' : ' hidden'}>
            <div class="qf-iui-step-panel-head">
              <strong>${esc(s.title)}</strong>
              ${s.tag ? `<span class="qf-iui-step-tag">${esc(s.tag)}</span>` : ''}
            </div>
            <p class="qf-iui-step-desc">${esc(s.summary)}</p>
            ${s.code ? `<pre class="qf-iui-step-code"><code>${esc(s.code)}</code></pre>` : ''}
            ${
              canFork
                ? `<button type="button" class="qf-ghost-sm qf-iui-step-fork" data-iui-ask-topic="${esc(s.title)}" data-iui-ask-question="${esc(`请展开详细讲讲「${title}」中的第 ${idx + 1} 步「${s.title}」为什么这样运作？`)}">深挖这一步 →</button>`
                : ''
            }
          </div>
        `,
          )
          .join('')}
      </div>
      <div class="qf-iui-step-nav">
        <button type="button" class="qf-ghost-sm" data-iui-step-prev disabled>← 上一步</button>
        <button type="button" class="qf-secondary-btn qf-iui-btn-sm" data-iui-step-next${steps.length <= 1 ? ' disabled' : ''}>下一步 →</button>
      </div>
    </section>
  `.trim();
}

/**
 * Render a declarative lightweight `chart` bar comparison block.
 * @param {any} spec
 */
function renderChartBlock(spec) {
  const title = String(spec.title || '指标对比').slice(0, 64);
  const unit = String(spec.unit || '').trim();
  const rawItems = Array.isArray(spec.items) ? spec.items : [];
  const items = rawItems
    .slice(0, 12)
    .map((it) => ({
      label: String(it?.label || '').trim(),
      value: Number(it?.value),
      note: String(it?.note || '').trim(),
    }))
    .filter((it) => it.label && Number.isFinite(it.value));
  if (items.length === 0) return null;

  const maxVal = Math.max(...items.map((it) => Math.abs(it.value)), 1);

  return `
    <section class="qf-iui-card qf-iui-chart" data-iui-type="chart">
      <header class="qf-iui-head">
        <span class="qf-iui-badge">图表</span>
        <strong class="qf-iui-title">${esc(title)}</strong>
        ${unit ? `<span class="qf-iui-sub">单位：${esc(unit)}</span>` : ''}
      </header>
      <div class="qf-iui-bars">
        ${items
          .map((it) => {
            const pct = Math.max(4, Math.min(100, Math.round((Math.abs(it.value) / maxVal) * 100)));
            return `
            <div class="qf-iui-bar-row">
              <div class="qf-iui-bar-meta">
                <span class="qf-iui-bar-label">${esc(it.label)}</span>
                <span class="qf-iui-bar-val">${esc(it.value)}${unit ? ` ${esc(unit)}` : ''}${it.note ? ` · ${esc(it.note)}` : ''}</span>
              </div>
              <div class="qf-iui-bar-track"><div class="qf-iui-bar-fill" style="width:${pct}%"></div></div>
            </div>
          `;
          })
          .join('')}
      </div>
    </section>
  `.trim();
}

/**
 * Render a closed ```` ```qf-ui ```` declarative JSON block into theme-native semantic HTML.
 * Gracefully degrades to a collapsible code block if the JSON is malformed.
 *
 * @param {string} rawJson
 * @param {{ interactive?: boolean }} [opts]
 */
export function renderDeclarativeUiBlock(rawJson, opts = {}) {
  const spec = parseDeclarativeUiJson(rawJson);
  if (spec && typeof spec === 'object') {
    const type = String(spec.type || '').trim().toLowerCase();
    let rendered = null;
    if (type === 'quiz') rendered = renderQuizBlock(spec, opts);
    else if (type === 'compare') rendered = renderCompareBlock(spec);
    else if (type === 'steps' || type === 'timeline') rendered = renderStepsBlock(spec, opts);
    else if (type === 'chart' || type === 'bars') rendered = renderChartBlock(spec);
    if (rendered) return rendered;
  }

  // Graceful fallback when model outputs invalid JSON or unknown schema
  return `
    <details class="qf-iui-fallback">
      <summary>结构化组件源码（解析已安全降级）</summary>
      <div class="qf-code-block"><pre><code>${esc(rawJson)}</code></pre></div>
    </details>
  `.trim();
}

/**
 * Extract an optional widget title from HTML `<title>` or `<!-- title: ... -->`.
 * @param {string} rawHtml
 */
function extractWidgetTitle(rawHtml) {
  const s = String(rawHtml || '');
  const titleMatch = s.match(/<title[^>]*>([^<]{1,60})<\/title>/i);
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
  const commentMatch = s.match(/<!--\s*title\s*:\s*([^\n-]{1,60})\s*-->/i);
  if (commentMatch?.[1]?.trim()) return commentMatch[1].trim();
  return '交互式可视化演示';
}

/**
 * Render a closed ```` ```qf-widget ```` container ready for sandboxed iframe hydration.
 * Raw HTML is stored base64-encoded in `data-iui-widget-src` (never directly injected into parent DOM).
 *
 * @param {string} rawHtml
 * @param {{ interactive?: boolean }} [opts]
 */
export function renderSandboxedWidgetBlock(rawHtml, opts = {}) {
  const trimmed = String(rawHtml || '').trim();
  if (!trimmed) return '';
  const hash = hashUiSource(trimmed);
  const title = extractWidgetTitle(trimmed);
  const encoded = encodeUtf8Base64(trimmed);
  const canExpand = opts.interactive !== false;

  return `
    <section class="qf-iui-card qf-iui-widget-wrap" data-iui-type="widget" data-iui-widget-hash="${esc(hash)}" data-iui-widget-title="${esc(title)}" data-iui-widget-src="${esc(encoded)}">
      <header class="qf-iui-head qf-iui-widget-head">
        <div class="qf-iui-widget-head-left">
          <span class="qf-iui-badge is-widget">交互演示</span>
          <strong class="qf-iui-title">${esc(title)}</strong>
        </div>
        <div class="qf-iui-widget-tools">
          ${canExpand ? '<button type="button" class="qf-ghost-sm" data-iui-widget-expand>放大</button>' : ''}
          <button type="button" class="qf-ghost-sm" data-iui-widget-source>源码</button>
        </div>
      </header>
      <div class="qf-iui-widget-mount">
        <div class="qf-iui-skeleton is-widget"><div class="qf-iui-skeleton-head"><span class="qf-pulse-dot"></span><span>加载沙箱演示…</span></div></div>
      </div>
      <div class="qf-iui-widget-code" hidden>
        <div class="qf-code-block"><pre><code>${esc(trimmed)}</code></pre></div>
      </div>
    </section>
  `.trim();
}

/**
 * Build the isolated `srcdoc` HTML injected into `<iframe sandbox="allow-scripts">`.
 * Enforces strict offline CSP, injects QuestionFlow light-mode tokens, auto-reports height,
 * and exposes `window.qfBridge.askBranch({ topic, question })`.
 *
 * @param {{ rawHtml: string, widgetId: string, theme?: 'blueprint' | 'marker' }} params
 */
export function buildSandboxedWidgetSrcdoc({ rawHtml, widgetId, theme = 'blueprint' }) {
  const isMarker = theme === 'marker';
  const paletteCss = isMarker
    ? `
      :root {
        --qf-bg: #ffffff;
        --qf-surface: #ffffff;
        --qf-surface-muted: #fff8cc;
        --qf-text: #161c2d;
        --qf-text-muted: #55607a;
        --qf-border: #111318;
        --qf-indigo: #1d3587;
        --qf-indigo-soft: #edf1fb;
        --qf-violet: #6d28d9;
        --qf-violet-soft: #f0e7ff;
        --qf-radius: 4px;
      }
    `
    : `
      :root {
        --qf-bg: #ffffff;
        --qf-surface: #ffffff;
        --qf-surface-muted: #f7f9fd;
        --qf-text: #161c2d;
        --qf-text-muted: #55607a;
        --qf-border: #dce3f0;
        --qf-indigo: #1d4ed8;
        --qf-indigo-soft: #eff6ff;
        --qf-violet: #d97706;
        --qf-violet-soft: #fef3c7;
        --qf-radius: 8px;
      }
    `;

  const bridgeScript = `
<script>
(function () {
  var WIDGET_ID = ${JSON.stringify(String(widgetId || ''))};
  var lastSentH = 0;
  function reportHeight() {
    try {
      var body = document.body;
      var root = document.documentElement;
      if (!body || !root) return;
      var h = Math.ceil(Math.max(body.scrollHeight, body.offsetHeight, root.scrollHeight));
      if (!Number.isFinite(h) || h < 80) h = 160;
      if (Math.abs(h - lastSentH) >= 4) {
        lastSentH = h;
        window.parent.postMessage({ type: 'qf.widget.height', widgetId: WIDGET_ID, height: h }, '*');
      }
    } catch (e) {}
  }
  window.qfBridge = Object.freeze({
    askBranch: function (payload) {
      var topic = payload && payload.topic ? String(payload.topic).slice(0, 60) : '';
      var question = payload && payload.question ? String(payload.question).slice(0, 400) : '';
      if (!question && topic) question = '请结合上面的演示，详细解释一下「' + topic + '」';
      if (!question) return;
      window.parent.postMessage({ type: 'qf.widget.askBranch', widgetId: WIDGET_ID, topic: topic, question: question }, '*');
    },
    resize: reportHeight
  });
  window.addEventListener('load', function () {
    reportHeight();
    setTimeout(reportHeight, 120);
    setTimeout(reportHeight, 450);
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      new ResizeObserver(reportHeight).observe(document.body);
    }
  });
})();
</script>`.trim();

  const headInject = `
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
<style>
  ${paletteCss}
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--qf-bg);
    color: var(--qf-text);
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
    font-size: 13.5px;
    line-height: 1.55;
    overflow-x: hidden;
  }
  body { padding: 12px; }
  button {
    font: inherit;
    padding: 5px 11px;
    border-radius: var(--qf-radius);
    border: 1px solid var(--qf-border);
    background: var(--qf-surface-muted);
    color: var(--qf-text);
    cursor: pointer;
  }
  button:hover { border-color: var(--qf-indigo); color: var(--qf-indigo); }
  button.primary { background: var(--qf-indigo); color: #fff; border-color: var(--qf-indigo); }
  input[type="range"] { accent-color: var(--qf-indigo); }
</style>
${bridgeScript}
`.trim();

  const trimmed = String(rawHtml || '').trim();
  if (/<html[\s>]/i.test(trimmed)) {
    if (/<head[\s>]/i.test(trimmed)) {
      return trimmed.replace(/<head[^>]*>/i, (m) => `${m}\n${headInject}`);
    }
    return trimmed.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${headInject}</head>`);
  }
  return `<!doctype html><html lang="zh-CN"><head>${headInject}</head><body>${trimmed}</body></html>`;
}

/** @type {Map<string, { iframe: HTMLIFrameElement, onAskBranch?: (payload: { topic: string, question: string }) => void, onHeightChange?: () => void }>} */
const activeWidgets = new Map();
let globalBridgeInstalled = false;

function ensureGlobalWidgetBridge() {
  if (globalBridgeInstalled || typeof window === 'undefined') return;
  globalBridgeInstalled = true;
  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || typeof data !== 'object' || typeof data.widgetId !== 'string') return;
    const entry = activeWidgets.get(data.widgetId);
    if (!entry || !entry.iframe.isConnected || entry.iframe.contentWindow !== ev.source) {
      return;
    }
    if (data.type === 'qf.widget.height') {
      const h = Math.max(140, Math.min(560, Math.ceil(Number(data.height) || 220)));
      entry.iframe.style.height = `${h}px`;
      entry.onHeightChange?.();
    } else if (data.type === 'qf.widget.askBranch') {
      const topic = typeof data.topic === 'string' ? data.topic.trim() : '';
      const question = typeof data.question === 'string' ? data.question.trim() : '';
      if (question) {
        entry.onAskBranch?.({ topic, question });
      }
    }
  });
}

let widgetInstanceSeq = 0;

/**
 * Hydrate declarative interactions & mount sandboxed `<iframe sandbox="allow-scripts">` widgets
 * inside a rendered card answer container. Preserves already-mounted iframes across streaming updates!
 *
 * @param {HTMLElement} container
 * @param {{
 *   theme?: 'blueprint' | 'marker',
 *   interactive?: boolean,
 *   onAskBranch?: (payload: { topic: string, question: string }) => void,
 *   onExpandWidget?: (payload: { title: string, rawHtml: string }) => void,
 *   onHeightChange?: () => void,
 * }} [opts]
 */
export function hydrateIntelligentUi(container, opts = {}) {
  if (!container) return;
  ensureGlobalWidgetBridge();
  const theme = opts.theme === 'marker' ? 'marker' : 'blueprint';

  // Prune disconnected entries from registry
  for (const [id, entry] of activeWidgets) {
    if (!entry.iframe.isConnected) {
      activeWidgets.delete(id);
    }
  }

  // Mount sandboxed iframes for closed `qf-widget` blocks
  const widgetWraps = container.querySelectorAll('.qf-iui-widget-wrap');
  for (const wrapEl of widgetWraps) {
    const wrap = /** @type {HTMLElement} */ (wrapEl);
    const mount = /** @type {HTMLElement | null} */ (wrap.querySelector('.qf-iui-widget-mount'));
    if (!mount) continue;
    const hash = wrap.dataset.iuiWidgetHash || '';
    const existingFrame = /** @type {HTMLIFrameElement | null} */ (
      mount.querySelector('iframe.qf-widget-frame')
    );
    if (
      existingFrame &&
      existingFrame.dataset.widgetHash === hash &&
      existingFrame.dataset.widgetTheme === theme
    ) {
      // Refresh callbacks on reused widget
      const wid = existingFrame.dataset.widgetId || '';
      if (wid && activeWidgets.has(wid)) {
        const entry = activeWidgets.get(wid);
        if (entry) {
          entry.onAskBranch = opts.onAskBranch;
          entry.onHeightChange = opts.onHeightChange;
        }
      }
      continue;
    }

    const rawHtml = decodeUtf8Base64(wrap.dataset.iuiWidgetSrc || '');
    const widgetId = `qfw_${++widgetInstanceSeq}_${hash}`;
    const iframe = document.createElement('iframe');
    iframe.className = 'qf-widget-frame';
    // Strictly sandboxed: scripts allowed inside isolated null-origin, NO allow-same-origin!
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('title', wrap.dataset.iuiWidgetTitle || '交互式可视化演示');
    iframe.dataset.widgetId = widgetId;
    iframe.dataset.widgetHash = hash;
    iframe.dataset.widgetTheme = theme;
    iframe.style.height = '220px';
    iframe.srcdoc = buildSandboxedWidgetSrcdoc({ rawHtml, widgetId, theme });

    mount.innerHTML = '';
    mount.appendChild(iframe);
    activeWidgets.set(widgetId, {
      iframe,
      onAskBranch: opts.onAskBranch,
      onHeightChange: opts.onHeightChange,
    });
  }

  // Bind delegated event listeners for declarative components + widget toolbar ONCE per container
  /** @type {any} */ (container)._qfIuiOpts = opts;
  if (container.dataset.iuiBound === '1') return;
  container.dataset.iuiBound = '1';

  container.addEventListener('click', (ev) => {
    const target = /** @type {HTMLElement} */ (ev.target);
    const curOpts = /** @type {any} */ (container)._qfIuiOpts || {};

    // 1. Quiz option toggle
    const optBtn = /** @type {HTMLElement | null} */ (target.closest('[data-iui-quiz-opt]'));
    if (optBtn) {
      const quiz = /** @type {HTMLElement | null} */ (optBtn.closest('.qf-iui-quiz'));
      if (!quiz) return;
      const multiple = quiz.dataset.multiple === '1';
      if (!multiple) {
        quiz.querySelectorAll('[data-iui-quiz-opt]').forEach((el) => {
          el.classList.remove('is-picked');
          el.setAttribute('aria-pressed', 'false');
        });
        optBtn.classList.add('is-picked');
        optBtn.setAttribute('aria-pressed', 'true');
      } else {
        const next = !optBtn.classList.contains('is-picked');
        optBtn.classList.toggle('is-picked', next);
        optBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
      }
      return;
    }

    // 2. Quiz check answer
    if (target.closest('[data-iui-quiz-check]')) {
      const quiz = /** @type {HTMLElement | null} */ (target.closest('.qf-iui-quiz'));
      if (!quiz) return;
      const picked = Array.from(quiz.querySelectorAll('[data-iui-quiz-opt].is-picked')).map(
        (el) => /** @type {HTMLElement} */ (el).dataset.iuiQuizOpt || '',
      );
      const feedback = /** @type {HTMLElement | null} */ (quiz.querySelector('.qf-iui-quiz-feedback'));
      if (picked.length === 0) {
        if (feedback) {
          feedback.hidden = false;
          feedback.className = 'qf-iui-quiz-feedback is-warn';
          feedback.textContent = '请先至少选择一个选项。';
        }
        return;
      }

      const correctIds = (quiz.dataset.correct || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const isRight =
        correctIds.length > 0 &&
        picked.length === correctIds.length &&
        picked.every((id) => correctIds.includes(id));

      quiz.querySelectorAll('[data-iui-quiz-opt]').forEach((el) => {
        const h = /** @type {HTMLElement} */ (el);
        h.classList.remove('is-correct', 'is-wrong');
        if (h.dataset.optCorrect === '1') h.classList.add('is-correct');
        else if (h.classList.contains('is-picked')) h.classList.add('is-wrong');
      });

      if (feedback) {
        const exp = quiz.dataset.explanation || '';
        feedback.hidden = false;
        feedback.className = `qf-iui-quiz-feedback ${isRight ? 'is-ok' : 'is-wrong'}`;
        feedback.textContent = `${isRight ? '回答正确！' : `参考答案：${correctIds.join(' / ') || '见解析'}。`}${exp ? ` ${exp}` : ''}`;
      }
      curOpts.onHeightChange?.();
      return;
    }

    // 3. Steps deck navigation
    const stepTab = /** @type {HTMLElement | null} */ (target.closest('[data-iui-step-idx]'));
    const stepPrev = target.closest('[data-iui-step-prev]');
    const stepNext = target.closest('[data-iui-step-next]');
    if (stepTab || stepPrev || stepNext) {
      const deck = /** @type {HTMLElement | null} */ (target.closest('.qf-iui-steps'));
      if (!deck) return;
      const total = Number(deck.dataset.stepTotal || 1);
      let idx = Number(deck.dataset.stepActive || 0);
      if (stepTab) idx = Number(stepTab.dataset.iuiStepIdx || 0);
      else if (stepPrev) idx = Math.max(0, idx - 1);
      else if (stepNext) idx = Math.min(total - 1, idx + 1);
      deck.dataset.stepActive = String(idx);

      deck.querySelectorAll('[data-iui-step-idx]').forEach((el) => {
        const on = Number(/** @type {HTMLElement} */ (el).dataset.iuiStepIdx) === idx;
        el.classList.toggle('is-active', on);
        el.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      deck.querySelectorAll('[data-iui-step-panel]').forEach((el) => {
        const on = Number(/** @type {HTMLElement} */ (el).dataset.iuiStepPanel) === idx;
        /** @type {HTMLElement} */ (el).hidden = !on;
      });
      const counter = deck.querySelector('[data-iui-step-counter]');
      if (counter) counter.textContent = `${idx + 1} / ${total}`;
      const prevBtn = /** @type {HTMLButtonElement | null} */ (deck.querySelector('[data-iui-step-prev]'));
      const nextBtn = /** @type {HTMLButtonElement | null} */ (deck.querySelector('[data-iui-step-next]'));
      if (prevBtn) prevBtn.disabled = idx <= 0;
      if (nextBtn) nextBtn.disabled = idx >= total - 1;
      curOpts.onHeightChange?.();
      return;
    }

    // 4. Declarative component "Ask Branch" action
    const askBtn = /** @type {HTMLElement | null} */ (target.closest('[data-iui-ask-question]'));
    if (askBtn) {
      const topic = askBtn.dataset.iuiAskTopic || '';
      const question = askBtn.dataset.iuiAskQuestion || '';
      if (question) {
        curOpts.onAskBranch?.({ topic, question });
      }
      return;
    }

    // 5. Widget source code toggle
    const srcBtn = target.closest('[data-iui-widget-source]');
    if (srcBtn) {
      const wrap = /** @type {HTMLElement | null} */ (srcBtn.closest('.qf-iui-widget-wrap'));
      const codeBox = /** @type {HTMLElement | null} */ (wrap?.querySelector('.qf-iui-widget-code'));
      if (codeBox) {
        codeBox.hidden = !codeBox.hidden;
        srcBtn.textContent = codeBox.hidden ? '源码' : '收起源码';
        curOpts.onHeightChange?.();
      }
      return;
    }

    // 6. Widget expand modal
    const expBtn = target.closest('[data-iui-widget-expand]');
    if (expBtn) {
      const wrap = /** @type {HTMLElement | null} */ (expBtn.closest('.qf-iui-widget-wrap'));
      if (!wrap) return;
      const rawHtml = decodeUtf8Base64(wrap.dataset.iuiWidgetSrc || '');
      const title = wrap.dataset.iuiWidgetTitle || '交互式可视化演示';
      curOpts.onExpandWidget?.({ title, rawHtml });
    }
  });
}
