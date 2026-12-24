// @ts-check
/**
 * Public Case Reader (`/s/:code`).
 *
 * 只读页面：读取 `/api/cases/:code` 的快照，按「主线脊柱 + 旁路追问」重排成可扫描的案例长页。
 * 不加载画布交互层（无套索、无提问），因此分享链接可以在任何浏览器里打开展示。
 */
import { hydrateIntelligentUi } from './intelligent-ui.mjs';
import { escapeHtml, renderAnswerHtml } from './kp-parser.mjs';

const els = {
  hero: /** @type {HTMLElement} */ (document.getElementById('caseHero')),
  body: /** @type {HTMLElement} */ (document.getElementById('caseBody')),
  codeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('caseCodeBtn')),
  footCode: /** @type {HTMLElement} */ (document.getElementById('caseFootCode')),
  copyLink: /** @type {HTMLButtonElement} */ (document.getElementById('btnCaseCopyLink')),
  importBtn: /** @type {HTMLButtonElement} */ (document.getElementById('btnCaseImport')),
  toast: /** @type {HTMLElement} */ (document.getElementById('caseToast')),
};

/** @type {string} */
let currentCode = '';
/** @type {any} */
let currentSnapshot = null;
/** @type {string} */
let currentTitle = '';

let toastTimer = null;
/** @param {string} text */
function showToast(text, durationMs = 2600) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, durationMs);
}

/** @param {string} text */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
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

function readCode() {
  // Canonical `/s/<code>`, long alias `/share/<code>`: both are served by this same shell.
  const m = location.pathname.match(
    /\/(?:s|share)\/(QF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4})/i,
  );
  if (m) return m[1].toUpperCase();
  const query = new URLSearchParams(location.search).get('code');
  return query ? query.toUpperCase() : '';
}

/** @param {number} ms */
function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderAttachmentChips(node) {
  const list = Array.isArray(node?.attachments) ? node.attachments : [];
  if (list.length === 0) return '';
  return `<div class="qf-att-chips">${list
    .map((a) => `<span class="qf-att-chip">${a.kind === 'image' ? '🖼' : '📄'} ${escapeHtml(a.name || '附件')}</span>`)
    .join('')}</div>`;
}

/**
 * Render one answer block: keypoints stay highlighted but are not clickable on a read-only page.
 * @param {any} node
 */
function answerHtml(node) {
  const raw = String(node.answerRaw || '');
  if (!raw.trim()) {
    return '<p class="qf-case-answer-empty">该节点尚未生成回答。</p>';
  }
  return renderAnswerHtml(raw, { interactive: false });
}

/**
 * @param {any[]} allNodes
 * @param {string} trunkId
 */
function buildBranchForest(allNodes, trunkId) {
  const branches = allNodes.filter((n) => n.kind === 'branch' && n.trunkRootId === trunkId);
  /** @type {Map<string | null, any[]>} */
  const byParent = new Map();
  for (const b of branches) {
    const key = b.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)?.push(b);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
  }

  /**
   * @param {string} parentId
   * @param {number} depth
   */
  function renderChildren(parentId, depth) {
    const list = byParent.get(parentId) || [];
    if (list.length === 0) return '';
    return `<div class="qf-case-branches qf-case-depth-${Math.min(depth, 3)}">${list
      .map(
        (b) => `
        <article class="qf-case-branch">
          <div class="qf-case-branch-head">
            ${b.anchorKeypoint ? `<span class="qf-badge anchor-tag">考点：${escapeHtml(b.anchorKeypoint)}</span>` : '<span class="qf-badge branch-tag">旁路追问</span>'}
            <span class="qf-badge iso-tag">复用上文 · 不进主线</span>
          </div>
          <div class="qf-case-question">${escapeHtml(b.question || '')}</div>
          <div class="qf-case-answer">${answerHtml(b)}</div>
        </article>
        ${renderChildren(b.id, depth + 1)}
      `,
      )
      .join('')}</div>`;
  }

  return renderChildren(trunkId, 1);
}

/**
 * @param {any} payload
 */
