// TalentLens AI — Shared UI Utilities (Toasts, Modals, Blocking Alerts, Limitations Panel, Full Insights Drawer, Pagination, Report Exports)
import { getLimits, getKnownLimitationsSections } from '../../config/limitations.js';

export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function matchTone(pct) {
  const v = Number(pct || 0);
  if (v >= 80) return { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-500', text: 'text-emerald-700' };
  if (v >= 60) return { badge: 'bg-blue-50 text-blue-700 border-blue-200', bar: 'bg-blue-500', text: 'text-blue-700' };
  if (v >= 40) return { badge: 'bg-amber-50 text-amber-700 border-amber-200', bar: 'bg-amber-500', text: 'text-amber-700' };
  return { badge: 'bg-rose-50 text-rose-700 border-rose-200', bar: 'bg-rose-500', text: 'text-rose-700' };
}

export function showToast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const styles = {
    success: 'bg-emerald-950 text-white border-emerald-800',
    error: 'bg-rose-950 text-white border-rose-800',
    warning: 'bg-amber-950 text-white border-amber-800',
    info: 'bg-navy-900 text-white border-navy-700',
  };
  const icons = {
    success: '<svg class="w-4 h-4 text-emerald-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>',
    error: '<svg class="w-4 h-4 text-rose-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>',
    warning: '<svg class="w-4 h-4 text-amber-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>',
    info: '<svg class="w-4 h-4 text-sky-400 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z"/></svg>',
  };
  const el = document.createElement('div');
  el.className = `toast-item pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-xl border shadow-lg text-sm ${styles[type] || styles.info}`;
  el.innerHTML = `${icons[type] || icons.info}<div class="flex-1 leading-snug">${esc(message)}</div>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}

export function openModal({ title, subtitle = '', bodyHtml, widthClass = 'max-w-xl', onMount = null }) {
  const root = document.getElementById('modal-root');
  root.classList.remove('hidden');
  root.innerHTML = `
    <div class="fixed inset-0 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto" data-modal-backdrop role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full ${widthClass} my-8 overflow-hidden">
        <div class="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
          <div>
            <h3 class="font-display font-bold text-lg text-navy-900">${esc(title)}</h3>
            ${subtitle ? `<p class="text-xs text-slate-500 mt-0.5">${esc(subtitle)}</p>` : ''}
          </div>
          <button type="button" data-modal-close class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="px-6 py-5 max-h-[75vh] overflow-y-auto">${bodyHtml}</div>
      </div>
    </div>
  `;
  root.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', closeModal));
  root.querySelector('[data-modal-backdrop]').addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-modal-backdrop')) closeModal();
  });
  if (onMount) onMount(root);
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  root.classList.add('hidden');
  root.innerHTML = '';
}

/**
 * Accessible blocking alert dialog for upload violations & critical runtime errors (429 / 504 / extraction).
 * Requires explicit "OK / Understood" dismissal so limits and failures are never silently missed.
 */
export function openBlockingAlert({ title, message, details = [], code = '', actionHint = '', tone = 'error' }) {
  const root = document.getElementById('modal-root');
  root.classList.remove('hidden');
  const isWarn = tone === 'warning';
  const headerAccent = isWarn ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-rose-50 border-rose-200 text-rose-900';
  const iconColor = isWarn ? 'text-amber-600' : 'text-rose-600';

  root.innerHTML = `
    <div class="fixed inset-0 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto" role="alertdialog" aria-modal="true" aria-labelledby="blocking-alert-title" aria-describedby="blocking-alert-desc">
      <div class="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg my-8 overflow-hidden">
        <div class="px-6 py-4 border-b ${headerAccent} flex items-start gap-3">
          <div class="mt-0.5 shrink-0 ${iconColor}">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/>
            </svg>
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 id="blocking-alert-title" class="font-display font-bold text-base">${esc(title)}</h3>
              ${code ? `<span class="px-2 py-0.5 rounded font-mono text-[10px] font-bold bg-white/80 border border-current/20">${esc(code)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="px-6 py-5 space-y-4">
          <p id="blocking-alert-desc" class="text-sm text-slate-700 leading-relaxed">${esc(message)}</p>
          ${details.length ? `
            <ul class="space-y-1.5 rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-700 max-h-44 overflow-y-auto">
              ${details.map((d) => `<li class="flex items-start gap-2"><span class="text-rose-500 font-bold">•</span><span>${esc(d)}</span></li>`).join('')}
            </ul>
          ` : ''}
          ${actionHint ? `
            <div class="rounded-xl bg-brand-50/70 border border-brand-200 px-3.5 py-2.5 text-xs text-brand-900">
              <strong>Recommended Next Step:</strong> ${esc(actionHint)}
            </div>
          ` : ''}
          <div class="flex justify-end pt-1">
            <button type="button" id="btn-blocking-alert-ok" class="px-5 py-2.5 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800 shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
              OK / Understood
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  const okBtn = root.querySelector('#btn-blocking-alert-ok');
  const dismiss = () => {
    document.removeEventListener('keydown', onKey);
    closeModal();
  };
  const onKey = (e) => { if (e.key === 'Escape') dismiss(); };
  document.addEventListener('keydown', onKey);
  okBtn.addEventListener('click', dismiss);
  okBtn.focus();
}

/**
 * Known Limitations Disclosure Modal — 5 structured sections responsive across desktop & mobile.
 */
export function openLimitationsModal(limits = getLimits()) {
  const sections = getKnownLimitationsSections(limits);
  openModal({
    title: 'Known Platform & Hosting Limitations',
    subtitle: 'Transparent operational constraints for TalentLens AI on ResellerClub cPanel shared hosting.',
    widthClass: 'max-w-3xl',
    bodyHtml: `
      <div class="space-y-4">
        <!-- Quick Active Ceiling Summary -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Allowed Formats</div>
            <div class="font-mono font-bold text-navy-900 mt-0.5">${esc(limits.allowed_dot_extensions.join(' '))}</div>
            <div class="text-[10px] text-rose-600 mt-0.5">Legacy .doc blocked</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Batch Ceiling</div>
            <div class="font-display font-bold text-navy-900 mt-0.5">Max ${esc(limits.max_screening_batch_size)} resumes</div>
            <div class="text-[10px] text-slate-500 mt-0.5">Recommended ${esc(limits.recommended_batch_min)}–${esc(limits.recommended_batch_max)}</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">File Size Cap</div>
            <div class="font-display font-bold text-navy-900 mt-0.5">${esc(limits.max_file_size_mb)} MB / file</div>
            <div class="text-[10px] text-slate-500 mt-0.5">${esc(limits.max_total_upload_mb)} MB total batch</div>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Context Caps</div>
            <div class="font-mono font-bold text-navy-900 mt-0.5">${(limits.truncation.jd_parse_chars / 1000).toFixed(0)}k / ${(limits.truncation.eval_jd_chars / 1000).toFixed(0)}k+${(limits.truncation.eval_resume_chars / 1000).toFixed(0)}k</div>
            <div class="text-[10px] text-slate-500 mt-0.5">JD parse / eval chars</div>
          </div>
        </div>

        <!-- 5 Structured Limitation Areas -->
        <div class="space-y-3" data-limitations-sections>
          ${sections.map((sec) => `
            <div class="rounded-xl border ${sec.tone} p-4">
              <div class="flex items-center gap-2 mb-2">
                <span class="px-2 py-0.5 rounded-md font-mono text-[11px] font-bold ${sec.badge}">${esc(sec.num)}</span>
                <h4 class="font-display font-bold text-sm text-navy-900">${esc(sec.title)}</h4>
              </div>
              <ul class="space-y-1.5 text-xs text-slate-700 leading-relaxed">
                ${sec.bullets.map((b) => `<li class="flex items-start gap-2"><span class="text-slate-400 mt-0.5">•</span><span>${esc(b)}</span></li>`).join('')}
              </ul>
            </div>
          `).join('')}
        </div>

        <div class="flex justify-end pt-2 border-t border-slate-100">
          <button type="button" data-modal-close class="px-5 py-2 rounded-xl bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800">Close</button>
        </div>
      </div>
    `,
  });
}

/**
 * Map API/runtime failures (504, 429, extraction, batch/format/size) into structured actionable alerts.
 */
export function mapRuntimeErrorAlert(err, limits = getLimits()) {
  const status = Number(err?.status || 0);
  const code = String(err?.code || err?.data?.code || '').toUpperCase();
  const rawMsg = String(err?.message || 'An unexpected error occurred.');

  if (status === 504 || code === 'UPSTREAM_TIMEOUT') {
    return {
      code: 'UPSTREAM_TIMEOUT',
      title: 'Gateway Timeout (HTTP 504)',
      message: `The request timed out before completing all evaluations on shared hosting (${limits.hosting_guidance.php_timeout_window_sec} PHP window). Any previously completed screening results in this session remain preserved below.`,
      actionHint: `Split your candidates into smaller batches of ${limits.recommended_batch_min}–${limits.recommended_batch_max} resumes and retry.`,
      tone: 'warning',
    };
  }
  if (status === 429 || code === 'RATE_LIMIT_EXCEEDED' || /rate\s*limit|quota|429/i.test(rawMsg)) {
    return {
      code: 'RATE_LIMIT_EXCEEDED',
      title: 'LLM Provider Rate Limit / Quota Hit (HTTP 429)',
      message: `${rawMsg} Note that each screening run sends 1 + N live LLM requests (1 JD parse + 1 per resume), which can exhaust free-tier or capped API keys.`,
      actionHint: 'Wait 60 seconds, split into a smaller batch (e.g., 3–5 resumes), or ask an Admin to switch to a higher-quota provider in Admin → LLM Provider & Keys.',
      tone: 'warning',
    };
  }
  if (code === 'EXTRACTION_FAILED' || /scanned|extract readable text|corrupted docx/i.test(rawMsg)) {
    return {
      code: 'EXTRACTION_FAILED',
      title: 'Document Text Extraction Failed',
      message: rawMsg,
      actionHint: 'Scanned/image-only or custom-CID PDFs cannot be parsed without OCR. Re-export or upload a text-based .pdf, .docx, or .txt file.',
      tone: 'error',
    };
  }
  if (code === 'BATCH_LIMIT_EXCEEDED') {
    return {
      code: 'BATCH_LIMIT_EXCEEDED',
      title: 'Batch Limit Exceeded',
      message: rawMsg,
      actionHint: `Keep batches at or below ${limits.max_screening_batch_size} resumes (recommended ${limits.recommended_batch_min}–${limits.recommended_batch_max}).`,
      tone: 'error',
    };
  }
  if (code === 'UNSUPPORTED_FORMAT') {
    return {
      code: 'UNSUPPORTED_FORMAT',
      title: 'Unsupported File Format Blocked',
      message: rawMsg,
      actionHint: `Upload only ${limits.allowed_dot_extensions.join(', ')} files. Legacy Word 97–2003 (.doc) files must be re-saved as .docx or .pdf.`,
      tone: 'error',
    };
  }
  if (status === 413 || code === 'FILE_TOO_LARGE') {
    return {
      code: 'FILE_TOO_LARGE',
      title: 'Upload Size Limit Exceeded',
      message: rawMsg,
      actionHint: `Keep each file under ${limits.max_file_size_mb} MB and combined uploads under ${limits.max_total_upload_mb} MB.`,
      tone: 'error',
    };
  }
  return {
    code: code || (status ? `HTTP_${status}` : 'ERROR'),
    title: 'Processing Error',
    message: rawMsg,
    actionHint: 'Review the message above or open Known Limitations for hosting and AI guidance.',
    tone: 'error',
  };
}

export function closeDrawer() {
  const root = document.getElementById('drawer-root');
  root.classList.add('hidden');
  root.innerHTML = '';
}

export function renderPagination({ page, perPage, total }) {
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const start = total === 0 ? 0 : (page - 1) * perPage + 1;
  const end = Math.min(total, page * perPage);
  return `
    <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
      <span>Showing <strong class="text-slate-900">${start}–${end}</strong> of <strong class="text-slate-900">${total}</strong> records</span>
      <div class="flex items-center gap-1.5">
        <button type="button" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed">Prev</button>
        <span class="px-2.5 py-1.5 font-semibold text-slate-700">Page ${page} / ${totalPages}</span>
        <button type="button" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed">Next</button>
      </div>
    </div>
  `;
}

export function downloadCsv(filename, headers, rows) {
  const csvEscape = (v) => {
    const s = String(v ?? '').replace(/"/g, '""');
    return /[",\n\r]/.test(s) ? `"${s}"` : s;
  };
  const lines = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function downloadTextFile(filename, content, mime = 'text/html;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

const PERSPECTIVE_META = [
  { key: 'recruiter_ta', label: 'Recruiter / Talent Acquisition Partner', accent: 'bg-sky-50 border-sky-200 text-sky-800' },
  { key: 'hiring_manager', label: 'Hiring Manager (Technical / Functional Lead)', accent: 'bg-indigo-50 border-indigo-200 text-indigo-800' },
  { key: 'peer_panel', label: 'Peer / Panel Interviewers', accent: 'bg-violet-50 border-violet-200 text-violet-800' },
  { key: 'shadow_observer', label: 'Shadow / Observer', accent: 'bg-slate-100 border-slate-200 text-slate-800' },
  { key: 'executive_sponsor', label: 'Executive / Leadership Sponsor (CTO, VP, or CEO)', accent: 'bg-amber-50 border-amber-200 text-amber-800' },
  { key: 'bar_raiser', label: 'Bar Raiser / Calibration Representative', accent: 'bg-emerald-50 border-emerald-200 text-emerald-800' },
];

export function buildPrintableInsightReportHtml(data) {
  const { resume, jd, insights } = data;
  const perspHtml = PERSPECTIVE_META.map((pm) => {
    const p = insights.perspectives?.[pm.key] || {};
    const signals = (p.key_signals || []).map((s) => `<li>${esc(s)}</li>`).join('');
    return `
      <div style="border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin-bottom:12px;page-break-inside:avoid;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong style="color:#0b1f3a;font-size:14px;">${esc(pm.label)}</strong>
          <span style="background:#eff6ff;color:#1d4ed8;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;">${esc(p.score ?? insights.match_percentage)}% · ${esc(p.verdict || 'Evaluated')}</span>
        </div>
        <p style="margin:6px 0;font-size:13px;color:#334155;line-height:1.5;">${esc(p.assessment || 'No remarks.')}</p>
        ${signals ? `<ul style="margin:6px 0 0 18px;font-size:12px;color:#475569;">${signals}</ul>` : ''}
      </div>
    `;
  }).join('');

  const planRows = (insights.gap_closing_plan || []).map((step) => `
    <tr>
      <td style="padding:8px;border:1px solid #e2e8f0;font-weight:600;">${esc(step.area || '')}</td>
      <td style="padding:8px;border:1px solid #e2e8f0;">${esc(step.action || '')}</td>
      <td style="padding:8px;border:1px solid #e2e8f0;">${esc(step.timeframe || '')}</td>
      <td style="padding:8px;border:1px solid #e2e8f0;">${esc(step.priority || '')}</td>
    </tr>
  `).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>TalentLens AI Report — ${esc(resume.candidate_name)}</title>
<style>body{font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;max-width:900px;margin:28px auto;padding:0 20px;line-height:1.5;}h1,h2{color:#0b1f3a;} .pill{display:inline-block;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:999px;padding:2px 10px;font-size:12px;margin:2px;}</style>
</head><body>
  <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #2563eb;padding-bottom:14px;margin-bottom:20px;">
    <div>
      <div style="font-size:20px;font-weight:800;color:#0b1f3a;">VISUAL IT SOLUTIONS PVT LTD</div>
      <div style="font-size:12px;color:#475569;">TalentLens AI • Multi-Perspective Screening Report • refrly.com</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:28px;font-weight:800;color:#1d4ed8;">${esc(insights.match_percentage)}%</div>
      <div style="font-size:12px;font-weight:700;color:#0f172a;">${esc(insights.overall_verdict || 'Evaluated')}</div>
    </div>
  </div>
  <table style="width:100%;border-collapse:collapse;margin-bottom:18px;font-size:13px;">
    <tr>
      <td style="padding:8px;border:1px solid #e2e8f0;background:#f8fafc;width:50%;"><strong>Candidate:</strong> ${esc(resume.candidate_name)}<br><strong>Experience:</strong> ${esc(resume.candidate_experience_label)}<br><strong>Email:</strong> ${esc(resume.candidate_email || '—')} | <strong>Phone:</strong> ${esc(resume.candidate_phone || '—')}</td>
      <td style="padding:8px;border:1px solid #e2e8f0;background:#f8fafc;width:50%;"><strong>JD Company:</strong> ${esc(jd.company_name)}<br><strong>Role:</strong> ${esc(jd.role_title)}<br><strong>Req. Exp:</strong> ${esc(jd.required_experience_label)} | <strong>Package:</strong> ${esc(jd.offered_package)}</td>
    </tr>
  </table>
  <h2>Executive Summary</h2>
  <p style="font-size:13.5px;color:#334155;">${esc(insights.executive_summary)}</p>
  <h2>6-Perspective Technical Evaluation</h2>
  ${perspHtml}
  <h2>Skill Intelligence & Gap Breakdown</h2>
  <p><strong>Key Gaps:</strong></p><ul>${(insights.key_gaps || []).map((g) => `<li>${esc(g)}</li>`).join('') || '<li>None identified</li>'}</ul>
  <p><strong>Bonus / Extra Skills Present:</strong> ${(insights.bonus_skills || []).map((s) => `<span class="pill">${esc(s)}</span>`).join('') || 'None'}</p>
  <p><strong>Additional Skills Required for JD:</strong> ${(insights.additional_skills_required || []).map((s) => `<span class="pill">${esc(s)}</span>`).join('') || 'None'}</p>
  <h2>Actionable Gap-Closing Plan</h2>
  <table style="width:100%;border-collapse:collapse;font-size:13px;">
    <thead><tr style="background:#f8fafc;"><th style="padding:8px;border:1px solid #e2e8f0;text-align:left;">Area</th><th style="padding:8px;border:1px solid #e2e8f0;text-align:left;">Action</th><th style="padding:8px;border:1px solid #e2e8f0;text-align:left;">Timeframe</th><th style="padding:8px;border:1px solid #e2e8f0;text-align:left;">Priority</th></tr></thead>
    <tbody>${planRows || '<tr><td colspan="4" style="padding:8px;border:1px solid #e2e8f0;">No gap plan items.</td></tr>'}</tbody>
  </table>
  <p style="margin-top:24px;font-size:11px;color:#64748b;">Generated by TalentLens AI (${esc(insights.llm_provider_key)} / ${esc(insights.llm_model_name)}) on ${esc(formatDateTime(insights.created_at))}</p>
</body></html>`;
}

export function openFullInsightDrawer(data) {
  const { resume, jd, insights } = data;
  const tone = matchTone(insights.match_percentage);
  const root = document.getElementById('drawer-root');
  root.classList.remove('hidden');

  const perspCards = PERSPECTIVE_META.map((pm) => {
    const p = insights.perspectives?.[pm.key] || {};
    const pTone = matchTone(p.score ?? insights.match_percentage);
    return `
      <div class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold border ${pm.accent}">${esc(pm.label)}</span>
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold px-2 py-0.5 rounded-full border ${pTone.badge}">${esc(p.score ?? insights.match_percentage)}%</span>
            <span class="text-xs font-medium text-slate-600">${esc(p.verdict || 'Evaluated')}</span>
          </div>
        </div>
        <p class="text-sm text-slate-700 leading-relaxed">${esc(p.assessment || 'No detailed commentary provided.')}</p>
        ${(p.key_signals || []).length ? `
          <ul class="mt-2.5 space-y-1">
            ${p.key_signals.map((s) => `<li class="text-xs text-slate-600 flex items-start gap-1.5"><span class="text-brand-600 mt-0.5">•</span><span>${esc(s)}</span></li>`).join('')}
          </ul>
        ` : ''}
      </div>
    `;
  }).join('');

  root.innerHTML = `
    <div class="fixed inset-0 bg-slate-900/50 backdrop-blur-[2px] flex justify-end" data-drawer-backdrop>
      <div class="drawer-panel bg-slate-50 w-full max-w-3xl h-full shadow-2xl flex flex-col border-l border-slate-200">
        <div class="bg-white px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
          <div>
            <div class="flex items-center gap-2.5">
              <h2 class="font-display font-bold text-xl text-navy-900">${esc(resume.candidate_name)}</h2>
              <span class="px-2.5 py-0.5 rounded-full text-xs font-bold border ${tone.badge}">${esc(insights.match_percentage)}% Match</span>
              ${insights.overall_verdict ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-navy-900 text-white">${esc(insights.overall_verdict)}</span>` : ''}
            </div>
            <p class="text-xs text-slate-500 mt-1">
              Screened for <strong class="text-slate-700">${esc(jd.role_title)}</strong> at <strong class="text-slate-700">${esc(jd.company_name)}</strong>
              ${insights.llm_model_name ? ` • Engine: <span class="font-mono">${esc(insights.llm_provider_key)}/${esc(insights.llm_model_name)}</span>` : ''}
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="btn-download-insight-html" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 text-white hover:bg-brand-700 transition">Download Report</button>
            <button type="button" id="btn-download-insight-json" class="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition">JSON</button>
            <button type="button" data-drawer-close class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </div>
        </div>

        <div class="flex-1 overflow-y-auto p-6 space-y-6">
          <!-- Candidate & JD Snapshot -->
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div class="bg-white rounded-xl border border-slate-200 p-4 text-xs space-y-1.5">
              <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">Candidate Details</div>
              <div><span class="text-slate-500">Experience:</span> <strong class="text-slate-800">${esc(resume.candidate_experience_label)}</strong></div>
              <div><span class="text-slate-500">Email:</span> <span class="text-slate-800">${esc(resume.candidate_email || '—')}</span></div>
              <div><span class="text-slate-500">Phone:</span> <span class="text-slate-800">${esc(resume.candidate_phone || '—')}</span></div>
              <div><span class="text-slate-500">File:</span> <span class="font-mono text-slate-700">${esc(resume.original_filename)}</span></div>
            </div>
            <div class="bg-white rounded-xl border border-slate-200 p-4 text-xs space-y-1.5">
              <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">Target JD Snapshot</div>
              <div><span class="text-slate-500">Company:</span> <strong class="text-slate-800">${esc(jd.company_name)}</strong></div>
              <div><span class="text-slate-500">Required Exp:</span> <strong class="text-slate-800">${esc(jd.required_experience_label)}</strong></div>
              <div><span class="text-slate-500">Offered Package:</span> <strong class="text-slate-800">${esc(jd.offered_package)}</strong></div>
              <div class="flex flex-wrap gap-1 pt-1">
                ${(jd.top_skills || []).slice(0, 8).map((s) => `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-medium">${esc(s)}</span>`).join('')}
              </div>
            </div>
          </div>

          <!-- Executive Summary -->
          <div class="bg-white rounded-xl border border-slate-200 p-4">
            <h3 class="font-display font-bold text-sm text-navy-900 mb-1.5">Executive Synthesis</h3>
            <p class="text-sm text-slate-700 leading-relaxed">${esc(insights.executive_summary || 'No summary generated.')}</p>
          </div>

          <!-- 6 Stakeholder Perspectives -->
          <div>
            <h3 class="font-display font-bold text-sm text-navy-900 mb-3">6-Perspective Multi-Stakeholder Evaluation</h3>
            <div class="space-y-3">${perspCards}</div>
          </div>

          <!-- Key Gaps, Bonus Skills, Additional Skills Required -->
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="bg-white rounded-xl border border-rose-200/80 p-4">
              <h4 class="font-display font-bold text-xs uppercase tracking-wider text-rose-700 mb-2">Key Gaps</h4>
              <ul class="space-y-1.5 text-xs text-slate-700">
                ${(insights.key_gaps || []).map((g) => `<li class="flex items-start gap-1.5"><span class="text-rose-500">•</span><span>${esc(g)}</span></li>`).join('') || '<li class="text-slate-400">No major gaps reported.</li>'}
              </ul>
            </div>
            <div class="bg-white rounded-xl border border-emerald-200/80 p-4">
              <h4 class="font-display font-bold text-xs uppercase tracking-wider text-emerald-700 mb-2">Extra / Bonus Skills Present</h4>
              <div class="flex flex-wrap gap-1.5">
                ${(insights.bonus_skills || []).map((s) => `<span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-medium">${esc(s)}</span>`).join('') || '<span class="text-xs text-slate-400">None listed.</span>'}
              </div>
            </div>
            <div class="bg-white rounded-xl border border-amber-200/80 p-4">
              <h4 class="font-display font-bold text-xs uppercase tracking-wider text-amber-700 mb-2">Additional Skills Required</h4>
              <div class="flex flex-wrap gap-1.5">
                ${(insights.additional_skills_required || []).map((s) => `<span class="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium">${esc(s)}</span>`).join('') || '<span class="text-xs text-slate-400">None listed.</span>'}
              </div>
            </div>
          </div>

          <!-- Actionable Gap-Closing Plan -->
          <div class="bg-white rounded-xl border border-slate-200 p-4">
            <h3 class="font-display font-bold text-sm text-navy-900 mb-3">Actionable Gap-Closing Plan</h3>
            ${(insights.gap_closing_plan || []).length ? `
              <div class="space-y-2.5">
                ${insights.gap_closing_plan.map((item) => `
                  <div class="p-3 rounded-lg bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div>
                      <div class="font-semibold text-xs text-navy-900">${esc(item.area || 'Focus Area')}</div>
                      <p class="text-xs text-slate-600 mt-0.5">${esc(item.action || '')}</p>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      ${item.timeframe ? `<span class="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-medium text-slate-600">${esc(item.timeframe)}</span>` : ''}
                      ${item.priority ? `<span class="px-2 py-0.5 rounded text-[11px] font-semibold ${String(item.priority).toLowerCase() === 'high' ? 'bg-rose-50 text-rose-700' : 'bg-blue-50 text-blue-700'}">${esc(item.priority)}</span>` : ''}
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : '<p class="text-xs text-slate-500">No gap-closing items generated.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-drawer-close]').forEach((b) => b.addEventListener('click', closeDrawer));
  root.querySelector('[data-drawer-backdrop]').addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-drawer-backdrop')) closeDrawer();
  });
  const slug = (resume.candidate_name || 'candidate').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  root.querySelector('#btn-download-insight-html').addEventListener('click', () => {
    downloadTextFile(`TalentLens_Report_${slug}.html`, buildPrintableInsightReportHtml(data), 'text/html;charset=utf-8');
    showToast('Downloaded printable HTML report.', 'success');
  });
  root.querySelector('#btn-download-insight-json').addEventListener('click', () => {
    downloadTextFile(`TalentLens_Insight_${slug}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
    showToast('Downloaded structured JSON insight.', 'success');
  });
}
