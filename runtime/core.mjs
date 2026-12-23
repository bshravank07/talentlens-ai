import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

let envCache = null;
export function loadEnv() {
  if (envCache) return envCache;
  envCache = {};
  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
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
      envCache[k] = v;
    }
  }
  return envCache;
}

export function getConfig(key, fallback = '') {
  const env = loadEnv();
  if (process.env[key] && process.env[key] !== '') return process.env[key];
  if (env[key] && env[key] !== '') return env[key];
  return fallback;
}

export function getDbPath() {
  const p = getConfig('DB_PATH', 'storage/database/talentlens.sqlite');
  return path.isAbsolute(p) ? p : path.join(ROOT_DIR, p);
}

// AES-256-GCM matching PHP Crypto.php format: v1:base64(iv):base64(tag):base64(ct)
function getAesKey() {
  const raw = getConfig('APP_ENCRYPTION_KEY', 'talentlens-default-dev-key-change-me');
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptSecret(plaintext) {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(payload) {
  if (!payload) return '';
  const parts = String(payload).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return '';
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ct = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getAesKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function maskSecret(secret) {
  if (!secret) return '';
  if (secret.length <= 8) return '•'.repeat(secret.length);
  return `${secret.slice(0, 4)}••••••${secret.slice(-4)}`;
}

// PBKDF2-SHA256 password hash matching PHP Crypto.php
export function hashPassword(password) {
  const iterations = 120000;
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return `pbkdf2_sha256$${iterations}$${salt}$${derived.toString('base64')}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('pbkdf2_sha256$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  const salt = parts[2];
  const expected = Buffer.from(parts[3], 'base64');
  const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

export function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

let dbInstance = null;
export function getDb() {
  if (dbInstance) return dbInstance;
  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  dbInstance = db;
  migrateAndSeed(db);
  return db;
}

export function migrateAndSeed(db) {
  const schemaPath = path.join(ROOT_DIR, 'database', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(sql);

  const seeded = { users: 0, providers: 0 };
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount === 0) {
    const ins = db.prepare('INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)');
    ins.run('Visual IT Admin', getConfig('SEED_ADMIN_EMAIL', 'admin@refrly.com'), hashPassword(getConfig('SEED_ADMIN_PASSWORD', 'Admin@1234')), 'admin');
    ins.run('Talent Recruiter', getConfig('SEED_USER_EMAIL', 'recruiter@refrly.com'), hashPassword(getConfig('SEED_USER_PASSWORD', 'User@1234')), 'user');
    seeded.users = 2;
  }

  const provCount = db.prepare('SELECT COUNT(*) AS cnt FROM llm_providers').get().cnt;
  if (provCount === 0) {
    const defKey = getConfig('LLM_PROVIDER', 'gemini').toLowerCase();
    const defaults = [
      ['gemini', 'Google Gemini', 'gemini', 'https://generativelanguage.googleapis.com/v1beta', getConfig('GEMINI_MODEL', 'gemini-3.5-flash-lite'), 'GEMINI_API_KEY', defKey === 'gemini' ? 1 : 0],
      ['openai', 'OpenAI', 'openai', 'https://api.openai.com/v1', getConfig('OPENAI_MODEL', 'gpt-4o-mini'), 'OPENAI_API_KEY', defKey === 'openai' ? 1 : 0],
      ['anthropic', 'Anthropic Claude', 'anthropic', 'https://api.anthropic.com/v1', getConfig('ANTHROPIC_MODEL', 'claude-3-5-sonnet-latest'), 'ANTHROPIC_API_KEY', defKey === 'anthropic' ? 1 : 0],
    ];
    if (!defaults.some((d) => d[6] === 1)) defaults[0][6] = 1;
    const ins = db.prepare('INSERT INTO llm_providers (provider_key, display_name, provider_type, api_base_url, model_name, env_key_name, is_enabled, is_active) VALUES (?, ?, ?, ?, ?, ?, 1, ?)');
    for (const d of defaults) {
      ins.run(...d);
      seeded.providers++;
    }
  }
  return seeded;
}

export function isoNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
