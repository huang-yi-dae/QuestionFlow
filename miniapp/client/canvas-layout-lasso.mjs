// @ts-check

/**
 * Dual-Orientation Spine-Anchored Auto-Layout (`vertical` & `horizontal`)
 * & SVG Polygon Lasso Hit-Testing Engine.
 *
 * Pure ES module (zero DOM globals) so all layout coordinates, non-overlap invariants,
 * Bezier edge paths, and Lasso polygon intersection rules are 100% unit-testable in `node:test`.
 */

export const LAYOUT_METRICS = {
  // Vertical Main Trunk (Trunk top->bottom on left spine, Branches grow left->right)
  TRUNK_X: 0,
  TRUNK_Y: 0,
  TRUNK_WIDTH: 620,
  DEFAULT_TRUNK_HEIGHT: 256,
  CORRIDOR_GAP_X: 92, // Dedicated vertical corridor for Fork & Merge curves in `vertical` mode
  BRANCH_WIDTH: 344,
  DEFAULT_BRANCH_HEIGHT: 176,
  BRANCH_GAP_X: 64,
  BRANCH_GAP_Y: 22,
  TRUNK_GAP_Y: 64,
  COMPOSER_GAP_Y: 42,

  // Horizontal Main Trunk (Trunk left->right on top rail, Branches grow top->bottom)
  CORRIDOR_GAP_Y: 88, // Dedicated horizontal corridor below Trunk rail in `horizontal` mode
  BRANCH_H_GAP_X: 28, // Horizontal gap between sibling branch cards under a horizontal Trunk node
  BRANCH_H_GAP_Y: 56, // Vertical gap between parent branch and child sub-branch in `horizontal` mode
  TRUNK_GAP_X: 88, // Horizontal gap between consecutive Trunk columns in `horizontal` mode
  COMPOSER_GAP_X: 64,
};

/**
 * Normalize trunk direction option.
 * @param {any} raw
 * @returns {'vertical' | 'horizontal'}
 */
export function normalizeTrunkDirection(raw) {
  return raw === 'horizontal' ? 'horizontal' : 'vertical';
}

/**
 * Normalize visual theme (`blueprint` = Dir 2 default, `marker` = Dir 3 brutalist sticker).
 * @param {any} raw
 * @returns {'blueprint' | 'marker'}
 */
export function normalizeTheme(raw) {
  return raw === 'marker' ? 'marker' : 'blueprint';
}

/**
 * Normalize interactive view mode:
 * - `'canvas'`  (Dir 2/3 infinite branching canvas)
 * - `'radial'`  (Dir 4 concentric knowledge atlas — newest branch ALWAYS on right, older auto-shifted left)
 * - `'columns'` (Dir 5 Miller Columns cascading directory)
 * @param {any} raw
 * @returns {'canvas' | 'radial' | 'columns'}
 */
export function normalizeViewMode(raw) {
  if (raw === 'radial' || raw === 'columns') return raw;
  return 'canvas';
}

/**
 * Compute concentric radial atlas layout (Direction 4).
 *
 * Key invariant requested by user:
 *   When adding a new 1st-ring branch to a trunk node, the NEWEST branch ALWAYS sits on
 *   the RIGHT side (+X of the trunk center), while all older branches automatically shift
 *   toward the LEFT side (-X) so the user's newest inquiry stays anchored at rightmost focus.
 *
 * @param {readonly any[]} nodes
 * @param {Map<string, number> | Record<string, number>} [measuredHeights]
 * @param {'vertical' | 'horizontal'} [direction]
 */
