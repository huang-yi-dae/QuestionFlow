// @ts-check
import { randomUUID } from 'node:crypto';
import { extractKeypointsFromText } from './context-compiler.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppAgentModelSelection} MiniAppAgentModelSelection */
/** @typedef {import('./miniapp-api.js').MiniAppAgentRunEvent} MiniAppAgentRunEvent */

const MAX_RETAINED_RUNS = 64;

/**
 * Normalize a model selection from Client input so `variant: ''` (thinking explicitly off)
 * is preserved verbatim per `runtime-api.md`.
 * @param {any} raw
 * @returns {MiniAppAgentModelSelection | undefined}
 */
export function sanitizeModelSelection(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  if (typeof raw.providerId !== 'string' || !raw.providerId) return undefined;
  if (typeof raw.modelId !== 'string' || !raw.modelId) return undefined;
  /** @type {any} */
  const sel = {
    providerId: raw.providerId,
    modelId: raw.modelId,
  };
  if (typeof raw.variant === 'string') {
    sel.variant = raw.variant; // preserves ''
  }
  if (raw.thinking && typeof raw.thinking.effort === 'string' && raw.thinking.effort) {
    sel.thinking = { effort: raw.thinking.effort };
  }
  return sel;
}

/**
 * Translate Host / provider error codes into actionable Chinese text.
 * @param {any} error
 */
export function describeAgentError(error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const reason =
    error && typeof error === 'object' && 'reason' in error ? String(error.reason) : '';
  const msg =
    error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error ?? '');

  if (code === 'QUOTA_EXCEEDED') {
    return msg || '免费体验额度已用完，请升级、接入 TokenDance 或配置自定义 API。';
  }
  if (code === 'AUTH_REQUIRED') {
    return msg || '请先登录或注册账号后再发起对话。';
  }
  if (code === 'TOKENDANCE_TOP_UP' || code === 'TOKENDANCE_REAUTH' || code === 'TOKENDANCE_QUOTA') {
    return msg || 'TokenDance 账户额度或密钥异常，请在模型接入设置中处理后重试。';
  }
  if (/402|balance has run out|plan balance|额度已用完|余额不足/i.test(msg)) {
    return '当前账号或套餐模型额度已用完（402），可在顶部切换其他可用模型后重试。';
  }
  switch (code) {
    case 'NOT_PERMITTED':
      return '当前宿主未开启 Mini App 的 Agent 运行权限（需 MiniMax Code 3.1.20+ 并声明 agent:run）。';
    case 'PERMISSION_DENIED':
      return 'Agent 访问权限已被关闭，请在 MiniMax Code 插件详情中开启「运行 Agent」权限后重试。';
    case 'APPROVAL_REQUIRED':
      return '正在等待宿主授权确认：请保持画布页面处于打开状态并点击重试，在弹出的宿主授权框中选择允许。';
    case 'BUSY':
      if (reason === 'rate_limited') return '触发每分钟回合启动上限，请稍候数秒再试。';
      if (reason === 'queue_full') return '并发等待队列已满，请等当前生成节点完成后再试。';
      return '当前会话正忙（可能正在生成或压缩上下文），请稍后重试。';
    case 'SESSION_NOT_FOUND':
      return '原会话已失效或被清理，点击重试将自动建立新会话继续。';
    case 'INVALID_ARGUMENTS':
      return `模型或请求参数不可用（${msg || 'INVALID_ARGUMENTS'}），请检查顶部模型选择。`;
    case 'AGENT_UNAVAILABLE':
      return '宿主 Agent 运行时暂时不可用，请稍后重试。';
    case 'REQUEST_CANCELLED':
      return '已手动停止生成。';
    case 'AGENT_OUTCOME_UNKNOWN':
      return '回合通信中断、最终状态未知；为避免重复扣费未自动重试，请检查后手动点击重试。';
    default:
      return msg ? `请求失败：${msg}` : '生成失败，请点击重试。';
  }
}

/**
 * Create the Turn Runner orchestrating `context.agent` calls, durable commits, and SSE notifications.
 *
 * @param {{
 *   context: MiniAppContext,
 *   store: ReturnType<import('./store.mjs').createBoardStore>,
 *   resolveStore?: (actorId?: string | null) => ReturnType<import('./store.mjs').createBoardStore>,
 *   broadcast: (boardId: string, event: any, actorId?: string | null) => void
 * }} deps
 */
