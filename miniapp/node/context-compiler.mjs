// @ts-check

/**
 * DAG Context Compiler & Dual-Tier Session Isolation Engine for QuestionFlow.
 *
 * Guarantees:
 * 1. Main Trunk nodes (`kind === 'trunk'`) share one persistent `mainSessionId` so Fast-Forward
 *    turns have zero side-branch pollution and 100% prefix cache hit rate.
 * 2. Lasso-merged side nodes enter the next Trunk turn as an explicit `<merged_branch_notes>`
 *    preamble block (preserving prior trunk history and resolving orphan sub-branch breadcrumbs).
 * 3. Branch micro-nodes (`kind === 'branch'`) NEVER touch `mainSessionId`:
 *    - Forking from a Trunk node (or forking a parallel sibling sub-branch from an already-advanced
 *      Branch node) starts an isolated `branchSessionId` seeded with the exact Trunk snapshot up to
 *      `trunkRootId` + ancestor branch chain + anchor keypoint.
 *    - Continuing linearly down an unbranched leaf micro-node reuses its `branchSessionId` directly.
 */

const KP_TAG_GLOBAL_RE = /<kp>([\s\S]*?)<\/kp>/gi;

export const TUTOR_SYSTEM_GUARDRAIL = [
  '【QuestionFlow 分支教学工作台指令】',
  '1. 你正在协助用户进行结构化深度学习。请用清晰、直击本质的中文 Markdown 讲解。',
  '2. 请在回复正文中自然地使用 `<kp>考点名称</kp>` 标出 2～6 个核心概念、关键条件或易错术语（例如：`<kp>终止条件</kp>`、`<kp>调用栈帧</kp>`），就像大学老师给教材划重点一样。注意：`<kp>` 内只放 2～18 字的精炼术语或短语，不要包裹整句长文，也不要放进代码块 ` ``` ` 内部。',
  '3. 当前是纯知识讲解与答疑回合：除非用户明确要求检查本地代码文件，否则**请勿调用任何文件读写、Shell 终端或浏览器工具**，直接基于知识作答。',
].join('\n');

export const INTELLIGENT_UI_GUIDANCE = [
  '【Intelligent UI 交互组件协议（按需触发，克制精炼）】',
  '普通概念问答请直接用清晰 Markdown + `<kp>` 考点作答。仅当内容确实适合对比、分步演进、随堂自测或交互演示时，在正文中按需嵌入以下任一种代码块：',
  '1) 原生声明式组件 ` ```qf-ui `（合法 JSON，零额外脚本，适合高频学习结构）：',
  '   - 分步演进：`{"type":"steps","title":"...","steps":[{"title":"...","tag":"...","summary":"..."}]}`',
  '   - 概念对比：`{"type":"compare","title":"...","columns":["维度","A","B"],"rows":[["复杂度","O(n)","O(log n)"]],"note":"..."}`',
  '   - 随堂自测：`{"type":"quiz","title":"...","question":"...","options":[{"id":"A","text":"...","correct":true},{"id":"B","text":"..."}],"explanation":"..."}`',
  '   - 指标对比图：`{"type":"chart","title":"...","unit":"ms","items":[{"label":"方案A","value":12},{"label":"方案B","value":45}]}`',
  '2) 自由交互演示 ` ```qf-widget `（仅在需要滑块模拟器、算法动画、状态机/公式交互可视化时使用）：输出自包含纯亮色 HTML/CSS/SVG/JS（禁止外链 CDN，可使用 CSS 变量 `var(--qf-indigo)` / `var(--qf-border)`，可调用 `window.qfBridge.askBranch({topic,question})` 派生旁路追问）。',
].join('\n');

const KP_BRIEF_REMINDER =
  '（提示：请在讲解中继续用 `<kp>核心概念</kp>` 划出本轮 2～5 个关键考点词，勿放在代码块内，无需调用本地文件/终端工具。）';