export function computeRadialLayout(
  nodes = [],
  measuredHeights = new Map(),
  direction = 'vertical',
) {
  const dir = normalizeTrunkDirection(direction);
  const getH = (node) => {
    const raw =
      measuredHeights instanceof Map
        ? measuredHeights.get(node.id)
        : measuredHeights && typeof measuredHeights === 'object'
          ? measuredHeights[node.id]
          : undefined;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 40) return Math.ceil(raw);
    return node.kind === 'trunk'
      ? LAYOUT_METRICS.DEFAULT_TRUNK_HEIGHT
      : LAYOUT_METRICS.DEFAULT_BRANCH_HEIGHT;
  };

  const trunks = nodes.filter((n) => n.kind === 'trunk');
  /** @type {Map<string, any[]>} */
  const childrenByParent = new Map();
  for (const n of nodes) {
    if (n.kind === 'branch' && n.parentId) {
      if (!childrenByParent.has(n.parentId)) childrenByParent.set(n.parentId, []);
      childrenByParent.get(n.parentId)?.push(n);
    }
  }
  // Keep oldest -> newest ordering for deterministic right-biased push
  for (const kids of childrenByParent.values()) {
    kids.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
  }

  /** @type {Map<string, { id: string, kind: 'trunk' | 'branch', x: number, y: number, width: number, height: number, depth: number, hidden: boolean, branchDescendantCount: number }>} */
  const boxes = new Map();
  /** @type {Array<{ id: string, kind: 'spine' | 'fork' | 'merge', fromId: string, toId: string, path: string }>} */
  const edges = [];
  /** @type {Array<{ cx: number, cy: number, r: number, label?: string }>} */
  const rings = [];

  const countBranchDescendants = (parentId) => {
    const kids = childrenByParent.get(parentId) || [];
    let total = kids.length;
    for (const k of kids) total += countBranchDescendants(k.id);
    return total;
  };

  const placeSubtree = (branchNode, depth, x, y, side, hidden) => {
    const h = getH(branchNode);
    const w = LAYOUT_METRICS.BRANCH_WIDTH;
    const dx = Number(branchNode.offsetDelta?.dx) || 0;
    const dy = Number(branchNode.offsetDelta?.dy) || 0;
    boxes.set(branchNode.id, {
      id: branchNode.id,
      kind: 'branch',
      x: x + dx,
      y: y + dy,
      width: w,
      height: h,
      depth,
      hidden,
      branchDescendantCount: countBranchDescendants(branchNode.id),
    });

    const kids = childrenByParent.get(branchNode.id) || [];
    if (kids.length === 0) return;

    const childOffsetX = side >= 0 ? w + 58 : -(w + 58);
    let cursorY = y - Math.round(((kids.length - 1) * (LAYOUT_METRICS.DEFAULT_BRANCH_HEIGHT + 24)) / 2);
    for (const k of kids) {
      const kH = getH(k);
      placeSubtree(k, depth + 1, x + dx + childOffsetX, cursorY, side, hidden);
      cursorY += kH + 24;
    }
  };

  let cursorX = 0;
  let cursorY = 0;
  const trunkW = LAYOUT_METRICS.TRUNK_WIDTH;

  for (const trunk of trunks) {
    const trunkH = getH(trunk);
    const collapsed = Boolean(trunk.collapsedBranches);
    const tx = dir === 'vertical' ? 0 : cursorX;
    const ty = dir === 'vertical' ? cursorY : 0;
    const cx = tx + trunkW / 2;
    const cy = ty + trunkH / 2;

    boxes.set(trunk.id, {
      id: trunk.id,
      kind: 'trunk',
      x: tx,
      y: ty,
      width: trunkW,
      height: trunkH,
      depth: 0,
      hidden: false,
      branchDescendantCount: countBranchDescendants(trunk.id),
    });

    rings.push({ cx, cy, r: 440 });
    rings.push({ cx, cy, r: 720 });

    const directBranches = childrenByParent.get(trunk.id) || [];
    const total = directBranches.length;

    if (total > 0) {
      // RIGHT-BIASED NEWEST-FIRST PLACEMENT:
      // The newest branch (idx === total - 1) is ALWAYS placed on the RIGHT (+X) of the trunk.
      // Every older branch (idx < total - 1) is pushed progressively toward the LEFT (-X).
      const newest = directBranches[total - 1];
      const older = directBranches.slice(0, total - 1);

      const rightX = tx + trunkW + 86;
      const rightY = cy - Math.round(getH(newest) * 0.5);
      placeSubtree(newest, 1, rightX, rightY, 1, collapsed);

      if (older.length > 0) {
        const leftX = tx - LAYOUT_METRICS.BRANCH_WIDTH - 86;
        let totalLeftSpan = 0;
        older.forEach((b, i) => {
          if (i > 0) totalLeftSpan += 24;
          totalLeftSpan += getH(b);
        });
        // Oldest sits furthest out / top-left; newer-old sits closer to trunk center
        let leftY = cy - Math.round(totalLeftSpan * 0.5);
        older.forEach((b, i) => {
          const arcPull = (older.length - 1 - i) * 18;
          placeSubtree(b, 1, leftX - arcPull, leftY, -1, collapsed);
          leftY += getH(b) + 24;
        });
      }
    }

    if (dir === 'vertical') {
      const oldestSpan =
        total > 1 ? Math.max(trunkH, (total - 1) * 206) : trunkH;
      cursorY += Math.max(trunkH, oldestSpan) + 120;
    } else {
      cursorX += trunkW + 880;
    }
  }

  const composerBox =
    dir === 'vertical'
      ? { x: 0, y: cursorY, width: trunkW }
      : { x: cursorX, y: 0, width: trunkW };

  // Spine Edges
  for (let i = 0; i < trunks.length - 1; i++) {
    const a = boxes.get(trunks[i].id);
    const b = boxes.get(trunks[i + 1].id);
    if (!a || !b) continue;
    if (dir === 'vertical') {
      edges.push({
        id: `spine_${a.id}_${b.id}`,
        kind: 'spine',
        fromId: a.id,
        toId: b.id,
        path: `M ${a.x + a.width / 2} ${a.y + a.height} L ${b.x + b.width / 2} ${b.y}`,
      });
    } else {
      edges.push({
        id: `spine_${a.id}_${b.id}`,
        kind: 'spine',
        fromId: a.id,
        toId: b.id,
        path: `M ${a.x + a.width} ${a.y + 44} L ${b.x} ${b.y + 44}`,
      });
    }
  }

  // Radial Fork Edges (left/right side aware)
  for (const n of nodes) {
    if (n.kind !== 'branch' || !n.parentId) continue;
    const childBox = boxes.get(n.id);
    const parentBox = boxes.get(n.parentId);
    if (!childBox || !parentBox || childBox.hidden || parentBox.hidden) continue;

    const childOnRight = childBox.x + childBox.width / 2 >= parentBox.x + parentBox.width / 2;
    const sx = childOnRight ? parentBox.x + parentBox.width : parentBox.x;
    const sy = parentBox.y + Math.round(parentBox.height * 0.5);
    const tx = childOnRight ? childBox.x : childBox.x + childBox.width;
    const ty = childBox.y + Math.round(childBox.height * 0.45);
    const midX = Math.round((sx + tx) * 0.5);
    edges.push({
      id: `fork_${parentBox.id}_${childBox.id}`,
      kind: 'fork',
      fromId: parentBox.id,
      toId: childBox.id,
      path: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
    });
  }

  // Merge Edges back to Trunk
  for (const t of trunks) {
    if (!Array.isArray(t.mergedFromIds) || t.mergedFromIds.length === 0) continue;
    const targetBox = boxes.get(t.id);
    if (!targetBox) continue;
    t.mergedFromIds.forEach((srcId, idx) => {
      const srcBox = boxes.get(srcId);
      if (!srcBox || srcBox.hidden) return;
      const onRight = srcBox.x >= targetBox.x;
      const sx = onRight ? srcBox.x : srcBox.x + srcBox.width;
      const sy = srcBox.y + srcBox.height;
      const tx = onRight ? targetBox.x + targetBox.width : targetBox.x;
      const ty = targetBox.y + 36 + idx * 10;
      const ctrlX = Math.round((sx + tx) * 0.5);
      edges.push({
        id: `merge_${srcBox.id}_${targetBox.id}`,
        kind: 'merge',
        fromId: srcBox.id,
        toId: targetBox.id,
        path: `M ${sx} ${sy} Q ${ctrlX} ${ty}, ${tx} ${ty}`,
      });
    });
  }

  let minX = 0;
  let minY = 0;
  let maxX = composerBox.x + composerBox.width;
  let maxY = composerBox.y + 220;
  for (const box of boxes.values()) {
    if (box.hidden) continue;
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }

  return {
    direction: dir,
    boxes,
    composerBox,
    edges,
    rings,
    bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
  };
}

