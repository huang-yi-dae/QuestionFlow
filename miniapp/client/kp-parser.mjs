// @ts-check

/**
 * Streaming-safe `<kp>考点</kp>` Incremental Parser & Lightweight Markdown Renderer.
 *
 * Pure ES module (zero DOM requirement) so it runs identically in Browser and `node:test`.
 */

import {
  renderDeclarativeUiBlock,
  renderSandboxedWidgetBlock,
  renderStreamingUiSkeleton,
} from './intelligent-ui.mjs';

const PARTIAL_TAG_TAIL_RE = /<(?:\/(?:k(?:p)?)?|k(?:p)?)?$/i;
const PARTIAL_IUI_FENCE_TAIL_RE = /(?:^|\n)```(?:q(?:f(?:-(?:u(?:i)?|w(?:i(?:d(?:g(?:e(?:t)?)?)?)?)?)?)?)?)$/i;

/**
 * Escape raw text to prevent XSS.
 * @param {string} str
 */
export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (ch) => {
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
 * Clean trailing incomplete `<kp>` or `</kp>` tag fragments during live streaming so raw `<k`
 * or `</kp` never flashes on screen, and auto-close an in-progress `<kp>term` at the stream tail.
 *
 * @param {string} rawText
 * @param {boolean} [isStreaming]
 * @returns {string}
 */
export function normalizeStreamingKpText(rawText, isStreaming = false) {
  if (!rawText) return '';
  let text = String(rawText);
  if (!isStreaming) return text;

  // 1. Hold back partial tag suffix like `<`, `<k`, `<kp`, `</`, `</k`, `</kp`
  text = text.replace(PARTIAL_TAG_TAIL_RE, '');

  // 1b. Hold back partial opening fence like ```qf-u or ```qf-wid at the very end of the stream
  text = text.replace(PARTIAL_IUI_FENCE_TAIL_RE, (m) => (m.startsWith('\n') ? '\n' : ''));

  // 2. If there's an unclosed `<kp>` near the very end of the stream (outside a newline),
  //    temporarily close it so the live highlight grows smoothly character-by-character.
  const lastOpen = text.toLowerCase().lastIndexOf('<kp>');
  const lastClose = text.toLowerCase().lastIndexOf('</kp>');
  if (lastOpen > lastClose) {
    const tailContent = text.slice(lastOpen + 4);
    if (tailContent.length === 0) {
      // `<kp>` opened with no content yet: hide empty `<kp>` until first character arrives
      text = text.slice(0, lastOpen);
    } else if (tailContent.length <= 48 && !tailContent.includes('\n')) {
      text = `${text}</kp>`;
    }
  }
  return text;
}

/**
 * Render inline Markdown (`code`, `**bold**`, `*italic*`) + `<kp>keypoint</kp>` interactive chips.
 *
 * @param {string} line
 * @param {{ branchedKeypoints?: Set<string>, interactive?: boolean }} [opts]
 */
export function renderInlineMarkdown(line, opts = {}) {
  const branched = opts.branchedKeypoints;
  const interactive = opts.interactive !== false;

  // Split inline backtick code spans first so `<kp>` or `**` inside inline code stays literal
  const codeParts = String(line).split(/(`[^`]+`)/g);
  return codeParts
    .map((segment) => {
      if (segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2) {
        return `<code class="qf-inline-code">${escapeHtml(segment.slice(1, -1))}</code>`;
      }

      // Extract valid `<kp>...</kp>` tokens before HTML-escaping remaining text
      /** @type {string[]} */
      const tokens = [];
      const tokenized = segment.replace(/<kp>([\s\S]*?)<\/kp>/gi, (_m, inner) => {
        const cleanTerm = String(inner).replace(/\s+/g, ' ').trim();
        if (!cleanTerm || cleanTerm.length > 48) {
          return cleanTerm;
        }
        const idx = tokens.length;
        const hasBranch = branched ? branched.has(cleanTerm) : false;
        const safeAttr = escapeHtml(cleanTerm);
        const safeLabel = escapeHtml(cleanTerm);
        if (!interactive) {
          tokens.push(`<mark class="qf-kp">${safeLabel}</mark>`);
        } else {
          tokens.push(
            `<button type="button" class="qf-kp${hasBranch ? ' has-branch' : ''}" data-kp="${safeAttr}" title="点击围绕「${safeAttr}」新建追问小节点" aria-label="考点：${safeAttr}，点击新建追问小节点"><span class="qf-kp-text">${safeLabel}</span><span class="qf-kp-badge" aria-hidden="true">${hasBranch ? '●' : '＋'}</span></button>`,
          );
        }
        return `\u0000KP_${idx}\u0000`;
      });

      let escaped = escapeHtml(tokenized);
      // Bold `**text**`
      escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      // Restore `<kp>` buttons
      escaped = escaped.replace(/\u0000KP_(\d+)\u0000/g, (_m, i) => tokens[Number(i)] || '');
      return escaped;
    })
    .join('');
}

