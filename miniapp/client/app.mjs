// @ts-check
import {
  computeBoardLayout,
  computeRadialLayout,
  hitTestLassoPolygon,
  LAYOUT_METRICS,
  normalizeTheme,
  normalizeTrunkDirection,
  normalizeViewMode,
  screenToWorld,
} from './canvas-layout-lasso.mjs';
import { buildSandboxedWidgetSrcdoc, hydrateIntelligentUi } from './intelligent-ui.mjs';
import { escapeHtml, renderAnswerHtml } from './kp-parser.mjs';
import {
  cleanAnswerForMarkdown,
  compileBoardToMarkdown,
  compileBoardToSvg,
  safeMarkdownFilename,
  safeSvgFilename,
} from './markdown-export.mjs';
import { createOnboardingController } from './onboarding.mjs';
import { buildFlashcardDeck, buildKeypointGlossary } from './study-tools.mjs';
import { createWebAccountController } from './web-account-ui.mjs';

/** @typedef {import('./client-api.js').MiniAppClientAPI} MiniAppClientAPI */

const hostBridge = /** @type {MiniAppClientAPI | undefined} */ (window.miniapp);

// Lock pure Light Mode per user preference
document.documentElement.dataset.theme = 'light';

const state = {
  /** @type {any[]} */
  models: [],
  /** @type {any} */
  defaultModel: null,
  /** @type {any[]} */
  boards: [],
  /** @type {any | null} */
  board: null,
  /** @type {'pan' | 'lasso'} */
  tool: 'pan',
  /** @type {'blueprint' | 'marker'} */
  theme: 'blueprint',
  /** @type {'canvas' | 'radial' | 'columns'} */
  viewMode: 'canvas',
  /** @type {'vertical' | 'horizontal'} */
  trunkDirection: 'vertical',
  /** @type {string | null} */
  colActiveTrunkId: null,
  /** @type {string | null} */
  colActiveL1Id: null,
  /** @type {Set<string>} */
  selectedBranchIds: new Set(),
  /** @type {'squash' | 'raw'} */
  mergeMode: 'squash',
  /** @type {Map<string, { anchorKeypoint: string | null, text: string }>} */
  forkDrafts: new Map(),
  /** @type {Set<string>} */
  expandedMergeSummaries: new Set(),
  /** @type {Map<string, string>} nodeId -> runId */
  nodeRuns: new Map(),
  /** @type {Map<string, any[]>} nodeId -> pending permission requests */
  nodePermissions: new Map(),
  /** @type {Map<string, number>} nodeId -> measured DOM height */
  measuredHeights: new Map(),
  /** @type {ReturnType<typeof computeBoardLayout> | null} */
  layout: null,
  sidebarOpen: false,
  intelligentUi: true,
  /** @type {Array<{ id: string, name: string, kind: string, mimeType: string, sizeBytes: number, previewUrl: string }>} */
  pendingAttachments: [],
  spacePressed: false,
  /** @type {EventSource | null} */
  sse: null,
  /** @type {any[]} 我的案例（已发布的分享） */
  cases: [],
  /** @type {any | null} 当前画布的分享结果 */
  share: null,
  /** @type {any} Web/Host 运行时状态（Host 模式隐藏全部 Web 账号/额度 UI） */
  runtime: {
    mode: 'host',
    authenticated: false,
    user: null,
    quota: null,
    tokendance: null,
    customProviders: [],
    freeQuotaLimit: 20,
    siteDefaultModel: null,
  },
  /** @type {'login' | 'register'} */
  authTab: 'login',
  /** @type {(() => void) | null} */
  pendingAfterAuth: null,
  viewportSaveTimer: null,
  toastTimer: null,
  undoTimer: null,
  undoTickTimer: null,
  /** @type {(() => void) | null} */
  undoAction: null,
  onboardingActive: false,
  onboardingStep: 0,
};

// DOM Elements
const els = {
  sidebar: /** @type {HTMLElement} */ (document.getElementById('sidebar')),
  sidebarBackdrop: /** @type {HTMLElement} */ (document.getElementById('sidebarBackdrop')),
  btnCloseSidebarDrawer: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseSidebarDrawer')),
  quickRail: /** @type {HTMLElement} */ (document.getElementById('quickRail')),
  btnRailNew: /** @type {HTMLButtonElement} */ (document.getElementById('btnRailNew')),
  btnRailHistory: /** @type {HTMLButtonElement} */ (document.getElementById('btnRailHistory')),
  btnRailSettings: /** @type {HTMLButtonElement} */ (document.getElementById('btnRailSettings')),
  boardTitleText: /** @type {HTMLElement} */ (document.getElementById('boardTitleText')),
  boardTitleInput: /** @type {HTMLInputElement} */ (document.getElementById('boardTitleInput')),
  statTrunkCount: /** @type {HTMLElement} */ (document.getElementById('statTrunkCount')),
  statBranchCount: /** @type {HTMLElement} */ (document.getElementById('statBranchCount')),
  viewCanvas: /** @type {HTMLButtonElement} */ (document.getElementById('viewCanvas')),
  viewRadial: /** @type {HTMLButtonElement} */ (document.getElementById('viewRadial')),
  columnsShell: /** @type {HTMLElement} */ (document.getElementById('columnsShell')),
  colTrunkList: /** @type {HTMLElement} */ (document.getElementById('colTrunkList')),
  colL1List: /** @type {HTMLElement} */ (document.getElementById('colL1List')),
  colL2List: /** @type {HTMLElement} */ (document.getElementById('colL2List')),
  colTrunkCount: /** @type {HTMLElement} */ (document.getElementById('colTrunkCount')),
  colL1Count: /** @type {HTMLElement} */ (document.getElementById('colL1Count')),
  colL2Count: /** @type {HTMLElement} */ (document.getElementById('colL2Count')),
  colL1Title: /** @type {HTMLElement} */ (document.getElementById('colL1Title')),
  colL2Title: /** @type {HTMLElement} */ (document.getElementById('colL2Title')),
  btnFocusTrunk: /** @type {HTMLButtonElement} */ (document.getElementById('btnFocusTrunk')),
  selectTrunkModel: /** @type {HTMLSelectElement} */ (document.getElementById('selectTrunkModel')),
  btnModelHub: /** @type {HTMLButtonElement} */ (document.getElementById('btnModelHub')),
  btnOpenAuth: /** @type {HTMLButtonElement} */ (document.getElementById('btnOpenAuth')),
  btnUserMenu: /** @type {HTMLButtonElement} */ (document.getElementById('btnUserMenu')),
  btnPushToHost: /** @type {HTMLButtonElement} */ (document.getElementById('btnPushToHost')),
  btnNewBoard: /** @type {HTMLButtonElement} */ (document.getElementById('btnNewBoard')),
  btnNewStarterBoard: /** @type {HTMLButtonElement} */ (document.getElementById('btnNewStarterBoard')),
  boardSearchInput: /** @type {HTMLInputElement} */ (document.getElementById('boardSearchInput')),
  btnClearBoardSearch: /** @type {HTMLButtonElement} */ (document.getElementById('btnClearBoardSearch')),
  boardList: /** @type {HTMLUListElement} */ (document.getElementById('boardList')),
  viewport: /** @type {HTMLElement} */ (document.getElementById('viewport')),
  toastBanner: /** @type {HTMLElement} */ (document.getElementById('toastBanner')),
  worldStage: /** @type {HTMLElement} */ (document.getElementById('worldStage')),
  edgesGroup: /** @type {SVGGElement} */ (/** @type {unknown} */ (document.getElementById('edgesGroup'))),
  nodesLayer: /** @type {HTMLElement} */ (document.getElementById('nodesLayer')),
  trunkComposer: /** @type {HTMLElement} */ (document.getElementById('trunkComposer')),
  composerModeText: /** @type {HTMLElement} */ (document.getElementById('composerModeText')),
  btnSelectLatestBranches: /** @type {HTMLButtonElement} */ (document.getElementById('btnSelectLatestBranches')),
  composerMergePreview: /** @type {HTMLElement} */ (document.getElementById('composerMergePreview')),
  starterPromptPills: /** @type {HTMLElement} */ (document.getElementById('starterPromptPills')),
  trunkForm: /** @type {HTMLFormElement} */ (document.getElementById('trunkForm')),
  trunkAttachmentsBar: /** @type {HTMLElement} */ (document.getElementById('trunkAttachmentsBar')),
  trunkFileInput: /** @type {HTMLInputElement} */ (document.getElementById('trunkFileInput')),
  btnAttachFile: /** @type {HTMLButtonElement} */ (document.getElementById('btnAttachFile')),
  btnToggleIntelligentUi: /** @type {HTMLButtonElement} */ (document.getElementById('btnToggleIntelligentUi')),
  trunkQuestionInput: /** @type {HTMLTextAreaElement} */ (document.getElementById('trunkQuestionInput')),
  composerFooterTip: /** @type {HTMLElement} */ (document.getElementById('composerFooterTip')),
  btnSendTrunk: /** @type {HTMLButtonElement} */ (document.getElementById('btnSendTrunk')),
  lassoPolygon: /** @type {SVGPolygonElement} */ (/** @type {unknown} */ (document.getElementById('lassoPolygon'))),
  mergeDock: /** @type {HTMLElement} */ (document.getElementById('mergeDock')),
  mergeCountNum: /** @type {HTMLElement} */ (document.getElementById('mergeCountNum')),
  btnMergeModeSquash: /** @type {HTMLButtonElement} */ (document.getElementById('btnMergeModeSquash')),
  btnMergeModeRaw: /** @type {HTMLButtonElement} */ (document.getElementById('btnMergeModeRaw')),
  btnClearSelection: /** @type {HTMLButtonElement} */ (document.getElementById('btnClearSelection')),
  mergeChipsList: /** @type {HTMLElement} */ (document.getElementById('mergeChipsList')),
  mergeDockForm: /** @type {HTMLFormElement} */ (document.getElementById('mergeDockForm')),
  mergeQuestionInput: /** @type {HTMLInputElement} */ (document.getElementById('mergeQuestionInput')),
  selectionAskPopover: /** @type {HTMLElement} */ (document.getElementById('selectionAskPopover')),
  btnSelAskDirect: /** @type {HTMLButtonElement} */ (document.getElementById('btnSelAskDirect')),
  btnSelAskCustom: /** @type {HTMLButtonElement} */ (document.getElementById('btnSelAskCustom')),
  canvasMinimap: /** @type {HTMLElement} */ (document.getElementById('canvasMinimap')),
  btnToggleMinimap: /** @type {HTMLButtonElement} */ (document.getElementById('btnToggleMinimap')),
  minimapBody: /** @type {HTMLElement} */ (document.getElementById('minimapBody')),
  minimapSvg: /** @type {SVGSVGElement} */ (/** @type {unknown} */ (document.getElementById('minimapSvg'))),
  zoomHud: /** @type {HTMLElement} */ (document.getElementById('zoomHud')),
  btnZoomOut: /** @type {HTMLButtonElement} */ (document.getElementById('btnZoomOut')),
  btnZoomReset: /** @type {HTMLButtonElement} */ (document.getElementById('btnZoomReset')),
  btnZoomIn: /** @type {HTMLButtonElement} */ (document.getElementById('btnZoomIn')),
  btnZoomFit: /** @type {HTMLButtonElement} */ (document.getElementById('btnZoomFit')),
  keypointDrawer: /** @type {HTMLElement} */ (document.getElementById('keypointDrawer')),
  tabKpIndex: /** @type {HTMLButtonElement} */ (document.getElementById('tabKpIndex')),
  tabKpFlashcard: /** @type {HTMLButtonElement} */ (document.getElementById('tabKpFlashcard')),
  btnCloseKpDrawer: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseKpDrawer')),
  kpDrawerBody: /** @type {HTMLElement} */ (document.getElementById('kpDrawerBody')),
  focusReaderModal: /** @type {HTMLElement} */ (document.getElementById('focusReaderModal')),
  focusReaderBadge: /** @type {HTMLElement} */ (document.getElementById('focusReaderBadge')),
  focusReaderTitle: /** @type {HTMLElement} */ (document.getElementById('focusReaderTitle')),
  focusReaderBody: /** @type {HTMLElement} */ (document.getElementById('focusReaderBody')),
  btnFocusPrev: /** @type {HTMLButtonElement} */ (document.getElementById('btnFocusPrev')),
  btnFocusNext: /** @type {HTMLButtonElement} */ (document.getElementById('btnFocusNext')),
  btnFocusSpeak: /** @type {HTMLButtonElement} */ (document.getElementById('btnFocusSpeak')),
  btnCloseFocusReader: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseFocusReader')),
  btnExportBoardJson: /** @type {HTMLButtonElement} */ (document.getElementById('btnExportBoardJson')),
  btnImportBoardJson: /** @type {HTMLButtonElement} */ (document.getElementById('btnImportBoardJson')),
  boardJsonFileInput: /** @type {HTMLInputElement} */ (document.getElementById('boardJsonFileInput')),
  btnShareBoard: /** @type {HTMLButtonElement} */ (document.getElementById('btnShareBoard')),
  shareModal: /** @type {HTMLElement} */ (document.getElementById('shareModal')),
  shareState: /** @type {HTMLElement} */ (document.getElementById('shareState')),
  shareCodeText: /** @type {HTMLElement} */ (document.getElementById('shareCodeText')),
  shareMeta: /** @type {HTMLElement} */ (document.getElementById('shareMeta')),
  shareTags: /** @type {HTMLElement} */ (document.getElementById('shareTags')),
  btnCopyShareCode: /** @type {HTMLButtonElement} */ (document.getElementById('btnCopyShareCode')),
  btnCopyShareLink: /** @type {HTMLButtonElement} */ (document.getElementById('btnCopyShareLink')),
  btnCopyShareMarkdown: /** @type {HTMLButtonElement} */ (document.getElementById('btnCopyShareMarkdown')),
  btnDownloadBoardMd: /** @type {HTMLButtonElement} */ (document.getElementById('btnDownloadBoardMd')),
  btnDownloadBoardSvg: /** @type {HTMLButtonElement} */ (document.getElementById('btnDownloadBoardSvg')),
  btnZoomHelp: /** @type {HTMLButtonElement} */ (document.getElementById('btnZoomHelp')),
  shortcutsModal: /** @type {HTMLElement} */ (document.getElementById('shortcutsModal')),
  btnCloseShortcuts: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseShortcuts')),
  btnRailSearch: /** @type {HTMLButtonElement} */ (document.getElementById('btnRailSearch')),
  cmdPaletteModal: /** @type {HTMLElement} */ (document.getElementById('cmdPaletteModal')),
  cmdPaletteInput: /** @type {HTMLInputElement} */ (document.getElementById('cmdPaletteInput')),
  cmdPaletteList: /** @type {HTMLUListElement} */ (document.getElementById('cmdPaletteList')),
  cmdPaletteEmpty: /** @type {HTMLElement} */ (document.getElementById('cmdPaletteEmpty')),
  btnOpenSharePage: /** @type {HTMLButtonElement} */ (document.getElementById('btnOpenSharePage')),
  btnRepublishShare: /** @type {HTMLButtonElement} */ (document.getElementById('btnRepublishShare')),
  btnUnshare: /** @type {HTMLButtonElement} */ (document.getElementById('btnUnshare')),
  btnCloseShare: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseShare')),
  caseList: /** @type {HTMLUListElement} */ (document.getElementById('caseList')),
  caseCount: /** @type {HTMLElement} */ (document.getElementById('caseCount')),
  // Web Mode Modals (hidden in MiniMax Code Host)
  authModal: /** @type {HTMLElement} */ (document.getElementById('authModal')),
  authModalTitle: /** @type {HTMLElement} */ (document.getElementById('authModalTitle')),
  authModalSub: /** @type {HTMLElement} */ (document.getElementById('authModalSub')),
  authForm: /** @type {HTMLFormElement} */ (document.getElementById('authForm')),
  authUsernameInput: /** @type {HTMLInputElement} */ (document.getElementById('authUsernameInput')),
  authPasswordInput: /** @type {HTMLInputElement} */ (document.getElementById('authPasswordInput')),
  authErrorText: /** @type {HTMLElement} */ (document.getElementById('authErrorText')),
  btnCancelAuth: /** @type {HTMLButtonElement} */ (document.getElementById('btnCancelAuth')),
  btnSubmitAuth: /** @type {HTMLButtonElement} */ (document.getElementById('btnSubmitAuth')),
  quotaModal: /** @type {HTMLElement} */ (document.getElementById('quotaModal')),
  quotaModalTitle: /** @type {HTMLElement} */ (document.getElementById('quotaModalTitle')),
  quotaModalDesc: /** @type {HTMLElement} */ (document.getElementById('quotaModalDesc')),
  btnQuotaUpgrade: /** @type {HTMLButtonElement} */ (document.getElementById('btnQuotaUpgrade')),
  btnQuotaTokenDance: /** @type {HTMLButtonElement} */ (document.getElementById('btnQuotaTokenDance')),
  quotaUpgradeNotice: /** @type {HTMLElement} */ (document.getElementById('quotaUpgradeNotice')),
  btnQuotaCustomApi: /** @type {HTMLButtonElement} */ (document.getElementById('btnQuotaCustomApi')),
  btnCloseQuota: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseQuota')),
  apiConfigModal: /** @type {HTMLElement} */ (document.getElementById('apiConfigModal')),
  apiConfigModalTitle: /** @type {HTMLElement} */ (document.getElementById('apiConfigModalTitle')),
  btnCloseApiConfig: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseApiConfig')),
  apiQuotaProgressText: /** @type {HTMLElement} */ (document.getElementById('apiQuotaProgressText')),
  apiQuotaBarFill: /** @type {HTMLElement} */ (document.getElementById('apiQuotaBarFill')),
  btnUseDefaultModel: /** @type {HTMLButtonElement} */ (document.getElementById('btnUseDefaultModel')),
  tdStatusBadge: /** @type {HTMLElement} */ (document.getElementById('tdStatusBadge')),
  tdStatusMeta: /** @type {HTMLElement} */ (document.getElementById('tdStatusMeta')),
  btnStartTokenDance: /** @type {HTMLButtonElement} */ (document.getElementById('btnStartTokenDance')),
  btnRefreshTokenDance: /** @type {HTMLButtonElement} */ (document.getElementById('btnRefreshTokenDance')),
  btnDisconnectTokenDance: /** @type {HTMLButtonElement} */ (document.getElementById('btnDisconnectTokenDance')),
  tdManualKeyInput: /** @type {HTMLInputElement} */ (document.getElementById('tdManualKeyInput')),
  btnSaveTdManualKey: /** @type {HTMLButtonElement} */ (document.getElementById('btnSaveTdManualKey')),
  customProvidersList: /** @type {HTMLUListElement} */ (document.getElementById('customProvidersList')),
  customProviderForm: /** @type {HTMLFormElement} */ (document.getElementById('customProviderForm')),
  customProviderIdInput: /** @type {HTMLInputElement} */ (document.getElementById('customProviderIdInput')),
  customNameInput: /** @type {HTMLInputElement} */ (document.getElementById('customNameInput')),
  customBaseUrlInput: /** @type {HTMLInputElement} */ (document.getElementById('customBaseUrlInput')),
  customApiKeyInput: /** @type {HTMLInputElement} */ (document.getElementById('customApiKeyInput')),
  customModelsInput: /** @type {HTMLInputElement} */ (document.getElementById('customModelsInput')),
  customTestResult: /** @type {HTMLElement} */ (document.getElementById('customTestResult')),
  btnTestCustomProvider: /** @type {HTMLButtonElement} */ (document.getElementById('btnTestCustomProvider')),
  btnResetCustomForm: /** @type {HTMLButtonElement} */ (document.getElementById('btnResetCustomForm')),
  btnSaveCustomProvider: /** @type {HTMLButtonElement} */ (document.getElementById('btnSaveCustomProvider')),
  // Homepage Settings & Widget Expand Modals
  settingsModal: /** @type {HTMLElement} */ (document.getElementById('settingsModal')),
  settingsModalTitle: /** @type {HTMLElement} */ (document.getElementById('settingsModalTitle')),
  btnCloseSettings: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseSettings')),
  settingsViewCanvas: /** @type {HTMLButtonElement} */ (document.getElementById('settingsViewCanvas')),
  settingsViewRadial: /** @type {HTMLButtonElement} */ (document.getElementById('settingsViewRadial')),
  settingsViewColumns: /** @type {HTMLButtonElement} */ (document.getElementById('settingsViewColumns')),
  settingsDirVertical: /** @type {HTMLButtonElement} */ (document.getElementById('settingsDirVertical')),
  settingsDirHorizontal: /** @type {HTMLButtonElement} */ (document.getElementById('settingsDirHorizontal')),
  settingsSkinBlueprint: /** @type {HTMLButtonElement} */ (document.getElementById('settingsSkinBlueprint')),
  settingsSkinMarker: /** @type {HTMLButtonElement} */ (document.getElementById('settingsSkinMarker')),
  settingsIuiToggle: /** @type {HTMLButtonElement} */ (document.getElementById('settingsIuiToggle')),
  settingsWebSection: /** @type {HTMLElement} */ (document.getElementById('settingsWebSection')),
  btnSettingsRowDefault: /** @type {HTMLButtonElement} */ (document.getElementById('btnSettingsRowDefault')),
  settingsDefaultModelVal: /** @type {HTMLElement} */ (document.getElementById('settingsDefaultModelVal')),
  btnSettingsRowTokenDance: /** @type {HTMLButtonElement} */ (document.getElementById('btnSettingsRowTokenDance')),
  settingsTokenDanceVal: /** @type {HTMLElement} */ (document.getElementById('settingsTokenDanceVal')),
  btnSettingsRowCustomApi: /** @type {HTMLButtonElement} */ (document.getElementById('btnSettingsRowCustomApi')),
  settingsCustomApiVal: /** @type {HTMLElement} */ (document.getElementById('settingsCustomApiVal')),
  btnSettingsLogout: /** @type {HTMLButtonElement} */ (document.getElementById('btnSettingsLogout')),
  btnReplayOnboarding: /** @type {HTMLButtonElement} */ (document.getElementById('btnReplayOnboarding')),
  widgetExpandModal: /** @type {HTMLElement} */ (document.getElementById('widgetExpandModal')),
  widgetExpandTitle: /** @type {HTMLElement} */ (document.getElementById('widgetExpandTitle')),
  btnCloseWidgetExpand: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseWidgetExpand')),
  widgetExpandMount: /** @type {HTMLElement} */ (document.getElementById('widgetExpandMount')),
  onboardingOverlay: /** @type {HTMLElement} */ (document.getElementById('onboardingOverlay')),
  onboardingSpotlight: /** @type {HTMLElement} */ (document.getElementById('onboardingSpotlight')),
  onboardingCard: /** @type {HTMLElement} */ (document.getElementById('onboardingCard')),
  onboardingStepBadge: /** @type {HTMLElement} */ (document.getElementById('onboardingStepBadge')),
  onboardingDots: /** @type {HTMLElement} */ (document.getElementById('onboardingDots')),
  btnOnboardingSkip: /** @type {HTMLButtonElement} */ (document.getElementById('btnOnboardingSkip')),
  onboardingVisual: /** @type {HTMLElement} */ (document.getElementById('onboardingVisual')),
  onboardingTitle: /** @type {HTMLElement} */ (document.getElementById('onboardingTitle')),
  onboardingBody: /** @type {HTMLElement} */ (document.getElementById('onboardingBody')),
  btnOnboardingPrev: /** @type {HTMLButtonElement} */ (document.getElementById('btnOnboardingPrev')),
  btnOnboardingNext: /** @type {HTMLButtonElement} */ (document.getElementById('btnOnboardingNext')),
  undoToast: /** @type {HTMLElement} */ (document.getElementById('undoToast')),
  undoToastText: /** @type {HTMLElement} */ (document.getElementById('undoToastText')),
  btnUndoToast: /** @type {HTMLButtonElement} */ (document.getElementById('btnUndoToast')),
  btnCloseUndoToast: /** @type {HTMLButtonElement} */ (document.getElementById('btnCloseUndoToast')),
};