const IUI_BRIEF_REMINDER =
  '（若本轮适合对比/分步演进/自测或交互演示，可按需附带 1 个 `qf-ui` JSON 或 `qf-widget` 自包含 HTML 交互块。）';

/**
 * Extract deduplicated `<kp>...</kp>` terms from an assistant answer.
 * @param {string} rawText
 * @returns {string[]}
 */
export function extractKeypointsFromText(rawText) {
  if (!rawText) return [];
  // Strip fenced code blocks before extracting keypoints so accidental examples inside code aren't indexed
  const withoutCode = String(rawText).replace(/```[\s\S]*?```/g, '');
  /** @type {string[]} */
  const list = [];
  const seen = new Set();
  let match;
  KP_TAG_GLOBAL_RE.lastIndex = 0;
  while ((match = KP_TAG_GLOBAL_RE.exec(withoutCode)) !== null) {
    const cleaned = match[1].replace(/\s+/g, ' ').trim();
    if (cleaned && cleaned.length <= 48 && !seen.has(cleaned)) {
      seen.add(cleaned);
      list.push(cleaned);
    }
  }
  return list;
}

/**
 * Remove `<kp>` wrapper tags when quoting prior answers into prompts.
 * @param {string} rawText
 * @returns {string}
 */
export function stripKeypointTags(rawText) {
  if (!rawText) return '';
  return String(rawText).replace(/<\/?kp>/gi, '');
}

/**
 * Truncate overly long historical text while keeping head and tail conclusions intact.
 * @param {string} text
 * @param {number} maxChars
 */
function clipMiddle(text, maxChars = 1800) {
  const clean = stripKeypointTags(text).trim();
  if (clean.length <= maxChars) return clean;
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  return `${clean.slice(0, head)}\n...(中段细节已折叠)...\n${clean.slice(-tail)}`;
}

/**
 * Return the ordered list of Trunk nodes up to and including `stopAtTrunkId` (or all if omitted).
 * @param {any} board
 * @param {string | null} [stopAtTrunkId]
 */
export function getTrunkChain(board, stopAtTrunkId = null) {
  const trunks = (board.nodes || []).filter((n) => n.kind === 'trunk');
  if (!stopAtTrunkId) return trunks;
  const idx = trunks.findIndex((n) => n.id === stopAtTrunkId);
  return idx >= 0 ? trunks.slice(0, idx + 1) : trunks;
}

/**
 * Return the ordered ancestor chain of branch nodes from root-most branch down to `branchNode`.
 * @param {any} board
 * @param {any} branchNode
 * @returns {any[]}
 */
