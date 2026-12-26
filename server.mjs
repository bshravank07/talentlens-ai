import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ROOT_DIR, getConfig, getDb, encryptSecret, maskSecret,
  hashPassword, verifyPassword, sha256, randomToken, isoNow,
} from './runtime/core.mjs';
import { extractTextFromBuffer, processResumeEdit } from './runtime/docs.mjs';
import {
  resolveProviderKey, getActiveProvider, testProviderConnection,
  parseJobDescription, evaluateResume,
} from './runtime/llm.mjs';
import { getLimitations, validateUploadedBuffer } from './config/limitations.mjs';
import { getTendersDb, handleTendersApi } from './runtime/tenders.mjs';
import { execFile } from 'node:child_process';
import {
  RESUME_BANK_DIR,
  ensureResumeBankSchema,
  ensureResumeBankDir,
  getPublicResumeBankState,
  saveResumeBankCredentials,
  ingestResumeBuffer,
  spawnDetachedWorker,
} from './runtime/resumeBank.mjs';

const PORT = Number(getConfig('PORT', '3080')) || 3080;
const COOKIE_NAME = getConfig('SESSION_COOKIE_NAME', 'talentlens_session');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, payload, status = 200, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        const err = new Error(`Upload payload exceeds maximum batch limit (${Math.round(maxBytes / (1024 * 1024))} MB). Please split into smaller batches.`);
        err.status = 413;
        err.code = 'FILE_TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = (await readRawBody(req, 5 * 1024 * 1024)).toString('utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch {
    const err = new Error('Invalid JSON request payload.');
    err.status = 400;
    throw err;
  }
}

// Pure Node multipart/form-data parser (no npm deps)
async function parseMultipart(req) {
  const contentType = req.headers['content-type'] || '';
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  if (!m) {
    const err = new Error('Expected multipart/form-data upload.');
    err.status = 400;
    throw err;
  }
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const buf = await readRawBody(req);
  const fields = {};
  const files = {};

  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    pos += boundary.length;
    if (buf[pos] === 45 && buf[pos + 1] === 45) break; // '--' end
    if (buf[pos] === 13 && buf[pos + 1] === 10) pos += 2;
    const nextBoundary = buf.indexOf(boundary, pos);
    if (nextBoundary === -1) break;

    let partEnd = nextBoundary;
    if (buf[partEnd - 2] === 13 && buf[partEnd - 1] === 10) partEnd -= 2;
    const headerEnd = buf.indexOf(Buffer.from('\r\n\r\n'), pos);
    if (headerEnd === -1 || headerEnd > partEnd) { pos = nextBoundary; continue; }

    const headerStr = buf.subarray(pos, headerEnd).toString('utf8');
    const bodyBuf = buf.subarray(headerEnd + 4, partEnd);
    const nameMatch = headerStr.match(/name="([^"]+)"/i);
    const fileMatch = headerStr.match(/filename="([^"]*)"/i);
    if (nameMatch) {
      const fieldName = nameMatch[1].replace(/\[\]$/, '');
      if (fileMatch && fileMatch[1] !== '') {
        if (!files[fieldName]) files[fieldName] = [];
        files[fieldName].push({ filename: path.basename(fileMatch[1]), buffer: bodyBuf });
      } else {
        fields[fieldName] = bodyBuf.toString('utf8');
      }
    }
    pos = nextBoundary;
  }
  return { fields, files };
}

function parseCookies(req) {
  const out = {};
  const hdr = req.headers.cookie || '';
  for (const pair of hdr.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > 0) out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return out;
}

function extractToken(req) {
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+([A-Za-z0-9._-]+)$/i);
  if (m) return m[1];
  return parseCookies(req)[COOKIE_NAME] || null;
}

