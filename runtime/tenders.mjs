import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ROOT_DIR, getConfig, getDb } from './core.mjs';
import { getActiveProvider, generateJson } from './llm.mjs';

const TENDERS_DIR = path.join(ROOT_DIR, 'tenders');
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const PORTALS = [
  {
    id: 'tender.apeprocurement.gov.in',
    name: 'AP eProcurement',
    baseUrl: 'https://tender.apeprocurement.gov.in',
    defaultDepartment: 'Government of Andhra Pradesh',
    defaultOrganization: 'Andhra Pradesh eProcurement Portal (APTS)',
    type: 'vupadhi',
  },
  {
    id: 'etender.apgenco.gov.in',
    name: 'APGENCO eTender',
    baseUrl: 'https://etender.apgenco.gov.in',
    publicNoticesUrl: 'https://www.apgenco.gov.in/Main/page/3/2',
    defaultDepartment: 'APGENCO Procurement Wing',
    defaultOrganization: 'Andhra Pradesh Power Generation Corporation Ltd (APGENCO)',
    type: 'apgenco',
  },
  {
    id: 'tender.telangana.gov.in',
    name: 'Telangana Tender Portal',
    baseUrl: 'https://tender.telangana.gov.in',
    defaultDepartment: 'Government of Telangana',
    defaultOrganization: 'Telangana State eProcurement Portal (TSTS)',
    type: 'vupadhi',
  },
  {
    id: 'eprocurement.telangana.gov.in',
    name: 'Telangana eProcurement',
    baseUrl: 'https://eprocurement.telangana.gov.in',
    defaultDepartment: 'Government of Telangana',
    defaultOrganization: 'Telangana eProcurement Portal',
    type: 'ts_gateway',
  },
];

function parseEnvFile(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    vars[k] = v;
  }
  return vars;
}

function parseBool(value, defaultVal) {
  if (value === undefined || value === null || value === '') return defaultVal;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function parseIntSafe(value, defaultVal) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : defaultVal;
}

/**
 * Resolves the active LLM provider directly from refrly.com / TalentLens AI
 * (DB encrypted key -> refrly root .env -> optional tenders/.env -> deterministic fallback).
 * Never mutates TalentLens AI config or exposes raw API keys.
 */
