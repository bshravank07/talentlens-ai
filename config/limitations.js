// Single Source of Truth — Frontend Limitations Config (hydrated live from GET /api/config/limitations)

export const DEFAULT_LIMITATIONS = Object.freeze({
  allowed_extensions: ['pdf', 'docx', 'txt'],
  allowed_dot_extensions: ['.pdf', '.docx', '.txt'],
  blocked_legacy_extensions: ['doc'],
  recommended_batch_min: 5,
  recommended_batch_max: 10,
  max_screening_batch_size: 10,
  max_edit_batch_size: 10,
  max_file_size_mb: 10,
  max_file_size_bytes: 10 * 1024 * 1024,
  max_total_upload_mb: 50,
  max_total_upload_bytes: 50 * 1024 * 1024,
  truncation: {
    jd_parse_chars: 18000,
    eval_jd_chars: 10000,
    eval_resume_chars: 16000,
  },
  hosting_guidance: {
    sqlite_concurrent_recruiters: '20–30',
    php_timeout_window_sec: '60–180s',
    db_backup_note: 'Back up storage/database/talentlens.sqlite and storage/ regularly; prefer placing DB_PATH outside public_html.',
    storage_cleanup_note: 'Uploaded JDs, resumes, and edited downloads are retained in storage/ until manually deleted.',
  },
});

let activeLimits = { ...DEFAULT_LIMITATIONS, truncation: { ...DEFAULT_LIMITATIONS.truncation }, hosting_guidance: { ...DEFAULT_LIMITATIONS.hosting_guidance } };
let loadedFromServer = false;

export function getLimits() {
  return activeLimits;
}

export function setLimits(serverLimits) {
  if (!serverLimits || typeof serverLimits !== 'object') return activeLimits;
  activeLimits = {
    ...DEFAULT_LIMITATIONS,
    ...serverLimits,
    truncation: { ...DEFAULT_LIMITATIONS.truncation, ...(serverLimits.truncation || {}) },
    hosting_guidance: { ...DEFAULT_LIMITATIONS.hosting_guidance, ...(serverLimits.hosting_guidance || {}) },
  };
  loadedFromServer = true;
  return activeLimits;
}

