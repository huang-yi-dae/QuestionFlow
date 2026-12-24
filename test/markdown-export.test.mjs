// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanAnswerForMarkdown,
  compileBoardToMarkdown,
  compileBoardToSvg,
  safeMarkdownFilename,
  safeSvgFilename,
} from '../miniapp/client/markdown-export.mjs';
import { createStarterBoard } from '../miniapp/node/store.mjs';

test('cleanAnswerForMarkdown converts <kp>, qf-ui and qf-widget into clean portable Markdown', () => {
  const raw = [
    '掌握 <kp>调用栈帧</kp> 和 <kp>尾递归优化</kp>。',
    '```qf-ui',
    '{"type":"quiz","title":"栈帧测验"}',
    '```',
    '```qf-widget',
    '<div>raw html should not leak</div>',
    '```',
  ].join('\n');

  const cleaned = cleanAnswerForMarkdown(raw);
  assert.ok(cleaned.includes('**调用栈帧**'));
  assert.ok(cleaned.includes('**尾递归优化**'));
  assert.ok(!cleaned.includes('<kp>'));
  assert.ok(!cleaned.includes('raw html should not leak'));
  assert.ok(cleaned.includes('交互式学习卡片「栈帧测验」'));
  assert.ok(cleaned.includes('交互式可视化组件'));
});

test('compileBoardToMarkdown emits YAML frontmatter and hierarchical trunk/branch/sub-branch headings', () => {
  const board = createStarterBoard(Date.parse('2026-12-24T08:00:00Z'));
  board.nodes[0].mergedSummary = '汇总了 <kp>调用栈帧</kp> 的生命周期。';
  board.nodes[0].userNote = '期末必考：尾递归优化需要语言编译器支持。';

  const md = compileBoardToMarkdown(board);
  assert.ok(md.startsWith('---\n'));
  assert.ok(md.includes('source: "QuestionFlow"'));
  assert.ok(md.includes('trunks: 1'));
  assert.ok(md.includes('branches: 3'));
  assert.ok(md.includes('## 主线 01 · 帮我讲讲什么是递归'));
  assert.ok(md.includes('> **并入本轮主线的分支认知摘要：**'));
  assert.ok(md.includes('> 📝 **我的批注：** 期末必考：尾递归优化需要语言编译器支持。'));
  assert.ok(md.includes('### ↳ 旁路追问 [调用栈帧]：'));
  assert.ok(md.includes('#### ↳ 旁路追问 [返回地址]：'));
  assert.ok(!md.includes('<kp>'));

  assert.equal(safeMarkdownFilename('深入/理解:递归?*"测试"'), '深入-理解-递归-测试.md');
});

test('compileBoardToSvg outputs valid vector SVG with Blueprint/Marker styles and escaped XML', () => {
  const board = createStarterBoard();
  board.title = '递归 & <调用栈>';
  const svg = compileBoardToSvg(board);

  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(svg.includes('递归 &amp; &lt;调用栈&gt;'), 'must XML-escape title');
  assert.ok(svg.includes('主线 01'));
  assert.ok(svg.includes('旁路 · 调用栈帧'));
  assert.ok(svg.includes('<path d="M '), 'should emit bezier edges');
  assert.equal(safeSvgFilename('递归 & <调用栈>'), '递归-&-调用栈.svg');
});
