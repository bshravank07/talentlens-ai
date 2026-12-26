import { apiRequest } from './api.js';
import {
  esc, formatDate, formatDateTime, matchTone, showToast,
  openModal, closeModal, renderPagination, downloadCsv, openFullInsightDrawer, openLimitationsModal,
} from './ui.js';
import { getLimits, loadLimitationsConfig, setLimits } from '../../config/limitations.js';

const ADMIN_TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
  { id: 'users', label: 'User Control', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z' },
  { id: 'llm', label: 'LLM Provider & Keys', icon: 'M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z' },
  { id: 'jds', label: 'Uploaded JDs', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
  { id: 'resumes', label: 'Uploaded Resumes & Insights', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01' },
  { id: 'tender-portals', label: 'Tender Portals', icon: 'M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z' },
  { id: 'tender-categories', label: 'Tender Categories', icon: 'M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z' },
];

export function renderAdminPortal(container, currentUser, activeTab = 'dashboard') {
  let collapsed = false;
  try { collapsed = localStorage.getItem('talentlens_admin_sidebar_collapsed') === '1'; } catch {}

  const state = {
    tab: ADMIN_TABS.some((t) => t.id === activeTab) ? activeTab : 'dashboard',
    collapsed,
    users: { search: '', role: '', status: '', page: 1, perPage: 10 },
    jds: { search: '', company: '', minExp: '', page: 1, perPage: 10 },
    resumes: { search: '', jdId: '', minMatch: '', page: 1, perPage: 10 },
  };

  container.innerHTML = `
    <div class="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col lg:flex-row gap-6">
      <!-- Collapsible Admin Sidebar -->
      <aside id="admin-sidebar" class="${state.collapsed ? 'lg:w-16' : 'lg:w-64'} shrink-0 transition-all duration-200">
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-2.5 sticky top-20 flex flex-col gap-2">
          <div id="admin-sidebar-header" class="flex items-center ${state.collapsed ? 'justify-center' : 'justify-between'} px-2 py-2 border-b border-slate-100">
            <div class="admin-nav-meta ${state.collapsed ? 'hidden' : ''} min-w-0">
              <span class="text-[10px] font-bold uppercase tracking-wider text-brand-600">Administrator Console</span>
              <div class="font-display font-bold text-sm text-navy-900 mt-0.5 truncate">${esc(currentUser.full_name)}</div>
              <div class="text-xs text-slate-500 truncate">${esc(currentUser.email)}</div>
            </div>
            <button type="button" id="btn-toggle-admin-sidebar" title="${state.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-label="Toggle admin navigation sidebar" class="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 flex items-center justify-center shrink-0 transition">
              <svg id="admin-sidebar-chevron" class="w-4 h-4 transition-transform ${state.collapsed ? 'rotate-180' : ''}" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M11 19l-7-7 7-7m8 14l-7-7 7-7"/></svg>
            </button>
          </div>
          <nav class="space-y-1" id="admin-sidebar-nav" aria-label="Admin console navigation">
            ${ADMIN_TABS.map((t) => `
              <button type="button" data-admin-tab="${t.id}" title="${esc(t.label)}" class="sidebar-link ${state.tab === t.id ? 'active' : ''} ${state.collapsed ? 'justify-center !px-2' : ''}">
                <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="${t.icon}"/></svg>
                <span class="admin-nav-label ${state.collapsed ? 'hidden' : ''} truncate">${esc(t.label)}</span>
              </button>
            `).join('')}
          </nav>
          <div class="mt-2 pt-2 border-t border-slate-100 px-0.5">
            <a href="#/user" id="admin-open-user-link" title="Open User Screening Portal" class="flex items-center justify-center gap-1.5 w-full py-2 ${state.collapsed ? 'px-2' : 'px-3'} rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition">
              <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6"/></svg>
              <span class="admin-nav-label ${state.collapsed ? 'hidden' : ''} truncate">Open User Portal</span>
            </a>
          </div>
        </div>
      </aside>

      <!-- Admin Content Panel -->
      <section id="admin-content" class="flex-1 min-w-0"></section>
    </div>
  `;

  const sidebarEl = container.querySelector('#admin-sidebar');
  const headerEl = container.querySelector('#admin-sidebar-header');
  const toggleBtn = container.querySelector('#btn-toggle-admin-sidebar');
  const chevronEl = container.querySelector('#admin-sidebar-chevron');
  const userLink = container.querySelector('#admin-open-user-link');
  const contentEl = container.querySelector('#admin-content');
  const navButtons = container.querySelectorAll('[data-admin-tab]');

  function applyCollapseUi() {
    sidebarEl.classList.toggle('lg:w-16', state.collapsed);
    sidebarEl.classList.toggle('lg:w-64', !state.collapsed);
    chevronEl.classList.toggle('rotate-180', state.collapsed);
    toggleBtn.title = state.collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    headerEl.classList.toggle('justify-center', state.collapsed);
    headerEl.classList.toggle('justify-between', !state.collapsed);
    container.querySelectorAll('.admin-nav-meta, .admin-nav-label').forEach((el) => el.classList.toggle('hidden', state.collapsed));
    navButtons.forEach((b) => {
      b.classList.toggle('justify-center', state.collapsed);
      b.classList.toggle('!px-2', state.collapsed);
    });
    userLink.classList.toggle('px-2', state.collapsed);
    userLink.classList.toggle('px-3', !state.collapsed);
  }

  toggleBtn.addEventListener('click', () => {
    state.collapsed = !state.collapsed;
    try { localStorage.setItem('talentlens_admin_sidebar_collapsed', state.collapsed ? '1' : '0'); } catch {}
    applyCollapseUi();
  });

  function switchTab(tabId) {
    state.tab = tabId;
    navButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.adminTab === tabId));
    if (tabId === 'dashboard') loadDashboard();
    else if (tabId === 'users') loadUsers();
    else if (tabId === 'llm') loadLlmProviders();
    else if (tabId === 'jds') loadJds();
    else if (tabId === 'resumes') loadResumes();
    else if (tabId === 'tender-portals') loadTenderPortals();
    else if (tabId === 'tender-categories') loadTenderCategories();
  }

  navButtons.forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.adminTab)));

  // -------------------------------------------------------------------------
  // 1. DASHBOARD
  // -------------------------------------------------------------------------
  async function loadDashboard() {
    contentEl.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500"><span class="spinner spinner-dark mr-2"></span>Loading Admin KPIs...</div>`;
    try {
      const [data, limits] = await Promise.all([
        apiRequest('/admin/dashboard'),
        loadLimitationsConfig(true),
      ]);
      const { kpis, active_provider: prov, match_distribution: dist, recent_screenings: recent } = data;
      const provReady = prov && prov.is_enabled && prov.has_key;

      const totalDist = Math.max(1, (dist.strong_fit || 0) + (dist.good_fit || 0) + (dist.moderate_fit || 0) + (dist.low_fit || 0));
      const pctOf = (n) => Math.round(((n || 0) / totalDist) * 100);

      contentEl.innerHTML = `
        <div class="space-y-6">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">Admin Dashboard</h1>
              <p class="text-sm text-slate-500">Live operational telemetry across Visual IT Solutions recruitment workflows.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button type="button" id="btn-admin-limitations" class="px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100 shadow-sm transition">
                Known Limitations
              </button>
              <button type="button" id="btn-export-dash" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-sm transition">
                Export KPI Snapshot (CSV)
              </button>
            </div>
          </div>

          <!-- 5 KPI Cards -->
          <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
              <div class="text-xs font-semibold text-slate-500">Total JDs</div>
              <div class="font-display font-extrabold text-3xl text-navy-900 mt-1.5">${esc(kpis.total_jds)}</div>
              <div class="text-[11px] text-slate-400 mt-1">Parsed job descriptions</div>
            </div>
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
              <div class="text-xs font-semibold text-slate-500">Total Resumes</div>
              <div class="font-display font-extrabold text-3xl text-navy-900 mt-1.5">${esc(kpis.total_resumes)}</div>
              <div class="text-[11px] text-slate-400 mt-1">${esc(kpis.edited_resumes_count)} edited/branded files</div>
            </div>
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
              <div class="text-xs font-semibold text-slate-500">Average Match %</div>
              <div class="font-display font-extrabold text-3xl text-brand-600 mt-1.5">${esc(kpis.avg_match_pct)}%</div>
              <div class="text-[11px] text-slate-400 mt-1">Across screened resumes</div>
            </div>
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm">
              <div class="text-xs font-semibold text-slate-500">Active Users</div>
              <div class="font-display font-extrabold text-3xl text-emerald-700 mt-1.5">${esc(kpis.active_users)}</div>
              <div class="text-[11px] text-slate-400 mt-1">of ${esc(kpis.total_users)} total accounts</div>
            </div>
            <div id="kpi-provider-card" class="bg-white rounded-2xl border ${provReady ? 'border-emerald-200' : 'border-amber-300 bg-amber-50/30'} p-4 shadow-sm cursor-pointer hover:shadow-md transition" title="Open LLM Provider & Keys">
              <div class="flex items-center justify-between">
                <span class="text-xs font-semibold text-slate-500">API Provider Status</span>
                <span class="w-2.5 h-2.5 rounded-full ${provReady ? 'bg-emerald-500' : 'bg-amber-500'}"></span>
              </div>
              <div class="font-display font-bold text-base text-navy-900 mt-1.5 truncate">${esc(prov ? prov.display_name : 'Not Selected')}</div>
              <div class="text-[11px] ${provReady ? 'text-emerald-700' : 'text-amber-700'} font-medium mt-1 leading-tight">
                ${provReady ? `Ready • ${esc(prov.model_name)}` : 'API Key Missing → Configure'}
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <!-- Match Distribution -->
            <div class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm">
              <h2 class="font-display font-bold text-sm text-navy-900 mb-4">Candidate Match Distribution</h2>
              <div class="space-y-3.5 text-xs">
                ${[
                  { label: 'Strong Fit (80–100%)', count: dist.strong_fit, color: 'bg-emerald-500' },
                  { label: 'Good Fit (60–79%)', count: dist.good_fit, color: 'bg-blue-500' },
                  { label: 'Moderate Fit (40–59%)', count: dist.moderate_fit, color: 'bg-amber-500' },
                  { label: 'Low Fit (<40%)', count: dist.low_fit, color: 'bg-rose-500' },
                ].map((b) => `
                  <div>
                    <div class="flex justify-between mb-1">
                      <span class="text-slate-600 font-medium">${b.label}</span>
                      <span class="font-bold text-slate-800">${b.count || 0}</span>
                    </div>
                    <div class="match-bar-track"><div class="match-bar-fill ${b.color}" style="width:${kpis.total_resumes ? pctOf(b.count) : 0}%"></div></div>
                  </div>
                `).join('')}
              </div>
            </div>

            <!-- Recent Screenings -->
            <div class="lg:col-span-2 bg-white rounded-2xl border border-slate-200/80 p-5 shadow-sm">
              <div class="flex items-center justify-between mb-3">
                <h2 class="font-display font-bold text-sm text-navy-900">Recent AI Resume Screenings</h2>
                <button type="button" id="btn-go-resumes" class="text-xs font-semibold text-brand-600 hover:underline">View All →</button>
              </div>
              ${recent.length ? `
                <div class="overflow-x-auto">
                  <table class="w-full text-left text-xs data-table">
                    <thead><tr class="border-b border-slate-100"><th class="py-2 pr-3">Candidate</th><th class="py-2 px-3">Company / Role</th><th class="py-2 px-3">Match</th><th class="py-2 pl-3 text-right">Action</th></tr></thead>
                    <tbody class="divide-y divide-slate-100">
                      ${recent.map((r) => {
                        const t = matchTone(r.match_percentage);
                        return `
                          <tr>
                            <td class="py-2.5 pr-3 font-semibold text-navy-900">${esc(r.candidate_name)}<div class="text-[11px] font-normal text-slate-400">${esc(r.candidate_experience_label)}</div></td>
                            <td class="py-2.5 px-3">${esc(r.jd_company_name)}<div class="text-[11px] text-slate-500">${esc(r.jd_role_title)}</div></td>
                            <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded-full font-bold border ${t.badge}">${esc(r.match_percentage)}%</span></td>
                            <td class="py-2.5 pl-3 text-right"><button type="button" data-open-insight="${r.id}" class="text-brand-600 font-semibold hover:underline">Insights</button></td>
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              ` : `
                <div class="py-8 text-center text-xs text-slate-500">
                  No resumes screened yet. Configure your LLM API key under <strong>LLM Provider & Keys</strong> and run your first screening in the User Portal.
                </div>
              `}
            </div>
          </div>

          <!-- Hosting, SQLite & Storage Limitations Notice + Configurable Ceilings -->
          <div class="bg-white rounded-2xl border border-amber-200/90 p-5 shadow-sm space-y-4">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-900">ResellerClub Hosting &amp; Ops Notice</span>
                  <span class="text-xs text-slate-500">SQLite WAL (~${esc(limits.hosting_guidance.sqlite_concurrent_recruiters)} concurrent recruiters)</span>
                </div>
                <h2 class="font-display font-bold text-sm text-navy-900 mt-1">Enforced Upload Ceilings &amp; Storage Guidance</h2>
                <p class="text-xs text-slate-600 mt-0.5">${esc(limits.hosting_guidance.db_backup_note)} ${esc(limits.hosting_guidance.storage_cleanup_note)}</p>
              </div>
              <button type="button" id="btn-admin-limitations-card" class="px-3 py-1.5 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800 shrink-0">View All 5 Limitations</button>
            </div>

            <form id="form-admin-limits" class="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end pt-3 border-t border-slate-100">
              <div>
                <label class="block text-[11px] font-semibold text-slate-600 mb-1">Max Screening Batch (default 10)</label>
                <input name="max_screening_batch_size" type="number" min="1" max="50" value="${esc(limits.max_screening_batch_size)}" class="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              </div>
              <div>
                <label class="block text-[11px] font-semibold text-slate-600 mb-1">Max Resume Edit Batch</label>
                <input name="max_edit_batch_size" type="number" min="1" max="50" value="${esc(limits.max_edit_batch_size)}" class="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              </div>
              <div>
                <label class="block text-[11px] font-semibold text-slate-600 mb-1">Max File Size (MB)</label>
                <input name="max_file_size_mb" type="number" min="1" max="25" value="${esc(limits.max_file_size_mb)}" class="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold" />
              </div>
              <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 transition">Save Limits</button>
            </form>
          </div>
        </div>
      `;

      contentEl.querySelector('#btn-admin-limitations')?.addEventListener('click', () => openLimitationsModal(getLimits()));
      contentEl.querySelector('#btn-admin-limitations-card')?.addEventListener('click', () => openLimitationsModal(getLimits()));
      contentEl.querySelector('#form-admin-limits')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await apiRequest('/admin/limitations', {
            method: 'PUT',
            body: {
              max_screening_batch_size: Number(fd.get('max_screening_batch_size')),
              max_edit_batch_size: Number(fd.get('max_edit_batch_size')),
              max_file_size_mb: Number(fd.get('max_file_size_mb')),
            },
          });
          setLimits(res.limits);
          showToast(`Upload limits updated (Max batch: ${res.limits.max_screening_batch_size}, Max file: ${res.limits.max_file_size_mb} MB).`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      contentEl.querySelector('#btn-go-resumes')?.addEventListener('click', () => switchTab('resumes'));
      contentEl.querySelector('#kpi-provider-card')?.addEventListener('click', () => switchTab('llm'));
      contentEl.querySelector('#btn-export-dash')?.addEventListener('click', () => {
        downloadCsv('TalentLens_Dashboard_KPIs.csv', ['Metric', 'Value'], [
          ['Total JDs', kpis.total_jds],
          ['Total Resumes', kpis.total_resumes],
          ['Average Match %', `${kpis.avg_match_pct}%`],
          ['Active Users', kpis.active_users],
          ['Total Users', kpis.total_users],
          ['Edited/Branded Resumes', kpis.edited_resumes_count],
          ['Active LLM Provider', prov ? `${prov.display_name} (${prov.model_name})` : 'None'],
          ['API Key Ready', provReady ? 'Yes' : 'No'],
        ]);
        showToast('Exported KPI snapshot CSV.', 'success');
      });
      contentEl.querySelectorAll('[data-open-insight]').forEach((b) => {
        b.addEventListener('click', () => viewFullInsight(b.dataset.openInsight));
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 2. USER CONTROL
  // -------------------------------------------------------------------------
  async function loadUsers() {
    const u = state.users;
    const qs = new URLSearchParams({ search: u.search, role: u.role, status: u.status, page: u.page, per_page: u.perPage });
    try {
      const data = await apiRequest(`/admin/users?${qs}`);
      contentEl.innerHTML = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">User Control</h1>
              <p class="text-sm text-slate-500">Create accounts, control role access, activate/deactivate users, and reset passwords.</p>
            </div>
            <button type="button" id="btn-add-user" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 shadow-sm transition">+ Create User</button>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="p-4 border-b border-slate-100 flex flex-wrap items-center gap-3">
              <input id="u-search" type="search" value="${esc(u.search)}" placeholder="Search name or email..." class="flex-1 min-w-[200px] px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              <select id="u-role" class="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white">
                <option value="">All Roles</option>
                <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
                <option value="user" ${u.role === 'user' ? 'selected' : ''}>User (Recruiter)</option>
              </select>
              <select id="u-status" class="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white">
                <option value="">All Status</option>
                <option value="active" ${u.status === 'active' ? 'selected' : ''}>Active</option>
                <option value="inactive" ${u.status === 'inactive' ? 'selected' : ''}>Inactive</option>
              </select>
              <button type="button" id="u-apply" class="px-3.5 py-2 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800">Filter</button>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left text-sm data-table">
                <thead>
                  <tr class="border-b border-slate-100">
                    <th class="px-4 py-3">Name & Email</th>
                    <th class="px-4 py-3">Role</th>
                    <th class="px-4 py-3">Status</th>
                    <th class="px-4 py-3">Last Login</th>
                    <th class="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${data.items.map((row) => `
                    <tr>
                      <td class="px-4 py-3">
                        <div class="font-semibold text-navy-900">${esc(row.full_name)} ${Number(row.id) === Number(currentUser.id) ? '<span class="ml-1 text-[10px] px-1.5 py-0.5 rounded bg-brand-50 text-brand-700 font-bold">You</span>' : ''}</div>
                        <div class="text-xs text-slate-500">${esc(row.email)}</div>
                      </td>
                      <td class="px-4 py-3">
                        <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${row.role === 'admin' ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-slate-100 text-slate-700'}">${esc(row.role)}</span>
                      </td>
                      <td class="px-4 py-3">
                        <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${Number(row.is_active) === 1 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}">
                          <span class="w-1.5 h-1.5 rounded-full ${Number(row.is_active) === 1 ? 'bg-emerald-500' : 'bg-rose-500'}"></span>
                          ${Number(row.is_active) === 1 ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td class="px-4 py-3 text-xs text-slate-500">${formatDateTime(row.last_login_at)}</td>
                      <td class="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        <button type="button" data-u-toggle="${row.id}" data-active="${row.is_active}" class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium hover:bg-slate-50">
                          ${Number(row.is_active) === 1 ? 'Deactivate' : 'Activate'}
                        </button>
                        <button type="button" data-u-reset="${row.id}" data-email="${esc(row.email)}" class="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium hover:bg-slate-50">Reset PW</button>
                        <button type="button" data-u-del="${row.id}" data-email="${esc(row.email)}" class="px-2.5 py-1 rounded-lg border border-rose-200 text-rose-700 text-xs font-medium hover:bg-rose-50">Delete</button>
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-xs text-slate-500">No users matched your filter.</td></tr>'}
                </tbody>
              </table>
            </div>
            ${renderPagination({ page: data.page, perPage: data.per_page, total: data.total })}
          </div>
        </div>
      `;

      const applyFilters = () => {
        state.users.search = contentEl.querySelector('#u-search').value.trim();
        state.users.role = contentEl.querySelector('#u-role').value;
        state.users.status = contentEl.querySelector('#u-status').value;
        state.users.page = 1;
        loadUsers();
      };
      contentEl.querySelector('#u-apply').addEventListener('click', applyFilters);
      contentEl.querySelector('#u-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') applyFilters(); });
      contentEl.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => { state.users.page = Number(b.dataset.page); loadUsers(); }));

      contentEl.querySelector('#btn-add-user').addEventListener('click', () => {
        openModal({
          title: 'Create New Account',
          subtitle: 'Provision a new Recruiter or Administrator for TalentLens AI.',
          bodyHtml: `
            <form id="form-create-user" class="space-y-4">
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input name="full_name" required class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm" placeholder="e.g. Priya Sharma" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Work Email</label>
                <input name="email" type="email" required class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm" placeholder="priya@visualit.in" />
              </div>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Role</label>
                  <select name="role" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm bg-white">
                    <option value="user">User (Recruiter)</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Initial Password</label>
                  <input name="password" type="password" minlength="8" required class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm" placeholder="Min 8 chars" />
                </div>
              </div>
              <div class="flex justify-end gap-2 pt-2">
                <button type="button" data-modal-close class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700">Create User</button>
              </div>
            </form>
          `,
          onMount: (root) => {
            root.querySelector('#form-create-user').addEventListener('submit', async (e) => {
              e.preventDefault();
              const fd = new FormData(e.target);
              try {
                await apiRequest('/admin/users', { method: 'POST', body: Object.fromEntries(fd.entries()) });
                closeModal();
                showToast('User account created successfully.', 'success');
                loadUsers();
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      });

      contentEl.querySelectorAll('[data-u-toggle]').forEach((b) => {
        b.addEventListener('click', async () => {
          const next = Number(b.dataset.active) === 1 ? 0 : 1;
          try {
            await apiRequest(`/admin/users/${b.dataset.uToggle}`, { method: 'PUT', body: { is_active: next } });
            showToast(next ? 'User activated.' : 'User deactivated & sessions revoked.', 'success');
            loadUsers();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });

      contentEl.querySelectorAll('[data-u-reset]').forEach((b) => {
        b.addEventListener('click', () => {
          openModal({
            title: 'Reset Password',
            subtitle: `Set a new password for ${b.dataset.email}`,
            bodyHtml: `
              <form id="form-reset-pw" class="space-y-4">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">New Password (min 8 characters)</label>
                  <input name="new_password" type="password" minlength="8" required class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm" />
                </div>
                <div class="flex justify-end gap-2">
                  <button type="button" data-modal-close class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
                  <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold">Update Password</button>
                </div>
              </form>
            `,
            onMount: (root) => {
              root.querySelector('#form-reset-pw').addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                  await apiRequest(`/admin/users/${b.dataset.uReset}/reset-password`, { method: 'POST', body: { new_password: fd.get('new_password') } });
                  closeModal();
                  showToast('Password updated and existing sessions cleared.', 'success');
                } catch (err) { showToast(err.message, 'error'); }
              });
            },
          });
        });
      });

      contentEl.querySelectorAll('[data-u-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm(`Permanently delete user ${b.dataset.email}?`)) return;
          try {
            await apiRequest(`/admin/users/${b.dataset.uDel}`, { method: 'DELETE' });
            showToast('User deleted.', 'success');
            loadUsers();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 3. LLM PROVIDER & API KEY MANAGER
  // -------------------------------------------------------------------------
  async function loadLlmProviders() {
    try {
      const data = await apiRequest('/admin/llm-providers');
      contentEl.innerHTML = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">LLM Provider & API Key Manager</h1>
              <p class="text-sm text-slate-500">Keys are encrypted at rest with AES-256-GCM and never exposed raw. Defaults to Google Gemini when configured.</p>
            </div>
            <button type="button" id="btn-add-provider" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 shadow-sm transition">+ Add Provider</button>
          </div>

          <div class="grid grid-cols-1 gap-4">
            ${data.items.map((p) => `
              <div class="bg-white rounded-2xl border ${p.is_active ? 'border-brand-500 ring-1 ring-brand-500/20' : 'border-slate-200/80'} p-5 shadow-sm">
                <div class="flex flex-wrap items-start justify-between gap-4">
                  <div class="space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <h3 class="font-display font-bold text-base text-navy-900">${esc(p.display_name)}</h3>
                      <span class="px-2 py-0.5 rounded-md bg-slate-100 font-mono text-[11px] text-slate-700">${esc(p.provider_key)}</span>
                      ${p.is_active ? '<span class="px-2.5 py-0.5 rounded-full bg-brand-600 text-white text-[11px] font-bold">ACTIVE ENGINE</span>' : ''}
                      ${!p.is_enabled ? '<span class="px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[11px] font-semibold">Disabled</span>' : ''}
                    </div>
                    <div class="text-xs text-slate-500 flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>Model: <strong class="font-mono text-slate-700">${esc(p.model_name)}</strong></span>
                      <span>Type: <strong class="text-slate-700">${esc(p.provider_type)}</strong></span>
                      <span>Env Fallback: <span class="font-mono text-slate-600">${esc(p.env_key_name || 'None')}</span></span>
                    </div>
                    <div class="text-xs pt-1 flex flex-wrap items-center gap-3">
                      ${p.has_key
                        ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono text-[11px]">Key: ${esc(p.api_key_masked)} (${p.key_source === 'db' ? 'Encrypted DB' : '.env'})</span>`
                        : `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-semibold">No API Key Configured</span>`
                      }
                      ${p.last_test_status ? `
                        <span class="text-[11px] ${p.last_test_status === 'ok' ? 'text-emerald-700' : 'text-rose-600'}">
                          Last test: ${esc(p.last_test_message || p.last_test_status)}
                        </span>
                      ` : ''}
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2">
                    ${!p.is_active ? `<button type="button" data-prov-activate="${p.id}" class="px-3 py-1.5 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800">Set Active</button>` : ''}
                    <button type="button" data-prov-test="${p.id}" class="px-3 py-1.5 rounded-xl border border-brand-200 bg-brand-50 text-brand-700 text-xs font-semibold hover:bg-brand-100">Test API</button>
                    <button type="button" data-prov-edit="${p.id}" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50">Edit / Key</button>
                    <button type="button" data-prov-toggle="${p.id}" data-enabled="${p.is_enabled ? 1 : 0}" class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50">${p.is_enabled ? 'Disable' : 'Enable'}</button>
                    ${!['gemini', 'openai', 'anthropic'].includes(p.provider_key) ? `<button type="button" data-prov-del="${p.id}" class="px-2.5 py-1.5 rounded-xl border border-rose-200 text-rose-700 text-xs font-medium hover:bg-rose-50">Delete</button>` : ''}
                  </div>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `;

      const openProviderForm = (existing = null) => {
        openModal({
          title: existing ? `Configure ${existing.display_name}` : 'Add LLM Provider',
          subtitle: existing ? 'Leave API Key blank to keep the currently saved encrypted key.' : 'Add Gemini, OpenAI, Anthropic, or any OpenAI-compatible endpoint.',
          bodyHtml: `
            <form id="form-provider" class="space-y-4">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Provider Key (slug)</label>
                  <input name="provider_key" value="${esc(existing?.provider_key || '')}" ${existing ? 'readonly class="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-100 text-sm font-mono"' : 'required class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono" placeholder="e.g. groq or openrouter"'} />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Display Name</label>
                  <input name="display_name" required value="${esc(existing?.display_name || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm" placeholder="e.g. Google Gemini" />
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Protocol Type</label>
                  <select name="provider_type" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm bg-white">
                    ${['gemini', 'openai', 'anthropic', 'openai_compatible'].map((t) => `<option value="${t}" ${existing?.provider_type === t ? 'selected' : ''}>${t}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Model Name</label>
                  <input name="model_name" required value="${esc(existing?.model_name || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono" placeholder="e.g. gemini-3.5-flash-lite" />
                </div>
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">API Base URL</label>
                <input name="api_base_url" required value="${esc(existing?.api_base_url || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono" placeholder="https://generativelanguage.googleapis.com/v1beta" />
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Secret API Key ${existing?.has_key ? '(saved — enter new to replace)' : ''}</label>
                  <input name="api_key" type="password" autocomplete="new-password" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono" placeholder="${existing?.has_key ? esc(existing.api_key_masked) : 'Paste API key...'}" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-700 mb-1">Optional .env Key Fallback</label>
                  <input name="env_key_name" value="${esc(existing?.env_key_name || '')}" class="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-mono" placeholder="GEMINI_API_KEY" />
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-4 pt-1">
                <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input type="checkbox" name="is_active" ${existing?.is_active ? 'checked' : ''} class="rounded border-slate-300 text-brand-600" />
                  Set as Active LLM Provider
                </label>
                ${existing?.key_source === 'db' ? `
                  <label class="inline-flex items-center gap-2 text-xs font-medium text-rose-700">
                    <input type="checkbox" name="clear_api_key" class="rounded border-slate-300 text-rose-600" />
                    Remove Saved DB Key
                  </label>
                ` : ''}
              </div>
              <div class="flex justify-end gap-2 pt-2">
                <button type="button" data-modal-close class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700">Save Provider</button>
              </div>
            </form>
          `,
          onMount: (root) => {
            root.querySelector('#form-provider').addEventListener('submit', async (e) => {
              e.preventDefault();
              const fd = new FormData(e.target);
              const payload = {
                provider_key: fd.get('provider_key'),
                display_name: fd.get('display_name'),
                provider_type: fd.get('provider_type'),
                api_base_url: fd.get('api_base_url'),
                model_name: fd.get('model_name'),
                env_key_name: fd.get('env_key_name'),
                api_key: fd.get('api_key'),
                is_active: fd.get('is_active') === 'on',
                clear_api_key: fd.get('clear_api_key') === 'on',
              };
              try {
                if (existing) await apiRequest(`/admin/llm-providers/${existing.id}`, { method: 'PUT', body: payload });
                else await apiRequest('/admin/llm-providers', { method: 'POST', body: payload });
                closeModal();
                showToast('LLM provider configuration saved.', 'success');
                loadLlmProviders();
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      };

      contentEl.querySelector('#btn-add-provider').addEventListener('click', () => openProviderForm(null));
      contentEl.querySelectorAll('[data-prov-edit]').forEach((b) => {
        const prov = data.items.find((x) => Number(x.id) === Number(b.dataset.provEdit));
        b.addEventListener('click', () => openProviderForm(prov));
      });
      contentEl.querySelectorAll('[data-prov-activate]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiRequest(`/admin/llm-providers/${b.dataset.provActivate}/activate`, { method: 'POST' });
            showToast('Active LLM provider updated.', 'success');
            loadLlmProviders();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      contentEl.querySelectorAll('[data-prov-toggle]').forEach((b) => {
        b.addEventListener('click', async () => {
          const next = Number(b.dataset.enabled) === 1 ? false : true;
          try {
            await apiRequest(`/admin/llm-providers/${b.dataset.provToggle}`, { method: 'PUT', body: { is_enabled: next } });
            showToast(next ? 'Provider enabled.' : 'Provider disabled.', 'success');
            loadLlmProviders();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      contentEl.querySelectorAll('[data-prov-test]').forEach((b) => {
        b.addEventListener('click', async () => {
          const orig = b.textContent;
          b.disabled = true;
          b.textContent = 'Testing...';
          try {
            const r = await apiRequest(`/admin/llm-providers/${b.dataset.provTest}/test`, { method: 'POST', body: {} });
            showToast(r.message || 'API connection verified!', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            b.disabled = false;
            b.textContent = orig;
            loadLlmProviders();
          }
        });
      });
      contentEl.querySelectorAll('[data-prov-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this custom LLM provider?')) return;
          try {
            await apiRequest(`/admin/llm-providers/${b.dataset.provDel}`, { method: 'DELETE' });
            showToast('Provider deleted.', 'success');
            loadLlmProviders();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 4. UPLOADED JDs TABLE
  // -------------------------------------------------------------------------
  async function loadJds() {
    const j = state.jds;
    const qs = new URLSearchParams({ search: j.search, company: j.company, min_exp: j.minExp, page: j.page, per_page: j.perPage });
    try {
      const data = await apiRequest(`/admin/jds?${qs}`);
      contentEl.innerHTML = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">Uploaded Job Descriptions</h1>
              <p class="text-sm text-slate-500">All parsed client JDs across TalentLens AI with editable compensation, skills, and experience criteria.</p>
            </div>
            <button type="button" id="btn-export-jds" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-sm">Export JDs CSV</button>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="p-4 border-b border-slate-100 flex flex-wrap items-center gap-3">
              <input id="jd-search" type="search" value="${esc(j.search)}" placeholder="Search company, role, skills, CTC..." class="flex-1 min-w-[210px] px-3.5 py-2 rounded-xl border border-slate-200 text-sm" />
              <input id="jd-min-exp" type="number" step="0.5" min="0" value="${esc(j.minExp)}" placeholder="Min Exp (yrs)" class="w-36 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
              <button type="button" id="jd-apply" class="px-3.5 py-2 rounded-xl bg-navy-900 text-white text-xs font-semibold">Filter</button>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs data-table">
                <thead>
                  <tr class="border-b border-slate-100">
                    <th class="px-4 py-3">Company Name</th>
                    <th class="px-4 py-3">Role</th>
                    <th class="px-4 py-3">Top Skills</th>
                    <th class="px-4 py-3">Req. Exp</th>
                    <th class="px-4 py-3">Offered Package / CTC</th>
                    <th class="px-4 py-3">Upload Date</th>
                    <th class="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${data.items.map((row) => `
                    <tr>
                      <td class="px-4 py-3 font-semibold text-navy-900">${esc(row.company_name)}<div class="text-[11px] font-normal text-slate-400">${esc(row.resume_count)} resumes</div></td>
                      <td class="px-4 py-3 font-medium text-slate-800">${esc(row.role_title)}<div class="text-[11px] text-slate-400">${esc(row.location || '')}</div></td>
                      <td class="px-4 py-3 max-w-xs">
                        <div class="flex flex-wrap gap-1">
                          ${(row.top_skills || []).slice(0, 5).map((s) => `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">${esc(s)}</span>`).join('') || '<span class="text-slate-400">—</span>'}
                        </div>
                      </td>
                      <td class="px-4 py-3 whitespace-nowrap font-medium text-slate-700">${esc(row.required_experience_label)}</td>
                      <td class="px-4 py-3 whitespace-nowrap font-semibold text-emerald-700">${esc(row.offered_package)}</td>
                      <td class="px-4 py-3 whitespace-nowrap text-slate-500">${formatDate(row.created_at)}</td>
                      <td class="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        <button type="button" data-jd-view="${row.id}" class="px-2.5 py-1 rounded-lg border border-slate-200 font-semibold text-brand-600 hover:bg-brand-50">View / Edit</button>
                        <button type="button" data-jd-del="${row.id}" class="px-2.5 py-1 rounded-lg border border-rose-200 text-rose-700 font-medium hover:bg-rose-50">Delete</button>
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="7" class="px-4 py-10 text-center text-slate-500">No job descriptions uploaded yet.</td></tr>'}
                </tbody>
              </table>
            </div>
            ${renderPagination({ page: data.page, perPage: data.per_page, total: data.total })}
          </div>
        </div>
      `;

      const apply = () => {
        state.jds.search = contentEl.querySelector('#jd-search').value.trim();
        state.jds.minExp = contentEl.querySelector('#jd-min-exp').value.trim();
        state.jds.page = 1;
        loadJds();
      };
      contentEl.querySelector('#jd-apply').addEventListener('click', apply);
      contentEl.querySelector('#jd-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
      contentEl.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => { state.jds.page = Number(b.dataset.page); loadJds(); }));

      contentEl.querySelector('#btn-export-jds').addEventListener('click', () => {
        downloadCsv('TalentLens_JDs.csv',
          ['Company Name', 'Role', 'Top Skills', 'Required Experience', 'Offered Package', 'Location', 'Upload Date'],
          data.items.map((r) => [r.company_name, r.role_title, (r.top_skills || []).join('; '), r.required_experience_label, r.offered_package, r.location, formatDate(r.created_at)])
        );
        showToast('Exported JDs table to CSV.', 'success');
      });

      contentEl.querySelectorAll('[data-jd-view]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            const { jd } = await apiRequest(`/admin/jds/${b.dataset.jdView}`);
            openModal({
              title: `Edit JD — ${jd.role_title}`,
              subtitle: `Source file: ${jd.original_filename}`,
              widthClass: 'max-w-2xl',
              bodyHtml: `
                <form id="form-edit-jd" class="space-y-4">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Company Name</label><input name="company_name" value="${esc(jd.company_name)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Role Title</label><input name="role_title" value="${esc(jd.role_title)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  </div>
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Top Skills (comma-separated)</label><input name="top_skills" value="${esc((jd.top_skills || []).join(', '))}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Req. Exp (Years)</label><input name="required_experience_years" type="number" step="0.5" value="${esc(jd.required_experience_years ?? '')}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Experience Label</label><input name="required_experience_label" value="${esc(jd.required_experience_label)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Offered Package / CTC</label><input name="offered_package" value="${esc(jd.offered_package)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  </div>
                  <div class="grid grid-cols-2 gap-3">
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Location</label><input name="location" value="${esc(jd.location)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                    <div><label class="block text-xs font-semibold text-slate-700 mb-1">Employment Type</label><input name="employment_type" value="${esc(jd.employment_type)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  </div>
                  <div>
                    <label class="block text-xs font-semibold text-slate-700 mb-1">Extracted JD Text Preview</label>
                    <pre class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] font-mono text-slate-600 max-h-44 overflow-y-auto whitespace-pre-wrap">${esc(jd.raw_text || '')}</pre>
                  </div>
                  <div class="flex justify-end gap-2 pt-2">
                    <button type="button" data-modal-close class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
                    <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold">Save JD Changes</button>
                  </div>
                </form>
              `,
              onMount: (root) => {
                root.querySelector('#form-edit-jd').addEventListener('submit', async (e) => {
                  e.preventDefault();
                  const fd = new FormData(e.target);
                  try {
                    await apiRequest(`/admin/jds/${jd.id}`, { method: 'PUT', body: Object.fromEntries(fd.entries()) });
                    closeModal();
                    showToast('Job Description updated.', 'success');
                    loadJds();
                  } catch (err) { showToast(err.message, 'error'); }
                });
              },
            });
          } catch (err) { showToast(err.message, 'error'); }
        });
      });

      contentEl.querySelectorAll('[data-jd-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this Job Description and all linked resume insights?')) return;
          try {
            await apiRequest(`/admin/jds/${b.dataset.jdDel}`, { method: 'DELETE' });
            showToast('Job Description deleted.', 'success');
            loadJds();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 5. UPLOADED RESUMES TABLE & FULL INSIGHTS
  // -------------------------------------------------------------------------
  async function loadResumes() {
    const r = state.resumes;
    const qs = new URLSearchParams({ search: r.search, jd_id: r.jdId, min_match: r.minMatch, page: r.page, per_page: r.perPage });
    try {
      const [data, jdList] = await Promise.all([
        apiRequest(`/admin/resumes?${qs}`),
        apiRequest('/admin/jds?per_page=100'),
      ]);

      contentEl.innerHTML = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">Uploaded Resumes & Full Insights</h1>
              <p class="text-sm text-slate-500">Complete candidate evaluations linked to JD requirements with 6-perspective drill-down drawer.</p>
            </div>
            <button type="button" id="btn-export-resumes" class="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-sm">Export Resumes CSV</button>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="p-4 border-b border-slate-100 flex flex-wrap items-center gap-3">
              <input id="res-search" type="search" value="${esc(r.search)}" placeholder="Search candidate, email, phone, company, skill..." class="flex-1 min-w-[200px] px-3.5 py-2 rounded-xl border border-slate-200 text-sm" />
              <select id="res-jd" class="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white max-w-[220px]">
                <option value="">All JDs</option>
                ${(jdList.items || []).map((jd) => `<option value="${jd.id}" ${String(r.jdId) === String(jd.id) ? 'selected' : ''}>${esc(jd.company_name)} — ${esc(jd.role_title)}</option>`).join('')}
              </select>
              <input id="res-min-match" type="number" min="0" max="100" value="${esc(r.minMatch)}" placeholder="Min Match %" class="w-32 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
              <button type="button" id="res-apply" class="px-3.5 py-2 rounded-xl bg-navy-900 text-white text-xs font-semibold">Filter</button>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full text-left text-xs data-table">
                <thead>
                  <tr class="border-b border-slate-100">
                    <th class="px-3.5 py-3">JD Company</th>
                    <th class="px-3.5 py-3">JD Top Skills</th>
                    <th class="px-3.5 py-3">Req. Exp</th>
                    <th class="px-3.5 py-3">Offered Pkg</th>
                    <th class="px-3.5 py-3">Candidate</th>
                    <th class="px-3.5 py-3">Cand. Exp</th>
                    <th class="px-3.5 py-3">Match %</th>
                    <th class="px-3.5 py-3">Email & Phone</th>
                    <th class="px-3.5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  ${data.items.map((row) => {
                    const t = matchTone(row.match_percentage);
                    return `
                      <tr>
                        <td class="px-3.5 py-3 font-semibold text-navy-900 whitespace-nowrap">${esc(row.jd_company_name)}<div class="text-[11px] font-normal text-slate-400 truncate max-w-[150px]">${esc(row.jd_role_title)}</div></td>
                        <td class="px-3.5 py-3 max-w-[180px]">
                          <div class="flex flex-wrap gap-1">
                            ${(row.jd_top_skills || []).slice(0, 3).map((s) => `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">${esc(s)}</span>`).join('') || '—'}
                          </div>
                        </td>
                        <td class="px-3.5 py-3 whitespace-nowrap text-slate-600">${esc(row.jd_required_experience_label)}</td>
                        <td class="px-3.5 py-3 whitespace-nowrap font-medium text-emerald-700">${esc(row.jd_offered_package)}</td>
                        <td class="px-3.5 py-3 font-semibold text-navy-900 whitespace-nowrap">${esc(row.candidate_name)}</td>
                        <td class="px-3.5 py-3 whitespace-nowrap text-slate-700">${esc(row.candidate_experience_label)}</td>
                        <td class="px-3.5 py-3 whitespace-nowrap">
                          <span class="px-2.5 py-0.5 rounded-full font-bold border ${t.badge}">${esc(row.match_percentage)}%</span>
                        </td>
                        <td class="px-3.5 py-3">
                          <div class="text-slate-700">${esc(row.candidate_email || '—')}</div>
                          <div class="text-[11px] text-slate-500">${esc(row.candidate_phone || '—')}</div>
                        </td>
                        <td class="px-3.5 py-3 text-right whitespace-nowrap space-x-1">
                          <button type="button" data-res-insight="${row.id}" class="px-2.5 py-1 rounded-lg bg-brand-600 text-white font-semibold hover:bg-brand-700">Full Insight</button>
                          <button type="button" data-res-edit="${row.id}" class="px-2 py-1 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">Edit</button>
                          <button type="button" data-res-del="${row.id}" class="px-2 py-1 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50">Del</button>
                        </td>
                      </tr>
                    `;
                  }).join('') || '<tr><td colspan="9" class="px-4 py-10 text-center text-slate-500">No screened resumes found yet.</td></tr>'}
                </tbody>
              </table>
            </div>
            ${renderPagination({ page: data.page, perPage: data.per_page, total: data.total })}
          </div>
        </div>
      `;

      const apply = () => {
        state.resumes.search = contentEl.querySelector('#res-search').value.trim();
        state.resumes.jdId = contentEl.querySelector('#res-jd').value;
        state.resumes.minMatch = contentEl.querySelector('#res-min-match').value.trim();
        state.resumes.page = 1;
        loadResumes();
      };
      contentEl.querySelector('#res-apply').addEventListener('click', apply);
      contentEl.querySelector('#res-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
      contentEl.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => { state.resumes.page = Number(b.dataset.page); loadResumes(); }));

      contentEl.querySelector('#btn-export-resumes').addEventListener('click', () => {
        downloadCsv('TalentLens_Resumes_Insights.csv',
          ['JD Company', 'JD Role', 'JD Top Skills', 'Req Exp', 'Offered Package', 'Candidate Name', 'Candidate Exp', 'Match %', 'Email', 'Phone', 'Date'],
          data.items.map((x) => [x.jd_company_name, x.jd_role_title, (x.jd_top_skills || []).join('; '), x.jd_required_experience_label, x.jd_offered_package, x.candidate_name, x.candidate_experience_label, `${x.match_percentage}%`, x.candidate_email, x.candidate_phone, formatDate(x.created_at)])
        );
        showToast('Exported resumes table to CSV.', 'success');
      });

      contentEl.querySelectorAll('[data-res-insight]').forEach((b) => b.addEventListener('click', () => viewFullInsight(b.dataset.resInsight)));
      contentEl.querySelectorAll('[data-res-edit]').forEach((b) => {
        const rec = data.items.find((x) => Number(x.id) === Number(b.dataset.resEdit));
        b.addEventListener('click', () => {
          openModal({
            title: `Edit Candidate — ${rec.candidate_name}`,
            bodyHtml: `
              <form id="form-edit-res" class="space-y-4">
                <div class="grid grid-cols-2 gap-3">
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Candidate Name</label><input name="candidate_name" value="${esc(rec.candidate_name)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Match %</label><input name="match_percentage" type="number" step="0.1" min="0" max="100" value="${esc(rec.match_percentage)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Email</label><input name="candidate_email" value="${esc(rec.candidate_email)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Phone</label><input name="candidate_phone" value="${esc(rec.candidate_phone)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Experience (Years)</label><input name="candidate_experience_years" type="number" step="0.5" value="${esc(rec.candidate_experience_years ?? '')}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                  <div><label class="block text-xs font-semibold text-slate-700 mb-1">Experience Label</label><input name="candidate_experience_label" value="${esc(rec.candidate_experience_label)}" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm" /></div>
                </div>
                <div class="flex justify-end gap-2 pt-2">
                  <button type="button" data-modal-close class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
                  <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold">Save</button>
                </div>
              </form>
            `,
            onMount: (root) => {
              root.querySelector('#form-edit-res').addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                  await apiRequest(`/admin/resumes/${rec.id}`, { method: 'PUT', body: Object.fromEntries(fd.entries()) });
                  closeModal();
                  showToast('Resume record updated.', 'success');
                  loadResumes();
                } catch (err) { showToast(err.message, 'error'); }
              });
            },
          });
        });
      });

      contentEl.querySelectorAll('[data-res-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this resume and its screening insights?')) return;
          try {
            await apiRequest(`/admin/resumes/${b.dataset.resDel}`, { method: 'DELETE' });
            showToast('Resume deleted.', 'success');
            loadResumes();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  async function viewFullInsight(resumeId) {
    try {
      const payload = await apiRequest(`/admin/resumes/${resumeId}/insights`);
      openFullInsightDrawer(payload);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // -------------------------------------------------------------------------
  // 6. TENDER PORTALS (controls "All Portals" dropdown in User Portal -> Tenders)
  // -------------------------------------------------------------------------
  async function loadTenderPortals() {
    contentEl.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500"><span class="spinner spinner-dark mr-2"></span>Loading Tender Portals...</div>`;
    try {
      const { items } = await apiRequest('/admin/tender-portals');
      contentEl.innerHTML = `
        <div class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">Tender Portals</h1>
              <p class="text-sm text-slate-500">Add, edit, enable/disable, or remove portals shown in the <strong>All Portals</strong> dropdown. Newly added active websites are automatically crawled on <strong>Sync Now</strong> and scheduled runs using the dynamic HTML adapter.</p>
            </div>
            <button type="button" id="btn-add-portal" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs sm:text-sm font-semibold hover:bg-brand-700 shadow-sm transition">
              + Add Portal
            </button>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="overflow-x-auto">
              <table class="data-table w-full text-sm">
                <thead>
                  <tr>
                    <th class="text-left">Order</th>
                    <th class="text-left">Display Label</th>
                    <th class="text-left">Short Badge</th>
                    <th class="text-left">Domain</th>
                    <th class="text-left">Status</th>
                    <th class="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${items.length ? items.map((p) => `
                    <tr>
                      <td class="text-slate-500 font-mono text-xs">${esc(p.sort_order)}</td>
                      <td>
                        <div class="font-semibold text-navy-900">${esc(p.label)}</div>
                        ${p.base_url ? `<a href="${esc(p.base_url)}" target="_blank" rel="noopener noreferrer" class="text-[11px] text-brand-600 hover:underline">${esc(p.base_url)}</a>` : ''}
                      </td>
                      <td><span class="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">${esc(p.short_label || p.label)}</span></td>
                      <td class="font-mono text-xs text-slate-600">${esc(p.domain)}</td>
                      <td>
                        <span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${p.is_enabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'}">
                          ${p.is_enabled ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td class="text-right whitespace-nowrap space-x-1">
                        <button type="button" data-tp-edit="${p.id}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">Edit</button>
                        <button type="button" data-tp-toggle="${p.id}" data-tp-next="${p.is_enabled ? 0 : 1}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">${p.is_enabled ? 'Disable' : 'Enable'}</button>
                        <button type="button" data-tp-del="${p.id}" class="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100">Delete</button>
                      </td>
                    </tr>
                  `).join('') : `<tr><td colspan="6" class="text-center py-8 text-slate-400">No tender portals configured. Click "+ Add Portal" to add one.</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      const openPortalModal = (existing = null) => {
        openModal({
          title: existing ? 'Edit Tender Portal' : 'Add Tender Portal',
          body: `
            <form id="form-tender-portal" class="space-y-4">
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Portal Domain *</label>
                <input name="domain" required value="${esc(existing?.domain || '')}" placeholder="e.g. tender.apeprocurement.gov.in" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-mono focus:ring-2 focus:ring-brand-500 outline-none" />
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Display Label *</label>
                  <input name="label" required value="${esc(existing?.label || '')}" placeholder="e.g. AP eProcurement" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Short Badge Label</label>
                  <input name="short_label" value="${esc(existing?.short_label || '')}" placeholder="e.g. AP eProc" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div class="sm:col-span-2">
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Base URL</label>
                  <input name="base_url" value="${esc(existing?.base_url || '')}" placeholder="https://tender.apeprocurement.gov.in" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Sort Order</label>
                  <input name="sort_order" type="number" value="${esc(existing?.sort_order ?? items.length + 1)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
              </div>
              <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                <input name="is_enabled" type="checkbox" ${!existing || existing.is_enabled ? 'checked' : ''} class="rounded border-slate-300" />
                <span>Show in Tenders "All Portals" dropdown</span>
              </label>
              <div class="flex justify-end gap-2 pt-2">
                <button type="button" data-close-modal class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700">${existing ? 'Save Changes' : 'Add Portal'}</button>
              </div>
            </form>
          `,
          onMount: (root) => {
            root.querySelector('#form-tender-portal').addEventListener('submit', async (e) => {
              e.preventDefault();
              const fd = new FormData(e.target);
              const payload = {
                domain: fd.get('domain'),
                label: fd.get('label'),
                short_label: fd.get('short_label'),
                base_url: fd.get('base_url'),
                sort_order: Number(fd.get('sort_order') || 0),
                is_enabled: e.target.is_enabled.checked ? 1 : 0,
              };
              try {
                if (existing) await apiRequest(`/admin/tender-portals/${existing.id}`, { method: 'PUT', body: payload });
                else await apiRequest('/admin/tender-portals', { method: 'POST', body: payload });
                closeModal();
                showToast(existing ? 'Tender portal updated.' : 'Tender portal added.', 'success');
                loadTenderPortals();
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      };

      contentEl.querySelector('#btn-add-portal').addEventListener('click', () => openPortalModal(null));
      contentEl.querySelectorAll('[data-tp-edit]').forEach((b) => {
        b.addEventListener('click', () => openPortalModal(items.find((x) => x.id === Number(b.dataset.tpEdit))));
      });
      contentEl.querySelectorAll('[data-tp-toggle]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiRequest(`/admin/tender-portals/${b.dataset.tpToggle}`, { method: 'PUT', body: { is_enabled: Number(b.dataset.tpNext) } });
            showToast('Portal status updated.', 'success');
            loadTenderPortals();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      contentEl.querySelectorAll('[data-tp-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Remove this tender portal from the dropdown?')) return;
          try {
            await apiRequest(`/admin/tender-portals/${b.dataset.tpDel}`, { method: 'DELETE' });
            showToast('Tender portal deleted.', 'success');
            loadTenderPortals();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // 7. TENDER CATEGORIES (controls "All Categories" dropdown in User Portal -> Tenders)
  // -------------------------------------------------------------------------
  async function loadTenderCategories() {
    contentEl.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500"><span class="spinner spinner-dark mr-2"></span>Loading Tender Categories...</div>`;
    try {
      const { items } = await apiRequest('/admin/tender-categories');
      contentEl.innerHTML = `
        <div class="space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="font-display font-extrabold text-2xl text-navy-900">Tender Categories</h1>
              <p class="text-sm text-slate-500">Add, edit, enable/disable, or remove categories shown in the <strong>All Categories</strong> dropdown inside Tenders.</p>
            </div>
            <button type="button" id="btn-add-category" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs sm:text-sm font-semibold hover:bg-brand-700 shadow-sm transition">
              + Add Category
            </button>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="overflow-x-auto">
              <table class="data-table w-full text-sm">
                <thead>
                  <tr>
                    <th class="text-left">Order</th>
                    <th class="text-left">Category Name</th>
                    <th class="text-left">Description</th>
                    <th class="text-left">Status</th>
                    <th class="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${items.length ? items.map((c) => `
                    <tr>
                      <td class="text-slate-500 font-mono text-xs">${esc(c.sort_order)}</td>
                      <td class="font-semibold text-navy-900">${esc(c.name)}</td>
                      <td class="text-xs text-slate-600">${esc(c.description || '—')}</td>
                      <td>
                        <span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${c.is_enabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'}">
                          ${c.is_enabled ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td class="text-right whitespace-nowrap space-x-1">
                        <button type="button" data-tc-edit="${c.id}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">Edit</button>
                        <button type="button" data-tc-toggle="${c.id}" data-tc-next="${c.is_enabled ? 0 : 1}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">${c.is_enabled ? 'Disable' : 'Enable'}</button>
                        <button type="button" data-tc-del="${c.id}" class="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100">Delete</button>
                      </td>
                    </tr>
                  `).join('') : `<tr><td colspan="5" class="text-center py-8 text-slate-400">No tender categories configured. Click "+ Add Category" to add one.</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      const openCategoryModal = (existing = null) => {
        openModal({
          title: existing ? 'Edit Tender Category' : 'Add Tender Category',
          body: `
            <form id="form-tender-category" class="space-y-4">
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div class="sm:col-span-2">
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Category Name *</label>
                  <input name="name" required value="${esc(existing?.name || '')}" placeholder="e.g. Cybersecurity" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
                <div>
                  <label class="block text-xs font-semibold text-slate-600 mb-1">Sort Order</label>
                  <input name="sort_order" type="number" value="${esc(existing?.sort_order ?? items.length + 1)}" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
                </div>
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Description</label>
                <input name="description" value="${esc(existing?.description || '')}" placeholder="Short note about this category" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-brand-500 outline-none" />
              </div>
              <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                <input name="is_enabled" type="checkbox" ${!existing || existing.is_enabled ? 'checked' : ''} class="rounded border-slate-300" />
                <span>Show in Tenders "All Categories" dropdown</span>
              </label>
              <div class="flex justify-end gap-2 pt-2">
                <button type="button" data-close-modal class="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
                <button type="submit" class="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700">${existing ? 'Save Changes' : 'Add Category'}</button>
              </div>
            </form>
          `,
          onMount: (root) => {
            root.querySelector('#form-tender-category').addEventListener('submit', async (e) => {
              e.preventDefault();
              const fd = new FormData(e.target);
              const payload = {
                name: fd.get('name'),
                description: fd.get('description'),
                sort_order: Number(fd.get('sort_order') || 0),
                is_enabled: e.target.is_enabled.checked ? 1 : 0,
              };
              try {
                if (existing) await apiRequest(`/admin/tender-categories/${existing.id}`, { method: 'PUT', body: payload });
                else await apiRequest('/admin/tender-categories', { method: 'POST', body: payload });
                closeModal();
                showToast(existing ? 'Tender category updated.' : 'Tender category added.', 'success');
                loadTenderCategories();
              } catch (err) { showToast(err.message, 'error'); }
            });
          },
        });
      };

      contentEl.querySelector('#btn-add-category').addEventListener('click', () => openCategoryModal(null));
      contentEl.querySelectorAll('[data-tc-edit]').forEach((b) => {
        b.addEventListener('click', () => openCategoryModal(items.find((x) => x.id === Number(b.dataset.tcEdit))));
      });
      contentEl.querySelectorAll('[data-tc-toggle]').forEach((b) => {
        b.addEventListener('click', async () => {
          try {
            await apiRequest(`/admin/tender-categories/${b.dataset.tcToggle}`, { method: 'PUT', body: { is_enabled: Number(b.dataset.tcNext) } });
            showToast('Category status updated.', 'success');
            loadTenderCategories();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      contentEl.querySelectorAll('[data-tc-del]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Remove this tender category from the dropdown?')) return;
          try {
            await apiRequest(`/admin/tender-categories/${b.dataset.tcDel}`, { method: 'DELETE' });
            showToast('Tender category deleted.', 'success');
            loadTenderCategories();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } catch (e) {
      contentEl.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">${esc(e.message)}</div>`;
    }
  }

  switchTab(state.tab);
}