/** @type {Map<string, HTMLElement>} */
const cardElements = new Map();
/** @type {Map<string, Set<string>> | null} */
let cachedBranchedKeypoints = null;
let layoutRafId = 0;
let deltaRafId = 0;
/** @type {Set<string>} */
const pendingDeltaNodeIds = new Set();

function scheduleLayoutAndEdges() {
  if (layoutRafId) return;
  layoutRafId = requestAnimationFrame(() => {
    layoutRafId = 0;
    applyLayoutAndEdges();
  });
}

/** @param {string} nodeId */
function scheduleCardAnswerPatch(nodeId) {
  pendingDeltaNodeIds.add(nodeId);
  if (deltaRafId) return;
  deltaRafId = requestAnimationFrame(() => {
    deltaRafId = 0;
    if (!state.board) {
      pendingDeltaNodeIds.clear();
      return;
    }
    const ids = Array.from(pendingDeltaNodeIds);
    pendingDeltaNodeIds.clear();
    for (const id of ids) {
      const node = state.board.nodes.find((n) => n.id === id);
      if (node) patchSingleCardAnswer(node);
    }
  });
}

const cardResizeObserver = new ResizeObserver((entries) => {
  let changed = false;
  for (const entry of entries) {
    const el = /** @type {HTMLElement} */ (entry.target);
    const nid = el.dataset.nodeId;
    if (!nid) continue;
    const h = Math.ceil(el.offsetHeight);
    if (h > 30 && state.measuredHeights.get(nid) !== h) {
      state.measuredHeights.set(nid, h);
      changed = true;
    }
  }
  if (changed) {
    scheduleLayoutAndEdges();
  }
});

/* -------------------------------------------------------------------------- */
/* API Helpers                                                                */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} path
 * @param {RequestInit} [init]
 */
async function apiFetch(path, init = {}) {
  const res = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    const err = new Error(msg);
    // @ts-ignore
    err.status = res.status;
    // @ts-ignore
    err.code = data?.error || '';
    // @ts-ignore
    err.data = data;
    throw err;
  }
  return data;
}

function showToast(text, durationMs = 2800) {
  els.toastBanner.textContent = text;
  els.toastBanner.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toastBanner.hidden = true;
  }, durationMs);
}

function hideUndoToast() {
  if (state.undoTimer) clearTimeout(state.undoTimer);
  if (state.undoTickTimer) clearInterval(state.undoTickTimer);
  state.undoTimer = null;
  state.undoTickTimer = null;
  state.undoAction = null;
  els.undoToast.hidden = true;
}

/**
 * Gmail-style 10-second switch confirmation snackbar with one-click Undo.
 * @param {string} message
 * @param {() => void} onUndo
 * @param {number} [seconds]
 */
function showUndoToast(message, onUndo, seconds = 10) {
  hideUndoToast();
  state.undoAction = onUndo;
  let remaining = seconds;
  const renderLabel = () => {
    els.undoToastText.textContent = `${message}（${remaining}s）`;
  };
  renderLabel();
  els.undoToast.hidden = false;
  state.undoTickTimer = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) renderLabel();
  }, 1000);
  state.undoTimer = setTimeout(() => {
    hideUndoToast();
  }, seconds * 1000);
}

/* -------------------------------------------------------------------------- */
/* Model Encoding & Selection                                                 */
/* -------------------------------------------------------------------------- */

function encodeModelKey(sel) {
  if (!sel || !sel.providerId || !sel.modelId) return '';
  return `${sel.providerId}::${sel.modelId}`;
}

function decodeModelKey(key) {
  if (!key) return null;
  const idx = key.indexOf('::');
  if (idx < 0) return null;
  const providerId = key.slice(0, idx);
  const modelId = key.slice(idx + 2);
  return { providerId, modelId };
}

function renderModelSelects() {
  const isWeb = state.runtime.mode === 'web';
  const defaultLabel = state.defaultModel?.modelId
    ? `${isWeb ? '默认模型' : '宿主默认'} (${state.defaultModel.modelId})`
    : isWeb
      ? '默认模型'
      : '跟随宿主默认模型';

  const formatOpt = (m, selectedKey) => {
    const key = encodeModelKey(m);
    const isSel = key === selectedKey ? ' selected' : '';
    const label = m.displayName ? m.displayName : `${m.providerId}/${m.modelId}`;
    return `<option value="${escapeHtml(key)}"${isSel}>${escapeHtml(label)}</option>`;
  };

  const buildOptions = (emptyLabel, selectedKey) => {
    const opts = [`<option value="">${escapeHtml(emptyLabel)}</option>`];
    if (!isWeb) {
      for (const m of state.models) {
        const key = encodeModelKey(m);
        const isSel = key === selectedKey ? ' selected' : '';
        const label = m.displayName ? `${m.displayName} (${m.providerId})` : `${m.providerId}/${m.modelId}`;
        opts.push(`<option value="${escapeHtml(key)}"${isSel}>${escapeHtml(label)}</option>`);
      }
      return opts.join('');
    }

    const siteModels = state.models.filter((m) => !m.source || m.source === 'site');
    const tdModels = state.models.filter((m) => m.source === 'tokendance');
    const customModels = state.models.filter((m) => m.source === 'custom');
    const q = state.runtime.quota;
    const siteGroupLabel = q
      ? `默认免费模型（剩余 ${q.remaining}/${q.limit}）`
      : `默认免费模型（赠送 ${state.runtime.freeQuotaLimit || 20} 次）`;

    if (siteModels.length > 0) {
      opts.push(
        `<optgroup label="${escapeHtml(siteGroupLabel)}">${siteModels.map((m) => formatOpt(m, selectedKey)).join('')}</optgroup>`,
      );
    }
    if (tdModels.length > 0) {
      opts.push(
        `<optgroup label="TokenDance 已接入（不耗免费额度）">${tdModels.map((m) => formatOpt(m, selectedKey)).join('')}</optgroup>`,
      );
    }
    if (customModels.length > 0) {
      opts.push(
        `<optgroup label="自定义 API（不耗免费额度）">${customModels.map((m) => formatOpt(m, selectedKey)).join('')}</optgroup>`,
      );
    }
    return opts.join('');
  };

  const trunkKey = encodeModelKey(state.board?.models?.trunk);
  els.selectTrunkModel.innerHTML = buildOptions(defaultLabel, trunkKey);
  renderWebRuntimeControls();
  if (!els.settingsModal.hidden) {
    renderSettingsModalState();
  }
}

/* -------------------------------------------------------------------------- */
/* Web Mode Account / Quota / TokenDance / Custom API Controller              */
/* -------------------------------------------------------------------------- */

const webAccount = createWebAccountController({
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
});

const {
  isWebMode,
  renderWebRuntimeControls,
  handleApiError,
  openAuthModal,
  closeAuthModal,
  closeQuotaModal,
  renderApiConfigModal,
  openApiConfigModal,
  closeApiConfigModal,
  refreshWebAccountAndModels,
  reloadFullWorkspaceAfterAuth,
} = webAccount;

/* -------------------------------------------------------------------------- */
/* Viewport Transform & Persistence                                           */
/* -------------------------------------------------------------------------- */

function getViewport() {
  if (!state.board) return { x: 80, y: 60, k: 1 };
  if (!state.board.viewport) state.board.viewport = { x: 80, y: 60, k: 1 };
  return state.board.viewport;
}