export function resolveSharedLlmConfig(tendersEnv = {}) {
  const maxItemsPerRun = Math.max(1, parseIntSafe(
    tendersEnv.LLM_MAX_ITEMS_PER_RUN || getConfig('LLM_MAX_ITEMS_PER_RUN', '40'),
    40
  ));

  // 1. Primary: TalentLens AI active provider via runtime/llm.mjs (exact same DB + AES-256-GCM + .env fallback)
  try {
    const provider = getActiveProvider(getDb());
    if (provider && provider._resolved_key) {
      return {
        enabled: true,
        source: `talentlens_${provider._key_source || 'db'}`,
        providerKey: provider.provider_key,
        displayName: provider.display_name,
        providerType: provider.provider_type,
        baseUrl: String(provider.api_base_url || '').replace(/\/+$/, ''),
        model: String(provider.model_name || ''),
        maxItemsPerRun,
        provider,
      };
    }
  } catch {
    // Active provider not configured in TalentLens DB yet; try root .env fallback
  }

  // 2. Fallback: refrly.com root .env variables
  const preferred = getConfig('LLM_PROVIDER', 'gemini').trim().toLowerCase();
  const candidates = {
    gemini: {
      provider_key: 'gemini',
      display_name: 'Google Gemini',
      provider_type: 'gemini',
      api_base_url: 'https://generativelanguage.googleapis.com/v1beta',
      model_name: getConfig('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
      _resolved_key: getConfig('GEMINI_API_KEY', '').trim(),
    },
    openai: {
      provider_key: 'openai',
      display_name: 'OpenAI',
      provider_type: 'openai',
      api_base_url: 'https://api.openai.com/v1',
      model_name: getConfig('OPENAI_MODEL', 'gpt-4o-mini'),
      _resolved_key: getConfig('OPENAI_API_KEY', '').trim(),
    },
    anthropic: {
      provider_key: 'anthropic',
      display_name: 'Anthropic Claude',
      provider_type: 'anthropic',
      api_base_url: 'https://api.anthropic.com/v1',
      model_name: getConfig('ANTHROPIC_MODEL', 'claude-3-5-sonnet-latest'),
      _resolved_key: getConfig('ANTHROPIC_API_KEY', '').trim(),
    },
  };
  for (const key of [...new Set([preferred, 'gemini', 'openai', 'anthropic'])]) {
    const p = candidates[key];
    if (p && p._resolved_key) {
      return {
        enabled: true,
        source: 'refrly_env',
        providerKey: p.provider_key,
        displayName: p.display_name,
        providerType: p.provider_type,
        baseUrl: p.api_base_url,
        model: p.model_name,
        maxItemsPerRun,
        provider: p,
      };
    }
  }

  // 3. Optional Tenders-local .env fallback
  const localKey = String(tendersEnv.LLM_API_KEY || process.env.LLM_API_KEY || '').trim();
  if (localKey) {
    const baseUrl = String(tendersEnv.LLM_BASE_URL || process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const model = String(tendersEnv.LLM_MODEL || process.env.LLM_MODEL || 'gpt-4o-mini').trim();
    const providerType = baseUrl.includes('generativelanguage.googleapis.com') ? 'gemini' : 'openai_compatible';
    const p = {
      provider_key: providerType,
      display_name: providerType === 'gemini' ? 'Google Gemini' : 'Custom OpenAI-Compatible',
      provider_type: providerType,
      api_base_url: baseUrl,
      model_name: model,
      _resolved_key: localKey,
    };
    return {
      enabled: true,
      source: 'tenders_env',
      providerKey: p.provider_key,
      displayName: p.display_name,
      providerType: p.provider_type,
      baseUrl,
      model,
      maxItemsPerRun,
      provider: p,
    };
  }

  return {
    enabled: false,
    source: 'deterministic',
    providerKey: 'deterministic',
    displayName: 'Deterministic Rules',
    providerType: 'deterministic',
    baseUrl: '',
    model: '',
    maxItemsPerRun,
    provider: null,
  };
}

export function getTendersConfig() {
  const tendersEnv = parseEnvFile(path.join(TENDERS_DIR, '.env'));
  const get = (key, fallback = '') => {
    if (tendersEnv[key] && tendersEnv[key] !== '') return tendersEnv[key];
    return getConfig(key, fallback);
  };

  // Isolate tenders.db strictly from TalentLens AI's DB_PATH
  const rawDbPath =
    tendersEnv.TENDERS_DB_PATH ||
    getConfig('TENDERS_DB_PATH', '') ||
    tendersEnv.DB_PATH ||
    './data/tenders.db';
  const dbPath = path.isAbsolute(rawDbPath) ? rawDbPath : path.resolve(TENDERS_DIR, rawDbPath);

  return {
    rootDir: TENDERS_DIR,
    timezone: get('TENDERS_CRON_TIMEZONE', get('CRON_TIMEZONE', get('TZ', 'Asia/Kolkata'))),
    cronSchedule: get('CRON_SCHEDULE', '0 10,14,18 * * *'),
    autoSeedSampleData: false,
    dbPath,
    syncApiToken: get('SYNC_API_TOKEN', '').trim(),
    crawler: {
      rateLimitMs: Math.max(300, parseIntSafe(get('CRAWL_RATE_LIMIT_MS', '900'), 900)),
      timeoutMs: Math.max(15000, parseIntSafe(get('CRAWL_TIMEOUT_MS', '35000'), 35000)),
      maxPagesPerPortal: Math.max(1, Math.min(10, parseIntSafe(get('CRAWL_MAX_PAGES_PER_PORTAL', '5'), 5))),
      allowInsecureGovTls: parseBool(get('ALLOW_INSECURE_GOV_TLS', 'false'), false),
    },
    llm: resolveSharedLlmConfig(tendersEnv),
  };
}

// -----------------------------------------------------------------------------
// SQLite Repository (tenders/data/tenders.db — completely isolated from refrly DB)
// -----------------------------------------------------------------------------
let tendersDb = null;

export function getTendersDb(dbPathOverride = null) {
  if (tendersDb && !dbPathOverride) return tendersDb;
  const dbPath = dbPathOverride || getTendersConfig().dbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  runMigrations(db);
  if (!dbPathOverride) tendersDb = db;
  return db;
}

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version)));
  if (!applied.has(1)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tenders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedup_key TEXT NOT NULL UNIQUE,
        source_portal TEXT NOT NULL,
        source_url TEXT NOT NULL,
        tender_id TEXT,
        reference_no TEXT,
        published_date TEXT,
        closing_date TEXT,
        opening_date TEXT,
        department TEXT,
        organization TEXT,
        title TEXT NOT NULL,
        description TEXT,
        ai_summary TEXT,
        primary_category TEXT,
        category_tags TEXT NOT NULL DEFAULT '[]',
        estimated_value REAL,
        currency TEXT NOT NULL DEFAULT 'INR',
        emd_amount REAL,
        document_fee REAL,
        location TEXT,
        tender_type TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        relevance_score INTEGER NOT NULL DEFAULT 0,
        is_sample INTEGER NOT NULL DEFAULT 0,
        raw_payload_json TEXT,
        scraped_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tenders_default_sort ON tenders (published_date DESC, scraped_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_tenders_source_portal ON tenders (source_portal);
      CREATE INDEX IF NOT EXISTS idx_tenders_primary_category ON tenders (primary_category);
      CREATE INDEX IF NOT EXISTS idx_tenders_status ON tenders (status);
      CREATE INDEX IF NOT EXISTS idx_tenders_closing_date ON tenders (closing_date);
      CREATE INDEX IF NOT EXISTS idx_tenders_estimated_value ON tenders (estimated_value);
      CREATE INDEX IF NOT EXISTS idx_tenders_is_sample ON tenders (is_sample);

      CREATE TABLE IF NOT EXISTS crawl_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger_type TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        tenders_found INTEGER NOT NULL DEFAULT 0,
        tenders_relevant INTEGER NOT NULL DEFAULT 0,
        tenders_added INTEGER NOT NULL DEFAULT 0,
        tenders_updated INTEGER NOT NULL DEFAULT 0,
        portal_results_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_crawl_runs_started_at ON crawl_runs (started_at DESC, id DESC);
    `);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)')
      .run('001_initial_schema', new Date().toISOString());
  }
}

export function computeDedupKey(tender) {
  const portal = String(tender.source_portal || 'unknown').trim().toLowerCase();
  const cleanId = String(tender.tender_id || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (cleanId && cleanId.length >= 3 && cleanId !== 'n/a' && cleanId !== '-') {
    return `${portal}::id::${cleanId}`;
  }
  const fallback = [
    portal,
    String(tender.reference_no || '').trim().toLowerCase(),
    String(tender.title || '').trim().replace(/\s+/g, ' ').toLowerCase(),
    String(tender.department || '').trim().toLowerCase(),
    String(tender.closing_date || '').trim().slice(0, 10),
  ].join('|');
  return `${portal}::hash::${crypto.createHash('sha256').update(fallback).digest('hex').slice(0, 24)}`;
}

function hydrateTender(row) {
  if (!row) return null;
  let tags = [];
  let raw = null;
  try { tags = JSON.parse(row.category_tags || '[]'); } catch {}
  try { raw = JSON.parse(row.raw_payload_json || 'null'); } catch {}
  return {
    ...row,
    id: Number(row.id),
    estimated_value: row.estimated_value !== null && row.estimated_value !== undefined ? Number(row.estimated_value) : null,
    emd_amount: row.emd_amount !== null && row.emd_amount !== undefined ? Number(row.emd_amount) : null,
    document_fee: row.document_fee !== null && row.document_fee !== undefined ? Number(row.document_fee) : null,
    relevance_score: Number(row.relevance_score || 0),
    is_sample: Boolean(row.is_sample),
    category_tags: Array.isArray(tags) ? tags : [],
    raw_payload: raw,
  };
}

function hydrateCrawlRun(row) {
  if (!row) return null;
  let portalResults = [];
  try { portalResults = JSON.parse(row.portal_results_json || '[]'); } catch {}
  return {
    ...row,
    id: Number(row.id),
    tenders_found: Number(row.tenders_found || 0),
    tenders_relevant: Number(row.tenders_relevant || 0),
    tenders_added: Number(row.tenders_added || 0),
    tenders_updated: Number(row.tenders_updated || 0),
    portal_results: Array.isArray(portalResults) ? portalResults : [],
  };
}

function buildWhere(filters = {}) {
  const clauses = ['is_sample = 0'];
  const params = [];

  const search = String(filters.search || '').trim();
  if (search) {
    const term = `%${search}%`;
    clauses.push('(tender_id LIKE ? OR reference_no LIKE ? OR department LIKE ? OR organization LIKE ? OR title LIKE ? OR description LIKE ? OR ai_summary LIKE ? OR category_tags LIKE ? OR location LIKE ?)');
    for (let i = 0; i < 9; i++) params.push(term);
  }

  const portal = String(filters.portal || '');
  if (portal && portal !== 'all') {
    clauses.push('source_portal = ?');
    params.push(portal);
  }

  const category = String(filters.category || '');
  if (category && category !== 'all') {
    clauses.push('(primary_category = ? OR category_tags LIKE ?)');
    params.push(category, `%${category}%`);
  }

  const status = String(filters.status || '');
  if (status && status !== 'all') {
    clauses.push('status = ?');
    params.push(status);
  }

  const dateFrom = String(filters.dateFrom || '').trim();
  if (dateFrom) {
    clauses.push('substr(COALESCE(published_date, scraped_at), 1, 10) >= ?');
    params.push(dateFrom.slice(0, 10));
  }

  const dateTo = String(filters.dateTo || '').trim();
  if (dateTo) {
    clauses.push('substr(COALESCE(published_date, scraped_at), 1, 10) <= ?');
    params.push(dateTo.slice(0, 10));
  }

  if (filters.minValue !== undefined && filters.minValue !== '' && Number.isFinite(Number(filters.minValue))) {
    clauses.push('estimated_value IS NOT NULL AND estimated_value >= ?');
    params.push(Number(filters.minValue));
  }

  if (filters.maxValue !== undefined && filters.maxValue !== '' && Number.isFinite(Number(filters.maxValue))) {
    clauses.push('estimated_value IS NOT NULL AND estimated_value <= ?');
    params.push(Number(filters.maxValue));
  }

  return { whereSql: `WHERE ${clauses.join(' AND ')}`, params };
}

function orderSql(sortBy) {
  switch (sortBy) {
    case 'date_asc':
      return 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) ASC, scraped_at ASC, id ASC';
    case 'date_desc':
    case 'latest':
      return 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) DESC, scraped_at DESC, id DESC';
    case 'tender_id_asc':
      return "ORDER BY CASE WHEN tender_id IS NULL OR trim(tender_id) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_id) ASC, id ASC";
    case 'tender_id_desc':
      return "ORDER BY CASE WHEN tender_id IS NULL OR trim(tender_id) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_id) DESC, id DESC";
    case 'department_asc':
      return "ORDER BY CASE WHEN department IS NULL OR trim(department) = '' THEN 1 ELSE 0 END ASC, LOWER(department) ASC, id ASC";
    case 'department_desc':
      return "ORDER BY CASE WHEN department IS NULL OR trim(department) = '' THEN 1 ELSE 0 END ASC, LOWER(department) DESC, id DESC";
    case 'title_asc':
      return 'ORDER BY LOWER(title) ASC, id ASC';
    case 'title_desc':
      return 'ORDER BY LOWER(title) DESC, id DESC';
    case 'closing_asc':
      return 'ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END ASC, closing_date ASC, id DESC';
    case 'closing_desc':
      return 'ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END ASC, closing_date DESC, id DESC';
    case 'value_desc':
      return 'ORDER BY CASE WHEN estimated_value IS NULL THEN 1 ELSE 0 END ASC, estimated_value DESC, id DESC';
    case 'value_asc':
      return 'ORDER BY CASE WHEN estimated_value IS NULL THEN 1 ELSE 0 END ASC, estimated_value ASC, id DESC';
    case 'portal_asc':
      return 'ORDER BY LOWER(source_portal) ASC, id DESC';
    case 'portal_desc':
      return 'ORDER BY LOWER(source_portal) DESC, id DESC';
    case 'category_asc':
      return "ORDER BY LOWER(COALESCE(primary_category, '')) ASC, id DESC";
    case 'category_desc':
      return "ORDER BY LOWER(COALESCE(primary_category, '')) DESC, id DESC";
    case 'status_asc':
      return 'ORDER BY LOWER(status) ASC, id DESC';
    case 'status_desc':
      return 'ORDER BY LOWER(status) DESC, id DESC';
    case 'location_asc':
      return "ORDER BY CASE WHEN location IS NULL OR trim(location) = '' THEN 1 ELSE 0 END ASC, LOWER(location) ASC, id ASC";
    case 'location_desc':
      return "ORDER BY CASE WHEN location IS NULL OR trim(location) = '' THEN 1 ELSE 0 END ASC, LOWER(location) DESC, id DESC";
    case 'emd_asc':
      return 'ORDER BY CASE WHEN emd_amount IS NULL THEN 1 ELSE 0 END ASC, emd_amount ASC, id DESC';
    case 'emd_desc':
      return 'ORDER BY CASE WHEN emd_amount IS NULL THEN 1 ELSE 0 END ASC, emd_amount DESC, id DESC';
    case 'doc_fee_asc':
      return 'ORDER BY CASE WHEN document_fee IS NULL THEN 1 ELSE 0 END ASC, document_fee ASC, id DESC';
    case 'doc_fee_desc':
      return 'ORDER BY CASE WHEN document_fee IS NULL THEN 1 ELSE 0 END ASC, document_fee DESC, id DESC';
    case 'tender_type_asc':
      return "ORDER BY CASE WHEN tender_type IS NULL OR trim(tender_type) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_type) ASC, id ASC";
    case 'tender_type_desc':
      return "ORDER BY CASE WHEN tender_type IS NULL OR trim(tender_type) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_type) DESC, id DESC";
    case 'reference_no_asc':
      return "ORDER BY CASE WHEN reference_no IS NULL OR trim(reference_no) = '' THEN 1 ELSE 0 END ASC, LOWER(reference_no) ASC, id ASC";
    case 'reference_no_desc':
      return "ORDER BY CASE WHEN reference_no IS NULL OR trim(reference_no) = '' THEN 1 ELSE 0 END ASC, LOWER(reference_no) DESC, id DESC";
    default:
      return 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) DESC, scraped_at DESC, id DESC';
  }
}

export function listTenders(db, filters = {}) {
  const page = Math.max(1, parseIntSafe(filters.page, 1));
  const pageSize = Math.max(1, Math.min(100, parseIntSafe(filters.pageSize, 25)));
  const offset = (page - 1) * pageSize;
  const { whereSql, params } = buildWhere(filters);
  const ord = orderSql(String(filters.sortBy || 'latest'));

  const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM tenders ${whereSql}`).get(...params).cnt || 0);
  const rows = db.prepare(`SELECT * FROM tenders ${whereSql} ${ord} LIMIT ? OFFSET ?`).all(...params, pageSize, offset);

  return {
    items: rows.map(hydrateTender),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    hasSampleData: false,
    liveCount: total,
    sampleCount: 0,
  };
}

