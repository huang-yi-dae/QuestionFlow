// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFlashcardDeck, buildKeypointGlossary } from '../miniapp/client/study-tools.mjs';
import { createStarterBoard } from '../miniapp/node/store.mjs';

test('buildKeypointGlossary aggregates keypoints, marks explored branches, and extracts clean snippets', () => {
  const board = createStarterBoard();
  const glossary = buildKeypointGlossary(board);

  assert.ok(glossary.length >= 5);
  const stackFrame = glossary.find((g) => g.term === '调用栈帧');
  assert.ok(stackFrame, 'should include 调用栈帧');
  assert.equal(stackFrame.explored, true, '调用栈帧 has a forked branch b_1');
  assert.equal(stackFrame.branchNodeId, 'b_1');
  assert.equal(stackFrame.count, 2, 'appears in m_1 and b_1');
  assert.ok(!stackFrame.snippet.includes('<kp>'), 'snippet must strip <kp> tags');

  const tailRec = glossary.find((g) => g.term === '尾递归优化');
  assert.ok(tailRec, 'should include unexplored keypoint 尾递归优化');
  assert.equal(tailRec.explored, false);
  assert.equal(tailRec.branchNodeId, null);
});

test('buildFlashcardDeck generates active-recall cards from branch Q&A and uncovered keypoints', () => {
  const board = createStarterBoard();
  const deck = buildFlashcardDeck(board);

  assert.ok(deck.length >= 4);
  assert.ok(deck.some((c) => c.front.includes('调用栈帧') && c.nodeId === 'b_1'));
  assert.ok(deck.some((c) => c.tag === '尾递归优化' && c.front.includes('核心概念自测')));
  assert.ok(deck.every((c) => !c.back.includes('<kp>')));
});