/**
 * Compute deterministic, overlap-free 2D positions for all Trunk nodes, Branch subtrees,
 * the Trunk Continuation Composer, and SVG Fork / Spine / Merge curves in either
 * `'vertical'` (top-to-bottom trunk) or `'horizontal'` (left-to-right trunk) orientation.
 *
 * @param {readonly any[]} nodes
 * @param {Map<string, number> | Record<string, number>} [measuredHeights]
 * @param {'vertical' | 'horizontal'} [direction]
 */
export function computeBoardLayout(
  nodes = [],
  measuredHeights = new Map(),
  direction = 'vertical',
) {
  const dir = normalizeTrunkDirection(direction);
  const getH = (node) => {
    const raw =
      measuredHeights instanceof Map
        ? measuredHeights.get(node.id)
        : measuredHeights && typeof measuredHeights === 'object'
          ? measuredHeights[node.id]
          : undefined;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 40) return Math.ceil(raw);
    return node.kind === 'trunk'
      ? LAYOUT_METRICS.DEFAULT_TRUNK_HEIGHT
      : LAYOUT_METRICS.DEFAULT_BRANCH_HEIGHT;
  };

  const trunks = nodes.filter((n) => n.kind === 'trunk');
  /** @type {Map<string, any[]>} */
  const childrenByParent = new Map();
  for (const n of nodes) {
    if (n.kind === 'branch' && n.parentId) {
      if (!childrenByParent.has(n.parentId)) childrenByParent.set(n.parentId, []);
      childrenByParent.get(n.parentId)?.push(n);
    }
  }

  /** @type {Map<string, { id: string, kind: 'trunk' | 'branch', x: number, y: number, width: number, height: number, depth: number, hidden: boolean, branchDescendantCount: number }>} */
  const boxes = new Map();

  /**
   * @param {string} parentId
   * @returns {number}
   */
  function countBranchDescendants(parentId) {
    const kids = childrenByParent.get(parentId) || [];
    let total = kids.length;
    for (const k of kids) {
      total += countBranchDescendants(k.id);
    }
    return total;
  }

  /** @type {{ x: number, y: number, width: number }} */
  let composerBox;
  /** @type {Array<{ id: string, kind: 'spine' | 'fork' | 'merge', fromId: string, toId: string, path: string }>} */
  const edges = [];

  if (dir === 'vertical') {
    // =========================================================================
    // MODE A: VERTICAL MAIN TRUNK (Top -> Bottom Spine, Rightward Branch Trees)
    // =========================================================================
    const measureVerticalSpan = (branchNode) => {
      const selfH = getH(branchNode);
      const kids = childrenByParent.get(branchNode.id) || [];
      if (kids.length === 0) return selfH;
      let kidsSpan = 0;
      kids.forEach((k, idx) => {
        if (idx > 0) kidsSpan += LAYOUT_METRICS.BRANCH_GAP_Y;
        kidsSpan += measureVerticalSpan(k);
      });
      return Math.max(selfH, kidsSpan);
    };

    const placeRightwardSubtree = (branchNode, depth, topY, hidden) => {
      const selfH = getH(branchNode);
      const span = measureVerticalSpan(branchNode);
      const baseX =
        LAYOUT_METRICS.TRUNK_X +
        LAYOUT_METRICS.TRUNK_WIDTH +
        LAYOUT_METRICS.CORRIDOR_GAP_X +
        (depth - 1) * (LAYOUT_METRICS.BRANCH_WIDTH + LAYOUT_METRICS.BRANCH_GAP_X);

      const dx = Number(branchNode.offsetDelta?.dx) || 0;
      const dy = Number(branchNode.offsetDelta?.dy) || 0;
      const baseY = topY + Math.min(28, Math.max(0, Math.round((span - selfH) * 0.18)));

      boxes.set(branchNode.id, {
        id: branchNode.id,
        kind: 'branch',
        x: baseX + dx,
        y: baseY + dy,
        width: LAYOUT_METRICS.BRANCH_WIDTH,
        height: selfH,
        depth,
        hidden,
        branchDescendantCount: countBranchDescendants(branchNode.id),
      });

      const kids = childrenByParent.get(branchNode.id) || [];
      let cursorY = topY;
      for (const k of kids) {
        const kSpan = placeRightwardSubtree(k, depth + 1, cursorY, hidden);
        cursorY += kSpan + LAYOUT_METRICS.BRANCH_GAP_Y;
      }
      return span;
    };

    let cursorTrunkY = 0;
    for (const trunk of trunks) {
      const trunkH = getH(trunk);
      const totalBranches = countBranchDescendants(trunk.id);
      const collapsed = Boolean(trunk.collapsedBranches);

      boxes.set(trunk.id, {
        id: trunk.id,
        kind: 'trunk',
        x: LAYOUT_METRICS.TRUNK_X,
        y: cursorTrunkY,
        width: LAYOUT_METRICS.TRUNK_WIDTH,
        height: trunkH,
        depth: 0,
        hidden: false,
        branchDescendantCount: totalBranches,
      });

      const directBranches = childrenByParent.get(trunk.id) || [];
      let branchCursorY = cursorTrunkY;
      let consumedBranchHeight = 0;

      if (directBranches.length > 0) {
        for (const b of directBranches) {
          const span = placeRightwardSubtree(b, 1, branchCursorY, collapsed);
          if (!collapsed) {
            branchCursorY += span + LAYOUT_METRICS.BRANCH_GAP_Y;
          }
        }
        if (!collapsed) {
          consumedBranchHeight = branchCursorY - cursorTrunkY - LAYOUT_METRICS.BRANCH_GAP_Y;
        }
      }

      const rowSpan = collapsed ? trunkH : Math.max(trunkH, consumedBranchHeight);
      cursorTrunkY += rowSpan + LAYOUT_METRICS.TRUNK_GAP_Y;
    }

    composerBox = {
      x: LAYOUT_METRICS.TRUNK_X,
      y:
        trunks.length === 0
          ? 0
          : cursorTrunkY - LAYOUT_METRICS.TRUNK_GAP_Y + LAYOUT_METRICS.COMPOSER_GAP_Y,
      width: LAYOUT_METRICS.TRUNK_WIDTH,
    };

    // Vertical Spine Edges
    for (let i = 0; i < trunks.length - 1; i++) {
      const a = boxes.get(trunks[i].id);
      const b = boxes.get(trunks[i + 1].id);
      if (!a || !b) continue;
      const sx = a.x + 34;
      const sy = a.y + a.height;
      const tx = b.x + 34;
      const ty = b.y;
      edges.push({
        id: `spine_${a.id}_${b.id}`,
        kind: 'spine',
        fromId: a.id,
        toId: b.id,
        path: `M ${sx} ${sy} L ${tx} ${ty}`,
      });
    }

    // Rightward Fork Edges
    for (const n of nodes) {
      if (n.kind !== 'branch' || !n.parentId) continue;
      const childBox = boxes.get(n.id);
      const parentBox = boxes.get(n.parentId);
      if (!childBox || !parentBox || childBox.hidden || parentBox.hidden) continue;

      const sx = parentBox.x + parentBox.width;
      const sy = parentBox.y + Math.min(54, Math.round(parentBox.height * 0.36));
      const tx = childBox.x;
      const ty = childBox.y + 32;
      const c1x = sx + Math.max(32, Math.round((tx - sx) * 0.48));
      const c2x = tx - Math.max(32, Math.round((tx - sx) * 0.48));

      edges.push({
        id: `fork_${parentBox.id}_${childBox.id}`,
        kind: 'fork',
        fromId: parentBox.id,
        toId: childBox.id,
        path: `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ty}, ${tx} ${ty}`,
      });
    }

    // Vertical Corridor Merge Edges
    const corridorX = LAYOUT_METRICS.TRUNK_X + LAYOUT_METRICS.TRUNK_WIDTH + 44;
    for (const t of trunks) {
      if (!Array.isArray(t.mergedFromIds) || t.mergedFromIds.length === 0) continue;
      const targetBox = boxes.get(t.id);
      if (!targetBox) continue;

      t.mergedFromIds.forEach((srcId, idx) => {
        const srcBox = boxes.get(srcId);
        if (!srcBox || srcBox.hidden) return;
        const sx = srcBox.x + 24;
        const sy = srcBox.y + srcBox.height;
        const tx = targetBox.x + targetBox.width;
        const ty = targetBox.y + Math.min(targetBox.height - 20, 28 + idx * 8);
        const midY = Math.round((sy + ty) * 0.55);

        edges.push({
          id: `merge_${srcBox.id}_${targetBox.id}`,
          kind: 'merge',
          fromId: srcBox.id,
          toId: targetBox.id,
          path: `M ${sx} ${sy} C ${sx} ${midY}, ${corridorX} ${ty - 8}, ${tx} ${ty}`,
        });
      });
    }
  } else {
    // =========================================================================
    // MODE B: HORIZONTAL MAIN TRUNK (Left -> Right Rail, Downward Branch Trees)
    // =========================================================================
    const measureHorizontalSpan = (branchNode) => {
      const selfW = LAYOUT_METRICS.BRANCH_WIDTH;
      const kids = childrenByParent.get(branchNode.id) || [];
      if (kids.length === 0) return selfW;
      let kidsW = 0;
      kids.forEach((k, idx) => {
        if (idx > 0) kidsW += LAYOUT_METRICS.BRANCH_H_GAP_X;
        kidsW += measureHorizontalSpan(k);
      });
      return Math.max(selfW, kidsW);
    };

    const placeDownwardSubtree = (branchNode, depth, leftX, topY, hidden) => {
      const selfW = LAYOUT_METRICS.BRANCH_WIDTH;
      const selfH = getH(branchNode);
      const spanW = measureHorizontalSpan(branchNode);
      const dx = Number(branchNode.offsetDelta?.dx) || 0;
      const dy = Number(branchNode.offsetDelta?.dy) || 0;
      // Center parent card horizontally over its downward sub-branches
      const baseX = leftX + Math.round((spanW - selfW) * 0.5);

      boxes.set(branchNode.id, {
        id: branchNode.id,
        kind: 'branch',
        x: baseX + dx,
        y: topY + dy,
        width: selfW,
        height: selfH,
        depth,
        hidden,
        branchDescendantCount: countBranchDescendants(branchNode.id),
      });

      const kids = childrenByParent.get(branchNode.id) || [];
      let childCursorX = leftX;
      const childTopY = topY + selfH + LAYOUT_METRICS.BRANCH_H_GAP_Y;
      for (const k of kids) {
        const kSpanW = placeDownwardSubtree(k, depth + 1, childCursorX, childTopY, hidden);
        childCursorX += kSpanW + LAYOUT_METRICS.BRANCH_H_GAP_X;
      }
      return spanW;
    };

    let cursorTrunkX = 0;
    for (const trunk of trunks) {
      const trunkH = getH(trunk);
      const totalBranches = countBranchDescendants(trunk.id);
      const collapsed = Boolean(trunk.collapsedBranches);

      boxes.set(trunk.id, {
        id: trunk.id,
        kind: 'trunk',
        x: cursorTrunkX,
        y: LAYOUT_METRICS.TRUNK_Y,
        width: LAYOUT_METRICS.TRUNK_WIDTH,
        height: trunkH,
        depth: 0,
        hidden: false,
        branchDescendantCount: totalBranches,
      });

      const directBranches = childrenByParent.get(trunk.id) || [];
      let branchCursorX = cursorTrunkX;
      let consumedBranchWidth = 0;
      const branchStartTopY = LAYOUT_METRICS.TRUNK_Y + trunkH + LAYOUT_METRICS.CORRIDOR_GAP_Y;

      if (directBranches.length > 0) {
        for (const b of directBranches) {
          const spanW = placeDownwardSubtree(b, 1, branchCursorX, branchStartTopY, collapsed);
          if (!collapsed) {
            branchCursorX += spanW + LAYOUT_METRICS.BRANCH_H_GAP_X;
          }
        }
        if (!collapsed) {
          consumedBranchWidth = branchCursorX - cursorTrunkX - LAYOUT_METRICS.BRANCH_H_GAP_X;
        }
      }

      const colSpanW = collapsed
        ? LAYOUT_METRICS.TRUNK_WIDTH
        : Math.max(LAYOUT_METRICS.TRUNK_WIDTH, consumedBranchWidth);
      cursorTrunkX += colSpanW + LAYOUT_METRICS.TRUNK_GAP_X;
    }

    composerBox = {
      x:
        trunks.length === 0
          ? 0
          : cursorTrunkX - LAYOUT_METRICS.TRUNK_GAP_X + LAYOUT_METRICS.COMPOSER_GAP_X,
      y: LAYOUT_METRICS.TRUNK_Y,
      width: LAYOUT_METRICS.TRUNK_WIDTH,
    };

    // Horizontal Spine Edges (`M_i` right-top -> `M_{i+1}` left-top)
    for (let i = 0; i < trunks.length - 1; i++) {
      const a = boxes.get(trunks[i].id);
      const b = boxes.get(trunks[i + 1].id);
      if (!a || !b) continue;
      const sx = a.x + a.width;
      const sy = a.y + 38;
      const tx = b.x;
      const ty = b.y + 38;
      edges.push({
        id: `spine_${a.id}_${b.id}`,
        kind: 'spine',
        fromId: a.id,
        toId: b.id,
        path: `M ${sx} ${sy} L ${tx} ${ty}`,
      });
    }

    // Downward Fork Edges (parent bottom -> child top)
    for (const n of nodes) {
      if (n.kind !== 'branch' || !n.parentId) continue;
      const childBox = boxes.get(n.id);
      const parentBox = boxes.get(n.parentId);
      if (!childBox || !parentBox || childBox.hidden || parentBox.hidden) continue;

      const sx =
        parentBox.kind === 'trunk'
          ? Math.min(parentBox.x + parentBox.width - 48, Math.max(parentBox.x + 64, childBox.x + Math.round(childBox.width * 0.5)))
          : parentBox.x + Math.round(parentBox.width * 0.5);
      const sy = parentBox.y + parentBox.height;
      const tx = childBox.x + Math.round(childBox.width * 0.5);
      const ty = childBox.y;
      const midY = sy + Math.max(24, Math.round((ty - sy) * 0.5));

      edges.push({
        id: `fork_${parentBox.id}_${childBox.id}`,
        kind: 'fork',
        fromId: parentBox.id,
        toId: childBox.id,
        path: `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`,
      });
    }

    // Horizontal Rail Merge Edges (circled branch right-top -> target Trunk bottom-left merge port)
    for (const t of trunks) {
      if (!Array.isArray(t.mergedFromIds) || t.mergedFromIds.length === 0) continue;
      const targetBox = boxes.get(t.id);
      if (!targetBox) continue;

      t.mergedFromIds.forEach((srcId, idx) => {
        const srcBox = boxes.get(srcId);
        if (!srcBox || srcBox.hidden) return;
        const sx = srcBox.x + srcBox.width;
        const sy = srcBox.y + 32;
        const tx = targetBox.x + Math.min(targetBox.width - 36, 42 + idx * 18);
        const ty = targetBox.y + targetBox.height;
        const corridorY = ty + 42;
        const ctrlX = Math.max(sx + 48, Math.round((sx + tx) * 0.62));

        edges.push({
          id: `merge_${srcBox.id}_${targetBox.id}`,
          kind: 'merge',
          fromId: srcBox.id,
          toId: targetBox.id,
          path: `M ${sx} ${sy} C ${ctrlX} ${sy}, ${tx} ${corridorY}, ${tx} ${ty}`,
        });
      });
    }
  }

  // Compute overall world bounds
  let minX = 0;
  let minY = 0;
  let maxX = composerBox.x + composerBox.width;
  let maxY = composerBox.y + 220;
  for (const box of boxes.values()) {
    if (box.hidden) continue;
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }

  return {
    direction: dir,
    boxes,
    composerBox,
    edges,
    bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
  };
}