export function exportTenders(db, filters = {}, limit = 10000) {
  const { whereSql, params } = buildWhere(filters);
  const ord = orderSql(String(filters.sortBy || 'latest'));
  return db.prepare(`SELECT * FROM tenders ${whereSql} ${ord} LIMIT ?`).all(...params, limit).map(hydrateTender);
}

export function getTenderById(db, id) {
  const row = db.prepare('SELECT * FROM tenders WHERE id = ? AND is_sample = 0').get(id);
  return hydrateTender(row || null);
}

export function getStats(db, filters = {}) {
  const { whereSql, params } = buildWhere(filters);
  const filteredTotal = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM tenders ${whereSql}`).get(...params).cnt || 0);
  const total = Number(db.prepare('SELECT COUNT(*) AS cnt FROM tenders WHERE is_sample = 0').get().cnt || 0);
  const cutoff24h = new Date(Date.now() - 86400 * 1000).toISOString();
  const newLast24h = Number(db.prepare('SELECT COUNT(*) AS cnt FROM tenders WHERE is_sample = 0 AND scraped_at >= ?').get(cutoff24h).cnt || 0);
  const openCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM tenders WHERE is_sample = 0 AND status IN ('open', 'closing_soon')").get().cnt || 0);
  const closingSoonCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM tenders WHERE is_sample = 0 AND status = 'closing_soon'").get().cnt || 0);
  const portals = db.prepare('SELECT source_portal, COUNT(*) AS count FROM tenders WHERE is_sample = 0 GROUP BY source_portal ORDER BY count DESC').all();
  const categories = db.prepare('SELECT primary_category, COUNT(*) AS count FROM tenders WHERE is_sample = 0 GROUP BY primary_category ORDER BY count DESC').all();
  const lastCrawl = hydrateCrawlRun(db.prepare('SELECT * FROM crawl_runs ORDER BY started_at DESC, id DESC LIMIT 1').get() || null);

  return {
    totalTenders: total,
    filteredTotal,
    newLast24h,
    openCount,
    closingSoonCount,
    liveCount: total,
    sampleCount: 0,
    hasSampleData: false,
    lastCrawl,
    portalsSummary: portals,
    categoriesSummary: categories,
  };
}

export function listCrawlRuns(db, limit = 20) {
  const lim = Math.max(1, Math.min(100, parseIntSafe(limit, 20)));
  return db.prepare('SELECT * FROM crawl_runs ORDER BY started_at DESC, id DESC LIMIT ?').all(lim).map(hydrateCrawlRun);
}

function upsertTender(db, t) {
  const now = new Date().toISOString();
  const dedupKey = t.dedup_key || computeDedupKey(t);
  const tagsJson = Array.isArray(t.category_tags)
    ? JSON.stringify([...new Set(t.category_tags.filter(Boolean))])
    : String(t.category_tags || '[]');
  const rawJson = typeof t.raw_payload_json === 'string'
    ? t.raw_payload_json
    : JSON.stringify(t.raw_payload ?? {});
  const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

  const existing = db.prepare('SELECT id FROM tenders WHERE dedup_key = ?').get(dedupKey);
  if (existing) {
    db.prepare(`
      UPDATE tenders SET
        source_url = ?,
        tender_id = COALESCE(?, tender_id),
        reference_no = COALESCE(?, reference_no),
        published_date = COALESCE(?, published_date),
        closing_date = COALESCE(?, closing_date),
        opening_date = COALESCE(?, opening_date),
        department = COALESCE(?, department),
        organization = COALESCE(?, organization),
        title = ?,
        description = COALESCE(?, description),
        ai_summary = COALESCE(?, ai_summary),
        primary_category = COALESCE(?, primary_category),
        category_tags = ?,
        estimated_value = COALESCE(?, estimated_value),
        currency = COALESCE(?, currency),
        emd_amount = COALESCE(?, emd_amount),
        document_fee = COALESCE(?, document_fee),
        location = COALESCE(?, location),
        tender_type = COALESCE(?, tender_type),
        status = ?,
        relevance_score = ?,
        is_sample = ?,
        raw_payload_json = ?,
        updated_at = ?
      WHERE dedup_key = ?
    `).run(
      String(t.source_url),
      t.tender_id || null,
      t.reference_no || null,
      t.published_date || null,
      t.closing_date || null,
      t.opening_date || null,
      t.department || null,
      t.organization || null,
      String(t.title || 'Untitled Tender'),
      t.description || null,
      t.ai_summary || null,
      String(t.primary_category || 'IT Services'),
      tagsJson,
      numOrNull(t.estimated_value),
      String(t.currency || 'INR'),
      numOrNull(t.emd_amount),
      numOrNull(t.document_fee),
      t.location || null,
      t.tender_type || null,
      String(t.status || 'open'),
      Number(t.relevance_score || 0),
      t.is_sample ? 1 : 0,
      rawJson,
      now,
      dedupKey
    );
    return { action: 'updated', id: Number(existing.id) };
  }

  const res = db.prepare(`
    INSERT INTO tenders (
      dedup_key, source_portal, source_url, tender_id, reference_no,
      published_date, closing_date, opening_date, department, organization,
      title, description, ai_summary, primary_category, category_tags,
      estimated_value, currency, emd_amount, document_fee, location,
      tender_type, status, relevance_score, is_sample, raw_payload_json,
      scraped_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    dedupKey,
    String(t.source_portal),
    String(t.source_url),
    t.tender_id || null,
    t.reference_no || null,
    t.published_date || null,
    t.closing_date || null,
    t.opening_date || null,
    t.department || null,
    t.organization || null,
    String(t.title || 'Untitled Tender'),
    t.description || null,
    t.ai_summary || null,
    String(t.primary_category || 'IT Services'),
    tagsJson,
    numOrNull(t.estimated_value),
    String(t.currency || 'INR'),
    numOrNull(t.emd_amount),
    numOrNull(t.document_fee),
    t.location || null,
    t.tender_type || null,
    String(t.status || 'open'),
    Number(t.relevance_score || 0),
    t.is_sample ? 1 : 0,
    rawJson,
    String(t.scraped_at || now),
    now
  );
  return { action: 'added', id: Number(res.lastInsertRowid) };
}

// -----------------------------------------------------------------------------
// Normalizer & Deterministic + Shared LLM AI Extractor
// -----------------------------------------------------------------------------
function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, ' ');
}