function render(payload) {
  const meta = payload.case;
  const snapshot = payload.snapshot || {};
  currentSnapshot = snapshot;
  currentTitle = meta.title;
  const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  const trunks = nodes
    .filter((n) => n.kind === 'trunk')
    .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));

  document.title = `${meta.title} · QuestionFlow 案例 ${meta.code}`;
  els.codeBtn.textContent = meta.code;
  els.footCode.textContent = meta.code;

  els.hero.innerHTML = `
    <div class="qf-case-code-line">
      <span class="qf-case-code-pill">${escapeHtml(meta.code)}</span>
      <span class="qf-case-code-note">账号 + 任务哈希派生的唯一案例码</span>
    </div>
    <h1 class="qf-case-title">${escapeHtml(meta.title)}</h1>
    <p class="qf-case-summary">${escapeHtml(meta.summary || '')}</p>
    <div class="qf-case-meta">
      <span>发布者 <b>${escapeHtml(meta.publisher?.handle || '—')}</b></span>
      <span class="qf-sep">·</span>
      <span>主线 <b>${meta.stats?.trunks ?? 0}</b></span>
      <span class="qf-sep">·</span>
      <span>旁路小段 <b>${meta.stats?.branches ?? 0}</b></span>
      <span class="qf-sep">·</span>
      <span>考点 <b>${meta.stats?.keypoints ?? 0}</b></span>
      <span class="qf-sep">·</span>
      <span>并入 <b>${meta.stats?.merges ?? 0}</b></span>
      <span class="qf-sep">·</span>
      <span>浏览 <b>${meta.views ?? 0}</b> · 导入 <b>${meta.imports ?? 0}</b></span>
      <span class="qf-sep">·</span>
      <span>更新于 ${formatTime(meta.updatedAtMs)}</span>
    </div>
    ${(meta.tags || []).length ? `<div class="qf-case-tags">${meta.tags.map((t) => `<span class="qf-share-tag">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
  `;

  if (trunks.length === 0) {
    els.body.innerHTML = '<div class="qf-case-empty-block">这份案例还没有主线内容。</div>';
    return;
  }

  els.body.innerHTML = trunks
    .map((t, i) => {
      const merged = Array.isArray(t.mergedFromIds) ? t.mergedFromIds.length : 0;
      return `
      <section class="qf-case-chapter">
        <article class="qf-case-trunk">
          <div class="qf-case-trunk-head">
            <span class="qf-badge trunk-idx">主线 ${String(i + 1).padStart(2, '0')}</span>
            ${merged > 0 ? `<span class="qf-badge merge-tag">⎇ 已从 ${merged} 个小段${t.mergeMode === 'raw' ? '原文并入' : 'Squash 并入'}</span>` : ''}
          </div>
          <div class="qf-case-question">${renderAttachmentChips(t)}${escapeHtml(t.question || '')}</div>
          <div class="qf-case-answer">${answerHtml(t)}</div>
        </article>
        ${buildBranchForest(nodes, t.id)}
      </section>
    `;
    })
    .join('');

  hydrateIntelligentUi(els.body, {
    theme: snapshot.cover?.theme === 'marker' ? 'marker' : 'blueprint',
    interactive: false,
  });
}

function renderError(code) {
  els.hero.innerHTML = `
    <h1 class="qf-case-title">案例不存在或已取消分享</h1>
    <p class="qf-case-summary">分享码 <code>${escapeHtml(code || '—')}</code> 没有对应的公开快照。让发布者重新点一次「保存并分享」即可再生效（码不会变）。</p>
  `;
  els.body.innerHTML = '<div class="qf-case-empty-block"><a href="/board">打开 QuestionFlow 工作台</a></div>';
}

async function load() {
  const code = readCode();
  currentCode = code;
  if (!code) {
    renderError('');
    return;
  }
  els.codeBtn.textContent = code;
  try {
    // Count at most one view per browser tab session, so refreshing does not inflate stats
    const seenKey = `qf-case-viewed:${code}`;
    const firstView = !sessionStorage.getItem(seenKey);
    const res = await fetch(`/api/cases/${encodeURIComponent(code)}${firstView ? '?view=1' : ''}`);
    if (!res.ok) {
      renderError(code);
      return;
    }
    const payload = await res.json();
    render(payload);
    if (firstView) {
      try {
        sessionStorage.setItem(seenKey, '1');
      } catch {}
    }
  } catch {
    renderError(code);
  }
}

els.codeBtn.addEventListener('click', async () => {
  if (!currentCode) return;
  const ok = await copyText(currentCode);
  showToast(ok ? `已复制分享码 ${currentCode}` : '复制失败，请手动选中分享码');
});

els.copyLink.addEventListener('click', async () => {
  if (!currentCode) return;
  const ok = await copyText(location.href);
  showToast(ok ? '已复制案例链接' : '复制失败，请手动复制地址栏链接');
});

els.importBtn.addEventListener('click', async () => {
  if (!currentCode) return;
  els.importBtn.disabled = true;
  const label = els.importBtn.textContent;
  els.importBtn.textContent = '导入中…';
  try {
    const res = await fetch(`/api/cases/${encodeURIComponent(currentCode)}/import`, { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    showToast('已导入为新画布，正在打开工作台…');
    setTimeout(() => {
      location.href = '/board';
    }, 700);
  } catch {
    showToast('导入失败，请稍后重试');
    els.importBtn.disabled = false;
    els.importBtn.textContent = label;
  }
});

els.body.addEventListener('click', async (e) => {
  const btn = e.target instanceof Element ? e.target.closest('button[data-action]') : null;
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
    const ok = await copyText(codeText);
    if (ok) {
      btn.textContent = '✓ 已复制';
      btn.classList.add('is-copied');
      setTimeout(() => {
        btn.textContent = '复制';
        btn.classList.remove('is-copied');
      }, 1800);
    }
  }
});

void load();