function applyViewportTransform() {
  const vp = getViewport();
  els.worldStage.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.k})`;
  const gridPx = Math.max(12, Math.round(24 * vp.k));
  els.viewport.style.backgroundSize = `${gridPx}px ${gridPx}px`;
  els.viewport.style.backgroundPosition = `${Math.round(vp.x)}px ${Math.round(vp.y)}px`;
  if (els.btnZoomReset) {
    els.btnZoomReset.textContent = `${Math.round(vp.k * 100)}%`;
  }
  hideSelectionAskPopover();
  scheduleMinimapRender();
}

function scheduleViewportSave(immediate = false) {
  if (!state.board) return;
  if (state.viewportSaveTimer) clearTimeout(state.viewportSaveTimer);
  const boardId = state.board.id;
  const viewport = { ...getViewport() };

  const flush = () => {
    fetch(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ viewport }),
      keepalive: immediate,
    }).catch(() => {});
  };

  if (immediate) {
    flush();
  } else {
    state.viewportSaveTimer = setTimeout(flush, 420);
  }
}

function zoomAroundScreenPoint(newK, screenX, screenY) {
  const vp = getViewport();
  const clampedK = Math.max(0.28, Math.min(2.0, newK));
  const worldPt = screenToWorld(screenX, screenY, vp);
  vp.k = clampedK;
  vp.x = screenX - worldPt.x * clampedK;
  vp.y = screenY - worldPt.y * clampedK;
  applyViewportTransform();
  scheduleViewportSave();
}

function panToWorldBox(box, alignLeft = false) {
  const rect = els.viewport.getBoundingClientRect();
  const vp = getViewport();
  vp.k = Math.max(0.8, Math.min(1.05, vp.k));
  if (alignLeft) {
    vp.x = 68 - box.x * vp.k;
  } else {
    vp.x = Math.round(rect.width * 0.5 - (box.x + (box.width || 340) * 0.5) * vp.k);
  }
  vp.y = Math.round(Math.min(120, rect.height * 0.24) - box.y * vp.k);
  applyViewportTransform();
  scheduleViewportSave();
}

/* -------------------------------------------------------------------------- */
/* SSE Real-Time Connection & Snapshot Recovery                               */
/* -------------------------------------------------------------------------- */

function connectSse(boardId) {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  const es = new EventSource(`/api/events?boardId=${encodeURIComponent(boardId)}`);
  state.sse = es;

  es.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!state.board || (msg.boardId && msg.boardId !== state.board.id)) return;

    if (msg.type === 'node.delta') {
      const node = state.board.nodes.find((n) => n.id === msg.nodeId);
      if (!node) return;
      node.status = 'streaming';
      node.answerRaw = (node.answerRaw || '') + (msg.delta || '');
      scheduleCardAnswerPatch(node.id);
      return;
    }

    if (msg.type === 'run.squashing') {
      const node = state.board.nodes.find((n) => n.id === msg.nodeId);
      if (node) {
        node._squashing = true;
        patchSingleCardAnswer(node);
      }
      return;
    }

    if (msg.type === 'node.created') {
      if (msg.boardTitle) {
        state.board.title = msg.boardTitle;
        els.boardTitleText.textContent = msg.boardTitle;
      }
      if (!state.board.nodes.some((n) => n.id === msg.node.id)) {
        state.board.nodes.push(msg.node);
        reconcileBoardDom();
      }
      return;
    }

    if (msg.type === 'node.updated') {
      const idx = state.board.nodes.findIndex((n) => n.id === msg.node?.id);
      if (idx >= 0) {
        state.board.nodes[idx] = msg.node;
        updateCardElement(msg.node);
        applyLayoutAndEdges();
      }
      return;
    }

    if (msg.type === 'run.permission') {
      const list = state.nodePermissions.get(msg.nodeId) || [];
      if (!list.some((p) => p.requestId === msg.permission.requestId)) {
        list.push(msg.permission);
        state.nodePermissions.set(msg.nodeId, list);
      }
      const node = state.board.nodes.find((n) => n.id === msg.nodeId);
      if (node) updateCardElement(node);
      return;
    }

    if (msg.type === 'run.permission_resolved') {
      const list = (state.nodePermissions.get(msg.nodeId) || []).filter(
        (p) => p.requestId !== msg.requestId,
      );
      state.nodePermissions.set(msg.nodeId, list);
      const node = state.board.nodes.find((n) => n.id === msg.nodeId);
      if (node) updateCardElement(node);
      return;
    }

    if (msg.type === 'run.settled') {
      state.nodePermissions.delete(msg.run?.nodeId);
      if (msg.run?.nodeId) {
        state.nodeRuns.delete(msg.run.nodeId);
      }
      if (msg.node) {
        const idx = state.board.nodes.findIndex((n) => n.id === msg.node.id);
        if (idx >= 0) state.board.nodes[idx] = msg.node;
        else state.board.nodes.push(msg.node);
        reconcileBoardDom();
      }
      return;
    }

    if (msg.type === 'quota.updated' && msg.quota && isWebMode()) {
      state.runtime.quota = msg.quota;
      renderModelSelects();
      if (!els.apiConfigModal.hidden) {
        renderApiConfigModal();
      }
      return;
    }

    if (msg.type === 'board.synced' && msg.board) {
      state.board = msg.board;
      reconcileBoardDom();
    }
  };

  es.onerror = () => {
    // When SSE reconnects after a drop, reconcile board snapshot from Node
    setTimeout(async () => {
      if (!state.board || state.board.id !== boardId) return;
      try {
        const { board } = await apiFetch(`/api/boards/${encodeURIComponent(boardId)}`);
        if (board) {
          state.board = board;
          reconcileBoardDom();
        }
      } catch {}
    }, 1200);
  };
}

/* -------------------------------------------------------------------------- */
/* DOM Card Rendering (Focus-Preserving Incremental Architecture)             */
/* -------------------------------------------------------------------------- */

function getBranchedKeypointsMap() {
  if (cachedBranchedKeypoints) return cachedBranchedKeypoints;
  /** @type {Map<string, Set<string>>} */
  const map = new Map();
  if (!state.board) return map;
  for (const n of state.board.nodes) {
    if (n.kind === 'branch' && n.parentId && n.anchorKeypoint) {
      if (!map.has(n.parentId)) map.set(n.parentId, new Set());
      map.get(n.parentId)?.add(n.anchorKeypoint);
    }
  }
  cachedBranchedKeypoints = map;
  return map;
}

function renderCardAnswerBody(ansEl, node) {
  if (node._squashing && !node.answerRaw) {
    ansEl.dataset.renderKey = '__squashing__';
    ansEl.innerHTML =
      '<div class="qf-thinking-line"><span class="qf-pulse-dot"></span><span>正在 Squash 提炼所圈选的分支追问要点…</span></div>';
    return;
  }
  const branchedMap = getBranchedKeypointsMap();
  const branchedSet = branchedMap.get(node.id);
  const branchedKey = branchedSet ? Array.from(branchedSet).sort().join('\u0000') : '';
  const raw = node.answerRaw || '';
  const renderKey = `${node.status}|${state.theme}|${branchedKey}|${raw}`;
  if (ansEl.dataset.renderKey === renderKey) {
    return;
  }
  ansEl.dataset.renderKey = renderKey;
  ansEl.innerHTML = renderAnswerHtml(raw, {
    isStreaming: node.status === 'streaming',
    branchedKeypoints: branchedSet,
  });
  hydrateIntelligentUi(ansEl, {
    theme: state.theme,
    interactive: true,
    onAskBranch: ({ topic, question }) => {
      state.forkDrafts.set(node.id, { anchorKeypoint: topic || null, text: question });
      void submitBranchFork(node.id);
    },
    onExpandWidget: ({ title, rawHtml }) => {
      openWidgetExpandModal(title, rawHtml);
    },
    onHeightChange: () => {
      const cardEl = cardElements.get(node.id);
      if (cardEl) {
        const h = Math.ceil(cardEl.offsetHeight);
        if (h > 30) state.measuredHeights.set(node.id, h);
      }
      applyLayoutAndEdges();
    },
  });
}

/**
 * Fast path during `node.delta` streaming: only update `.qf-card-answer` without touching
 * the card's fork input box or stealing keyboard focus.
 * @param {any} node
 */
function patchSingleCardAnswer(node) {
  const el = cardElements.get(node.id);
  if (!el) {
    reconcileBoardDom();
    return;
  }
  const ansEl = /** @type {HTMLElement | null} */ (el.querySelector('.qf-card-answer'));
  if (!ansEl) return;
  renderCardAnswerBody(ansEl, node);
}

/**
 * Render or update one card's header, body, error/permission banners, and fork bar
 * while preserving any focused input element inside the fork bar.
 * @param {any} node
 */
function updateCardElement(node) {
  if (!state.board) return;
  let el = cardElements.get(node.id);
  if (!el) {
    el = document.createElement('article');
    el.dataset.nodeId = node.id;
    el.innerHTML = `
      <div class="qf-card-head"></div>
      <div class="qf-card-question"></div>
      <div class="qf-card-merged-box" hidden></div>
      <div class="qf-card-answer"></div>
      <div class="qf-card-note-slot" hidden></div>
      <div class="qf-card-status-slot"></div>
      <div class="qf-card-forkbar"></div>
      <div class="qf-card-side-actions" hidden></div>
    `;
    els.nodesLayer.appendChild(el);
    cardElements.set(node.id, el);
    cardResizeObserver.observe(el);
  }

  const isSelected = node.kind === 'branch' && state.selectedBranchIds.has(node.id);
  el.className = `qf-card ${node.kind}${isSelected ? ' is-selected' : ''}`;

  const trunks = state.board.nodes.filter((n) => n.kind === 'trunk');
  const trunkIndex = node.kind === 'trunk' ? trunks.findIndex((t) => t.id === node.id) + 1 : 0;
  const isTailTrunk = node.kind === 'trunk' && trunks[trunks.length - 1]?.id === node.id;
  const directOrDeepBranches =
    node.kind === 'trunk'
      ? state.board.nodes.filter((n) => n.kind === 'branch' && n.trunkRootId === node.id)
      : [];

  // 1. Header Badges & Actions
  const headEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-head'));
  const badges = [];
  if (node.kind === 'trunk') {
    badges.push(`<span class="qf-badge trunk-idx">主线 ${String(trunkIndex).padStart(2, '0')}</span>`);
    if (Array.isArray(node.mergedFromIds) && node.mergedFromIds.length > 0) {
      const modeText = node.mergeMode === 'raw' ? '原文并入' : 'Squash 并入';
      badges.push(
        `<button type="button" class="qf-badge merge-tag" data-action="toggle-merge-summary" title="点击展开或收起并入的分支上下文">⎇ 已从 ${node.mergedFromIds.length} 个小段${modeText}</button>`,
      );
    }
  } else {
    badges.push('<span class="qf-badge branch-tag">小段</span>');
    if (node.anchorKeypoint) {
      badges.push(`<span class="qf-badge anchor-tag">考点：${escapeHtml(node.anchorKeypoint)}</span>`);
    }
    badges.push('<span class="qf-badge iso-tag">复用上文 · 不进主线</span>');
  }
  if (node.modelUsed) {
    badges.push(`<span class="qf-model-label">${escapeHtml(node.modelUsed)}</span>`);
  }

  const tools = [];
  if (node.status === 'streaming') {
    tools.push(
      `<button type="button" class="qf-ghost-sm" data-action="stop-node" style="color:var(--mcode-danger)">停止</button>`,
    );
  }
  if (node.kind === 'trunk' && directOrDeepBranches.length > 0) {
    const colLabel = node.collapsedBranches
      ? `展开 ${directOrDeepBranches.length} 个小段`
      : `折叠 ${directOrDeepBranches.length} 个小段`;
    tools.push(
      `<button type="button" class="qf-ghost-sm" data-action="toggle-collapse">${escapeHtml(colLabel)}</button>`,
    );
  }
  if (node.kind === 'branch' && node.status !== 'streaming') {
    tools.push(
      `<button type="button" class="qf-select-chip${isSelected ? ' is-on' : ''}" data-action="toggle-select-branch" aria-pressed="${isSelected ? 'true' : 'false'}">${isSelected ? '✓ 已圈入主线' : '○ 圈入主线'}</button>`,
    );
  }
  if (node.kind === 'branch' || isTailTrunk) {
    tools.push(
      `<button type="button" class="qf-ghost-sm" data-action="delete-node" aria-label="删除节点" title="删除此节点及其子分支">删除</button>`,
    );
  }
  if (node.answerRaw) {
    const isStarred = Boolean(node.starred);
    const hasNote = Boolean(node.userNote && String(node.userNote).trim());
    tools.unshift(
      `<button type="button" class="qf-ghost-sm qf-star-btn${isStarred ? ' is-on' : ''}" data-action="toggle-star" aria-pressed="${isStarred ? 'true' : 'false'}" title="${isStarred ? '取消星标收藏' : '星标收藏此节点（Ctrl+K 优先展示）'}">${isStarred ? '★' : '☆'}</button>`,
      `<button type="button" class="qf-ghost-sm" data-action="edit-note" title="${hasNote ? '编辑我的个人批注' : '给此卡片写下个人批注'}">${hasNote ? '批注●' : '批注'}</button>`,
      `<button type="button" class="qf-ghost-sm" data-action="copy-answer" title="复制本节回答（Markdown）">复制</button>`,
      `<button type="button" class="qf-ghost-sm" data-action="focus-read" title="沉浸式专注阅读本节">阅读</button>`,
    );
  }
  el.classList.toggle('is-starred', Boolean(node.starred));

  headEl.innerHTML = `<div class="qf-card-badges">${badges.join('')}</div><div class="qf-card-tools">${tools.join('')}</div>`;

  // 2. Question (+ optional Attachment chips)
  const qEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-question'));
  const nodeAtts = Array.isArray(node.attachments) ? node.attachments : [];
  if (nodeAtts.length > 0) {
    const chipsHtml = `<div class="qf-att-chips">${nodeAtts
      .map((a) => {
        const thumb =
          a.kind === 'image' && a.previewUrl
            ? `<img class="qf-att-thumb" src="${escapeHtml(a.previewUrl)}" alt="" loading="lazy" />`
            : `<span>${a.kind === 'image' ? '🖼' : '📄'}</span>`;
        return `<span class="qf-att-chip">${thumb}<span class="qf-att-name">${escapeHtml(a.name || '附件')}</span></span>`;
      })
      .join('')}</div>`;
    qEl.innerHTML = `${chipsHtml}<div>${escapeHtml(node.question || '')}</div>`;
  } else {
    qEl.textContent = node.question || '';
  }

  // 3. Optional Merged Summary Box on Trunk Cards
  const mergedBoxEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-merged-box'));
  if (
    node.kind === 'trunk' &&
    Array.isArray(node.mergedFromIds) &&
    node.mergedFromIds.length > 0 &&
    state.expandedMergeSummaries.has(node.id)
  ) {
    mergedBoxEl.hidden = false;
    const summaryContent = node.mergedSummary
      ? renderAnswerHtml(node.mergedSummary, { interactive: false })
      : `<p class="qf-md-p">已将 ${node.mergedFromIds.length} 个旁路追问小节点的完整问答拼接注入本轮主线上下文。</p>`;
    mergedBoxEl.className = 'qf-merged-summary-box';
    mergedBoxEl.innerHTML = `<div class="qf-merged-summary-title">并入本轮主线的分支认知摘要</div>${summaryContent}`;
  } else {
    mergedBoxEl.hidden = true;
  }

  // 4. Answer Markdown + `<kp>` chips + Intelligent UI hydration
  const ansEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-answer'));
  renderCardAnswerBody(ansEl, node);

  // 4.5. Personal Note (Marginalia) Slot
  const noteSlotEl = /** @type {HTMLElement | null} */ (el.querySelector('.qf-card-note-slot'));
  if (noteSlotEl && !noteSlotEl.querySelector('.qf-card-note-editor')) {
    const noteText = typeof node.userNote === 'string' ? node.userNote.trim() : '';
    if (noteText) {
      noteSlotEl.hidden = false;
      noteSlotEl.innerHTML = `<button type="button" class="qf-card-note-box" data-action="edit-note" title="点击编辑个人批注"><span class="qf-card-note-label">📝 我的批注</span><span>${escapeHtml(noteText)}</span></button>`;
    } else {
      noteSlotEl.hidden = true;
      noteSlotEl.innerHTML = '';
    }
  }

  // 5. Error / Permission / Retry Status Slot
  const statusEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-status-slot'));
  const statusBlocks = [];
  const perms = state.nodePermissions.get(node.id) || [];
  for (const p of perms) {
    statusBlocks.push(`
      <div class="qf-perm-banner">
        <div>模型请求调用宿主工具 <code>${escapeHtml(p.toolName)}</code>：${escapeHtml(p.reason || '是否允许？')}</div>
        <div class="qf-perm-actions">
          <button type="button" class="qf-secondary-btn" style="height:28px;font-size:12px" data-action="perm-deny" data-req-id="${escapeHtml(p.requestId)}" data-sess-id="${escapeHtml(p.sessionId)}">拒绝并纯文本讲解（推荐）</button>
          <button type="button" class="qf-primary-btn" style="height:28px;font-size:12px" data-action="perm-allow" data-req-id="${escapeHtml(p.requestId)}" data-sess-id="${escapeHtml(p.sessionId)}">允许一次</button>
        </div>
      </div>
    `);
  }
  if (node.status === 'error' || node.status === 'aborted') {
    statusBlocks.push(`
      <div class="qf-error-banner" role="alert">
        <span>${escapeHtml(node.errorText || '生成未完成')}</span>
        <button type="button" class="qf-secondary-btn" style="height:28px;font-size:12px" data-action="retry-node">重试</button>
      </div>
    `);
  }
  statusEl.innerHTML = statusBlocks.join('');

  // 6. Fork Micro-Question Input Bar (preserve active input focus if already mounted!)
  const forkEl = /** @type {HTMLElement} */ (el.querySelector('.qf-card-forkbar'));
  const draft = state.forkDrafts.get(node.id) || { anchorKeypoint: null, text: '' };
  const existingInput = /** @type {HTMLInputElement | null} */ (
    forkEl.querySelector('.qf-fork-input')
  );
  const currentAnchorAttr = forkEl.dataset.anchor || '';
  const targetAnchorAttr = draft.anchorKeypoint || '';

  if (!existingInput || currentAnchorAttr !== targetAnchorAttr) {
    forkEl.dataset.anchor = targetAnchorAttr;
    const anchorHtml = draft.anchorKeypoint
      ? `<div class="qf-fork-anchor-pill"><span>锚定考点：${escapeHtml(draft.anchorKeypoint)}</span><button type="button" class="qf-fork-anchor-clear" data-action="clear-fork-anchor" title="清除考点锚定">×</button></div>`
      : '';
    const placeholder =
      node.kind === 'trunk'
        ? '有看不懂的地方？输入小问题派生旁路小节点（不乱主线）…'
        : '沿着这个小节点继续深挖追问…';
    const btnText = '发送';

    forkEl.innerHTML = `
      ${anchorHtml}
      <div class="qf-fork-row">
        <input type="text" class="qf-fork-input" value="${escapeHtml(draft.text)}" placeholder="${escapeHtml(placeholder)}" aria-label="派生旁路追问输入框" />
        <button type="button" class="qf-fork-btn" data-action="submit-fork">${btnText}</button>
      </div>
    `;
  }

  // 7. Compact Right-Edge Mini Actions on Trunk Card (`收起/展开` + `追问`)
  const sideEl = /** @type {HTMLElement | null} */ (el.querySelector('.qf-card-side-actions'));
  if (sideEl) {
    if (node.kind === 'trunk') {
      const hasBranches = directOrDeepBranches.length > 0;
      const collapseLabel = node.collapsedBranches ? '展开' : '收起';
      sideEl.hidden = false;
      sideEl.innerHTML = `
        <button type="button" class="qf-card-side-btn" data-action="toggle-collapse"${hasBranches ? '' : ' disabled'} title="${hasBranches ? (node.collapsedBranches ? '展开本节追问小段' : '收起本节追问小段') : '暂无追问小段'}">${collapseLabel}</button>
        <button type="button" class="qf-card-side-btn is-fork" data-action="focus-fork" title="围绕本节发起旁路追问">追问</button>
      `;
    } else {
      sideEl.hidden = true;
      sideEl.innerHTML = '';
    }
  }
}

/**
 * Apply visual theme (`blueprint` / `marker`), interactive view mode (`canvas` / `radial` / `columns`),
 * and trunk direction (`vertical` / `horizontal`) to root dataset attributes and toggle buttons.
 */
function syncModeControls() {
  if (state.board) {
    state.theme = normalizeTheme(state.board.theme ?? state.theme);
    state.viewMode = normalizeViewMode(state.board.viewMode ?? state.viewMode);
    state.trunkDirection = normalizeTrunkDirection(state.board.trunkDirection ?? state.trunkDirection);
    if (typeof state.board.intelligentUi === 'boolean') {
      state.intelligentUi = state.board.intelligentUi;
    }
  }
  document.documentElement.dataset.skin = state.theme;
  document.documentElement.dataset.view = state.viewMode;

  const setBtn = (btn, on) => {
    if (!btn) return;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  setBtn(els.viewCanvas, state.viewMode === 'canvas');
  setBtn(els.viewRadial, state.viewMode === 'radial');

  // Keep Homepage Settings modal & Intelligent UI toggle in sync
  setBtn(els.settingsViewCanvas, state.viewMode === 'canvas');
  setBtn(els.settingsViewRadial, state.viewMode === 'radial');
  setBtn(els.settingsViewColumns, state.viewMode === 'columns');
  setBtn(els.settingsDirVertical, state.trunkDirection === 'vertical');
  setBtn(els.settingsDirHorizontal, state.trunkDirection === 'horizontal');
  setBtn(els.settingsSkinBlueprint, state.theme === 'blueprint');
  setBtn(els.settingsSkinMarker, state.theme === 'marker');

  els.btnToggleIntelligentUi.classList.toggle('is-on', state.intelligentUi);
  els.btnToggleIntelligentUi.setAttribute('aria-pressed', state.intelligentUi ? 'true' : 'false');
  els.btnToggleIntelligentUi.textContent = state.intelligentUi ? '✦ 智能 UI：开' : '✦ 智能 UI：关';
  els.settingsIuiToggle.setAttribute('aria-pressed', state.intelligentUi ? 'true' : 'false');
  els.settingsIuiToggle.textContent = state.intelligentUi ? '已开启（按需生成交互组件）' : '已关闭（纯文字 + 考点）';

  if (els.columnsShell) {
    els.columnsShell.hidden = state.viewMode !== 'columns';
  }
}

/* -------------------------------------------------------------------------- */
/* Compact Left Hover Rail, History Drawer, Settings & Attachments            */
/* -------------------------------------------------------------------------- */

function setHistoryDrawerOpen(open) {
  state.sidebarOpen = Boolean(open);
  els.sidebar.hidden = !state.sidebarOpen;
  els.sidebarBackdrop.hidden = !state.sidebarOpen;
}

function renderSettingsModalState() {
  syncModeControls();
  if (!isWebMode()) {
    els.settingsWebSection.hidden = true;
    return;
  }
  els.settingsWebSection.hidden = false;
  const activeSel = state.board?.models?.trunk || state.defaultModel || state.runtime.siteDefaultModel;
  const modelName = activeSel?.modelId || '默认模型';

  if (state.runtime.authenticated) {
    const q = state.runtime.quota || { used: 0, limit: 20, remaining: 20 };
    const td = state.runtime.tokendance;
    const customList = state.runtime.customProviders || [];

    els.settingsDefaultModelVal.textContent = `${modelName} · 免费额度剩余 ${q.remaining}/${q.limit} 次`;
    els.settingsTokenDanceVal.textContent = td?.connected
      ? `已接入 (${td.apiKeyMasked} · ${td.modelCount || 0} 个模型)`
      : '未接入 · 点击一键授权';
    els.settingsCustomApiVal.textContent =
      customList.length > 0
        ? `已配置 ${customList.length} 组：${customList.map((p) => p.displayName).slice(0, 2).join('、')}`
        : '未配置 · 点击添加';
    els.btnSettingsLogout.hidden = false;
  } else {
    els.settingsDefaultModelVal.textContent = `${modelName} · 登录后赠 ${state.runtime.freeQuotaLimit || 20} 次免费额度`;
    els.settingsTokenDanceVal.textContent = '未接入 · 点击登录并一键授权';
    els.settingsCustomApiVal.textContent = '未配置 · 点击登录并添加自定义 API';
    els.btnSettingsLogout.hidden = true;
  }
}

function openSettingsModal() {
  setHistoryDrawerOpen(false);
  renderSettingsModalState();
  els.settingsModal.hidden = false;
  els.settingsModal.setAttribute('aria-hidden', 'false');
}

function closeSettingsModal() {
  els.settingsModal.hidden = true;
  els.settingsModal.setAttribute('aria-hidden', 'true');
}

function openWidgetExpandModal(title, rawHtml) {
  els.widgetExpandTitle.textContent = title || '交互式可视化演示';
  els.widgetExpandMount.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', title || '交互式可视化演示');
  iframe.srcdoc = buildSandboxedWidgetSrcdoc({
    rawHtml,
    widgetId: `expand_${Date.now()}`,
    theme: state.theme,
  });
  els.widgetExpandMount.appendChild(iframe);
  els.widgetExpandModal.hidden = false;
  els.widgetExpandModal.setAttribute('aria-hidden', 'false');
}

function closeWidgetExpandModal() {
  els.widgetExpandModal.hidden = true;
  els.widgetExpandModal.setAttribute('aria-hidden', 'true');
  els.widgetExpandMount.innerHTML = '';
}

/* -------------------------------------------------------------------------- */
/* First-Visit Interactive Onboarding Spotlight Tour                          */
/* -------------------------------------------------------------------------- */

const onboarding = createOnboardingController({
  els,
  state,
  setHistoryDrawerOpen,
  closeSettingsModal,
});

function renderComposerAttachments() {
  if (state.pendingAttachments.length === 0) {
    els.trunkAttachmentsBar.hidden = true;
    els.trunkAttachmentsBar.innerHTML = '';
    return;
  }
  els.trunkAttachmentsBar.hidden = false;
  els.trunkAttachmentsBar.innerHTML = state.pendingAttachments
    .map((a) => {
      const thumb =
        a.kind === 'image' && a.previewUrl
          ? `<img class="qf-att-thumb" src="${escapeHtml(a.previewUrl)}" alt="" />`
          : `<span>${a.kind === 'image' ? '🖼' : '📄'}</span>`;
      const kb = a.sizeBytes >= 1024 * 1024
        ? `${(a.sizeBytes / (1024 * 1024)).toFixed(1)}MB`
        : `${Math.max(1, Math.round(a.sizeBytes / 1024))}KB`;
      return `<span class="qf-att-chip">${thumb}<span class="qf-att-name" title="${escapeHtml(a.name)}">${escapeHtml(a.name)} (${kb})</span><button type="button" class="qf-att-rm" data-rm-att="${escapeHtml(a.id)}" aria-label="移除附件">×</button></span>`;
    })
    .join('');
}

/** @param {File} file */
function readFileAsDataBase64(file) {
  return new Promise((resolveData, rejectData) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolveData(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => rejectData(new Error('读取本地文件失败'));
    reader.readAsDataURL(file);
  });
}

/** @param {FileList | File[]} files */
async function uploadComposerFiles(files) {
  const arr = Array.from(files || []);
  if (arr.length === 0) return;
  const remainingSlots = Math.max(0, 4 - state.pendingAttachments.length);
  if (remainingSlots === 0) {
    showToast('单轮对话最多附带 4 个附件');
    return;
  }
  const picked = arr.slice(0, remainingSlots);
  els.btnAttachFile.disabled = true;
  try {
    for (const file of picked) {
      const dataBase64 = await readFileAsDataBase64(file);
      const res = await apiFetch('/api/attachments', {
        method: 'POST',
        body: JSON.stringify({
          name: file.name || 'pasted-image.png',
          mimeType: file.type || '',
          dataBase64,
        }),
      });
      if (res.attachment) {
        state.pendingAttachments.push(res.attachment);
        renderComposerAttachments();
      }
    }
    showToast(`已添加 ${picked.length} 个附件`);
  } catch (err) {
    handleApiError(err, '上传附件失败');
  } finally {
    els.btnAttachFile.disabled = false;
    els.trunkFileInput.value = '';
  }
}

function renderColumnsView() {
  if (!state.board || state.viewMode !== 'columns' || !els.columnsShell) return;
  const nodes = state.board.nodes || [];
  const trunks = nodes.filter((n) => n.kind === 'trunk');
  if (!state.colActiveTrunkId || !trunks.some((t) => t.id === state.colActiveTrunkId)) {
    state.colActiveTrunkId = trunks[0]?.id ?? null;
  }
  const activeTrunk = trunks.find((t) => t.id === state.colActiveTrunkId) || null;
  const l1List = activeTrunk
    ? nodes.filter((n) => n.kind === 'branch' && n.parentId === activeTrunk.id)
    : [];
  if (!state.colActiveL1Id || !l1List.some((b) => b.id === state.colActiveL1Id)) {
    state.colActiveL1Id = l1List[0]?.id ?? null;
  }
  const activeL1 = l1List.find((b) => b.id === state.colActiveL1Id) || null;
  const l2List = activeL1
    ? nodes.filter((n) => n.kind === 'branch' && n.parentId === activeL1.id)
    : [];

  els.colTrunkCount.textContent = `${trunks.length} 章`;
  els.colL1Count.textContent = `${l1List.length} 条`;
  els.colL2Count.textContent = `${l2List.length} 条`;
  els.colL1Title.textContent = activeTrunk ? `第二栏 一级追问` : '第二栏 一级追问';
  els.colL2Title.textContent = activeL1 ? `第三栏 二级深挖` : '第三栏 二级深挖';

  const cardHtml = (n, isActive, idxLabel) => {
    const isSel = state.selectedBranchIds.has(n.id);
    const ans = renderAnswerHtml(n.answerRaw || '', { isStreaming: n.status === 'streaming' });
    const chkBtn =
      n.kind === 'branch'
        ? `<button type="button" class="qf-select-chip${isSel ? ' is-on' : ''}" data-col-toggle-sel="${escapeHtml(n.id)}">${isSel ? '✓ 已勾选' : '勾选合并'}</button>`
        : '';
    return `<article class="qf-dir-card${isActive ? ' is-active' : ''}${isSel ? ' is-checked' : ''}" data-col-id="${escapeHtml(n.id)}" data-col-kind="${n.kind}">
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#55607a">
        <span><b>${escapeHtml(idxLabel)}</b>${n.anchorKeypoint ? ` · 考点:${escapeHtml(n.anchorKeypoint)}` : ''}</span>
        ${chkBtn}
      </div>
      <h3 class="qf-dir-q">${escapeHtml(n.question || '')}</h3>
      <div class="qf-card-answer">${ans}</div>
      <div class="qf-dir-foot">
        <span>${n.kind === 'trunk' ? `下挂 ${nodes.filter((x) => x.kind === 'branch' && x.parentId === n.id).length} 条追问` : escapeHtml(n.modelUsed || '')}</span>
      </div>
    </article>`;
  };

  els.colTrunkList.innerHTML = trunks.length
    ? trunks.map((t, i) => cardHtml(t, t.id === state.colActiveTrunkId, `主线 ${String(i + 1).padStart(2, '0')}`)).join('')
    : '<div class="qf-dir-empty">暂无主线节点，请在底部输入框开启学习。</div>';
  els.colL1List.innerHTML = l1List.length
    ? l1List.map((b, i) => cardHtml(b, b.id === state.colActiveL1Id, `追问 ${i + 1}`)).join('')
    : '<div class="qf-dir-empty">当前主线暂无一级追问，可在拓扑或星图视图点击荧光考点派生。</div>';
  els.colL2List.innerHTML = l2List.length
    ? l2List.map((b, i) => cardHtml(b, false, `深挖 ${i + 1}`)).join('')
    : '<div class="qf-dir-empty">选中第二栏任一追问即可查看对应的二级深挖节点。</div>';
}

/**
 * Position every card, update the bottom Trunk Composer, and draw all SVG edges.
 */
function applyLayoutAndEdges() {
  if (!state.board) return;
  syncModeControls();
  if (state.viewMode === 'columns') {
    renderColumnsView();
    return;
  }

  const layout =
    state.viewMode === 'radial'
      ? computeRadialLayout(state.board.nodes || [], state.measuredHeights, state.trunkDirection)
      : computeBoardLayout(state.board.nodes || [], state.measuredHeights, state.trunkDirection);
  state.layout = layout;

  for (const [id, el] of cardElements) {
    const box = layout.boxes.get(id);
    if (!box || box.hidden) {
      el.hidden = true;
      continue;
    }
    el.hidden = false;
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
  }

  // Position Main Trunk Continuation Composer
  els.trunkComposer.style.left = `${layout.composerBox.x}px`;
  els.trunkComposer.style.top = `${layout.composerBox.y}px`;

  // Render SVG Rings (in Radial mode) + Spine, Fork, and Merge Curves
  const svgParts = [];
  if (state.viewMode === 'radial' && 'rings' in layout && Array.isArray(layout.rings)) {
    for (const ring of layout.rings) {
      svgParts.push(
        `<circle class="qf-radial-ring" cx="${ring.cx}" cy="${ring.cy}" r="${ring.r}"></circle>`,
      );
    }
  }
  for (const edge of layout.edges) {
    if (edge.kind === 'spine') {
      svgParts.push(`<path class="qf-edge-spine" d="${edge.path}"></path>`);
    } else if (edge.kind === 'fork') {
      svgParts.push(`<path class="qf-edge-fork-glow" d="${edge.path}"></path>`);
      svgParts.push(
        `<path class="qf-edge-fork" d="${edge.path}" marker-end="url(#arrowFork)"></path>`,
      );
    } else if (edge.kind === 'merge') {
      svgParts.push(`<path class="qf-edge-merge-glow" d="${edge.path}"></path>`);
      svgParts.push(
        `<path class="qf-edge-merge" d="${edge.path}" marker-end="url(#arrowMerge)"></path>`,
      );
    }
  }
  els.edgesGroup.innerHTML = svgParts.join('');
  scheduleMinimapRender();
}

/**
 * Full DOM reconciliation when switching boards, adding/deleting nodes, or toggling selections.
 */
function reconcileBoardDom() {
  if (!state.board) return;
  cachedBranchedKeypoints = null;
  pendingDeltaNodeIds.clear();
  const nodes = state.board.nodes || [];
  const validIds = new Set(nodes.map((n) => n.id));

  // Prune removed cards & stale selections
  for (const [id, el] of cardElements) {
    if (!validIds.has(id)) {
      cardResizeObserver.unobserve(el);
      el.remove();
      cardElements.delete(id);
      state.measuredHeights.delete(id);
    }
  }
  for (const selId of Array.from(state.selectedBranchIds)) {
    const n = nodes.find((x) => x.id === selId);
    if (!n || n.kind !== 'branch') {
      state.selectedBranchIds.delete(selId);
    }
  }

  // Render/update all cards
  for (const node of nodes) {
    updateCardElement(node);
  }

  // Topbar stats & title
  els.boardTitleText.textContent = state.board.title || '未命名画布';
  const trunks = nodes.filter((n) => n.kind === 'trunk');
  const branches = nodes.filter((n) => n.kind === 'branch');
  els.statTrunkCount.textContent = String(trunks.length);
  els.statBranchCount.textContent = String(branches.length);

  renderSidebarBoards();
  renderModelSelects();
  syncMergeUiAndComposer();
  applyLayoutAndEdges();
  renderKeypointDrawer();
}

/* -------------------------------------------------------------------------- */
/* Sidebar & Merge Dock UI Sync                                               */
/* -------------------------------------------------------------------------- */

function renderSidebarBoards() {
  const activeId = state.board?.id;
  const query = String(els.boardSearchInput?.value || '').trim().toLowerCase();
  if (els.btnClearBoardSearch) {
    els.btnClearBoardSearch.hidden = !query;
  }
  const filtered = query
    ? state.boards.filter((b) => String(b.title || '未命名画布').toLowerCase().includes(query))
    : state.boards;

  if (filtered.length === 0) {
    els.boardList.innerHTML = `<li class="qf-board-empty">${query ? '没有匹配的历史画布' : '暂无画布'}</li>`;
    return;
  }

  els.boardList.innerHTML = filtered
    .map((b) => {
      const isAct = b.id === activeId ? ' is-active' : '';
      return `
        <li class="qf-board-item${isAct}" data-board-id="${escapeHtml(b.id)}">
          <div class="qf-board-item-main">
            <div class="qf-board-item-title">${escapeHtml(b.title || '未命名画布')}</div>
            <div class="qf-board-item-meta">主线 ${b.trunkCount ?? 0} · 小段 ${b.branchCount ?? 0}</div>
          </div>
          <button type="button" class="qf-board-del-btn" data-del-board="${escapeHtml(b.id)}" aria-label="删除画布" title="删除此画布">×</button>
        </li>
      `;
    })
    .join('');
}

function syncMergeUiAndComposer() {
  if (!state.board) return;
  const nodes = state.board.nodes || [];
  const trunks = nodes.filter((n) => n.kind === 'trunk');
  const lastTrunk = trunks[trunks.length - 1] ?? null;
  const latestTrunkBranches = lastTrunk
    ? nodes.filter((n) => n.kind === 'branch' && n.trunkRootId === lastTrunk.id)
    : [];

  const selectedNodes = Array.from(state.selectedBranchIds)
    .map((id) => nodes.find((n) => n.id === id))
    .filter(Boolean);
  const count = selectedNodes.length;

  // Update selection highlight classes on existing cards without full re-render
  for (const [id, el] of cardElements) {
    if (el.classList.contains('branch')) {
      const on = state.selectedBranchIds.has(id);
      el.classList.toggle('is-selected', on);
      const chip = el.querySelector('[data-action="toggle-select-branch"]');
      if (chip) {
        chip.classList.toggle('is-on', on);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        chip.textContent = on ? '✓ 已圈入主线' : '○ 圈入主线';
      }
    }
  }

  // Merge mode pills
  els.btnMergeModeSquash.classList.toggle('is-on', state.mergeMode === 'squash');
  els.btnMergeModeSquash.setAttribute('aria-pressed', state.mergeMode === 'squash' ? 'true' : 'false');
  els.btnMergeModeRaw.classList.toggle('is-on', state.mergeMode === 'raw');
  els.btnMergeModeRaw.setAttribute('aria-pressed', state.mergeMode === 'raw' ? 'true' : 'false');

  // Quick "Select all branches of latest trunk" button
  els.btnSelectLatestBranches.hidden = latestTrunkBranches.length === 0 || count > 0;
  if (els.starterPromptPills) {
    els.starterPromptPills.hidden = nodes.length > 0;
  }
  if (els.zoomHud) {
    els.zoomHud.classList.toggle('is-above-dock', count > 0);
  }
  scheduleMinimapRender();
  if (latestTrunkBranches.length > 0) {
    els.btnSelectLatestBranches.textContent = `一键带上本节全部 ${latestTrunkBranches.length} 个追问`;
  }

  const chipsHtml = selectedNodes
    .map((n) => {
      const label = n.anchorKeypoint
        ? `考点:${n.anchorKeypoint}`
        : String(n.question || '').slice(0, 18);
      return `<span class="qf-merge-chip"><span class="qf-merge-chip-label">${escapeHtml(label)}</span><button type="button" class="qf-merge-chip-rm" data-rm-branch="${escapeHtml(n.id)}" aria-label="移除 ${escapeHtml(label)}">×</button></span>`;
    })
    .join('');

  if (count > 0) {
    els.mergeDock.hidden = false;
    els.mergeCountNum.textContent = String(count);
    els.mergeChipsList.innerHTML = chipsHtml;

    els.trunkComposer.hidden = trunks.length > 0;
    els.trunkComposer.classList.add('is-merge-ready');
    els.composerModeText.textContent = `合并推进主线（已带入 ${count} 个圈选追问小段 · ${state.mergeMode === 'squash' ? 'Squash 精简提炼' : '原文完整拼接'}）`;
    els.composerMergePreview.hidden = false;
    els.composerMergePreview.innerHTML = chipsHtml;
    els.btnSendTrunk.innerHTML = `<span>并回主线继续 (${count})</span>`;
  } else {
    els.mergeDock.hidden = true;
    els.trunkComposer.hidden = trunks.length > 0;
    els.trunkComposer.classList.remove('is-merge-ready');
    els.composerMergePreview.hidden = true;
    if (trunks.length === 0) {
      els.composerModeText.textContent = '开启主线第一个大节点（自动划出核心考点）';
      els.btnSendTrunk.innerHTML = '<span>开启主线对话</span>';
    } else {
      els.composerModeText.textContent = '继续构建主线大节点（纯净推进 · 自动忽略右侧未圈选小追问）';
      els.btnSendTrunk.innerHTML = '<span>继续主线节点</span>';
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Save & Share · Case Library (唯一分享码 = HMAC(账号, 任务 ID))              */
/* -------------------------------------------------------------------------- */

/** @param {string} text */
async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Legacy fallback for non-secure contexts inside the Host webview
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function currentShareLink() {
  const code = state.share?.share?.code;
  if (!code) return '';
  return `${location.origin}/s/${code}`;
}

function renderShareModal(result) {
  const share = result.share;
  state.share = result;
  els.shareState.textContent = result.reused ? '已发布 · 快照已刷新' : '已发布';
  els.shareCodeText.textContent = share.code;
  els.shareMeta.textContent = `主线 ${share.stats.trunks} · 小段 ${share.stats.branches} · 考点 ${share.stats.keypoints} · 浏览 ${share.views} · 导入 ${share.imports} · 发布者 ${share.publisher.handle}`;
  els.shareTags.innerHTML = (share.tags || [])
    .map((t) => `<span class="qf-share-tag">${escapeHtml(t)}</span>`)
    .join('');
}

async function publishShare() {
  if (!state.board) return;
  els.shareState.textContent = '保存中…';
  try {
    const res = await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}/share`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    renderShareModal(res);
    showToast(`已保存并分享 · ${res.share.code}`);
    void loadCases();
  } catch (err) {
    els.shareState.textContent = '分享失败';
    closeShareModal();
    handleApiError(err, '分享失败');
  }
}