function parseIndianDate(raw, includeTime = true) {
  const str = cleanText(raw);
  if (!str || str === '-' || str.toLowerCase() === 'n/a') return null;

  let m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
  if (m) {
    if (includeTime && m[4] && m[5]) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+05:30`;
    return `${m[1]}-${m[2]}-${m[3]}`;
  }

  m = str.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:[\s,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
      const dd = String(d).padStart(2, '0');
      const mm = String(mo).padStart(2, '0');
      if (includeTime && m[4] && m[5]) {
        let hh = Number(m[4]);
        if (m[6]) {
          const ap = m[6].toUpperCase();
          if (ap === 'PM' && hh < 12) hh += 12;
          if (ap === 'AM' && hh === 12) hh = 0;
        }
        return `${y}-${mm}-${dd}T${String(hh).padStart(2, '0')}:${String(m[5]).padStart(2, '0')}:00+05:30`;
      }
      return `${y}-${mm}-${dd}`;
    }
  }

  const ts = Date.parse(str);
  if (Number.isFinite(ts)) {
    const d = new Date(ts + 19800 * 1000);
    const iso = d.toISOString();
    return includeTime ? `${iso.slice(0, 16)}:00+05:30` : iso.slice(0, 10);
  }
  return null;
}

function parseInrAmount(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return raw > 0 ? raw : null;
  let str = cleanText(raw).replace(/(?:inr|rs\.?|₹|\/-)/gi, '').replace(/,/g, '').trim();
  if (!str || /^(-+|n\/a|nil|exempted?|na|tbd)$/i.test(str)) return null;
  const m = str.match(/(\d+(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?|lacs?|l\b|thousands?|k\b)?/i);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base) || base <= 0) return null;
  const unit = (m[2] || '').toLowerCase();
  if (unit.startsWith('cr')) return Math.round(base * 10_000_000);
  if (unit.startsWith('l')) return Math.round(base * 100_000);
  if (unit.startsWith('k') || unit.startsWith('thousand')) return Math.round(base * 1000);
  return Math.round(base);
}

function inferLocation(rawLocation, combinedText, sourcePortal) {
  const cleaned = cleanText(rawLocation);
  if (cleaned.length >= 3 && !/^(-+|n\/a|na)$/i.test(cleaned)) return cleaned;
  const cities = [
    'Hyderabad', 'Secunderabad', 'Warangal', 'Karimnagar', 'Nizamabad', 'Khammam', 'Nalgonda', 'Mahabubnagar', 'Adilabad', 'Rangareddy', 'Medchal', 'Sangareddy',
    'Vijayawada', 'Amaravati', 'Visakhapatnam', 'Vizag', 'Guntur', 'Tirupati', 'Nellore', 'Kurnool', 'Kakinada', 'Rajahmundry', 'Anantapur', 'Kadapa', 'Ongole', 'Eluru', 'Mangalagiri', 'Ibrahimpatnam',
  ];
  for (const city of cities) {
    if (new RegExp(`\\b${city}\\b`, 'i').test(combinedText)) {
      const state = sourcePortal.includes('telangana') ? 'Telangana' : 'Andhra Pradesh';
      return `${city}, ${state}`;
    }
  }
  if (sourcePortal.includes('telangana')) return 'Telangana';
  if (sourcePortal.includes('apgenco') || sourcePortal.includes('apeprocurement')) return 'Andhra Pradesh';
  return null;
}

function computeStatus(rawStatus, closingDateIso) {
  const lower = cleanText(rawStatus).toLowerCase();
  if (lower.includes('cancel')) return 'cancelled';
  if (lower.includes('award')) return 'awarded';
  if (lower.includes('closed') || lower.includes('expired')) return 'closed';
  if (closingDateIso) {
    const ms = Date.parse(closingDateIso);
    if (Number.isFinite(ms)) {
      const diffDays = (ms - Date.now()) / (1000 * 60 * 60 * 24);
      if (diffDays < 0) return 'closed';
      if (diffDays <= 5) return 'closing_soon';
    }
  }
  return 'open';
}

function normalizeRawTender(raw, portalMeta) {
  const title = cleanText(raw.title || raw.description || '').slice(0, 500);
  const description = cleanText(raw.description || title);
  const combined = `${title} ${description} ${raw.department || ''} ${raw.organization || ''}`;
  const publishedDate = parseIndianDate(raw.published_date, false);
  const closingDate = parseIndianDate(raw.closing_date, true);
  const openingDate = parseIndianDate(raw.opening_date, true);

  return {
    source_portal: portalMeta.id,
    source_url: raw.source_url || portalMeta.baseUrl,
    tender_id: cleanText(raw.tender_id) || null,
    reference_no: cleanText(raw.reference_no) || null,
    published_date: publishedDate,
    closing_date: closingDate,
    opening_date: openingDate,
    department: cleanText(raw.department) || portalMeta.defaultDepartment || null,
    organization: cleanText(raw.organization) || portalMeta.defaultOrganization || null,
    title: title || 'Untitled Government Tender',
    description: description || title,
    estimated_value: parseInrAmount(raw.estimated_value),
    currency: 'INR',
    emd_amount: parseInrAmount(raw.emd_amount),
    document_fee: parseInrAmount(raw.document_fee),
    location: inferLocation(raw.location, combined, portalMeta.id),
    tender_type: cleanText(raw.tender_type) || 'Open Tender',
    status: computeStatus(raw.status, closingDate),
    is_sample: false,
    raw_payload: raw.raw_payload || raw,
    scraped_at: new Date().toISOString(),
  };
}

const DOMAIN_RULES = [
  {
    category: 'Software Development',
    weight: 32,
    tags: ['Software Development'],
    patterns: [
      /\bsoftware\s+(?:development|design|implementation|maintenance|amc|customization|upgrade|suite|solution|licenses?|subscription)\b/i,
      /\b(?:web\s+application|web\s+portal|mobile\s+app(?:lication)?|android\s+app|ios\s+app|citizen\s+portal|e-?governance)\b/i,
      /\b(?:full[- ]stack|microservices|api\s+gateway|saas|source\s+code|gis\s+(?:application|software|mapping)|hmis|ifmis|lms|hrms|e-?office)\b/i,
      /\b(?:application\s+development|custom\s+software|digital\s+platform|dashboard\s+development|ai\s+driven\s+(?:mobile|web|software|platform))\b/i,
      /\bdesign,?\s+development,?\s+implementation\b/i,
    ],
  },
  {
    category: 'ERP / Cloud / Networking',
    weight: 32,
    tags: ['ERP / Cloud / Networking'],
    patterns: [
      /\b(?:sap\s+s\/4hana|sap\s+erp|sap\s+basis|sap\s+abap|oracle\s+erp|erp\s+(?:implementation|support|modernization|upgrade|amc|software))\b/i,
      /\b(?:cloud\s+(?:migration|hosting|infrastructure|services|sandbox|native|mobile|storage|computing)|meity\s+cloud|aws|azure|gcp|kubernetes|vmware|virtualization)\b/i,
      /\b(?:sd-?wan|mpls|lan\/wan|firewall|next[- ]gen\s+firewall|network\s+(?:security|operations|maintenance|infrastructure|switches)|managed\s+noc|structured\s+cabling|leased\s+line|internet\s+bandwidth)\b/i,
      /\b(?:data\s*center|apdc|server\s+(?:virtualization|rack|hosting|storage)|scada\s+(?:software|server|network|system))\b/i,
    ],
  },
  {
    category: 'Staff Augmentation',
    weight: 30,
    tags: ['Staff Augmentation', 'Manpower'],
    patterns: [
      /\bstaff\s+augmentation\b/i,
      /\b(?:it\s+staffing|technical\s+staffing|resource\s+augmentation|empanelment\s+of\s+(?:it|software|manpower)\s+(?:staffing|manpower|agencies|vendors))\b/i,
      /\b(?:project\s+management\s+unit|\bpmu\b\s+(?:consultants|resources|team|services)|developers?\s+on\s+contract|resident\s+(?:it\s+)?engineers?)\b/i,
      /\b(?:software\s+engineers?|it\s+consultants?|devops\s+engineers?|qa\s+testers?|ui\/ux\s+designers?|database\s+administrators?)\b/i,
    ],
  },
  {
    category: 'Manpower',
    weight: 28,
    tags: ['Manpower'],
    patterns: [
      /\b(?:manpower\s+(?:supply|outsourcing|services|deployment|hiring|agency|support)|outsourcing\s+of\s+.*?(?:manpower|staff|personnel|operators|services))\b/i,
      /\b(?:providing|supply\s+of|hiring\s+of|engagement\s+of)\s+(?:\d+\s+)?(?:skilled|semi[- ]skilled|technical|it|office|outsourced|contract)\s+(?:manpower|personnel|staff|operators)\b/i,
      /\b(?:data\s+entry\s+operators?|computer\s+operators?|scanning\s+technicians?|digitization\s+(?:manpower|staff|of\s+records)|digitised|digitized)\b/i,
      /\b(?:call\s+center|call\s+centre|helpdesk\s+(?:operators|executives|manpower|support\s+team)|outsourcing\s+agency)\b/i,
    ],
  },
  {
    category: 'Facility Management',
    weight: 28,
    tags: ['Facility Management'],
    patterns: [
      /\b(?:it\s+facility\s+management|facility\s+management\s+services|\bfms\b\s+(?:services|support|engineers))\b/i,
      /\b(?:desktop\s+support|workstation\s+maintenance|data\s+center\s+(?:operations|maintenance|support)|server\s*(?:&|and|\/)\s*storage\s+maintenance)\b/i,
      /\b(?:comprehensive\s+amc\s+of\s+(?:computers|desktops|laptops|servers|it\s+infrastructure|pcs|printers|network|cctv|ups))\b/i,
      /\b(?:annual\s+maintenance\s+contract|amc)\s+(?:of|for)\s+(?:computers|it\s+|servers|software|network|cctv|biometric)\b/i,
    ],
  },
  {
    category: 'IT Services',
    weight: 26,
    tags: ['IT Services'],
    patterns: [
      /\b(?:it\s+services|system\s+integrator|managed\s+it\s+services|managed\s+soc|security\s+operations\s+center)\b/i,
      /\b(?:cyber\s*security|vapt|cert-?in|security\s+audit|iso\s*27001|forensics|magnet\s+axiom|msab\s+xry|penetration\s+testing)\b/i,
      /\b(?:digitization|digitisation|digitised|it\s+consulting|it\s+helpdesk|biometric\s+attendance|facial\s+recognition|cctns|digilocker|abdm|aadhaar\s+center|meeseva)\b/i,
      /\b(?:information\s+technology|desktop\s+computers|servers\s+and\s+storage|cctv\s+surveillance\s+system|smart\s+class|video\s+conferencing|command\s+control\s+center)\b/i,
    ],
  },
];

const SPECIFIC_TAG_PATTERNS = [
  ['SAP / ERP', /\b(?:sap|s\/4hana|oracle\s+erp|erp)\b/i],
  ['Cloud', /\b(?:cloud|meity|aws|azure|gcp|kubernetes|saas|virtualization)\b/i],
  ['Networking', /\b(?:sd-?wan|mpls|lan\/wan|firewall|noc|networking|switches|cabling|bandwidth)\b/i],
  ['Cybersecurity', /\b(?:soc|vapt|cert-?in|cyber\s*security|firewall|forensics|axiom|xry|security\s+audit)\b/i],
  ['Web & Mobile', /\b(?:web\s+portal|mobile\s+app|mobile\s+based|android|ios|full[- ]stack|api)\b/i],
  ['Manpower Outsourcing', /\b(?:manpower|outsourcing|data\s+entry|computer\s+operator|contract\s+basis)\b/i],
  ['Staff Augmentation', /\b(?:staff\s+augmentation|pmu|empanelment|developers|consultants)\b/i],
  ['IT FMS / AMC', /\b(?:facility\s+management|\bfms\b|desktop\s+support|amc|data\s*center)\b/i],
  ['Helpdesk / Call Center', /\b(?:helpdesk|call\s+cent(?:er|re)|crm|support\s+desk)\b/i],
  ['AI / Biometrics / GIS', /\b(?:ai\s+driven|artificial\s+intelligence|facial\s+recognition|biometric|analytics|gis|aadhaar)\b/i],
  ['Digitization', /\b(?:digiti[sz]ation|digiti[sz]ed|scanning|ingestion\s+of\s+digiti[sz]ed)\b/i],
];

const NEGATIVE_EXCLUSIONS = [
  /\b(?:laying\s+of\s+(?:bt|cc)\s+road|widening\s+of\s+road|construction\s+of\s+(?:culvert|bridge|drain|compound\s+wall|school\s+building|check\s+dam|overhead\s+tank|road))\b/i,
  /\b(?:desilting|canal\s+lining|borewell|hand\s+pump|pipeline\s+laying|swg\s+line|civil\s+works|earth\s+work|asphalting|white\s+washing)\b/i,
  /\b(?:supply\s+of\s+(?:cement|bitumen|sand|gravel|bricks|medicines|surgical|fertilizers|seeds|uniforms|food\s+grains|coal|lubricants|hydrogen\s+gas|steel\s+rails|welding))\b/i,
  /\b(?:ro\s+plant|aerial\s+tower\s+wagon|hydraulically\s+operated|bottom\s+ash|boiler|turbine|kitchen\s+equipment|catering|mess\s+services|sweeping|sanitation|garbage\s+collection|ambulance\s+hiring|hiring\s+of\s+(?:vehicles|cars|jeeps|buses|trucks|tippers|tractors)|cabin\s+acs|hemm)\b/i,
];

export function classifyDeterministic(tender) {
  const primaryText = cleanText(`${tender.title || ''} ${tender.description || ''}`);
  const deptText = cleanText(`${tender.department || ''} ${tender.organization || ''}`);

  let score = 0;
  const catScores = new Map();
  const tags = new Set();

  for (const rule of DOMAIN_RULES) {
    let hits = 0;
    for (const pat of rule.patterns) if (pat.test(primaryText)) hits += 1;
    if (hits > 0) {
      const cs = rule.weight + Math.min(hits - 1, 3) * 12;
      catScores.set(rule.category, (catScores.get(rule.category) || 0) + cs);
      score += cs;
      rule.tags.forEach((t) => tags.add(t));
    }
  }

  if (score > 0 && /\b(technology\s+services|apts|tsts|tgts|information\s+technology|cyber\s+security|ite&c|meeseva)\b/i.test(deptText)) {
    score += 12;
  }
  for (const [label, pat] of SPECIFIC_TAG_PATTERNS) {
    if (pat.test(primaryText)) tags.add(label);
  }
  for (const neg of NEGATIVE_EXCLUSIONS) {
    if (neg.test(primaryText)) score -= 45;
  }

  const normalizedScore = Math.max(0, Math.min(100, score));
  let primaryCategory = 'IT Services';
  let best = -1;
  for (const [cat, cs] of catScores.entries()) {
    if (cs > best) {
      best = cs;
      primaryCategory = cat;
    }
  }

  const deptLabel = tender.department || tender.organization || 'Government Department';
  let valNote = '';
  if (Number.isFinite(Number(tender.estimated_value)) && Number(tender.estimated_value) > 0) {
    const num = Number(tender.estimated_value);
    if (num >= 10_000_000) valNote = ` (Est. ₹${(num / 10_000_000).toFixed(2)} Cr)`;
    else if (num >= 100_000) valNote = ` (Est. ₹${(num / 100_000).toFixed(2)} Lakh)`;
    else valNote = ` (Est. ₹${Math.round(num).toLocaleString('en-IN')})`;
  }
  const closeNote = tender.closing_date ? ` Bids close on ${String(tender.closing_date).slice(0, 10)}.` : '';
  const shortTitle = cleanText(tender.title || 'procurement tender').slice(0, 175);

  return {
    isRelevant: normalizedScore >= 26,
    relevanceScore: normalizedScore,
    primaryCategory,
    categoryTags: [...tags].slice(0, 6),
    aiSummary: `${deptLabel} invites bids for ${shortTitle}${valNote}. Categorized under ${primaryCategory}.${closeNote}`,
  };
}

export async function analyzeTenderWithSharedAi(tender, llmConfig, counter = { used: 0 }) {
  const det = classifyDeterministic(tender);
  const maxItems = llmConfig?.maxItemsPerRun ?? 40;
  if (!llmConfig?.enabled || !llmConfig?.provider || counter.used >= maxItems || det.relevanceScore < 12) {
    return {
      ...tender,
      is_relevant: det.isRelevant,
      relevance_score: det.relevanceScore,
      primary_category: det.primaryCategory,
      category_tags: det.categoryTags,
      ai_summary: det.aiSummary,
      extraction_method: 'deterministic',
    };
  }

  counter.used += 1;
  const systemPrompt = 'You are a precise Indian government procurement analyst. Respond ONLY with valid JSON.';
  const userPrompt = [
    'Classify relevance to: Manpower, IT Services, Software Development, Staff Augmentation, Facility Management (IT/Manpower), or ERP / Cloud / Networking.',
    'Return strict JSON keys: is_relevant (bool), relevance_score (0-100), primary_category (one of "Manpower", "IT Services", "Software Development", "Staff Augmentation", "Facility Management", "ERP / Cloud / Networking"), category_tags (array of 2-6 concise tags), ai_summary (max 240 chars plain-English summary).',
    `Portal: ${tender.source_portal || ''}`,
    `Tender ID: ${tender.tender_id || 'N/A'}`,
    `Department: ${tender.department || ''}`,
    `Organization: ${tender.organization || ''}`,
    `Title: ${tender.title || ''}`,
    `Description: ${String(tender.description || '').slice(0, 1200)}`,
    `Estimated Value (INR): ${tender.estimated_value ?? 'Not Disclosed'}`,
    `Closing Date: ${tender.closing_date || 'Unknown'}`,
  ].join('\n');

  try {
    const parsed = await generateJson(llmConfig.provider, systemPrompt, userPrompt);
    if (parsed && typeof parsed === 'object') {
      const summary = cleanText(parsed.ai_summary || '');
      return {
        ...tender,
        is_relevant: parsed.is_relevant !== undefined ? Boolean(parsed.is_relevant) : det.isRelevant,
        relevance_score: Math.max(0, Math.min(100, Number(parsed.relevance_score ?? det.relevanceScore) || det.relevanceScore)),
        primary_category: cleanText(parsed.primary_category || '') || det.primaryCategory,
        category_tags: Array.isArray(parsed.category_tags) && parsed.category_tags.length
          ? parsed.category_tags.map(String).slice(0, 6)
          : det.categoryTags,
        ai_summary: summary ? summary.slice(0, 320) : det.aiSummary,
        extraction_method: `llm:${llmConfig.providerKey}:${llmConfig.model}`,
      };
    }
  } catch {
    // Graceful fallback to deterministic extraction on rate-limit, timeout, or upstream error
  }

  return {
    ...tender,
    is_relevant: det.isRelevant,
    relevance_score: det.relevanceScore,
    primary_category: det.primaryCategory,
    category_tags: det.categoryTags,
    ai_summary: det.aiSummary,
    extraction_method: 'deterministic_fallback',
  };
}

// -----------------------------------------------------------------------------
// Live 4-Portal Crawlers (Zero-Dependency Node 22 fetch)
// -----------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mergeCookies(existing, setCookieHeaders = []) {
  const map = new Map();
  if (existing) {
    for (const part of existing.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  for (const raw of setCookieHeaders) {
    const pair = String(raw).split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function parseInputAttrs(html) {
  const inputs = [];
  const tagRe = /<(input|select)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrStr = m[2];
    const getAttr = (name) => {
      const am = attrStr.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
      return am ? (am[1] ?? am[2] ?? am[3] ?? '') : '';
    };
    inputs.push({ tag, name: getAttr('name'), type: getAttr('type').toLowerCase(), value: getAttr('value') });
  }
  return inputs;
}

async function fetchWithRetry(url, options = {}, timeoutMs = 35000, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 500 && attempt < retries) {
        await sleep(1200 * (attempt + 1));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(1200 * (attempt + 1));
    }
  }
  throw lastErr || new Error(`Fetch failed for ${url}`);
}

async function crawlVupadhiNode(portal, crawlerCfg, maxPagesOverride = 0) {
  const started = Date.now();
  const baseUrl = portal.baseUrl.replace(/\/+$/, '');
  const rateLimitMs = Math.max(300, Math.min(crawlerCfg.rateLimitMs || 900, 3000));
  const timeoutMs = Math.max(crawlerCfg.timeoutMs || 35000, 35000);
  const maxPages = maxPagesOverride > 0 ? maxPagesOverride : Math.max(1, Math.min(crawlerCfg.maxPagesPerPortal || 5, 10));
  const warnings = [];
  const rawTenders = [];
  const seen = new Set();

  try {
    const r1 = await fetchWithRetry(`${baseUrl}/login.html`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*;q=0.8' },
    }, timeoutMs, 1);
    if (!r1.ok) throw new Error(`GET /login.html returned HTTP ${r1.status}`);
    let cookieHeader = mergeCookies('', r1.headers.getSetCookie?.() || []);
    const html1 = await r1.text();

    const loginForm = new URLSearchParams();
    for (const inp of parseInputAttrs(html1)) {
      if (inp.tag === 'input' && inp.name && inp.type !== 'submit' && inp.type !== 'button') {
        loginForm.set(inp.name, inp.value);
      }
    }
    loginForm.set('hdnType', 'current');

    await sleep(Math.min(rateLimitMs, 600));
    const r2 = await fetchWithRetry(`${baseUrl}/TenderDetailsHome.html`, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader,
        Referer: `${baseUrl}/login.html`,
        Origin: baseUrl,
      },
      body: loginForm.toString(),
    }, timeoutMs, 1);
    cookieHeader = mergeCookies(cookieHeader, r2.headers.getSetCookie?.() || []);
    const html2 = await r2.text();

    if (/SessionTimeOut/i.test(r2.url) || !html2.includes('pagetable13')) {
      throw new Error(`Session did not reach TenderDetailsHome (#pagetable13). URL: ${r2.url}`);
    }

    const formSectionMatch = html2.match(/<form[^>]*id=["']tenderDetailsHome["'][^>]*>([\s\S]*?)<\/form>/i);
    const baseQuery = new URLSearchParams();
    for (const el of parseInputAttrs(formSectionMatch ? formSectionMatch[1] : html2)) {
      if (el.name && el.name !== 'CSRFToken') {
        baseQuery.set(el.name, el.tag === 'input' ? el.value : '');
      }
    }

    const buckets = [
      { code: '104', label: 'SERVICES', pages: maxPages },
      { code: '102', label: 'PRODUCTS', pages: maxPages },
      { code: '', label: 'ALL_LATEST', pages: Math.min(2, maxPages) },
    ];
    const pageSize = 100;

    for (const bucket of buckets) {
      for (let page = 0; page < bucket.pages; page++) {
        await sleep(rateLimitMs);
        const params = new URLSearchParams(baseQuery);
        if (bucket.code) params.set('sProcurementType', bucket.code);
        else params.delete('sProcurementType');
        params.set('iDisplayStart', String(page * pageSize));
        params.set('iDisplayLength', String(pageSize));
        params.set('sEcho', String(page + 1));

        let r3;
        try {
          r3 = await fetchWithRetry(`${baseUrl}/TenderDetailsHomeJson.html?${params.toString()}`, {
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'X-Requested-With': 'XMLHttpRequest',
              Cookie: cookieHeader,
              Referer: `${baseUrl}/TenderDetailsHome.html`,
            },
          }, timeoutMs, 1);
        } catch (err) {
          warnings.push(`${bucket.label} page ${page + 1} failed: ${err.message}`);
          break;
        }
        cookieHeader = mergeCookies(cookieHeader, r3.headers.getSetCookie?.() || []);
        if (!r3.ok) {
          warnings.push(`${bucket.label} page ${page + 1} returned HTTP ${r3.status}`);
          break;
        }

        let bodyText = (await r3.text()).trim();
        if (!bodyText) break;
        if (!bodyText.startsWith('{') && /^[A-Za-z0-9+/=\r\n]+$/.test(bodyText)) {
          bodyText = Buffer.from(bodyText, 'base64').toString('utf8').trim();
        }

        let payload;
        try { payload = JSON.parse(bodyText); } catch {
          warnings.push(`${bucket.label} page ${page + 1} returned non-JSON payload`);
          break;
        }

        const rows = payload.aaData || payload.data || [];
        if (!Array.isArray(rows) || !rows.length) break;

        for (const row of rows) {
          if (!Array.isArray(row) || row.length < 8) continue;
          const dept = cleanText(row[0]);
          const tid = cleanText(row[1]);
          const ref = cleanText(row[2]);
          const cat = cleanText(row[3]);
          const title = cleanText(row[4]);
          const est = cleanText(row[5]);
          const isTen = row.length >= 10;
          const pubDate = cleanText(row[6]);
          const closeDate = cleanText(isTen ? row[8] : row[7]);
          const actionHtml = String(isTen ? row[9] : row[8]);

          const uniq = tid || `${ref}|${title.slice(0, 60)}`;
          if (seen.has(uniq)) continue;
          seen.add(uniq);

          const vm = actionHtml.match(/viewBtn\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
          rawTenders.push({
            tender_id: tid,
            reference_no: ref,
            department: dept,
            organization: portal.defaultOrganization,
            title,
            description: `${title}${dept ? ` — Issuing Department: ${dept}` : ''}${ref ? ` (NIT/Ref: ${ref})` : ''}`,
            tender_type: cat || 'Open Tender',
            estimated_value: est,
            published_date: pubDate,
            closing_date: closeDate,
            source_url: `${baseUrl}/login.html`,
            raw_payload: {
              portal_engine: 'Vupadhi eProcurement (Node fetch)',
              query_bucket: bucket.label,
              department: dept,
              tender_id: tid,
              notice_no: ref,
              category: cat,
              estimated_value_raw: est,
              published_date_raw: pubDate,
              closing_date_raw: closeDate,
              ...(vm ? { procurement_id: vm[1], category_code: vm[2], notice_id: vm[3] } : {}),
            },
          });
        }

        const totalDisplay = Number(payload.iTotalDisplayRecords || 0);
        if (rows.length < pageSize || (totalDisplay > 0 && (page + 1) * pageSize >= totalDisplay)) break;
      }
    }

    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: rawTenders.length > 0 ? 'ok' : 'no_public_listings',
      mode: 'http-json',
      httpStatus: 200,
      foundCount: rawTenders.length,
      rawTenders,
      warnings,
      error: null,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: rawTenders.length > 0 ? 'ok' : 'error',
      mode: 'http-json',
      httpStatus: null,
      foundCount: rawTenders.length,
      rawTenders,
      warnings,
      error: rawTenders.length > 0 ? null : err.message,
      durationMs: Date.now() - started,
    };
  }
}

async function crawlApgencoNode(portal, crawlerCfg) {
  const started = Date.now();
  const warnings = [];
  const rawTenders = [];
  const timeoutMs = Math.max(15000, crawlerCfg.timeoutMs || 25000);

  try {
    const srm = await fetchWithRetry('https://etender.apgenco.gov.in/irj/portal', {
      headers: { 'User-Agent': USER_AGENT },
    }, 12000, 0);
    const srmText = await srm.text();
    if (/exception occurred|logon|sap\s*netweaver|sap\s*srm/i.test(srmText)) {
      warnings.push('etender.apgenco.gov.in SAP SRM requires login or returned portal exception; falling back to public APGENCO Tender Notifications.');
    }
  } catch (err) {
    warnings.push(`etender.apgenco.gov.in probe failed (${err.message}); using public APGENCO Tender Notifications.`);
  }

  try {
    const res = await fetchWithRetry(portal.publicNoticesUrl, { headers: { 'User-Agent': USER_AGENT } }, timeoutMs, 1);
    const html = await res.text();
    const tables = html.match(/<table\b[\s\S]*?<\/table>/gi) || [];
    for (const tbl of tables) {
      const ths = (tbl.match(/<th\b[\s\S]*?<\/th>/gi) || []).map((t) => cleanText(decodeHtmlEntities(t)).toLowerCase());
      if (!ths.some((h) => h.includes('title')) || !ths.some((h) => h.includes('closing'))) continue;
      const tbody = (tbl.match(/<tbody\b[\s\S]*?<\/tbody>/i) || [tbl])[0];
      const trs = tbody.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
      for (const tr of trs) {
        const tds = tr.match(/<td\b[\s\S]*?<\/td>/gi) || [];
        if (tds.length < 5) continue;
        const titleCell = cleanText(decodeHtmlEntities(tds[1]));
        const descCell = cleanText(decodeHtmlEntities(tds[2]));
        const hrefMatch = tds[3].match(/href\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
        const pdfHref = hrefMatch ? (hrefMatch[1] || hrefMatch[2]) : portal.publicNoticesUrl;
        const closing = cleanText(decodeHtmlEntities(tds[4]));
        const office = tds[5] ? cleanText(decodeHtmlEntities(tds[5])) : '';
        const station = tds[7] ? cleanText(decodeHtmlEntities(tds[7])) : '';
        const combinedTitle = descCell.length > titleCell.length ? descCell : titleCell;
        if (combinedTitle.length < 6) continue;
        const idMatch = titleCell.match(/tender\s*id[^0-9]{0,25}(\d{5,9})/i) || titleCell.match(/\b(\d{6,8})\b/);
        rawTenders.push({
          tender_id: idMatch ? idMatch[1] : null,
          reference_no: titleCell.slice(0, 120),
          department: office || (station ? `APGENCO - ${station}` : portal.defaultDepartment),
          organization: portal.defaultOrganization,
          title: combinedTitle.slice(0, 450),
          description: `${titleCell}${descCell && descCell !== titleCell ? ` — ${descCell}` : ''}${station ? ` (Station: ${station})` : ''}`,
          closing_date: closing,
          location: station ? `${station}, Andhra Pradesh` : 'Andhra Pradesh',
          tender_type: 'APGENCO Tender Notice',
          source_url: pdfHref.startsWith('http') ? pdfHref : `https://www.apgenco.gov.in/${pdfHref.replace(/^\/+/, '')}`,
          raw_payload: {
            portal_engine: 'APGENCO Public Tender Notifications (Node fetch)',
            title_col: titleCell,
            description_col: descCell,
            office,
            station,
            closing_date_raw: closing,
            document_url: pdfHref,
          },
        });
      }
    }

    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: rawTenders.length > 0 ? 'ok' : 'auth_required',
      mode: 'http',
      httpStatus: res.status,
      foundCount: rawTenders.length,
      rawTenders,
      warnings,
      error: null,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: 'error',
      mode: 'http',
      httpStatus: null,
      foundCount: 0,
      rawTenders: [],
      warnings,
      error: err.message,
      durationMs: Date.now() - started,
    };
  }
}

async function crawlTsGatewayNode(portal) {
  const started = Date.now();
  try {
    const res = await fetchWithRetry('https://eprocurement.telangana.gov.in/', {
      headers: { 'User-Agent': USER_AGENT },
    }, 15000, 1);
    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: 'ok',
      mode: 'http-gateway',
      httpStatus: res.status,
      foundCount: 0,
      rawTenders: [],
      warnings: ['eprocurement.telangana.gov.in delegates active listings to tender.telangana.gov.in; ingested via tender.telangana.gov.in without duplicates.'],
      error: null,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      portal: portal.id,
      name: portal.name,
      url: portal.baseUrl,
      status: 'error',
      mode: 'http-gateway',
      httpStatus: null,
      foundCount: 0,
      rawTenders: [],
      warnings: [],
      error: err.message,
      durationMs: Date.now() - started,
    };
  }
}

