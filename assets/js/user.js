import { apiRequest, downloadAuthenticatedFile } from './api.js';
import {
  esc, formatBytes, formatDateTime, matchTone, showToast,
  openFullInsightDrawer, downloadCsv, openBlockingAlert, openLimitationsModal, mapRuntimeErrorAlert,
} from './ui.js';
import { getLimits, loadLimitationsConfig, validateClientFiles } from '../../config/limitations.js';
import { renderResumeBankView } from './resumeBank.js?v=20261226e';

const USER_TABS = [
  { id: 'screening', label: 'Resume Screening', hash: '#/user', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
  { id: 'edit', label: 'Resume Edit', hash: '#/user/edit', icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z' },
  { id: 'tenders', label: 'Tenders', hash: '#/user/tenders', icon: 'M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4' },
  { id: 'resume-bank', label: 'Resume Bank', hash: '#/user/resume-bank', icon: 'M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4' },
];

export function renderUserPortal(container, currentUser, activeTab = 'screening') {
  const validTabs = USER_TABS.map((t) => t.id);
  let collapsed = false;
  try { collapsed = localStorage.getItem('talentlens_user_sidebar_collapsed') === '1'; } catch {}

  const state = {
    tab: validTabs.includes(activeTab) ? activeTab : 'screening',
    collapsed,
    jdFile: null,
    screenResumes: [],
    screenViolation: null, // persistent inline alert when upload guard triggers
    lastBatch: null,
    editFiles: [],
    editViolation: null,
  };

  container.innerHTML = `
    <div class="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col lg:flex-row gap-6">
      <!-- Collapsible Left Navigation Panel (Sidebar) -->
      <aside id="user-sidebar" class="${state.collapsed ? 'lg:w-16' : 'lg:w-64'} shrink-0 transition-all duration-200">
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-2.5 sticky top-20 flex flex-col gap-2">
          <div class="flex items-center ${state.collapsed ? 'justify-center' : 'justify-between'} px-2 py-2 border-b border-slate-100">
            <div class="${state.collapsed ? 'hidden' : ''} min-w-0">
              <span class="text-[10px] font-bold uppercase tracking-wider text-brand-600">Recruiter Workspace</span>
              <div class="font-display font-bold text-sm text-navy-900 mt-0.5 truncate">${esc(currentUser.full_name)}</div>
            </div>
            <button type="button" id="btn-toggle-user-sidebar" title="${state.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-label="Toggle navigation sidebar" class="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 flex items-center justify-center shrink-0 transition">
              <svg id="user-sidebar-chevron" class="w-4 h-4 transition-transform ${state.collapsed ? 'rotate-180' : ''}" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 19l-7-7 7-7m8 14l-7-7 7-7"/></svg>
            </button>
          </div>

          <nav class="space-y-1" id="user-sidebar-nav" aria-label="User portal navigation">
            ${USER_TABS.map((t) => `
              <button type="button" data-user-tab="${t.id}" title="${esc(t.label)}" class="sidebar-link ${state.tab === t.id ? 'active' : ''} ${state.collapsed ? 'justify-center !px-2' : ''}">
                <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="${t.icon}"/></svg>
                <span class="user-nav-label ${state.collapsed ? 'hidden' : ''} truncate">${esc(t.label)}</span>
              </button>
            `).join('')}
          </nav>

          <div class="pt-2 border-t border-slate-100">
            <button type="button" id="btn-user-limitations" title="Known Limitations" class="w-full flex items-center ${state.collapsed ? 'justify-center px-2' : 'gap-2 px-3'} py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs font-semibold hover:bg-amber-100 transition">
              <svg class="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z"/></svg>
              <span class="user-nav-label ${state.collapsed ? 'hidden' : ''}">Known Limitations</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Main Workspace Panel -->
      <section class="flex-1 min-w-0 space-y-5">
        <div id="user-portal-body"></div>
      </section>
    </div>
  `;

  const sidebarEl = container.querySelector('#user-sidebar');
  const toggleBtn = container.querySelector('#btn-toggle-user-sidebar');
  const chevronEl = container.querySelector('#user-sidebar-chevron');
  const bodyEl = container.querySelector('#user-portal-body');
  const tabBtns = container.querySelectorAll('[data-user-tab]');
  container.querySelector('#btn-user-limitations').addEventListener('click', () => openLimitationsModal(getLimits()));

  function applyCollapseUi() {
    sidebarEl.classList.toggle('lg:w-16', state.collapsed);
    sidebarEl.classList.toggle('lg:w-64', !state.collapsed);
    chevronEl.classList.toggle('rotate-180', state.collapsed);
    toggleBtn.title = state.collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    container.querySelectorAll('.user-nav-label').forEach((el) => el.classList.toggle('hidden', state.collapsed));
    tabBtns.forEach((b) => {
      b.classList.toggle('justify-center', state.collapsed);
      b.classList.toggle('!px-2', state.collapsed);
    });
    const hdr = sidebarEl.querySelector('.border-b');
    if (hdr) {
      hdr.classList.toggle('justify-center', state.collapsed);
      hdr.classList.toggle('justify-between', !state.collapsed);
      const info = hdr.querySelector('div');
      if (info) info.classList.toggle('hidden', state.collapsed);
    }
    const limBtn = container.querySelector('#btn-user-limitations');
    if (limBtn) {
      limBtn.classList.toggle('justify-center', state.collapsed);
      limBtn.classList.toggle('px-2', state.collapsed);
      limBtn.classList.toggle('px-3', !state.collapsed);
    }
  }

  toggleBtn.addEventListener('click', () => {
    state.collapsed = !state.collapsed;
    try { localStorage.setItem('talentlens_user_sidebar_collapsed', state.collapsed ? '1' : '0'); } catch {}
    applyCollapseUi();
  });

  function switchTab(tab, pushHash = false) {
    state.tab = validTabs.includes(tab) ? tab : 'screening';
    tabBtns.forEach((b) => b.classList.toggle('active', b.dataset.userTab === state.tab));
    if (pushHash) {
      const target = USER_TABS.find((t) => t.id === state.tab)?.hash || '#/user';
      if (location.hash !== target) history.replaceState(null, '', target);
    }
    if (state.tab === 'screening') renderScreeningView();
    else if (state.tab === 'edit') renderResumeEditView();
    else if (state.tab === 'tenders') renderTendersView();
    else renderResumeBankView(bodyEl);
  }

  tabBtns.forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.userTab, true)));

  function renderTendersView() {
    bodyEl.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div class="px-5 py-3 border-b border-slate-200/80 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 class="font-display font-bold text-base text-navy-900">Government Tenders Radar</h2>
            <p class="text-xs text-slate-500">AP &amp; Telangana eProcurement tenders with new-row highlights and sortable columns.</p>
          </div>
          <a href="/tenders/" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 transition">
            Open Full Page &#8599;
          </a>
        </div>
        <iframe src="/tenders/?embed=1" title="GovTender AI — Tenders Portal" class="w-full border-0 bg-slate-50" style="min-height: 78vh;"></iframe>
      </div>
    `;
  }

  // =========================================================================
  // 1. RESUME SCREENING
  // =========================================================================
  async function renderScreeningView() {
    const limits = await loadLimitationsConfig();

    bodyEl.innerHTML = `
      <div class="space-y-6">
        <!-- Active LLM Status Banner -->
        <div id="provider-status-bar" class="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs flex items-center justify-between gap-3">
          <span class="text-slate-500">Checking active LLM provider configuration...</span>
        </div>

        <!-- Transparent Upload & Hosting Limits Strip -->
        <div class="rounded-xl border border-slate-200 bg-slate-100/70 px-4 py-3 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span><strong>Allowed:</strong> <span class="font-mono">${esc(limits.allowed_dot_extensions.join(', '))}</span> <span class="text-rose-700 font-semibold">(legacy .doc blocked)</span></span>
            <span><strong>Batch Cap:</strong> Max <strong>${esc(limits.max_screening_batch_size)}</strong> resumes <span class="text-slate-500">(recommended ${esc(limits.recommended_batch_min)}–${esc(limits.recommended_batch_max)})</span></span>
            <span><strong>Size Cap:</strong> ${esc(limits.max_file_size_mb)} MB/file • ${esc(limits.max_total_upload_mb)} MB total</span>
            <span><strong>Context Caps:</strong> ${(limits.truncation.jd_parse_chars / 1000).toFixed(0)}k JD / ${(limits.truncation.eval_resume_chars / 1000).toFixed(0)}k resume chars</span>
          </div>
          <button type="button" data-open-limitations class="text-brand-700 font-semibold hover:underline shrink-0">View All Limitations →</button>
        </div>

        <!-- Upload Form Card -->
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-6">
          <div>
            <h2 class="font-display font-bold text-lg text-navy-900">Multi-Perspective AI Resume Screening</h2>
            <p class="text-xs sm:text-sm text-slate-500 mt-0.5">Upload one text-based Job Description and up to ${esc(limits.max_screening_batch_size)} resumes (${esc(limits.allowed_dot_extensions.join(', '))}). TalentLens AI evaluates every candidate through 6 grounded stakeholder perspectives and persists all insights to SQLite.</p>
          </div>

          <!-- Persistent Inline Upload Violation Banner -->
          <div id="screen-violation-banner" class="hidden rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900" role="alert"></div>

          <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <!-- Single JD Upload -->
            <div>
              <label class="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">1. Job Description (1 File: .pdf / .docx / .txt • Max ${esc(limits.max_file_size_mb)} MB)</label>
              <div id="jd-dropzone" class="dropzone rounded-2xl p-6 text-center cursor-pointer bg-slate-50/50">
                <input id="jd-input" type="file" accept=".pdf,.docx,.txt" class="hidden" />
                <div class="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 mx-auto flex items-center justify-center mb-2.5">
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                </div>
                <div class="text-sm font-semibold text-navy-900">Drop Job Description here or click to browse</div>
                <div class="text-xs text-slate-500 mt-1">Text-based PDF, DOCX, or TXT only (scanned PDFs &amp; .doc rejected)</div>
              </div>
              <div id="jd-selected" class="mt-2.5"></div>
            </div>

            <!-- Multiple Resumes Upload -->
            <div>
              <div class="flex items-center justify-between mb-2">
                <label class="block text-xs font-bold uppercase tracking-wider text-slate-600">2. Candidate Resumes (Max ${esc(limits.max_screening_batch_size)} / Batch)</label>
                <span id="screen-count-badge" class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">0 / ${esc(limits.max_screening_batch_size)} queued</span>
              </div>
              <div id="resumes-dropzone" class="dropzone rounded-2xl p-6 text-center cursor-pointer bg-slate-50/50">
                <input id="resumes-input" type="file" multiple accept=".pdf,.docx,.txt" class="hidden" />
                <div class="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 mx-auto flex items-center justify-center mb-2.5">
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/></svg>
                </div>
                <div class="text-sm font-semibold text-navy-900">Drop up to ${esc(limits.max_screening_batch_size)} resumes here or click to browse</div>
                <div class="text-xs text-slate-500 mt-1">Recommended ${esc(limits.recommended_batch_min)}–${esc(limits.recommended_batch_max)} per run to avoid ${esc(limits.hosting_guidance.php_timeout_window_sec)} hosting timeouts</div>
              </div>
              <div id="resumes-selected" class="mt-2.5 flex flex-wrap gap-1.5"></div>
            </div>
          </div>

          <div id="screen-error-box" class="hidden rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert"></div>

          <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div class="text-xs text-slate-500">
              All evaluations run live via the Admin-configured LLM API (1 + N calls) — zero mock scores.
            </div>
            <button type="button" id="btn-run-screening" class="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition">
              <span>Run 6-Perspective AI Screening</span>
            </button>
          </div>
        </div>

        <!-- Current Screening Batch Results (preserved across errors) -->
        <div id="screening-batch-results"></div>

        <!-- Recent Screenings History -->
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div class="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h3 class="font-display font-bold text-sm text-navy-900">Your Recent Screening History</h3>
            <button type="button" id="btn-refresh-history" class="text-xs font-semibold text-brand-600 hover:underline">Refresh</button>
          </div>
          <div id="screening-history-table" class="p-4 text-xs text-slate-500">Loading history...</div>
        </div>
      </div>
    `;

    bodyEl.querySelectorAll('[data-open-limitations]').forEach((b) => b.addEventListener('click', () => openLimitationsModal(getLimits())));

    // Check active provider status
    apiRequest('/user/provider-status').then((st) => {
      const bar = bodyEl.querySelector('#provider-status-bar');
      if (!bar) return;
      if (st.ready) {
        bar.className = 'rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 text-emerald-900';
        bar.innerHTML = `<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-emerald-500"></span><strong>${esc(st.message)}</strong></div><span class="text-emerald-700">Live LLM Evaluation Ready</span>`;
      } else {
        bar.className = 'rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 text-amber-900';
        bar.innerHTML = `<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><strong>${esc(st.message)}</strong></div>${currentUser.role === 'admin' ? '<a href="#/admin/llm" class="font-bold underline text-amber-950">Configure API Key →</a>' : '<span class="font-medium">Admin action required</span>'}`;
      }
    }).catch(() => {});

    const jdInput = bodyEl.querySelector('#jd-input');
    const jdDrop = bodyEl.querySelector('#jd-dropzone');
    const resInput = bodyEl.querySelector('#resumes-input');
    const resDrop = bodyEl.querySelector('#resumes-dropzone');
    const runBtn = bodyEl.querySelector('#btn-run-screening');
    const violationBanner = bodyEl.querySelector('#screen-violation-banner');

    function syncScreenViolationUI() {
      const lim = getLimits();
      const countBadge = bodyEl.querySelector('#screen-count-badge');
      if (countBadge) {
        countBadge.textContent = `${state.screenResumes.length} / ${lim.max_screening_batch_size} queued`;
        countBadge.className = state.screenResumes.length > lim.max_screening_batch_size
          ? 'text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700'
          : 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600';
      }

      if (state.screenViolation) {
        violationBanner.classList.remove('hidden');
        violationBanner.innerHTML = `
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="space-y-1 flex-1">
              <div class="font-bold flex items-center gap-2">
                <span>Upload Blocked: ${esc(state.screenViolation.title)}</span>
                <span class="px-1.5 py-0.5 rounded font-mono text-[10px] bg-white border border-rose-200">${esc(state.screenViolation.code)}</span>
              </div>
              <p>${esc(state.screenViolation.message)}</p>
              ${state.screenViolation.details?.length ? `<ul class="list-disc pl-4 space-y-0.5">${state.screenViolation.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
            </div>
            <button type="button" id="btn-clear-screen-violation" class="px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-rose-800 font-semibold hover:bg-rose-100 shrink-0">Dismiss &amp; Re-enable</button>
          </div>
        `;
        violationBanner.querySelector('#btn-clear-screen-violation')?.addEventListener('click', () => {
          state.screenViolation = null;
          syncScreenViolationUI();
        });
        runBtn.disabled = true;
      } else {
        violationBanner.classList.add('hidden');
        violationBanner.innerHTML = '';
        runBtn.disabled = false;
      }
    }

    const renderSelectedFiles = () => {
      const jdBox = bodyEl.querySelector('#jd-selected');
      jdBox.innerHTML = state.jdFile ? `
        <div class="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-brand-50 border border-brand-200 text-xs font-medium text-brand-800">
          <span>${esc(state.jdFile.name)}</span>
          <span class="text-brand-500">(${formatBytes(state.jdFile.size)})</span>
          <button type="button" id="clear-jd" class="text-brand-600 hover:text-rose-600 font-bold ml-1">×</button>
        </div>
      ` : '';
      jdBox.querySelector('#clear-jd')?.addEventListener('click', () => { state.jdFile = null; jdInput.value = ''; renderSelectedFiles(); });

      const resBox = bodyEl.querySelector('#resumes-selected');
      resBox.innerHTML = state.screenResumes.map((f, idx) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-medium text-indigo-800">
          <span class="truncate max-w-[180px]">${esc(f.name)}</span>
          <button type="button" data-rm-res="${idx}" class="text-indigo-500 hover:text-rose-600 font-bold">×</button>
        </span>
      `).join('');
      resBox.querySelectorAll('[data-rm-res]').forEach((b) => b.addEventListener('click', () => {
        state.screenResumes.splice(Number(b.dataset.rmRes), 1);
        renderSelectedFiles();
      }));
      syncScreenViolationUI();
    };

    bindDropzone(jdDrop, jdInput, async (files) => {
      const lim = getLimits();
      const { accepted, violations } = await validateClientFiles(files, { mode: 'jd', maxCount: 1, limits: lim });
      jdInput.value = '';
      if (violations.length) {
        const primary = violations[0];
        const details = violations.slice(1).map((v) => v.message);
        state.screenViolation = { code: primary.code, title: primary.title, message: primary.message, details };
        openBlockingAlert({
          code: primary.code,
          title: primary.title,
          message: primary.message,
          details,
          actionHint: `Upload 1 valid ${lim.allowed_dot_extensions.join(', ')} Job Description under ${lim.max_file_size_mb} MB.`,
        });
      } else if (accepted[0]) {
        state.jdFile = accepted[0];
        state.screenViolation = null;
      }
      renderSelectedFiles();
    });

    bindDropzone(resDrop, resInput, async (files) => {
      const lim = getLimits();
      const { accepted, violations } = await validateClientFiles(files, {
        existingFiles: state.screenResumes,
        mode: 'screening',
        limits: lim,
      });
      resInput.value = '';
      if (violations.length) {
        const primary = violations[0];
        const details = violations.slice(1).map((v) => v.message);
        state.screenViolation = { code: primary.code, title: primary.title, message: primary.message, details };
        openBlockingAlert({
          code: primary.code,
          title: primary.title,
          message: primary.message,
          details,
          actionHint: `Split large sets into batches of ${lim.recommended_batch_min}–${lim.max_screening_batch_size} resumes using only ${lim.allowed_dot_extensions.join(', ')} files (under ${lim.max_file_size_mb} MB each).`,
        });
      } else {
        state.screenResumes.push(...accepted);
        state.screenViolation = null;
      }
      renderSelectedFiles();
    });

    renderSelectedFiles();
    if (state.lastBatch) renderBatchResults(state.lastBatch);

    runBtn.addEventListener('click', async () => {
      const lim = getLimits();
      const errBox = bodyEl.querySelector('#screen-error-box');
      errBox.classList.add('hidden');
      if (state.screenViolation) return;
      if (!state.jdFile) return showToast('Please upload one Job Description file first.', 'warning');
      if (!state.screenResumes.length) return showToast('Please upload at least one candidate resume.', 'warning');
      if (state.screenResumes.length > lim.max_screening_batch_size) {
        const msg = `Batch contains ${state.screenResumes.length} resumes, exceeding the hard maximum of ${lim.max_screening_batch_size}.`;
        state.screenViolation = { code: 'BATCH_LIMIT_EXCEEDED', title: 'Batch Upload Limit Exceeded', message: msg, details: [] };
        syncScreenViolationUI();
        openBlockingAlert({ code: 'BATCH_LIMIT_EXCEEDED', title: 'Batch Upload Limit Exceeded', message: msg, actionHint: `Remove excess files to stay within ${lim.max_screening_batch_size} resumes.` });
        return;
      }

      runBtn.disabled = true;
      runBtn.innerHTML = `<span class="spinner"></span><span>Analyzing JD &amp; Screening ${state.screenResumes.length} Resume(s)...</span>`;

      try {
        const fd = new FormData();
        fd.append('jd', state.jdFile);
        state.screenResumes.forEach((f) => fd.append('resumes[]', f));
        const res = await apiRequest('/user/screen', { method: 'POST', body: fd, isFormData: true });
        state.lastBatch = res;
        renderBatchResults(res);
        showToast(`Screened ${res.results.length} resume(s) successfully via ${res.provider.name}.`, 'success');
        loadScreeningHistory();
      } catch (err) {
        const mapped = mapRuntimeErrorAlert(err, lim);
        errBox.classList.remove('hidden');
        errBox.innerHTML = `
          <div class="flex flex-wrap items-center gap-2 font-bold mb-1">
            <span>${esc(mapped.title)}</span>
            <span class="px-1.5 py-0.5 rounded font-mono text-[10px] bg-white border border-rose-200">${esc(mapped.code)}</span>
          </div>
          <p class="text-xs">${esc(mapped.message)}</p>
          ${mapped.actionHint ? `<p class="text-xs mt-1 font-medium text-rose-900">Next step: ${esc(mapped.actionHint)}</p>` : ''}
        `;
        openBlockingAlert(mapped);
      } finally {
        runBtn.disabled = Boolean(state.screenViolation);
        runBtn.innerHTML = `<span>Run 6-Perspective AI Screening</span>`;
      }
    });

    bodyEl.querySelector('#btn-refresh-history').addEventListener('click', loadScreeningHistory);
    loadScreeningHistory();
  }

  function renderBatchResults(batch) {
    const slot = bodyEl.querySelector('#screening-batch-results');
    if (!slot) return;
    const { jd, results, errors, provider } = batch;
    slot.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div class="p-5 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="text-[11px] font-bold uppercase tracking-wider text-brand-600">Screening Complete • ${esc(provider.name)} (${esc(provider.model)})</div>
            <h3 class="font-display font-bold text-lg text-navy-900 mt-0.5">${esc(jd.role_title)} — ${esc(jd.company_name)}</h3>
            <div class="text-xs text-slate-600 mt-1 flex flex-wrap gap-x-4 gap-y-1">
              <span>Req. Exp: <strong>${esc(jd.required_experience_label)}</strong></span>
              <span>Package: <strong class="text-emerald-700">${esc(jd.offered_package)}</strong></span>
              <span>Location: <strong>${esc(jd.location)}</strong></span>
            </div>
            <div class="flex flex-wrap gap-1 mt-2">
              ${(jd.top_skills || []).map((s) => `<span class="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-medium text-slate-700">${esc(s)}</span>`).join('')}
            </div>
          </div>
          <button type="button" id="btn-export-batch-csv" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">Export Batch CSV</button>
        </div>

        ${errors?.length ? `
          <div class="px-5 py-3 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
            <strong>Partial Per-Resume Warnings (succeeded candidates preserved below):</strong> ${errors.map((e) => `${esc(e.filename)}: ${esc(e.error)}`).join(' | ')}
          </div>
        ` : ''}

        <div class="divide-y divide-slate-100">
          ${results.map((r) => {
            const t = matchTone(r.match_percentage);
            return `
              <div class="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 transition">
                <div class="space-y-1.5 flex-1">
                  <div class="flex flex-wrap items-center gap-2.5">
                    <span class="font-display font-bold text-base text-navy-900">${esc(r.candidate_name)}</span>
                    <span class="px-2.5 py-0.5 rounded-full text-xs font-bold border ${t.badge}">${esc(r.match_percentage)}% Match</span>
                    <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-navy-900 text-white">${esc(r.overall_verdict)}</span>
                  </div>
                  <div class="text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                    <span>Exp: <strong class="text-slate-700">${esc(r.candidate_experience_label)}</strong></span>
                    ${r.candidate_email ? `<span>Email: ${esc(r.candidate_email)}</span>` : ''}
                    ${r.candidate_phone ? `<span>Phone: ${esc(r.candidate_phone)}</span>` : ''}
                  </div>
                  <p class="text-xs text-slate-600 leading-relaxed max-w-3xl">${esc(r.executive_summary)}</p>
                  <div class="flex flex-wrap gap-1.5 pt-1">
                    ${(r.bonus_skills || []).slice(0, 4).map((s) => `<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px]">+ ${esc(s)}</span>`).join('')}
                    ${(r.additional_skills_required || []).slice(0, 3).map((s) => `<span class="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px]">Need: ${esc(s)}</span>`).join('')}
                  </div>
                </div>
                <div class="shrink-0">
                  <button type="button" data-batch-insight="${r.resume_id}" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 shadow-sm">Open Full 6-Perspective Insights</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    slot.querySelector('#btn-export-batch-csv')?.addEventListener('click', () => {
      downloadCsv(`TalentLens_Screening_${jd.company_name.replace(/[^a-z0-9]+/gi, '_')}.csv`,
        ['Candidate', 'Experience', 'Match %', 'Verdict', 'Email', 'Phone', 'Key Gaps', 'Bonus Skills', 'Additional Skills Required'],
        results.map((r) => [r.candidate_name, r.candidate_experience_label, `${r.match_percentage}%`, r.overall_verdict, r.candidate_email, r.candidate_phone, (r.key_gaps || []).join('; '), (r.bonus_skills || []).join('; '), (r.additional_skills_required || []).join('; ')])
      );
      showToast('Batch screening CSV exported.', 'success');
    });
    slot.querySelectorAll('[data-batch-insight]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          const payload = await apiRequest(`/user/screenings/${b.dataset.batchInsight}/insights`);
          openFullInsightDrawer(payload);
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
  }

  async function loadScreeningHistory() {
    const box = bodyEl.querySelector('#screening-history-table');
    if (!box) return;
    try {
      const data = await apiRequest('/user/screenings');
      if (!data.items.length) {
        box.innerHTML = '<div class="py-6 text-center text-slate-400">No previous screenings yet.</div>';
        return;
      }
      box.innerHTML = `
        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs data-table">
            <thead>
              <tr class="border-b border-slate-100">
                <th class="px-3 py-2.5">Candidate</th>
                <th class="px-3 py-2.5">JD Company &amp; Role</th>
                <th class="px-3 py-2.5">Exp</th>
                <th class="px-3 py-2.5">Match %</th>
                <th class="px-3 py-2.5">Date</th>
                <th class="px-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${data.items.map((row) => {
                const t = matchTone(row.match_percentage);
                return `
                  <tr>
                    <td class="px-3 py-2.5 font-semibold text-navy-900">${esc(row.candidate_name)}</td>
                    <td class="px-3 py-2.5">${esc(row.jd_company_name)} <span class="text-slate-400">/</span> ${esc(row.jd_role_title)}</td>
                    <td class="px-3 py-2.5 text-slate-600">${esc(row.candidate_experience_label)}</td>
                    <td class="px-3 py-2.5"><span class="px-2 py-0.5 rounded-full font-bold border ${t.badge}">${esc(row.match_percentage)}%</span></td>
                    <td class="px-3 py-2.5 text-slate-500">${formatDateTime(row.created_at)}</td>
                    <td class="px-3 py-2.5 text-right"><button type="button" data-hist-insight="${row.id}" class="text-brand-600 font-semibold hover:underline">Full Insight</button></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
      box.querySelectorAll('[data-hist-insight]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const payload = await apiRequest(`/user/screenings/${b.dataset.histInsight}/insights`);
            openFullInsightDrawer(payload);
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      box.innerHTML = `<div class="text-rose-600">${esc(e.message)}</div>`;
    }
  }

  // =========================================================================
  // 2. RESUME EDIT (Redaction + Visual IT Solutions Logo Stamping)
  // =========================================================================
  async function renderResumeEditView() {
    const limits = await loadLimitationsConfig();

    bodyEl.innerHTML = `
      <div class="space-y-6">
        <!-- Transparent Resume Edit Limitations Notice -->
        <div class="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div class="space-y-0.5">
            <div><strong>Enforced Limits:</strong> ${esc(limits.allowed_dot_extensions.join(', '))} only (legacy <span class="font-mono">.doc</span> blocked) • Max <strong>${esc(limits.max_edit_batch_size)}</strong> files/batch • Max <strong>${esc(limits.max_file_size_mb)} MB</strong>/file.</div>
            <div class="text-amber-800"><strong>Format Note:</strong> <span class="font-mono">.docx</span> files preserve layout in-place; <span class="font-mono">.pdf</span> files re-render into a standardized single-column branded PDF. Heuristic PII redaction should always be spot-checked before client delivery.</div>
          </div>
          <button type="button" data-open-limitations class="text-amber-900 font-bold underline shrink-0">Known Limitations →</button>
        </div>

        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-5">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 class="font-display font-bold text-lg text-navy-900">Batch Resume Edit &amp; Branding</h2>
              <p class="text-xs sm:text-sm text-slate-500 mt-0.5">Prepare client-ready candidate profiles by selectively redacting contact PII while preserving work history, education, projects, and skills, and stamping Visual IT Solutions branding.</p>
            </div>
            <div class="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-2.5">
              <img src="/assets/images/visual-it-logo.svg" alt="Visual IT Solutions Logo" class="h-8 w-auto" />
            </div>
          </div>

          <!-- Persistent Inline Upload Violation Banner -->
          <div id="edit-violation-banner" class="hidden rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900" role="alert"></div>

          <!-- Multi-file Upload -->
          <div>
            <div class="flex items-center justify-between mb-2">
              <label class="block text-xs font-bold uppercase tracking-wider text-slate-600">Upload Resumes for Batch Processing (.pdf / .docx / .txt • Max ${esc(limits.max_edit_batch_size)} files)</label>
              <span id="edit-count-badge" class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">0 / ${esc(limits.max_edit_batch_size)} queued</span>
            </div>
            <div id="edit-dropzone" class="dropzone rounded-2xl p-6 text-center cursor-pointer bg-slate-50/50">
              <input id="edit-input" type="file" multiple accept=".pdf,.docx,.txt" class="hidden" />
              <div class="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 mx-auto flex items-center justify-center mb-2">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
              </div>
              <div class="text-sm font-semibold text-navy-900">Drop up to ${esc(limits.max_edit_batch_size)} resume files here or click to browse</div>
              <div class="text-xs text-slate-500 mt-1">DOCX files retain Word structure; PDF &amp; TXT export as standardized branded PDF (scanned PDFs &amp; .doc blocked)</div>
            </div>
            <div id="edit-selected-files" class="mt-2.5 flex flex-wrap gap-1.5"></div>
          </div>

          <!-- Checkboxes -->
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label class="flex items-start gap-3 p-4 rounded-xl border border-slate-200 hover:border-brand-300 bg-slate-50/40 cursor-pointer transition">
              <input id="chk-remove-pii" type="checkbox" checked class="mt-1 rounded border-slate-300 text-brand-600 w-4 h-4" />
              <div>
                <div class="text-sm font-bold text-navy-900">Remove Personal Details</div>
                <p class="text-xs text-slate-500 mt-0.5">Redacts <strong>only</strong> last name (keeps first/given name), phone number, email address, and LinkedIn URL/details — preserving work history, education, projects, and skills.</p>
              </div>
            </label>

            <label class="flex items-start gap-3 p-4 rounded-xl border border-slate-200 hover:border-brand-300 bg-slate-50/40 cursor-pointer transition">
              <input id="chk-add-logo" type="checkbox" checked class="mt-1 rounded border-slate-300 text-brand-600 w-4 h-4" />
              <div>
                <div class="text-sm font-bold text-navy-900">Add Visual IT Solutions Logo</div>
                <p class="text-xs text-slate-500 mt-0.5">Stamps the Visual IT Solutions Pvt Ltd logo cleanly into the header of the exported document (swappable via <span class="font-mono">assets/images/visual-it-logo.png</span>).</p>
              </div>
            </label>
          </div>

          <div class="flex items-center justify-end pt-2 border-t border-slate-100">
            <button type="button" id="btn-proceed-edit" class="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition">
              <span>Proceed</span>
            </button>
          </div>
        </div>

        <!-- Updated Resumes List (Click any item to download) -->
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div class="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <div>
              <h3 class="font-display font-bold text-sm text-navy-900">Updated Resumes — Click Any Item to Download</h3>
              <p class="text-xs text-slate-500">Processed files are stored in <span class="font-mono">storage/edited/</span> until manually deleted.</p>
            </div>
            <button type="button" id="btn-refresh-edited" class="text-xs font-semibold text-brand-600 hover:underline">Refresh</button>
          </div>
          <div id="edited-resumes-list" class="p-4 text-xs text-slate-500">Loading updated resumes...</div>
        </div>
      </div>
    `;

    bodyEl.querySelectorAll('[data-open-limitations]').forEach((b) => b.addEventListener('click', () => openLimitationsModal(getLimits())));

    const editInput = bodyEl.querySelector('#edit-input');
    const editDrop = bodyEl.querySelector('#edit-dropzone');
    const proceedBtn = bodyEl.querySelector('#btn-proceed-edit');
    const editViolationBanner = bodyEl.querySelector('#edit-violation-banner');

    function syncEditViolationUI() {
      const lim = getLimits();
      const countBadge = bodyEl.querySelector('#edit-count-badge');
      if (countBadge) {
        countBadge.textContent = `${state.editFiles.length} / ${lim.max_edit_batch_size} queued`;
        countBadge.className = state.editFiles.length > lim.max_edit_batch_size
          ? 'text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700'
          : 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600';
      }

      if (state.editViolation) {
        editViolationBanner.classList.remove('hidden');
        editViolationBanner.innerHTML = `
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="space-y-1 flex-1">
              <div class="font-bold flex items-center gap-2">
                <span>Upload Blocked: ${esc(state.editViolation.title)}</span>
                <span class="px-1.5 py-0.5 rounded font-mono text-[10px] bg-white border border-rose-200">${esc(state.editViolation.code)}</span>
              </div>
              <p>${esc(state.editViolation.message)}</p>
              ${state.editViolation.details?.length ? `<ul class="list-disc pl-4 space-y-0.5">${state.editViolation.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
            </div>
            <button type="button" id="btn-clear-edit-violation" class="px-3 py-1.5 rounded-lg bg-white border border-rose-300 text-rose-800 font-semibold hover:bg-rose-100 shrink-0">Dismiss &amp; Re-enable</button>
          </div>
        `;
        editViolationBanner.querySelector('#btn-clear-edit-violation')?.addEventListener('click', () => {
          state.editViolation = null;
          syncEditViolationUI();
        });
        proceedBtn.disabled = true;
      } else {
        editViolationBanner.classList.add('hidden');
        editViolationBanner.innerHTML = '';
        proceedBtn.disabled = false;
      }
    }

    const renderEditSelected = () => {
      const box = bodyEl.querySelector('#edit-selected-files');
      box.innerHTML = state.editFiles.map((f, idx) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-brand-50 border border-brand-200 text-xs font-medium text-brand-800">
          <span class="truncate max-w-[200px]">${esc(f.name)}</span>
          <button type="button" data-rm-edit="${idx}" class="text-brand-500 hover:text-rose-600 font-bold">×</button>
        </span>
      `).join('');
      box.querySelectorAll('[data-rm-edit]').forEach((b) => b.addEventListener('click', () => {
        state.editFiles.splice(Number(b.dataset.rmEdit), 1);
        renderEditSelected();
      }));
      syncEditViolationUI();
    };

    bindDropzone(editDrop, editInput, async (files) => {
      const lim = getLimits();
      const { accepted, violations } = await validateClientFiles(files, {
        existingFiles: state.editFiles,
        mode: 'edit',
        limits: lim,
      });
      editInput.value = '';
      if (violations.length) {
        const primary = violations[0];
        const details = violations.slice(1).map((v) => v.message);
        state.editViolation = { code: primary.code, title: primary.title, message: primary.message, details };
        openBlockingAlert({
          code: primary.code,
          title: primary.title,
          message: primary.message,
          details,
          actionHint: `Upload up to ${lim.max_edit_batch_size} valid ${lim.allowed_dot_extensions.join(', ')} files per batch (under ${lim.max_file_size_mb} MB each; legacy .doc is blocked).`,
        });
      } else {
        state.editFiles.push(...accepted);
        state.editViolation = null;
      }
      renderEditSelected();
    });
    renderEditSelected();

    proceedBtn.addEventListener('click', async () => {
      const lim = getLimits();
      if (state.editViolation) return;
      if (!state.editFiles.length) return showToast('Please upload at least one resume to process.', 'warning');
      const removePii = bodyEl.querySelector('#chk-remove-pii').checked;
      const addLogo = bodyEl.querySelector('#chk-add-logo').checked;
      if (!removePii && !addLogo) return showToast('Select at least one processing option.', 'warning');

      proceedBtn.disabled = true;
      proceedBtn.innerHTML = `<span class="spinner"></span><span>Processing ${state.editFiles.length} file(s)...</span>`;
      try {
        const fd = new FormData();
        state.editFiles.forEach((f) => fd.append('resumes[]', f));
        fd.append('remove_personal_details', removePii ? '1' : '0');
        fd.append('add_company_logo', addLogo ? '1' : '0');
        const res = await apiRequest('/user/resume-edit', { method: 'POST', body: fd, isFormData: true });
        state.editFiles = [];
        editInput.value = '';
        renderEditSelected();
        showToast(`Processed ${res.items.length} resume(s). Click any item below to download.`, 'success');
        if (res.errors?.length) {
          openBlockingAlert({
            code: 'EXTRACTION_FAILED',
            title: 'Some Files Could Not Be Processed',
            message: `${res.items.length} file(s) succeeded, while ${res.errors.length} failed.`,
            details: res.errors.map((e) => `${e.filename}: ${e.error}`),
            actionHint: 'Re-upload failed items as text-based .pdf, .docx, or .txt files.',
            tone: 'warning',
          });
        }
        loadEditedResumes();
      } catch (err) {
        const mapped = mapRuntimeErrorAlert(err, lim);
        openBlockingAlert(mapped);
      } finally {
        proceedBtn.disabled = Boolean(state.editViolation);
        proceedBtn.innerHTML = `<span>Proceed</span>`;
      }
    });

    bodyEl.querySelector('#btn-refresh-edited').addEventListener('click', loadEditedResumes);
    loadEditedResumes();
  }

  async function loadEditedResumes() {
    const box = bodyEl.querySelector('#edited-resumes-list');
    if (!box) return;
    try {
      const data = await apiRequest('/user/edited-resumes');
      if (!data.items.length) {
        box.innerHTML = '<div class="py-8 text-center text-slate-400">No updated resumes yet. Upload files above and click <strong>Proceed</strong>.</div>';
        return;
      }
      box.innerHTML = `
        <div class="divide-y divide-slate-100">
          ${data.items.map((item) => {
            const sum = item.redaction_summary || {};
            const badges = [];
            if (item.remove_personal_details) {
              if (item.detected_first_name) badges.push(`First name kept: ${item.detected_first_name}`);
              if (sum.last_name_redacted) badges.push('Last name redacted');
              if (sum.emails_redacted) badges.push(`${sum.emails_redacted} email redacted`);
              if (sum.phones_redacted) badges.push(`${sum.phones_redacted} phone redacted`);
              if (sum.linkedin_redacted) badges.push(`${sum.linkedin_redacted} LinkedIn redacted`);
            }
            return `
              <div class="py-3.5 px-2 flex flex-wrap items-center justify-between gap-3 hover:bg-brand-50/40 rounded-xl transition group">
                <button type="button" data-download-edited="${item.id}" data-fname="${esc(item.output_filename)}" class="flex-1 text-left flex items-start gap-3 min-w-[240px]">
                  <div class="w-10 h-10 rounded-xl bg-brand-50 border border-brand-100 text-brand-700 flex items-center justify-center font-mono text-[11px] font-bold uppercase shrink-0 group-hover:bg-brand-600 group-hover:text-white transition">
                    ${esc(item.output_ext)}
                  </div>
                  <div>
                    <div class="font-semibold text-sm text-navy-900 group-hover:text-brand-700 flex items-center gap-2">
                      <span>${esc(item.output_filename)}</span>
                      <span class="text-[11px] font-normal text-slate-400">(${formatBytes(item.file_size_bytes)})</span>
                    </div>
                    <div class="text-[11px] text-slate-500 mt-0.5">From: ${esc(item.original_filename)} • ${formatDateTime(item.created_at)}</div>
                    <div class="flex flex-wrap gap-1.5 mt-1.5">
                      ${item.remove_personal_details ? '<span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-semibold">PII Redacted</span>' : ''}
                      ${item.add_company_logo ? '<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold">Visual IT Logo</span>' : ''}
                      ${badges.map((b) => `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px]">${esc(b)}</span>`).join('')}
                    </div>
                  </div>
                </button>
                <div class="flex items-center gap-2">
                  <button type="button" data-download-edited="${item.id}" data-fname="${esc(item.output_filename)}" class="px-3 py-1.5 rounded-lg bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700">Download</button>
                  <button type="button" data-delete-edited="${item.id}" class="px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 text-xs font-medium hover:bg-rose-50">Delete</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      box.querySelectorAll('[data-download-edited]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await downloadAuthenticatedFile(`/user/edited-resumes/${b.dataset.downloadEdited}/download`, b.dataset.fname);
            showToast(`Downloading ${b.dataset.fname}`, 'success');
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      box.querySelectorAll('[data-delete-edited]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Remove this processed resume file?')) return;
          try {
            await apiRequest(`/user/edited-resumes/${b.dataset.deleteEdited}`, { method: 'DELETE' });
            showToast('Deleted processed file.', 'success');
            loadEditedResumes();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      box.innerHTML = `<div class="text-rose-600">${esc(e.message)}</div>`;
    }
  }

  switchTab(state.tab);
}

function bindDropzone(zoneEl, inputEl, onFiles) {
  zoneEl.addEventListener('click', () => inputEl.click());
  inputEl.addEventListener('change', () => {
    if (inputEl.files?.length) onFiles(Array.from(inputEl.files));
  });
  ['dragenter', 'dragover'].forEach((ev) => zoneEl.addEventListener(ev, (e) => {
    e.preventDefault();
    zoneEl.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach((ev) => zoneEl.addEventListener(ev, (e) => {
    e.preventDefault();
    zoneEl.classList.remove('dragover');
  }));
  zoneEl.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) onFiles(Array.from(e.dataTransfer.files));
  });
}