async function loadCases() {
  try {
    const data = await apiFetch('/api/cases');
    state.cases = data.cases || [];
    renderCaseList();
  } catch {
    // Case library is a secondary surface: never block the canvas on it
  }
}

function renderCaseList() {
  els.caseCount.textContent = String(state.cases.length);
  if (state.cases.length === 0) {
    els.caseList.innerHTML =
      '<li class="qf-case-empty">还没有案例。编辑好画布后点右上角「分享」，会按账号 + 画布哈希出一个唯一分享码。</li>';
    return;
  }
  els.caseList.innerHTML = state.cases
    .map(
      (c) => `
      <li class="qf-case-item" data-case-code="${escapeHtml(c.code)}">
        <div class="qf-case-item-main">
          <div class="qf-case-item-title">${escapeHtml(c.title || '未命名案例')}</div>
          <div class="qf-case-item-meta">
            <span class="qf-case-code">${escapeHtml(c.code)}</span>
            <span>浏览 ${c.views} · 导入 ${c.imports}</span>
          </div>
        </div>
        <button type="button" class="qf-case-open" data-open-case="${escapeHtml(c.code)}" title="在新窗口打开案例页">打开</button>
      </li>
    `,
    )
    .join('');
}

function openShareModal() {
  if (!state.board) return;
  els.shareModal.hidden = false;
  els.shareModal.setAttribute('aria-hidden', 'false');
  els.shareCodeText.textContent = 'QF-••••-••••-••••';
  els.shareMeta.textContent = '正在保存并生成分享快照…';
  els.shareTags.innerHTML = '';
  void publishShare();
}

function closeShareModal() {
  els.shareModal.hidden = true;
  els.shareModal.setAttribute('aria-hidden', 'true');
}

/* -------------------------------------------------------------------------- */
/* Core User Actions: Ask Trunk, Fork Branch, Lasso Merge, Board Switch       */
/* -------------------------------------------------------------------------- */

/**
 * Submit a Main Trunk turn (either pure Fast-Forward or Lasso-Merged).
 * @param {string} questionText
 */
async function submitTrunkTurn(questionText) {
  if (!state.board) return;
  const question = questionText.trim();
  const attachmentIds = state.pendingAttachments.map((a) => a.id);
  if (!question && attachmentIds.length === 0) return;

  const mergedFromIds = Array.from(state.selectedBranchIds);
  const mergeMode = mergedFromIds.length > 0 ? state.mergeMode : null;

  els.btnSendTrunk.disabled = true;
  try {
    const res = await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}/ask`, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'trunk',
        question,
        mergedFromIds,
        mergeMode,
        intelligentUi: state.intelligentUi,
        attachmentIds,
      }),
    });
    state.board = res.board;
    state.boards = res.boards || state.boards;
    if (res.run?.runId && res.node?.id) {
      state.nodeRuns.set(res.node.id, res.run.runId);
    }
    state.selectedBranchIds.clear();
    state.pendingAttachments = [];
    renderComposerAttachments();
    els.trunkQuestionInput.value = '';
    els.mergeQuestionInput.value = '';
    reconcileBoardDom();

    // Smoothly frame the newly created Trunk node on the left spine
    const box = state.layout?.boxes.get(res.node.id);
    if (box) {
      panToWorldBox(box, true);
    }
  } catch (err) {
    handleApiError(err, '发送失败', () => void submitTrunkTurn(question));
  } finally {
    els.btnSendTrunk.disabled = false;
  }
}

/**
 * Submit an isolated Branch Micro-Node turn from `parentNodeId`.
 * @param {string} parentNodeId
 * @param {string | null} [overrideQuestion]
 */
async function submitBranchFork(parentNodeId, overrideQuestion = null) {
  if (!state.board) return;
  const cardEl = cardElements.get(parentNodeId);
  const inputEl = /** @type {HTMLInputElement | null} */ (
    cardEl?.querySelector('.qf-fork-input') || null
  );
  const draft = state.forkDrafts.get(parentNodeId) || { anchorKeypoint: null, text: '' };
  const question = (
    overrideQuestion !== null ? overrideQuestion : inputEl ? inputEl.value : draft.text
  ).trim();
  if (!question) {
    inputEl?.focus();
    return;
  }

  // If parent is a Trunk node with collapsed branches, expand them so user sees their new micro-node
  const parentNode = state.board.nodes.find((n) => n.id === parentNodeId);
  if (parentNode && parentNode.kind === 'trunk' && parentNode.collapsedBranches) {
    parentNode.collapsedBranches = false;
  }

  if (inputEl) inputEl.disabled = true;
  try {
    const res = await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}/ask`, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'branch',
        parentId: parentNodeId,
        anchorKeypoint: draft.anchorKeypoint,
        question,
        intelligentUi: state.intelligentUi,
      }),
    });
    state.forkDrafts.delete(parentNodeId);
    if (inputEl) inputEl.value = '';
    state.board = res.board;
    state.boards = res.boards || state.boards;
    if (res.run?.runId && res.node?.id) {
      state.nodeRuns.set(res.node.id, res.run.runId);
    }
    reconcileBoardDom();

    // Ensure the new branch card is comfortably visible in viewport
    const newBox = state.layout?.boxes.get(res.node.id);
    if (newBox) {
      ensureWorldBoxVisible(newBox);
    }
  } catch (err) {
    handleApiError(err, '创建追问小节点失败', () => void submitBranchFork(parentNodeId));
  } finally {
    if (inputEl) inputEl.disabled = false;
  }
}

function ensureWorldBoxVisible(box) {
  const rect = els.viewport.getBoundingClientRect();
  const vp = getViewport();
  const screenRight = box.x * vp.k + vp.x + box.width * vp.k;
  const screenBottom = box.y * vp.k + vp.y + box.height * vp.k;
  let moved = false;
  if (screenRight > rect.width - 28) {
    vp.x -= screenRight - (rect.width - 48);
    moved = true;
  }
  if (screenBottom > rect.height - 40) {
    vp.y -= screenBottom - (rect.height - 72);
    moved = true;
  }
  if (moved) {
    applyViewportTransform();
    scheduleViewportSave();
  }
}

async function switchBoard(boardId) {
  if (state.board?.id === boardId) return;
  try {
    const { board } = await apiFetch(`/api/boards/${encodeURIComponent(boardId)}?activate=1`);
    state.board = board;
    state.selectedBranchIds.clear();
    state.forkDrafts.clear();
    state.measuredHeights.clear();
    applyViewportTransform();
    reconcileBoardDom();
    connectSse(board.id);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '切换画布失败');
  }
}

/* -------------------------------------------------------------------------- */
/* Event Listeners: Cards, Keypoints, Canvas Pan/Zoom & Freehand Lasso        */
/* -------------------------------------------------------------------------- */