function isSafeExternalUrlNode(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '::1' || host.endsWith('.local')) return false;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  return true;
}

function getEffectivePortalsNode() {
  const baseMap = new Map(PORTALS.map((p) => [p.id.toLowerCase(), p]));
  let rows = [];
  try {
    const mainDb = getDb();
    const hasTable = mainDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tender_portals'").get();
    if (hasTable) {
      rows = mainDb.prepare('SELECT domain, label, short_label, base_url, is_enabled, sort_order FROM tender_portals ORDER BY sort_order ASC, id ASC').all();
    }
  } catch {
    return [...PORTALS];
  }

  if (!rows.length) return [...PORTALS];

  const effective = [];
  const seen = new Set();
  for (const r of rows) {
    const domain = String(r.domain || '').trim().toLowerCase();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    if (Number(r.is_enabled) !== 1) continue; // respect admin disabling a built-in or custom portal

    const builtIn = baseMap.get(domain);
    if (builtIn) {
      effective.push({
        ...builtIn,
        name: String(r.label || builtIn.name),
        baseUrl: String(r.base_url || builtIn.baseUrl),
      });
    } else {
      const baseUrl = String(r.base_url || `https://${domain}`).trim();
      effective.push({
        id: domain,
        name: String(r.label || domain),
        baseUrl,
        defaultDepartment: String(r.label || domain),
        defaultOrganization: String(r.label || domain),
        type: 'generic',
      });
    }
  }

  return effective;
}

