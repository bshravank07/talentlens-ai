-- TalentLens AI — Visual IT Solutions Pvt Ltd (https://refrly.com)
-- SQLite Database Schema (Compatible with PHP PDO_SQLITE & Node.js node:sqlite)

PRAGMA foreign_keys = ON;

-- 1. Users table (Admins & Standard Recruiters/Users)
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')) DEFAULT 'user',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    last_login_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);

-- Session tokens table (opaque tokens stored as SHA-256 hashes)
CREATE TABLE IF NOT EXISTS user_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    ip_address TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON user_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);

-- 2. LLM Providers & Encrypted API Key Manager
CREATE TABLE IF NOT EXISTS llm_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_key TEXT NOT NULL UNIQUE COLLATE NOCASE, -- e.g. 'gemini', 'openai', 'anthropic', 'custom-1'
    display_name TEXT NOT NULL,
    provider_type TEXT NOT NULL CHECK (provider_type IN ('gemini', 'openai', 'anthropic', 'openai_compatible')),
    api_base_url TEXT NOT NULL,
    model_name TEXT NOT NULL,
    env_key_name TEXT,                                -- e.g. 'GEMINI_API_KEY', 'OPENAI_API_KEY'
    api_key_encrypted TEXT,                           -- AES-256-GCM encrypted payload (never exposed raw)
    api_key_masked TEXT,                              -- e.g. 'AIza••••••9xQ2'
    is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
    last_tested_at TEXT,
    last_test_status TEXT,                            -- 'ok' | 'error' | null
    last_test_message TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_llm_active ON llm_providers(is_active, is_enabled);

-- 3. Uploaded Job Descriptions
CREATE TABLE IF NOT EXISTS job_descriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uploaded_by INTEGER,
    original_filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    file_ext TEXT NOT NULL,
    company_name TEXT NOT NULL DEFAULT 'Not Specified',
    role_title TEXT NOT NULL DEFAULT 'Untitled Role',
    top_skills_json TEXT NOT NULL DEFAULT '[]',        -- JSON array of strings
    required_experience_years REAL,                    -- numeric years (e.g. 5.0)
    required_experience_label TEXT DEFAULT 'Not Specified',
    offered_package TEXT DEFAULT 'Not Specified',      -- e.g. '18 - 24 LPA' or '$120k - $140k'
    location TEXT DEFAULT 'Not Specified',
    employment_type TEXT DEFAULT 'Full-Time',
    domain_context TEXT DEFAULT '',
    raw_text TEXT NOT NULL,
    parsed_json TEXT NOT NULL DEFAULT '{}',
    llm_provider_used TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_jd_company ON job_descriptions(company_name);
CREATE INDEX IF NOT EXISTS idx_jd_created ON job_descriptions(created_at DESC);

-- 4. Uploaded Resumes (linked to a JD)
CREATE TABLE IF NOT EXISTS resumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jd_id INTEGER NOT NULL,
    uploaded_by INTEGER,
    original_filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    file_ext TEXT NOT NULL,
    candidate_name TEXT NOT NULL DEFAULT 'Unknown Candidate',
    candidate_email TEXT DEFAULT '',
    candidate_phone TEXT DEFAULT '',
    candidate_linkedin TEXT DEFAULT '',
    candidate_experience_years REAL,
    candidate_experience_label TEXT DEFAULT 'Not Specified',
    current_role TEXT DEFAULT '',
    match_percentage REAL NOT NULL DEFAULT 0,
    raw_text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (jd_id) REFERENCES job_descriptions(id) ON DELETE CASCADE,
    FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_resumes_jd ON resumes(jd_id);
CREATE INDEX IF NOT EXISTS idx_resumes_match ON resumes(match_percentage DESC);
CREATE INDEX IF NOT EXISTS idx_resumes_created ON resumes(created_at DESC);

-- 5. Multi-Perspective Screening Insights (1:1 per screened resume)
CREATE TABLE IF NOT EXISTS screening_insights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resume_id INTEGER NOT NULL UNIQUE,
    jd_id INTEGER NOT NULL,
    match_percentage REAL NOT NULL,
    overall_verdict TEXT NOT NULL DEFAULT '',
    executive_summary TEXT NOT NULL DEFAULT '',
    perspectives_json TEXT NOT NULL DEFAULT '{}',       -- 6 structured stakeholder perspectives
    key_gaps_json TEXT NOT NULL DEFAULT '[]',           -- JSON array
    bonus_skills_json TEXT NOT NULL DEFAULT '[]',       -- JSON array
    additional_skills_required_json TEXT NOT NULL DEFAULT '[]', -- JSON array
    gap_closing_plan_json TEXT NOT NULL DEFAULT '[]',   -- JSON array of actionable steps
    llm_provider_key TEXT NOT NULL DEFAULT '',
    llm_model_name TEXT NOT NULL DEFAULT '',
    raw_llm_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (resume_id) REFERENCES resumes(id) ON DELETE CASCADE,
    FOREIGN KEY (jd_id) REFERENCES job_descriptions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_insights_jd ON screening_insights(jd_id);