function bindEvents() {
  // Sidebar History Drawer Backdrop & Compact Left Hover Rail (`New`, `History`, `Settings`)
  els.sidebarBackdrop.addEventListener('click', () => setHistoryDrawerOpen(false));
  els.btnCloseSidebarDrawer.addEventListener('click', () => setHistoryDrawerOpen(false));

  const createNewBlankBoard = async () => {
    setHistoryDrawerOpen(false);
    try {
      const res = await apiFetch('/api/boards', {
        method: 'POST',
        body: JSON.stringify({
          title: '新建学习画布',
          trunkModel: state.board?.models?.trunk ?? null,
          branchModel: state.board?.models?.branch ?? null,
        }),
      });
      state.boards = res.boards;
      state.board = res.board;
      state.selectedBranchIds.clear();
      state.forkDrafts.clear();
      state.pendingAttachments = [];
      renderComposerAttachments();
      state.measuredHeights.clear();
      applyViewportTransform();
      reconcileBoardDom();
      connectSse(res.board.id);
      els.trunkQuestionInput.focus();
    } catch (err) {
      handleApiError(err, '新建画布失败');
    }
  };

  els.btnRailNew.addEventListener('click', () => void createNewBlankBoard());
  els.btnRailHistory.addEventListener('click', () => {
    setHistoryDrawerOpen(!state.sidebarOpen);
  });
  els.btnRailSettings.addEventListener('click', () => {
    openSettingsModal();
  });

  // View Mode (`canvas` / `radial` / `columns`), Orientation (`vertical` / `horizontal`), Theme (`blueprint` / `marker`)
  const persistBoardPrefs = (patch) => {
    if (!state.board) return;
    Object.assign(state.board, patch);
    fetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {});
  };

  const VIEW_LABELS = { canvas: '拓扑', radial: '星图', columns: '多栏' };
  const DIR_LABELS = { vertical: '竖排', horizontal: '横排' };

  const setViewMode = (mode, { allowUndo = false } = {}) => {
    const nextMode = normalizeViewMode(mode);
    const prevMode = state.viewMode;
    state.viewMode = nextMode;
    persistBoardPrefs({ viewMode: state.viewMode });
    if (state.viewMode === 'radial') {
      const vp = getViewport();
      vp.x = Math.round(els.viewport.clientWidth * 0.42 - 310 * 0.78);
      vp.y = 64;
      vp.k = 0.78;
      applyViewportTransform();
    }
    applyLayoutAndEdges();
    if (allowUndo && prevMode !== nextMode) {
      showUndoToast(`切换成功：交互视图已切为「${VIEW_LABELS[nextMode] || nextMode}」`, () => {
        setViewMode(prevMode, { allowUndo: false });
        showToast(`已撤回，恢复为「${VIEW_LABELS[prevMode] || prevMode}」视图`);
      });
    } else if (state.viewMode === 'radial' && !allowUndo) {
      showToast('星图模式：新追问始终在最右侧，旧追问自动向左推移');
    }
  };
  els.viewCanvas.addEventListener('click', () => setViewMode('canvas', { allowUndo: true }));
  els.viewRadial.addEventListener('click', () => setViewMode('radial', { allowUndo: true }));

  const setTrunkDirection = (dir, { allowUndo = false } = {}) => {
    const nextDir = normalizeTrunkDirection(dir);
    const prevDir = state.trunkDirection;
    state.trunkDirection = nextDir;
    persistBoardPrefs({ trunkDirection: state.trunkDirection });
    applyLayoutAndEdges();
    if (allowUndo && prevDir !== nextDir) {
      showUndoToast(`切换成功：主线方向已切为「${DIR_LABELS[nextDir] || nextDir}」`, () => {
        setTrunkDirection(prevDir, { allowUndo: false });
        showToast(`已撤回，恢复为「${DIR_LABELS[prevDir] || prevDir}」`);
      });
    }
  };

  els.btnUndoToast.addEventListener('click', () => {
    const fn = state.undoAction;
    hideUndoToast();
    if (fn) fn();
  });
  els.btnCloseUndoToast.addEventListener('click', hideUndoToast);

  const setSkin = (skin) => {
    state.theme = normalizeTheme(skin);
    persistBoardPrefs({ theme: state.theme });
    syncModeControls();
    reconcileBoardDom();
  };

  const toggleIntelligentUi = () => {
    state.intelligentUi = !state.intelligentUi;
    persistBoardPrefs({ intelligentUi: state.intelligentUi });
    syncModeControls();
    showToast(
      state.intelligentUi
        ? '已开启 Intelligent UI：模型将按需生成交互组件与可视化演示'
        : '已切换为纯文字 + 考点模式',
    );
  };
  els.btnToggleIntelligentUi.addEventListener('click', toggleIntelligentUi);

  // Homepage Settings Modal Bindings
  els.btnCloseSettings.addEventListener('click', closeSettingsModal);
  els.settingsModal.addEventListener('click', (e) => {
    if (e.target === els.settingsModal) closeSettingsModal();
  });
  els.settingsViewCanvas.addEventListener('click', () => setViewMode('canvas', { allowUndo: true }));
  els.settingsViewRadial.addEventListener('click', () => setViewMode('radial', { allowUndo: true }));
  els.settingsViewColumns.addEventListener('click', () => setViewMode('columns', { allowUndo: true }));
  els.settingsDirVertical.addEventListener('click', () => setTrunkDirection('vertical', { allowUndo: true }));
  els.settingsDirHorizontal.addEventListener('click', () => setTrunkDirection('horizontal', { allowUndo: true }));
  els.settingsSkinBlueprint.addEventListener('click', () => setSkin('blueprint'));
  els.settingsSkinMarker.addEventListener('click', () => setSkin('marker'));
  els.settingsIuiToggle.addEventListener('click', toggleIntelligentUi);

  const openModelChannelFromSettings = ({ focusCustom = false } = {}) => {
    closeSettingsModal();
    if (state.runtime.authenticated) {
      openApiConfigModal({ focusCustom });
    } else {
      state.pendingAfterAuth = () => openApiConfigModal({ focusCustom });
      openAuthModal('login');
    }
  };
  els.btnSettingsRowDefault.addEventListener('click', () => openModelChannelFromSettings());
  els.btnSettingsRowTokenDance.addEventListener('click', () => openModelChannelFromSettings());
  els.btnSettingsRowCustomApi.addEventListener('click', () =>
    openModelChannelFromSettings({ focusCustom: true }),
  );
  els.btnSettingsLogout.addEventListener('click', async () => {
    closeSettingsModal();
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
      await reloadFullWorkspaceAfterAuth();
      showToast('已退出登录');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '退出失败');
    }
  });

  // Widget Fullscreen Expand Modal
  els.btnCloseWidgetExpand.addEventListener('click', closeWidgetExpandModal);
  els.widgetExpandModal.addEventListener('click', (e) => {
    if (e.target === els.widgetExpandModal) closeWidgetExpandModal();
  });

  // First-Visit Onboarding Tour Controls & Replay
  onboarding.bindEvents();

  // Attachment Upload: File Picker, Paste Image & Drag-and-Drop on Composer
  els.btnAttachFile.addEventListener('click', () => els.trunkFileInput.click());
  els.trunkFileInput.addEventListener('change', () => {
    if (els.trunkFileInput.files?.length) {
      void uploadComposerFiles(els.trunkFileInput.files);
    }
  });
  els.trunkAttachmentsBar.addEventListener('click', (e) => {
    const rmBtn = /** @type {HTMLElement} */ (e.target).closest('[data-rm-att]');
    const attId = rmBtn?.getAttribute('data-rm-att');
    if (attId) {
      state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== attId);
      renderComposerAttachments();
    }
  });
  els.trunkQuestionInput.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    /** @type {File[]} */
    const files = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void uploadComposerFiles(files);
    }
  });
  els.trunkComposer.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      els.trunkComposer.classList.add('is-dragover');
    }
  });
  els.trunkComposer.addEventListener('dragleave', () => {
    els.trunkComposer.classList.remove('is-dragover');
  });
  els.trunkComposer.addEventListener('drop', (e) => {
    els.trunkComposer.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      void uploadComposerFiles(e.dataTransfer.files);
    }
  });

  // Miller Columns delegated click handling
  els.columnsShell.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const selBtn = target.closest('[data-col-toggle-sel]');
    if (selBtn) {
      e.stopPropagation();
      const id = selBtn.getAttribute('data-col-toggle-sel');
      if (id) {
        if (state.selectedBranchIds.has(id)) state.selectedBranchIds.delete(id);
        else state.selectedBranchIds.add(id);
        syncMergeUiAndComposer();
        renderColumnsView();
      }
      return;
    }
    const card = target.closest('[data-col-id]');
    if (!card) return;
    const id = card.getAttribute('data-col-id');
    const kind = card.getAttribute('data-col-kind');
    if (kind === 'trunk') {
      state.colActiveTrunkId = id;
      state.colActiveL1Id = null;
      renderColumnsView();
    } else if (kind === 'branch' && card.closest('#colL1List')) {
      state.colActiveL1Id = id;
      renderColumnsView();
    }
  });

  // Focus Trunk Control (zoom remains available via Ctrl/Cmd + Wheel)
  els.btnFocusTrunk.addEventListener('click', () => {
    const vp = getViewport();
    vp.x = 72;
    vp.y = 56;
    vp.k = 1;
    applyViewportTransform();
    scheduleViewportSave();
  });

  // Unified Model Selector (Trunk & Branch share the same selected model)
  const persistModelChoice = async () => {
    if (!state.board) return;
    const trunk = decodeModelKey(els.selectTrunkModel.value);
    state.board.models = { trunk, branch: null };
    try {
      await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ models: { trunk, branch: null } }),
      });
      renderWebRuntimeControls();
      showToast('已更新当前画布模型配置');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存模型失败');
    }
  };
  els.selectTrunkModel.addEventListener('change', persistModelChoice);

  // Create / Switch / Delete / Rename Boards
  els.btnNewBoard.addEventListener('click', () => void createNewBlankBoard());

  els.btnNewStarterBoard.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/boards', {
        method: 'POST',
        body: JSON.stringify({ template: 'starter' }),
      });
      state.boards = res.boards;
      state.board = res.board;
      state.selectedBranchIds.clear();
      state.measuredHeights.clear();
      applyViewportTransform();
      reconcileBoardDom();
      connectSse(res.board.id);
      showToast('已创建示例分支画布，可试着点荧光考点或按住 Shift 画圈合并！');
    } catch (err) {
      handleApiError(err, '创建示例失败');
    }
  });

  els.boardList.addEventListener('click', async (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const delBtn = target.closest('[data-del-board]');
    if (delBtn) {
      e.stopPropagation();
      const delId = delBtn.getAttribute('data-del-board');
      if (!delId) return;
      try {
        const res = await apiFetch(`/api/boards/${encodeURIComponent(delId)}`, {
          method: 'DELETE',
        });
        state.boards = res.boards;
        state.board = res.activeBoard;
        state.selectedBranchIds.clear();
        state.measuredHeights.clear();
        applyViewportTransform();
        reconcileBoardDom();
        if (state.board) connectSse(state.board.id);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '删除画布失败');
      }
      return;
    }

    const item = target.closest('[data-board-id]');
    const bid = item?.getAttribute('data-board-id');
    if (bid) {
      setHistoryDrawerOpen(false);
      void switchBoard(bid);
    }
  });

  // Inline Board Title Rename (click title directly to edit; Enter/blur saves, Esc cancels)
  const cancelInlineRename = () => {
    els.boardTitleInput.hidden = true;
    els.boardTitleText.hidden = false;
  };
  const startInlineRename = () => {
    if (!state.board) return;
    els.boardTitleInput.value = state.board.title || '';
    els.boardTitleText.hidden = true;
    els.boardTitleInput.hidden = false;
    els.boardTitleInput.focus();
    els.boardTitleInput.select();
  };
  const commitInlineRename = async () => {
    if (els.boardTitleInput.hidden) return;
    const nextTitle = els.boardTitleInput.value.trim();
    cancelInlineRename();
    if (!state.board || !nextTitle || nextTitle === state.board.title) return;
    try {
      const res = await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: nextTitle }),
      });
      state.board = res.board;
      state.boards = res.boards;
      els.boardTitleText.textContent = res.board.title;
      renderSidebarBoards();
      if (state.share) void publishShare();
      void loadCases();
    } catch (err) {
      handleApiError(err, '重命名失败');
    }
  };
  els.boardTitleText.addEventListener('click', startInlineRename);
  els.boardTitleText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      startInlineRename();
    }
  });
  els.boardTitleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void commitInlineRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelInlineRename();
    }
  });
  els.boardTitleInput.addEventListener('blur', () => {
    void commitInlineRename();
  });

  // Save & Share (保存并分享) — 分享码由账号 + 画布 ID 派生，重复分享幂等
  const copyShareCode = async () => {
    const code = state.share?.share?.code;
    if (!code) return showToast('还没有生成分享码，请先保存分享');
    const ok = await copyToClipboard(code);
    showToast(ok ? `已复制分享码 ${code}` : '复制失败，请手动选中分享码');
  };
  const copyShareLink = async () => {
    const link = currentShareLink();
    if (!link) return showToast('还没有生成分享链接，请先保存分享');
    const ok = await copyToClipboard(link);
    showToast(ok ? '已复制案例链接' : '复制失败，请手动复制地址');
  };
  const copyShareMarkdown = async () => {
    const share = state.share?.share;
    const link = currentShareLink();
    if (!share || !link) return showToast('还没有生成分享内容，请先保存分享');
    const md = `**[案例] ${share.title}** — ${share.summary}\n\n分享码：\`${share.code}\` · ${link}`;
    const ok = await copyToClipboard(md);
    showToast(ok ? '已复制 Markdown 摘要' : '复制失败');
  };

  els.btnShareBoard.addEventListener('click', openShareModal);
  els.btnCloseShare.addEventListener('click', closeShareModal);
  els.shareModal.addEventListener('click', (e) => {
    if (e.target === els.shareModal) closeShareModal();
  });
  els.shareCodeText.addEventListener('click', () => void copyShareCode());
  els.btnCopyShareCode.addEventListener('click', () => void copyShareCode());
  els.btnCopyShareLink.addEventListener('click', () => void copyShareLink());
  els.btnCopyShareMarkdown.addEventListener('click', () => void copyShareMarkdown());
  els.btnOpenSharePage.addEventListener('click', () => {
    const link = currentShareLink();
    if (!link) return showToast('还没有生成案例页，请先保存分享');
    window.open(link, '_blank');
  });
  els.btnRepublishShare.addEventListener('click', () => void publishShare());
  els.btnUnshare.addEventListener('click', async () => {
    const code = state.share?.share?.code;
    if (!code) return showToast('当前画布还没有分享');
    try {
      await apiFetch(`/api/shares/${encodeURIComponent(code)}`, { method: 'DELETE' });
      state.share = null;
      els.shareState.textContent = '已取消分享';
      els.shareCodeText.textContent = 'QF-••••-••••-••••';
      els.shareMeta.textContent = '该分享码已失效，重新分享仍会得到同一个码';
      els.shareTags.innerHTML = '';
      showToast('已取消分享');
      void loadCases();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '取消分享失败');
    }
  });

  els.caseList.addEventListener('click', (e) => {
    if (!(e.target instanceof HTMLElement)) return;
    const openBtn = e.target.closest('[data-open-case]');
    const openCode = openBtn?.getAttribute('data-open-case');
    if (openCode) {
      window.open(`${location.origin}/s/${openCode}`, '_blank');
      return;
    }
    const item = e.target.closest('[data-case-code]');
    const code = item?.getAttribute('data-case-code');
    if (!code) return;
    const found = state.cases.find((c) => c.code === code);
    if (found?.boardId && state.boards.some((b) => b.id === found.boardId)) {
      void switchBoard(found.boardId);
    }
  });

  // Trunk Continuation Form & Floating Merge Dock Form (kept in sync)
  els.trunkQuestionInput.addEventListener('input', () => {
    if (state.selectedBranchIds.size > 0) {
      els.mergeQuestionInput.value = els.trunkQuestionInput.value;
    }
  });
  els.mergeQuestionInput.addEventListener('input', () => {
    els.trunkQuestionInput.value = els.mergeQuestionInput.value;
  });

  els.trunkQuestionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submitTrunkTurn(els.trunkQuestionInput.value);
    }
  });
  els.trunkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void submitTrunkTurn(els.trunkQuestionInput.value);
  });
  els.mergeDockForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void submitTrunkTurn(els.mergeQuestionInput.value);
  });

  // Merge Mode & Chip Removal
  els.btnMergeModeSquash.addEventListener('click', () => {
    state.mergeMode = 'squash';
    syncMergeUiAndComposer();
  });
  els.btnMergeModeRaw.addEventListener('click', () => {
    state.mergeMode = 'raw';
    syncMergeUiAndComposer();
  });
  els.btnClearSelection.addEventListener('click', () => {
    state.selectedBranchIds.clear();
    syncMergeUiAndComposer();
  });

  const handleChipRemove = (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('[data-rm-branch]');
    const bid = btn?.getAttribute('data-rm-branch');
    if (bid) {
      state.selectedBranchIds.delete(bid);
      syncMergeUiAndComposer();
    }
  };
  els.mergeChipsList.addEventListener('click', handleChipRemove);
  els.composerMergePreview.addEventListener('click', handleChipRemove);

  els.btnSelectLatestBranches.addEventListener('click', () => {
    if (!state.board) return;
    const trunks = state.board.nodes.filter((n) => n.kind === 'trunk');
    const last = trunks[trunks.length - 1];
    if (!last) return;
    for (const n of state.board.nodes) {
      if (n.kind === 'branch' && n.trunkRootId === last.id) {
        state.selectedBranchIds.add(n.id);
      }
    }
    syncMergeUiAndComposer();
    els.mergeQuestionInput.focus();
  });

  // Delegated Card Interactions (Keypoint `<kp>` clicks, Fork submit, Collapse, Retry, Stop, Delete, Permissions)
  els.nodesLayer.addEventListener('input', (e) => {
    const input = /** @type {HTMLElement} */ (e.target);
    if (!input.classList.contains('qf-fork-input')) return;
    const card = /** @type {HTMLElement | null} */ (input.closest('.qf-card'));
    const nid = card?.dataset.nodeId;
    if (!nid) return;
    const prev = state.forkDrafts.get(nid) || { anchorKeypoint: null, text: '' };
    state.forkDrafts.set(nid, {
      ...prev,
      text: /** @type {HTMLInputElement} */ (input).value,
    });
  });

  els.nodesLayer.addEventListener('keydown', (e) => {
    const input = /** @type {HTMLElement} */ (e.target);
    if (input.classList.contains('qf-fork-input') && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      const card = /** @type {HTMLElement | null} */ (input.closest('.qf-card'));
      if (card?.dataset.nodeId) {
        void submitBranchFork(card.dataset.nodeId);
      }
    }
  });

  els.nodesLayer.addEventListener('click', async (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const card = /** @type {HTMLElement | null} */ (target.closest('.qf-card'));
    const nodeId = card?.dataset.nodeId;
    if (!nodeId || !state.board) return;
    const node = state.board.nodes.find((n) => n.id === nodeId);
    if (!node) return;

    // 1. Clicked a highlighted Keypoint `<kp>` chip!
    const kpBtn = target.closest('.qf-kp');
    if (kpBtn) {
      const kp = kpBtn.getAttribute('data-kp') || '';
      if (!kp) return;
      state.forkDrafts.set(nodeId, {
        anchorKeypoint: kp,
        text: `请结合上文详细解释一下「${kp}」`,
      });
      // Force forkbar refresh with new anchor
      const forkEl = /** @type {HTMLElement | null} */ (card.querySelector('.qf-card-forkbar'));
      if (forkEl) forkEl.dataset.anchor = '__refresh__';
      updateCardElement(node);
      const inputEl = /** @type {HTMLInputElement | null} */ (card.querySelector('.qf-fork-input'));
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
      return;
    }

    // 2. Shift + Click anywhere on a Branch card toggles selection
    if (e.shiftKey && node.kind === 'branch' && !target.closest('button, input, textarea, a')) {
      if (state.selectedBranchIds.has(nodeId)) state.selectedBranchIds.delete(nodeId);
      else state.selectedBranchIds.add(nodeId);
      syncMergeUiAndComposer();
      return;
    }

    // 3. Action buttons
    const actionBtn = target.closest('[data-action]');
    const action = actionBtn?.getAttribute('data-action');
    if (!action) return;

    if (action === 'clear-fork-anchor') {
      const cur = state.forkDrafts.get(nodeId);
      state.forkDrafts.set(nodeId, { anchorKeypoint: null, text: cur?.text || '' });
      updateCardElement(node);
      return;
    }

    if (action === 'submit-fork') {
      // On the tail trunk card without an explicit keypoint/branch anchor, continue the main trunk directly
      const trunks = state.board.nodes.filter((n) => n.kind === 'trunk');
      const isTailTrunk = node.kind === 'trunk' && trunks[trunks.length - 1]?.id === node.id;
      const draft = state.forkDrafts.get(nodeId) || { anchorKeypoint: null, text: '' };
      if (isTailTrunk && !draft.anchorKeypoint && !card.dataset.forceBranchMode) {
        const inputEl = /** @type {HTMLInputElement | null} */ (card.querySelector('.qf-fork-input'));
        const q = (inputEl ? inputEl.value : draft.text).trim();
        if (q) {
          if (inputEl) inputEl.value = '';
          state.forkDrafts.delete(nodeId);
          await submitTrunkTurn(q);
          return;
        }
      }
      delete card.dataset.forceBranchMode;
      await submitBranchFork(nodeId);
      return;
    }

    if (action === 'edit-note') {
      const noteSlotEl = /** @type {HTMLElement | null} */ (card.querySelector('.qf-card-note-slot'));
      if (!noteSlotEl) return;
      if (noteSlotEl.querySelector('.qf-card-note-editor')) {
        const ta = /** @type {HTMLTextAreaElement | null} */ (noteSlotEl.querySelector('.qf-card-note-textarea'));
        ta?.focus();
        return;
      }
      noteSlotEl.hidden = false;
      noteSlotEl.innerHTML = `
        <div class="qf-card-note-editor">
          <textarea class="qf-card-note-textarea" placeholder="写下你对这一节的理解、总结或待查事项…（Ctrl+Enter 保存）">${escapeHtml(node.userNote || '')}</textarea>
          <div class="qf-card-note-actions">
            <button type="button" class="qf-ghost-sm" data-note-cmd="cancel">取消</button>
            <button type="button" class="qf-primary-btn" style="height:26px;font-size:12px;padding:0 10px" data-note-cmd="save">保存批注</button>
          </div>
        </div>
      `;
      const editorEl = /** @type {HTMLElement} */ (noteSlotEl.querySelector('.qf-card-note-editor'));
      const ta = /** @type {HTMLTextAreaElement} */ (noteSlotEl.querySelector('.qf-card-note-textarea'));
      editorEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());

      const finishNote = async (shouldSave) => {
        if (shouldSave) {
          node.userNote = ta.value.trim().slice(0, 2000);
          apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ nodeUpdates: [{ id: nodeId, userNote: node.userNote }] }),
          }).catch(() => {});
        }
        editorEl.remove();
        updateCardElement(node);
      };

      editorEl.addEventListener('click', (ev) => {
        const cmdBtn = ev.target instanceof Element ? ev.target.closest('[data-note-cmd]') : null;
        if (!cmdBtn) return;
        ev.stopPropagation();
        void finishNote(cmdBtn.getAttribute('data-note-cmd') === 'save');
      });
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          void finishNote(false);
        } else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          ev.stopPropagation();
          void finishNote(true);
        }
      });
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return;
    }

    if (action === 'toggle-star') {
      node.starred = !node.starred;
      updateCardElement(node);
      apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          nodeUpdates: [{ id: nodeId, starred: node.starred }],
        }),
      }).catch(() => {});
      return;
    }

    if (action === 'copy-answer') {
      const cleanMd = cleanAnswerForMarkdown(node.answerRaw || '');
      if (!cleanMd) return;
      let copied = false;
      try {
        await navigator.clipboard.writeText(cleanMd);
        copied = true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = cleanMd;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch {}
        ta.remove();
      }
      if (copied) {
        actionBtn.textContent = '✓ 已复制';
        actionBtn.classList.add('is-copied');
        setTimeout(() => {
          actionBtn.textContent = '复制';
          actionBtn.classList.remove('is-copied');
        }, 1800);
      } else {
        showToast('复制失败，请手动复制');
      }
      return;
    }

    if (action === 'focus-read') {
      openFocusReader(nodeId);
      return;
    }

    if (action === 'toggle-code-wrap') {
      const codeBlock = actionBtn.closest('.qf-code-block');
      if (codeBlock) {
        const wrapped = codeBlock.classList.toggle('is-wrap');
        actionBtn.classList.toggle('is-active', wrapped);
      }
      return;
    }

    if (action === 'copy-code') {
      const codeEl = actionBtn.closest('.qf-code-block')?.querySelector('pre > code');
      const codeText = codeEl?.textContent || '';
      if (!codeText) return;
      let copied = false;
      try {
        await navigator.clipboard.writeText(codeText);
        copied = true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = codeText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch {}
        ta.remove();
      }
      if (copied) {
        actionBtn.textContent = '✓ 已复制';
        actionBtn.classList.add('is-copied');
        setTimeout(() => {
          actionBtn.textContent = '复制';
          actionBtn.classList.remove('is-copied');
        }, 1800);
      } else {
        showToast('复制失败，请手动选中代码复制');
      }
      return;
    }

    if (action === 'focus-fork') {
      const sideEl = /** @type {HTMLElement | null} */ (card.querySelector('.qf-card-side-actions'));
      if (!sideEl) return;
      const existingPop = sideEl.querySelector('.qf-side-fork-popover');
      if (existingPop) {
        existingPop.remove();
        return;
      }
      document.querySelectorAll('.qf-side-fork-popover').forEach((el) => el.remove());

      const pop = document.createElement('div');
      pop.className = 'qf-side-fork-popover';
      pop.innerHTML = `<input type="text" class="qf-side-fork-input" placeholder="输入追问问题，按 Enter 发送…" aria-label="旁路追问输入框" />`;
      const popInput = /** @type {HTMLInputElement} */ (pop.querySelector('.qf-side-fork-input'));

      pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      pop.addEventListener('click', (ev) => ev.stopPropagation());
      popInput.addEventListener('keydown', async (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          pop.remove();
          return;
        }
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          const q = popInput.value.trim();
          if (!q) return;
          popInput.disabled = true;
          pop.remove();
          await submitBranchFork(nodeId, q);
        }
      });

      const onOutside = (ev) => {
        if (!pop.isConnected) {
          document.removeEventListener('pointerdown', onOutside, true);
          return;
        }
        const target = /** @type {Node | null} */ (ev.target);
        if (target && (pop.contains(target) || sideEl.contains(target))) return;
        pop.remove();
        document.removeEventListener('pointerdown', onOutside, true);
      };
      document.addEventListener('pointerdown', onOutside, true);

      sideEl.appendChild(pop);
      popInput.focus();
      return;
    }

    if (action === 'toggle-select-branch') {
      if (state.selectedBranchIds.has(nodeId)) state.selectedBranchIds.delete(nodeId);
      else state.selectedBranchIds.add(nodeId);
      syncMergeUiAndComposer();
      return;
    }

    if (action === 'toggle-collapse') {
      node.collapsedBranches = !node.collapsedBranches;
      reconcileBoardDom();
      await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          nodeUpdates: [{ id: nodeId, collapsedBranches: node.collapsedBranches }],
        }),
      }).catch(() => {});
      return;
    }

    if (action === 'toggle-merge-summary') {
      if (state.expandedMergeSummaries.has(nodeId)) state.expandedMergeSummaries.delete(nodeId);
      else state.expandedMergeSummaries.add(nodeId);
      updateCardElement(node);
      return;
    }

    if (action === 'stop-node') {
      const runId = state.nodeRuns.get(nodeId);
      if (runId) {
        await apiFetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' }).catch(
          () => {},
        );
      }
      return;
    }

    if (action === 'retry-node') {
      try {
        const res = await apiFetch(`/api/boards/${encodeURIComponent(state.board.id)}/ask`, {
          method: 'POST',
          body: JSON.stringify({ retryNodeId: nodeId }),
        });
        state.board = res.board;
        if (res.run?.runId) state.nodeRuns.set(nodeId, res.run.runId);
        reconcileBoardDom();
      } catch (err) {
        handleApiError(err, '重试失败');
      }
      return;
    }

    if (action === 'delete-node') {
      try {
        const res = await apiFetch(
          `/api/boards/${encodeURIComponent(state.board.id)}/nodes/${encodeURIComponent(nodeId)}`,
          { method: 'DELETE' },
        );
        state.board = res.board;
        state.boards = res.boards;
        reconcileBoardDom();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '删除节点失败');
      }
      return;
    }

    if (action === 'perm-deny' || action === 'perm-allow') {
      const runId = state.nodeRuns.get(nodeId);
      const requestId = actionBtn?.getAttribute('data-req-id') || '';
      const sessionId = actionBtn?.getAttribute('data-sess-id') || '';
      if (!runId || !requestId || !sessionId) return;
      try {
        await apiFetch(`/api/runs/${encodeURIComponent(runId)}/permission`, {
          method: 'POST',
          body: JSON.stringify({
            sessionId,
            requestId,
            decision: action === 'perm-allow' ? 'allowOnce' : 'deny',
          }),
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : '权限响应失败');
      }
    }
  });

  // Canvas Wheel Pan / Zoom + Freehand Polygon Lasso & Drag Pan
  els.viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const rect = els.viewport.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0022);
        zoomAroundScreenPoint(getViewport().k * factor, sx, sy);
      } else {
        const vp = getViewport();
        vp.x -= e.deltaX;
        vp.y -= e.deltaY;
        applyViewportTransform();
        scheduleViewportSave();
      }
    },
    { passive: false },
  );

  // Spacebar hand-pan shortcut, Rail Alt shortcuts (`Alt+N` / `Alt+H` / `Alt+,`) & Escape handling
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !isEditableElement(e.target)) {
      state.spacePressed = true;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const keyLower = e.key.toLowerCase();
      if (keyLower === 'n') {
        e.preventDefault();
        void createNewBlankBoard();
        return;
      }
      if (keyLower === 'h') {
        e.preventDefault();
        setHistoryDrawerOpen(!state.sidebarOpen);
        return;
      }
      if (e.key === ',' || e.code === 'Comma') {
        e.preventDefault();
        if (els.settingsModal.hidden) openSettingsModal();
        else closeSettingsModal();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (state.onboardingActive) {
        onboarding.close({ saveDone: true });
      } else if (!els.widgetExpandModal.hidden) {
        closeWidgetExpandModal();
      } else if (!els.settingsModal.hidden) {
        closeSettingsModal();
      } else if (!els.authModal.hidden) {
        closeAuthModal();
      } else if (!els.quotaModal.hidden) {
        closeQuotaModal();
      } else if (!els.apiConfigModal.hidden) {
        closeApiConfigModal();
      } else if (!els.shareModal.hidden) {
        closeShareModal();
      } else if (!els.boardTitleInput.hidden) {
        cancelInlineRename();
      } else if (state.sidebarOpen) {
        setHistoryDrawerOpen(false);
      } else if (state.selectedBranchIds.size > 0) {
        state.selectedBranchIds.clear();
        syncMergeUiAndComposer();
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') state.spacePressed = false;
  });

  // Suppress native browser contextmenu on canvas so Right-Click Drag belongs to Lasso Merge
  // (Keep native right-click copy/paste inside editable inputs/textareas!)
  let suppressNextContextMenu = false;
  els.viewport.addEventListener('contextmenu', (e) => {
    if (suppressNextContextMenu || !isEditableElement(e.target)) {
      e.preventDefault();
      suppressNextContextMenu = false;
    }
  });

  // Pointer Gesture State Machine:
  // - Default Left-Button (`e.button === 0`): Drag to Pan & Click controls/keypoints (unless fallback `tool === 'lasso'` is toggled on)
  // - Default Right-Button (`e.button === 2`): Freehand Lasso Circle-Selection & Merge (short right-click on a branch card toggles it)
  let gesture = null;

  const safeCapture = (pid) => {
    try {
      els.viewport.setPointerCapture(pid);
    } catch {}
  };
  const safeRelease = (pid) => {
    try {
      if (els.viewport.hasPointerCapture(pid)) {
        els.viewport.releasePointerCapture(pid);
      }
    } catch {}
  };

  els.viewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    const target = /** @type {HTMLElement} */ (e.target);

    // 1. Right-Button (`e.button === 2`) -> Always triggers Lasso Circle-Selection (outside inputs & merge dock)
    if (e.button === 2) {
      if (target.closest('.qf-merge-dock') || isEditableElement(target)) {
        return;
      }
      e.preventDefault();
      suppressNextContextMenu = true;
      safeCapture(e.pointerId);
      els.viewport.classList.add('is-lassoing');
      const rect = els.viewport.getBoundingClientRect();
      const startSx = e.clientX - rect.left;
      const startSy = e.clientY - rect.top;
      const branchCard = /** @type {HTMLElement | null} */ (target.closest('.qf-card.branch'));
      const initialSelection = e.shiftKey ? new Set(state.selectedBranchIds) : new Set();
      gesture = {
        kind: 'lasso',
        pointerId: e.pointerId,
        isRightButton: true,
        tappedBranchId: branchCard?.dataset.nodeId || null,
        startSx,
        startSy,
        moved: false,
        baseSelection: initialSelection,
        screenPts: [{ x: startSx, y: startSy }],
        worldPts: [screenToWorld(startSx, startSy, getViewport())],
      };
      return;
    }

    // Never hijack left/middle clicks inside merge dock, controls, inputs, or keypoint buttons
    if (
      target.closest(
        '.qf-merge-dock, button, input, textarea, select, label, a, .qf-kp',
      )
    ) {
      return;
    }

    const rect = els.viewport.getBoundingClientRect();
    const startSx = e.clientX - rect.left;
    const startSy = e.clientY - rect.top;

    // Optional trackpad fallback when user explicitly clicked topbar `套索圈选` mode button
    const isLeftLassoFallback =
      e.button === 0 && !state.spacePressed && state.tool === 'lasso';

    if (isLeftLassoFallback) {
      e.preventDefault();
      safeCapture(e.pointerId);
      els.viewport.classList.add('is-lassoing');
      const initialSelection = e.shiftKey ? new Set(state.selectedBranchIds) : new Set();
      gesture = {
        kind: 'lasso',
        pointerId: e.pointerId,
        isRightButton: false,
        tappedBranchId: null,
        startSx,
        startSy,
        moved: false,
        baseSelection: initialSelection,
        screenPts: [{ x: startSx, y: startSy }],
        worldPts: [screenToWorld(startSx, startSy, getViewport())],
      };
      return;
    }

    // 2. Default Left-Button (`e.button === 0`) or Middle-Button (`e.button === 1`): Drag to Pan!
    // Allow normal text selection only when dragging directly inside card text paragraphs without Spacebar.
    const inSelectableCopy = Boolean(
      target.closest('.qf-card-answer, .qf-card-question, .qf-merged-summary-box'),
    );
    if (inSelectableCopy && e.button === 0 && !state.spacePressed) {
      return;
    }

    e.preventDefault();
    safeCapture(e.pointerId);
    els.viewport.classList.add('is-panning');
    const vp = getViewport();
    gesture = {
      kind: 'pan',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origVpX: vp.x,
      origVpY: vp.y,
    };
  });

  els.viewport.addEventListener('pointermove', (e) => {
    if (!gesture || gesture.pointerId !== e.pointerId) return;

    if (gesture.kind === 'pan') {
      const vp = getViewport();
      vp.x = gesture.origVpX + (e.clientX - gesture.startClientX);
      vp.y = gesture.origVpY + (e.clientY - gesture.startClientY);
      applyViewportTransform();
      return;
    }

    if (gesture.kind === 'lasso') {
      const rect = els.viewport.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const last = gesture.screenPts[gesture.screenPts.length - 1];
      if (Math.hypot(sx - last.x, sy - last.y) < 4) return;

      gesture.moved = true;
      gesture.screenPts.push({ x: sx, y: sy });
      gesture.worldPts.push(screenToWorld(sx, sy, getViewport()));

      els.lassoPolygon.setAttribute(
        'points',
        gesture.screenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
      );

      if (state.layout && gesture.worldPts.length >= 2) {
        const hits = hitTestLassoPolygon(gesture.worldPts, state.layout.boxes);
        state.selectedBranchIds = new Set([...gesture.baseSelection, ...hits]);
        syncMergeUiAndComposer();
      }
    }
  });

  const finishGesture = (e) => {
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    safeRelease(e.pointerId);

    if (gesture.kind === 'pan') {
      els.viewport.classList.remove('is-panning');
      scheduleViewportSave();
    } else if (gesture.kind === 'lasso') {
      els.viewport.classList.remove('is-lassoing');
      els.lassoPolygon.setAttribute('points', '');
      if (!gesture.moved && gesture.isRightButton && gesture.tappedBranchId) {
        // Quick right-click tap on a branch micro-node toggles its selection into the merge dock
        if (state.selectedBranchIds.has(gesture.tappedBranchId)) {
          state.selectedBranchIds.delete(gesture.tappedBranchId);
        } else {
          state.selectedBranchIds.add(gesture.tappedBranchId);
        }
        syncMergeUiAndComposer();
      } else if (gesture.moved && state.selectedBranchIds.size > 0) {
        syncMergeUiAndComposer();
        els.mergeQuestionInput.focus();
      }
    }
    gesture = null;
  };

  els.viewport.addEventListener('pointerup', finishGesture);
  els.viewport.addEventListener('pointercancel', finishGesture);

  // Host Composer Append (`window.miniapp.host.composer.append`)
  if (hostBridge?.host?.composer?.append) {
    els.btnPushToHost.hidden = false;
    els.btnPushToHost.addEventListener('click', async () => {
      if (!state.board) return;
      const trunks = (state.board.nodes || []).filter((n) => n.kind === 'trunk');
      if (trunks.length === 0) {
        showToast('画布尚无主线学习内容');
        return;
      }
      const lines = [`# QuestionFlow 学习脉络：${state.board.title}`, ''];
      trunks.forEach((t, idx) => {
        lines.push(`## ${idx + 1}. ${t.question}`);
        lines.push(String(t.answerRaw || '').replace(/<\/?kp>/gi, '**'));
        lines.push('');
      });
      els.btnPushToHost.disabled = true;
      try {
        await hostBridge.host.composer.append(`${lines.join('\n').trim()}\n`);
        showToast('已追加到 MiniMax Code 主对话输入框，请前往确认并发送');
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (code === 'USER_CANCELLED') {
          showToast('已取消推入主对话');
        } else if (code === 'RESULT_UNKNOWN') {
          showToast('结果未知，请先检查主对话输入框是否已填入内容');
        } else {
          showToast('当前未绑定目标主对话，无法直接推入');
        }
      } finally {
        els.btnPushToHost.disabled = false;
      }
    });
  }

  // Reclaim Durability: flush viewport immediately when hidden (`security-and-state.md`)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      scheduleViewportSave(true);
    }
  });

  // Web Mode Controls: Auth, Quota Exhausted Modal, TokenDance PKCE & Custom APIs
  webAccount.bindEvents();
}

