// @ts-check
/**
 * Standalone Local Preview Launcher for QuestionFlow.
 *
 * Usage:
 *   node scripts/standalone-dev.mjs
 *
 * - Inside MiniMax Code Desktop (>=3.1.20), the Host calls `miniapp/node/server.mjs` directly
 *   and injects `context.agent` with all of the user's configured MCode models.
 * - Outside MiniMax Code, this launcher mounts the exact same `start(context)` entry on
 *   `http://127.0.0.1:4320/board` using either:
 *     1) User-supplied OpenAI-compatible env vars (`OPENAI_API_KEY`, optional `OPENAI_BASE_URL`, `OPENAI_MODEL`), or
 *     2) A built-in streaming Demo Tutor Agent so every UI workflow (keypoints, fork, sub-branch,
 *        Lasso circle-merge with Squash/Raw, Fast-Forward, persistence) can be exercised immediately.
 */

import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../miniapp/node/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(__dirname, '..');
const dataDir =
  process.env.QUESTIONFLOW_DATA_DIR || join(tmpdir(), 'questionflow-preview-data');
const port = Number(process.env.PORT || 4320);

/** @type {Map<string, Array<{ role: 'user' | 'assistant', content: string }>>} */
const memorySessions = new Map();

function buildDemoReply(promptText) {
  // Squash pre-pass detection
  if (promptText.includes('浓缩提炼为 3～5 条高信息密度的「已澄清认知要点」')) {
    return [
      '- **栈帧生命周期**：每次未返回的子调用压入独立栈帧（存参数、局部变量、返回地址），`return` 时按 LIFO 移动栈顶指针 O(1) 释放，无需 GC 介入。',
      '- **数值终止边界**：IEEE 754 浮点数存在舍入误差，递归出口严禁用 `== 0.0` 精确判等，应改为区间阈值（如 `abs(x) <= 1e-6`）。',
      '- **工程防爆栈方向**：深度不可控时，应将隐式调用栈改写为堆内存上的显式栈循环或尾递归形式。',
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
      `2. **常见盲区**：初学者容易混淆它的 <kp>触发时机</kp> 与内存开销——只有在嵌套未收敛时才会持续累积；`,
      `3. **快速自检**：写代码时只要确认每一步都在向 <kp>收敛阈值</kp> 单调逼近，就不会失控。`,
    ].join('\n');
  }

  if (hasMergedNotes) {
    return [
      '非常好！结合你刚才在旁路分支中圈选并澄清的前置知识点（栈帧 LIFO 释放机制与终止边界保护），我们直接把主线推进到**工程级迭代改写**：',
      '',
      '### 如何把深递归安全改写为显式栈迭代？',
      '- **第一步：定义显式帧结构**——在堆内存（Heap）中用数组模拟 <kp>显式工作栈</kp>，把原本隐式保存在函数栈帧里的参数与阶段状态显式封装成对象；',
      '- **第二步：主循环替代自调用**——用 `while (stack.length > 0)` 弹出栈顶帧，命中 <kp>安全收敛区间</kp> 时直接汇总结果，否则将子任务压栈；',
      '- **第三步：空间与吞吐权衡**——堆内存容量远大于线程默认几 MB 的调用栈，彻底消除爆栈风险，同时便于加入 <kp>迭代深度熔断</kp> 与进度观测。',
    ].join('\n');
  }

  return [
    '下面我们沿着主线系统梳理这个主题的核心脉络：',
    '',
    '1. **核心定义**：理解一个机制首先要抓住它的 <kp>不变量约束</kp>（Invariant）与状态流转规则；',
    '2. **运行代价**：任何抽象都有对应的时空成本，重点关注 <kp>临界复杂度</kp> 与极端输入下的退化行为；',
    '3. **工程落地**：生产环境中通常会配合 <kp>边界防御策略</kp> 与可观测指标来保证鲁棒性。',
    '',
    '> 提示：点击上方任意荧光划出的考点词，即可在右侧派生独立追问小节点；或按住 `Shift` 画圈将右侧追问并回主线。',
  ].join('\n');
}