export function getBranchLineage(board, branchNode) {
  const byId = new Map((board.nodes || []).map((n) => [n.id, n]));
  const chain = [];
  let cur = branchNode;
  const visited = new Set();
  while (cur && cur.kind === 'branch' && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return chain;
}

/**
 * Topologically & chronologically order a set of circled branch node IDs, and enrich any
 * orphan sub-branch node (whose parent branch node wasn't circled) with its lineage breadcrumb.
 * @param {any} board
 * @param {readonly string[]} selectedIds
 */
export function resolveMergedBranches(board, selectedIds) {
  const byId = new Map((board.nodes || []).map((n) => [n.id, n]));
  const selectedSet = new Set(selectedIds || []);
  /** @type {Array<{ node: any, depth: number, breadcrumb: string }>} */
  const items = [];

  for (const id of selectedSet) {
    const node = byId.get(id);
    if (!node || node.kind !== 'branch') continue;
    if (!node.question && !node.answerRaw) continue;
    const lineage = getBranchLineage(board, node);
    const depth = lineage.length;
    // Build breadcrumb from unselected ancestors + anchor keypoint so pronouns never dangle
    const breadcrumbParts = [];
    const rootAnchor = lineage[0]?.anchorKeypoint;
    if (rootAnchor) breadcrumbParts.push(`考点「${rootAnchor}」`);
    for (let i = 0; i < lineage.length - 1; i++) {
      const anc = lineage[i];
      if (!selectedSet.has(anc.id)) {
        const shortQ = String(anc.question || '').trim().slice(0, 36);
        breadcrumbParts.push(`前置追问「${shortQ}${anc.question?.length > 36 ? '…' : ''}」`);
      }
    }
    if (node.anchorKeypoint && node.anchorKeypoint !== rootAnchor) {
      breadcrumbParts.push(`子考点「${node.anchorKeypoint}」`);
    }
    items.push({
      node,
      depth,
      breadcrumb: breadcrumbParts.join(' → '),
    });
  }

  // Sort by trunk appearance order, then depth (parents before children), then creation time
  const trunkOrder = new Map(
    (board.nodes || [])
      .filter((n) => n.kind === 'trunk')
      .map((n, idx) => [n.id, idx]),
  );
  items.sort((a, b) => {
    const ta = trunkOrder.get(a.node.trunkRootId) ?? 999;
    const tb = trunkOrder.get(b.node.trunkRootId) ?? 999;
    if (ta !== tb) return ta - tb;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return (a.node.createdAtMs || 0) - (b.node.createdAtMs || 0);
  });

  return items;
}

/**
 * Format `<merged_branch_notes>` block for a Trunk turn, or build a Squash pre-pass prompt.
 * @param {ReturnType<typeof resolveMergedBranches>} mergedItems
 * @param {'raw' | 'squash'} mergeMode
 * @param {string | null} [squashedSummary]
 */
export function formatMergedNotesBlock(mergedItems, mergeMode, squashedSummary = null) {
  if (!mergedItems.length) return '';

  if (mergeMode === 'squash' && squashedSummary && squashedSummary.trim()) {
    return [
      `<merged_branch_notes mode="squash" count="${mergedItems.length}">`,
      '以下是用户在旁路追问画布中圈选并浓缩后的关键认知与已澄清疑点，请将其融入接下来的主线教学上下文：',
      squashedSummary.trim(),
      '</merged_branch_notes>',
    ].join('\n');
  }

  const lines = [
    `<merged_branch_notes mode="raw" count="${mergedItems.length}">`,
    '以下是用户在旁路追问画布中圈选并回主线的问答记录，请将其作为你已知的背景上下文衔接回答下一个主线问题：',
  ];
  mergedItems.forEach((item, idx) => {
    const prefix = item.breadcrumb ? `[${item.breadcrumb}] ` : '';
    const ans = clipMiddle(item.node.answerRaw || '（尚未生成回复）', 1200);
    lines.push(`${idx + 1}. ${prefix}追问：${item.node.question}`);
    lines.push(`   解答：${ans}`);
  });
  lines.push('</merged_branch_notes>');
  return lines.join('\n');
}

/**
 * Build a fast one-shot prompt to squash multiple circled branch Q&As into 3-5 dense bullet takeaways.
 * @param {ReturnType<typeof resolveMergedBranches>} mergedItems
 */
export function buildSquashPrepassPrompt(mergedItems) {
  const raw = mergedItems
    .map((item, idx) => {
      const prefix = item.breadcrumb ? `（脉络：${item.breadcrumb}）` : '';
      return `【小节点 ${idx + 1}】${prefix}\n问：${item.node.question}\n答：${clipMiddle(item.node.answerRaw || '', 1000)}`;
    })
    .join('\n\n');

  return [
    '请将以下用户在学习过程中产生的旁路追问问答，浓缩提炼为 3～5 条高信息密度的「已澄清认知要点」（使用 `- ` 无序列表，保留关键技术结论与边界条件，总字数控制在 260 字以内，不要寒暄，不要调用任何工具）：',
    '',
    raw,
  ].join('\n');
}

/**
 * Compile the execution plan for either a Main Trunk turn or an isolated Branch Micro-Node turn.
 *
 * @param {any} board
 * @param {{
 *   kind: 'trunk' | 'branch',
 *   question: string,
 *   parentId?: string | null,
 *   anchorKeypoint?: string | null,
 *   mergedFromIds?: string[],
 *   mergeMode?: 'raw' | 'squash' | null,
 *   excludeNodeId?: string | null,
 *   intelligentUi?: boolean,
 *   attachmentsTextBlock?: string | null,
 * }} input
 */
export function compileTurnPlan(board, input) {
  const nodes = (board.nodes || []).filter((n) => n.id !== input.excludeNodeId);
  const viewBoard = { ...board, nodes };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const enableIui = input.intelligentUi !== false;
  const attBlock = input.attachmentsTextBlock ? String(input.attachmentsTextBlock).trim() : '';

  if (input.kind === 'trunk') {
    const priorTrunks = getTrunkChain(viewBoard).filter((n) => n.status === 'finished' || n.answerRaw);
    const lastTrunk = priorTrunks[priorTrunks.length - 1] ?? null;
    const mergedFromIds = Array.isArray(input.mergedFromIds) ? input.mergedFromIds : [];
    const mergeMode = mergedFromIds.length > 0 ? (input.mergeMode === 'raw' ? 'raw' : 'squash') : null;
    const mergedItems = mergedFromIds.length > 0 ? resolveMergedBranches(viewBoard, mergedFromIds) : [];

    // Can we continue an existing host mainSessionId?
    // Note: if priorTrunks exist from a pre-seeded starter board (where mainSessionId === null),
    // we seed the newly created mainSessionId with those prior trunk turns so nothing is lost!
    const hasLiveMainSession = Boolean(board.mainSessionId);
    const needsSquashPrepass = mergeMode === 'squash' && mergedItems.length >= 2;

    /**
     * Finalize prompt once optional `squashedSummary` is ready.
     * @param {string | null} [squashedSummary]
     */
    const buildFinalTrunkPrompt = (squashedSummary = null) => {
      const parts = [];
      if (!hasLiveMainSession) {
        parts.push(TUTOR_SYSTEM_GUARDRAIL);
        if (enableIui) {
          parts.push(INTELLIGENT_UI_GUIDANCE);
        }
        if (priorTrunks.length > 0) {
          parts.push('<trunk_history>');
          priorTrunks.forEach((t, i) => {
            parts.push(`[主线第 ${i + 1} 轮提问]：${t.question}`);
            parts.push(`[主线第 ${i + 1} 轮讲解]：${clipMiddle(t.answerRaw || '', 2200)}`);
          });
          parts.push('</trunk_history>');
        }
      }

      const mergeBlock = formatMergedNotesBlock(mergedItems, mergeMode || 'raw', squashedSummary);
      if (mergeBlock) {
        parts.push(mergeBlock);
      }

      if (attBlock) {
        parts.push(attBlock);
      }

      const reminder = enableIui ? `${KP_BRIEF_REMINDER}\n${IUI_BRIEF_REMINDER}` : KP_BRIEF_REMINDER;
      parts.push(
        hasLiveMainSession
          ? `${input.question.trim()}\n\n${reminder}`
          : `【当前主线提问】：${input.question.trim()}`,
      );
      return parts.join('\n\n');
    };

    return {
      kind: 'trunk',
      parentId: lastTrunk ? lastTrunk.id : null,
      trunkRootId: null, // Self will be its own trunkRootId once assigned id
      reuseSessionId: hasLiveMainSession ? board.mainSessionId : undefined,
      nextSessionTurn: priorTrunks.length + 1,
      mergedItems,
      mergeMode,
      squashPrepassPrompt: needsSquashPrepass ? buildSquashPrepassPrompt(mergedItems) : null,
      buildPrompt: buildFinalTrunkPrompt,
    };
  }

  // Branch Micro-Node Turn
  const parent = input.parentId ? byId.get(input.parentId) : null;
  if (!parent) {
    const err = new Error('Branch node requires an existing parentId');
    // @ts-ignore
    err.code = 'INVALID_ARGUMENTS';
    throw err;
  }

  const trunkRootId = parent.kind === 'trunk' ? parent.id : parent.trunkRootId;
  const anchorKeypoint = input.anchorKeypoint ? String(input.anchorKeypoint).trim() : null;

  // Check if we can safely continue parent's branchSessionId without colliding with a sibling child!
  let canContinueBranchSession = false;
  if (parent.kind === 'branch' && parent.branchSessionId) {
    const parentTurn = parent.branchSessionTurn || 1;
    const siblingAlreadyAdvanced = nodes.some(
      (n) =>
        n.kind === 'branch' &&
        n.id !== parent.id &&
        n.branchSessionId === parent.branchSessionId &&
        (n.branchSessionTurn || 0) > parentTurn,
    );
    canContinueBranchSession = !siblingAlreadyAdvanced;
  }

  const nextBranchTurn = canContinueBranchSession ? (parent.branchSessionTurn || 1) + 1 : 1;

  const buildFinalBranchPrompt = () => {
    if (canContinueBranchSession) {
      const anchorLine = anchorKeypoint ? `[聚焦子考点：「${anchorKeypoint}」]\n` : '';
      const attPrefix = attBlock ? `${attBlock}\n\n` : '';
      return `${attPrefix}${anchorLine}${input.question.trim()}\n\n（请针对这个追问简明扼要地解答，可用 \`<kp>关键词</kp>\` 标出 1～3 个核心术语，无需调用工具。）`;
    }

    // Fresh isolated branch session: pack Trunk history up to `trunkRootId` + ancestor branch chain
    const trunksUpToRoot = getTrunkChain(viewBoard, trunkRootId);
    const ancestorBranches = parent.kind === 'branch' ? getBranchLineage(viewBoard, parent) : [];

    const parts = [
      TUTOR_SYSTEM_GUARDRAIL,
      '你现在位于主线旁侧的【局部追问小节点】中：只针对用户当前这一个具体小问题做精准、紧凑的扫盲或深挖（建议 100～350 字讲透，必要时配简短示例，并用 `<kp>术语</kp>` 标出 1～3 个核心概念以便继续追问）。你的回答不会污染主线进度。',
    ];
    if (enableIui) {
      parts.push(
        '（若该局部问题非常适合用紧凑对比/小自测/微型演示说明，可使用 1 个简短 `qf-ui` 块，避免在 344px 窄卡内输出过重的大块界面。）',
      );
    }

    if (trunksUpToRoot.length > 0) {
      parts.push('<main_trunk_context>');
      trunksUpToRoot.forEach((t, idx) => {
        const isTargetTrunk = t.id === trunkRootId;
        const maxLen = isTargetTrunk ? 2600 : 900;
        parts.push(`[主线 ${idx + 1} · 问]：${t.question}`);
        parts.push(`[主线 ${idx + 1} · 答]：${clipMiddle(t.answerRaw || '', maxLen)}`);
      });
      parts.push('</main_trunk_context>');
    }

    if (ancestorBranches.length > 0) {
      parts.push('<branch_chain_context>');
      ancestorBranches.forEach((b, idx) => {
        const kpTag = b.anchorKeypoint ? `（锚定考点：${b.anchorKeypoint}）` : '';
        parts.push(`[前置追问 ${idx + 1}${kpTag}]：${b.question}`);
        parts.push(`[前置解答 ${idx + 1}]：${clipMiddle(b.answerRaw || '', 1200)}`);
      });
      parts.push('</branch_chain_context>');
    }

    if (attBlock) {
      parts.push(attBlock);
    }
    if (anchorKeypoint) {
      parts.push(`【当前锚定考点】：「${anchorKeypoint}」`);
    }
    parts.push(`【当前小节点追问】：${input.question.trim()}`);
    return parts.join('\n\n');
  };

  return {
    kind: 'branch',
    parentId: parent.id,
    trunkRootId,
    reuseSessionId: canContinueBranchSession ? parent.branchSessionId : undefined,
    nextSessionTurn: nextBranchTurn,
    mergedItems: [],
    mergeMode: null,
    squashPrepassPrompt: null,
    buildPrompt: buildFinalBranchPrompt,
  };
}