function getCurrentUser(db, req) {
  const token = extractToken(req);
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.full_name, u.email, u.role, u.is_active, u.last_login_at, u.created_at
    FROM user_sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
    LIMIT 1
  `).get(sha256(token), isoNow());
  return row || null;
}

function createSession(db, req, userId) {
  const token = randomToken(32);
  const ttlHours = Math.max(1, Number(getConfig('SESSION_TTL_HOURS', '24')) || 24);
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(isoNow());
  db.prepare('INSERT INTO user_sessions (user_id, token_hash, ip_address, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, sha256(token), req.socket.remoteAddress || '', String(req.headers['user-agent'] || '').slice(0, 255), expiresAt);
  const cookie = `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlHours * 3600}`;
  return { token, cookie };
}

function loadFullResumeInsight(db, resumeId) {
  const row = db.prepare(`
    SELECT r.*, j.company_name AS jd_company_name, j.role_title AS jd_role_title,
           j.top_skills_json AS jd_top_skills_json, j.required_experience_years AS jd_required_experience_years,
           j.required_experience_label AS jd_required_experience_label, j.offered_package AS jd_offered_package,
           j.location AS jd_location, j.domain_context AS jd_domain_context,
           si.overall_verdict, si.executive_summary, si.perspectives_json, si.key_gaps_json,
           si.bonus_skills_json, si.additional_skills_required_json, si.gap_closing_plan_json,
           si.llm_provider_key, si.llm_model_name, si.created_at AS insight_created_at
    FROM resumes r
    JOIN job_descriptions j ON j.id = r.jd_id
    LEFT JOIN screening_insights si ON si.resume_id = r.id
    WHERE r.id = ? LIMIT 1
  `).get(resumeId);
  if (!row) return null;
  const parseJ = (s, fb) => { try { return JSON.parse(s || ''); } catch { return fb; } };
  return {
    resume: {
      id: row.id, jd_id: row.jd_id, uploaded_by: row.uploaded_by,
      original_filename: row.original_filename, candidate_name: row.candidate_name,
      candidate_email: row.candidate_email, candidate_phone: row.candidate_phone,
      candidate_linkedin: row.candidate_linkedin, candidate_experience_years: row.candidate_experience_years,
      candidate_experience_label: row.candidate_experience_label, current_role: row.current_role,
      match_percentage: Number(row.match_percentage || 0), created_at: row.created_at,
    },
    jd: {
      id: row.jd_id, company_name: row.jd_company_name, role_title: row.jd_role_title,
      top_skills: parseJ(row.jd_top_skills_json, []),
      required_experience_years: row.jd_required_experience_years,
      required_experience_label: row.jd_required_experience_label,
      offered_package: row.jd_offered_package, location: row.jd_location,
      domain_context: row.jd_domain_context,
    },
    insights: {
      match_percentage: Number(row.match_percentage || 0),
      overall_verdict: row.overall_verdict || '',
      executive_summary: row.executive_summary || '',
      perspectives: parseJ(row.perspectives_json, {}),
      key_gaps: parseJ(row.key_gaps_json, []),
      bonus_skills: parseJ(row.bonus_skills_json, []),
      additional_skills_required: parseJ(row.additional_skills_required_json, []),
      gap_closing_plan: parseJ(row.gap_closing_plan_json, []),
      llm_provider_key: row.llm_provider_key || '',
      llm_model_name: row.llm_model_name || '',
      created_at: row.insight_created_at || row.created_at,
    },
  };
}

async function handleApi(req, res, urlObj) {
  const db = getDb();
  const method = req.method.toUpperCase();
  const apiPath = urlObj.pathname.replace(/^\/api\/?/, '/') || '/';
  const q = urlObj.searchParams;

  // Public health & limitations config
  if (method === 'GET' && apiPath === '/health') {
    return sendJson(res, {
      ok: true,
      app: getConfig('APP_NAME', 'TalentLens AI'),
      company: getConfig('APP_COMPANY', 'Visual IT Solutions Pvt Ltd'),
      runtime: `node-${process.version}`,
      db_ready: true,
    });
  }

  if (method === 'GET' && apiPath === '/config/limitations') {
    return sendJson(res, {
      ok: true,
      limits: getLimitations(db),
    });
  }

  function ensureTenderTaxonomy() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tender_portals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
        label TEXT NOT NULL,
        short_label TEXT NOT NULL DEFAULT '',
        base_url TEXT NOT NULL DEFAULT '',
        is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS tender_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `);
    const now = isoNow();
    if (Number(db.prepare('SELECT COUNT(*) AS cnt FROM tender_portals').get().cnt || 0) === 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO tender_portals (domain, label, short_label, base_url, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)');
      for (const [domain, label, shortLabel, baseUrl, sortOrder] of [
        ['tender.apeprocurement.gov.in', 'AP eProcurement', 'AP eProc', 'https://tender.apeprocurement.gov.in', 1],
        ['etender.apgenco.gov.in', 'APGENCO eTender', 'APGENCO', 'https://etender.apgenco.gov.in', 2],
        ['tender.telangana.gov.in', 'Telangana Tender', 'TS Tender', 'https://tender.telangana.gov.in', 3],
        ['eprocurement.telangana.gov.in', 'Telangana eProc', 'TS eProc', 'https://eprocurement.telangana.gov.in', 4],
      ]) ins.run(domain, label, shortLabel, baseUrl, sortOrder, now, now);
    }
    if (Number(db.prepare('SELECT COUNT(*) AS cnt FROM tender_categories').get().cnt || 0) === 0) {
      const ins = db.prepare('INSERT OR IGNORE INTO tender_categories (name, description, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)');
      for (const [name, desc, sortOrder] of [
        ['Manpower', 'Manpower supply and outsourcing tenders', 1],
        ['IT Services', 'IT services, support, and managed services', 2],
        ['Software Development', 'Application and software development projects', 3],
        ['Staff Augmentation', 'Technical staffing and resource augmentation', 4],
        ['Facility Management', 'IT & office facility management services', 5],
        ['ERP / Cloud / Networking', 'ERP implementation, cloud, and networking infrastructure', 6],
      ]) ins.run(name, desc, sortOrder, now, now);
    }
  }

  if (method === 'GET' && apiPath === '/config/tender-options') {
    ensureTenderTaxonomy();
    const portals = db.prepare('SELECT id, domain, label, short_label, base_url, sort_order FROM tender_portals WHERE is_enabled = 1 ORDER BY sort_order ASC, label ASC').all();
    const categories = db.prepare('SELECT id, name, description, sort_order FROM tender_categories WHERE is_enabled = 1 ORDER BY sort_order ASC, name ASC').all();
    return sendJson(res, { ok: true, portals, categories });
  }

  // Auth
  if (method === 'POST' && apiPath === '/auth/login') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const portal = String(body.portal || 'user').trim().toLowerCase();
    if (!email || !password) return sendJson(res, { error: 'Email and password are required.' }, 400);

    const user = db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, { error: 'Invalid email or password.' }, 401);
    }
    if (Number(user.is_active) !== 1) {
      return sendJson(res, { error: 'This account has been deactivated. Contact your Visual IT administrator.' }, 403);
    }
    if (portal === 'admin' && user.role !== 'admin') {
      return sendJson(res, { error: 'This account does not have Administrator access. Please use User Login.' }, 403);
    }
    const now = isoNow();
    db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);
    const { token, cookie } = createSession(db, req, user.id);
    return sendJson(res, {
      token,
      user: { id: user.id, full_name: user.full_name, email: user.email, role: user.role, is_active: user.is_active },
    }, 200, { 'Set-Cookie': cookie });
  }

  if (method === 'POST' && apiPath === '/auth/logout') {
    const tok = extractToken(req);
    if (tok) db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(sha256(tok));
    return sendJson(res, { ok: true }, 200, { 'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
  }

  if (method === 'GET' && apiPath === '/auth/me') {
    const user = getCurrentUser(db, req);
    if (!user) return sendJson(res, { error: 'Not authenticated.' }, 401);
    return sendJson(res, { user });
  }

  // ADMIN ENDPOINTS
  if (apiPath.startsWith('/admin/')) {
    const admin = getCurrentUser(db, req);
    if (!admin) return sendJson(res, { error: 'Authentication required. Please log in.' }, 401);
    if (admin.role !== 'admin') return sendJson(res, { error: 'Administrator privileges required for this action.' }, 403);

    // Dashboard
    if (method === 'GET' && apiPath === '/admin/dashboard') {
      const totalJds = db.prepare('SELECT COUNT(*) AS c FROM job_descriptions').get().c;
      const totalResumes = db.prepare('SELECT COUNT(*) AS c FROM resumes').get().c;
      const avgMatch = Number(db.prepare('SELECT COALESCE(ROUND(AVG(match_percentage), 1), 0) AS a FROM resumes').get().a);
      const activeUsers = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_active = 1').get().c;
      const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
      const editedCount = db.prepare('SELECT COUNT(*) AS c FROM edited_resumes').get().c;

      const activeProv = db.prepare('SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1').get();
      let providerSummary = null;
      if (activeProv) {
        const resolved = resolveProviderKey(activeProv);
        providerSummary = {
          id: activeProv.id, provider_key: activeProv.provider_key, display_name: activeProv.display_name,
          model_name: activeProv.model_name, is_enabled: Number(activeProv.is_enabled) === 1,
          has_key: resolved.key !== '', key_source: resolved.source,
          last_test_status: activeProv.last_test_status, last_tested_at: activeProv.last_tested_at,
        };
      }
      const dist = db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN match_percentage >= 80 THEN 1 ELSE 0 END), 0) AS strong_fit,
          COALESCE(SUM(CASE WHEN match_percentage >= 60 AND match_percentage < 80 THEN 1 ELSE 0 END), 0) AS good_fit,
          COALESCE(SUM(CASE WHEN match_percentage >= 40 AND match_percentage < 60 THEN 1 ELSE 0 END), 0) AS moderate_fit,
          COALESCE(SUM(CASE WHEN match_percentage < 40 THEN 1 ELSE 0 END), 0) AS low_fit
        FROM resumes
      `).get();
      const recent = db.prepare(`
        SELECT r.id, r.candidate_name, r.match_percentage, r.candidate_experience_label, r.created_at,
               j.company_name AS jd_company_name, j.role_title AS jd_role_title, si.overall_verdict
        FROM resumes r
        JOIN job_descriptions j ON j.id = r.jd_id
        LEFT JOIN screening_insights si ON si.resume_id = r.id
        ORDER BY r.created_at DESC LIMIT 6
      `).all();
      return sendJson(res, {
        kpis: { total_jds: totalJds, total_resumes: totalResumes, avg_match_pct: avgMatch, active_users: activeUsers, total_users: totalUsers, edited_resumes_count: editedCount },
        active_provider: providerSummary,
        match_distribution: dist,
        recent_screenings: recent,
      });
    }

    // Users CRUD
    if (method === 'GET' && apiPath === '/admin/users') {
      const search = (q.get('search') || '').trim();
      const role = (q.get('role') || '').trim();
      const status = (q.get('status') || '').trim();
      const page = Math.max(1, Number(q.get('page') || 1));
      const perPage = Math.min(100, Math.max(5, Number(q.get('per_page') || 10)));
      const where = [], params = [];
      if (search) { where.push('(full_name LIKE ? OR email LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }
      if (role === 'admin' || role === 'user') { where.push('role = ?'); params.push(role); }
      if (status === 'active' || status === 'inactive') { where.push('is_active = ?'); params.push(status === 'active' ? 1 : 0); }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = db.prepare(`SELECT COUNT(*) AS c FROM users ${wSql}`).get(...params).c;
      const items = db.prepare(`SELECT id, full_name, email, role, is_active, last_login_at, created_at FROM users ${wSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, perPage, (page - 1) * perPage);
      return sendJson(res, { items, total, page, per_page: perPage });
    }

    if (method === 'POST' && apiPath === '/admin/users') {
      const b = await readJsonBody(req);
      const fullName = String(b.full_name || '').trim();
      const email = String(b.email || '').trim().toLowerCase();
      const password = String(b.password || '');
      const role = b.role === 'admin' ? 'admin' : 'user';
      const isActive = b.is_active === undefined ? 1 : (b.is_active ? 1 : 0);
      if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
        return sendJson(res, { error: 'Valid full name, email, and password (minimum 8 characters) are required.' }, 400);
      }
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
        return sendJson(res, { error: 'An account with this email already exists.' }, 409);
      }
      const r = db.prepare('INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?)')
        .run(fullName, email, hashPassword(password), role, isActive);
      return sendJson(res, { id: Number(r.lastInsertRowid), ok: true }, 201);
    }

    let m;
    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/users\/(\d+)$/))) {
      const uid = Number(m[1]);
      const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
      if (!existing) return sendJson(res, { error: 'User not found.' }, 404);
      const b = await readJsonBody(req);
      const fullName = String(b.full_name ?? existing.full_name).trim();
      const email = String(b.email ?? existing.email).trim().toLowerCase();
      const role = ['admin', 'user'].includes(b.role) ? b.role : existing.role;
      const isActive = b.is_active === undefined ? Number(existing.is_active) : (b.is_active ? 1 : 0);
      if (uid === Number(admin.id) && (isActive === 0 || role !== 'admin')) {
        return sendJson(res, { error: 'You cannot deactivate or demote your own currently logged-in Admin account.' }, 400);
      }
      db.prepare('UPDATE users SET full_name = ?, email = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?')
        .run(fullName, email, role, isActive, isoNow(), uid);
      if (isActive === 0) db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(uid);
      return sendJson(res, { ok: true });
    }

    if (method === 'POST' && (m = apiPath.match(/^\/admin\/users\/(\d+)\/reset-password$/))) {
      const uid = Number(m[1]);
      const b = await readJsonBody(req);
      const newPass = String(b.new_password || '');
      if (newPass.length < 8) return sendJson(res, { error: 'New password must be at least 8 characters.' }, 400);
      const r = db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(newPass), isoNow(), uid);
      if (!r.changes) return sendJson(res, { error: 'User not found.' }, 404);
      db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(uid);
      return sendJson(res, { ok: true });
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/users\/(\d+)$/))) {
      const uid = Number(m[1]);
      if (uid === Number(admin.id)) return sendJson(res, { error: 'You cannot delete your own currently logged-in Admin account.' }, 400);
      db.prepare('DELETE FROM users WHERE id = ?').run(uid);
      return sendJson(res, { ok: true });
    }

    // LLM Providers
    if (method === 'GET' && apiPath === '/admin/llm-providers') {
      const rows = db.prepare('SELECT * FROM llm_providers ORDER BY is_active DESC, id ASC').all();
      const items = rows.map((r) => {
        const resolved = resolveProviderKey(r);
        return {
          id: r.id, provider_key: r.provider_key, display_name: r.display_name,
          provider_type: r.provider_type, api_base_url: r.api_base_url, model_name: r.model_name,
          env_key_name: r.env_key_name, has_key: resolved.key !== '', key_source: resolved.source,
          api_key_masked: resolved.masked, is_enabled: Number(r.is_enabled) === 1,
          is_active: Number(r.is_active) === 1, last_tested_at: r.last_tested_at,
          last_test_status: r.last_test_status, last_test_message: r.last_test_message,
          updated_at: r.updated_at,
        };
      });
      return sendJson(res, { items });
    }

    if (method === 'POST' && apiPath === '/admin/llm-providers') {
      const b = await readJsonBody(req);
      const pKey = String(b.provider_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
      const displayName = String(b.display_name || '').trim();
      const pType = String(b.provider_type || 'openai_compatible');
      const baseUrl = String(b.api_base_url || '').trim();
      const modelName = String(b.model_name || '').trim();
      const envKey = String(b.env_key_name || '').trim() || null;
      const rawKey = String(b.api_key || '').trim();
      let isEnabled = b.is_enabled === undefined ? 1 : (b.is_enabled ? 1 : 0);
      const isActive = b.is_active ? 1 : 0;
      if (!pKey || !displayName || !baseUrl || !modelName) {
        return sendJson(res, { error: 'Provider key, display name, base URL, and model name are required.' }, 400);
      }
      if (!['gemini', 'openai', 'anthropic', 'openai_compatible'].includes(pType)) {
        return sendJson(res, { error: 'Invalid provider_type.' }, 400);
      }
      const enc = rawKey ? encryptSecret(rawKey) : null;
      const masked = rawKey ? maskSecret(rawKey) : null;
      if (isActive) { db.exec('UPDATE llm_providers SET is_active = 0'); isEnabled = 1; }
      const r = db.prepare('INSERT INTO llm_providers (provider_key, display_name, provider_type, api_base_url, model_name, env_key_name, api_key_encrypted, api_key_masked, is_enabled, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(pKey, displayName, pType, baseUrl, modelName, envKey, enc, masked, isEnabled, isActive);
      return sendJson(res, { id: Number(r.lastInsertRowid), ok: true }, 201);
    }

    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/llm-providers\/(\d+)$/))) {
      const pid = Number(m[1]);
      const existing = db.prepare('SELECT * FROM llm_providers WHERE id = ?').get(pid);
      if (!existing) return sendJson(res, { error: 'LLM provider not found.' }, 404);
      const b = await readJsonBody(req);
      const displayName = String(b.display_name ?? existing.display_name).trim();
      const pType = ['gemini', 'openai', 'anthropic', 'openai_compatible'].includes(b.provider_type) ? b.provider_type : existing.provider_type;
      const baseUrl = String(b.api_base_url ?? existing.api_base_url).trim();
      const modelName = String(b.model_name ?? existing.model_name).trim();
      const envKey = b.env_key_name !== undefined ? (String(b.env_key_name).trim() || null) : existing.env_key_name;
      let isEnabled = b.is_enabled === undefined ? Number(existing.is_enabled) : (b.is_enabled ? 1 : 0);
      let isActive = b.is_active === undefined ? Number(existing.is_active) : (b.is_active ? 1 : 0);
      let enc = existing.api_key_encrypted;
      let masked = existing.api_key_masked;
      if (b.clear_api_key) { enc = null; masked = null; }
      else if (b.api_key && String(b.api_key).trim() !== '') {
        const rk = String(b.api_key).trim();
        enc = encryptSecret(rk);
        masked = maskSecret(rk);
      }
      if (isActive) { db.exec('UPDATE llm_providers SET is_active = 0'); isEnabled = 1; }
      if (!isEnabled) isActive = 0;
      db.prepare('UPDATE llm_providers SET display_name=?, provider_type=?, api_base_url=?, model_name=?, env_key_name=?, api_key_encrypted=?, api_key_masked=?, is_enabled=?, is_active=?, updated_at=? WHERE id=?')
        .run(displayName, pType, baseUrl, modelName, envKey, enc, masked, isEnabled, isActive, isoNow(), pid);
      return sendJson(res, { ok: true });
    }

    if (method === 'POST' && (m = apiPath.match(/^\/admin\/llm-providers\/(\d+)\/activate$/))) {
      const pid = Number(m[1]);
      if (!db.prepare('SELECT id FROM llm_providers WHERE id = ?').get(pid)) return sendJson(res, { error: 'Provider not found.' }, 404);
      db.exec('UPDATE llm_providers SET is_active = 0');
      db.prepare('UPDATE llm_providers SET is_active = 1, is_enabled = 1, updated_at = ? WHERE id = ?').run(isoNow(), pid);
      return sendJson(res, { ok: true });
    }

    if (method === 'POST' && (m = apiPath.match(/^\/admin\/llm-providers\/(\d+)\/test$/))) {
      const pid = Number(m[1]);
      const provider = db.prepare('SELECT * FROM llm_providers WHERE id = ?').get(pid);
      if (!provider) return sendJson(res, { error: 'Provider not found.' }, 404);
      const b = await readJsonBody(req);
      const overrideKey = b.api_key && String(b.api_key).trim() ? String(b.api_key).trim() : null;
      const now = isoNow();
      try {
        const testRes = await testProviderConnection(provider, overrideKey);
        const msg = `Connected (${testRes.latency_ms} ms) using ${testRes.model}`;
        db.prepare('UPDATE llm_providers SET last_tested_at=?, last_test_status=?, last_test_message=? WHERE id=?').run(now, 'ok', msg, pid);
        return sendJson(res, { ...testRes, message: msg });
      } catch (e) {
        db.prepare('UPDATE llm_providers SET last_tested_at=?, last_test_status=?, last_test_message=? WHERE id=?').run(now, 'error', String(e.message).slice(0, 400), pid);
        return sendJson(res, { ok: false, error: e.message }, e.status || 502);
      }
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/llm-providers\/(\d+)$/))) {
      db.prepare('DELETE FROM llm_providers WHERE id = ?').run(Number(m[1]));
      return sendJson(res, { ok: true });
    }

    // JDs Table
    if (method === 'GET' && apiPath === '/admin/jds') {
      const search = (q.get('search') || '').trim();
      const company = (q.get('company') || '').trim();
      const minExp = q.get('min_exp') || '';
      const page = Math.max(1, Number(q.get('page') || 1));
      const perPage = Math.min(100, Math.max(5, Number(q.get('per_page') || 10)));
      const where = [], params = [];
      if (search) { where.push('(j.company_name LIKE ? OR j.role_title LIKE ? OR j.top_skills_json LIKE ? OR j.offered_package LIKE ?)'); params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`); }
      if (company) { where.push('j.company_name LIKE ?'); params.push(`%${company}%`); }
      if (minExp !== '' && Number.isFinite(Number(minExp))) { where.push('j.required_experience_years >= ?'); params.push(Number(minExp)); }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = db.prepare(`SELECT COUNT(*) AS c FROM job_descriptions j ${wSql}`).get(...params).c;
      const rows = db.prepare(`
        SELECT j.id, j.original_filename, j.company_name, j.role_title, j.top_skills_json,
               j.required_experience_years, j.required_experience_label, j.offered_package,
               j.location, j.employment_type, j.llm_provider_used, j.created_at,
               u.full_name AS uploaded_by_name,
               (SELECT COUNT(*) FROM resumes r WHERE r.jd_id = j.id) AS resume_count
        FROM job_descriptions j
        LEFT JOIN users u ON u.id = j.uploaded_by
        ${wSql} ORDER BY j.created_at DESC LIMIT ? OFFSET ?
      `).all(...params, perPage, (page - 1) * perPage);
      const items = rows.map((r) => {
        let top_skills = []; try { top_skills = JSON.parse(r.top_skills_json || '[]'); } catch {}
        const { top_skills_json, ...rest } = r;
        return { ...rest, top_skills };
      });
      return sendJson(res, { items, total, page, per_page: perPage });
    }

    if (method === 'GET' && (m = apiPath.match(/^\/admin\/jds\/(\d+)$/))) {
      const jd = db.prepare('SELECT * FROM job_descriptions WHERE id = ?').get(Number(m[1]));
      if (!jd) return sendJson(res, { error: 'Job description not found.' }, 404);
      let top_skills = [], parsed = {};
      try { top_skills = JSON.parse(jd.top_skills_json || '[]'); } catch {}
      try { parsed = JSON.parse(jd.parsed_json || '{}'); } catch {}
      return sendJson(res, { jd: { ...jd, top_skills, parsed } });
    }

    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/jds\/(\d+)$/))) {
      const id = Number(m[1]);
      const b = await readJsonBody(req);
      const skills = Array.isArray(b.top_skills)
        ? b.top_skills.map((s) => String(s).trim()).filter(Boolean)
        : String(b.top_skills || '').split(',').map((s) => s.trim()).filter(Boolean);
      const reqExp = b.required_experience_years !== '' && b.required_experience_years !== null && Number.isFinite(Number(b.required_experience_years))
        ? Number(b.required_experience_years) : null;
      db.prepare('UPDATE job_descriptions SET company_name=?, role_title=?, top_skills_json=?, required_experience_years=?, required_experience_label=?, offered_package=?, location=?, employment_type=?, updated_at=? WHERE id=?')
        .run(String(b.company_name || 'Not Specified').trim(), String(b.role_title || 'Untitled Role').trim(), JSON.stringify(skills), reqExp, String(b.required_experience_label || (reqExp !== null ? `${reqExp} years` : 'Not Specified')).trim(), String(b.offered_package || 'Not Specified').trim(), String(b.location || 'Not Specified').trim(), String(b.employment_type || 'Full-Time').trim(), isoNow(), id);
      return sendJson(res, { ok: true });
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/jds\/(\d+)$/))) {
      db.prepare('DELETE FROM job_descriptions WHERE id = ?').run(Number(m[1]));
      return sendJson(res, { ok: true });
    }

    // Resumes & Full Insights Table
    if (method === 'GET' && apiPath === '/admin/resumes') {
      const search = (q.get('search') || '').trim();
      const jdId = q.get('jd_id') || '';
      const minMatch = q.get('min_match') || '';
      const page = Math.max(1, Number(q.get('page') || 1));
      const perPage = Math.min(100, Math.max(5, Number(q.get('per_page') || 10)));
      const where = [], params = [];
      if (search) {
        where.push('(r.candidate_name LIKE ? OR r.candidate_email LIKE ? OR r.candidate_phone LIKE ? OR j.company_name LIKE ? OR j.role_title LIKE ? OR j.top_skills_json LIKE ?)');
        for (let i = 0; i < 6; i++) params.push(`%${search}%`);
      }
      if (jdId !== '' && Number.isFinite(Number(jdId))) { where.push('r.jd_id = ?'); params.push(Number(jdId)); }
      if (minMatch !== '' && Number.isFinite(Number(minMatch))) { where.push('r.match_percentage >= ?'); params.push(Number(minMatch)); }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = db.prepare(`SELECT COUNT(*) AS c FROM resumes r JOIN job_descriptions j ON j.id = r.jd_id ${wSql}`).get(...params).c;
      const rows = db.prepare(`
        SELECT r.id, r.jd_id, r.original_filename, r.candidate_name, r.candidate_email, r.candidate_phone,
               r.candidate_experience_years, r.candidate_experience_label, r.current_role, r.match_percentage, r.created_at,
               j.company_name AS jd_company_name, j.role_title AS jd_role_title, j.top_skills_json AS jd_top_skills_json,
               j.required_experience_years AS jd_required_experience_years, j.required_experience_label AS jd_required_experience_label,
               j.offered_package AS jd_offered_package, si.overall_verdict
        FROM resumes r
        JOIN job_descriptions j ON j.id = r.jd_id
        LEFT JOIN screening_insights si ON si.resume_id = r.id
        ${wSql} ORDER BY r.created_at DESC, r.match_percentage DESC LIMIT ? OFFSET ?
      `).all(...params, perPage, (page - 1) * perPage);
      const items = rows.map((r) => {
        let jd_top_skills = []; try { jd_top_skills = JSON.parse(r.jd_top_skills_json || '[]'); } catch {}
        const { jd_top_skills_json, ...rest } = r;
        return { ...rest, jd_top_skills };
      });
      return sendJson(res, { items, total, page, per_page: perPage });
    }

    if (method === 'GET' && (m = apiPath.match(/^\/admin\/resumes\/(\d+)\/insights$/))) {
      const payload = loadFullResumeInsight(db, Number(m[1]));
      if (!payload) return sendJson(res, { error: 'Resume insight not found.' }, 404);
      return sendJson(res, payload);
    }

    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/resumes\/(\d+)$/))) {
      const id = Number(m[1]);
      const b = await readJsonBody(req);
      const expY = b.candidate_experience_years !== '' && b.candidate_experience_years !== null && Number.isFinite(Number(b.candidate_experience_years))
        ? Number(b.candidate_experience_years) : null;
      const matchPct = Math.max(0, Math.min(100, Number(b.match_percentage || 0)));
      const now = isoNow();
      db.prepare('UPDATE resumes SET candidate_name=?, candidate_email=?, candidate_phone=?, candidate_experience_years=?, candidate_experience_label=?, match_percentage=?, updated_at=? WHERE id=?')
        .run(String(b.candidate_name || 'Unknown Candidate').trim(), String(b.candidate_email || '').trim(), String(b.candidate_phone || '').trim(), expY, String(b.candidate_experience_label || (expY !== null ? `${expY} years` : 'Not Specified')).trim(), matchPct, now, id);
      db.prepare('UPDATE screening_insights SET match_percentage=?, updated_at=? WHERE resume_id=?').run(matchPct, now, id);
      return sendJson(res, { ok: true });
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/resumes\/(\d+)$/))) {
      db.prepare('DELETE FROM resumes WHERE id = ?').run(Number(m[1]));
      return sendJson(res, { ok: true });
    }

    if (method === 'PUT' && apiPath === '/admin/limitations') {
      const b = await readJsonBody(req);
      const allowed = {
        max_screening_batch_size: [1, 50],
        max_edit_batch_size: [1, 50],
        max_file_size_mb: [1, 25],
        max_total_upload_mb: [5, 64],
      };
      const now = isoNow();
      const stmt = db.prepare('INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at');
      for (const [key, [min, max]] of Object.entries(allowed)) {
        if (b[key] !== undefined && Number.isFinite(Number(b[key]))) {
          const clamped = Math.max(min, Math.min(max, Math.round(Number(b[key]))));
          stmt.run(key, String(clamped), now);
        }
      }
      return sendJson(res, { ok: true, limits: getLimitations(db) });
    }

    // ---- Tender Portals Management ----
    if (apiPath === '/admin/tender-portals' || /^\/admin\/tender-portals\/\d+$/.test(apiPath)) {
      ensureTenderTaxonomy();
    }

    if (method === 'GET' && apiPath === '/admin/tender-portals') {
      const items = db.prepare('SELECT * FROM tender_portals ORDER BY sort_order ASC, id ASC').all()
        .map((r) => ({ ...r, id: Number(r.id), is_enabled: Number(r.is_enabled), sort_order: Number(r.sort_order) }));
      return sendJson(res, { items });
    }

    if (method === 'POST' && apiPath === '/admin/tender-portals') {
      const b = await readJsonBody(req);
      const domain = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//i, '').split('/')[0];
      const label = String(b.label || '').trim();
      const shortLabel = String(b.short_label || '').trim() || label;
      const baseUrl = String(b.base_url || '').trim() || (domain ? `https://${domain}` : '');
      const isEnabled = b.is_enabled !== undefined ? (Number(b.is_enabled) ? 1 : 0) : 1;
      const sortOrder = b.sort_order !== undefined && Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : 0;
      if (!domain || !label) return sendJson(res, { error: 'Portal domain and display label are required.' }, 400);
      if (db.prepare('SELECT id FROM tender_portals WHERE domain = ? LIMIT 1').get(domain)) {
        return sendJson(res, { error: 'A portal with this domain already exists.' }, 409);
      }
      const now = isoNow();
      const info = db.prepare('INSERT INTO tender_portals (domain, label, short_label, base_url, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(domain, label, shortLabel, baseUrl, isEnabled, sortOrder, now, now);
      return sendJson(res, { ok: true, id: Number(info.lastInsertRowid) }, 201);
    }

    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/tender-portals\/(\d+)$/))) {
      const id = Number(m[1]);
      const row = db.prepare('SELECT * FROM tender_portals WHERE id = ? LIMIT 1').get(id);
      if (!row) return sendJson(res, { error: 'Tender portal not found.' }, 404);
      const b = await readJsonBody(req);
      const domain = b.domain !== undefined
        ? String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//i, '').split('/')[0]
        : String(row.domain);
      const label = b.label !== undefined ? String(b.label || '').trim() : String(row.label);
      const shortLabel = b.short_label !== undefined ? (String(b.short_label || '').trim() || label) : String(row.short_label);
      const baseUrl = b.base_url !== undefined ? String(b.base_url || '').trim() : String(row.base_url);
      const isEnabled = b.is_enabled !== undefined ? (Number(b.is_enabled) ? 1 : 0) : Number(row.is_enabled);
      const sortOrder = b.sort_order !== undefined && Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : Number(row.sort_order);
      if (!domain || !label) return sendJson(res, { error: 'Portal domain and display label are required.' }, 400);
      if (db.prepare('SELECT id FROM tender_portals WHERE domain = ? AND id != ? LIMIT 1').get(domain, id)) {
        return sendJson(res, { error: 'Another portal already uses this domain.' }, 409);
      }
      db.prepare('UPDATE tender_portals SET domain = ?, label = ?, short_label = ?, base_url = ?, is_enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?')
        .run(domain, label, shortLabel, baseUrl, isEnabled, sortOrder, isoNow(), id);
      return sendJson(res, { ok: true });
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/tender-portals\/(\d+)$/))) {
      db.prepare('DELETE FROM tender_portals WHERE id = ?').run(Number(m[1]));
      return sendJson(res, { ok: true });
    }

    // ---- Tender Categories Management ----
    if (apiPath === '/admin/tender-categories' || /^\/admin\/tender-categories\/\d+$/.test(apiPath)) {
      ensureTenderTaxonomy();
    }

    if (method === 'GET' && apiPath === '/admin/tender-categories') {
      const items = db.prepare('SELECT * FROM tender_categories ORDER BY sort_order ASC, id ASC').all()
        .map((r) => ({ ...r, id: Number(r.id), is_enabled: Number(r.is_enabled), sort_order: Number(r.sort_order) }));
      return sendJson(res, { items });
    }

    if (method === 'POST' && apiPath === '/admin/tender-categories') {
      const b = await readJsonBody(req);
      const name = String(b.name || '').trim();
      const description = String(b.description || '').trim();
      const isEnabled = b.is_enabled !== undefined ? (Number(b.is_enabled) ? 1 : 0) : 1;
      const sortOrder = b.sort_order !== undefined && Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : 0;
      if (!name) return sendJson(res, { error: 'Category name is required.' }, 400);
      if (db.prepare('SELECT id FROM tender_categories WHERE name = ? LIMIT 1').get(name)) {
        return sendJson(res, { error: 'A category with this name already exists.' }, 409);
      }
      const now = isoNow();
      const info = db.prepare('INSERT INTO tender_categories (name, description, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, description, isEnabled, sortOrder, now, now);
      return sendJson(res, { ok: true, id: Number(info.lastInsertRowid) }, 201);
    }

    if (method === 'PUT' && (m = apiPath.match(/^\/admin\/tender-categories\/(\d+)$/))) {
      const id = Number(m[1]);
      const row = db.prepare('SELECT * FROM tender_categories WHERE id = ? LIMIT 1').get(id);
      if (!row) return sendJson(res, { error: 'Tender category not found.' }, 404);
      const b = await readJsonBody(req);
      const name = b.name !== undefined ? String(b.name || '').trim() : String(row.name);
      const description = b.description !== undefined ? String(b.description || '').trim() : String(row.description);
      const isEnabled = b.is_enabled !== undefined ? (Number(b.is_enabled) ? 1 : 0) : Number(row.is_enabled);
      const sortOrder = b.sort_order !== undefined && Number.isFinite(Number(b.sort_order)) ? Number(b.sort_order) : Number(row.sort_order);
      if (!name) return sendJson(res, { error: 'Category name is required.' }, 400);
      if (db.prepare('SELECT id FROM tender_categories WHERE name = ? AND id != ? LIMIT 1').get(name, id)) {
        return sendJson(res, { error: 'Another category already uses this name.' }, 409);
      }
      db.prepare('UPDATE tender_categories SET name = ?, description = ?, is_enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?')
        .run(name, description, isEnabled, sortOrder, isoNow(), id);
      return sendJson(res, { ok: true });
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/admin\/tender-categories\/(\d+)$/))) {
      db.prepare('DELETE FROM tender_categories WHERE id = ?').run(Number(m[1]));
      return sendJson(res, { ok: true });
    }

    return sendJson(res, { error: 'Admin endpoint not found.' }, 404);
  }

  // USER ENDPOINTS
  if (apiPath.startsWith('/user/')) {
    const user = getCurrentUser(db, req);
    if (!user) return sendJson(res, { error: 'Authentication required. Please log in.' }, 401);

    if (method === 'GET' && apiPath === '/user/provider-status') {
      const prov = db.prepare('SELECT * FROM llm_providers WHERE is_active = 1 AND is_enabled = 1 LIMIT 1').get();
      if (!prov) {
        return sendJson(res, { ready: false, provider_name: null, model_name: null, message: 'No active LLM provider is enabled. Ask an Admin to configure an LLM API key.' });
      }
      const resolved = resolveProviderKey(prov);
      return sendJson(res, {
        ready: resolved.key !== '',
        provider_name: prov.display_name,
        model_name: prov.model_name,
        message: resolved.key !== ''
          ? `Active engine: ${prov.display_name} (${prov.model_name})`
          : `Active provider '${prov.display_name}' is missing an API key. Ask an Admin to configure it.`,
      });
    }

    // Resume Screening
    if (method === 'POST' && apiPath === '/user/screen') {
      const limits = getLimitations(db);
      const { files } = await parseMultipart(req);
      const jdFile = files.jd?.[0];
      const resumeFiles = files.resumes || [];
      if (!jdFile) {
        const msg = 'Please upload one Job Description file (.pdf, .docx, or .txt).';
        return sendJson(res, { code: 'MISSING_JD', message: msg, error: msg }, 400);
      }
      if (!resumeFiles.length) {
        const msg = 'Please upload at least one candidate resume (.pdf, .docx, or .txt).';
        return sendJson(res, { code: 'MISSING_RESUMES', message: msg, error: msg }, 400);
      }
      if (resumeFiles.length > limits.max_screening_batch_size) {
        const msg = `Batch limit exceeded: received ${resumeFiles.length} resumes, but the enforced maximum is ${limits.max_screening_batch_size} resumes per batch (recommended ${limits.recommended_batch_min}–${limits.recommended_batch_max} to avoid shared hosting timeouts). Please split into smaller batches.`;
        return sendJson(res, { code: 'BATCH_LIMIT_EXCEEDED', message: msg, error: msg, received: resumeFiles.length, max: limits.max_screening_batch_size }, 422);
      }

      const jdCheck = validateUploadedBuffer(jdFile.filename, jdFile.buffer, limits);
      if (jdCheck) {
        return sendJson(res, { code: jdCheck.code, message: jdCheck.message, error: jdCheck.message }, jdCheck.status);
      }

      let totalBytes = jdFile.buffer.length;
      for (const rf of resumeFiles) {
        const rCheck = validateUploadedBuffer(rf.filename, rf.buffer, limits);
        if (rCheck) {
          return sendJson(res, { code: rCheck.code, message: rCheck.message, error: rCheck.message }, rCheck.status);
        }
        totalBytes += rf.buffer.length;
      }
      if (totalBytes > limits.max_total_upload_bytes) {
        const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
        const msg = `Combined upload size (${totalMb} MB) exceeds the ${limits.max_total_upload_mb} MB batch upload limit. Split into smaller batches.`;
        return sendJson(res, { code: 'FILE_TOO_LARGE', message: msg, error: msg }, 413);
      }

      const provider = getActiveProvider(db);
      const jdExt = path.extname(jdFile.filename).toLowerCase().replace(/^\./, '');

      const jdDir = path.join(ROOT_DIR, 'storage', 'uploads', 'jds');
      fs.mkdirSync(jdDir, { recursive: true });
      const jdStoredName = `${crypto.randomBytes(6).toString('hex')}_${jdFile.filename.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
      fs.writeFileSync(path.join(jdDir, jdStoredName), jdFile.buffer);

      let jdRawText;
      try {
        jdRawText = extractTextFromBuffer(jdFile.buffer, jdExt);
      } catch (e) {
        return sendJson(res, { code: 'EXTRACTION_FAILED', message: e.message, error: e.message }, 422);
      }
      const jdParsed = await parseJobDescription(provider, jdRawText);
      const jdRes = db.prepare(`
        INSERT INTO job_descriptions (uploaded_by, original_filename, stored_path, file_ext, company_name, role_title, top_skills_json, required_experience_years, required_experience_label, offered_package, location, employment_type, domain_context, raw_text, parsed_json, llm_provider_used)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        user.id, jdFile.filename, `storage/uploads/jds/${jdStoredName}`, jdExt,
        jdParsed.company_name, jdParsed.role_title, JSON.stringify(jdParsed.top_skills),
        jdParsed.required_experience_years, jdParsed.required_experience_label, jdParsed.offered_package,
        jdParsed.location, jdParsed.employment_type, jdParsed.domain_context, jdRawText, JSON.stringify(jdParsed), provider.provider_key
      );
      const jdId = Number(jdRes.lastInsertRowid);

      const resDir = path.join(ROOT_DIR, 'storage', 'uploads', 'resumes');
      fs.mkdirSync(resDir, { recursive: true });
      const results = [], errors = [];
      let firstStatus = 502;
      let firstCode = 'LLM_EVALUATION_FAILED';

      for (const rf of resumeFiles) {
        const rExt = path.extname(rf.filename).toLowerCase().replace(/^\./, '');
        const rStored = `${crypto.randomBytes(6).toString('hex')}_${rf.filename.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
        fs.writeFileSync(path.join(resDir, rStored), rf.buffer);

        try {
          const rRawText = extractTextFromBuffer(rf.buffer, rExt);
          const ev = await evaluateResume(provider, jdParsed, jdRawText, rRawText);
          const rInsert = db.prepare(`
            INSERT INTO resumes (jd_id, uploaded_by, original_filename, stored_path, file_ext, candidate_name, candidate_email, candidate_phone, candidate_linkedin, candidate_experience_years, candidate_experience_label, current_role, match_percentage, raw_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            jdId, user.id, rf.filename, `storage/uploads/resumes/${rStored}`, rExt,
            ev.candidate_name, ev.candidate_email, ev.candidate_phone, ev.candidate_linkedin,
            ev.candidate_experience_years, ev.candidate_experience_label, ev.current_role, ev.match_percentage, rRawText
          );
          const resumeId = Number(rInsert.lastInsertRowid);
          db.prepare(`
            INSERT INTO screening_insights (resume_id, jd_id, match_percentage, overall_verdict, executive_summary, perspectives_json, key_gaps_json, bonus_skills_json, additional_skills_required_json, gap_closing_plan_json, llm_provider_key, llm_model_name, raw_llm_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            resumeId, jdId, ev.match_percentage, ev.overall_verdict, ev.executive_summary,
            JSON.stringify(ev.perspectives), JSON.stringify(ev.key_gaps), JSON.stringify(ev.bonus_skills),
            JSON.stringify(ev.additional_skills_required), JSON.stringify(ev.gap_closing_plan),
            provider.provider_key, provider.model_name, JSON.stringify(ev.raw_llm_json)
          );
          results.push({ resume_id: resumeId, filename: rf.filename, ...ev });
        } catch (e) {
          const eCode = e.code || (e.status === 429 ? 'RATE_LIMIT_EXCEEDED' : (e.status === 504 ? 'UPSTREAM_TIMEOUT' : (/extract/i.test(e.message) ? 'EXTRACTION_FAILED' : 'LLM_EVALUATION_FAILED')));
          if (!errors.length) {
            firstStatus = e.status || (eCode === 'EXTRACTION_FAILED' ? 422 : 502);
            firstCode = eCode;
          }
          errors.push({ filename: rf.filename, code: eCode, error: e.message });
        }
      }

      if (!results.length && errors.length) {
        const msg = `All resume evaluations failed: ${errors[0].error}`;
        return sendJson(res, { code: firstCode, message: msg, error: msg, errors }, firstStatus);
      }
      results.sort((a, b) => b.match_percentage - a.match_percentage);
      return sendJson(res, {
        ok: true, jd_id: jdId, jd: jdParsed,
        provider: { name: provider.display_name, model: provider.model_name },
        results, errors,
      });
    }

    if (method === 'GET' && apiPath === '/user/screenings') {
      const items = db.prepare(`
        SELECT r.id, r.jd_id, r.candidate_name, r.candidate_email, r.candidate_phone,
               r.candidate_experience_label, r.match_percentage, r.created_at,
               j.company_name AS jd_company_name, j.role_title AS jd_role_title,
               j.offered_package AS jd_offered_package, j.required_experience_label AS jd_required_experience_label,
               si.overall_verdict
        FROM resumes r
        JOIN job_descriptions j ON j.id = r.jd_id
        LEFT JOIN screening_insights si ON si.resume_id = r.id
        WHERE r.uploaded_by = ? OR ? = 'admin'
        ORDER BY r.created_at DESC LIMIT 50
      `).all(user.id, user.role);
      return sendJson(res, { items });
    }

    let m;
    if (method === 'GET' && (m = apiPath.match(/^\/user\/screenings\/(\d+)\/insights$/))) {
      const payload = loadFullResumeInsight(db, Number(m[1]));
      if (!payload) return sendJson(res, { error: 'Insight not found.' }, 404);
      if (user.role !== 'admin' && Number(payload.resume.uploaded_by) !== Number(user.id)) {
        return sendJson(res, { error: 'Access denied.' }, 403);
      }
      return sendJson(res, payload);
    }

    // Resume Edit
    if (method === 'POST' && apiPath === '/user/resume-edit') {
      const limits = getLimitations(db);
      const { fields, files } = await parseMultipart(req);
      const list = files.resumes || [];
      if (!list.length) {
        const msg = 'Please upload at least one resume file (.pdf, .docx, or .txt).';
        return sendJson(res, { code: 'MISSING_RESUMES', message: msg, error: msg }, 400);
      }
      if (list.length > limits.max_edit_batch_size) {
        const msg = `Batch limit exceeded: received ${list.length} files, but the enforced maximum is ${limits.max_edit_batch_size} resumes per Resume Edit batch. Please split into smaller batches.`;
        return sendJson(res, { code: 'BATCH_LIMIT_EXCEEDED', message: msg, error: msg, received: list.length, max: limits.max_edit_batch_size }, 422);
      }
      let totalBytes = 0;
      for (const f of list) {
        const check = validateUploadedBuffer(f.filename, f.buffer, limits);
        if (check) return sendJson(res, { code: check.code, message: check.message, error: check.message }, check.status);
        totalBytes += f.buffer.length;
      }
      if (totalBytes > limits.max_total_upload_bytes) {
        const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
        const msg = `Combined upload size (${totalMb} MB) exceeds the ${limits.max_total_upload_mb} MB batch limit.`;
        return sendJson(res, { code: 'FILE_TOO_LARGE', message: msg, error: msg }, 413);
      }

      const removePii = fields.remove_personal_details === '1' || fields.remove_personal_details === 'true';
      const addLogo = fields.add_company_logo === '1' || fields.add_company_logo === 'true';
      if (!removePii && !addLogo) {
        const msg = 'Select at least one option: Remove Personal Details and/or Add Visual IT Solutions Logo.';
        return sendJson(res, { code: 'NO_OPTION_SELECTED', message: msg, error: msg }, 400);
      }

      const items = [], errors = [];
      for (const f of list) {
        const ext = path.extname(f.filename).toLowerCase().replace(/^\./, '');
        try {
          const out = processResumeEdit(f.buffer, f.filename, ext, removePii, addLogo);
          const ins = db.prepare(`
            INSERT INTO edited_resumes (user_id, original_filename, output_filename, stored_path, output_ext, file_size_bytes, remove_personal_details, add_company_logo, detected_first_name, redaction_summary_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            user.id, f.filename, out.output_filename, out.stored_path, out.output_ext,
            out.file_size_bytes, removePii ? 1 : 0, addLogo ? 1 : 0,
            out.detected_first_name, JSON.stringify(out.redaction_summary)
          );
          items.push({
            id: Number(ins.lastInsertRowid),
            original_filename: f.filename,
            output_filename: out.output_filename,
            output_ext: out.output_ext,
            file_size_bytes: out.file_size_bytes,
            remove_personal_details: removePii,
            add_company_logo: addLogo,
            detected_first_name: out.detected_first_name,
            redaction_summary: out.redaction_summary,
          });
        } catch (e) {
          errors.push({ filename: f.filename, code: 'EXTRACTION_FAILED', error: e.message });
        }
      }
      if (!items.length && errors.length) {
        return sendJson(res, { code: 'EXTRACTION_FAILED', message: errors[0].error, error: errors[0].error, errors }, 422);
      }
      return sendJson(res, { ok: true, items, errors });
    }

    if (method === 'GET' && apiPath === '/user/edited-resumes') {
      const rows = db.prepare(`
        SELECT id, original_filename, output_filename, output_ext, file_size_bytes,
               remove_personal_details, add_company_logo, detected_first_name, redaction_summary_json, created_at
        FROM edited_resumes WHERE user_id = ? OR ? = 'admin' ORDER BY created_at DESC LIMIT 100
      `).all(user.id, user.role);
      const items = rows.map((r) => {
        let redaction_summary = {}; try { redaction_summary = JSON.parse(r.redaction_summary_json || '{}'); } catch {}
        return {
          id: r.id, original_filename: r.original_filename, output_filename: r.output_filename,
          output_ext: r.output_ext, file_size_bytes: r.file_size_bytes,
          remove_personal_details: Number(r.remove_personal_details) === 1,
          add_company_logo: Number(r.add_company_logo) === 1,
          detected_first_name: r.detected_first_name, redaction_summary, created_at: r.created_at,
        };
      });
      return sendJson(res, { items });
    }

    if (method === 'GET' && (m = apiPath.match(/^\/user\/edited-resumes\/(\d+)\/download$/))) {
      const rec = db.prepare('SELECT * FROM edited_resumes WHERE id = ?').get(Number(m[1]));
      if (!rec) return sendJson(res, { error: 'Edited resume not found.' }, 404);
      if (user.role !== 'admin' && Number(rec.user_id) !== Number(user.id)) return sendJson(res, { error: 'Access denied.' }, 403);
      const abs = path.join(ROOT_DIR, rec.stored_path);
      if (!fs.existsSync(abs)) return sendJson(res, { error: 'Processed file is missing on server storage.' }, 404);
      const mime = rec.output_ext === 'docx'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : (rec.output_ext === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8');
      const data = fs.readFileSync(abs);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': `attachment; filename="${String(rec.output_filename).replace(/"/g, '')}"`,
        'Content-Length': data.length,
        'Cache-Control': 'private, no-store',
      });
      return res.end(data);
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/user\/edited-resumes\/(\d+)$/))) {
      const rec = db.prepare('SELECT * FROM edited_resumes WHERE id = ?').get(Number(m[1]));
      if (rec && (user.role === 'admin' || Number(rec.user_id) === Number(user.id))) {
        const abs = path.join(ROOT_DIR, rec.stored_path);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
        db.prepare('DELETE FROM edited_resumes WHERE id = ?').run(rec.id);
      }
      return sendJson(res, { ok: true });
    }

    // ---- Resume Bank Endpoints ----
    if (apiPath.startsWith('/user/resume-bank')) {
      ensureResumeBankSchema(db);
    }

    if (method === 'GET' && apiPath === '/user/resume-bank/state') {
      return sendJson(res, getPublicResumeBankState(db));
    }

    if (method === 'PUT' && apiPath === '/user/resume-bank/credentials') {
      const b = await readJsonBody(req);
      const state = saveResumeBankCredentials(db, b);
      return sendJson(res, { ok: true, state });
    }

    if (method === 'POST' && apiPath === '/user/resume-bank/test') {
      const workerScript = path.join(ROOT_DIR, 'scripts', 'resume-bank-worker.mjs');
      const result = await new Promise((resolve) => {
        execFile(process.execPath, [workerScript, '--test-imap'], { cwd: ROOT_DIR, timeout: 20000 }, (err, stdout, stderr) => {
          const out = String(stdout || '').trim();
          try {
            const parsed = out ? JSON.parse(out.split('\n').pop()) : null;
            if (parsed) return resolve({ status: parsed.ok ? 200 : 400, data: parsed });
          } catch {}
          resolve({ status: 400, data: { ok: false, error: err?.message || stderr || 'IMAP connection test failed.' } });
        });
      });
      return sendJson(res, result.data, result.status);
    }

    if (method === 'POST' && apiPath === '/user/resume-bank/sync') {
      const pub = getPublicResumeBankState(db);
      if (pub.is_paused) {
        return sendJson(res, { ok: false, error: 'Resume Bank worker is paused. Click Resume before syncing.' }, 409);
      }
      if (pub.in_cooldown) {
        return sendJson(res, {
          ok: false,
          error: `Queue is in 4-hour cooldown until ${pub.cooldown_until}. Last error: ${pub.last_error || 'Hosting/network failure'}.`,
          state: pub,
        }, 429);
      }
      if (!pub.gmail_username || !pub.has_password) {
        return sendJson(res, { ok: false, error: 'Please save your Gmail username and App Password first.' }, 400);
      }
      const pid = spawnDetachedWorker('manual');
      return sendJson(res, { ok: true, started: true, pid, message: 'Detached background worker started. You may close the browser safely.' });
    }

    if (method === 'POST' && apiPath === '/user/resume-bank/pause') {
      const b = await readJsonBody(req);
      const pause = b.is_paused !== undefined ? (b.is_paused ? 1 : 0) : 1;
      const clearCooldown = Boolean(b.clear_cooldown);
      const now = isoNow();
      if (clearCooldown) {
        db.prepare('UPDATE resume_bank_state SET is_paused = ?, worker_status = ?, cooldown_until = NULL, updated_at = ? WHERE id = 1')
          .run(pause, pause ? 'paused' : 'idle', now);
      } else {
        db.prepare('UPDATE resume_bank_state SET is_paused = ?, worker_status = CASE WHEN cooldown_until IS NOT NULL THEN worker_status ELSE ? END, updated_at = ? WHERE id = 1')
          .run(pause, pause ? 'paused' : 'idle', now);
      }
      return sendJson(res, { ok: true, state: getPublicResumeBankState(db) });
    }

    if (method === 'GET' && apiPath === '/user/resume-bank/resumes') {
      const search = String(q.get('search') || '').trim();
      const technology = String(q.get('technology') || '').trim();
      const source = String(q.get('source') || '').trim();
      const fileFormat = String(q.get('file_format') || '').trim().toLowerCase();
      const showArchived = q.get('include_archived') === '1';
      const sortBy = String(q.get('sort_by') || 'date');
      const sortDir = String(q.get('sort_dir') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const page = Math.max(1, Number(q.get('page') || 1));
      const perPage = Math.max(1, Math.min(100, Number(q.get('per_page') || 15)));

      const sortMap = {
        date: 'source_date',
        name: 'LOWER(candidate_name)',
        phone: 'phone_normalized',
        email: 'LOWER(email_raw)',
        technology: 'LOWER(technology)',
        skill: 'LOWER(skills_text)',
        source: 'LOWER(source)',
      };
      const orderCol = sortMap[sortBy] || 'source_date';

      const where = [];
      const params = [];
      if (!showArchived) where.push("status = 'active'");
      if (search) {
        const t = `%${search}%`;
        where.push('(candidate_name LIKE ? OR phone_raw LIKE ? OR email_raw LIKE ? OR technology LIKE ? OR skills_text LIKE ? OR source_ref LIKE ? OR original_filename LIKE ?)');
        params.push(t, t, t, t, t, t, t);
      }
      if (technology && technology !== 'all') { where.push('LOWER(technology) = LOWER(?)'); params.push(technology); }
      if (source && source !== 'all') { where.push('LOWER(source) = LOWER(?)'); params.push(source); }
      if (fileFormat && fileFormat !== 'all') { where.push('LOWER(file_format) = ?'); params.push(fileFormat); }

      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM resume_bank_items ${wSql}`).get(...params).cnt || 0);
      const rows = db.prepare(`
        SELECT id, candidate_name, phone_raw, phone_normalized, email_raw, email_normalized,
               technology, skills_json, skills_text, source, source_ref, file_format,
               original_filename, file_size_bytes, source_date, parse_method, parse_notes, status, created_at, updated_at
        FROM resume_bank_items ${wSql}
        ORDER BY ${orderCol} ${sortDir}, id DESC
        LIMIT ? OFFSET ?
      `).all(...params, perPage, (page - 1) * perPage).map((r) => {
        let skills = [];
        try { skills = JSON.parse(r.skills_json || '[]'); } catch {}
        return { ...r, skills };
      });
      const techs = db.prepare("SELECT DISTINCT technology FROM resume_bank_items WHERE status = 'active' AND technology != '' ORDER BY LOWER(technology) ASC").all().map((x) => x.technology);
      return sendJson(res, { items: rows, total, page, per_page: perPage, technologies: techs });
    }

    if (method === 'POST' && apiPath === '/user/resume-bank/upload') {
      const form = await parseMultipartForm(req);
      const files = form.files.filter((f) => f && f.buffer && f.buffer.length > 0);
      if (files.length === 0) return sendJson(res, { error: 'Please select at least one PDF, Word (.doc/.docx), CSV, or TXT file.' }, 400);

      let scanned = 0, added = 0, updated = 0, deduplicated = 0, failed = 0;
      const errors = [];
      for (const f of files) {
        const ext = path.extname(String(f.originalname || '')).toLowerCase().replace(/^\./, '');
        if (!['pdf', 'doc', 'docx', 'csv', 'txt'].includes(ext)) {
          failed++;
          errors.push(`${f.originalname}: unsupported format (.${ext})`);
          continue;
        }
        try {
          const r = await ingestResumeBuffer(db, f.buffer, f.originalname, {
            source: ext === 'csv' ? 'csv' : 'upload',
            source_ref: `Manual upload: ${f.originalname}`,
            source_date: isoNow(),
          });
          scanned += r.scanned;
          added += r.added;
          updated += r.updated;
          deduplicated += r.deduplicated;
          failed += r.failed;
        } catch (err) {
          failed++;
          errors.push(`${f.originalname}: ${err.message}`);
        }
      }
      const now = isoNow();
      db.prepare(`
        INSERT INTO resume_bank_jobs (trigger_type, status, batch_size_used, items_scanned, items_added, items_updated, items_deduplicated, items_failed, log_summary, started_at, finished_at)
        VALUES ('upload', 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(files.length, scanned, added, updated, deduplicated, failed, `Uploaded ${files.length} file(s): +${added} added, ${updated} replaced, ${deduplicated} older duplicates skipped.`, now, now);
      return sendJson(res, { ok: true, scanned, added, updated, deduplicated, failed, errors });
    }

    if (method === 'GET' && (m = apiPath.match(/^\/user\/resume-bank\/resumes\/(\d+)\/download$/))) {
      const rec = db.prepare('SELECT * FROM resume_bank_items WHERE id = ? LIMIT 1').get(Number(m[1]));
      if (!rec) return sendJson(res, { error: 'Resume not found.' }, 404);
      const absPath = path.isAbsolute(rec.stored_path) ? rec.stored_path : path.join(ROOT_DIR, rec.stored_path || '');
      if (!absPath.startsWith(RESUME_BANK_DIR) || !fs.existsSync(absPath)) {
        return sendJson(res, { error: 'Stored resume file is missing on server.' }, 404);
      }
      const ext = String(rec.file_format || path.extname(rec.original_filename || '').slice(1)).toLowerCase();
      const mime = ext === 'pdf' ? 'application/pdf'
        : (ext === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : (ext === 'doc' ? 'application/msword'
            : (ext === 'csv' ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8')));
      const safeDownload = String(rec.original_filename || rec.stored_filename || `resume.${ext || 'txt'}`).replace(/"/g, '');
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': `attachment; filename="${safeDownload}"`,
        'Cache-Control': 'private, no-store',
      });
      fs.createReadStream(absPath).pipe(res);
      return;
    }

    if (method === 'DELETE' && (m = apiPath.match(/^\/user\/resume-bank\/resumes\/(\d+)$/))) {
      const rec = db.prepare('SELECT * FROM resume_bank_items WHERE id = ? LIMIT 1').get(Number(m[1]));
      if (rec) {
        const absPath = path.isAbsolute(rec.stored_path) ? rec.stored_path : path.join(ROOT_DIR, rec.stored_path || '');
        if (absPath.startsWith(RESUME_BANK_DIR) && fs.existsSync(absPath)) {
          try { fs.unlinkSync(absPath); } catch {}
        }
        db.prepare('DELETE FROM resume_bank_items WHERE id = ?').run(Number(rec.id));
      }
      return sendJson(res, { ok: true });
    }

    return sendJson(res, { error: 'User endpoint not found.' }, 404);
  }

  return sendJson(res, { error: 'API endpoint not found.' }, 404);
}

// Block access to sensitive paths in static serving
function isBlockedPath(urlPath) {
  const norm = urlPath.toLowerCase();
  return norm.startsWith('/storage') || norm.startsWith('/database') || norm.startsWith('/runtime')
    || norm.startsWith('/api/src')
    || norm === '/tenders/app' || norm.startsWith('/tenders/app/')
    || norm === '/tenders/data' || norm.startsWith('/tenders/data/')
    || norm === '/tenders/cron' || norm.startsWith('/tenders/cron/')
    || norm.includes('/.env') || norm.includes('/.htaccess') || norm.includes('/.git')
    || norm.endsWith('.php') || norm.endsWith('.sqlite') || norm.endsWith('.sqlite-wal') || norm.endsWith('.sqlite-shm')
    || norm.endsWith('.db') || norm.endsWith('.db-wal') || norm.endsWith('.db-shm') || norm.endsWith('.lock')
    || norm.endsWith('.sql') || norm.endsWith('.mjs');
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname === '/tenders') {
      res.writeHead(301, { Location: `/tenders/${urlObj.search || ''}` });
      res.end();
      return;
    }
    if (urlObj.pathname.startsWith('/tenders/api/') || urlObj.pathname === '/tenders/api') {
      await handleTendersApi(req, res, urlObj);
      return;
    }
    if (urlObj.pathname.startsWith('/api/') || urlObj.pathname === '/api') {
      await handleApi(req, res, urlObj);
      return;
    }

    if (isBlockedPath(urlObj.pathname)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    let reqPath = decodeURIComponent(urlObj.pathname);
    if (reqPath === '/') reqPath = '/index.html';
    else if (reqPath === '/tenders/') reqPath = '/tenders/index.html';

    let filePath = path.join(ROOT_DIR, reqPath);
    if (!filePath.startsWith(ROOT_DIR)) {
      res.writeHead(403); return res.end('Forbidden');
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA route fallback
      filePath = reqPath.startsWith('/tenders/')
        ? path.join(ROOT_DIR, 'tenders', 'index.html')
        : path.join(ROOT_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    const status = err?.status || 500;
    const msg = err?.message || 'Internal server error.';
    const code = err?.code || (status === 429 ? 'RATE_LIMIT_EXCEEDED' : (status === 504 ? 'UPSTREAM_TIMEOUT' : (status === 413 ? 'FILE_TOO_LARGE' : (status === 422 && /api key/i.test(msg) ? 'LLM_NOT_CONFIGURED' : 'SERVER_ERROR'))));
    sendJson(res, { code, message: msg, error: msg }, status);
  }
});

getDb(); // Initialize TalentLens schema & seed on boot
getTendersDb(); // Initialize isolated Tenders DB on boot
server.listen(PORT, '127.0.0.1', () => {
  console.log(`TalentLens AI (Visual IT Solutions Pvt Ltd) running at http://127.0.0.1:${PORT}`);
});