export async function loadLimitationsConfig(force = false) {
  if (loadedFromServer && !force) return activeLimits;
  try {
    const res = await fetch('/api/config/limitations', { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      if (data?.limits) return setLimits(data.limits);
    }
  } catch {
    // Fallback cleanly to DEFAULT_LIMITATIONS
  }
  return activeLimits;
}

/**
 * Inspect first 8 bytes of a File in browser to catch renamed legacy .doc or corrupt/image files before upload.
 */
async function readMagicHeader(file) {
  try {
    const slice = file.slice(0, 8);
    const buf = new Uint8Array(await slice.arrayBuffer());
    return buf;
  } catch {
    return new Uint8Array(0);
  }
}

/**
 * Client-side blocking upload validator.
 * Rejects offending files before queueing/submitting and returns structured violation details.
 */
export async function validateClientFiles(incomingFiles, {
  existingFiles = [],
  maxCount = null,
  mode = 'screening', // 'jd' | 'screening' | 'edit'
  limits = getLimits(),
} = {}) {
  const effectiveMax = maxCount ?? (mode === 'jd' ? 1 : (mode === 'edit' ? limits.max_edit_batch_size : limits.max_screening_batch_size));
  const accepted = [];
  const violations = [];

  // Pre-check total count including existing queue
  const dedupIncoming = [];
  for (const f of incomingFiles) {
    const dup = existingFiles.some((x) => x.name === f.name && x.size === f.size)
      || dedupIncoming.some((x) => x.name === f.name && x.size === f.size);
    if (!dup) dedupIncoming.push(f);
  }

  const attemptedTotal = mode === 'jd' ? dedupIncoming.length : (existingFiles.length + dedupIncoming.length);
  if (attemptedTotal > effectiveMax) {
    violations.push({
      code: 'BATCH_LIMIT_EXCEEDED',
      title: mode === 'jd' ? 'Only 1 Job Description Allowed' : 'Batch Upload Limit Exceeded',
      message: mode === 'jd'
        ? `You selected ${attemptedTotal} files for the Job Description slot. Please upload exactly 1 JD file (.pdf, .docx, or .txt).`
        : `You attempted to queue ${attemptedTotal} resumes, which exceeds the enforced hard maximum of ${effectiveMax} resumes per batch (recommended: ${limits.recommended_batch_min}–${limits.recommended_batch_max} resumes to stay safely under ${limits.hosting_guidance.php_timeout_window_sec} ResellerClub cPanel PHP timeouts). Please split your resumes into smaller batches of ${limits.recommended_batch_min}–${effectiveMax} files.`,
    });
    return { accepted: [], violations };
  }

  let runningBytes = mode === 'jd' ? 0 : existingFiles.reduce((s, f) => s + (f.size || 0), 0);

  for (const file of dedupIncoming) {
    const name = file.name || 'Unnamed file';
    const dotIdx = name.lastIndexOf('.');
    const ext = dotIdx >= 0 ? name.slice(dotIdx + 1).toLowerCase() : '';

    if (ext === 'doc') {
      violations.push({
        code: 'UNSUPPORTED_FORMAT',
        title: 'Legacy .doc Format Not Supported',
        message: `"${name}" is a legacy Word 97–2003 (.doc) file, which is blocked. Please re-save it as .docx, text-based .pdf, or .txt and try again.`,
      });
      continue;
    }

    if (!limits.allowed_extensions.includes(ext)) {
      violations.push({
        code: 'UNSUPPORTED_FORMAT',
        title: 'Unsupported File Format',
        message: `"${name}" (.${ext || 'unknown'}) is not supported. Allowed formats are ${limits.allowed_dot_extensions.join(', ')} only (legacy .doc and image files are blocked).`,
      });
      continue;
    }

    if (!file.size || file.size <= 0) {
      violations.push({
        code: 'EMPTY_OR_CORRUPT_FILE',
        title: 'Empty File Rejected',
        message: `"${name}" is 0 bytes (empty). Please select a valid non-empty ${limits.allowed_dot_extensions.join('/')} document.`,
      });
      continue;
    }

    if (file.size > limits.max_file_size_bytes) {
      const actualMb = (file.size / (1024 * 1024)).toFixed(2);
      violations.push({
        code: 'FILE_TOO_LARGE',
        title: 'File Exceeds Maximum Size',
        message: `"${name}" is ${actualMb} MB, which exceeds the enforced ${limits.max_file_size_mb} MB per-file limit (configured for ResellerClub PHP upload limits). Compress or export a smaller file and retry.`,
      });
      continue;
    }

    // Magic-byte sniff to catch renamed .doc or renamed images/corrupt binaries
    const head = await readMagicHeader(file);
    if (head.length >= 4 && head[0] === 0xD0 && head[1] === 0xCF && head[2] === 0x11 && head[3] === 0xE0) {
      violations.push({
        code: 'UNSUPPORTED_FORMAT',
        title: 'Legacy Binary .doc Detected',
        message: `"${name}" has a legacy binary Word (.doc / OLE2) signature despite its extension. Please convert it to modern .docx or text-based .pdf.`,
      });
      continue;
    }
    if (ext === 'pdf' && head.length >= 4) {
      const sig = String.fromCharCode(head[0], head[1], head[2], head[3]);
      if (sig !== '%PDF') {
        violations.push({
          code: 'UNSUPPORTED_FORMAT',
          title: 'Invalid or Corrupt PDF',
          message: `"${name}" does not have a valid PDF file header (%PDF). Please upload a valid text-based PDF, DOCX, or TXT file.`,
        });
        continue;
      }
    }
    if (ext === 'docx' && head.length >= 2) {
      const sig = String.fromCharCode(head[0], head[1]);
      if (sig !== 'PK') {
        violations.push({
          code: 'UNSUPPORTED_FORMAT',
          title: 'Invalid or Corrupt DOCX',
          message: `"${name}" is not a valid modern DOCX archive. Please re-save in Word/Google Docs as .docx or upload a text-based .pdf.`,
        });
        continue;
      }
    }

    if (runningBytes + file.size > limits.max_total_upload_bytes) {
      violations.push({
        code: 'FILE_TOO_LARGE',
        title: 'Total Batch Upload Size Exceeded',
        message: `Adding "${name}" exceeds the ${limits.max_total_upload_mb} MB combined upload limit per batch. Split your upload into smaller batches.`,
      });
      continue;
    }

    runningBytes += file.size;
    accepted.push(file);
  }

  return { accepted, violations };
}

export function getKnownLimitationsSections(limits = getLimits()) {
  return [
    {
      num: '01',
      title: 'Document Parsing & Resume Edit',
      tone: 'border-indigo-200 bg-indigo-50/40',
      badge: 'bg-indigo-100 text-indigo-800',
      bullets: [
        `Allowed formats: ${limits.allowed_dot_extensions.join(', ')} only. Legacy binary Word 97–2003 (.doc) files are explicitly blocked.`,
        'Scanned / image-only PDFs and heavily custom-CID font PDFs can fail text extraction — please upload text-based PDF, DOCX, or TXT files.',
        'PDF redaction re-renders via PdfGenerator.php into a clean standardized single-column PDF with the Visual IT Solutions header (unlike .docx files, which are edited in-place preserving original Word layout).',
        'ResumeEditor.php uses heuristic surname & PII redaction (last name, phone, email, LinkedIn) — unusual layouts or surnames matching common words can occasionally miss an edge case or over-redact; review blinded files before client delivery.',
      ],
    },
    {
      num: '02',
      title: 'Shared Hosting & Batch Timeouts',
      tone: 'border-amber-200 bg-amber-50/40',
      badge: 'bg-amber-100 text-amber-800',
      bullets: [
        `Hard batch ceiling is ${limits.max_screening_batch_size} resumes per screening upload (recommended ${limits.recommended_batch_min}–${limits.recommended_batch_max}) and ${limits.max_file_size_mb} MB per file to stay safely under ResellerClub cPanel's ${limits.hosting_guidance.php_timeout_window_sec} synchronous PHP timeouts.`,
        'Large synchronous batches (15–20+ resumes) on shared hosting can trigger HTTP 504 Gateway Timeouts if uncapped — split large candidate pools across multiple batches.',
        'No background worker queue or live per-resume streaming on shared hosting; if an individual resume fails inside a batch, partial per-resume errors are reported without discarding succeeded candidates.',
      ],
    },
    {
      num: '03',
      title: 'SQLite & Concurrency',
      tone: 'border-sky-200 bg-sky-50/40',
      badge: 'bg-sky-100 text-sky-800',
      bullets: [
        `SQLite in WAL mode is designed for small-to-medium recruiting teams (roughly ${limits.hosting_guidance.sqlite_concurrent_recruiters} concurrent recruiters); heavy concurrent writes or multi-server scaling require migrating to MySQL/PostgreSQL.`,
        limits.hosting_guidance.db_backup_note,
      ],
    },
    {
      num: '04',
      title: 'LLM API & Evaluation',
      tone: 'border-violet-200 bg-violet-50/40',
      badge: 'bg-violet-100 text-violet-800',
      bullets: [
        `Context truncation caps apply: JD parsing truncates at ${limits.truncation.jd_parse_chars.toLocaleString()} chars; candidate scoring truncates at ${limits.truncation.eval_jd_chars.toLocaleString()} chars (JD) + ${limits.truncation.eval_resume_chars.toLocaleString()} chars (resume).`,
        'Each screening run makes 1 + N live LLM API calls (1 JD parse + N resume evaluations), which can trigger HTTP 429 rate-limit/quota errors on free-tier or capped API keys.',
        'Live LLM evaluations are non-deterministic — re-running the same resume against the same JD can vary by a few percentage points even at temperature 0.2.',
      ],
    },
    {
      num: '05',
      title: 'Security & Ops Gaps',
      tone: 'border-rose-200 bg-rose-50/40',
      badge: 'bg-rose-100 text-rose-800',
      bullets: [
        'No brute-force login rate limiting, 2FA/MFA, or self-service SMTP "Forgot Password" flow — password resets are Admin-driven inside Admin Portal → User Control.',
        'index.html loads Tailwind CSS and Google Fonts from public CDNs; air-gapped or offline networks without CDN access will see unstyled fallback HTML.',
        limits.hosting_guidance.storage_cleanup_note,
      ],
    },
  ];
}