/**
 * Render full Markdown + `<kp>` highlights into safe semantic HTML.
 *
 * @param {string} rawText
 * @param {{
 *   isStreaming?: boolean,
 *   branchedKeypoints?: Set<string>,
 *   interactive?: boolean
 * }} [opts]
 * @returns {string}
 */
export function renderAnswerHtml(rawText, opts = {}) {
  const normalized = normalizeStreamingKpText(rawText, Boolean(opts.isStreaming));
  if (!normalized.trim()) {
    return opts.isStreaming
      ? '<div class="qf-thinking-line"><span class="qf-pulse-dot"></span><span>正在思考并划出考点…</span></div>'
      : '<p class="qf-empty-answer">（暂无内容）</p>';
  }

  const lines = normalized.replace(/\r\n/g, '\n').split('\n');
  /** @type {string[]} */
  const html = [];
  let inCodeBlock = false;
  let codeLang = '';
  /** @type {string[]} */
  let codeLines = [];
  /** @type {'ul' | 'ol' | null} */
  let listType = null;

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^```([\w+-]*)\s*$/);
    if (fenceMatch) {
      closeList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = (fenceMatch[1] || '').toLowerCase();
        codeLines = [];
      } else {
        const blockRaw = codeLines.join('\n');
        if (codeLang === 'qf-ui') {
          html.push(renderDeclarativeUiBlock(blockRaw, { interactive: opts.interactive }));
        } else if (codeLang === 'qf-widget') {
          html.push(renderSandboxedWidgetBlock(blockRaw, { interactive: opts.interactive }));
        } else {
          const langLabel = codeLang ? escapeHtml(codeLang) : 'code';
          html.push(
            `<div class="qf-code-block"><div class="qf-code-head"><span class="qf-code-lang">${langLabel}</span><div class="qf-code-actions"><button type="button" class="qf-code-btn" data-action="toggle-code-wrap" title="切换代码自动换行">换行</button><button type="button" class="qf-code-btn" data-action="copy-code" title="复制代码">复制</button></div></div><pre><code>${escapeHtml(blockRaw)}</code></pre></div>`,
          );
        }
        inCodeBlock = false;
        codeLang = '';
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      const level = Math.min(4, headingMatch[1].length + 1); // h2..h4 inside card
      html.push(
        `<h${level} class="qf-md-h">${renderInlineMarkdown(headingMatch[2], opts)}</h${level}>`,
      );
      continue;
    }

    // Blockquote
    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      closeList();
      html.push(
        `<blockquote class="qf-md-quote">${renderInlineMarkdown(quoteMatch[1], opts)}</blockquote>`,
      );
      continue;
    }

    // Unordered list
    const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        listType = 'ul';
        html.push('<ul class="qf-md-list">');
      }
      html.push(`<li>${renderInlineMarkdown(ulMatch[1], opts)}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\s*(\d+)\.\s+(.+)$/);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        listType = 'ol';
        html.push('<ol class="qf-md-list">');
      }
      html.push(`<li>${renderInlineMarkdown(olMatch[2], opts)}</li>`);
      continue;
    }

    closeList();
    html.push(`<p class="qf-md-p">${renderInlineMarkdown(trimmed, opts)}</p>`);
  }

  closeList();
  // Unclosed code fence while streaming
  if (inCodeBlock) {
    if (codeLang === 'qf-ui' || codeLang === 'qf-widget') {
      html.push(renderStreamingUiSkeleton(codeLang));
    } else {
      const langBadge = codeLang ? `<div class="qf-code-lang">${escapeHtml(codeLang)}</div>` : '';
      html.push(
        `<div class="qf-code-block">${langBadge}<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`,
      );
    }
  }

  return html.join('\n');
}
