// @ts-check
/**
 * Web-Mode Account, 20-Turn Free Quota, TokenDance PKCE OAuth & Custom API Hub UI Controller.
 * Completely dormant in MiniMax Code Host mode (`state.runtime.mode === 'host'`).
 */

/**
 * @param {{
 *   els: Record<string, any>,
 *   state: any,
 *   apiFetch: (path: string, init?: RequestInit) => Promise<any>,
 *   escapeHtml: (str: string) => string,
 *   showToast: (text: string, durationMs?: number) => void,
 *   renderModelSelects: () => void,
 *   applyViewportTransform: () => void,
 *   reconcileBoardDom: () => void,
 *   connectSse: (boardId: string) => void,
 *   loadCases: () => Promise<void>,
 * }} deps
 */
export function createWebAccountController({
  els,
  state,
  apiFetch,
  escapeHtml,
  showToast,
  renderModelSelects,
  applyViewportTransform,
  reconcileBoardDom,
  connectSse,
  loadCases,
}) {
  function isWebMode() {
    return state.runtime.mode === 'web';
  }

  function renderWebRuntimeControls() {
    if (!isWebMode()) {
      els.btnModelHub.hidden = true;
      els.btnOpenAuth.hidden = true;
      els.btnUserMenu.hidden = true;
      return;
    }

    if (!state.runtime.authenticated) {
      els.btnModelHub.hidden = true;
      els.btnUserMenu.hidden = true;
      els.btnOpenAuth.textContent = '登录/注册 · 20次';
      els.btnOpenAuth.hidden = false;
      return;
    }

    const q = state.runtime.quota || { used: 0, limit: 20, remaining: 20, pool: 'welcome', dailyLimit: 10 };
    if (state.runtime.user?.isGuest) {
      els.btnModelHub.hidden = true;
      els.btnUserMenu.hidden = true;
      els.btnOpenAuth.textContent = `游客 ${q.remaining}/${q.limit} · 注册送20次`;
      els.btnOpenAuth.hidden = false;
      return;
    }

    els.btnOpenAuth.hidden = true;
    els.btnModelHub.hidden = false;
    els.btnUserMenu.hidden = false;

    const username = state.runtime.user?.username || '用户';
    els.btnUserMenu.textContent = `${username} · 退出`;

    const trunkSel = state.board?.models?.trunk || state.defaultModel;
    const provId = trunkSel?.providerId || '';

    els.btnModelHub.classList.remove('is-low', 'is-exhausted', 'is-byok');
    if (provId === 'user-tokendance') {
      els.btnModelHub.textContent = 'TokenDance · 管理API';
      els.btnModelHub.classList.add('is-byok');
    } else if (provId.startsWith('user-custom:')) {
      els.btnModelHub.textContent = '自定义 API · 管理';
      els.btnModelHub.classList.add('is-byok');
    } else {
      const prefix = q.pool === 'daily' ? '今日免费' : '免费';
      els.btnModelHub.textContent = `${prefix} ${q.remaining}/${q.limit} · 接入API`;
      if (q.remaining <= 0) {
        els.btnModelHub.classList.add('is-exhausted');
      } else if (q.remaining <= 3) {
        els.btnModelHub.classList.add('is-low');
      }
    }
  }

  function setAuthTab(tab) {
    state.authTab = tab === 'register' ? 'register' : 'login';
    const isReg = state.authTab === 'register';
    const gLimit = state.runtime.guestQuotaLimit ?? 5;
    const wLimit = state.runtime.freeQuotaLimit ?? 20;
    const dLimit = state.runtime.dailyQuotaLimit ?? 10;
    els.authModalTitle.textContent = isReg ? '未找到该账号，是否立即注册？' : '登录 QuestionFlow';
    if (els.authModalSub) {
      els.authModalSub.hidden = false;
      els.authModalSub.innerHTML = isReg
        ? `该账号尚未注册，确认后将创建新账号：赠送 <b>${wLimit} 次</b> 免费对话，全部用完后每日再送 <b>${dLimit} 次</b>。`
        : `游客享 <b>${gLimit} 次</b> 对话额度；注册送 <b>${wLimit} 次</b> 额度，全部用完后每日再送 <b>${dLimit} 次</b>。`;
    }
    els.btnCancelAuth.textContent = isReg ? '返回登录' : '以游客身份登录';
    els.btnSubmitAuth.textContent = isReg ? '确认注册' : '登录';
    els.authPasswordInput.setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    els.authErrorText.hidden = true;
  }

  function openAuthModal(tab = 'login', notice = '') {
    if (!isWebMode()) return;
    setAuthTab(tab);
    if (notice) {
      els.authErrorText.textContent = notice;
      els.authErrorText.hidden = false;
    }
    els.authModal.hidden = false;
    els.authModal.setAttribute('aria-hidden', 'false');
    els.authUsernameInput.focus();
  }

  function closeAuthModal() {
    els.authModal.hidden = true;
    els.authModal.setAttribute('aria-hidden', 'true');
    els.authErrorText.hidden = true;
  }

  function openQuotaModal() {
    if (!isWebMode()) return;
    const q = state.runtime.quota || { used: 20, limit: 20, remaining: 0, dailyLimit: 10, welcomeLimit: 20 };
    const isGuest = Boolean(state.runtime.user?.isGuest);
    if (isGuest) {
      els.quotaModalTitle.textContent = `游客免费额度已用完（${q.used} / ${q.limit}）`;
      els.quotaModalDesc.textContent = `游客 ${q.limit} 次体验已用完。注册账号立即赠送 ${q.welcomeLimit || 20} 次免费对话，用完后每日再送 ${q.dailyLimit || 10} 次！`;
    } else {
      els.quotaModalTitle.textContent = `免费体验额度已用完（${q.used} / ${q.limit}）`;
      els.quotaModalDesc.textContent = `当前免费对话额度已用完。明日 0 点将自动补充 ${q.dailyLimit || 10} 次每日免费额度，你也可以通过 TokenDance 或自定义 API 立即继续对话。`;
    }
    els.quotaUpgradeNotice.hidden = true;
    els.quotaModal.hidden = false;
    els.quotaModal.setAttribute('aria-hidden', 'false');
  }

  function closeQuotaModal() {
    els.quotaModal.hidden = true;
    els.quotaModal.setAttribute('aria-hidden', 'true');
  }

  function handleApiError(err, fallbackMsg, retryCallback = null) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
    if (code === 'AUTH_REQUIRED' && isWebMode()) {
      state.pendingAfterAuth = retryCallback;
      openAuthModal('login', err instanceof Error ? err.message : undefined);
      return;
    }
    if (code === 'QUOTA_EXCEEDED' && isWebMode()) {
      // @ts-ignore
      if (err?.data?.quota) {
        // @ts-ignore
        state.runtime.quota = err.data.quota;
        renderModelSelects();
      }
      openQuotaModal();
      return;
    }
    showToast(err instanceof Error ? err.message : fallbackMsg);
  }

  function renderApiConfigModal() {
    const q = state.runtime.quota || { used: 0, limit: state.runtime.freeQuotaLimit || 20, remaining: 20 };
    const pct = q.limit > 0 ? Math.min(100, Math.round((q.used / q.limit) * 100)) : 100;
    els.apiQuotaProgressText.textContent = `已用 ${q.used} / ${q.limit} 次（剩余 ${q.remaining} 次）`;
    els.apiQuotaBarFill.style.width = `${pct}%`;

    const td = state.runtime.tokendance;
    const tdConnected = Boolean(td?.connected);
    els.tdStatusBadge.textContent = tdConnected ? '已接入' : '未接入';
    els.tdStatusBadge.classList.toggle('is-connected', tdConnected);
    els.tdStatusMeta.textContent = tdConnected
      ? `当前密钥 ${td.apiKeyMasked} · 已同步 ${td.modelCount || 0} 个 OpenAI 兼容模型（调用不耗免费额度）`
      : '通过 S256 PKCE 一键授权，密钥仅在服务端 AES-256-GCM 加密保存，不落浏览器本地存储。';
    els.btnStartTokenDance.textContent = tdConnected ? '重新授权 TokenDance' : '一键接入 TokenDance';
    els.btnRefreshTokenDance.hidden = !tdConnected;
    els.btnDisconnectTokenDance.hidden = !tdConnected;

    const list = state.runtime.customProviders || [];
    if (list.length === 0) {
      els.customProvidersList.innerHTML =
        '<li class="qf-api-hint">尚未添加自定义 API。填写下方 Base URL、API Key 与模型 ID 即可接入任意 OpenAI 兼容服务。</li>';
    } else {
      els.customProvidersList.innerHTML = list
        .map(
          (p) => `
        <li class="qf-custom-item" data-custom-id="${escapeHtml(p.id)}">
          <div class="qf-custom-item-main">
            <div class="qf-custom-item-title">${escapeHtml(p.displayName)}</div>
            <div class="qf-custom-item-meta">${escapeHtml(p.baseUrl)} · ${escapeHtml(p.apiKeyMasked)} · ${escapeHtml((p.models || []).join(', '))}</div>
          </div>
          <div class="qf-custom-item-actions">
            <button type="button" class="qf-ghost-sm" data-custom-use="${escapeHtml(p.id)}">选用</button>
            <button type="button" class="qf-ghost-sm" data-custom-edit="${escapeHtml(p.id)}">编辑</button>
            <button type="button" class="qf-ghost-sm qf-danger-text" data-custom-del="${escapeHtml(p.id)}">删除</button>
          </div>
        </li>
      `,
        )
        .join('');
    }
  }

  function resetCustomProviderForm() {
    els.customProviderIdInput.value = '';
    els.customNameInput.value = '';
    els.customBaseUrlInput.value = '';
    els.customApiKeyInput.value = '';
    els.customApiKeyInput.placeholder = 'sk-...';
    els.customModelsInput.value = '';
    els.customTestResult.hidden = true;
    els.btnResetCustomForm.hidden = true;
    els.btnSaveCustomProvider.textContent = '保存自定义 API';
  }

  function openApiConfigModal({ focusCustom = false } = {}) {
    if (!isWebMode()) return;
    if (!state.runtime.authenticated) {
      openAuthModal('login', '请先登录账号后再配置模型接入。');
      return;
    }
    closeQuotaModal();
    renderApiConfigModal();
    els.apiConfigModal.hidden = false;
    els.apiConfigModal.setAttribute('aria-hidden', 'false');
    if (focusCustom) {
      els.customBaseUrlInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      els.customBaseUrlInput.focus();
    }
  }

  function closeApiConfigModal() {
    els.apiConfigModal.hidden = true;
    els.apiConfigModal.setAttribute('aria-hidden', 'true');
  }

  async function refreshWebAccountAndModels({ autoSelectProviderId = '' } = {}) {
    if (!isWebMode()) return;
    try {
      const [status, modelsRes] = await Promise.all([
        apiFetch('/api/account/status'),
        apiFetch('/api/models'),
      ]);
      state.runtime = status;
      state.models = modelsRes.models || [];
      state.defaultModel = modelsRes.defaultModel || null;

      if (autoSelectProviderId && state.board) {
        const matched = state.models.find((m) => m.providerId === autoSelectProviderId);
        if (matched) {
          const sel = { providerId: matched.providerId, modelId: matched.modelId };
          state.board.models = { trunk: sel, branch: null };
          await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ models: state.board.models }),
          }).catch(() => {});
        }
      }

      renderModelSelects();
      if (!els.apiConfigModal.hidden) {
        renderApiConfigModal();
      }
    } catch {
      // Non-fatal refresh error
    }
  }

  async function reloadFullWorkspaceAfterAuth() {
    const [rt, data] = await Promise.all([
      apiFetch('/api/runtime'),
      apiFetch('/api/bootstrap'),
    ]);
    state.runtime = rt;
    state.models = data.models?.models || [];
    state.defaultModel = data.models?.defaultModel || null;
    state.boards = data.boards || [];
    state.board = data.activeBoard || null;
    state.selectedBranchIds.clear();
    state.forkDrafts.clear();
    state.measuredHeights.clear();
    applyViewportTransform();
    reconcileBoardDom();
    if (state.board) {
      connectSse(state.board.id);
    }
    void loadCases();
  }

  function startTokenDanceOAuth() {
    if (!isWebMode()) return;
    if (!state.runtime.authenticated) {
      openAuthModal('login', '请先登录后再一键接入 TokenDance。');
      return;
    }
    const w = 540;
    const h = 680;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const popup = window.open(
      '/auth/tokendance/start',
      'qf_tokendance_oauth',
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`,
    );
    if (!popup) {
      window.location.href = '/auth/tokendance/start';
    }
  }

  function bindEvents() {
    els.btnOpenAuth.addEventListener('click', () => openAuthModal('login'));
    els.btnModelHub.addEventListener('click', () => openApiConfigModal());
    els.btnUserMenu.addEventListener('click', async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
        await reloadFullWorkspaceAfterAuth();
        showToast('已退出登录');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '退出失败');
      }
    });

    els.btnCancelAuth.addEventListener('click', async () => {
      if (state.authTab === 'register') {
        setAuthTab('login');
        els.authUsernameInput.focus();
        return;
      }
      if (state.runtime.authenticated && state.runtime.user?.isGuest) {
        closeAuthModal();
        return;
      }
      els.btnCancelAuth.disabled = true;
      try {
        await apiFetch('/api/auth/guest', { method: 'POST' });
        closeAuthModal();
        await reloadFullWorkspaceAfterAuth();
        const gLimit = state.runtime.guestQuotaLimit ?? 5;
        const wLimit = state.runtime.freeQuotaLimit ?? 20;
        const dLimit = state.runtime.dailyQuotaLimit ?? 10;
        showToast(`已以游客身份登录，赠送 ${gLimit} 次对话额度（注册送 ${wLimit} 次，用完后每日送 ${dLimit} 次）`, 4200);
        const nextFn = state.pendingAfterAuth;
        state.pendingAfterAuth = null;
        if (nextFn) nextFn();
      } catch (err) {
        els.authErrorText.textContent = err instanceof Error ? err.message : '游客登录失败';
        els.authErrorText.hidden = false;
      } finally {
        els.btnCancelAuth.disabled = false;
      }
    });
    els.authModal.addEventListener('click', (e) => {
      if (e.target === els.authModal) closeAuthModal();
    });
    els.authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = els.authUsernameInput.value.trim();
      const password = els.authPasswordInput.value;
      els.authErrorText.hidden = true;
      els.btnSubmitAuth.disabled = true;
      try {
        const endpoint = state.authTab === 'register' ? '/api/auth/register' : '/api/auth/login';
        await apiFetch(endpoint, {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        els.authPasswordInput.value = '';
        closeAuthModal();
        await reloadFullWorkspaceAfterAuth();
        showToast(state.authTab === 'register' ? '注册成功！已赠送 20 次免费对话额度' : '登录成功');
        const nextFn = state.pendingAfterAuth;
        state.pendingAfterAuth = null;
        if (nextFn) nextFn();
      } catch (err) {
        const errCode = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (state.authTab === 'login' && errCode === 'USER_NOT_FOUND') {
          setAuthTab('register');
          els.btnSubmitAuth.focus();
          return;
        }
        els.authErrorText.textContent = err instanceof Error ? err.message : '登录失败';
        els.authErrorText.hidden = false;
      } finally {
        els.btnSubmitAuth.disabled = false;
      }
    });

    // Quota Exhausted Modal
    els.btnQuotaUpgrade.addEventListener('click', () => {
      els.quotaUpgradeNotice.hidden = false;
    });
    els.btnQuotaTokenDance.addEventListener('click', () => startTokenDanceOAuth());
    els.btnQuotaCustomApi.addEventListener('click', () => openApiConfigModal({ focusCustom: true }));
    els.btnCloseQuota.addEventListener('click', closeQuotaModal);
    els.quotaModal.addEventListener('click', (e) => {
      if (e.target === els.quotaModal) closeQuotaModal();
    });

    // API & Model Hub Modal
    els.btnCloseApiConfig.addEventListener('click', closeApiConfigModal);
    els.apiConfigModal.addEventListener('click', (e) => {
      if (e.target === els.apiConfigModal) closeApiConfigModal();
    });
    els.btnUseDefaultModel.addEventListener('click', async () => {
      if (!state.board) return;
      state.board.models = { trunk: null, branch: null };
      try {
        await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ models: state.board.models }),
        });
        renderModelSelects();
        showToast('已切换回默认模型');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '切换失败');
      }
    });

    els.btnStartTokenDance.addEventListener('click', () => startTokenDanceOAuth());
    els.btnRefreshTokenDance.addEventListener('click', async () => {
      els.btnRefreshTokenDance.disabled = true;
      try {
        await apiFetch('/api/user/providers/tokendance/refresh', { method: 'POST' });
        await refreshWebAccountAndModels();
        showToast('已刷新 TokenDance 模型列表');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '刷新模型失败');
      } finally {
        els.btnRefreshTokenDance.disabled = false;
      }
    });
    els.btnDisconnectTokenDance.addEventListener('click', async () => {
      try {
        await apiFetch('/api/user/providers/tokendance', { method: 'DELETE' });
        await refreshWebAccountAndModels();
        showToast('已解绑 TokenDance');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '解绑失败');
      }
    });
    els.btnSaveTdManualKey.addEventListener('click', async () => {
      const apiKey = els.tdManualKeyInput.value.trim();
      if (!apiKey) {
        showToast('请先输入 TokenDance API Key');
        return;
      }
      els.btnSaveTdManualKey.disabled = true;
      try {
        await apiFetch('/api/user/providers/tokendance/manual', {
          method: 'POST',
          body: JSON.stringify({ apiKey }),
        });
        els.tdManualKeyInput.value = '';
        await refreshWebAccountAndModels({ autoSelectProviderId: 'user-tokendance' });
        closeQuotaModal();
        showToast('TokenDance 接入成功，已切换至 TokenDance 模型');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '保存 TokenDance Key 失败');
      } finally {
        els.btnSaveTdManualKey.disabled = false;
      }
    });

    // Custom OpenAI-Compatible API List Actions (Use / Edit / Delete)
    els.customProvidersList.addEventListener('click', async (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      const useId = target.closest('[data-custom-use]')?.getAttribute('data-custom-use');
      if (useId) {
        await refreshWebAccountAndModels({ autoSelectProviderId: `user-custom:${useId}` });
        closeApiConfigModal();
        showToast('已切换至所选自定义 API 模型');
        return;
      }
      const editId = target.closest('[data-custom-edit]')?.getAttribute('data-custom-edit');
      if (editId) {
        const found = (state.runtime.customProviders || []).find((p) => p.id === editId);
        if (!found) return;
        els.customProviderIdInput.value = found.id;
        els.customNameInput.value = found.displayName || '';
        els.customBaseUrlInput.value = found.baseUrl || '';
        els.customApiKeyInput.value = '';
        els.customApiKeyInput.placeholder = `留空保持现有密钥 (${found.apiKeyMasked})`;
        els.customModelsInput.value = (found.models || []).join(', ');
        els.btnResetCustomForm.hidden = false;
        els.btnSaveCustomProvider.textContent = '更新自定义 API';
        els.customTestResult.hidden = true;
        els.customBaseUrlInput.focus();
        return;
      }
      const delId = target.closest('[data-custom-del]')?.getAttribute('data-custom-del');
      if (delId) {
        try {
          await apiFetch(`/api/user/providers/custom/${encodeURIComponent(delId)}`, {
            method: 'DELETE',
          });
          if (els.customProviderIdInput.value === delId) resetCustomProviderForm();
          await refreshWebAccountAndModels();
          showToast('已删除自定义 API');
        } catch (err) {
          showToast(err instanceof Error ? err.message : '删除失败');
        }
      }
    });

    els.btnResetCustomForm.addEventListener('click', resetCustomProviderForm);

    els.btnTestCustomProvider.addEventListener('click', async () => {
      const id = els.customProviderIdInput.value.trim();
      const baseUrl = els.customBaseUrlInput.value.trim();
      const apiKey = els.customApiKeyInput.value.trim();
      const firstModel = els.customModelsInput.value
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .find(Boolean);
      els.customTestResult.hidden = false;
      els.customTestResult.classList.remove('is-error');
      els.customTestResult.textContent = '正在测试连通性…';
      els.btnTestCustomProvider.disabled = true;
      try {
        const res = await apiFetch('/api/user/providers/custom/test', {
          method: 'POST',
          body: JSON.stringify({ id: id || undefined, baseUrl, apiKey, modelId: firstModel || '' }),
        });
        if (res.ok) {
          els.customTestResult.textContent = `连通成功（${res.latencyMs}ms · ${res.modelId}）`;
        } else {
          els.customTestResult.classList.add('is-error');
          els.customTestResult.textContent = `连通失败：${res.error || '未知错误'}`;
        }
      } catch (err) {
        els.customTestResult.classList.add('is-error');
        els.customTestResult.textContent = `测试失败：${err instanceof Error ? err.message : '网络错误'}`;
      } finally {
        els.btnTestCustomProvider.disabled = false;
      }
    });

    els.customProviderForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = els.customProviderIdInput.value.trim();
      const payload = {
        id: id || undefined,
        displayName: els.customNameInput.value.trim(),
        baseUrl: els.customBaseUrlInput.value.trim(),
        apiKey: els.customApiKeyInput.value.trim() || undefined,
        models: els.customModelsInput.value.trim(),
      };
      els.btnSaveCustomProvider.disabled = true;
      try {
        const saved = await apiFetch('/api/user/providers/custom', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const savedId = saved?.provider?.id || id;
        resetCustomProviderForm();
        await refreshWebAccountAndModels({
          autoSelectProviderId: savedId ? `user-custom:${savedId}` : '',
        });
        closeQuotaModal();
        showToast('自定义 API 已保存并切换');
      } catch (err) {
        els.customTestResult.hidden = false;
        els.customTestResult.classList.add('is-error');
        els.customTestResult.textContent = err instanceof Error ? err.message : '保存失败';
      } finally {
        els.btnSaveCustomProvider.disabled = false;
      }
    });

    window.addEventListener('message', (e) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === 'qf.tokendance.connected') {
        void (async () => {
          await refreshWebAccountAndModels({ autoSelectProviderId: 'user-tokendance' });
          closeQuotaModal();
          showToast('TokenDance 授权成功！已切换至 TokenDance 模型');
        })();
      } else if (e.data?.type === 'qf.tokendance.error') {
        showToast(e.data?.message || 'TokenDance 授权未完成');
      }
    });
  }

  return {
    isWebMode,
    renderWebRuntimeControls,
    handleApiError,
    openAuthModal,
    closeAuthModal,
    openQuotaModal,
    closeQuotaModal,
    renderApiConfigModal,
    openApiConfigModal,
    closeApiConfigModal,
    refreshWebAccountAndModels,
    reloadFullWorkspaceAfterAuth,
    startTokenDanceOAuth,
    bindEvents,
  };
}
