// @ts-check
/**
 * First-Visit Interactive Onboarding Spotlight Tour & Animated SVG Guides for QuestionFlow.
 * Respects `prefers-reduced-motion` and persists completion in `localStorage`.
 */

const ONBOARDING_STORAGE_KEY = 'qf_onboarding_v1_done';

const ONBOARDING_STEPS = [
  {
    title: '点亮考点，随时旁路追问',
    body: '点击主线回答里高亮的荧光考点词，或点击卡片右侧「追问」，就能在旁边开一张隔离小卡深挖细节，完全不打乱主线进度。',
    getTarget: () =>
      document.querySelector('.qf-card.trunk .qf-kp') ||
      document.querySelector('.qf-card.trunk .qf-card-side-btn.is-fork') ||
      document.querySelector('.qf-card.trunk'),
    svg: `
      <svg viewBox="0 0 320 96" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="18" y="14" width="128" height="68" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
        <rect x="28" y="25" width="54" height="7" rx="3.5" fill="#dbeafe"/>
        <rect x="28" y="38" width="96" height="6" rx="3" fill="#e2e8f0"/>
        <rect x="28" y="51" width="52" height="16" rx="4" fill="#fef3c7" stroke="#f59e0b" stroke-width="1.2"/>
        <circle class="qf-ob-ripple" cx="54" cy="59" r="8" stroke="#d97706" stroke-width="1.6"/>
        <path class="qf-ob-fork-path" d="M 146 54 C 174 54, 174 48, 198 48" stroke="#d97706" stroke-width="2" stroke-linecap="round"/>
        <g class="qf-ob-branch-card">
          <rect x="200" y="20" width="102" height="56" rx="7" fill="#fffdf7" stroke="#f59e0b" stroke-width="1.5"/>
          <rect x="210" y="31" width="40" height="6" rx="3" fill="#fef3c7"/>
          <rect x="210" y="43" width="78" height="5" rx="2.5" fill="#cbd5e1"/>
          <rect x="210" y="54" width="62" height="5" rx="2.5" fill="#e2e8f0"/>
        </g>
      </svg>
    `,
  },
  {
    title: '按住右键画圈，把追问并回主线',
    body: '按住鼠标右键自由画圈框选需要的旁路小段（或右键轻点小卡），再通过底部合并栏一键 Squash 提炼并回下一轮主线。',
    getTarget: () =>
      document.querySelector('.qf-card.branch') || document.querySelector('.qf-card.trunk'),
    svg: `
      <svg viewBox="0 0 320 96" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="20" y="16" width="92" height="28" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.4"/>
        <rect x="20" y="56" width="92" height="28" rx="6" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.6"/>
        <rect x="176" y="14" width="106" height="28" rx="6" fill="#fffdf7" stroke="#d97706" stroke-width="1.4"/>
        <rect x="184" y="52" width="106" height="28" rx="6" fill="#fffdf7" stroke="#d97706" stroke-width="1.4"/>
        <rect class="qf-ob-lasso-loop" x="166" y="6" width="134" height="82" rx="20" fill="rgba(217,119,6,0.08)" stroke="#d97706" stroke-width="2" stroke-dasharray="6 4"/>
        <path class="qf-ob-merge-arrow" d="M 166 54 C 142 54, 138 70, 116 70" stroke="#7a5af5" stroke-width="2.2" stroke-dasharray="5 3" stroke-linecap="round"/>
      </svg>
    `,
  },
  {
    title: '左侧快捷轨：新建、消息与设置',
    body: '画布左侧常驻三个极简图标，鼠标滑过自动展开文字与快捷键：新建（Alt+N）、历史消息（Alt+H）、主页设置（Alt+,）。',
    expandRail: true,
    getTarget: (els) => els.quickRail,
    svg: `
      <svg viewBox="0 0 320 96" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="34" y="12" width="136" height="72" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>
        <rect class="qf-ob-rail-pill" x="42" y="19" width="120" height="16" rx="5" fill="#ffffff" stroke="#cbd5e1"/>
        <rect class="qf-ob-rail-pill d2" x="42" y="40" width="120" height="16" rx="5" fill="#ffffff" stroke="#cbd5e1"/>
        <rect class="qf-ob-rail-pill d3" x="42" y="61" width="120" height="16" rx="5" fill="#ffffff" stroke="#cbd5e1"/>
        <text x="54" y="30" font-size="9.5" fill="#161c2d" font-weight="600">+ 新建 · Alt+N</text>
        <text x="54" y="51" font-size="9.5" fill="#161c2d" font-weight="600">💬 消息 · Alt+H</text>
        <text x="54" y="72" font-size="9.5" fill="#161c2d" font-weight="600">⚙ 设置 · Alt+,</text>
        <rect x="192" y="20" width="96" height="56" rx="8" fill="#f8fafc" stroke="#dbe3ef" stroke-dasharray="4 3"/>
        <text x="206" y="52" font-size="10" fill="#64748b">纯净主画布视野</text>
      </svg>
    `,
  },
  {
    title: '直接发送推进主线，随时切换模型',
    body: '在主线卡片底部输入问题点击「发送」即可顺着主线继续深入；右上角可随时切换模型，Web 端还支持 TokenDance 一键接入与自定义 API。',
    getTarget: () =>
      document.querySelector('.qf-card.trunk:last-of-type .qf-card-forkbar') ||
      document.querySelector('.qf-topbar-right'),
    svg: `
      <svg viewBox="0 0 320 96" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="24" y="24" width="272" height="48" rx="10" fill="#ffffff" stroke="#93c5fd" stroke-width="1.5"/>
        <rect x="36" y="39" width="170" height="18" rx="6" fill="#f1f5f9"/>
        <rect x="44" y="45" width="94" height="6" rx="3" fill="#94a3b8"/>
        <g class="qf-ob-send-pulse">
          <rect x="220" y="36" width="60" height="24" rx="7" fill="#1d4ed8"/>
          <text x="237" y="52" font-size="11" fill="#ffffff" font-weight="700">发送</text>
        </g>
      </svg>
    `,
  },
];