function stripTagsClean(html) {
  return decodeHtmlEntities(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function resolveAbsUrl(href, baseUrl) {
  const h = String(href || '').trim();
  if (!h || h.startsWith('#') || /^javascript:/i.test(h) || /^mailto:/i.test(h)) return '';
  try {
    return new URL(h, baseUrl).toString();
  } catch {
    return '';
  }
}

async function crawlGenericHtmlNode(portal, crawlerCfg = {}) {
  const started = Date.now();
  const warnings = [];
  const rawTenders = [];
  const seenTitles = new Set();
  const targetUrl = String(portal.baseUrl || `https://${portal.id}`).trim();

  if (!isSafeExternalUrlNode(targetUrl)) {
    return {
      status: 'error',
      mode: 'generic-http',
      httpStatus: null,
      foundCount: 0,
      rawTenders: [],
      durationMs: Date.now() - started,
      warnings,
      error: `Blocked unsafe or invalid portal URL: ${targetUrl}`,
    };
  }

  const timeoutMs = Number(crawlerCfg.timeoutMs || 25000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let html = '';
  let httpStatus = null;

  try {
    const resp = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9',
      },
    });
    httpStatus = resp.status;
    if (!resp.ok) {
      return {
        status: 'error',
        mode: 'generic-http',
        httpStatus,
        foundCount: 0,
        rawTenders: [],
        durationMs: Date.now() - started,
        warnings,
        error: `HTTP ${httpStatus} while fetching ${targetUrl}`,
      };
    }
    html = await resp.text();
  } catch (err) {
    return {
      status: 'error',
      mode: 'generic-http',
      httpStatus,
      foundCount: 0,
      rawTenders: [],
      durationMs: Date.now() - started,
      warnings,
      error: err.name === 'AbortError' ? `Timeout fetching ${targetUrl}` : err.message,
    };
  } finally {
    clearTimeout(timer);
  }

  const TENDER_KW = /\b(tender|nit|rfp|rfq|eoi|bid|procurement|quotation|proposal|e-?tender|corrigendum|empanelment|manpower|software|cloud|erp|it\s+services?|staffing|outsourcing)\b|\.pdf(\?|$)/i;
  const DATE_RX = /\b(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4})\b/i;
  const ID_RX = /\b([A-Z]{2,8}[-/][A-Z0-9/-]{3,28}|\d{5,10})\b/;

  const pushCandidate = (title, href, extra = {}) => {
    const cleanTitle = stripTagsClean(title);
    if (cleanTitle.length < 18 || cleanTitle.length > 500) return;
    const key = cleanTitle.toLowerCase().slice(0, 140);
    if (seenTitles.has(key)) return;
    seenTitles.add(key);

    const idMatch = cleanTitle.match(ID_RX);
    rawTenders.push({
      tender_id: extra.tender_id || (idMatch ? idMatch[1] : null),
      reference_no: extra.reference_no || null,
      title: cleanTitle,
      description: extra.description || cleanTitle,
      department: extra.department || portal.defaultDepartment || portal.name,
      organization: portal.defaultOrganization || portal.name,
      published_date: extra.published_date || null,
      closing_date: extra.closing_date || null,
      estimated_value: extra.estimated_value || null,
      source_url: resolveAbsUrl(href, targetUrl) || targetUrl,
      raw_payload: {
        adapter: 'generic-html',
        portal: portal.id,
        sourceUrl: targetUrl,
        ...(extra.raw || {}),
      },
    });
  };

  // Pass 1: Extract tender-like rows from HTML tables
  const rowMatches = html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rm of rowMatches) {
    const rowHtml = rm[1];
    const cells = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (cells.length < 2) continue;
    const texts = cells.map(stripTagsClean).filter(Boolean);
    const joined = texts.join(' | ');
    if (!TENDER_KW.test(joined) && !/\.pdf(\?|$)/i.test(rowHtml)) continue;
    const longest = texts.reduce((a, b) => (b.length > a.length ? b : a), '');
    const hrefMatch = rowHtml.match(/<a\b[^>]*href=["']([^"']+)["']/i);
    const dates = joined.match(new RegExp(DATE_RX.source, 'gi')) || [];
    pushCandidate(longest, hrefMatch ? hrefMatch[1] : targetUrl, {
      description: joined.slice(0, 1000),
      published_date: dates[0] || null,
      closing_date: dates[1] || dates[0] || null,
      raw: { cells: texts.slice(0, 10) },
    });
    if (rawTenders.length >= 60) break;
  }

  // Pass 2: Fallback scan of anchor links for tender/RFP/NIT/PDF entries
  if (rawTenders.length < 5) {
    const linkMatches = html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi);
    for (const lm of linkMatches) {
      const href = lm[1];
      const text = stripTagsClean(lm[2]);
      if (!TENDER_KW.test(text) && !TENDER_KW.test(href)) continue;
      pushCandidate(text, href);
      if (rawTenders.length >= 60) break;
    }
  }

  if (rawTenders.length === 0) {
    warnings.push(`Fetched ${targetUrl} (HTTP ${httpStatus}), but no tender table rows or tender/RFP/PDF links were detected (the site may require login or client-side JS rendering).`);
  } else {
    warnings.push(`Dynamic HTML adapter extracted ${rawTenders.length} candidate row(s) from ${targetUrl}.`);
  }

  return {
    status: rawTenders.length > 0 ? 'ok' : 'warning',
    mode: 'generic-http',
    httpStatus,
    foundCount: rawTenders.length,
    rawTenders,
    durationMs: Date.now() - started,
    warnings,
    error: null,
  };
}

