import path from 'node:path';
import { getConfig } from '../runtime/core.mjs';

/**
 * Single source of truth for TalentLens AI upload, parsing, hosting, and AI limits (Node.js runtime).
 * Mirrors config/limitations.php identically.
 */
export function getLimitations(db = null) {
  let maxScreeningBatch = clampInt(getConfig('MAX_SCREENING_BATCH_SIZE', '10'), 1, 50, 10);
  let maxEditBatch = clampInt(getConfig('MAX_EDIT_BATCH_SIZE', '10'), 1, 50, 10);
  let maxFileMb = clampInt(getConfig('MAX_FILE_SIZE_MB', '10'), 1, 25, 10);
  let maxTotalMb = clampInt(getConfig('MAX_TOTAL_UPLOAD_MB', '50'), 5, 64, 50);

  if (db) {
    try {
      const rows = db.prepare("SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('max_screening_batch_size','max_edit_batch_size','max_file_size_mb','max_total_upload_mb')").all();
      for (const row of rows) {
        const v = Number(row.setting_value);
        if (!Number.isFinite(v) || v <= 0) continue;
        if (row.setting_key === 'max_screening_batch_size') maxScreeningBatch = clampInt(v, 1, 50, maxScreeningBatch);
        if (row.setting_key === 'max_edit_batch_size') maxEditBatch = clampInt(v, 1, 50, maxEditBatch);
        if (row.setting_key === 'max_file_size_mb') maxFileMb = clampInt(v, 1, 25, maxFileMb);
        if (row.setting_key === 'max_total_upload_mb') maxTotalMb = clampInt(v, 5, 64, maxTotalMb);
      }
    } catch {
      // Safe fallback before app_settings table is present
    }
  }

  return {
    allowed_extensions: ['pdf', 'docx', 'txt'],
    allowed_dot_extensions: ['.pdf', '.docx', '.txt'],
    blocked_legacy_extensions: ['doc'],
    recommended_batch_min: 5,
    recommended_batch_max: Math.min(10, maxScreeningBatch),
    max_screening_batch_size: maxScreeningBatch,
    max_edit_batch_size: maxEditBatch,
    max_file_size_mb: maxFileMb,
    max_file_size_bytes: maxFileMb * 1024 * 1024,
    max_total_upload_mb: maxTotalMb,
    max_total_upload_bytes: maxTotalMb * 1024 * 1024,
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
  };
}

function clampInt(val, min, max, fallback) {
  const n = parseInt(String(val), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function validateUploadedBuffer(filename, buffer, limits) {
  const ext = path.extname(filename).toLowerCase().replace(/^\./, '');
  if (ext === 'doc') {
    return {
      status: 400,
      code: 'UNSUPPORTED_FORMAT',
      message: `Legacy binary .doc file detected ("${filename}"). Legacy Word 97–2003 .doc files are blocked. Please re-save as .docx, .pdf, or .txt and try again.`,
    };
  }
  if (!limits.allowed_extensions.includes(ext)) {
    return {
      status: 400,
      code: 'UNSUPPORTED_FORMAT',
      message: `Unsupported file format for "${filename}". Allowed formats are ${limits.allowed_dot_extensions.join(', ')} only (legacy .doc is blocked).`,
    };
  }
  if (!buffer || buffer.length <= 0) {
    return {
      status: 400,
      code: 'EMPTY_OR_CORRUPT_FILE',
      message: `File "${filename}" is empty (0 bytes). Please upload a valid non-empty document.`,
    };
  }
  if (buffer.length > limits.max_file_size_bytes) {
    const actualMb = (buffer.length / (1024 * 1024)).toFixed(2);
    return {
      status: 413,
      code: 'FILE_TOO_LARGE',
      message: `File "${filename}" is ${actualMb} MB, exceeding the maximum allowed per-file limit of ${limits.max_file_size_mb} MB.`,
    };
  }

  // Magic byte verification
  const head = buffer.subarray(0, 8);
  if (head.length >= 4 && head[0] === 0xD0 && head[1] === 0xCF && head[2] === 0x11 && head[3] === 0xE0) {
    return {
      status: 400,
      code: 'UNSUPPORTED_FORMAT',
      message: `"${filename}" is a legacy binary Word (.doc / OLE2) file. Please convert it to modern .docx or text-based .pdf before uploading.`,
    };
  }
  if (ext === 'pdf' && head.subarray(0, 4).toString('latin1') !== '%PDF') {
    return {
      status: 400,
      code: 'UNSUPPORTED_FORMAT',
      message: `"${filename}" does not have a valid PDF header (%PDF). Please upload a valid text-based PDF, DOCX, or TXT file.`,
    };
  }
  if (ext === 'docx' && head.subarray(0, 2).toString('latin1') !== 'PK') {
    return {
      status: 400,
      code: 'UNSUPPORTED_FORMAT',
      message: `"${filename}" is not a valid DOCX (ZIP/OOXML) archive. Please re-save as .docx or upload a .pdf / .txt file.`,
    };
  }
  return null;
}
