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
      const anchor = kid.anchorKeypoint ? ` [${kid.anchorKeypoint}]` : '';
      lines.push(`${headingHashes} ↳ 旁路追问${anchor}：${String(kid.question || '').trim()}`);
      lines.push('');
      const ans = cleanAnswerForMarkdown(kid.answerRaw);
      if (ans) {
        lines.push(ans, '');
      }
      emitBranches(kid.id, depth + 1);
    }
  }

  trunks.forEach((trunk, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    lines.push(`## 主线 ${num} · ${String(trunk.question || '').trim()}`);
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
    emitBranches(trunk.id, 1);
  });

  return `${lines.join('\n').trimEnd()}\n`;
}
