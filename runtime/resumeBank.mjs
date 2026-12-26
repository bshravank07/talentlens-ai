import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ROOT_DIR, encryptSecret, decryptSecret, maskSecret, getDb } from './core.mjs';
import { extractTextFromBuffer, detectCandidateName } from './docs.mjs';
import { readZip, writeZip } from './zip.mjs';
import { getActiveProvider, generateJson } from './llm.mjs';

export const RESUME_BANK_DIR = path.join(ROOT_DIR, 'storage', 'resume-bank');
export const WORKER_LOCK_PATH = path.join(RESUME_BANK_DIR, '.worker.lock');
export const COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4-hour cooldown on crash/5xx/timeout

export function isoNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function ensureResumeBankDir() {
  fs.mkdirSync(RESUME_BANK_DIR, { recursive: true });
  return RESUME_BANK_DIR;
}

export function ensureResumeBankSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS resume_bank_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      gmail_username TEXT NOT NULL DEFAULT '',
      gmail_password_encrypted TEXT,
      gmail_password_masked TEXT,
      imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
      imap_port INTEGER NOT NULL DEFAULT 993,
      imap_folder TEXT NOT NULL DEFAULT 'INBOX',
      auth_mode TEXT NOT NULL DEFAULT 'app_password',
      initial_batch_size INTEGER NOT NULL DEFAULT 10,
      current_batch_size INTEGER NOT NULL DEFAULT 10,
      min_batch_size INTEGER NOT NULL DEFAULT 2,
      concurrency INTEGER NOT NULL DEFAULT 1,
      inter_item_delay_ms INTEGER NOT NULL DEFAULT 1200,
      inter_batch_delay_ms INTEGER NOT NULL DEFAULT 5000,
      worker_status TEXT NOT NULL DEFAULT 'idle',
      is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0, 1)),
      cooldown_until TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_error_at TEXT,
      last_backoff_reason TEXT,
      last_sync_at TEXT,
      last_uid_seen INTEGER NOT NULL DEFAULT 0,
      active_job_id INTEGER,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS resume_bank_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      candidate_name TEXT NOT NULL DEFAULT 'Unknown Candidate',
      phone_raw TEXT NOT NULL DEFAULT '',
      phone_normalized TEXT NOT NULL DEFAULT '',
      email_raw TEXT NOT NULL DEFAULT '',
      email_normalized TEXT NOT NULL DEFAULT '',
      technology TEXT NOT NULL DEFAULT '',
      skills_json TEXT NOT NULL DEFAULT '[]',
      skills_text TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'gmail',
      source_ref TEXT NOT NULL DEFAULT '',
      file_format TEXT NOT NULL DEFAULT '',
      original_filename TEXT NOT NULL DEFAULT '',
      stored_filename TEXT NOT NULL DEFAULT '',
      stored_path TEXT NOT NULL DEFAULT '',
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      source_date TEXT NOT NULL,
      parse_method TEXT NOT NULL DEFAULT 'heuristic',
      parse_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      replaced_by_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_rb_status_date ON resume_bank_items(status, source_date DESC);
    CREATE INDEX IF NOT EXISTS idx_rb_email_norm ON resume_bank_items(email_normalized);
    CREATE INDEX IF NOT EXISTS idx_rb_phone_norm ON resume_bank_items(phone_normalized);
    CREATE INDEX IF NOT EXISTS idx_rb_tech ON resume_bank_items(technology);
    CREATE INDEX IF NOT EXISTS idx_rb_source ON resume_bank_items(source);

    CREATE TABLE IF NOT EXISTS resume_bank_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'running',
      batch_size_used INTEGER NOT NULL DEFAULT 10,
      items_scanned INTEGER NOT NULL DEFAULT 0,
      items_added INTEGER NOT NULL DEFAULT 0,
      items_updated INTEGER NOT NULL DEFAULT 0,
      items_deduplicated INTEGER NOT NULL DEFAULT 0,
      items_failed INTEGER NOT NULL DEFAULT 0,
      backoff_applied INTEGER NOT NULL DEFAULT 0 CHECK (backoff_applied IN (0, 1)),
      error_message TEXT,
      log_summary TEXT,
      started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_rb_jobs_started ON resume_bank_jobs(started_at DESC);
  `);
  db.prepare('INSERT OR IGNORE INTO resume_bank_state (id, updated_at) VALUES (1, ?)').run(isoNow());
  ensureResumeBankDir();
}

export function getResumeBankStateRow(db) {
  ensureResumeBankSchema(db);
  return db.prepare('SELECT * FROM resume_bank_state WHERE id = 1').get();
}

export function getPublicResumeBankState(db) {
  const r = getResumeBankStateRow(db);
  const nowMs = Date.now();
  const cooldownMs = r.cooldown_until ? Date.parse(r.cooldown_until) : 0;
  const inCooldown = Number.isFinite(cooldownMs) && cooldownMs > nowMs;
  const activeCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM resume_bank_items WHERE status = 'active'").get().cnt || 0);
  const archivedCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM resume_bank_items WHERE status = 'archived'").get().cnt || 0);
  const recentJobs = db.prepare('SELECT * FROM resume_bank_jobs ORDER BY id DESC LIMIT 100').all();

  return {
    gmail_username: r.gmail_username || '',
    has_password: Boolean(r.gmail_password_encrypted),
    gmail_password_masked: r.gmail_password_masked || '',
    imap_host: r.imap_host || 'imap.gmail.com',
    imap_port: Number(r.imap_port || 993),
    imap_folder: r.imap_folder || 'INBOX',
    auth_mode: r.auth_mode || 'app_password',
    initial_batch_size: Number(r.initial_batch_size || 10),
    current_batch_size: Number(r.current_batch_size || 10),
    min_batch_size: Number(r.min_batch_size || 2),
    concurrency: Number(r.concurrency || 1),
    inter_item_delay_ms: Number(r.inter_item_delay_ms || 1200),
    inter_batch_delay_ms: Number(r.inter_batch_delay_ms || 5000),
    worker_status: inCooldown ? 'cooldown' : (Number(r.is_paused) === 1 ? 'paused' : (r.worker_status || 'idle')),
    is_paused: Number(r.is_paused) === 1,
    in_cooldown: inCooldown,
    cooldown_until: r.cooldown_until || null,
    cooldown_remaining_seconds: inCooldown ? Math.ceil((cooldownMs - nowMs) / 1000) : 0,
    consecutive_failures: Number(r.consecutive_failures || 0),
    last_error: r.last_error || null,
    last_error_at: r.last_error_at || null,
    last_backoff_reason: r.last_backoff_reason || null,
    last_sync_at: r.last_sync_at || null,
    last_uid_seen: Number(r.last_uid_seen || 0),
    active_job_id: r.active_job_id ? Number(r.active_job_id) : null,
    stats: {
      active_resumes: activeCount,
      archived_duplicates: archivedCount,
    },
    recent_jobs: recentJobs,
  };
}

export function saveResumeBankCredentials(db, payload = {}) {
  const row = getResumeBankStateRow(db);
  const username = payload.gmail_username !== undefined ? String(payload.gmail_username || '').trim().toLowerCase() : row.gmail_username;
  const imapHost = String(payload.imap_host || row.imap_host || 'imap.gmail.com').trim();
  const imapPort = Math.max(1, Math.min(65535, Number(payload.imap_port || row.imap_port || 993)));
  const imapFolder = String(payload.imap_folder || row.imap_folder || 'INBOX').trim() || 'INBOX';
  const authMode = payload.auth_mode === 'oauth' ? 'oauth' : 'app_password';
  const initialBatch = Math.max(1, Math.min(50, Number(payload.initial_batch_size || row.initial_batch_size || 10)));
  const minBatch = Math.max(1, Math.min(initialBatch, Number(payload.min_batch_size || row.min_batch_size || 2)));
  const concurrency = Math.max(1, Math.min(4, Number(payload.concurrency || row.concurrency || 1)));
  const interItemDelay = Math.max(200, Math.min(15000, Number(payload.inter_item_delay_ms || row.inter_item_delay_ms || 1200)));
  const interBatchDelay = Math.max(1000, Math.min(60000, Number(payload.inter_batch_delay_ms || row.inter_batch_delay_ms || 5000)));

  let encrypted = row.gmail_password_encrypted || '';
  let masked = row.gmail_password_masked || '';
  const newPassword = payload.gmail_password !== undefined ? String(payload.gmail_password).trim() : '';
  if (newPassword !== '') {
    const normalizedPwd = imapHost.includes('gmail.com') ? newPassword.replace(/\s+/g, '') : newPassword;
    encrypted = encryptSecret(normalizedPwd);
    masked = maskSecret(normalizedPwd);
  }

  const nextCurrentBatch = payload.reset_batch_size
    ? initialBatch
    : Math.max(minBatch, Math.min(initialBatch, Number(row.current_batch_size || initialBatch)));

  db.prepare(`
    UPDATE resume_bank_state SET
      gmail_username = ?, gmail_password_encrypted = ?, gmail_password_masked = ?,
      imap_host = ?, imap_port = ?, imap_folder = ?, auth_mode = ?,
      initial_batch_size = ?, current_batch_size = ?, min_batch_size = ?,
      concurrency = ?, inter_item_delay_ms = ?, inter_batch_delay_ms = ?,
      updated_at = ?
    WHERE id = 1
  `).run(
    username, encrypted || null, masked || null,
    imapHost, imapPort, imapFolder, authMode,
    initialBatch, nextCurrentBatch, minBatch,
    concurrency, interItemDelay, interBatchDelay,
    isoNow()
  );
  return getPublicResumeBankState(db);
}

export function getDecryptedGmailPassword(db) {
  const row = getResumeBankStateRow(db);
  return row.gmail_password_encrypted ? decryptSecret(row.gmail_password_encrypted) : '';
}

export function normalizeEmail(raw) {
  const m = String(raw || '').trim().toLowerCase().match(/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i);
  return m ? m[0].toLowerCase() : '';
}

export function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length < 7) return '';
  // Canonicalize Indian/international numbers to last 10 digits when >=10 digits
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

const KNOWN_TECH_KEYWORDS = [
  'Java', 'Spring Boot', 'Python', 'Django', 'FastAPI', 'Flask', 'JavaScript', 'TypeScript',
  'React', 'Angular', 'Vue.js', 'Node.js', 'Next.js', '.NET', 'C#', 'ASP.NET', 'PHP', 'Laravel',
  'Go', 'Golang', 'Rust', 'Ruby', 'Kotlin', 'Swift', 'Flutter', 'React Native', 'Android', 'iOS',
  'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Terraform', 'Jenkins', 'CI/CD', 'DevOps',
  'SQL', 'PostgreSQL', 'MySQL', 'SQLite', 'Oracle', 'SQL Server', 'MongoDB', 'Redis', 'Snowflake',
  'Databricks', 'PySpark', 'Spark', 'Kafka', 'Airflow', 'ETL', 'Power BI', 'Tableau', 'SAP',
  'Salesforce', 'ServiceNow', 'UiPath', 'RPA', 'Machine Learning', 'AI/ML', 'NLP', 'LLM', 'TensorFlow',
  'PyTorch', 'QA', 'Selenium', 'Cypress', 'Playwright', 'REST API', 'GraphQL', 'Microservices',
  'Cybersecurity', 'SIEM', 'Linux', 'Networking', 'HTML', 'CSS', 'Tailwind', 'Git',
];

function extractHeuristicFields(text, filename = '') {
  const safeText = String(text || '');
  const emailMatch = safeText.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/);
  const phoneMatches = safeText.match(/(?:\+?\d{1,3}[\s\-.]?)?(?:\(?\d{3,5}\)?[\s\-.]?)?\d{3,5}[\s\-.]?\d{4}/g) || [];
  let bestPhone = '';
  for (const pm of phoneMatches) {
    const digits = pm.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 13) {
      bestPhone = pm.trim();
      break;
    }
  }

  const foundSkills = [];
  for (const kw of KNOWN_TECH_KEYWORDS) {
    const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`(?:^|[^a-zA-Z0-9])${esc}(?:[^a-zA-Z0-9]|$)`, 'i');
    if (rx.test(safeText)) foundSkills.push(kw);
  }

  let name = 'Unknown Candidate';
  try {
    const det = detectCandidateName(safeText, filename);
    if (det && det.fullName) name = det.fullName;
  } catch {}
  if (name === 'Unknown Candidate' && filename) {
    const stem = path.basename(filename, path.extname(filename)).replace(/[_\-]+/g, ' ').replace(/\b(resume|cv|updated|latest|final|copy)\b/gi, '').trim();
    if (stem.length >= 2 && stem.length <= 60) name = stem;
  }

  return {
    name,
    phone: bestPhone,
    email: emailMatch ? emailMatch[0].toLowerCase() : '',
    technology: foundSkills[0] || '',
    skills: [...new Set(foundSkills)].slice(0, 15),
    parse_method: 'heuristic',
  };
}

export function extractDocBestEffort(buffer) {
  const utf8 = buffer.toString('latin1');
  const runs = utf8.match(/[A-Za-z0-9@._+\-:/(),\s]{6,}/g) || [];
  const cleaned = runs
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6 && /[a-zA-Z]{2,}/.test(s))
    .join('\n');
  return cleaned.slice(0, 30000);
}

export async function extractTextSafe(buffer, ext, filename = '') {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  try {
    if (e === 'doc') {
      const txt = extractDocBestEffort(buffer);
      return { text: txt, notes: txt ? 'Legacy .doc extracted via best-effort text scan' : 'Legacy .doc had minimal readable text' };
    }
    if (e === 'txt' || e === 'csv' || e === 'email') {
      return { text: buffer.toString('utf8'), notes: '' };
    }
    const text = extractTextFromBuffer(buffer, e);
    return { text: text || '', notes: text ? '' : `Low/empty text extracted from .${e}` };
  } catch (err) {
    return { text: extractDocBestEffort(buffer), notes: `Fallback extraction used (${err.message})` };
  }
}

export function isLikelyResumeHeuristic(text, filename = '', subject = '') {
  const fn = String(filename || '').toLowerCase();
  const sub = String(subject || '').toLowerCase();
  const body = String(text || '').toLowerCase();

  const RESUME_NAME_RX = /\b(resume|cv|curriculum[\s_-]*vitae|biodata|bio[\s_-]*data|profile|candidate|applicant)\b/i;
  const NON_RESUME_RX = /\b(invoice|receipt|bill|statement|gst|tax|tds|payslip|salary[\s_-]*slip|offer[\s_-]*letter|appointment|nda|agreement|contract|purchase[\s_-]*order|quotation|quote|brochure|catalogue|catalog|flyer|banner|manual|policy|handbook|timesheet|attendance|holiday|newsletter|ticket|boarding[\s_-]*pass|itinerary|challan|voucher|ledger|balance[\s_-]*sheet|tender[\s_-]*doc|nit|rfp|rfq)\b/i;

  const hasResumeInName = RESUME_NAME_RX.test(fn);
  const hasResumeInSub = RESUME_NAME_RX.test(sub) || /\b(job\s+application|applying\s+for|application\s+for|naukri|indeed|foundit|monster)\b/i.test(sub);
  if (!hasResumeInName && NON_RESUME_RX.test(fn)) {
    return { isResume: false, reason: `Skipped non-resume filename: ${filename}` };
  }

  const SECTION_PATTERNS = [
    /\b(work\s+)?experience\b/i,
    /\beducation(al)?\b/i,
    /\b(technical\s+|key\s+|core\s+)?skills\b/i,
    /\b(projects?|responsibilities|roles?\s+and\s+responsibilities)\b/i,
    /\b(professional\s+)?summary\b|\bcareer\s+objective\b|\bobjective\b/i,
    /\b(certifications?|achievements?|academic)\b/i,
    /\b(b\.?\s?tech|m\.?\s?tech|b\.?\s?e\.?|m\.?\s?e\.?|mca|bca|b\.?\s?sc|m\.?\s?sc|mba|bachelor|master)\b/i,
    /\b(years?\s+of\s+experience|notice\s+period|current\s+ctc|expected\s+ctc)\b/i,
  ];
  let sectionHits = 0;
  for (const rx of SECTION_PATTERNS) {
    if (rx.test(body)) sectionHits++;
  }

  const hasContact = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i.test(body) || /(?:\+?\d{1,3}[\s\-.]?)?\d{10}/.test(body);

  if (hasResumeInName && (sectionHits >= 1 || body.length < 30)) {
    return { isResume: true, reason: 'Filename indicates resume/profile' };
  }
  if (hasResumeInSub && sectionHits >= 2) {
    return { isResume: true, reason: 'Subject and content indicate resume/profile' };
  }
  if (sectionHits >= 3 && hasContact) {
    return { isResume: true, reason: 'Content matches resume structure' };
  }
  return { isResume: false, reason: `Skipped non-resume attachment/email (section hits: ${sectionHits})` };
}

export async function extractResumeFields(db, text, ext, filename = '', hintEmail = '', hintSubject = '') {
  const heuristicCheck = isLikelyResumeHeuristic(text, filename, hintSubject);
  const heuristic = extractHeuristicFields(`${text}\n${hintSubject}\n${hintEmail}`, filename);
  if (!heuristic.email && hintEmail) heuristic.email = normalizeEmail(hintEmail);
  heuristic.is_resume = heuristicCheck.isResume;
  heuristic.skip_reason = heuristicCheck.isResume ? '' : heuristicCheck.reason;

  const activeProv = getActiveProvider(db);
  if (activeProv && activeProv.apiKey && String(text || '').trim().length >= 30) {
    try {
      const snippet = String(text).slice(0, 12000);
      const prompt = `Determine whether this document is a job applicant's RESUME, CV, or candidate profile (NOT an invoice, receipt, brochure, tender doc, newsletter, contract, offer letter, or unrelated email).
