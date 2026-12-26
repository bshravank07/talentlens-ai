(() => {
  const API_BASE = (window.APP_CONFIG?.API_BASE_URL || '').replace(/\/+$/, '');

  const PORTAL_LABELS = {
    'tender.apeprocurement.gov.in': 'AP eProc',
    'etender.apgenco.gov.in': 'APGENCO',
    'tender.telangana.gov.in': 'TS Tender',
    'eprocurement.telangana.gov.in': 'TS eProc',
  };

  const state = {
    page: 1,
    pageSize: 25,
    search: '',
    portal: 'all',
    category: 'all',
    status: 'all',
    sortBy: 'latest',
    dateFrom: '',
    dateTo: '',
    minValue: '',
    maxValue: '',
    sampleMode: 'exclude',
    syncProtected: false,
    crawlRunning: false,
    syncToken: '',
    sampleBannerDismissed: false,
    extraColumns: {
      location: false,
      emd_amount: false,
      document_fee: false,
      status: true,
      tender_type: false,
      reference_no: false,
    },
  };

  const els = {
    sampleBanner: document.getElementById('sampleBanner'),
    btnDismissSampleBanner: document.getElementById('btnDismissSampleBanner'),
    toast: document.getElementById('toast'),
    kpiTotal: document.getElementById('kpiTotal'),
    kpiTotalMeta: document.getElementById('kpiTotalMeta'),
    kpiNew24h: document.getElementById('kpiNew24h'),
    kpiAiMode: document.getElementById('kpiAiMode'),
    kpiLastCrawl: document.getElementById('kpiLastCrawl'),
    kpiLastCrawlMeta: document.getElementById('kpiLastCrawlMeta'),
    kpiLastCrawlCard: document.getElementById('kpiLastCrawlCard'),
    kpiNextRun: document.getElementById('kpiNextRun'),
    kpiScheduleSlots: document.getElementById('kpiScheduleSlots'),
    filterSearch: document.getElementById('filterSearch'),
    filterPortal: document.getElementById('filterPortal'),
    filterCategory: document.getElementById('filterCategory'),
    filterStatus: document.getElementById('filterStatus'),
    filterSort: document.getElementById('filterSort'),
    filterDateFrom: document.getElementById('filterDateFrom'),
    filterDateTo: document.getElementById('filterDateTo'),
    filterMinValue: document.getElementById('filterMinValue'),
    filterMaxValue: document.getElementById('filterMaxValue'),
    btnToggleAdvanced: document.getElementById('btnToggleAdvanced'),
    advancedFilters: document.getElementById('advancedFilters'),
    btnResetFilters: document.getElementById('btnResetFilters'),
    btnColumnsMenu: document.getElementById('btnColumnsMenu'),
    columnsPopover: document.getElementById('columnsPopover'),
    tableHeadRow: document.getElementById('tableHeadRow'),
    tableBody: document.getElementById('tableBody'),
    tableLegendCounts: document.getElementById('tableLegendCounts'),
    paginationInfo: document.getElementById('paginationInfo'),
    pageSizeSelect: document.getElementById('pageSizeSelect'),
    pageButtons: document.getElementById('pageButtons'),
    btnExportCsv: document.getElementById('btnExportCsv'),
    btnSyncNow: document.getElementById('btnSyncNow'),
    syncSpinner: document.getElementById('syncSpinner'),
    syncLabel: document.getElementById('syncLabel'),
    btnCrawlLogs: document.getElementById('btnCrawlLogs'),
    drawerBackdrop: document.getElementById('drawerBackdrop'),
    detailDrawer: document.getElementById('detailDrawer'),
    drawerBadges: document.getElementById('drawerBadges'),
    drawerTitle: document.getElementById('drawerTitle'),
    drawerBody: document.getElementById('drawerBody'),
    btnCloseDrawer: document.getElementById('btnCloseDrawer'),
    modalBackdrop: document.getElementById('modalBackdrop'),
    crawlModal: document.getElementById('crawlModal'),
    crawlModalBody: document.getElementById('crawlModalBody'),
    btnCloseModal: document.getElementById('btnCloseModal'),
    tokenModal: document.getElementById('tokenModal'),
    tokenForm: document.getElementById('tokenForm'),
    syncTokenInput: document.getElementById('syncTokenInput'),
    btnCloseTokenModal: document.getElementById('btnCloseTokenModal'),
    btnCancelToken: document.getElementById('btnCancelToken'),
  };

  let toastTimer = null;
  let searchTimer = null;
  let pollTimer = null;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, durationMs = 3600) {
    els.toast.textContent = message;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.add('hidden');
    }, durationMs);
  }

  function formatDateShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  function formatDateTimeIst(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' IST';
  }

  function formatInrCompact(value) {
    if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) {
      return { short: '—', full: '' };
    }
    const num = Number(value);
    const full = '₹' + Math.round(num).toLocaleString('en-IN');
    if (num >= 10_000_000) {
      return { short: `₹${(num / 10_000_000).toFixed(2)} Cr`, full };
    }
    if (num >= 100_000) {
      return { short: `₹${(num / 100_000).toFixed(2)} L`, full };
    }
    return { short: full, full };
  }

  function formatClosingCountdown(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const diffDays = Math.ceil((ms - Date.now()) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) return 'Expired';
    if (diffDays === 0) return 'Closes today';
    if (diffDays === 1) return '1 day left';
    return `${diffDays}d left`;
  }

  function statusBadge(status) {
    const s = String(status || 'open').toLowerCase();
    if (s === 'closing_soon') return '<span class="badge badge-closing">Closing Soon</span>';
    if (s === 'closed') return '<span class="badge badge-closed">Closed</span>';
    if (s === 'cancelled') return '<span class="badge badge-error">Cancelled</span>';
    if (s === 'awarded') return '<span class="badge badge-portal">Awarded</span>';
    return '<span class="badge badge-open">Open</span>';
  }

  const NEW_ROW_WINDOW_MS = 24 * 60 * 60 * 1000;

  function isNewTender(t) {
    if (!t?.scraped_at) return false;
    const ms = Date.parse(t.scraped_at);
    if (!Number.isFinite(ms)) return false;
    return Date.now() - ms <= NEW_ROW_WINDOW_MS;
  }

  const COLUMN_SORT_MAP = {
    published_date: { asc: 'date_asc', desc: 'latest', defaultDir: 'desc' },
    tender_id: { asc: 'tender_id_asc', desc: 'tender_id_desc', defaultDir: 'asc' },
    department: { asc: 'department_asc', desc: 'department_desc', defaultDir: 'asc' },
    details: { asc: 'title_asc', desc: 'title_desc', defaultDir: 'asc' },
    estimated_value: { asc: 'value_asc', desc: 'value_desc', defaultDir: 'desc' },
    closing_date: { asc: 'closing_asc', desc: 'closing_desc', defaultDir: 'asc' },
    source_portal: { asc: 'portal_asc', desc: 'portal_desc', defaultDir: 'asc' },
    primary_category: { asc: 'category_asc', desc: 'category_desc', defaultDir: 'asc' },
    status: { asc: 'status_asc', desc: 'status_desc', defaultDir: 'asc' },
    location: { asc: 'location_asc', desc: 'location_desc', defaultDir: 'asc' },
    emd_amount: { asc: 'emd_asc', desc: 'emd_desc', defaultDir: 'desc' },
    document_fee: { asc: 'doc_fee_asc', desc: 'doc_fee_desc', defaultDir: 'desc' },
    tender_type: { asc: 'tender_type_asc', desc: 'tender_type_desc', defaultDir: 'asc' },
    reference_no: { asc: 'reference_no_asc', desc: 'reference_no_desc', defaultDir: 'asc' },
  };

  function getActiveSortForColumn(colKey) {
    const cfg = COLUMN_SORT_MAP[colKey];
    if (!cfg) return null;
    if (state.sortBy === cfg.asc) return 'asc';
    if (state.sortBy === cfg.desc || (colKey === 'published_date' && state.sortBy === 'date_desc')) {
      return 'desc';
    }
    return null;
  }

  function syncSortDropdown() {
    if (!els.filterSort) return;
    const hasOption = Array.from(els.filterSort.options).some((opt) => opt.value === state.sortBy);
    if (hasOption) {
      els.filterSort.value = state.sortBy;
    }
  }

  function buildFilterQuery(includePaging = true) {
    const params = new URLSearchParams();
    if (includePaging) {
      params.set('page', String(state.page));
      params.set('pageSize', String(state.pageSize));
    }
    if (state.search.trim()) params.set('search', state.search.trim());
    if (state.portal !== 'all') params.set('portal', state.portal);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.status !== 'all') params.set('status', state.status);
    if (state.sortBy) params.set('sortBy', state.sortBy);
    if (state.dateFrom) params.set('dateFrom', state.dateFrom);
    if (state.dateTo) params.set('dateTo', state.dateTo);
    if (state.minValue !== '') params.set('minValue', state.minValue);
    if (state.maxValue !== '') params.set('maxValue', state.maxValue);
    if (state.sampleMode !== 'all') params.set('sampleMode', state.sampleMode);
    return params.toString();
  }

  function apiUrl(path) {
    const clean = path.replace(/^\/+/, '');
    return API_BASE ? `${API_BASE}/${clean}` : clean;
  }

  async function apiFetch(path, options = {}) {
    const res = await fetch(apiUrl(path), options);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const err = new Error(data?.error || data?.message || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function getActiveColumns() {
    const cols = [
      { key: 'published_date', label: 'Date' },
      { key: 'tender_id', label: 'Tender ID' },
      { key: 'department', label: 'Department' },
      { key: 'details', label: 'Tender Details' },
      { key: 'estimated_value', label: 'Est. Value', cls: 'col-num' },
      { key: 'closing_date', label: 'Closing Date' },
      { key: 'source_portal', label: 'Portal' },
      { key: 'primary_category', label: 'Category' },
    ];

    if (state.extraColumns.status) cols.push({ key: 'status', label: 'Status' });
    if (state.extraColumns.location) cols.push({ key: 'location', label: 'Location' });
    if (state.extraColumns.emd_amount) cols.push({ key: 'emd_amount', label: 'EMD', cls: 'col-num' });
    if (state.extraColumns.document_fee) cols.push({ key: 'document_fee', label: 'Doc Fee', cls: 'col-num' });
    if (state.extraColumns.tender_type) cols.push({ key: 'tender_type', label: 'Type' });
    if (state.extraColumns.reference_no) cols.push({ key: 'reference_no', label: 'Ref No' });
    return cols;
  }

  function renderTableHeader(cols) {
    els.tableHeadRow.innerHTML = cols
      .map((c) => {
        const activeDir = getActiveSortForColumn(c.key);
        const ariaSort = activeDir === 'asc' ? 'ascending' : activeDir === 'desc' ? 'descending' : 'none';
        const indicator = activeDir === 'asc' ? '&#9650;' : activeDir === 'desc' ? '&#9660;' : '&#8693;';
        const nextDirLabel = activeDir === 'asc' ? 'descending' : 'ascending';
        return `<th class="${c.cls || ''}" aria-sort="${ariaSort}">
          <button type="button" class="th-sort-btn ${activeDir ? 'is-sorted' : ''}" data-sort-col="${escapeHtml(c.key)}" title="Sort by ${escapeHtml(c.label)} (${nextDirLabel})">
            <span>${escapeHtml(c.label)}</span>
            <span class="sort-indicator" aria-hidden="true">${indicator}</span>
          </button>
        </th>`;
      })
      .join('');
  }

  function renderCell(t, colKey, isNew = false) {
    switch (colKey) {
      case 'published_date':
        return `<td class="col-date">
          <div>${escapeHtml(formatDateShort(t.published_date || t.scraped_at))}</div>
          ${isNew ? '<div class="date-new-wrap"><span class="badge badge-new" title="Added in the last 24 hours">New</span></div>' : ''}
        </td>`;
      case 'tender_id':
        return `<td><span class="tender-id-pill">${escapeHtml(t.tender_id || `#${t.id}`)}</span></td>`;
      case 'department':
        return `<td>
          <div class="dept-name">${escapeHtml(t.department || '—')}</div>
          ${t.organization ? `<div class="dept-org">${escapeHtml(t.organization)}</div>` : ''}
        </td>`;
      case 'details':
        return `<td class="details-cell">
          <div class="tender-title">
            ${escapeHtml(t.title)}
            ${t.is_sample ? '<span class="badge badge-sample">Sample</span>' : ''}
          </div>
          ${t.ai_summary ? `<div class="tender-summary">${escapeHtml(t.ai_summary)}</div>` : ''}
        </td>`;
      case 'estimated_value': {
        const amt = formatInrCompact(t.estimated_value);
        return `<td class="col-num" title="${escapeHtml(amt.full)}">
          <div class="val-main">${escapeHtml(amt.short)}</div>
        </td>`;
      }
      case 'closing_date': {
        const countdown = formatClosingCountdown(t.closing_date);
        return `<td class="col-date">
          <div>${escapeHtml(formatDateShort(t.closing_date))}</div>
          ${countdown ? `<div class="val-sub">${escapeHtml(countdown)}</div>` : ''}
        </td>`;
      }
      case 'source_portal': {
        const short = PORTAL_LABELS[t.source_portal] || t.source_portal;
        return `<td><span class="badge badge-portal" title="${escapeHtml(t.source_portal)}">${escapeHtml(short)}</span></td>`;
      }
      case 'primary_category':
        return `<td><span class="badge badge-cat">${escapeHtml(t.primary_category || 'IT Services')}</span></td>`;
      case 'status':
        return `<td>${statusBadge(t.status)}</td>`;
      case 'location':
        return `<td>${escapeHtml(t.location || '—')}</td>`;
      case 'emd_amount': {
        const amt = formatInrCompact(t.emd_amount);
        return `<td class="col-num" title="${escapeHtml(amt.full)}">${escapeHtml(amt.short)}</td>`;
      }
      case 'document_fee': {
        const amt = formatInrCompact(t.document_fee);
        return `<td class="col-num" title="${escapeHtml(amt.full)}">${escapeHtml(amt.short)}</td>`;
      }
      case 'tender_type':
        return `<td>${escapeHtml(t.tender_type || '—')}</td>`;
      case 'reference_no':
        return `<td><span class="val-sub">${escapeHtml(t.reference_no || '—')}</span></td>`;
      default:
        return '<td>—</td>';
    }
  }

  function renderTableRows(items) {
    const cols = getActiveColumns();
    renderTableHeader(cols);

    if (!items || items.length === 0) {
      if (els.tableLegendCounts) {
        els.tableLegendCounts.textContent = '0 rows on this page · Click any column header to sort';
      }
      els.tableBody.innerHTML = `<tr><td colspan="${cols.length}" class="empty-cell">No tenders match your current search and filters. Try broadening your filters or clicking Sync Now.</td></tr>`;
      return;
    }

    let newCount = 0;
    els.tableBody.innerHTML = items
      .map((t) => {
        const isNew = isNewTender(t);
        if (isNew) newCount += 1;
        const rowCls = isNew ? 'row-new' : 'row-old';
        return `<tr class="${rowCls}" data-id="${t.id}" tabindex="0" role="button" aria-label="${isNew ? 'New tender: ' : 'View details for '}${escapeHtml(t.title)}">
          ${cols.map((c) => renderCell(t, c.key, isNew)).join('')}
        </tr>`;
      })
      .join('');

    if (els.tableLegendCounts) {
      const oldCount = items.length - newCount;
      els.tableLegendCounts.textContent = `This page: ${newCount} new · ${oldCount} earlier · Click any column header to sort`;
    }
  }

  function renderPagination(data) {
    const start = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
    const end = Math.min(data.page * data.pageSize, data.total);
    els.paginationInfo.textContent = `Showing ${start}–${end} of ${data.total} matching tenders`;

    const totalPages = data.totalPages || 1;
    const current = data.page || 1;
    const buttons = [];

    buttons.push(`<button class="page-btn" data-page="${current - 1}" ${current <= 1 ? 'disabled' : ''}>Prev</button>`);

    const windowStart = Math.max(1, current - 2);
    const windowEnd = Math.min(totalPages, windowStart + 4);
    for (let p = windowStart; p <= windowEnd; p += 1) {
      buttons.push(`<button class="page-btn ${p === current ? 'active' : ''}" data-page="${p}">${p}</button>`);
    }

    buttons.push(`<button class="page-btn" data-page="${current + 1}" ${current >= totalPages ? 'disabled' : ''}>Next</button>`);
    els.pageButtons.innerHTML = buttons.join('');
  }

  function setSyncUiState(running) {
    state.crawlRunning = running;
    els.btnSyncNow.disabled = running;
    els.syncSpinner.classList.toggle('hidden', !running);
    els.syncLabel.textContent = running ? 'Syncing...' : 'Sync Now';
  }

  async function loadStats() {
    try {
      const qs = buildFilterQuery(false);
      const stats = await apiFetch(`/api/stats${qs ? `?${qs}` : ''}`);
      state.syncProtected = Boolean(stats.syncProtected);
      setSyncUiState(Boolean(stats.crawlRunning));

      els.kpiTotal.textContent = String(stats.filteredTotal ?? 0);
      els.kpiTotalMeta.textContent = `${stats.openCount ?? 0} open · ${stats.closingSoonCount ?? 0} closing soon · ${stats.totalTenders ?? 0} total`;

      els.kpiNew24h.textContent = String(stats.newLast24h ?? 0);
      if (stats.llmEnabled) {
        const providerLabel = [stats.llmProvider, stats.llmModel].filter(Boolean).join(' · ');
        els.kpiAiMode.textContent = providerLabel
          ? `AI Extractor: ${providerLabel}`
          : 'AI Extractor: LLM Active';
      } else {
        els.kpiAiMode.textContent = 'AI Extractor: Deterministic Rules';
      }

      if (stats.lastCrawl) {
        els.kpiLastCrawl.textContent = formatDateTimeIst(stats.lastCrawl.finished_at || stats.lastCrawl.started_at);
        els.kpiLastCrawlMeta.textContent = `Status: ${stats.lastCrawl.status} · +${stats.lastCrawl.tenders_added} added, ${stats.lastCrawl.tenders_updated} updated`;
      } else {
        els.kpiLastCrawl.textContent = 'Not yet run';
        els.kpiLastCrawlMeta.textContent = 'Click Sync Now or wait for schedule';
      }

      if (stats.nextScheduledRun) {
        els.kpiNextRun.textContent = stats.nextScheduledRun.label;
        els.kpiScheduleSlots.textContent = `Schedule: ${stats.nextScheduledRun.slots.join(' · ')} (${stats.nextScheduledRun.timezone})`;
      }

      if (stats.hasSampleData && !state.sampleBannerDismissed) {
        els.sampleBanner.classList.remove('hidden');
      } else {
        els.sampleBanner.classList.add('hidden');
      }
    } catch (err) {
      console.error('Failed to load stats:', err);
    }
  }

  async function loadTenders() {
    try {
      const qs = buildFilterQuery(true);
      const data = await apiFetch(`/api/tenders?${qs}`);
      renderTableRows(data.items);
      renderPagination(data);
    } catch (err) {
      els.tableBody.innerHTML = `<tr><td colspan="9" class="empty-cell">Failed to load tenders: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  async function refreshAll() {
    await Promise.all([loadTenders(), loadStats()]);
  }

  // Slide-over Detail Drawer
  async function openDetailDrawer(tenderId) {
    els.drawerBackdrop.classList.remove('hidden');
    els.detailDrawer.classList.remove('hidden');
    els.drawerBadges.innerHTML = '';
    els.drawerTitle.textContent = 'Loading tender...';
    els.drawerBody.innerHTML = '<div class="empty-cell">Fetching full record...</div>';

    try {
      const t = await apiFetch(`/api/tenders/${tenderId}`);
      const est = formatInrCompact(t.estimated_value);
      const emd = formatInrCompact(t.emd_amount);
      const fee = formatInrCompact(t.document_fee);
      const countdown = formatClosingCountdown(t.closing_date);

      els.drawerBadges.innerHTML = `
        <span class="badge badge-portal">${escapeHtml(t.source_portal)}</span>
        <span class="badge badge-cat">${escapeHtml(t.primary_category || 'IT Services')}</span>
        ${statusBadge(t.status)}
        ${isNewTender(t) ? '<span class="badge badge-new">New (24h)</span>' : ''}
        ${t.is_sample ? '<span class="badge badge-sample">Sample Data</span>' : ''}
      `;
      els.drawerTitle.textContent = t.title;

      const tagsHtml = (t.category_tags || []).length
        ? (t.category_tags || []).map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join('')
        : '<span class="val-sub">No tags extracted</span>';

      els.drawerBody.innerHTML = `
        <div class="drawer-actions">
          <button id="btnCopyTenderId" class="btn btn-secondary" type="button" data-copy="${escapeHtml(t.tender_id || String(t.id))}">
            Copy Tender ID (${escapeHtml(t.tender_id || `#${t.id}`)})
          </button>
          <a class="btn btn-primary" href="${escapeHtml(t.source_url)}" target="_blank" rel="noopener noreferrer">
            Open on Official Portal &#8599;
          </a>
        </div>

        <div class="ai-box">
          <div class="ai-box-label">AI Executive Summary (Relevance: ${escapeHtml(String(t.relevance_score ?? 0))}/100)</div>
          <div>${escapeHtml(t.ai_summary || 'No summary generated.')}</div>
        </div>

        <div>
          <h3 class="detail-section-title">Financial Details</h3>
          <div class="detail-grid">
            <div class="detail-item">
              <div class="detail-item-label">Estimated Tender Value</div>
              <div class="detail-item-val">${escapeHtml(est.short)}${est.full && est.full !== est.short ? ` (${escapeHtml(est.full)})` : ''}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">EMD Amount</div>
              <div class="detail-item-val">${escapeHtml(emd.full || '—')}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Document / Tender Fee</div>
              <div class="detail-item-val">${escapeHtml(fee.full || '—')}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Currency &amp; Type</div>
              <div class="detail-item-val">${escapeHtml(t.currency || 'INR')} · ${escapeHtml(t.tender_type || 'Open Tender')}</div>
            </div>
          </div>
        </div>

        <div>
          <h3 class="detail-section-title">Key Dates &amp; Deadlines</h3>
          <div class="detail-grid">
            <div class="detail-item">
              <div class="detail-item-label">Published Date</div>
              <div class="detail-item-val">${escapeHtml(formatDateShort(t.published_date))}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Bid Closing Date</div>
              <div class="detail-item-val">${escapeHtml(formatDateTimeIst(t.closing_date))}${countdown ? ` (${escapeHtml(countdown)})` : ''}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Bid Opening Date</div>
              <div class="detail-item-val">${escapeHtml(formatDateTimeIst(t.opening_date))}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Last Scraped / Updated</div>
              <div class="detail-item-val">${escapeHtml(formatDateTimeIst(t.updated_at || t.scraped_at))}</div>
            </div>
          </div>
        </div>

        <div>
          <h3 class="detail-section-title">Department &amp; Identification</h3>
          <div class="detail-grid">
            <div class="detail-item">
              <div class="detail-item-label">Department</div>
              <div class="detail-item-val">${escapeHtml(t.department || '—')}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Organization</div>
              <div class="detail-item-val">${escapeHtml(t.organization || '—')}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Reference / NIT No</div>
              <div class="detail-item-val">${escapeHtml(t.reference_no || '—')}</div>
            </div>
            <div class="detail-item">
              <div class="detail-item-label">Location</div>
              <div class="detail-item-val">${escapeHtml(t.location || '—')}</div>
            </div>
          </div>
        </div>

        <div>
          <h3 class="detail-section-title">Extracted Tags</h3>
          <div class="tag-list">${tagsHtml}</div>
        </div>

        <div>
          <h3 class="detail-section-title">Full Description</h3>
          <div class="desc-box">${escapeHtml(t.description || t.title || '—')}</div>
        </div>

        <details class="raw-details">
          <summary>Raw Extracted Metadata (JSON)</summary>
          <pre class="raw-json">${escapeHtml(JSON.stringify(t.raw_payload ?? {}, null, 2))}</pre>
        </details>
      `;

      const copyBtn = document.getElementById('btnCopyTenderId');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          const text = copyBtn.getAttribute('data-copy');
          try {
            await navigator.clipboard.writeText(text);
            copyBtn.textContent = `Copied: ${text}`;
            showToast(`Tender ID ${text} copied to clipboard`);
          } catch {
            showToast(`Tender ID: ${text}`);
          }
        });
      }
    } catch (err) {
      els.drawerBody.innerHTML = `<div class="empty-cell">Failed to load tender record: ${escapeHtml(err.message)}</div>`;
    }
  }

  function closeDrawer() {
    els.drawerBackdrop.classList.add('hidden');
    els.detailDrawer.classList.add('hidden');
  }

  // Crawl Logs Modal
  async function openCrawlLogsModal() {
    els.modalBackdrop.classList.remove('hidden');
    els.crawlModal.classList.remove('hidden');
    els.crawlModalBody.innerHTML = '<div class="empty-cell">Loading crawl run logs...</div>';

    try {
      const data = await apiFetch('/api/crawl/runs?limit=20');
      if (!data.runs || data.runs.length === 0) {
        els.crawlModalBody.innerHTML = '<div class="empty-cell">No crawl runs recorded yet. Click Sync Now to run the first live crawl.</div>';
        return;
      }

      els.crawlModalBody.innerHTML = data.runs
        .map((run) => {
          const badgeCls =
            run.status === 'completed'
              ? 'badge-open'
              : run.status === 'partial'
                ? 'badge-closing'
                : run.status === 'running'
                  ? 'badge-cat'
                  : 'badge-error';

          const portalsHtml = (run.portal_results || [])
            .map((p) => {
              const pCls = p.status === 'ok' ? 'badge-open' : p.status === 'error' ? 'badge-error' : 'badge-closing';
              const warnHtml = (p.warnings || []).length
                ? `<div class="portal-log-warn">${escapeHtml(p.warnings.join(' | '))}</div>`
                : '';
              const errHtml = p.error
                ? `<div class="portal-log-warn" style="color:#b91c1c;">Error: ${escapeHtml(p.error)}</div>`
                : '';
              return `<div class="portal-log-item">
                <div class="run-card-top">
                  <strong>${escapeHtml(p.portal)}</strong>
                  <span class="badge ${pCls}">${escapeHtml(p.status)} (${escapeHtml(p.mode || 'http')})</span>
                </div>
                <div class="val-sub">Found: ${p.found ?? 0} · Relevant: ${p.relevant ?? 0} · Added: ${p.added ?? 0} · Updated: ${p.updated ?? 0} · ${p.durationMs ?? 0}ms</div>
                ${warnHtml}${errHtml}
              </div>`;
            })
            .join('');

          return `<div class="run-card">
            <div class="run-card-top">
              <div>
                <strong>Run #${run.id}</strong>
                <span class="badge badge-portal" style="margin-left:6px;">${escapeHtml(run.trigger_type)}</span>
              </div>
              <span class="badge ${badgeCls}">${escapeHtml(run.status)}</span>
            </div>
            <div class="run-stats">
              Started: ${escapeHtml(formatDateTimeIst(run.started_at))}
              ${run.finished_at ? ` · Finished: ${escapeHtml(formatDateTimeIst(run.finished_at))}` : ''}
            </div>
            <div class="run-stats">
              Found: <strong>${run.tenders_found}</strong> · Relevant: <strong>${run.tenders_relevant}</strong> · Added: <strong>+${run.tenders_added}</strong> · Updated: <strong>${run.tenders_updated}</strong>
            </div>
            ${portalsHtml ? `<div class="portal-log-list">${portalsHtml}</div>` : ''}
          </div>`;
        })
        .join('');
    } catch (err) {
      els.crawlModalBody.innerHTML = `<div class="empty-cell">Failed to load crawl logs: ${escapeHtml(err.message)}</div>`;
    }
  }

  function closeModals() {
    els.modalBackdrop.classList.add('hidden');
    els.crawlModal.classList.add('hidden');
    els.tokenModal.classList.add('hidden');
  }

  function startCrawlStatusPoll() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        const data = await apiFetch('/api/crawl/runs?limit=1');
        if (!data.crawlRunning) {
          clearInterval(pollTimer);
          setSyncUiState(false);
          const latest = data.runs?.[0];
          if (latest) {
            showToast(
              `Sync finished (${latest.status}): +${latest.tenders_added} added, ${latest.tenders_updated} updated.`
            );
          } else {
            showToast('Sync completed.');
          }
          await refreshAll();
        }
      } catch {
        clearInterval(pollTimer);
        setSyncUiState(false);
      }
    }, 3000);
  }

  async function triggerSync(token = '') {
    setSyncUiState(true);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['x-sync-token'] = token;

      const result = await apiFetch('/api/crawl/sync?async=true', {
        method: 'POST',
        headers,
        body: JSON.stringify({ async: true }),
      });

      if (result?.completed && result?.run) {
        setSyncUiState(false);
        showToast(
          `Live sync finished (${result.run.status}): +${result.run.tenders_added} added, ${result.run.tenders_updated} updated.`
        );
        await refreshAll();
      } else {
        showToast('Live portal crawl started in background...');
        startCrawlStatusPoll();
      }
    } catch (err) {
      setSyncUiState(false);
      if (err.status === 401) {
        state.syncProtected = true;
        state.syncToken = '';
        els.modalBackdrop.classList.remove('hidden');
        els.tokenModal.classList.remove('hidden');
        els.syncTokenInput.focus();
      } else {
        showToast(`Sync error: ${err.message}`, 4500);
      }
    }
  }

  // Event Bindings
  els.filterSearch.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = els.filterSearch.value;
      state.page = 1;
      refreshAll();
    }, 260);
  });

  [
    ['filterPortal', 'portal'],
    ['filterCategory', 'category'],
    ['filterStatus', 'status'],
    ['filterSort', 'sortBy'],
    ['filterDateFrom', 'dateFrom'],
    ['filterDateTo', 'dateTo'],
    ['filterMinValue', 'minValue'],
    ['filterMaxValue', 'maxValue'],
  ].forEach(([elKey, stateKey]) => {
    els[elKey].addEventListener('change', () => {
      state[stateKey] = els[elKey].value;
      state.page = 1;
      refreshAll();
    });
  });

  els.pageSizeSelect.addEventListener('change', () => {
    state.pageSize = Number.parseInt(els.pageSizeSelect.value, 10) || 25;
    state.page = 1;
    loadTenders();
  });

  els.pageButtons.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-page]');
    if (!btn || btn.disabled) return;
    state.page = Number.parseInt(btn.getAttribute('data-page'), 10) || 1;
    loadTenders();
  });

  els.btnToggleAdvanced.addEventListener('click', () => {
    const isHidden = els.advancedFilters.classList.toggle('hidden');
    els.btnToggleAdvanced.setAttribute('aria-expanded', String(!isHidden));
  });

  els.btnResetFilters.addEventListener('click', () => {
    state.page = 1;
    state.search = '';
    state.portal = 'all';
    state.category = 'all';
    state.status = 'all';
    state.sortBy = 'latest';
    state.dateFrom = '';
    state.dateTo = '';
    state.minValue = '';
    state.maxValue = '';
    state.sampleMode = 'exclude';

    els.filterSearch.value = '';
    els.filterPortal.value = 'all';
    els.filterCategory.value = 'all';
    els.filterStatus.value = 'all';
    els.filterSort.value = 'latest';
    els.filterDateFrom.value = '';
    els.filterDateTo.value = '';
    els.filterMinValue.value = '';
    els.filterMaxValue.value = '';

    refreshAll();
  });

  // Columns toggle popover
  els.btnColumnsMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = els.columnsPopover.classList.toggle('hidden');
    els.btnColumnsMenu.setAttribute('aria-expanded', String(!isHidden));
  });

  els.columnsPopover.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-col]');
    if (!input) return;
    state.extraColumns[input.getAttribute('data-col')] = input.checked;
    loadTenders();
  });

  document.addEventListener('click', (e) => {
    if (!els.columnsPopover.contains(e.target) && e.target !== els.btnColumnsMenu) {
      els.columnsPopover.classList.add('hidden');
      els.btnColumnsMenu.setAttribute('aria-expanded', 'false');
    }
  });

  // Column Header Sort Toggle (Ascending / Descending)
  els.tableHeadRow.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-sort-col]');
    if (!btn) return;
    const colKey = btn.getAttribute('data-sort-col');
    const cfg = COLUMN_SORT_MAP[colKey];
    if (!cfg) return;
    const currentDir = getActiveSortForColumn(colKey);
    if (currentDir === 'asc') {
      state.sortBy = cfg.desc;
    } else if (currentDir === 'desc') {
      state.sortBy = cfg.asc;
    } else {
      state.sortBy = cfg.defaultDir === 'desc' ? cfg.desc : cfg.asc;
    }
    state.page = 1;
    syncSortDropdown();
    loadTenders();
  });

  // Row Click -> Slide-over Detail Drawer
  els.tableBody.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    openDetailDrawer(row.getAttribute('data-id'));
  });

  els.tableBody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('tr[data-id]');
    if (!row) return;
    e.preventDefault();
    openDetailDrawer(row.getAttribute('data-id'));
  });

  els.btnCloseDrawer.addEventListener('click', closeDrawer);
  els.drawerBackdrop.addEventListener('click', closeDrawer);

  // Crawl Logs & Sync
  els.btnCrawlLogs.addEventListener('click', openCrawlLogsModal);
  els.kpiLastCrawlCard.addEventListener('click', openCrawlLogsModal);
  els.kpiLastCrawlCard.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openCrawlLogsModal();
    }
  });

  els.btnCloseModal.addEventListener('click', closeModals);
  els.btnCloseTokenModal.addEventListener('click', closeModals);
  els.btnCancelToken.addEventListener('click', closeModals);
  els.modalBackdrop.addEventListener('click', closeModals);

  els.btnSyncNow.addEventListener('click', () => {
    if (state.syncProtected && !state.syncToken) {
      els.modalBackdrop.classList.remove('hidden');
      els.tokenModal.classList.remove('hidden');
      els.syncTokenInput.focus();
      return;
    }
    triggerSync(state.syncToken);
  });

  els.tokenForm.addEventListener('submit', (e) => {
    e.preventDefault();
    state.syncToken = els.syncTokenInput.value.trim();
    closeModals();
    triggerSync(state.syncToken);
  });

  els.btnExportCsv.addEventListener('click', () => {
    const qs = buildFilterQuery(false);
    const url = apiUrl(`/api/tenders/export.csv${qs ? `?${qs}` : ''}`);
    window.location.href = url;
    showToast('Downloading filtered tenders CSV...');
  });

  els.btnDismissSampleBanner.addEventListener('click', () => {
    state.sampleBannerDismissed = true;
    els.sampleBanner.classList.add('hidden');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDrawer();
      closeModals();
    }
  });

  async function loadTenderOptions() {
    try {
      const res = await fetch('/api/config/tender-options');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.portals) && data.portals.length > 0 && els.filterPortal) {
        const prev = els.filterPortal.value;
        data.portals.forEach((p) => {
          if (p.domain) PORTAL_LABELS[p.domain] = p.short_label || p.label || p.domain;
        });
        els.filterPortal.innerHTML =
          `<option value="all">All Portals (${data.portals.length})</option>` +
          data.portals
            .map((p) => `<option value="${escapeHtml(p.domain)}">${escapeHtml(p.label)}</option>`)
            .join('');
        if (prev === 'all' || data.portals.some((p) => p.domain === prev)) {
          els.filterPortal.value = prev;
        }
      }
      if (Array.isArray(data.categories) && data.categories.length > 0 && els.filterCategory) {
        const prev = els.filterCategory.value;
        els.filterCategory.innerHTML =
          '<option value="all">All Categories</option>' +
          data.categories
            .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`)
            .join('');
        if (prev === 'all' || data.categories.some((c) => c.name === prev)) {
          els.filterCategory.value = prev;
        }
      }
    } catch {
      // Keep static fallback options if main config endpoint is unavailable
    }
  }

  // Initial Load
  loadTenderOptions().finally(() => refreshAll());
})();
