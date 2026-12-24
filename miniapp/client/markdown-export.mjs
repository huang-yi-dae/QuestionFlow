// @ts-check
/**
 * Smart Obsidian / Notion-ready Markdown exporter for QuestionFlow boards.
 * Zero dependencies; runs identically in browser ESM and Node.js unit tests.
 */

/**
 * Clean QuestionFlow internal tags (`<kp>`, `qf-ui`, `qf-widget`) into portable Markdown.
 * @param {string} raw
 * @returns {string}
 */
export function cleanAnswerForMarkdown(raw) {
  let text = String(raw || '');
  // Convert `<kp>term</kp>` into bold Markdown highlights
  text = text.replace(/<kp>([\s\S]*?)<\/kp>/gi, (_, inner) => `**${String(inner).trim()}**`);
  // Replace interactive qf-widget HTML blocks with readable callouts so Obsidian/Notion stay clean
  text = text.replace(/```qf-widget[^\n]*\n[\s\S]*?```/gi, '> [交互式可视化组件 · 可在 QuestionFlow 画布中查看]');
  // Replace qf-ui JSON blocks with concise title callout
  text = text.replace(/```qf-ui[^\n]*\n([\s\S]*?)```/gi, (_, jsonBody) => {
    try {
      const parsed = JSON.parse(String(jsonBody).trim());
      const label = parsed?.title ? `「${parsed.title}」` : '';
      return `> [交互式学习卡片${label} · 类型: ${parsed?.type || 'card'}]`;
    } catch {
      return '> [交互式学习卡片]';
    }
  });
  return text.trim();
}

/**
 * Build a safe `.md` filename from a board title.
 * @param {string} title
 * @returns {string}
 */
export function safeMarkdownFilename(title) {
  const clean = String(title || 'QuestionFlow-Note')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${clean || 'QuestionFlow-Note'}.md`;
}

/**
 * Escape a YAML double-quoted scalar string.
 * @param {string} str
 */
function yamlString(str) {
  return `"${String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
}

/**
 * Compile a QuestionFlow board document into clean, hierarchical Markdown with YAML frontmatter.
 * @param {any} board
 * @returns {string}
 */
export function compileBoardToMarkdown(board) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const trunks = nodes.filter((n) => n.kind === 'trunk');
  const branches = nodes.filter((n) => n.kind === 'branch');

  /** @type {Map<string, number>} */
  const kpFreq = new Map();
  for (const n of nodes) {
    for (const kp of Array.isArray(n.keypoints) ? n.keypoints : []) {
      const clean = String(kp || '').trim();
      if (!clean) continue;
      kpFreq.set(clean, (kpFreq.get(clean) || 0) + 1);
    }
  }
  const topTags = Array.from(kpFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([k]) => k);

  const createdIso = board?.createdAtMs
    ? new Date(Number(board.createdAtMs)).toISOString()
    : new Date().toISOString();
  const updatedIso = board?.updatedAtMs
    ? new Date(Number(board.updatedAtMs)).toISOString()
    : createdIso;

  const lines = [
    '---',
    `title: ${yamlString(board?.title || '未命名学习画布')}`,
    `source: "QuestionFlow"`,
    `created: ${yamlString(createdIso)}`,
    `updated: ${yamlString(updatedIso)}`,
    `trunks: ${trunks.length}`,
    `branches: ${branches.length}`,
    topTags.length > 0
      ? `tags:\n${topTags.map((t) => `  - ${yamlString(t)}`).join('\n')}`
      : 'tags: []',
    '---',
    '',
    `# ${String(board?.title || '未命名学习画布').trim()}`,
    '',
  ];

  if (trunks.length === 0) {
    lines.push('_该画布暂无对话记录。_', '');
    return lines.join('\n');
  }

  /** @type {Map<string, any[]>} */
  const childrenByParent = new Map();
  for (const b of branches) {
    const pid = b.parentId || b.trunkRootId;
    if (!pid) continue;
    if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
    childrenByParent.get(pid).push(b);
  }

  /**
   * Recursively emit branch micro-nodes under their parent.
   * @param {string} parentId
   * @param {number} depth
   */
  function emitBranches(parentId, depth) {
    const kids = childrenByParent.get(parentId) || [];
    for (const kid of kids) {
      const headingHashes = '#'.repeat(Math.min(6, depth + 2));
      const starMark = kid.starred ? '★ ' : '';
      const anchor = kid.anchorKeypoint ? ` [${kid.anchorKeypoint}]` : '';
      lines.push(`${headingHashes} ${starMark}↳ 旁路追问${anchor}：${String(kid.question || '').trim()}`);
      lines.push('');
      const ans = cleanAnswerForMarkdown(kid.answerRaw);
      if (ans) {
        lines.push(ans, '');
      }
      if (typeof kid.userNote === 'string' && kid.userNote.trim()) {
        lines.push(`> 📝 **我的批注：** ${kid.userNote.trim().replace(/\r?\n/g, '\n> ')}`, '');
      }
      emitBranches(kid.id, depth + 1);
    }
  }

  trunks.forEach((trunk, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const starMark = trunk.starred ? '★ ' : '';
    lines.push(`## ${starMark}主线 ${num} · ${String(trunk.question || '').trim()}`);
    lines.push('');
    if (trunk.mergedSummary) {
      lines.push('> **并入本轮主线的分支认知摘要：**');
      for (const sLine of cleanAnswerForMarkdown(trunk.mergedSummary).split('\n')) {
        lines.push(`> ${sLine}`);
      }
      lines.push('');
    }
    const ans = cleanAnswerForMarkdown(trunk.answerRaw);
    if (ans) {
      lines.push(ans, '');
    }
    if (typeof trunk.userNote === 'string' && trunk.userNote.trim()) {
      lines.push(`> 📝 **我的批注：** ${trunk.userNote.trim().replace(/\r?\n/g, '\n> ')}`, '');
    }
    emitBranches(trunk.id, 1);
  });

  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Build a safe `.svg` filename from a board title.
 * @param {string} title
 * @returns {string}
 */
