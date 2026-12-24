// @ts-check
/**
 * Zero-dependency Study Tools for QuestionFlow:
 *  - NotebookLM-style Keypoint Glossary Index (`buildKeypointGlossary`)
 *  - Anki-style Active Recall Flashcard Deck (`buildFlashcardDeck`)
 */

/**
 * Strip `<kp>` tags and code fences to extract clean plain-text explanation snippets.
 * @param {string} raw
 */
function toReadablePlainText(raw) {
  return String(raw || '')
    .replace(/```(?:qf-ui|qf-widget)[^\n]*\n[\s\S]*?```/gi, '')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/<\/?kp>/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Find the most informative sentence containing `term` in `raw`.
 * @param {string} raw
 * @param {string} term
 */
function extractContextSnippet(raw, term) {
  const plain = toReadablePlainText(raw);
  if (!plain) return '';
  const sentences = plain.split(/(?<=[。！？.!?;；])\s*/).filter(Boolean);
  const hit = sentences.find((s) => s.includes(term));
  const best = hit || plain;
  return best.length > 180 ? `${best.slice(0, 180)}…` : best;
}

/**
 * Aggregate all `<kp>` keypoints across a board into a structured glossary index.
 *
 * @param {any} board
 * @returns {Array<{
 *   term: string,
 *   count: number,
 *   firstNodeId: string,
 *   firstNodeKind: 'trunk' | 'branch',
 *   explored: boolean,
 *   branchNodeId: string | null,
 *   snippet: string,
 * }>}
 */
export function buildKeypointGlossary(board) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  /** @type {Map<string, string>} term -> branchNodeId */
  const exploredByTerm = new Map();
  for (const n of nodes) {
    if (n.kind === 'branch' && typeof n.anchorKeypoint === 'string' && n.anchorKeypoint.trim()) {
      const k = n.anchorKeypoint.trim();
      if (!exploredByTerm.has(k)) exploredByTerm.set(k, n.id);
    }
  }

  /** @type {Map<string, any>} */
  const map = new Map();
  for (const n of nodes) {
    const kps = Array.isArray(n.keypoints) ? n.keypoints : [];
    for (const rawKp of kps) {
      const term = String(rawKp || '').trim();
      if (!term) continue;
      if (!map.has(term)) {
        const branchNodeId = exploredByTerm.get(term) || null;
        map.set(term, {
          term,
          count: 1,
          firstNodeId: n.id,
          firstNodeKind: n.kind === 'branch' ? 'branch' : 'trunk',
          explored: Boolean(branchNodeId),
          branchNodeId,
          snippet: extractContextSnippet(n.answerRaw, term),
        });
      } else {
        const rec = map.get(term);
        rec.count += 1;
        if (!rec.snippet) {
          rec.snippet = extractContextSnippet(n.answerRaw, term);
        }
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return Number(a.explored) - Number(b.explored);
  });
}

/**
 * Build an Anki-style active-recall flashcard deck from branch Q&A and keypoint glossary.
 *
 * @param {any} board
 * @returns {Array<{
 *   id: string,
 *   front: string,
 *   back: string,
 *   tag: string,
 *   nodeId: string,
 * }>}
 */
export function buildFlashcardDeck(board) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  /** @type {Array<{ id: string, front: string, back: string, tag: string, nodeId: string }>} */
  const cards = [];
  const coveredTerms = new Set();

  // 1. Branch deep-dive Q&A cards (highest signal for active recall)
  for (const n of nodes) {
    if (n.kind !== 'branch') continue;
    const q = String(n.question || '').trim();
    const back = toReadablePlainText(n.answerRaw);
    if (!q || !back) continue;
    const anchor = typeof n.anchorKeypoint === 'string' ? n.anchorKeypoint.trim() : '';
    if (anchor) coveredTerms.add(anchor);
    cards.push({
      id: `fc_node_${n.id}`,
      front: q,
      back: back.length > 320 ? `${back.slice(0, 320)}…` : back,
      tag: anchor || '旁路追问',
      nodeId: n.id,
    });
  }

  // 2. Remaining keypoint concept cards from glossary
  const glossary = buildKeypointGlossary(board);
  for (const item of glossary) {
    if (coveredTerms.has(item.term)) continue;
    if (!item.snippet) continue;
    cards.push({
      id: `fc_kp_${item.firstNodeId}_${item.term}`,
      front: `核心概念自测：请用自己的话解释「${item.term}」`,
      back: item.snippet,
      tag: item.term,
      nodeId: item.firstNodeId,
    });
  }

  return cards;
}