export function createTurnRunner({ context, store, resolveStore, broadcast }) {
  /** @type {Map<string, any>} */
  const runs = new Map();

  /** @param {string | null | undefined} actorId */
  function getStore(actorId) {
    return resolveStore ? resolveStore(actorId) : store;
  }

  function trimRetainedRuns() {
    if (runs.size <= MAX_RETAINED_RUNS) return;
    for (const [id, rec] of runs) {
      if (!rec.busy) {
        runs.delete(id);
        if (runs.size <= MAX_RETAINED_RUNS) break;
      }
    }
  }

  function publicRunSnapshot(rec) {
    if (!rec) return null;
    return {
      runId: rec.runId,
      boardId: rec.boardId,
      nodeId: rec.nodeId,
      busy: rec.busy,
      phase: rec.phase,
      status: rec.status,
      rootSessionId: rec.rootSessionId ?? null,
      errorCode: rec.errorCode ?? null,
      errorMessage: rec.errorMessage ?? null,
      pendingPermissions: Array.from(rec.pendingPermissions.values()),
      pendingQuestion: rec.pendingQuestion ?? null,
      updatedAtMs: rec.updatedAtMs,
    };
  }

  /** @param {{ actorId?: string | null }} [opts] */
  async function listModels(opts) {
    try {
      const catalog = opts?.actorId
        ? await /** @type {any} */ (context.agent.models)({ actorId: opts.actorId })
        : await context.agent.models();
      return {
        ok: true,
        models: catalog.models || [],
        defaultModel: catalog.default || null,
      };
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'MODEL_LIST_FAILED';
      return {
        ok: false,
        code,
        errorMessage: describeAgentError(error),
        models: [],
        defaultModel: null,
      };
    }
  }

  /**
   * Execute an initial or continuation turn on `context.agent`, committing updates to `store`
   * before broadcasting terminal state.
   *
   * @param {any} rec
   * @param {(onEvent: (ev: MiniAppAgentRunEvent) => void, signal: AbortSignal) => Promise<import('./miniapp-api.js').MiniAppAgentRunResult>} invoke
   */
  async function driveAgentCall(rec, invoke) {
    let streamedText = '';
    let committedSegments = [];
    let lastFlushMs = 0;
    let flushPromise = Promise.resolve();

    const activeStore = getStore(rec.actorId);
    const flushPartialToDisk = async () => {
      const board = await activeStore.getBoard(rec.boardId);
      if (!board) return;
      const node = board.nodes.find((n) => n.id === rec.nodeId);
      if (!node) return;
      const currentText = streamedText || committedSegments.join('\n\n');
      node.answerRaw = currentText;
      node.keypoints = extractKeypointsFromText(currentText);
      await activeStore.saveBoard(board, { touchUpdated: false });
    };

    /** @param {any} event */
    const onEvent = (event) => {
      rec.updatedAtMs = Date.now();
      if (!event || typeof event !== 'object') return;

      if (event.type === 'quota.updated') {
        broadcast(rec.boardId, { type: 'quota.updated', quota: event.quota }, rec.actorId);
        return;
      }

      if (event.type === 'turn.started') {
        if (!rec.rootSessionId) {
          rec.rootSessionId = event.sessionId;
        }
        rec.modelDispatched = event.model;
        // Persist session binding immediately so a crash/reclaim preserves session identity
        flushPromise = flushPromise.then(async () => {
          const board = await activeStore.getBoard(rec.boardId);
          if (!board) return;
          const node = board.nodes.find((n) => n.id === rec.nodeId);
          if (rec.kind === 'trunk' && !board.mainSessionId) {
            board.mainSessionId = event.sessionId;
          } else if (rec.kind === 'branch' && node && !node.branchSessionId) {
            node.branchSessionId = event.sessionId;
          }
          if (node && event.model?.modelId) {
            node.modelUsed = event.model.modelId;
          }
          await activeStore.saveBoard(board, { touchUpdated: false });
        }).catch(() => {});

        broadcast(
          rec.boardId,
          {
            type: 'run.started',
            runId: rec.runId,
            nodeId: rec.nodeId,
            sessionId: rec.rootSessionId,
            model: event.model,
          },
          rec.actorId,
        );
        return;
      }

      if (event.type === 'text.delta') {
        streamedText += event.text;
        broadcast(
          rec.boardId,
          {
            type: 'node.delta',
            runId: rec.runId,
            nodeId: rec.nodeId,
            delta: event.text,
          },
          rec.actorId,
        );
        const now = Date.now();
        if (now - lastFlushMs >= 650) {
          lastFlushMs = now;
          flushPromise = flushPromise.then(flushPartialToDisk).catch(() => {});
        }
        return;
      }

      if (event.type === 'message.committed') {
        if (event.text) {
          committedSegments.push(event.text);
          if (!streamedText) {
            broadcast(
              rec.boardId,
              {
                type: 'node.delta',
                runId: rec.runId,
                nodeId: rec.nodeId,
                delta: event.text,
              },
              rec.actorId,
            );
          }
        }
        return;
      }

      if (event.type === 'permission.requested') {
        // IMPORTANT (agent-interaction.md): child sub-agent asks carry the child's own sessionId & requestId.
        // Never overwrite `rec.rootSessionId` with `event.sessionId`!
        const permItem = {
          requestId: event.requestId,
          sessionId: event.sessionId,
          toolName: event.toolName,
          toolInput: event.toolInput ?? '',
          reason: event.reason,
        };
        rec.pendingPermissions.set(event.requestId, permItem);
        broadcast(
          rec.boardId,
          {
            type: 'run.permission',
            runId: rec.runId,
            nodeId: rec.nodeId,
            permission: permItem,
          },
          rec.actorId,
        );
        return;
      }

      if (event.type === 'question.requested') {
        broadcast(
          rec.boardId,
          {
            type: 'run.question_preview',
            runId: rec.runId,
            nodeId: rec.nodeId,
            requestId: event.requestId,
            mode: event.mode,
          },
          rec.actorId,
        );
      }
    };

    try {
      const result = await invoke(onEvent, rec.controller.signal);
      await flushPromise;

      if (result.sessionId && !rec.rootSessionId) {
        rec.rootSessionId = result.sessionId;
      }
      rec.pendingQuestion = result.pendingQuestion ?? null;

      const finalText = (streamedText || result.text || committedSegments.join('\n\n') || '').trim();
      const board = await activeStore.getBoard(rec.boardId);
      if (board) {
        if (rec.kind === 'trunk' && rec.rootSessionId) {
          board.mainSessionId = rec.rootSessionId;
        }
        const node = board.nodes.find((n) => n.id === rec.nodeId);
        if (node) {
          if (rec.kind === 'branch' && rec.rootSessionId) {
            node.branchSessionId = rec.rootSessionId;
          }
          if (result.model?.modelId) {
            node.modelUsed = result.model.modelId;
          }
          if (finalText) {
            node.answerRaw = finalText;
            node.keypoints = extractKeypointsFromText(finalText);
          }
          if (result.pendingQuestion) {
            node.status = 'waiting_question';
            node.pendingQuestion = result.pendingQuestion;
            node.errorText = null;
          } else if (result.status === 'finished') {
            node.status = 'finished';
            node.pendingQuestion = null;
            node.errorText = null;
          } else if (result.status === 'aborted') {
            node.status = finalText ? 'finished' : 'aborted';
            node.errorText = finalText ? null : '已手动停止生成。';
          } else {
            node.status = 'error';
            node.errorText = result.error?.message
              ? describeAgentError(result.error)
              : '模型回合返回异常状态，请点击重试。';
          }
        }
        // Durable commit BEFORE broadcasting terminal settlement (security-and-state.md)
        await activeStore.saveBoard(board);
      }

      rec.status = result.pendingQuestion ? 'waiting_question' : result.status;
      rec.errorCode = result.error?.code ?? null;
      rec.errorMessage = result.error ? describeAgentError(result.error) : null;
    } catch (error) {
      await flushPromise;
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'APP_CALL_FAILED';
      const friendly = describeAgentError(error);
      const isCancelled = code === 'REQUEST_CANCELLED' || rec.controller.signal.aborted;

      const board = await activeStore.getBoard(rec.boardId);
      if (board) {
        // If session expired on Host, clear stale session handle so next retry starts fresh cleanly
        if (code === 'SESSION_NOT_FOUND') {
          if (rec.kind === 'trunk') board.mainSessionId = null;
        }
        const node = board.nodes.find((n) => n.id === rec.nodeId);
        if (node) {
          if (code === 'SESSION_NOT_FOUND' && rec.kind === 'branch') {
            node.branchSessionId = null;
          }
          const partial = streamedText.trim();
          if (partial) {
            node.answerRaw = partial;
            node.keypoints = extractKeypointsFromText(partial);
          }
          node.status = isCancelled ? (partial ? 'finished' : 'aborted') : 'error';
          node.errorText = isCancelled && partial ? null : friendly;
        }
        await activeStore.saveBoard(board);
      }

      rec.status = isCancelled ? 'aborted' : 'error';
      rec.errorCode = code;
      rec.errorMessage = friendly;
    } finally {
      rec.busy = false;
      rec.phase = 'settled';
      rec.pendingPermissions.clear();
      rec.updatedAtMs = Date.now();
      const board = await activeStore.getBoard(rec.boardId);
      const node = board?.nodes.find((n) => n.id === rec.nodeId) ?? null;
      broadcast(
        rec.boardId,
        {
          type: 'run.settled',
          run: publicRunSnapshot(rec),
          node,
        },
        rec.actorId,
      );
    }
  }

  /**
   * Launch a node generation turn (with optional Squash pre-pass for multi-node Lasso merge).
   *
   * @param {{
   *   boardId: string,
   *   nodeId: string,
   *   plan: ReturnType<import('./context-compiler.mjs').compileTurnPlan>,
   *   model?: MiniAppAgentModelSelection,
   *   squashModel?: MiniAppAgentModelSelection,
   *   actorId?: string | null,
   *   attachments?: any[]
   * }} params
   */
  function startNodeTurn({
    boardId,
    nodeId,
    plan,
    model,
    squashModel,
    actorId = null,
    attachments = undefined,
  }) {
    trimRetainedRuns();
    const runId = `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const controller = new AbortController();
    const activeStore = getStore(actorId);
    const rec = {
      runId,
      boardId,
      nodeId,
      actorId,
      kind: plan.kind,
      controller,
      busy: true,
      phase: plan.squashPrepassPrompt ? 'squashing' : 'streaming',
      status: 'running',
      rootSessionId: plan.reuseSessionId ?? null,
      errorCode: null,
      errorMessage: null,
      pendingPermissions: new Map(),
      pendingQuestion: null,
      updatedAtMs: Date.now(),
    };
    runs.set(runId, rec);

    rec.promise = (async () => {
      let squashedSummary = null;
      if (plan.squashPrepassPrompt && !controller.signal.aborted) {
        broadcast(
          boardId,
          {
            type: 'run.squashing',
            runId,
            nodeId,
          },
          actorId,
        );
        try {
          /** @type {any} */
          const squashOpts = actorId
            ? { signal: controller.signal, actorId, isInternalPrepass: true }
            : { signal: controller.signal };
          const squashRes = await context.agent.run(
            {
              text: plan.squashPrepassPrompt,
              ...(squashModel || model ? { model: squashModel || model } : {}),
            },
            squashOpts,
          );
          if (squashRes.status === 'finished' && squashRes.text) {
            squashedSummary = squashRes.text.trim();
            const board = await activeStore.getBoard(boardId);
            const node = board?.nodes.find((n) => n.id === nodeId);
            if (board && node) {
              node.mergedSummary = squashedSummary;
              await activeStore.saveBoard(board, { touchUpdated: false });
              broadcast(boardId, { type: 'node.updated', node }, actorId);
            }
          }
        } catch {
          // Graceful fallback: if Squash pre-pass fails, `plan.buildPrompt(null)` embeds structured raw notes
          squashedSummary = null;
        }
      }

      if (controller.signal.aborted) {
        rec.busy = false;
        rec.phase = 'settled';
        rec.status = 'aborted';
        const board = await activeStore.getBoard(boardId);
        const node = board?.nodes.find((n) => n.id === nodeId);
        if (board && node) {
          node.status = 'aborted';
          node.errorText = '已手动停止生成。';
          await activeStore.saveBoard(board);
        }
        broadcast(
          boardId,
          {
            type: 'run.settled',
            run: publicRunSnapshot(rec),
            node,
          },
          actorId,
        );
        return;
      }

      rec.phase = 'streaming';
      const promptText = plan.buildPrompt(squashedSummary);
      await driveAgentCall(rec, (onEvent, signal) => {
        /** @type {any} */
        const runOpts = actorId
          ? {
              signal,
              onEvent,
              actorId,
              ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
            }
          : { signal, onEvent };
        return context.agent.run(
          {
            text: promptText,
            ...(plan.reuseSessionId ? { sessionId: plan.reuseSessionId } : {}),
            ...(model ? { model } : {}),
          },
          runOpts,
        );
      });
    })();

    return publicRunSnapshot(rec);
  }

  /**
   * Reply to an in-flight `permission.requested` prompt.
   * @param {string} runId
   * @param {{ sessionId: string, requestId: string, decision: 'allowOnce' | 'deny' }} input
   * @param {string | null} [actorId]
   */
  async function replyPermission(runId, { sessionId, requestId, decision }, actorId = null) {
    const rec = runs.get(runId);
    if (!rec || (actorId && rec.actorId !== actorId)) {
      const err = new Error('Run not found');
      // @ts-ignore
      err.code = 'REQUEST_NOT_FOUND';
      throw err;
    }
    const normDecision = decision === 'allowOnce' ? 'allowOnce' : 'deny';
    await context.agent.reply({
      sessionId,
      requestId,
      decision: normDecision,
    });
    rec.pendingPermissions.delete(requestId);
    broadcast(
      rec.boardId,
      {
        type: 'run.permission_resolved',
        runId,
        nodeId: rec.nodeId,
        requestId,
        decision: normDecision,
      },
      rec.actorId,
    );
    return publicRunSnapshot(rec);
  }

  /**
   * Submit questionnaire answers AFTER the paused `run` has settled (`agent-interaction.md`).
   * @param {string} runId
   * @param {{ answers: any[], model?: any }} input
   * @param {string | null} [actorId]
   */
  async function answerQuestion(runId, { answers, model }, actorId = null) {
    const rec = runs.get(runId);
    if (!rec || (actorId && rec.actorId !== actorId) || !rec.pendingQuestion || !rec.rootSessionId) {
      const err = new Error('No pending questionnaire on this run');
      // @ts-ignore
      err.code = 'REQUEST_NOT_FOUND';
      throw err;
    }
    if (rec.busy) {
      const err = new Error('Run is still settling');
      // @ts-ignore
      err.code = 'BUSY';
      throw err;
    }

    const question = rec.pendingQuestion;
    const sessionId = rec.rootSessionId;
    const chosenModel = sanitizeModelSelection(model);

    rec.controller = new AbortController();
    rec.busy = true;
    rec.phase = 'streaming';
    rec.status = 'running';
    rec.pendingQuestion = null;

    const activeStore = getStore(rec.actorId);
    const board = await activeStore.getBoard(rec.boardId);
    const node = board?.nodes.find((n) => n.id === rec.nodeId);
    if (board && node) {
      node.status = 'streaming';
      node.pendingQuestion = null;
      await activeStore.saveBoard(board, { touchUpdated: false });
    }

    void driveAgentCall(rec, (onEvent, signal) => {
      /** @type {any} */
      const ansOpts = rec.actorId ? { signal, onEvent, actorId: rec.actorId } : { signal, onEvent };
      return context.agent.answer(
        {
          sessionId,
          requestId: question.requestId,
          answers,
          ...(chosenModel ? { model: chosenModel } : {}),
        },
        ansOpts,
      );
    });

    return publicRunSnapshot(rec);
  }

  /** @param {string} runId @param {string | null} [actorId] */
  function cancelRun(runId, actorId = null) {
    const rec = runs.get(runId);
    if (!rec || (actorId && rec.actorId !== actorId)) return null;
    rec.controller.abort();
    return publicRunSnapshot(rec);
  }

  /** @param {string} boardId @param {string} nodeId @param {string | null} [actorId] */
  function cancelNodeRuns(boardId, nodeId, actorId = null) {
    for (const rec of runs.values()) {
      if (
        rec.boardId === boardId &&
        rec.nodeId === nodeId &&
        (!actorId || rec.actorId === actorId) &&
        rec.busy
      ) {
        rec.controller.abort();
      }
    }
  }

  /** @param {string} runId @param {string | null} [actorId] */
  function getRunSnapshot(runId, actorId = null) {
    const rec = runs.get(runId);
    if (!rec || (actorId && rec.actorId !== actorId)) return null;
    return publicRunSnapshot(rec);
  }

  /** @param {string} runId @param {string | null} [actorId] */
  async function waitForRun(runId, actorId = null) {
    const rec = runs.get(runId);
    if (!rec || (actorId && rec.actorId !== actorId)) return null;
    if (rec.promise) {
      await rec.promise.catch(() => {});
    }
    return publicRunSnapshot(rec);
  }

  function disposeAll() {
    for (const rec of runs.values()) {
      if (rec.busy) {
        rec.controller.abort();
      }
    }
  }

  return {
    listModels,
    startNodeTurn,
    replyPermission,
    answerQuestion,
    cancelRun,
    cancelNodeRuns,
    getRunSnapshot,
    waitForRun,
    disposeAll,
  };
}
