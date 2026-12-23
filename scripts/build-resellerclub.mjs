import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeZip } from '../runtime/zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ZIP_PATH = path.join(ROOT, 'talentlens-ai-resellerclub.zip');

// Files & folders strictly required for ResellerClub cPanel PHP 8+ / PDO SQLite hosting
const INCLUDE_FILES = [
  'index.html',
  '.htaccess',
  '.user.ini',
  '.env.example',
  'README.md',
  'api/index.php',
  'api/.htaccess',
  'config/limitations.php',
  'config/limitations.js',
  'database/schema.sql',
  'database/migrate.php',
  'storage/.htaccess',
];

const INCLUDE_DIRS = [
  'assets',
  'api/src',
  'tenders',
];

const EXCLUDED_BASENAMES = new Set([
  '.env',
  'crawl.lock',
  'tenders.db-wal',
  'tenders.db-shm',
]);

const zipEntries = new Map();

for (const rel of INCLUDE_FILES) {
  zipEntries.set(rel, fs.readFileSync(path.join(ROOT, rel)));
}

function addDir(relDir) {
  const fullDir = path.join(ROOT, relDir);
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    if (EXCLUDED_BASENAMES.has(entry.name)) continue;
    const rel = path.posix.join(relDir.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) addDir(rel);
    else zipEntries.set(rel, fs.readFileSync(path.join(ROOT, rel)));
  }
}
for (const d of INCLUDE_DIRS) addDir(d);

// Add empty writable storage directories (no local dev TalentLens DB or test uploads included)
for (const sub of ['storage/database/.gitkeep', 'storage/uploads/jds/.gitkeep', 'storage/uploads/resumes/.gitkeep', 'storage/edited/.gitkeep']) {
  zipEntries.set(sub, Buffer.alloc(0));
}

// Generate production .env in-memory with a fresh 64-char hex AES-256-GCM encryption key
const freshKey = crypto.randomBytes(32).toString('hex');
const envTemplate = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
const prodEnv = envTemplate
  .replace('change-this-to-a-64-character-random-hex-string-before-production', freshKey)
  .replace(/^PORT=.*$/m, '# PORT not used on Apache/PHP cPanel hosting');
zipEntries.set('.env', Buffer.from(prodEnv, 'utf8'));

// Add quick ResellerClub deployment & cPanel cron checklist inside the ZIP
const deployTxt = `TALENTLENS AI + GOVTENDER AI — RESELLERCLUB CPANEL QUICK PUBLISH GUIDE (https://refrly.com)
================================================================================================

1. UPLOAD & EXTRACT
   - Open ResellerClub cPanel -> File Manager -> public_html/
   - Upload talentlens-ai-resellerclub.zip, Extract it, then delete the ZIP.
   - Verify hidden files (.htaccess, .env, .user.ini, tenders/.htaccess) are visible.
   - Ensure writable permissions (0755) on storage/ and tenders/data/ (and 0644/0664 on tenders/data/tenders.db).

2. VERIFY PHP VERSION (cPanel -> Select PHP Version / MultiPHP Manager)
   - Set PHP version to 8.1, 8.2, or 8.3 (8.0+ supported).
   - Enable extensions: pdo_sqlite, sqlite3, openssl, curl, dom/xml, zip, mbstring, zlib.

3. VERIFY HEALTH CHECKS & SECURITY
   - TalentLens AI:  https://refrly.com/api/health
   - GovTender AI:   https://refrly.com/tenders/api/health
   - Tenders UI:     https://refrly.com/tenders/
   - Security (MUST return 403 Forbidden):
       https://refrly.com/.env
       https://refrly.com/tenders/.env
       https://refrly.com/tenders/data/tenders.db
       https://refrly.com/storage/database/talentlens.sqlite

4. FIRST LOGIN & SHARED LLM API CONFIGURATION
   - Admin Login: https://refrly.com/#/admin-login (admin@refrly.com / Admin@1234)
   - User Login:  https://refrly.com/#/user-login  (recruiter@refrly.com / User@1234)
   - Immediately rotate both default passwords in Admin -> User Control.
   - Add & test your active LLM API key in Admin -> LLM Provider & Keys.
   - GovTender AI (/tenders) automatically reuses that EXACT same active LLM provider,
     model, and encrypted API key (with deterministic keyword/regex fallback if unconfigured).

5. OPTIONAL: PROTECT "SYNC NOW" ON /tenders
   - Copy tenders/.env.example to tenders/.env and set SYNC_API_TOKEN=your-strong-secret.

6. SET UP AUTOMATED TENDER CRAWLING (10:00 AM, 2:00 PM, 6:00 PM IST)
   - In cPanel -> Advanced -> Cron Jobs, add:
       Minute:   0
       Hour:     10,14,18
       Day:      *
       Month:    *
       Weekday:  *
     (If your cPanel server clock is UTC instead of IST +05:30, use Minute=30, Hour=4,8,12.)
   - Command (replace YOUR_CPANEL_USER with your actual cPanel username):
       /usr/local/bin/php /home/YOUR_CPANEL_USER/public_html/tenders/cron/crawl.php >> /home/YOUR_CPANEL_USER/gov-tender-cron.log 2>&1
`;
zipEntries.set('DEPLOY_RESELLERCLUB.txt', Buffer.from(deployTxt, 'utf8'));

const zipBuf = writeZip(zipEntries);
fs.writeFileSync(ZIP_PATH, zipBuf);

console.log(`Built clean ResellerClub ZIP: ${ZIP_PATH} (${(zipBuf.length / 1024).toFixed(1)} KB, ${zipEntries.size} files)`);