function isEditableElement(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/* -------------------------------------------------------------------------- */
/* Highlight-to-Ask Floating Selection Popover                                */
/* -------------------------------------------------------------------------- */

/** @type {{ nodeId: string, text: string } | null} */
let pendingSelectionAsk = null;

function hideSelectionAskPopover() {
  pendingSelectionAsk = null;
  if (els.selectionAskPopover && !els.selectionAskPopover.hidden) {
    els.selectionAskPopover.hidden = true;
  }
}

function updateSelectionAskPopover() {
  if (!state.board || state.viewMode === 'columns' || !els.selectionAskPopover) {
    hideSelectionAskPopover();
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    hideSelectionAskPopover();
    return;
  }
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > 180) {
    hideSelectionAskPopover();
    return;
  }

  const getAnswerEl = (n) => {
    const el = n instanceof Element ? n : n?.parentElement;
    return el ? el.closest('.qf-card-answer') : null;
  };
  const startAnswer = getAnswerEl(sel.anchorNode);
  const endAnswer = getAnswerEl(sel.focusNode);
  if (!startAnswer || startAnswer !== endAnswer) {
    hideSelectionAskPopover();
    return;
  }
  const cardEl = startAnswer.closest('.qf-card[data-node-id]');
  const nodeId = cardEl?.getAttribute('data-node-id');
  if (!nodeId) {
    hideSelectionAskPopover();
    return;
  }

  const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rangeRect || (rangeRect.width === 0 && rangeRect.height === 0)) {
    hideSelectionAskPopover();
    return;
  }
  const vpRect = els.viewport.getBoundingClientRect();
  const rawLeft = rangeRect.left + rangeRect.width / 2 - vpRect.left;
  const rawTop = rangeRect.top - vpRect.top - 10;
  const flipBelow = rawTop < 48;
  const clampedLeft = Math.max(96, Math.min(vpRect.width - 96, rawLeft));
  const finalTop = flipBelow
    ? Math.min(vpRect.height - 44, rangeRect.bottom - vpRect.top + 10)
    : Math.min(vpRect.height - 20, rawTop);

  pendingSelectionAsk = { nodeId, text };
  els.selectionAskPopover.classList.toggle('is-below', flipBelow);
  els.selectionAskPopover.style.left = `${Math.round(clampedLeft)}px`;
  els.selectionAskPopover.style.top = `${Math.round(finalTop)}px`;
  els.selectionAskPopover.hidden = false;
}