async function callOpenAiCompatible(messages, modelId, signal, onDelta) {
  const apiKey = process.env.OPENAI_API_KEY;
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      messages,
      stream: true,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`API HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload);
        const piece = parsed.choices?.[0]?.delta?.content;
        if (piece) {
          full += piece;
          onDelta(piece);
        }
      } catch {}
    }
  }
  return full;
}

const hasLiveEnvKey = Boolean(process.env.OPENAI_API_KEY);
const defaultModelId = process.env.OPENAI_MODEL || (hasLiveEnvKey ? 'gpt-4o-mini' : 'MiniMax-M4');

const catalogModels = hasLiveEnvKey
  ? [
      {
        providerId: 'env-openai',
        modelId: defaultModelId,
        displayName: `${defaultModelId} (环境变量直连)`,
      },
    ]
  : [
      {
        providerId: 'minimax',
        modelId: 'MiniMax-M4',
        displayName: 'MiniMax-M4 (本地演示模拟)',
      },
      {
        providerId: 'deepseek',
        modelId: 'DeepSeek-V4.1-Flash',
        displayName: 'DeepSeek-V4.1-Flash (本地演示模拟)',
      },
      {
        providerId: 'minimax',
        modelId: 'MiniMax-M3.1-Flash',
        displayName: 'MiniMax-M3.1-Flash (本地演示模拟)',
      },
    ];

const abortRoot = new AbortController();

/** @type {any} */
const standaloneContext = {
  pluginId: 'question-flow',
  pluginRoot,
  dataDir,
  listen: { host: '127.0.0.1', port },
  signal: abortRoot.signal,
  logger: {
    debug: (m, f) => console.debug('[debug]', m, f || ''),
    info: (m, f) => console.log('[info]', m, f || ''),
    warn: (m, f) => console.warn('[warn]', m, f || ''),
    error: (m, f) => console.error('[error]', m, f || ''),
  },
  capabilities: {
    has: (name) => ['agent.run', 'agent.models', 'agent.create', 'agent.reply', 'agent.answer'].includes(name),
  },
  connector: {
    list: async () => ({ tools: [], partial: false }),
    call: async () => {
      throw new Error('NOT_PERMITTED');
    },
  },
  hostConnector: {
    list: async () => ({ tools: [], partial: false }),
    call: async () => {
      throw new Error('NOT_PERMITTED');
    },
  },
  tool: {
    list: async () => ({ tools: [], partial: false }),
    call: async () => {
      throw new Error('NOT_PERMITTED');
    },
    request: async () => ({}),
  },
  session: {
    list: async () => ({ sessions: [] }),
    get: async () => {
      throw new Error('SESSION_NOT_FOUND');
    },
    observe: async () => {},
  },
  agent: {
    models: async () => ({
      models: catalogModels,
      default: {
        providerId: catalogModels[0].providerId,
        modelId: catalogModels[0].modelId,
      },
    }),
    list: async () => ({
      agents: [{ name: 'primary', displayName: 'QuestionFlow Tutor', primary: true }],
    }),
    agents: async () => ({
      agents: [{ name: 'primary', displayName: 'QuestionFlow Tutor', primary: true }],
    }),
    create: async () => {
      const sessionId = `sess_${randomUUID().slice(0, 10)}`;
      memorySessions.set(sessionId, []);
      return { sessionId };
    },
    reply: async () => {},
    answer: async () => ({
      sessionId: 'sess_noop',
      status: 'finished',
      text: '',
    }),
    run: async (input, options = {}) => {
      const sessionId = input.sessionId || `sess_${randomUUID().slice(0, 10)}`;
      const turnId = `turn_${randomUUID().slice(0, 8)}`;
      const chosenModel = input.model || {
        providerId: catalogModels[0].providerId,
        modelId: catalogModels[0].modelId,
      };
      if (!memorySessions.has(sessionId)) {
        memorySessions.set(sessionId, []);
      }
      const history = memorySessions.get(sessionId) || [];
      history.push({ role: 'user', content: input.text });

      options.onEvent?.({
        type: 'turn.started',
        sessionId,
        turnId,
        model: chosenModel,
      });

      if (hasLiveEnvKey) {
        const text = await callOpenAiCompatible(
          history,
          chosenModel.modelId,
          options.signal,
          (delta) => {
            options.onEvent?.({ type: 'text.delta', sessionId, turnId, text: delta });
          },
        );
        history.push({ role: 'assistant', content: text });
        options.onEvent?.({ type: 'turn.finished', sessionId, turnId, status: 'finished', text });
        return { sessionId, turnId, model: chosenModel, status: 'finished', text };
      }

      // Built-in streaming Demo Tutor (streams realistic `<kp>` chunks at ~18ms intervals)
      const fullReply = buildDemoReply(input.text);
      const chunks = fullReply.match(/.{1,4}/gs) || [fullReply];
      let built = '';
      for (const piece of chunks) {
        if (options.signal?.aborted) {
          return { sessionId, turnId, model: chosenModel, status: 'aborted', text: built };
        }
        await new Promise((r) => setTimeout(r, 16));
        built += piece;
        options.onEvent?.({
          type: 'text.delta',
          sessionId,
          turnId,
          text: piece,
        });
      }
      history.push({ role: 'assistant', content: fullReply });
      options.onEvent?.({
        type: 'turn.finished',
        sessionId,
        turnId,
        status: 'finished',
        text: fullReply,
      });
      return {
        sessionId,
        turnId,
        model: chosenModel,
        status: 'finished',
        text: fullReply,
      };
    },
  },
};

const lifecycle = await start(standaloneContext);
console.log(`\nQuestionFlow standalone workspace ready: http://127.0.0.1:${port}/board\n`);

process.on('SIGINT', async () => {
  abortRoot.abort();
  await lifecycle?.dispose?.();
  process.exit(0);
});