export function safeSvgFilename(title) {
  return safeMarkdownFilename(title).replace(/\.md$/i, '.svg');
}

/** @param {string} str */
function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Wrap a CJK/Latin title into at most `maxLines` lines of ~`maxChars` units for SVG `<tspan>`.
 * @param {string} text
 * @param {number} maxUnits
 * @param {number} maxLines
 */
function wrapSvgText(text, maxUnits = 28, maxLines = 2) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return ['(未命名节点)'];
  const out = [];
  let cur = '';
  let units = 0;
  for (const ch of clean) {
    const w = ch.charCodeAt(0) > 255 ? 2 : 1;
    if (units + w > maxUnits) {
      out.push(cur);
      if (out.length >= maxLines) {
        out[maxLines - 1] = `${out[maxLines - 1].slice(0, -1)}…`;
        return out;
      }
      cur = ch;
      units = w;
    } else {
      cur += ch;
      units += w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Compile a QuestionFlow board + laid-out boxes into a crisp, infinitely scalable Blueprint SVG diagram.
 * Zero external dependencies; works identically in Browser and Node.js.
 *
 * @param {any} board
 * @param {Map<string, { x: number, y: number, width: number, height: number }> | null} [boxes]
 * @returns {string}
 */
export function compileBoardToSvg(board, boxes = null) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const isMarker = board?.theme === 'marker';

  /** @type {Map<string, { x: number, y: number, width: number, height: number }>} */
  const resolvedBoxes = new Map();
  if (boxes && boxes.size > 0) {
    for (const [id, b] of boxes.entries()) {
      resolvedBoxes.set(id, {
        x: Number(b.x) || 0,
        y: Number(b.y) || 0,
        width: Number(b.width) || 320,
        height: Math.min(136, Math.max(96, Number(b.height) || 128)),
      });
    }
  } else {
    // Fallback deterministic layout when called without precomputed layout boxes
    let yTrunk = 40;
    let yBranch = 40;
    for (const n of nodes) {
      if (n.kind === 'trunk') {
        resolvedBoxes.set(n.id, { x: 40, y: yTrunk, width: 420, height: 118 });
        yTrunk += 160;
      } else {
        resolvedBoxes.set(n.id, { x: 540, y: yBranch, width: 320, height: 102 });
        yBranch += 132;
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of resolvedBoxes.values()) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 640;
    maxY = 320;
  }

  const pad = 48;
  const headerH = 54;
  const footerH = 34;
  const width = Math.max(520, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(280, Math.ceil(maxY - minY + pad * 2 + headerH + footerH));
  const offX = pad - minX;
  const offY = pad + headerH - minY;

  const bgFill = isMarker ? '#b4c6e4' : '#f6f8fc';
  const gridStroke = isMarker ? 'rgba(17,19,24,0.08)' : 'rgba(29,78,216,0.07)';
  const trunkStroke = isMarker ? '#111318' : '#1d4ed8';
  const branchStroke = isMarker ? '#111318' : '#d97706';
  const branchFill = isMarker ? '#fff8cc' : '#fffdf7';
  const fontStack = "ui-sans-serif, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";

  const edgesSvg = [];
  for (const n of nodes) {
    if (!n.parentId) continue;
    const p = resolvedBoxes.get(n.parentId);
    const c = resolvedBoxes.get(n.id);
    if (!p || !c) continue;
    const x1 = p.x + offX + (n.kind === 'branch' ? p.width : p.width / 2);
    const y1 = p.y + offY + (n.kind === 'branch' ? Math.min(48, p.height / 2) : p.height);
    const x2 = c.x + offX + (n.kind === 'branch' ? 0 : c.width / 2);
    const y2 = c.y + offY + (n.kind === 'branch' ? Math.min(42, c.height / 2) : 0);
    const cx = (x1 + x2) / 2;
    const stroke = n.kind === 'trunk' ? trunkStroke : branchStroke;
    edgesSvg.push(
      `  <path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx.toFixed(1)} ${y1.toFixed(1)}, ${cx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${n.kind === 'trunk' ? 2.4 : 1.7}" stroke-opacity="0.82"/>`,
    );
  }

  const cardsSvg = [];
  let trunkIdx = 0;
  for (const n of nodes) {
    const b = resolvedBoxes.get(n.id);
    if (!b) continue;
    const x = b.x + offX;
    const y = b.y + offY;
    const isTrunk = n.kind === 'trunk';
    if (isTrunk) trunkIdx += 1;
    const badgeText = isTrunk
      ? `主线 ${String(trunkIdx).padStart(2, '0')}`
      : n.anchorKeypoint
        ? `旁路 · ${String(n.anchorKeypoint).slice(0, 12)}`
        : '旁路追问';
    const qLines = wrapSvgText(n.question || '', isTrunk ? 44 : 26, 2);
    const kps = (Array.isArray(n.keypoints) ? n.keypoints : []).slice(0, 3);
    const kpLine = kps.length > 0 ? `考点：${kps.join(' · ')}` : '';
    const cardH = Math.min(b.height, 136);
    const rx = isMarker ? 4 : 10;

    cardsSvg.push(
      `  <g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">`,
      `    <rect width="${b.width.toFixed(1)}" height="${cardH.toFixed(1)}" rx="${rx}" fill="${isTrunk ? '#ffffff' : branchFill}" stroke="${isTrunk ? trunkStroke : branchStroke}" stroke-width="${isMarker ? 2 : 1.4}"/>`,
      `    <rect x="0" y="0" width="5" height="${cardH.toFixed(1)}" rx="2" fill="${isTrunk ? trunkStroke : branchStroke}"/>`,
      `    <text x="16" y="22" font-family="${fontStack}" font-size="11" font-weight="700" fill="${isTrunk ? trunkStroke : branchStroke}">${escapeXml(badgeText)}</text>`,
      ...qLines.map(
        (ln, i) =>
          `    <text x="16" y="${44 + i * 20}" font-family="${fontStack}" font-size="13.5" font-weight="650" fill="#161c2d">${escapeXml(ln)}</text>`,
      ),
      ...(kpLine
        ? [
            `    <text x="16" y="${cardH - 14}" font-family="${fontStack}" font-size="11" fill="#55607a">${escapeXml(kpLine.slice(0, 48))}</text>`,
          ]
        : []),
      `  </g>`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <defs>`,
    `    <pattern id="qfGrid" width="28" height="28" patternUnits="userSpaceOnUse">`,
    `      <path d="M 28 0 L 0 0 0 28" fill="none" stroke="${gridStroke}" stroke-width="1"/>`,
    `    </pattern>`,
    `  </defs>`,
    `  <rect width="${width}" height="${height}" fill="${bgFill}"/>`,
    `  <rect width="${width}" height="${height}" fill="url(#qfGrid)"/>`,
    `  <text x="${pad}" y="42" font-family="${fontStack}" font-size="20" font-weight="700" fill="#161c2d">${escapeXml(board?.title || 'QuestionFlow 学习画布')}</text>`,
    ...edgesSvg,
    ...cardsSvg,
    `  <text x="${width - pad}" y="${height - 14}" text-anchor="end" font-family="${fontStack}" font-size="11" fill="#8b96ae">Exported from QuestionFlow</text>`,
    `</svg>`,
  ].join('\n');
}