function bindSelectionAskPopover() {
  if (!els.selectionAskPopover) return;

  // Prevent pointerdown on the popover from clearing browser selection or starting canvas pan
  els.selectionAskPopover.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  els.selectionAskPopover.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  document.addEventListener('mouseup', () => {
    setTimeout(updateSelectionAskPopover, 0);
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape') {
      hideSelectionAskPopover();
      return;
    }
    if (e.shiftKey || e.key.startsWith('Arrow')) {
      setTimeout(updateSelectionAskPopover, 0);
    }
  });
  document.addEventListener('pointerdown', (e) => {
    const target = /** @type {Node | null} */ (e.target);
    if (target && els.selectionAskPopover.contains(target)) return;
    hideSelectionAskPopover();
  });

  els.btnSelAskDirect.addEventListener('click', async () => {
    if (!pendingSelectionAsk) return;
    const { nodeId, text } = pendingSelectionAsk;
    const anchor = text.length > 26 ? `${text.slice(0, 26)}…` : text;
    hideSelectionAskPopover();
    window.getSelection()?.removeAllRanges();
    state.forkDrafts.set(nodeId, { anchorKeypoint: anchor, text: '' });
    await submitBranchFork(nodeId, `请结合上文，深入解释一下「${text}」的具体含义与关键点？`);
  });

  els.btnSelAskCustom.addEventListener('click', () => {
    if (!pendingSelectionAsk || !state.board) return;
    const { nodeId, text } = pendingSelectionAsk;
    const anchor = text.length > 26 ? `${text.slice(0, 26)}…` : text;
    hideSelectionAskPopover();
    window.getSelection()?.removeAllRanges();
    state.forkDrafts.set(nodeId, { anchorKeypoint: anchor, text: '' });
    const node = state.board.nodes.find((n) => n.id === nodeId);
    if (node) updateCardElement(node);
    const cardEl = cardElements.get(nodeId);
    const inputEl = /** @type {HTMLInputElement | null} */ (cardEl?.querySelector('.qf-fork-input'));
    if (inputEl) {
      inputEl.placeholder = `围绕「${anchor}」输入你的追问…`;
      inputEl.focus();
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Interactive Spatial Minimap (Bottom-Right)                                 */
/* -------------------------------------------------------------------------- */

const MINIMAP_W = 184;
const MINIMAP_H = 116;
let minimapRafId = 0;
let minimapCollapsed = false;
let minimapDragging = false;
/** @type {{ minX: number, minY: number, scale: number, padX: number, padY: number } | null} */
let minimapTransform = null;

function scheduleMinimapRender() {
  if (minimapRafId || !els.canvasMinimap) return;
  minimapRafId = requestAnimationFrame(() => {
    minimapRafId = 0;
    renderMinimap();
  });
}

function renderMinimap() {
  if (!els.canvasMinimap || !els.minimapSvg) return;
  const shouldHide = !state.board || state.viewMode === 'columns';
  els.canvasMinimap.hidden = shouldHide;
  if (els.zoomHud) els.zoomHud.hidden = shouldHide;
  if (shouldHide) return;

  els.canvasMinimap.classList.toggle('is-above-dock', !els.mergeDock.hidden);
  els.canvasMinimap.classList.toggle('is-collapsed', minimapCollapsed);
  els.minimapBody.hidden = minimapCollapsed;
  els.btnToggleMinimap.textContent = minimapCollapsed ? '+' : '−';
  if (minimapCollapsed) return;

  const boxes = state.layout?.boxes;
  const nodes = state.board.nodes || [];
  const vp = getViewport();
  const vpRect = els.viewport.getBoundingClientRect();
  const viewW = vpRect.width || 1000;
  const viewH = vpRect.height || 700;

  const visLeft = -vp.x / vp.k;
  const visTop = -vp.y / vp.k;
  const visWidth = viewW / vp.k;
  const visHeight = viewH / vp.k;

  let tf = minimapTransform;
  if (!minimapDragging || !tf) {
    let minX = visLeft;
    let minY = visTop;
    let maxX = visLeft + visWidth;
    let maxY = visTop + visHeight;

    if (boxes && boxes.size > 0) {
      for (const box of boxes.values()) {
        if (box.x < minX) minX = box.x;
        if (box.y < minY) minY = box.y;
        if (box.x + box.width > maxX) maxX = box.x + box.width;
        if (box.y + box.height > maxY) maxY = box.y + box.height;
      }
    }

    const margin = 120;
    minX -= margin;
    minY -= margin;
    maxX += margin;
    maxY += margin;

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((MINIMAP_W - 12) / spanX, (MINIMAP_H - 12) / spanY);
    const padX = (MINIMAP_W - spanX * scale) / 2;
    const padY = (MINIMAP_H - spanY * scale) / 2;
    tf = { minX, minY, scale, padX, padY };
    minimapTransform = tf;
  }

  const { minX, minY, scale, padX, padY } = tf;

  const toX = (wx) => padX + (wx - minX) * scale;
  const toY = (wy) => padY + (wy - minY) * scale;

  const parts = [];

  if (boxes) {
    for (const node of nodes) {
      if (!node.parentId) continue;
      const pBox = boxes.get(node.parentId);
      const cBox = boxes.get(node.id);
      if (!pBox || !cBox) continue;
      parts.push(
        `<line class="qf-mm-edge" x1="${toX(pBox.x + pBox.width / 2).toFixed(1)}" y1="${toY(pBox.y + pBox.height / 2).toFixed(1)}" x2="${toX(cBox.x + cBox.width / 2).toFixed(1)}" y2="${toY(cBox.y + cBox.height / 2).toFixed(1)}" />`,
      );
    }

    for (const node of nodes) {
      const box = boxes.get(node.id);
      if (!box) continue;
      const x = toX(box.x);
      const y = toY(box.y);
      const w = Math.max(5, box.width * scale);
      const h = Math.max(3.5, box.height * scale);
      const cls =
        node.kind === 'trunk'
          ? 'qf-mm-trunk'
          : state.selectedBranchIds.has(node.id)
            ? 'qf-mm-branch is-selected'
            : 'qf-mm-branch';
      parts.push(
        `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1.8" />`,
      );
    }
  }

  const vx = toX(visLeft);
  const vy = toY(visTop);
  const vw = Math.max(10, visWidth * scale);
  const vh = Math.max(8, visHeight * scale);
  parts.push(
    `<rect class="qf-mm-viewport" x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" rx="2.5" />`,
  );

  els.minimapSvg.innerHTML = parts.join('');
}

function bindMinimapEvents() {
  if (!els.canvasMinimap || !els.minimapSvg) return;

  els.canvasMinimap.addEventListener('pointerdown', (e) => e.stopPropagation());
  els.canvasMinimap.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  els.btnToggleMinimap.addEventListener('click', () => {
    minimapCollapsed = !minimapCollapsed;
    renderMinimap();
  });

  const panFromMinimapPointer = (clientX, clientY) => {
    if (!minimapTransform) return;
    const svgRect = els.minimapSvg.getBoundingClientRect();
    if (!svgRect.width || !svgRect.height) return;
    const sx = ((clientX - svgRect.left) / svgRect.width) * MINIMAP_W;
    const sy = ((clientY - svgRect.top) / svgRect.height) * MINIMAP_H;
    const wx = (sx - minimapTransform.padX) / minimapTransform.scale + minimapTransform.minX;
    const wy = (sy - minimapTransform.padY) / minimapTransform.scale + minimapTransform.minY;

    const vp = getViewport();
    const vpRect = els.viewport.getBoundingClientRect();
    vp.x = Math.round(vpRect.width / 2 - wx * vp.k);
    vp.y = Math.round(vpRect.height / 2 - wy * vp.k);
    applyViewportTransform();
  };

  els.minimapSvg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    minimapDragging = true;
    els.minimapSvg.setPointerCapture(e.pointerId);
    panFromMinimapPointer(e.clientX, e.clientY);
  });

  els.minimapSvg.addEventListener('pointermove', (e) => {
    if (!minimapDragging) return;
    e.preventDefault();
    panFromMinimapPointer(e.clientX, e.clientY);
  });

  const endMinimapDrag = (e) => {
    if (!minimapDragging) return;
    minimapDragging = false;
    try {
      els.minimapSvg.releasePointerCapture(e.pointerId);
    } catch {}
    scheduleMinimapRender();
    scheduleViewportSave();
  };
  els.minimapSvg.addEventListener('pointerup', endMinimapDrag);
  els.minimapSvg.addEventListener('pointercancel', endMinimapDrag);

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableElement(e.target)) return;
    if (e.key === 'm' || e.key === 'M') {
      minimapCollapsed = !minimapCollapsed;
      renderMinimap();
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Smart Markdown Export & Global Command / Node Jump Palette (Ctrl/Cmd + K)  */
/* -------------------------------------------------------------------------- */

function downloadBoardJson() {
  if (!state.board) return;
  const payload = {
    format: 'questionflow-board-backup',
    exportedAt: new Date().toISOString(),
    board: {
      ...state.board,
      mainSessionId: null,
      nodes: (state.board.nodes || []).map((n) => ({
        ...n,
        branchSessionId: n.kind === 'branch' ? null : undefined,
      })),
    },
  };
  const filename = safeMarkdownFilename(state.board.title || 'QuestionFlow-Backup').replace(/\.md$/i, '.qf.json');
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出画布 JSON 备份：${filename}`);
}

/** @param {File} file */
async function importBoardJsonFile(file) {
  if (!file) return;
  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    const res = await apiFetch('/api/boards/import', {
      method: 'POST',
      body: JSON.stringify(parsed),
    });
    state.boards = res.boards || state.boards;
    state.board = res.board;
    if (els.settingsModal && !els.settingsModal.hidden) {
      els.settingsModal.hidden = true;
      els.settingsModal.setAttribute('aria-hidden', 'true');
    }
    applyViewportTransform();
    reconcileBoardDom();
    if (state.board) connectSse(state.board.id);
    showToast(`已导入画布「${state.board?.title || '未命名'}」（${(state.board?.nodes || []).length} 个节点）`);
  } catch (err) {
    handleApiError(err, '导入 JSON 备份失败，请检查文件格式');
  }
}

function downloadBoardSvg() {
  if (!state.board) return;
  const svg = compileBoardToSvg(state.board, state.layout?.boxes || null);
  const filename = safeSvgFilename(state.board.title || 'QuestionFlow-Map');
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出矢量思维导图：${filename}`);
}

function downloadBoardMarkdown() {
  if (!state.board) return;
  const md = compileBoardToMarkdown(state.board);
  const filename = safeMarkdownFilename(state.board.title || 'QuestionFlow-Note');
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出 Markdown 笔记：${filename}`);
}

async function copyBoardMarkdown() {
  if (!state.board) return;
  const md = compileBoardToMarkdown(state.board);
  try {
    await navigator.clipboard.writeText(md);
    showToast('已复制完整 Markdown 知识笔记到剪贴板');
  } catch {
    downloadBoardMarkdown();
  }
}

/**
 * Smoothly jump viewport to any node in current board (auto-expanding collapsed parent trunk)
 * and flash a 1.6s focus ring so the user's eye lands on it immediately.
 * @param {string} nodeId
 */
function jumpToNodeById(nodeId) {
  if (!state.board) return;
  const target = (state.board.nodes || []).find((n) => n.id === nodeId);
  if (!target) return;

  if (state.viewMode === 'columns') {
    state.viewMode = 'canvas';
    syncModeControls();
  }

  // If jumping to a branch whose trunk root is collapsed, expand it first
  if (target.kind === 'branch' && target.trunkRootId) {
    const rootTrunk = state.board.nodes.find((n) => n.id === target.trunkRootId);
    if (rootTrunk && rootTrunk.collapsedBranches) {
      rootTrunk.collapsedBranches = false;
      reconcileBoardDom();
    }
  }

  const box = state.layout?.boxes.get(nodeId);
  if (box) {
    panToWorldBox(box, false);
  }
  const cardEl = cardElements.get(nodeId);
  if (cardEl) {
    cardEl.classList.remove('is-jump-highlight');
    void cardEl.offsetWidth;
    cardEl.classList.add('is-jump-highlight');
    setTimeout(() => cardEl.classList.remove('is-jump-highlight'), 1650);
  }
}

function bindCommandPalette() {
  if (!els.cmdPaletteModal || !els.cmdPaletteInput || !els.cmdPaletteList) return;

  /** @type {Array<{ id: string, title: string, sub: string, badge: string, badgeCls?: string, run: () => void | Promise<void> }>} */
  let currentItems = [];
  let activeIndex = 0;

  function buildItems(rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    /** @type {typeof currentItems} */
    const actions = [
      {
        id: 'act_kp_glossary',
        title: '打开考点索引与闪卡自测',
        sub: '快捷键 G · 查看全画布考点或进行 Anki 翻转自测',
        badge: '学习',
        run: () => openKeypointDrawer('index'),
      },
      {
        id: 'act_export_json',
        title: '导出画布 JSON 无损备份 (.qf.json)',
        sub: '完整保存主线、旁路、考点与星标拓扑，随时可导入恢复',
        badge: '备份',
        run: () => downloadBoardJson(),
      },
      {
        id: 'act_import_json',
        title: '导入画布 JSON 备份文件',
        sub: '从本地 .qf.json 文件还原整份分支画布',
        badge: '备份',
        run: () => els.boardJsonFileInput?.click(),
      },
      {
        id: 'act_export_svg',
        title: '导出矢量思维导图 (.svg)',
        sub: '生成无损缩放的主线/旁路拓扑矢量图',
        badge: '导出',
        run: () => downloadBoardSvg(),
      },
      {
        id: 'act_shortcuts',
        title: '查看快捷键速查表 (?)',
        sub: '一览所有键盘快捷键与画布手势',
        badge: '帮助',
        run: () => openShortcutsModal(),
      },
      {
        id: 'act_export_md',
        title: '导出 Markdown 知识笔记 (.md)',
        sub: '生成带 YAML Frontmatter 与主线/旁路层级的 Obsidian 兼容笔记',
        badge: '导出',
        run: () => downloadBoardMarkdown(),
      },
      {
        id: 'act_copy_md',
        title: '复制 Markdown 知识笔记',
        sub: '直接复制整份画布的结构化 Markdown 到剪贴板',
        badge: '导出',
        run: () => copyBoardMarkdown(),
      },
      {
        id: 'act_new_board',
        title: '新建空白学习画布',
        sub: '快捷键 Alt+N',
        badge: '动作',
        run: () => els.btnNewBoard?.click(),
      },
      {
        id: 'act_fit_all',
        title: '全景适应所有节点 (Fit All)',
        sub: '快捷键 Shift+1 · 一键缩放居中查看全图',
        badge: '视图',
        run: () => fitAllNodesToViewport(),
      },
      {
        id: 'act_focus_trunk',
        title: '聚焦主线脊柱',
        sub: '将视口平滑居中回到主线节点',
        badge: '视图',
        run: () => els.btnFocusTrunk?.click(),
      },
      {
        id: 'act_toggle_minimap',
        title: minimapCollapsed ? '展开右下角画布小地图' : '折叠右下角画布小地图',
        sub: '快捷键 M',
        badge: '视图',
        run: () => {
          minimapCollapsed = !minimapCollapsed;
          renderMinimap();
        },
      },
      {
        id: 'act_toggle_skin',
        title: state.theme === 'marker' ? '切换为制图蓝皮肤 (Blueprint)' : '切换为瑞士硬边皮肤 (Marker)',
        sub: '切换画布视觉皮肤',
        badge: '皮肤',
        run: () => {
          const targetId = state.theme === 'marker' ? 'skinBlueprint' : 'skinMarker';
          document.getElementById(targetId)?.click();
        },
      },
      {
        id: 'act_share',
        title: '保存并分享当前画布',
        sub: '生成唯一 HMAC 分享码与公开只读案例页',
        badge: '分享',
        run: () => els.btnShareBoard?.click(),
      },
    ];

    /** @type {typeof currentItems} */
    const nodeItems = [];
    if (state.board && Array.isArray(state.board.nodes)) {
      let trunkIdx = 0;
      for (const n of state.board.nodes) {
        if (n.kind === 'trunk') trunkIdx += 1;
        const kps = Array.isArray(n.keypoints) ? n.keypoints.join(' · ') : '';
        const question = String(n.question || '').trim() || '(未命名节点)';
        const answerPreview = String(n.answerRaw || '').replace(/<\/?kp>/g, '').replace(/\s+/g, ' ').slice(0, 90);
        const userNote = String(n.userNote || '').trim();
        const searchBlob = `${question} ${kps} ${userNote} ${answerPreview}`.toLowerCase();
        if (!q || searchBlob.includes(q)) {
          nodeItems.push({
            id: `node_${n.id}`,
            starred: Boolean(n.starred),
            title: `${n.starred ? '★ ' : ''}${question}`,
            sub: kps ? `考点：${kps}` : answerPreview || '跳转到该节点',
            badge: n.kind === 'trunk' ? `主线 ${String(trunkIdx).padStart(2, '0')}` : (n.anchorKeypoint ? `旁路 · ${n.anchorKeypoint.slice(0, 8)}` : '旁路'),
            badgeCls: n.kind === 'trunk' ? 'is-trunk' : 'is-branch',
            run: () => jumpToNodeById(n.id),
          });
        }
      }
      nodeItems.sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)));
    }

    /** @type {typeof currentItems} */
    const boardItems = [];
    for (const b of state.boards || []) {
      if (state.board && b.id === state.board.id) continue;
      const title = String(b.title || '未命名画布');
      if (q && !title.toLowerCase().includes(q)) continue;
      boardItems.push({
        id: `board_${b.id}`,
        title,
        sub: `切换画布 · 主线 ${b.trunkCount ?? 0} · 小段 ${b.branchCount ?? 0}`,
        badge: '画布',
        run: () => switchBoard(b.id),
      });
    }

    const matchedActions = q
      ? actions.filter((a) => `${a.title} ${a.sub} ${a.badge}`.toLowerCase().includes(q))
      : actions;

    // When searching, prioritize matching nodes in current board first; when empty, show actions + nodes
    return q
      ? [...nodeItems.slice(0, 12), ...matchedActions, ...boardItems.slice(0, 6)]
      : [...matchedActions.slice(0, 4), ...nodeItems.slice(0, 8), ...boardItems.slice(0, 4)];
  }

  function renderList() {
    currentItems = buildItems(els.cmdPaletteInput.value);
    if (activeIndex >= currentItems.length) activeIndex = Math.max(0, currentItems.length - 1);
    els.cmdPaletteEmpty.hidden = currentItems.length > 0;
    els.cmdPaletteList.innerHTML = currentItems
      .map(
        (item, idx) => `
        <li role="option" aria-selected="${idx === activeIndex ? 'true' : 'false'}">
          <button type="button" class="qf-cmd-item${idx === activeIndex ? ' is-active' : ''}" data-cmd-idx="${idx}">
            <span class="qf-cmd-item-main">
              <span class="qf-cmd-item-title">${escapeHtml(item.title)}</span>
              <span class="qf-cmd-item-sub">${escapeHtml(item.sub)}</span>
            </span>
            <span class="qf-cmd-badge${item.badgeCls ? ` ${item.badgeCls}` : ''}">${escapeHtml(item.badge)}</span>
          </button>
        </li>`,
      )
      .join('');
    const activeBtn = els.cmdPaletteList.querySelector('.qf-cmd-item.is-active');
    activeBtn?.scrollIntoView({ block: 'nearest' });
  }

  function openPalette() {
    els.cmdPaletteModal.hidden = false;
    els.cmdPaletteModal.setAttribute('aria-hidden', 'false');
    els.cmdPaletteInput.value = '';
    activeIndex = 0;
    renderList();
    els.cmdPaletteInput.focus();
  }

  function closePalette() {
    els.cmdPaletteModal.hidden = true;
    els.cmdPaletteModal.setAttribute('aria-hidden', 'true');
  }

  async function executeItem(idx) {
    const item = currentItems[idx];
    if (!item) return;
    closePalette();
    await item.run();
  }

  els.btnRailSearch?.addEventListener('click', openPalette);
  els.btnDownloadBoardMd?.addEventListener('click', downloadBoardMarkdown);

  els.cmdPaletteModal.addEventListener('click', (e) => {
    if (e.target === els.cmdPaletteModal) closePalette();
  });

  els.cmdPaletteInput.addEventListener('input', () => {
    activeIndex = 0;
    renderList();
  });

  els.cmdPaletteInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentItems.length > 0) {
        activeIndex = (activeIndex + 1) % currentItems.length;
        renderList();
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentItems.length > 0) {
        activeIndex = (activeIndex - 1 + currentItems.length) % currentItems.length;
        renderList();
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void executeItem(activeIndex);
    }
  });

  els.cmdPaletteList.addEventListener('pointermove', (e) => {
    const btn = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('[data-cmd-idx]') : null);
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-cmd-idx'));
    if (Number.isInteger(idx) && idx !== activeIndex) {
      activeIndex = idx;
      els.cmdPaletteList.querySelectorAll('.qf-cmd-item').forEach((el, i) => {
        el.classList.toggle('is-active', i === activeIndex);
        el.parentElement?.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false');
      });
    }
  });

  els.cmdPaletteList.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('[data-cmd-idx]') : null);
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-cmd-idx'));
    if (Number.isInteger(idx)) void executeItem(idx);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.cmdPaletteModal.hidden) {
      e.preventDefault();
      closePalette();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (els.cmdPaletteModal.hidden) openPalette();
      else closePalette();
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Floating Zoom HUD & Fit-to-Screen (Miro / Figma Style)                     */
/* -------------------------------------------------------------------------- */

function fitAllNodesToViewport() {
  if (!state.board || state.viewMode === 'columns') return;
  const boxes = state.layout?.boxes;
  if (!boxes || boxes.size === 0) {
    const vp = getViewport();
    vp.x = 80;
    vp.y = 60;
    vp.k = 1;
    applyViewportTransform();
    scheduleViewportSave();
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes.values()) {
    if (box.x < minX) minX = box.x;
    if (box.y < minY) minY = box.y;
    if (box.x + box.width > maxX) maxX = box.x + box.width;
    if (box.y + box.height > maxY) maxY = box.y + box.height;
  }

  const vpRect = els.viewport.getBoundingClientRect();
  const padX = 76;
  const padY = 64;
  const availW = Math.max(200, vpRect.width - padX * 2);
  const availH = Math.max(160, vpRect.height - padY * 2);
  const spanW = Math.max(1, maxX - minX);
  const spanH = Math.max(1, maxY - minY);
  const k = Math.max(0.28, Math.min(1.05, Math.min(availW / spanW, availH / spanH)));

  const vp = getViewport();
  vp.k = k;
  vp.x = Math.round((vpRect.width - spanW * k) / 2 - minX * k);
  vp.y = Math.round((vpRect.height - spanH * k) / 2 - minY * k);
  applyViewportTransform();
  scheduleViewportSave();
}

function bindZoomHud() {
  if (!els.zoomHud) return;
  els.zoomHud.addEventListener('pointerdown', (e) => e.stopPropagation());
  els.zoomHud.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  const zoomAtCenter = (factor) => {
    const vp = getViewport();
    const vpRect = els.viewport.getBoundingClientRect();
    zoomAroundScreenPoint(vp.k * factor, vpRect.width / 2, vpRect.height / 2);
  };

  els.btnZoomOut?.addEventListener('click', () => zoomAtCenter(1 / 1.15));
  els.btnZoomIn?.addEventListener('click', () => zoomAtCenter(1.15));
  els.btnZoomReset?.addEventListener('click', () => {
    const vpRect = els.viewport.getBoundingClientRect();
    zoomAroundScreenPoint(1, vpRect.width / 2, vpRect.height / 2);
  });
  els.btnZoomFit?.addEventListener('click', () => fitAllNodesToViewport());

  window.addEventListener('keydown', (e) => {
    if (isEditableElement(e.target)) return;
    if (
      state.viewMode === 'columns' ||
      !els.cmdPaletteModal?.hidden ||
      !els.authModal?.hidden ||
      !els.settingsModal?.hidden ||
      !els.shareModal?.hidden ||
      !els.focusReaderModal?.hidden
    ) {
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && (e.key === '!' || e.code === 'Digit1')) {
      e.preventDefault();
      fitAllNodesToViewport();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === '0') {
        e.preventDefault();
        const vpRect = els.viewport.getBoundingClientRect();
        zoomAroundScreenPoint(1, vpRect.width / 2, vpRect.height / 2);
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        zoomAtCenter(1.15);
      } else if (e.key === '-') {
        e.preventDefault();
        zoomAtCenter(1 / 1.15);
      }
    }
  });
}

/* -------------------------------------------------------------------------- */
/* Keypoint Glossary Drawer & Anki Flashcards + Focus Reader Mode             */
/* -------------------------------------------------------------------------- */

let kpDrawerTab = 'index';
let flashcardIdx = 0;
let flashcardRevealed = false;
const masteredFlashcards = new Set();
/** @type {string | null} */
let focusReaderNodeId = null;

function renderKeypointDrawer() {
  if (!els.keypointDrawer || els.keypointDrawer.hidden || !state.board) return;
  const isFlash = kpDrawerTab === 'flashcard';
  els.tabKpIndex.classList.toggle('is-active', !isFlash);
  els.tabKpIndex.setAttribute('aria-selected', !isFlash ? 'true' : 'false');
  els.tabKpFlashcard.classList.toggle('is-active', isFlash);
  els.tabKpFlashcard.setAttribute('aria-selected', isFlash ? 'true' : 'false');

  if (!isFlash) {
    const items = buildKeypointGlossary(state.board);
    if (items.length === 0) {
      els.kpDrawerBody.innerHTML = `<div class="qf-cmd-empty">当前画布还没有提取到 &lt;kp&gt; 考点，先向主线提一个问题吧。</div>`;
      return;
    }
    els.kpDrawerBody.innerHTML = items
      .map(
        (item) => `
        <article class="qf-kp-item">
          <div class="qf-kp-item-top">
            <span class="qf-kp-term">${escapeHtml(item.term)}</span>
            <span class="qf-kp-status ${item.explored ? 'is-done' : 'is-todo'}">${item.explored ? '已深挖' : '待深挖'} · ×${item.count}</span>
          </div>
          ${item.snippet ? `<p class="qf-kp-snippet">${escapeHtml(item.snippet)}</p>` : ''}
          <div class="qf-kp-item-actions">
            <button type="button" class="qf-ghost-sm" data-kp-jump="${escapeHtml(item.branchNodeId || item.firstNodeId)}">定位节点</button>
            ${
              item.explored
                ? ''
                : `<button type="button" class="qf-ghost-sm" data-kp-fork-node="${escapeHtml(item.firstNodeId)}" data-kp-fork-term="${escapeHtml(item.term)}">一键深挖</button>`
            }
          </div>
        </article>`,
      )
      .join('');
    return;
  }

  const deck = buildFlashcardDeck(state.board);
  if (deck.length === 0) {
    els.kpDrawerBody.innerHTML = `<div class="qf-cmd-empty">当前画布暂无可自测的追问或考点卡片。</div>`;
    return;
  }
  if (flashcardIdx >= deck.length) flashcardIdx = 0;
  const card = deck[flashcardIdx];
  const masteredCount = deck.filter((c) => masteredFlashcards.has(c.id)).length;
  const isMastered = masteredFlashcards.has(card.id);

  els.kpDrawerBody.innerHTML = `
    <div class="qf-fc-progress">
      <span>第 <b>${flashcardIdx + 1}</b> / ${deck.length} 张</span>
      <span>已掌握 <b>${masteredCount}</b> / ${deck.length}</span>
    </div>
    <article class="qf-fc-card">
      <span class="qf-fc-tag">${escapeHtml(card.tag)}</span>
      <div class="qf-fc-front">${escapeHtml(card.front)}</div>
      ${
        flashcardRevealed
          ? `<div class="qf-fc-back">${escapeHtml(card.back)}</div>`
          : ''
      }
      <div class="qf-fc-actions">
        ${
          !flashcardRevealed
            ? `<button type="button" class="qf-primary-btn" data-fc-action="reveal">显示答案</button>`
            : `<button type="button" class="qf-secondary-btn" data-fc-action="again">再复习</button>
               <button type="button" class="qf-primary-btn" data-fc-action="mastered">${isMastered ? '✓ 已掌握 · 下一张' : '已掌握 · 下一张'}</button>`
        }
        <button type="button" class="qf-ghost-sm" data-kp-jump="${escapeHtml(card.nodeId)}">回到原卡片</button>
      </div>
    </article>
  `;
}

function openKeypointDrawer(tab = 'index') {
  if (!els.keypointDrawer) return;
  kpDrawerTab = tab === 'flashcard' ? 'flashcard' : 'index';
  flashcardRevealed = false;
  els.keypointDrawer.hidden = false;
  els.keypointDrawer.setAttribute('aria-hidden', 'false');
  renderKeypointDrawer();
}

function closeKeypointDrawer() {
  if (!els.keypointDrawer) return;
  els.keypointDrawer.hidden = true;
  els.keypointDrawer.setAttribute('aria-hidden', 'true');
}

function bindKeypointDrawer() {
  if (!els.keypointDrawer) return;
  els.statsSummary?.addEventListener('click', () => {
    if (els.keypointDrawer.hidden) openKeypointDrawer('index');
    else closeKeypointDrawer();
  });
  els.statsSummary?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (els.keypointDrawer.hidden) openKeypointDrawer('index');
      else closeKeypointDrawer();
    }
  });
  els.btnCloseKpDrawer?.addEventListener('click', closeKeypointDrawer);
  els.tabKpIndex?.addEventListener('click', () => {
    kpDrawerTab = 'index';
    renderKeypointDrawer();
  });
  els.tabKpFlashcard?.addEventListener('click', () => {
    kpDrawerTab = 'flashcard';
    flashcardRevealed = false;
    renderKeypointDrawer();
  });

  els.kpDrawerBody?.addEventListener('click', async (e) => {
    const btn = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('button') : null);
    if (!btn) return;

    const jumpId = btn.getAttribute('data-kp-jump');
    if (jumpId) {
      jumpToNodeById(jumpId);
      return;
    }

    const forkNodeId = btn.getAttribute('data-kp-fork-node');
    const forkTerm = btn.getAttribute('data-kp-fork-term');
    if (forkNodeId && forkTerm) {
      closeKeypointDrawer();
      state.forkDrafts.set(forkNodeId, { anchorKeypoint: forkTerm, text: '' });
      await submitBranchFork(forkNodeId, `请结合上文，深入解释一下「${forkTerm}」的核心原理与常见误区？`);
      return;
    }

    const fcAction = btn.getAttribute('data-fc-action');
    if (fcAction && state.board) {
      const deck = buildFlashcardDeck(state.board);
      if (deck.length === 0) return;
      const cur = deck[flashcardIdx];
      if (fcAction === 'reveal') {
        flashcardRevealed = true;
      } else if (fcAction === 'mastered') {
        if (cur) masteredFlashcards.add(cur.id);
        flashcardIdx = (flashcardIdx + 1) % deck.length;
        flashcardRevealed = false;
      } else if (fcAction === 'again') {
        if (cur) masteredFlashcards.delete(cur.id);
        flashcardIdx = (flashcardIdx + 1) % deck.length;
        flashcardRevealed = false;
      }
      renderKeypointDrawer();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.keypointDrawer.hidden) {
      closeKeypointDrawer();
      return;
    }
    if (isEditableElement(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (
      !els.cmdPaletteModal?.hidden ||
      !els.authModal?.hidden ||
      !els.settingsModal?.hidden ||
      !els.shareModal?.hidden ||
      !els.focusReaderModal?.hidden
    ) {
      return;
    }
    if (e.key === ' ' && !els.keypointDrawer.hidden && kpDrawerTab === 'flashcard' && !flashcardRevealed) {
      e.preventDefault();
      flashcardRevealed = true;
      renderKeypointDrawer();
      return;
    }
    if (e.key === 'g' || e.key === 'G') {
      if (els.keypointDrawer.hidden) openKeypointDrawer('index');
      else closeKeypointDrawer();
    }
  });
}

function stopFocusSpeech() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
  if (els.btnFocusSpeak) {
    els.btnFocusSpeak.classList.remove('is-speaking');
    els.btnFocusSpeak.textContent = '🔊 朗读';
  }
}

function renderFocusReader() {
  if (!els.focusReaderModal || !state.board || !focusReaderNodeId) return;
  stopFocusSpeech();
  const nodes = state.board.nodes || [];
  const idx = nodes.findIndex((n) => n.id === focusReaderNodeId);
  if (idx < 0) {
    closeFocusReader();
    return;
  }
  const node = nodes[idx];
  els.focusReaderBadge.textContent =
    node.kind === 'trunk'
      ? `主线 · 第 ${idx + 1} / ${nodes.length} 节`
      : `旁路追问${node.anchorKeypoint ? ` · ${node.anchorKeypoint}` : ''} · ${idx + 1} / ${nodes.length}`;
  els.focusReaderTitle.textContent = node.question || '未命名节点';
  els.focusReaderBody.innerHTML = renderAnswerHtml(node.answerRaw || '', { interactive: false });
  els.btnFocusPrev.disabled = idx <= 0;
  els.btnFocusNext.disabled = idx >= nodes.length - 1;
  if (els.btnFocusSpeak) {
    els.btnFocusSpeak.hidden = !(typeof window !== 'undefined' && 'speechSynthesis' in window);
  }
}

function openFocusReader(nodeId) {
  if (!els.focusReaderModal || !state.board) return;
  focusReaderNodeId = nodeId;
  els.focusReaderModal.hidden = false;
  els.focusReaderModal.setAttribute('aria-hidden', 'false');
  renderFocusReader();
}

function closeFocusReader() {
  stopFocusSpeech();
  if (!els.focusReaderModal) return;
  focusReaderNodeId = null;
  els.focusReaderModal.hidden = true;
  els.focusReaderModal.setAttribute('aria-hidden', 'true');
}

function bindFocusReader() {
  if (!els.focusReaderModal) return;
  els.btnCloseFocusReader?.addEventListener('click', closeFocusReader);
  els.focusReaderModal.addEventListener('click', (e) => {
    if (e.target === els.focusReaderModal) closeFocusReader();
  });

  els.btnFocusSpeak?.addEventListener('click', () => {
    if (!('speechSynthesis' in window) || !state.board || !focusReaderNodeId) return;
    if (els.btnFocusSpeak.classList.contains('is-speaking')) {
      stopFocusSpeech();
      return;
    }
    const node = (state.board.nodes || []).find((n) => n.id === focusReaderNodeId);
    if (!node) return;
    const text = cleanAnswerForMarkdown(node.answerRaw || '')
      .replace(/[#*`>_~[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return;
    stopFocusSpeech();
    const utter = new SpeechSynthesisUtterance(`${node.question || ''}。${text}`);
    utter.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
    utter.onend = () => stopFocusSpeech();
    utter.onerror = () => stopFocusSpeech();
    els.btnFocusSpeak.classList.add('is-speaking');
    els.btnFocusSpeak.textContent = '⏹ 停止';
    window.speechSynthesis.speak(utter);
  });

  window.addEventListener('pagehide', stopFocusSpeech);

  els.btnExportBoardJson?.addEventListener('click', downloadBoardJson);
  els.btnImportBoardJson?.addEventListener('click', () => els.boardJsonFileInput?.click());
  els.boardJsonFileInput?.addEventListener('change', async () => {
    const file = els.boardJsonFileInput.files?.[0];
    els.boardJsonFileInput.value = '';
    if (file) await importBoardJsonFile(file);
  });

  const stepNode = (delta) => {
    if (!state.board || !focusReaderNodeId) return;
    const nodes = state.board.nodes || [];
    const idx = nodes.findIndex((n) => n.id === focusReaderNodeId);
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < nodes.length) {
      focusReaderNodeId = nodes[nextIdx].id;
      renderFocusReader();
    }
  };

  els.btnFocusPrev?.addEventListener('click', () => stepNode(-1));
  els.btnFocusNext?.addEventListener('click', () => stepNode(1));

  els.focusReaderBody?.addEventListener('click', async (e) => {
    const btn = /** @type {HTMLElement | null} */ (e.target instanceof Element ? e.target.closest('button[data-action]') : null);
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    if (action === 'toggle-code-wrap') {
      const block = btn.closest('.qf-code-block');
      if (block) {
        const wrapped = block.classList.toggle('is-wrap');
        btn.classList.toggle('is-active', wrapped);
      }
      return;
    }
    if (action === 'copy-code') {
      const codeText = btn.closest('.qf-code-block')?.querySelector('pre > code')?.textContent || '';
      if (!codeText) return;
      try {
        await navigator.clipboard.writeText(codeText);
        btn.textContent = '✓ 已复制';
        btn.classList.add('is-copied');
        setTimeout(() => {
          btn.textContent = '复制';
          btn.classList.remove('is-copied');
        }, 1800);
      } catch {
        showToast('复制失败，请手动复制');
      }
    }
  });

  window.addEventListener('keydown', (e) => {
    if (els.focusReaderModal.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeFocusReader();
    } else if (e.key === 'ArrowLeft' && !isEditableElement(e.target)) {
      e.preventDefault();
      stepNode(-1);
    } else if (e.key === 'ArrowRight' && !isEditableElement(e.target)) {
      e.preventDefault();
      stepNode(1);
    }
  });
}