If it IS a resume/profile, extract candidate details.
Return strictly JSON with keys:
{
  "is_resume": true or false,
  "name": "Full Name or Unknown Candidate",
  "phone": "primary phone number as string or empty",
  "email": "primary email address or empty",
  "technology": "single primary technology/domain label (e.g. Java, Python, React, AWS, SAP, Data Engineering)",
  "skills": ["up to 12 normalized skill tags"]
}
File: "${filename}", format: "${ext}", sender: "${hintEmail}", subject: "${hintSubject}".
Document text:
${snippet}`;
      const res = await generateJson(activeProv, prompt);
      const obj = res?.data && typeof res.data === 'object' ? res.data : {};
      const aiIsResume = obj.is_resume === undefined ? heuristicCheck.isResume : Boolean(obj.is_resume);
      if (!aiIsResume) {
        return { ...heuristic, is_resume: false, skip_reason: 'LLM classified document as non-resume', parse_method: activeProv.provider_type === 'gemini' ? 'gemini' : 'llm' };
      }
      const aiSkills = Array.isArray(obj.skills)
        ? obj.skills.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 15)
        : [];
      const mergedSkills = [...new Set([...aiSkills, ...heuristic.skills])].slice(0, 15);
      return {
        is_resume: true,
        skip_reason: '',
        name: (String(obj.name || '').trim() && obj.name !== 'Unknown Candidate') ? String(obj.name).trim() : heuristic.name,
        phone: String(obj.phone || '').trim() || heuristic.phone,
        email: normalizeEmail(obj.email) || heuristic.email,
        technology: String(obj.technology || '').trim() || mergedSkills[0] || heuristic.technology,
        skills: mergedSkills,
        parse_method: activeProv.provider_type === 'gemini' ? 'gemini' : `llm:${activeProv.provider_key || 'active'}`,
      };
    } catch {
      return { ...heuristic, parse_notes: 'LLM extraction failed; used deterministic fallback' };
    }
  }
  return heuristic;
}

export function parseCsvBuffer(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
      if (ch === '\r') i++;
    } else if (ch === '\r') {
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell.trim());
    if (row.some((v) => v !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.toLowerCase().trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = r[idx] ?? ''; });
    return obj;
  });
}

function safeFileName(original) {
  const base = path.basename(String(original || 'resume.bin')).replace(/[^a-zA-Z0-9._-]+/g, '_');
  return `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${base.slice(0, 80)}`;
}

const OPTIMIZE_THRESHOLD_BYTES = 100 * 1024; // 100 KB

export function optimizeFileBufferLossless(buffer, ext) {
  if (!buffer || buffer.length < OPTIMIZE_THRESHOLD_BYTES) {
    return { buffer, note: '' };
  }
  const origSize = buffer.length;
  const e = String(ext || '').toLowerCase().replace(/^\./, '');

  // Lossless DOCX re-compression (re-packs ZIP entries at max DEFLATE level; zero data/font/layout changes)
  if (e === 'docx') {
    try {
      const entries = readZip(buffer);
      if (entries && entries.size > 0) {
        const repacked = writeZip(entries);
        if (repacked && repacked.length > 0 && repacked.length < origSize) {
          const savedPct = Math.round(((origSize - repacked.length) / origSize) * 100);
          return {
            buffer: repacked,
            note: `Losslessly optimized DOCX (${Math.round(origSize / 1024)} KB -> ${Math.round(repacked.length / 1024)} KB, -${savedPct}%)`,
          };
        }
      }
    } catch {}
  }

  // Lossless PDF optimization (strip trailing whitespace bloat + FlateDecode safe streams if gs unavailable)
  if (e === 'pdf') {
    try {
      const latin = buffer.toString('latin1');
      if (latin.startsWith('%PDF-') && latin.includes('%%EOF')) {
        // Trim only trailing null/whitespace padding after %%EOF
        const eofIdx = latin.lastIndexOf('%%EOF');
        const trimmed = buffer.subarray(0, eofIdx + 5);
        if (trimmed.length > 0 && trimmed.length < origSize) {
          const savedPct = Math.round(((origSize - trimmed.length) / origSize) * 100);
          return {
            buffer: trimmed,
            note: `Losslessly trimmed PDF (${Math.round(origSize / 1024)} KB -> ${Math.round(trimmed.length / 1024)} KB, -${savedPct}%)`,
          };
        }
      }
    } catch {}
  }

  return { buffer, note: '' };
}

function deleteStoredFileIfExists(storedPath) {
  if (!storedPath) return;
  try {
    const abs = path.isAbsolute(storedPath) ? storedPath : path.join(ROOT_DIR, storedPath);
    if (abs.startsWith(RESUME_BANK_DIR) && fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  } catch {}
}

export function upsertCanonicalResume(db, candidate, fileBuffer, ext, originalFilename) {
  ensureResumeBankSchema(db);
  const emailNorm = normalizeEmail(candidate.email);
  const phoneNorm = normalizePhone(candidate.phone);
  const sourceDate = candidate.source_date && !Number.isNaN(Date.parse(candidate.source_date))
    ? new Date(candidate.source_date).toISOString().replace(/\.\d{3}Z$/, 'Z')
    : isoNow();
  const incomingMs = Date.parse(sourceDate);

  // Deduplicate across ALL formats using normalized email OR phone
  let existing = null;
  if (emailNorm && phoneNorm) {
    existing = db.prepare(`
      SELECT * FROM resume_bank_items
      WHERE status = 'active' AND (email_normalized = ? OR phone_normalized = ?)
      ORDER BY source_date DESC, id DESC LIMIT 1
    `).get(emailNorm, phoneNorm);
  } else if (emailNorm) {
    existing = db.prepare(`
      SELECT * FROM resume_bank_items
      WHERE status = 'active' AND email_normalized = ?
      ORDER BY source_date DESC, id DESC LIMIT 1
    `).get(emailNorm);
  } else if (phoneNorm) {
    existing = db.prepare(`
      SELECT * FROM resume_bank_items
      WHERE status = 'active' AND phone_normalized = ?
      ORDER BY source_date DESC, id DESC LIMIT 1
    `).get(phoneNorm);
  }

  if (existing) {
    const existingMs = Date.parse(existing.source_date || existing.created_at || '') || 0;
    if (incomingMs < existingMs) {
      // Older duplicate -> skip storing file to prevent duplicate files accumulating
      return { action: 'deduplicated_ignored', id: Number(existing.id), reason: 'older_than_existing' };
    }

    // Newer or same-date duplicate -> replace canonical record & remove old file from disk
    const oldStoredPath = existing.stored_path;
    const storedName = safeFileName(originalFilename || `resume.${ext || 'txt'}`);
    const absPath = path.join(ensureResumeBankDir(), storedName);
    const relPath = path.posix.join('storage', 'resume-bank', storedName);
    if (fileBuffer && fileBuffer.length > 0) {
      fs.writeFileSync(absPath, fileBuffer);
    }

    const skills = Array.isArray(candidate.skills) ? candidate.skills : [];
    const now = isoNow();
    db.prepare(`
      UPDATE resume_bank_items SET
        candidate_name = ?, phone_raw = ?, phone_normalized = ?, email_raw = ?, email_normalized = ?,
        technology = ?, skills_json = ?, skills_text = ?, source = ?, source_ref = ?,
        file_format = ?, original_filename = ?, stored_filename = ?, stored_path = ?, file_size_bytes = ?,
        source_date = ?, parse_method = ?, parse_notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      candidate.name || existing.candidate_name,
      candidate.phone || existing.phone_raw,
      phoneNorm || existing.phone_normalized,
      candidate.email || existing.email_raw,
      emailNorm || existing.email_normalized,
      candidate.technology || existing.technology,
      JSON.stringify(skills),
      skills.join(', '),
      candidate.source || existing.source,
      candidate.source_ref || existing.source_ref,
      ext || existing.file_format,
      originalFilename || existing.original_filename,
      fileBuffer && fileBuffer.length > 0 ? storedName : existing.stored_filename,
      fileBuffer && fileBuffer.length > 0 ? relPath : existing.stored_path,
      fileBuffer && fileBuffer.length > 0 ? fileBuffer.length : existing.file_size_bytes,
      sourceDate,
      candidate.parse_method || 'heuristic',
      candidate.parse_notes || 'Replaced older duplicate (kept latest)',
      now,
      existing.id
    );

    if (fileBuffer && fileBuffer.length > 0 && oldStoredPath && oldStoredPath !== relPath) {
      deleteStoredFileIfExists(oldStoredPath);
    }
    return { action: 'updated', id: Number(existing.id), reason: 'newer_duplicate_replaced' };
  }

  // Brand-new canonical candidate
  const storedName = safeFileName(originalFilename || `resume.${ext || 'txt'}`);
  const absPath = path.join(ensureResumeBankDir(), storedName);
  const relPath = path.posix.join('storage', 'resume-bank', storedName);
  const rawBuf = fileBuffer && fileBuffer.length > 0 ? fileBuffer : Buffer.from('');
  const opt = optimizeFileBufferLossless(rawBuf, ext);
  const buf = opt.buffer;
  fs.writeFileSync(absPath, buf);

  const skills = Array.isArray(candidate.skills) ? candidate.skills : [];
  const mergedNotes = [candidate.parse_notes || '', opt.note].filter(Boolean).join(' · ');
  const now = isoNow();
  const info = db.prepare(`
    INSERT INTO resume_bank_items (
      candidate_name, phone_raw, phone_normalized, email_raw, email_normalized,
      technology, skills_json, skills_text, source, source_ref,
      file_format, original_filename, stored_filename, stored_path, file_size_bytes,
      source_date, parse_method, parse_notes, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(
    candidate.name || 'Unknown Candidate',
    candidate.phone || '',
    phoneNorm,
    candidate.email || '',
    emailNorm,
    candidate.technology || '',
    JSON.stringify(skills),
    skills.join(', '),
    candidate.source || 'gmail',
    candidate.source_ref || '',
    ext || '',
    originalFilename || '',
    storedName,
    relPath,
    buf.length,
    sourceDate,
    candidate.parse_method || 'heuristic',
    mergedNotes,
    now,
    now
  );
  return { action: 'added', id: Number(info.lastInsertRowid) };
}

export async function ingestResumeBuffer(db, buffer, originalFilename, opts = {}) {
  const ext = path.extname(String(originalFilename || '')).toLowerCase().replace(/^\./, '') || 'txt';
  const source = opts.source || 'upload';
  const sourceDate = opts.source_date || isoNow();
  const sourceRef = opts.source_ref || originalFilename;

  if (ext === 'csv') {
    const csvRows = parseCsvBuffer(buffer);
    let added = 0, updated = 0, deduplicated = 0, failed = 0;
    for (const r of csvRows) {
      try {
        const pick = (...keys) => {
          for (const k of keys) {
            for (const col of Object.keys(r)) {
              if (col.includes(k) && r[col]) return String(r[col]).trim();
            }
          }
          return '';
        };
        const name = pick('full name', 'candidate', 'name') || 'Unknown Candidate';
        const phone = pick('phone', 'mobile', 'contact', 'tel');
        const email = pick('email', 'mail');
        const tech = pick('technology', 'tech', 'primary skill', 'domain', 'stack');
        const skillsRaw = pick('skills', 'skill', 'keywords');
        const dateVal = pick('date', 'updated', 'created') || sourceDate;
        const skills = skillsRaw ? skillsRaw.split(/[;,|]/).map((s) => s.trim()).filter(Boolean) : (tech ? [tech] : []);
        const rowBuf = Buffer.from(
          `Name: ${name}\nPhone: ${phone}\nEmail: ${email}\nTechnology: ${tech}\nSkills: ${skills.join(', ')}\nSource: ${sourceRef}\n`,
          'utf8'
        );
        const res = upsertCanonicalResume(db, {
          name,
          phone,
          email,
          technology: tech || skills[0] || '',
          skills,
          source: source === 'gmail' ? 'gmail' : 'csv',
          source_ref: sourceRef,
          source_date: dateVal,
          parse_method: 'csv',
          parse_notes: `Imported from CSV (${originalFilename})`,
        }, rowBuf, 'csv', `${name.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40) || 'candidate'}.txt`);
        if (res.action === 'added') added++;
        else if (res.action === 'updated') updated++;
        else deduplicated++;
      } catch {
        failed++;
      }
    }
    return { scanned: csvRows.length, added, updated, deduplicated, failed };
  }

  const { text, notes } = await extractTextSafe(buffer, ext, originalFilename);
  const fields = await extractResumeFields(db, text, ext, originalFilename, opts.hint_email || '', opts.hint_subject || '');
  // For automated Gmail sync, strictly skip non-resume/non-profile attachments and emails
  if (source === 'gmail' && fields.is_resume === false) {
    return { scanned: 1, added: 0, updated: 0, deduplicated: 0, skipped: 1, failed: 0, reason: fields.skip_reason };
  }
  const res = upsertCanonicalResume(db, {
    ...fields,
    source,
    source_ref: sourceRef,
    source_date: sourceDate,
    parse_notes: [notes, fields.parse_notes].filter(Boolean).join(' · '),
  }, buffer, ext, originalFilename);

  return {
    scanned: 1,
    added: res.action === 'added' ? 1 : 0,
    updated: res.action === 'updated' ? 1 : 0,
    deduplicated: res.action === 'deduplicated_ignored' ? 1 : 0,
    skipped: 0,
    failed: 0,
  };
}

export function applyBackoffOnFailure(db, reason, jobId = null) {
  const row = getResumeBankStateRow(db);
  const minBatch = Math.max(1, Number(row.min_batch_size || 2));
  const curBatch = Math.max(minBatch, Number(row.current_batch_size || 10));
  const nextBatch = Math.max(minBatch, Math.floor(curBatch * 0.5));
  const cooldownUntil = new Date(Date.now() + COOLDOWN_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const now = isoNow();
  const reasonText = String(reason || 'Unexpected worker/hosting failure').slice(0, 500);

  db.prepare(`
    UPDATE resume_bank_state SET
      worker_status = 'cooldown',
      cooldown_until = ?,
      current_batch_size = ?,
      consecutive_failures = consecutive_failures + 1,
      last_error = ?,
      last_error_at = ?,
      last_backoff_reason = ?,
      active_job_id = NULL,
      updated_at = ?
    WHERE id = 1
  `).run(
    cooldownUntil,
    nextBatch,
    reasonText,
    now,
    `Reduced batch size from ${curBatch} to ${nextBatch} (50% backoff, floor ${minBatch}) after failure; paused for 4h cooldown.`,
    now
  );

  if (jobId) {
    db.prepare(`
      UPDATE resume_bank_jobs SET
        status = 'cooldown',
        backoff_applied = 1,
        error_message = ?,
        log_summary = ?,
        finished_at = ?
      WHERE id = ?
    `).run(reasonText, `4h cooldown engaged. Batch size reduced ${curBatch} -> ${nextBatch}.`, now, jobId);
  }
  return { cooldownUntil, previousBatch: curBatch, nextBatch };
}

export function spawnDetachedWorker(triggerType = 'manual') {
  const workerPath = path.join(ROOT_DIR, 'scripts', 'resume-bank-worker.mjs');
  const child = spawn(process.execPath, [workerPath, '--once', `--trigger=${triggerType}`], {
    cwd: ROOT_DIR,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child.pid || null;
}