-- 6. Edited / Redacted / Branded Resumes
CREATE TABLE IF NOT EXISTS edited_resumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    original_filename TEXT NOT NULL,
    output_filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    output_ext TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL DEFAULT 0,
    remove_personal_details INTEGER NOT NULL DEFAULT 0 CHECK (remove_personal_details IN (0, 1)),
    add_company_logo INTEGER NOT NULL DEFAULT 0 CHECK (add_company_logo IN (0, 1)),
    detected_first_name TEXT DEFAULT '',
    redaction_summary_json TEXT NOT NULL DEFAULT '{}',  -- counts & types redacted without storing raw PII
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_edited_user ON edited_resumes(user_id);
CREATE INDEX IF NOT EXISTS idx_edited_created ON edited_resumes(created_at DESC);

-- 7. Application Settings (Admin-configurable upload & operational limits)
CREATE TABLE IF NOT EXISTS app_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- 8. Admin-managed Tender Portals (powers "All Portals" dropdown in Tenders)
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

CREATE INDEX IF NOT EXISTS idx_tender_portals_enabled ON tender_portals(is_enabled, sort_order);

-- 9. Admin-managed Tender Categories (powers "All Categories" dropdown in Tenders)
CREATE TABLE IF NOT EXISTS tender_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tender_categories_enabled ON tender_categories(is_enabled, sort_order);

-- 10. Resume Bank — Encrypted Gmail / IMAP Ingestion Settings & Adaptive Batch State
CREATE TABLE IF NOT EXISTS resume_bank_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    gmail_username TEXT NOT NULL DEFAULT '',
    gmail_password_encrypted TEXT,                      -- AES-256-GCM encrypted (never returned raw)
    gmail_password_masked TEXT,
    imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_folder TEXT NOT NULL DEFAULT 'INBOX',
    auth_mode TEXT NOT NULL DEFAULT 'app_password',     -- 'app_password' | 'oauth'
    initial_batch_size INTEGER NOT NULL DEFAULT 10,
    current_batch_size INTEGER NOT NULL DEFAULT 10,
    min_batch_size INTEGER NOT NULL DEFAULT 2,
    concurrency INTEGER NOT NULL DEFAULT 1,
    inter_item_delay_ms INTEGER NOT NULL DEFAULT 1200,
    inter_batch_delay_ms INTEGER NOT NULL DEFAULT 5000,
    worker_status TEXT NOT NULL DEFAULT 'idle',         -- 'idle' | 'running' | 'paused' | 'cooldown'
    is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0, 1)),
    cooldown_until TEXT,                                -- ISO timestamp (+4h on crash/5xx/timeout)
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_error_at TEXT,
    last_backoff_reason TEXT,
    last_sync_at TEXT,
    last_uid_seen INTEGER NOT NULL DEFAULT 0,
    active_job_id INTEGER,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- 11. Resume Bank — Canonical Deduplicated Resumes (stored outside web root in storage/resume-bank/)
CREATE TABLE IF NOT EXISTS resume_bank_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_name TEXT NOT NULL DEFAULT 'Unknown Candidate',
    phone_raw TEXT NOT NULL DEFAULT '',
    phone_normalized TEXT NOT NULL DEFAULT '',          -- digits (last 10 when >=10 digits)
    email_raw TEXT NOT NULL DEFAULT '',
    email_normalized TEXT NOT NULL DEFAULT '',          -- lowercase trimmed
    technology TEXT NOT NULL DEFAULT '',                -- primary tech stack / domain
    skills_json TEXT NOT NULL DEFAULT '[]',             -- JSON array of normalized skills
    skills_text TEXT NOT NULL DEFAULT '',               -- comma-separated for search/sort
    source TEXT NOT NULL DEFAULT 'gmail',               -- 'gmail' | 'upload' | 'csv'
    source_ref TEXT NOT NULL DEFAULT '',                -- email subject/sender or upload filename
    file_format TEXT NOT NULL DEFAULT '',               -- 'pdf' | 'docx' | 'doc' | 'csv' | 'txt' | 'email'
    original_filename TEXT NOT NULL DEFAULT '',
    stored_filename TEXT NOT NULL DEFAULT '',
    stored_path TEXT NOT NULL DEFAULT '',
    file_size_bytes INTEGER NOT NULL DEFAULT 0,
    source_date TEXT NOT NULL,                          -- email/file date used for keep-latest dedup
    parse_method TEXT NOT NULL DEFAULT 'heuristic',     -- 'gemini' | 'heuristic' | 'csv'
    parse_notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',              -- 'active' | 'archived'
    replaced_by_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_rb_status_date ON resume_bank_items(status, source_date DESC);
CREATE INDEX IF NOT EXISTS idx_rb_email_norm ON resume_bank_items(email_normalized);
CREATE INDEX IF NOT EXISTS idx_rb_phone_norm ON resume_bank_items(phone_normalized);
CREATE INDEX IF NOT EXISTS idx_rb_tech ON resume_bank_items(technology);
CREATE INDEX IF NOT EXISTS idx_rb_source ON resume_bank_items(source);

-- 12. Resume Bank — Sync Jobs / Worker Audit Log
CREATE TABLE IF NOT EXISTS resume_bank_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_type TEXT NOT NULL DEFAULT 'manual',        -- 'manual' | 'daemon' | 'cron' | 'upload'
    status TEXT NOT NULL DEFAULT 'running',             -- 'running' | 'completed' | 'paused' | 'failed' | 'cooldown'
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