/**
 * Create the onboarding tour controller bound to workspace DOM elements.
 * @param {{
 *   els: Record<string, any>,
 *   state: any,
 *   setHistoryDrawerOpen: (open: boolean) => void,
 *   closeSettingsModal: () => void,
 * }} deps
 */
export function createOnboardingController({ els, state, setHistoryDrawerOpen, closeSettingsModal }) {
  function hasSeen() {
    try {
      return localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function markDone() {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } catch {}
  }

  function positionStep() {
    if (!state.onboardingActive) return;
    const step = ONBOARDING_STEPS[state.onboardingStep];
    if (!step) return;

    els.quickRail.classList.toggle('is-tour-expanded', Boolean(step.expandRail));

    const targetEl = /** @type {HTMLElement | null} */ (step.getTarget(els));
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardW = Math.min(352, vw - 28);
    const cardH = Math.max(255, els.onboardingCard.offsetHeight || 275);

    let spotRect = { left: vw / 2 - 140, top: vh / 2 - 60, width: 280, height: 120 };
    if (targetEl) {
      const r = targetEl.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        const pad = 8;
        spotRect = {
          left: Math.max(6, r.left - pad),
          top: Math.max(6, r.top - pad),
          width: Math.min(vw - 12, r.width + pad * 2),
          height: Math.min(vh - 12, r.height + pad * 2),
        };
      }
    }

    els.onboardingSpotlight.style.left = `${Math.round(spotRect.left)}px`;
    els.onboardingSpotlight.style.top = `${Math.round(spotRect.top)}px`;
    els.onboardingSpotlight.style.width = `${Math.round(spotRect.width)}px`;
    els.onboardingSpotlight.style.height = `${Math.round(spotRect.height)}px`;

    const gap = 14;
    let cardLeft = 0;
    let cardTop = 0;
    if (spotRect.left + spotRect.width + gap + cardW <= vw - 14) {
      cardLeft = spotRect.left + spotRect.width + gap;
      cardTop = spotRect.top;
    } else if (spotRect.top + spotRect.height + gap + cardH <= vh - 14) {
      cardLeft = spotRect.left;
      cardTop = spotRect.top + spotRect.height + gap;
    } else if (spotRect.left - gap - cardW >= 14) {
      cardLeft = spotRect.left - gap - cardW;
      cardTop = spotRect.top;
    } else if (spotRect.top - gap - cardH >= 14) {
      cardLeft = spotRect.left;
      cardTop = spotRect.top - gap - cardH;
    } else {
      cardLeft = Math.round((vw - cardW) / 2);
      cardTop = Math.round(Math.max(16, vh - cardH - 24));
    }

    cardLeft = Math.max(14, Math.min(vw - cardW - 14, Math.round(cardLeft)));
    cardTop = Math.max(14, Math.min(vh - cardH - 14, Math.round(cardTop)));

    els.onboardingCard.style.left = `${cardLeft}px`;
    els.onboardingCard.style.top = `${cardTop}px`;
  }

  function renderStep() {
    const total = ONBOARDING_STEPS.length;
    const idx = Math.max(0, Math.min(total - 1, state.onboardingStep));
    state.onboardingStep = idx;
    const step = ONBOARDING_STEPS[idx];

    els.onboardingStepBadge.textContent = `${idx + 1} / ${total}`;
    els.onboardingDots.innerHTML = ONBOARDING_STEPS.map(
      (_, i) => `<span class="qf-onboarding-dot${i === idx ? ' is-active' : ''}"></span>`,
    ).join('');
    els.onboardingVisual.innerHTML = step.svg;
    els.onboardingTitle.textContent = step.title;
    els.onboardingBody.textContent = step.body;
    els.btnOnboardingPrev.hidden = idx === 0;
    els.btnOnboardingNext.textContent = idx === total - 1 ? '开始探索' : '下一步';

    positionStep();
    if (step.expandRail) {
      setTimeout(positionStep, 170);
    }
  }

  function start({ force = false } = {}) {
    if (!force && hasSeen()) return;
    if (
      !force &&
      (!els.authModal.hidden || !els.quotaModal.hidden || !els.settingsModal.hidden || !els.apiConfigModal.hidden)
    ) {
      return;
    }
    setHistoryDrawerOpen(false);
    closeSettingsModal();
    state.onboardingActive = true;
    state.onboardingStep = 0;
    els.onboardingOverlay.hidden = false;
    els.onboardingOverlay.setAttribute('aria-hidden', 'false');
    renderStep();
  }

  function close({ saveDone = true } = {}) {
    if (!state.onboardingActive) return;
    state.onboardingActive = false;
    els.quickRail.classList.remove('is-tour-expanded');
    els.onboardingOverlay.hidden = true;
    els.onboardingOverlay.setAttribute('aria-hidden', 'true');
    if (saveDone) markDone();
  }

  function bindEvents() {
    els.btnReplayOnboarding.addEventListener('click', () => start({ force: true }));
    els.btnOnboardingSkip.addEventListener('click', () => close({ saveDone: true }));
    els.btnOnboardingPrev.addEventListener('click', () => {
      if (state.onboardingStep > 0) {
        state.onboardingStep -= 1;
        renderStep();
      }
    });
    els.btnOnboardingNext.addEventListener('click', () => {
      if (state.onboardingStep >= ONBOARDING_STEPS.length - 1) {
        close({ saveDone: true });
      } else {
        state.onboardingStep += 1;
        renderStep();
      }
    });
    window.addEventListener('resize', () => {
      if (state.onboardingActive) positionStep();
    });
  }

  return {
    hasSeen,
    start,
    close,
    positionStep,
    bindEvents,
  };
}
