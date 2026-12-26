import { apiRequest, downloadAuthenticatedFile } from './api.js';
import { esc, formatDateTime, formatBytes, showToast, renderPagination } from './ui.js';

function formatCountdown(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec || 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function renderResumeBankView(container) {
  const state = {
    search: '',
    technology: 'all',
    source: 'all',
    file_format: 'all',
    sort_by: 'date',
    sort_dir: 'desc',
    page: 1,
    per_page: 15,
    jobsPage: 1,
    jobsPerPage: 5,
    credsOpen: false,
    workerState: null,
  };
  let savedMaxBatches = '10';
  try { savedMaxBatches = localStorage.getItem('talentlens_rb_max_batches') || '10'; } catch {}
  let autoChainActive = false;
  let autoChainTimer = null;
  let batchesCompleted = 0;
  let maxBatchesTarget = savedMaxBatches === 'unlimited' ? 0 : (Number(savedMaxBatches) || 10);
  let waitingNextBatchMsg = '';
  let pollTimer = null;
  let searchTimer = null;
  let lastSeenActiveCount = -1;

  container.innerHTML = `
    <div class="space-y-5">
      <!-- Header & Primary Actions -->
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">Resume Bank</span>
            <span class="text-xs text-slate-500">Detached Gmail ingestion • Gemini parsing • Keep-latest deduplication</span>
          </div>
          <h2 class="font-display font-extrabold text-xl text-navy-900 mt-1">Centralized Candidate Resume Bank</h2>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="rb-btn-creds" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition">
            Gmail &amp; Sync Settings
          </button>
          <label class="px-3.5 py-2 rounded-xl border border-brand-200 bg-brand-50 text-xs font-semibold text-brand-700 hover:bg-brand-100 cursor-pointer transition">
            <input id="rb-upload-input" type="file" multiple accept=".pdf,.doc,.docx,.csv,.txt" class="hidden" />
            + Upload PDF / Word / CSV
          </label>
          <button type="button" id="rb-btn-pause" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition">
            Pause
          </button>
          <select id="rb-max-batches" title="Auto-stop after this many batches" aria-label="Max batches per sync" class="px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700">
            <option value="1" ${savedMaxBatches === '1' ? 'selected' : ''}>1 batch</option>
            <option value="5" ${savedMaxBatches === '5' ? 'selected' : ''}>5 batches</option>
            <option value="10" ${savedMaxBatches === '10' ? 'selected' : ''}>10 batches</option>
            <option value="20" ${savedMaxBatches === '20' ? 'selected' : ''}>20 batches</option>
            <option value="50" ${savedMaxBatches === '50' ? 'selected' : ''}>50 batches</option>
            <option value="100" ${savedMaxBatches === '100' ? 'selected' : ''}>100 batches</option>
            <option value="unlimited" ${savedMaxBatches === 'unlimited' ? 'selected' : ''}>Unlimited</option>
          </select>
          <button type="button" id="rb-btn-sync" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 shadow-sm transition">
            Sync Now
          </button>
        </div>
      </div>

      <!-- Status / Cooldown / Adaptive Backoff Banner -->
      <div id="rb-status-banner" class="rounded-2xl border border-slate-200 bg-white p-4 text-xs"></div>

      <!-- Dedicated Live Background Activity Notification Box -->
      <div id="rb-live-box" class="rounded-2xl border border-slate-800 bg-slate-950 text-slate-100 shadow-sm overflow-hidden">
        <div class="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
          <div class="flex items-center gap-2 font-semibold">
            <span id="rb-live-dot" class="w-2 h-2 rounded-full bg-emerald-400"></span>
            <span>Live Background Activity</span>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="rb-btn-log-clear" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold">Clear</button>
            <button type="button" id="rb-btn-log-toggle" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold">Hide</button>
          </div>
        </div>
        <div id="rb-live-log" class="px-4 py-2.5 font-mono text-[11px] leading-relaxed max-h-40 overflow-y-auto space-y-1 text-slate-200">
          <div class="text-slate-400">Waiting for background activity...</div>
        </div>
      </div>

      <!-- Credentials & Adaptive Batch Settings Panel -->
      <div id="rb-creds-panel" class="hidden bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 class="font-display font-bold text-base text-navy-900">Gmail IMAP Credentials &amp; Batch Safety</h3>
            <p class="text-xs text-slate-500 mt-0.5">Credentials are encrypted at rest with <strong>AES-256-GCM</strong> and never returned raw from the API.</p>
          </div>
          <span class="px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
            Recommended: Google App Password (or OAuth2)
          </span>
        </div>

        <div class="rounded-xl bg-amber-50/70 border border-amber-200/80 px-3.5 py-2.5 text-xs text-amber-900">
          Google blocks regular Gmail passwords for IMAP access. Enable 2-Step Verification and generate a <strong>16-character App Password</strong> (or configure OAuth2) so the detached worker can connect safely.
        </div>

        <form id="rb-creds-form" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Gmail Address (Username) *</label>
            <input name="gmail_username" type="email" autocomplete="off" placeholder="resumes@yourdomain.com" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Password / App Password <span id="rb-pwd-hint" class="text-slate-400 font-normal"></span></label>
            <input name="gmail_password" type="password" autocomplete="new-password" placeholder="Leave blank to keep saved password" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-mono focus:ring-2 focus:ring-brand-500 outline-none" />
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Auth Mode</label>
            <select name="auth_mode" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-brand-500 outline-none">
              <option value="app_password">App Password (IMAP TLS)</option>
              <option value="oauth">OAuth2 Token (Recommended)</option>
            </select>
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">IMAP Host</label>
            <input name="imap_host" type="text" placeholder="imap.gmail.com" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-mono focus:ring-2 focus:ring-brand-500 outline-none" />
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">IMAP Port / Folder</label>
            <div class="grid grid-cols-2 gap-2">
              <input name="imap_port" type="number" min="1" max="65535" placeholder="993" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
              <input name="imap_folder" type="text" placeholder="INBOX" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
            </div>
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Initial Batch Size / Min Floor</label>
            <div class="grid grid-cols-2 gap-2">
              <input name="initial_batch_size" type="number" min="1" max="50" placeholder="10" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
              <input name="min_batch_size" type="number" min="1" max="50" placeholder="2" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
            </div>
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Inter-Item Delay (ms)</label>
            <input name="inter_item_delay_ms" type="number" min="200" max="15000" step="100" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Inter-Batch Delay (ms)</label>
            <input name="inter_batch_delay_ms" type="number" min="1000" max="60000" step="500" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
          </div>
          <div class="flex items-end gap-2">
            <button type="button" id="rb-btn-test" class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">
              Test Connection
            </button>
            <button type="submit" class="px-4 py-2 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800">
              Save Settings
            </button>
          </div>
        </form>
        <div id="rb-creds-feedback" class="hidden rounded-xl border px-3.5 py-2.5 text-xs"></div>
      </div>

      <!-- Search, Filters & Resume Table -->
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div class="p-4 border-b border-slate-100 flex flex-wrap items-center gap-2.5">
          <input id="rb-search" type="search" placeholder="Search name, phone, email, technology, skills..." class="flex-1 min-w-[220px] px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
          <select id="rb-filter-tech" class="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-700">
            <option value="all">All Technologies</option>
          </select>
          <select id="rb-filter-source" class="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-700">
            <option value="all">All Sources</option>
            <option value="gmail">Gmail</option>
            <option value="upload">Upload</option>
            <option value="csv">CSV</option>
          </select>
          <select id="rb-filter-format" class="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-700">
            <option value="all">All Formats</option>
            <option value="pdf">PDF</option>
            <option value="docx">DOCX</option>
            <option value="doc">DOC</option>
            <option value="csv">CSV</option>
            <option value="txt">TXT</option>
          </select>
        </div>

        <div class="overflow-x-auto">
          <table class="data-table w-full text-sm">
            <thead>
              <tr id="rb-table-head"></tr>
            </thead>
            <tbody id="rb-table-body">
              <tr><td colspan="8" class="text-center py-8 text-slate-400">Loading Resume Bank...</td></tr>
            </tbody>
          </table>
        </div>
        <div id="rb-pagination" class="p-3 border-t border-slate-100 bg-slate-50/50"></div>
      </div>

      <!-- Recent Background Sync Jobs -->
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div class="px-4 pt-4 pb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-display font-bold text-sm text-navy-900">Recent Sync Jobs &amp; Adaptive Backoff Log</h3>
          <label class="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span>Rows:</span>
            <select id="rb-jobs-per-page" class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700">
              <option value="5" selected>5</option>
              <option value="10">10</option>
              <option value="25">25</option>
            </select>
          </label>
        </div>
        <div id="rb-jobs-list" class="px-4 pb-3 space-y-1.5 text-xs text-slate-600">Loading job history...</div>
        <div id="rb-jobs-pagination"></div>
      </div>
    </div>
  `;

  const statusEl = container.querySelector('#rb-status-banner');
  const liveLogEl = container.querySelector('#rb-live-log');
  const liveDotEl = container.querySelector('#rb-live-dot');
  const credsPanel = container.querySelector('#rb-creds-panel');
  const liveMessages = [];
  let lastLoggedSummary = '';

  function pushLiveLog(msg, level = 'info') {
    if (!msg) return;
    const t = new Date().toLocaleTimeString('en-IN', { hour12: false });
    const color = level === 'error' ? 'text-rose-400' : (level === 'success' ? 'text-emerald-400' : (level === 'warn' ? 'text-amber-300' : 'text-sky-300'));
    liveMessages.push(`<div class="flex gap-2"><span class="text-slate-500 shrink-0">[${t}]</span><span class="${color}">${esc(msg)}</span></div>`);
    if (liveMessages.length > 60) liveMessages.shift();
    if (liveLogEl) {
      liveLogEl.innerHTML = liveMessages.join('');
      liveLogEl.scrollTop = liveLogEl.scrollHeight;
    }
  }

  container.querySelector('#rb-btn-log-clear').addEventListener('click', () => {
    liveMessages.length = 0;
    liveLogEl.innerHTML = '<div class="text-slate-400">Activity log cleared.</div>';
  });
  container.querySelector('#rb-btn-log-toggle').addEventListener('click', (e) => {
    const hidden = liveLogEl.classList.toggle('hidden');
    e.target.textContent = hidden ? 'Show' : 'Hide';
  });
  const credsForm = container.querySelector('#rb-creds-form');
  const pauseBtn = container.querySelector('#rb-btn-pause');
  const syncBtn = container.querySelector('#rb-btn-sync');
  const maxBatchesSel = container.querySelector('#rb-max-batches');
  maxBatchesSel.addEventListener('change', () => {
    savedMaxBatches = maxBatchesSel.value;
    maxBatchesTarget = savedMaxBatches === 'unlimited' ? 0 : (Number(savedMaxBatches) || 10);
    try { localStorage.setItem('talentlens_rb_max_batches', savedMaxBatches); } catch {}
    pushLiveLog(`Max batches set to: ${maxBatchesTarget === 0 ? 'Unlimited' : maxBatchesTarget}`, 'info');
    if (state.workerState) renderStatusBanner(state.workerState);
  });
  let countdownTimer = null;
  const headEl = container.querySelector('#rb-table-head');
  const bodyEl = container.querySelector('#rb-table-body');
  const pagEl = container.querySelector('#rb-pagination');
  const jobsEl = container.querySelector('#rb-jobs-list');
  const jobsPagEl = container.querySelector('#rb-jobs-pagination');
  const jobsPerPageSel = container.querySelector('#rb-jobs-per-page');
  let cachedJobs = [];

  function renderJobsList() {
    const total = cachedJobs.length;
    if (!total) {
      jobsEl.innerHTML = '<div class="text-slate-400">No sync jobs recorded yet.</div>';
      jobsPagEl.innerHTML = '';
      return;
    }
    const totalPages = Math.max(1, Math.ceil(total / state.jobsPerPage));
    if (state.jobsPage > totalPages) state.jobsPage = totalPages;
    const start = (state.jobsPage - 1) * state.jobsPerPage;
    const slice = cachedJobs.slice(start, start + state.jobsPerPage);

    jobsEl.innerHTML = slice.map((j) => `
      <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-100">
        <div>
          <span class="font-semibold text-navy-900">#${j.id}</span>
          <span class="ml-1.5 px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold uppercase">${esc(j.trigger_type)}</span>
          <span class="ml-1.5 px-1.5 py-0.5 rounded ${j.status === 'completed' ? 'bg-emerald-100 text-emerald-800' : (j.status === 'cooldown' ? 'bg-rose-100 text-rose-800' : 'bg-blue-100 text-blue-800')} text-[10px] font-bold uppercase">${esc(j.status)}</span>
          <span class="ml-2 text-slate-600">${esc(j.log_summary || j.error_message || 'In progress...')}</span>
        </div>
        <span class="text-[11px] text-slate-400">${esc(formatDateTime(j.started_at))}</span>
      </div>
    `).join('');

    jobsPagEl.innerHTML = renderPagination({ page: state.jobsPage, perPage: state.jobsPerPage, total });
    jobsPagEl.querySelectorAll('button[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = Number(btn.dataset.page);
        if (!target || target < 1 || target > totalPages || target === state.jobsPage) return;
        state.jobsPage = target;
        renderJobsList();
      });
    });
  }

  jobsPerPageSel.addEventListener('change', () => {
    state.jobsPerPage = Number(jobsPerPageSel.value) || 5;
    state.jobsPage = 1;
    renderJobsList();
  });
  const techSel = container.querySelector('#rb-filter-tech');

  const COLS = [
    { key: 'date', label: 'Date' },
    { key: 'name', label: 'Name' },
    { key: 'phone', label: 'Phone Number' },
    { key: 'email', label: 'Email ID' },
    { key: 'technology', label: 'Technology' },
    { key: 'skill', label: 'Skill' },
    { key: 'source', label: 'Source' },
  ];

  function renderHeader() {
    headEl.innerHTML = COLS.map((c) => {
      const active = state.sort_by === c.key;
      const arrow = active ? (state.sort_dir === 'asc' ? '▲' : '▼') : '↕';
      return `<th class="text-left">
        <button type="button" data-rb-sort="${c.key}" class="inline-flex items-center gap-1 font-bold uppercase text-[11px] tracking-wider ${active ? 'text-brand-700' : 'text-slate-500 hover:text-navy-900'}">
          <span>${esc(c.label)}</span>
          <span class="text-[10px] opacity-75">${arrow}</span>
        </button>
      </th>`;
    }).join('') + `<th class="text-right font-bold uppercase text-[11px] tracking-wider text-slate-500">Resume</th>`;

    headEl.querySelectorAll('[data-rb-sort]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.rbSort;
        if (state.sort_by === k) state.sort_dir = state.sort_dir === 'asc' ? 'desc' : 'asc';
        else { state.sort_by = k; state.sort_dir = k === 'date' ? 'desc' : 'asc'; }
        state.page = 1;
        loadResumes();
      });
    });
  }

  function renderStatusBanner(ws) {
    if (!ws) return;
    clearInterval(countdownTimer);
    let rem = ws.cooldown_remaining_seconds || 0;

    const badgeMap = {
      idle: 'bg-slate-100 text-slate-700 border-slate-200',
      running: 'bg-blue-50 text-blue-700 border-blue-200',
      paused: 'bg-amber-50 text-amber-800 border-amber-200',
      cooldown: 'bg-rose-50 text-rose-700 border-rose-200',
    };
    const badgeCls = badgeMap[ws.worker_status] || badgeMap.idle;
    pauseBtn.textContent = ws.is_paused ? 'Resume' : 'Pause';
    syncBtn.disabled = ws.is_paused || ws.in_cooldown;

    const draw = () => {
      const latestJob = (ws.recent_jobs || [])[0] || null;
      const isRunning = autoChainActive || ws.worker_status === 'running';
      const batchTotal = Math.max(1, Number(latestJob?.batch_size_used || ws.current_batch_size || 10));
      const scannedCount = Number(latestJob?.items_scanned || 0);
      const targetLabel = maxBatchesTarget > 0 ? `${batchesCompleted} / ${maxBatchesTarget}` : `${batchesCompleted} / ∞`;
      let pct = 0;
      if (ws.in_cooldown) {
        pct = 100;
      } else if (autoChainActive && maxBatchesTarget > 0) {
        const withinBatch = ws.worker_status === 'running' ? Math.min(0.95, scannedCount / batchTotal) : 0;
        pct = Math.max(4, Math.min(100, Math.round(((batchesCompleted + withinBatch) / maxBatchesTarget) * 100)));
      } else if (isRunning) {
        pct = Math.max(10, Math.min(95, Math.round((scannedCount / batchTotal) * 100)));
      } else if (latestJob?.status === 'completed') {
        pct = 100;
      }
      const barColor = ws.in_cooldown
        ? 'bg-rose-500'
        : (isRunning ? 'bg-blue-600 animate-pulse' : (ws.is_paused ? 'bg-amber-500' : (latestJob?.status === 'completed' ? 'bg-emerald-500' : 'bg-slate-300')));

      let liveMessage = 'Ready to sync. Click Sync Now to start ingesting resumes in the background.';
      if (ws.in_cooldown) {
        liveMessage = `Paused in 4-hour cooldown after error. Next attempt after countdown hits 00:00:00.`;
      } else if (ws.is_paused) {
        liveMessage = 'Worker is paused by user. Click Resume to continue background ingestion.';
      } else if (autoChainActive && waitingNextBatchMsg) {
        liveMessage = waitingNextBatchMsg;
      } else if (autoChainActive) {
        liveMessage = `Auto-sync batch ${targetLabel}: ${latestJob?.log_summary || 'Processing batch...'}`;
      } else if (isRunning) {
        liveMessage = latestJob?.log_summary || 'Background worker is actively connecting to Gmail and processing resumes...';
      } else if (latestJob) {
        liveMessage = latestJob.log_summary || latestJob.error_message || `Last job #${latestJob.id}: ${latestJob.status}`;
      } else if (ws.gmail_username && ws.has_password) {
        liveMessage = 'Credentials saved and ready. Click Sync Now to start the first background batch.';
      } else {
        liveMessage = 'Gmail credentials not configured yet. Open Gmail & Sync Settings to add your App Password.';
      }

      statusEl.className = `rounded-2xl border p-4 text-xs ${ws.in_cooldown ? 'border-rose-300 bg-rose-50/60' : (isRunning ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-white')}`;
      statusEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span class="px-2.5 py-0.5 rounded-full border font-bold uppercase text-[10px] tracking-wider ${badgeCls}">
              ${isRunning ? '<span class="inline-block w-1.5 h-1.5 rounded-full bg-blue-600 animate-ping mr-1.5"></span>' : ''}Worker: ${esc(autoChainActive ? `running (${targetLabel})` : ws.worker_status)}
            </span>
            <span><strong>Active Resumes:</strong> ${esc(ws.stats?.active_resumes ?? 0)}</span>
            <span><strong>Batches Done:</strong> <span class="font-mono font-bold">${esc(targetLabel)}</span></span>
            <span><strong>Batch Size:</strong> <span class="font-mono font-bold">${esc(ws.current_batch_size)}</span> / ${esc(ws.initial_batch_size)} <span class="text-slate-400">(floor ${esc(ws.min_batch_size)})</span></span>
            <span><strong>Last Sync:</strong> ${ws.last_sync_at ? esc(formatDateTime(ws.last_sync_at)) : 'Never'}</span>
            <span><strong>Gmail:</strong> ${ws.gmail_username ? esc(ws.gmail_username) : '<span class="text-amber-700">Not configured</span>'}</span>
          </div>
          <div class="flex items-center gap-2">
            ${ws.in_cooldown ? `
              <span class="font-mono font-bold text-rose-700">Cooldown: ${formatCountdown(rem)}</span>
              <button type="button" id="rb-btn-clear-cd" class="px-2.5 py-1 rounded-lg border border-rose-300 bg-white text-rose-700 font-semibold hover:bg-rose-50">Clear Cooldown</button>
            ` : ''}
            <button type="button" id="rb-btn-refresh-status" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 font-semibold hover:bg-slate-50">↻ Refresh</button>
          </div>
        </div>

        <!-- Live Background Activity Progress Bar -->
        <div class="mt-3 pt-3 border-t border-slate-200/70 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span class="font-medium text-slate-700">${esc(liveMessage)}</span>
            ${latestJob ? `
              <span class="font-mono text-slate-500">
                Scanned: <strong>${esc(latestJob.items_scanned ?? 0)}</strong> ·
                +${esc(latestJob.items_added ?? 0)} added ·
                ${esc(latestJob.items_updated ?? 0)} updated ·
                ${esc(latestJob.items_deduplicated ?? 0)} dupes ·
                ${esc(latestJob.items_failed ?? 0)} failed
              </span>
            ` : ''}
          </div>
          <div class="w-full h-2.5 rounded-full bg-slate-200/80 overflow-hidden" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
            <div class="h-full rounded-full transition-all duration-500 ${barColor}" style="width: ${pct}%;"></div>
          </div>
        </div>

        ${ws.last_backoff_reason ? `<div class="mt-2 text-amber-800"><strong>Backoff:</strong> ${esc(ws.last_backoff_reason)}</div>` : ''}
        ${ws.last_error ? `<div class="mt-1 text-rose-700"><strong>Last Error:</strong> ${esc(ws.last_error)} ${ws.last_error_at ? `(${esc(formatDateTime(ws.last_error_at))})` : ''}</div>` : ''}
      `;
      const refBtn = statusEl.querySelector('#rb-btn-refresh-status');
      if (refBtn) refBtn.addEventListener('click', () => { loadState(); loadResumes(); });
      const clearBtn = statusEl.querySelector('#rb-btn-clear-cd');
      if (clearBtn) {
        clearBtn.addEventListener('click', async () => {
          try {
            const r = await apiRequest('/user/resume-bank/pause', { method: 'POST', body: { is_paused: false, clear_cooldown: true } });
            state.workerState = r.state;
            renderStatusBanner(r.state);
            showToast('Cooldown cleared. Worker ready.', 'success');
          } catch (err) { showToast(err.message, 'error'); }
        });
      }
    };

    draw();
    clearInterval(pollTimer);
    if (ws.worker_status === 'running') {
      pollTimer = setInterval(() => {
        if (!document.body.contains(statusEl)) { clearInterval(pollTimer); return; }
        loadState(true);
      }, 4000);
    }
    if (ws.in_cooldown && rem > 0) {
      countdownTimer = setInterval(() => {
        rem -= 1;
        if (rem <= 0) {
          clearInterval(countdownTimer);
          loadState();
        } else {
          draw();
        }
      }, 1000);
    }
  }

  function fillCredsForm(ws) {
    credsForm.gmail_username.value = ws.gmail_username || '';
    credsForm.gmail_password.value = '';
    credsForm.auth_mode.value = ws.auth_mode || 'app_password';
    credsForm.imap_host.value = ws.imap_host || 'imap.gmail.com';
    credsForm.imap_port.value = ws.imap_port || 993;
    credsForm.imap_folder.value = ws.imap_folder || 'INBOX';
    credsForm.initial_batch_size.value = ws.initial_batch_size || 10;
    credsForm.min_batch_size.value = ws.min_batch_size || 2;
    credsForm.inter_item_delay_ms.value = ws.inter_item_delay_ms || 1200;
    credsForm.inter_batch_delay_ms.value = ws.inter_batch_delay_ms || 5000;
    const hint = container.querySelector('#rb-pwd-hint');
    hint.textContent = ws.has_password ? `(saved: ${ws.gmail_password_masked})` : '(required for sync)';
  }

  async function loadState(isAutoPoll = false) {
    try {
      const ws = await apiRequest('/user/resume-bank/state');
      const curCount = Number(ws.stats?.active_resumes ?? 0);
      state.workerState = ws;
      if (liveDotEl) {
        liveDotEl.className = `w-2 h-2 rounded-full ${ws.worker_status === 'running' ? 'bg-blue-400 animate-ping' : (ws.in_cooldown ? 'bg-rose-500' : (ws.is_paused ? 'bg-amber-400' : 'bg-emerald-400'))}`;
      }
      const latestJob = (ws.recent_jobs || [])[0] || null;
      const summaryKey = latestJob ? `${latestJob.id}:${latestJob.status}:${latestJob.log_summary || latestJob.error_message || ''}` : `idle:${ws.worker_status}`;
      if (summaryKey !== lastLoggedSummary) {
        lastLoggedSummary = summaryKey;
        if (latestJob) {
          const lvl = latestJob.status === 'cooldown' || latestJob.error_message ? 'error' : (latestJob.status === 'completed' ? 'success' : 'info');
          pushLiveLog(`Job #${latestJob.id} (${latestJob.status.toUpperCase()}): ${latestJob.log_summary || latestJob.error_message || 'Running...'}`, lvl);
        } else {
          pushLiveLog(`Worker status: ${ws.worker_status}. Ready to sync.`, 'info');
        }
      }
      renderStatusBanner(ws);
      if (!isAutoPoll) fillCredsForm(ws);
      if (lastSeenActiveCount >= 0 && curCount !== lastSeenActiveCount) {
        loadResumes();
      }
      lastSeenActiveCount = curCount;

      cachedJobs = ws.recent_jobs || [];
      renderJobsList();
    } catch (err) {
      statusEl.innerHTML = `<div class="text-rose-700">Failed to load worker state: ${esc(err.message)}</div>`;
    }
  }

  async function loadResumes() {
    renderHeader();
    const qs = new URLSearchParams({
      search: state.search,
      technology: state.technology,
      source: state.source,
      file_format: state.file_format,
      sort_by: state.sort_by,
      sort_dir: state.sort_dir,
      page: String(state.page),
      per_page: String(state.per_page),
    });
    try {
      const data = await apiRequest(`/user/resume-bank/resumes?${qs}`);
      const prevTech = techSel.value;
      techSel.innerHTML = '<option value="all">All Technologies</option>' +
        (data.technologies || []).map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
      if (prevTech === 'all' || (data.technologies || []).includes(prevTech)) techSel.value = prevTech;

      const items = data.items || [];
      if (!items.length) {
        bodyEl.innerHTML = '<tr><td colspan="8" class="text-center py-10 text-slate-400 text-xs">No resumes in the bank yet. Save Gmail credentials and click <strong>Sync Now</strong>, or upload PDF / Word / CSV files above.</td></tr>';
      } else {
        bodyEl.innerHTML = items.map((r) => `
          <tr>
            <td class="whitespace-nowrap text-xs text-slate-600">${esc(formatDateTime(r.source_date))}</td>
            <td>
              <div class="font-semibold text-navy-900">${esc(r.candidate_name)}</div>
              <div class="text-[11px] text-slate-400 truncate max-w-[180px]" title="${esc(r.original_filename)}">${esc(r.original_filename)} • ${formatBytes(r.file_size_bytes)}</div>
            </td>
            <td class="font-mono text-xs text-slate-700 whitespace-nowrap">${esc(r.phone_raw || '—')}</td>
            <td class="text-xs text-slate-700">${esc(r.email_raw || '—')}</td>
            <td><span class="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-xs font-semibold">${esc(r.technology || '—')}</span></td>
            <td class="text-xs text-slate-600 max-w-[220px]">${esc(r.skills_text || '—')}</td>
            <td>
              <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold uppercase">${esc(r.source)}</span>
              ${r.file_format ? `<span class="ml-1 text-[10px] font-mono text-slate-400 uppercase">${esc(r.file_format)}</span>` : ''}
            </td>
            <td class="text-right whitespace-nowrap space-x-1">
              <button type="button" data-rb-dl="${r.id}" data-rb-fn="${esc(r.original_filename || 'resume')}" class="px-2.5 py-1 rounded-lg bg-brand-50 text-brand-700 border border-brand-200 text-xs font-semibold hover:bg-brand-100">Download</button>
              <button type="button" data-rb-del="${r.id}" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold hover:bg-rose-100">×</button>
            </td>
          </tr>
        `).join('');

        bodyEl.querySelectorAll('[data-rb-dl]').forEach((b) => {
          b.addEventListener('click', async () => {
            try { await downloadAuthenticatedFile(`/user/resume-bank/resumes/${b.dataset.rbDl}/download`, b.dataset.rbFn); }
            catch (err) { showToast(err.message, 'error'); }
          });
        });
        bodyEl.querySelectorAll('[data-rb-del]').forEach((b) => {
          b.addEventListener('click', async () => {
            if (!confirm('Delete this resume and its stored file?')) return;
            try {
              await apiRequest(`/user/resume-bank/resumes/${b.dataset.rbDel}`, { method: 'DELETE' });
              showToast('Resume removed.', 'success');
              loadResumes();
              loadState();
            } catch (err) { showToast(err.message, 'error'); }
          });
        });
      }

      const curPage = Number(data.page || state.page || 1);
      const curPerPage = Number(data.per_page || state.per_page || 15);
      const curTotal = Number(data.total || 0);
      const totalPages = Math.max(1, Math.ceil(curTotal / curPerPage));
      pagEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex-1 min-w-[240px]">${renderPagination({ page: curPage, perPage: curPerPage, total: curTotal })}</div>
          <label class="inline-flex items-center gap-1.5 text-xs text-slate-600 pr-2">
            <span>Rows:</span>
            <select id="rb-per-page" class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700">
              ${[10, 15, 25, 50, 100].map((n) => `<option value="${n}" ${curPerPage === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select>
          </label>
        </div>
      `;
      pagEl.querySelectorAll('button[data-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = Number(btn.dataset.page);
          if (!target || target < 1 || target > totalPages || target === curPage) return;
          state.page = target;
          loadResumes();
        });
      });
      const perPageSel = pagEl.querySelector('#rb-per-page');
      if (perPageSel) {
        perPageSel.addEventListener('change', () => {
          state.per_page = Number(perPageSel.value) || 15;
          state.page = 1;
          loadResumes();
        });
      }
    } catch (err) {
      bodyEl.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-rose-700 text-xs">${esc(err.message)}</td></tr>`;
    }
  }

  // Event bindings
  container.querySelector('#rb-btn-creds').addEventListener('click', () => {
    state.credsOpen = !state.credsOpen;
    credsPanel.classList.toggle('hidden', !state.credsOpen);
  });

  const credsFeedback = container.querySelector('#rb-creds-feedback');

  function showCredsFeedback(msg, isError = false) {
    if (!credsFeedback) return;
    credsFeedback.className = `rounded-xl border px-3.5 py-2.5 text-xs ${isError ? 'bg-rose-50 border-rose-200 text-rose-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`;
    credsFeedback.textContent = msg;
    credsFeedback.classList.remove('hidden');
  }

  credsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      gmail_username: fd.get('gmail_username'),
      gmail_password: fd.get('gmail_password'),
      auth_mode: fd.get('auth_mode'),
      imap_host: fd.get('imap_host'),
      imap_port: Number(fd.get('imap_port') || 993),
      imap_folder: fd.get('imap_folder'),
      initial_batch_size: Number(fd.get('initial_batch_size') || 10),
      min_batch_size: Number(fd.get('min_batch_size') || 2),
      inter_item_delay_ms: Number(fd.get('inter_item_delay_ms') || 1200),
      inter_batch_delay_ms: Number(fd.get('inter_batch_delay_ms') || 5000),
    };
    try {
      const r = await apiRequest('/user/resume-bank/credentials', { method: 'PUT', body: payload });
      state.workerState = r.state;
      renderStatusBanner(r.state);
      fillCredsForm(r.state);
      showCredsFeedback('Settings encrypted and saved. Click Test Connection to verify IMAP access.', false);
      showToast('Gmail & batch settings encrypted and saved.', 'success');
    } catch (err) {
      showCredsFeedback(err.message, true);
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#rb-btn-test').addEventListener('click', async () => {
    showCredsFeedback('Testing IMAP TLS connection to Gmail...', false);
    try {
      const r = await apiRequest('/user/resume-bank/test', { method: 'POST', body: {} });
      showCredsFeedback(r.message || 'IMAP connection succeeded!', false);
      showToast(r.message || 'IMAP connection succeeded!', 'success');
    } catch (err) {
      showCredsFeedback(err.message, true);
      showToast(err.message, 'error');
    }
  });

  pauseBtn.addEventListener('click', async () => {
    const nextPause = !(state.workerState?.is_paused);
    try {
      const r = await apiRequest('/user/resume-bank/pause', { method: 'POST', body: { is_paused: nextPause } });
      state.workerState = r.state;
      renderStatusBanner(r.state);
      showToast(nextPause ? 'Worker paused.' : 'Worker resumed.', 'info');
    } catch (err) { showToast(err.message, 'error'); }
  });

  async function runAutoChainedBatch() {
    if (!autoChainActive || !document.body.contains(statusEl)) {
      autoChainActive = false;
      waitingNextBatchMsg = '';
      syncBtn.textContent = 'Sync Now';
      return;
    }
    if (state.workerState?.is_paused || state.workerState?.in_cooldown) {
      autoChainActive = false;
      waitingNextBatchMsg = '';
      syncBtn.textContent = 'Sync Now';
      return;
    }
    waitingNextBatchMsg = '';
    syncBtn.textContent = 'Stop Auto-Sync';
    if (state.workerState) renderStatusBanner(state.workerState);
    try {
      const r = await apiRequest('/user/resume-bank/sync', { method: 'POST', body: {} });
      batchesCompleted += 1;
      pushLiveLog(`Batch ${batchesCompleted}${maxBatchesTarget > 0 ? '/' + maxBatchesTarget : ''}: ${r.summary || r.message || 'Completed.'}`, r.ok === false ? 'error' : 'success');
      if (r.state) {
        state.workerState = r.state;
        renderStatusBanner(r.state);
      } else {
        loadState(true);
      }
      loadResumes();

      if (maxBatchesTarget > 0 && batchesCompleted >= maxBatchesTarget) {
        autoChainActive = false;
        waitingNextBatchMsg = '';
        syncBtn.textContent = 'Sync Now';
        pushLiveLog(`Reached max batch limit (${batchesCompleted}/${maxBatchesTarget}). Auto-sync stopped.`, 'success');
        showToast(`Stopped after ${batchesCompleted} batch(es).`, 'success');
        if (state.workerState) renderStatusBanner(state.workerState);
        return;
      }

      if (r.has_more && autoChainActive && !r.state?.is_paused && !r.state?.in_cooldown) {
        const delayMs = Math.max(2000, Number(r.state?.inter_batch_delay_ms || state.workerState?.inter_batch_delay_ms || 5000));
        waitingNextBatchMsg = `Completed batch ${batchesCompleted}${maxBatchesTarget > 0 ? '/' + maxBatchesTarget : ''}. Waiting ${Math.round(delayMs / 1000)}s before next batch (${r.remaining} remaining)...`;
        pushLiveLog(waitingNextBatchMsg, 'info');
        if (state.workerState) renderStatusBanner(state.workerState);
        autoChainTimer = setTimeout(runAutoChainedBatch, delayMs);
      } else {
        autoChainActive = false;
        waitingNextBatchMsg = '';
        syncBtn.textContent = 'Sync Now';
        if (!r.has_more) {
          pushLiveLog('All matching resume emails have been synced.', 'success');
          showToast('All matching resume emails synced!', 'success');
        }
        if (state.workerState) renderStatusBanner(state.workerState);
      }
    } catch (err) {
      autoChainActive = false;
      waitingNextBatchMsg = '';
      syncBtn.textContent = 'Sync Now';
      pushLiveLog(`Sync error: ${err.message}`, 'error');
      showToast(err.message, 'error');
      loadState(true);
    }
  }

  syncBtn.addEventListener('click', async () => {
    if (autoChainActive) {
      autoChainActive = false;
      waitingNextBatchMsg = '';
      clearTimeout(autoChainTimer);
      syncBtn.textContent = 'Sync Now';
      pushLiveLog(`Auto-sync stopped by user after ${batchesCompleted} batch(es).`, 'warn');
      showToast('Auto-sync stopped.', 'info');
      if (state.workerState) renderStatusBanner(state.workerState);
      return;
    }
    batchesCompleted = 0;
    maxBatchesTarget = maxBatchesSel.value === 'unlimited' ? 0 : (Number(maxBatchesSel.value) || 10);
    autoChainActive = true;
    waitingNextBatchMsg = '';
    pushLiveLog(`Starting auto-sync (max batches: ${maxBatchesTarget === 0 ? 'Unlimited' : maxBatchesTarget})...`, 'info');
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.body.contains(statusEl)) { clearInterval(pollTimer); return; }
      loadState(true);
    }, 2000);
    runAutoChainedBatch();
  });

  container.querySelector('#rb-upload-input').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    try {
      const r = await apiRequest('/user/resume-bank/upload', { method: 'POST', body: fd, isFormData: true });
      showToast(`Processed ${r.scanned}: +${r.added} added, ${r.updated} updated, ${r.deduplicated} deduplicated.`, 'success');
      loadState();
      loadResumes();
    } catch (err) { showToast(err.message, 'error'); }
    e.target.value = '';
  });

  container.querySelector('#rb-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = e.target.value;
      state.page = 1;
      loadResumes();
    }, 260);
  });
  techSel.addEventListener('change', (e) => { state.technology = e.target.value; state.page = 1; loadResumes(); });
  container.querySelector('#rb-filter-source').addEventListener('change', (e) => { state.source = e.target.value; state.page = 1; loadResumes(); });
  container.querySelector('#rb-filter-format').addEventListener('change', (e) => { state.file_format = e.target.value; state.page = 1; loadResumes(); });

  loadState();
  loadResumes();
}