let crawlInProgress = false;

export async function runFullCrawl(triggerType = 'manual', maxPagesOverride = 0) {
  if (crawlInProgress) {
    return { alreadyRunning: true, message: 'A crawl run is already in progress.' };
  }
  crawlInProgress = true;
  const cfg = getTendersConfig();
  const db = getTendersDb();
  const runId = Number(
    db.prepare("INSERT INTO crawl_runs (trigger_type, started_at, status) VALUES (?, ?, 'running')")
      .run(triggerType, new Date().toISOString()).lastInsertRowid
  );

  try {
    let totalFound = 0;
    let totalRelevant = 0;
    let totalAdded = 0;
    let totalUpdated = 0;
    let errorPortals = 0;
    let okPortals = 0;
    const portalResults = [];
    const llmCounter = { used: 0 };
    const activePortals = getEffectivePortalsNode();

    for (const portal of activePortals) {
      try {
        let res;
        if (portal.type === 'vupadhi') res = await crawlVupadhiNode(portal, cfg.crawler, maxPagesOverride);
        else if (portal.type === 'apgenco') res = await crawlApgencoNode(portal, cfg.crawler);
        else if (portal.type === 'ts_gateway') res = await crawlTsGatewayNode(portal);
        else res = await crawlGenericHtmlNode(portal, cfg.crawler);

        let pRelevant = 0;
        let pAdded = 0;
        let pUpdated = 0;

        for (const raw of res.rawTenders) {
          totalFound += 1;
          const norm = normalizeRawTender(raw, portal);
          const analyzed = await analyzeTenderWithSharedAi(norm, cfg.llm, llmCounter);
          if (!analyzed.is_relevant) continue;
          totalRelevant += 1;
          pRelevant += 1;
          const saved = upsertTender(db, analyzed);
          if (saved.action === 'added') { totalAdded += 1; pAdded += 1; }
          else { totalUpdated += 1; pUpdated += 1; }
        }

        if (res.status === 'error') errorPortals += 1;
        else okPortals += 1;

        portalResults.push({
          portal: portal.id,
          name: portal.name,
          url: portal.baseUrl,
          status: res.status,
          mode: res.mode,
          httpStatus: res.httpStatus,
          found: res.foundCount,
          relevant: pRelevant,
          added: pAdded,
          updated: pUpdated,
          durationMs: res.durationMs,
          warnings: res.warnings,
          error: res.error,
        });
      } catch (err) {
        errorPortals += 1;
        portalResults.push({
          portal: portal.id,
          name: portal.name,
          url: portal.baseUrl,
          status: 'error',
          mode: 'http',
          httpStatus: null,
          found: 0,
          relevant: 0,
          added: 0,
          updated: 0,
          durationMs: 0,
          warnings: [],
          error: err.message,
        });
      }
    }

    if (totalAdded + totalUpdated > 0) {
      db.exec('DELETE FROM tenders WHERE is_sample = 1');
    }

    const finalStatus = errorPortals > 0 && okPortals === 0
      ? 'failed'
      : (errorPortals > 0 ? 'partial' : 'completed');

    db.prepare(`
      UPDATE crawl_runs SET
        finished_at = ?, status = ?, tenders_found = ?, tenders_relevant = ?,
        tenders_added = ?, tenders_updated = ?, portal_results_json = ?, error_message = ?
      WHERE id = ?
    `).run(
      new Date().toISOString(),
      finalStatus,
      totalFound,
      totalRelevant,
      totalAdded,
      totalUpdated,
      JSON.stringify(portalResults),
      errorPortals > 0 ? `${errorPortals} portal(s) encountered errors.` : null,
      runId
    );

    const finished = hydrateCrawlRun(db.prepare('SELECT * FROM crawl_runs WHERE id = ?').get(runId));
    return { alreadyRunning: false, completed: true, run: finished };
  } finally {
    crawlInProgress = false;
  }
}