/**
 * Ray-casting point-in-polygon check.
 * @param {{ x: number, y: number }} pt
 * @param {readonly { x: number, y: number }[]} poly
 */
export function pointInPolygon(pt, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Check if two 2D line segments `AB` and `CD` intersect.
 */
function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) =>
    (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

/**
 * Check if segment `(x1, y1)-(x2, y2)` intersects an axis-aligned rectangle.
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {{ x: number, y: number, width: number, height: number }} rect
 */
export function segmentIntersectsRect(x1, y1, x2, y2, rect) {
  const rx1 = rect.x;
  const ry1 = rect.y;
  const rx2 = rect.x + rect.width;
  const ry2 = rect.y + rect.height;

  if (
    (x1 >= rx1 && x1 <= rx2 && y1 >= ry1 && y1 <= ry2) ||
    (x2 >= rx1 && x2 <= rx2 && y2 >= ry1 && y2 <= ry2)
  ) {
    return true;
  }

  return (
    segmentsIntersect(x1, y1, x2, y2, rx1, ry1, rx2, ry1) ||
    segmentsIntersect(x1, y1, x2, y2, rx2, ry1, rx2, ry2) ||
    segmentsIntersect(x1, y1, x2, y2, rx2, ry2, rx1, ry2) ||
    segmentsIntersect(x1, y1, x2, y2, rx1, ry2, rx1, ry1)
  );
}

/**
 * Determine which visible Branch micro-nodes are captured by a user's freehand Lasso path/polygon.
 * Trunk nodes are intentionally excluded so circling a branch cluster never accidentally selects the trunk.
 *
 * @param {readonly { x: number, y: number }[]} polygon
 * @param {Map<string, { id: string, kind: 'trunk' | 'branch', x: number, y: number, width: number, height: number, hidden: boolean }>} boxes
 * @returns {string[]}
 */
export function hitTestLassoPolygon(polygon, boxes) {
  if (!polygon || polygon.length < 2) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  /** @type {string[]} */
  const hitIds = [];
  const hasArea = polygon.length >= 3;

  for (const box of boxes.values()) {
    if (box.kind !== 'branch' || box.hidden) continue;
    if (
      box.x + box.width < minX ||
      box.x > maxX ||
      box.y + box.height < minY ||
      box.y > maxY
    ) {
      continue;
    }

    if (hasArea) {
      const samplePts = [
        { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 },
        { x: box.x + 8, y: box.y + 8 },
        { x: box.x + box.width - 8, y: box.y + 8 },
        { x: box.x + box.width - 8, y: box.y + box.height - 8 },
        { x: box.x + 8, y: box.y + box.height - 8 },
      ];
      if (samplePts.some((pt) => pointInPolygon(pt, polygon))) {
        hitIds.push(box.id);
        continue;
      }
    }

    let edgeHit = false;
    const edgeCount = hasArea ? polygon.length : 1;
    for (let i = 0; i < edgeCount; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      if (segmentIntersectsRect(a.x, a.y, b.x, b.y, box)) {
        edgeHit = true;
        break;
      }
    }
    if (edgeHit) {
      hitIds.push(box.id);
    }
  }

  return hitIds;
}

/**
 * Convert screen coordinates (relative to viewport container) to world canvas coordinates.
 * @param {number} screenX
 * @param {number} screenY
 * @param {{ x: number, y: number, k: number }} viewport
 */
export function screenToWorld(screenX, screenY, viewport) {
  const k = viewport.k || 1;
  return {
    x: (screenX - viewport.x) / k,
    y: (screenY - viewport.y) / k,
  };
}