function openShortcutsModal() {
  if (!els.shortcutsModal) return;
  els.shortcutsModal.hidden = false;
  els.shortcutsModal.setAttribute('aria-hidden', 'false');
}

function closeShortcutsModal() {
  if (!els.shortcutsModal) return;
  els.shortcutsModal.hidden = true;
  els.shortcutsModal.setAttribute('aria-hidden', 'true');
}

function bindShortcutsModal() {
  els.btnDownloadBoardSvg?.addEventListener('click', downloadBoardSvg);
  els.btnZoomHelp?.addEventListener('click', () => {
    if (els.shortcutsModal?.hidden) openShortcutsModal();
    else closeShortcutsModal();
  });
  els.btnCloseShortcuts?.addEventListener('click', closeShortcutsModal);
  els.shortcutsModal?.addEventListener('click', (e) => {
    if (e.target === els.shortcutsModal) closeShortcutsModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.shortcutsModal && !els.shortcutsModal.hidden) {
      e.preventDefault();
      closeShortcutsModal();
      return;
    }
    if (isEditableElement(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      if (els.shortcutsModal && !els.shortcutsModal.hidden) {
        e.preventDefault();
        closeShortcutsModal();
        return;
      }
      if (
        !els.cmdPaletteModal?.hidden ||
        !els.authModal?.hidden ||
        !els.settingsModal?.hidden ||
        !els.shareModal?.hidden ||
        !els.focusReaderModal?.hidden
      ) {
        return;
      }
      e.preventDefault();
      openShortcutsModal();
    }
  });
}

function bindStarterPromptPills() {
  if (!els.starterPromptPills) return;
  els.starterPromptPills.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement | null} */ (
      e.target instanceof Element ? e.target.closest('.qf-starter-pill[data-prompt]') : null
    );
    if (!btn) return;
    const tpl = btn.getAttribute('data-prompt') || '';
    if (!tpl) return;
    els.trunkQuestionInput.value = tpl;
    els.trunkQuestionInput.focus();
    const caretPos = tpl.indexOf('「」');
    if (caretPos >= 0) {
      els.trunkQuestionInput.setSelectionRange(caretPos + 1, caretPos + 1);
    }
  });
}

function bindBoardSearch() {
  if (!els.boardSearchInput) return;
  els.boardSearchInput.addEventListener('input', () => renderSidebarBoards());
  els.btnClearBoardSearch?.addEventListener('click', () => {
    els.boardSearchInput.value = '';
    renderSidebarBoards();
    els.boardSearchInput.focus();
  });
}

/* -------------------------------------------------------------------------- */
/* Bootstrap                                                                  */
/* -------------------------------------------------------------------------- */

async function bootstrap() {
  bindEvents();
  bindSelectionAskPopover();
  bindMinimapEvents();
  bindCommandPalette();
  bindZoomHud();
  bindKeypointDrawer();
  bindFocusReader();
  bindShortcutsModal();
  bindStarterPromptPills();
  bindBoardSearch();
  try {
    const [rt, data] = await Promise.all([
      apiFetch('/api/runtime').catch(() => ({ mode: 'host' })),
      apiFetch('/api/bootstrap'),
    ]);
    state.runtime = {
      ...state.runtime,
      ...(rt && typeof rt === 'object' ? rt : {}),
    };
    state.models = data.models?.models || [];
    state.defaultModel = data.models?.defaultModel || null;
    state.boards = data.boards || [];
    state.board = data.activeBoard || null;

    applyViewportTransform();
    reconcileBoardDom();
    if (state.board) {
      connectSse(state.board.id);
    }
    void loadCases();

    // Handle same-tab OAuth fallback return (`?td=connected|cancelled|error`)
    const params = new URLSearchParams(window.location.search);
    const tdFlag = params.get('td');
    if (tdFlag) {
      params.delete('td');
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
      if (tdFlag === 'connected') {
        await refreshWebAccountAndModels({ autoSelectProviderId: 'user-tokendance' });
        showToast('TokenDance 授权成功！已切换至 TokenDance 模型');
      } else if (tdFlag === 'cancelled') {
        showToast('已取消 TokenDance 授权');
      } else if (tdFlag === 'error') {
        showToast('TokenDance 授权失败，请重试');
      }
    } else if (!onboarding.hasSeen()) {
      setTimeout(() => onboarding.start({ force: false }), 450);
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : '初始化画布失败', 5000);
  }
}

void bootstrap();