// -----------------------------------------------------------------------------
// Schedule & CSV Helpers + HTTP Route Handler for /tenders/api/*
// -----------------------------------------------------------------------------
export function computeNextScheduledRun(cronExpr, tzName = 'Asia/Kolkata') {
  let hours = [10, 14, 18];
  const parts = String(cronExpr || '').trim().split(/\s+/);
  if (parts.length >= 2 && /^\d+(,\d+)*$/.test(parts[1])) {
    const parsed = parts[1].split(',').map((n) => Number.parseInt(n, 10)).filter(Number.isFinite).sort((a, b) => a - b);
    if (parsed.length) hours = parsed;
  }

  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tzName || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const nowParts = Object.fromEntries(fmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
  const curH = Number(nowParts.hour);
  const curM = Number(nowParts.minute);

  let nextHour = hours.find((h) => h > curH || (h === curH && curM === 0));
  let dayLabel = 'Today';
  let dateStr = `${nowParts.year}-${nowParts.month}-${nowParts.day}`;
  if (nextHour === undefined) {
    nextHour = hours[0];
    dayLabel = 'Tomorrow';
    const tom = Object.fromEntries(fmt.formatToParts(new Date(Date.now() + 86400 * 1000)).map((p) => [p.type, p.value]));
    dateStr = `${tom.year}-${tom.month}-${tom.day}`;
  }

  const timeStr = `${String(nextHour).padStart(2, '0')}:00`;
  const tzShort = tzName === 'Asia/Kolkata' ? 'IST' : tzName;
  return {
    label: `${dayLabel}, ${timeStr} ${tzShort}`,
    date: dateStr,
    time: timeStr,
    timezone: tzName,
    schedule: cronExpr,
    slots: hours.map((h) => `${String(h).padStart(2, '0')}:00`),
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = Array.isArray(value) ? value.join('; ') : String(value);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function verifySyncToken(req, expected) {
  if (!expected) return true;
  const h = String(req.headers['x-sync-token'] || '');
  if (h && h === expected) return true;
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ') && auth.slice(7).trim() === expected) return true;
  return false;
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  res.end(JSON.stringify(payload));
}

function queryToObject(searchParams) {
  const obj = {};
  for (const [k, v] of searchParams.entries()) obj[k] = v;
  return obj;
}

export async function handleTendersApi(req, res, urlObj) {
  const cfg = getTendersConfig();
  const db = getTendersDb();
  const method = req.method.toUpperCase();
  const route = urlObj.pathname.replace(/^\/tenders\/api\/?/, '').replace(/\/+$/, '');
  const query = queryToObject(urlObj.searchParams);

  const llmMeta = {
    llmEnabled: cfg.llm.enabled,
    llmProvider: cfg.llm.enabled ? cfg.llm.displayName : null,
    llmModel: cfg.llm.enabled ? cfg.llm.model : null,
    llmSource: cfg.llm.source,
  };

  if (method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  if (route === 'health' && method === 'GET') {
    return sendJson(res, {
      ok: true,
      runtime: `node-${process.version}`,
      dbDriver: 'node:sqlite',
      timezone: cfg.timezone,
      cronSchedule: cfg.cronSchedule,
      ...llmMeta,
      syncProtected: cfg.syncApiToken !== '',
      crawlRunning: crawlInProgress,
      timestamp: new Date().toISOString(),
    });
  }

  if (route === 'portals' && method === 'GET') {
    return sendJson(res, {
      portals: PORTALS.map((p) => ({ id: p.id, name: p.name, url: p.baseUrl })),
    });
  }

  if (route === 'stats' && method === 'GET') {
    const stats = getStats(db, query);
    return sendJson(res, {
      ...stats,
      nextScheduledRun: computeNextScheduledRun(cfg.cronSchedule, cfg.timezone),
      crawlRunning: crawlInProgress,
      syncProtected: cfg.syncApiToken !== '',
      ...llmMeta,
    });
  }

  if (route === 'tenders/export.csv' && method === 'GET') {
    const rows = exportTenders(db, query);
    const today = new Date().toISOString().slice(0, 10);
    const headers = [
      'ID', 'Published Date', 'Tender ID', 'Reference No', 'Department', 'Organization',
      'Title', 'AI Summary', 'Primary Category', 'Category Tags', 'Estimated Value (INR)',
      'EMD Amount (INR)', 'Document Fee (INR)', 'Closing Date', 'Opening Date',
      'Location', 'Tender Type', 'Status', 'Source Portal', 'Source URL', 'Scraped At',
    ];
    const lines = [headers.join(',')];
    for (const t of rows) {
      lines.push([
        t.id, t.published_date, t.tender_id, t.reference_no,
        t.department, t.organization, t.title, t.ai_summary,
        t.primary_category, t.category_tags, t.estimated_value,
        t.emd_amount, t.document_fee, t.closing_date, t.opening_date,
        t.location, t.tender_type, t.status, t.source_portal,
        t.source_url, t.scraped_at,
      ].map(escapeCsvCell).join(','));
    }
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gov-tenders-${today}.csv"`,
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end('\uFEFF' + lines.join('\r\n') + '\r\n');
  }

  if (route === 'tenders' && method === 'GET') {
    return sendJson(res, listTenders(db, query));
  }

  const idMatch = route.match(/^tenders\/(\d+)$/);
  if (idMatch && method === 'GET') {
    const tender = getTenderById(db, Number(idMatch[1]));
    if (!tender) return sendJson(res, { error: 'Tender not found' }, 404);
    return sendJson(res, tender);
  }

  if (route === 'crawl/runs' && method === 'GET') {
    return sendJson(res, {
      crawlRunning: crawlInProgress,
      runs: listCrawlRuns(db, query.limit || 20),
    });
  }

  if (route === 'crawl/sync' && method === 'POST') {
    if (!verifySyncToken(req, cfg.syncApiToken)) {
      return sendJson(res, { error: 'Unauthorized. Provide a valid x-sync-token header or Bearer token.' }, 401);
    }
    if (crawlInProgress) {
      return sendJson(res, { alreadyRunning: true, message: 'A crawl run is already in progress.' }, 409);
    }
    if (query.async === 'true') {
      runFullCrawl('manual', 2).catch((err) => {
        console.error('[tenders] Async crawl failed:', err.message);
      });
      return sendJson(res, { started: true, message: 'Crawl started in background. Poll /tenders/api/crawl/runs for status.' }, 202);
    }
    const result = await runFullCrawl('manual', 2);
    return sendJson(res, result, 200);
  }

  return sendJson(res, { error: 'API route not found' }, 404);
}
