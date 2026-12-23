# TalentLens AI — Visual IT Solutions Pvt Ltd (`https://refrly.com`)

**TalentLens AI** is a lightweight, production-ready recruitment intelligence and resume branding platform built for **Visual IT Solutions Pvt Ltd** (Hyderabad, India — `visualit.in`), architected specifically for straightforward deployment on **ResellerClub cPanel Shared Hosting**.

---

## Key Capabilities

- **Brand & Home Portal**: Presents Visual IT Solutions Pvt Ltd's 5-stage IT recruitment, consulting, AI/ML/RPA, and staffing workflow with dedicated **User Login** and **Admin Login** portals, PBKDF2-SHA256 password hashing, HttpOnly session tokens, and strict role guards.
- **Admin Portal**:
  1. **Dashboard**: Live KPI cards (Total JDs, Total Resumes, Average Match %, Active Users, API Provider Status), match distribution chart, recent screenings, and CSV KPI export.
  2. **User Control**: Create, activate/deactivate, reset passwords, delete accounts, with search, role/status filters, and pagination.
  3. **LLM Provider & API Key Manager**: Manage `Google Gemini` (default active), `OpenAI`, `Anthropic Claude`, and custom OpenAI-compatible providers. Encrypts saved API keys at rest with **AES-256-GCM**, supports `.env` fallbacks, live **Test API** verification, and never exposes raw saved keys.
  4. **Uploaded JDs Table**: View, edit, delete, search, filter, paginate, and export CSV for all parsed Job Descriptions (company, role, top skills, required experience, offered package/CTC, upload date).
  5. **Uploaded Resumes & Full Insights**: View, edit, delete, search, filter, paginate, and export CSV across all screened resumes with a slide-over **Full Resume Insight Drawer** and downloadable printable HTML/JSON reports.
- **User Portal**:
  1. **Resume Screening**: Upload 1 JD (PDF/DOCX/TXT) and multiple resumes (PDF/DOCX/TXT). Executes real LLM calls via the active Admin provider (zero mock/fake scoring; returns clear errors if unconfigured or upstream fails) to synthesize a **6-perspective technical evaluation**:
     - Recruiter / Talent Acquisition Partner
     - Hiring Manager (Technical / Functional Lead)
     - Peer / Panel Interviewers
     - Shadow / Observer
     - Executive / Leadership Sponsor (CTO, VP, or CEO)
     - Bar Raiser / Calibration Representative
  2. **Resume Edit**: Batch upload resumes (PDF/DOCX/TXT) with:
     - **Remove Personal Details**: Redacts **only** last name (preserving first/given name), phone numbers, email addresses, and LinkedIn URLs/details — keeping work history, education, projects, and skills intact.
     - **Add Visual IT Solutions Logo**: Stamps the swappable Visual IT Solutions Pvt Ltd logo cleanly onto the header of exported DOCX and PDF documents.
     - Click any item in the **Updated Resumes** list to download the processed file immediately.

---

## Architecture & Directory Structure

```text
├── index.html                    # Lightweight HTML5 + Tailwind + Vanilla JS SPA
├── .htaccess                     # ResellerClub Apache/cPanel routing & security rules
├── .env.example                  # Environment & encryption key template
├── server.mjs                    # Optional zero-dependency Node.js 22+ runtime
├── assets/
│   ├── css/app.css               # Enterprise UI styles
│   ├── images/
│   │   ├── visual-it-logo.svg    # Swappable UI brand logo
│   │   └── visual-it-logo.png    # Swappable PNG logo stamped into DOCX & PDF headers
│   └── js/                       # Modular Vanilla JS (api.js, ui.js, admin.js, user.js, app.js)
├── api/
│   ├── index.php                 # Primary ResellerClub PHP 8+ / PDO SQLite REST API
│   ├── .htaccess                 # Routes /api/* to api/index.php & blocks /api/src
│   └── src/                      # Config, Crypto (AES-256-GCM), Database, Auth, DocumentParser,
│                                 # PdfGenerator, ResumeEditor, LlmClient, ScreeningService
├── database/
│   ├── schema.sql                # SQLite schema (users, user_sessions, llm_providers,
│   │                             # job_descriptions, resumes, screening_insights, edited_resumes, app_settings)
│   ├── migrate.php               # Idempotent PHP CLI migration & seed script
│   └── migrate.mjs               # Idempotent Node.js migration & seed script
└── storage/
    ├── .htaccess                 # Denies all direct web access
    ├── database/                 # SQLite DB file (talentlens.sqlite)
    ├── uploads/                  # Uploaded JDs & resumes
    └── edited/                   # Processed/redacted/branded resumes
```

---

## Deployment on ResellerClub Hosting (Recommended: cPanel PHP 8.1+ / PDO SQLite)

Standard ResellerClub Linux Shared Hosting (cPanel) runs Apache + PHP 8.1/8.2/8.3 with `pdo_sqlite`, `openssl`, `curl`, `zip`, `mbstring`, and `zlib` built in — **no Composer install, no build step, and no daemon process required**.

### Step 1 — Upload Application Files
1. Log into your **ResellerClub cPanel** for `refrly.com`.
2. Open **File Manager** and navigate to `public_html/` (or the document root mapped to `refrly.com`).
3. Upload all project files (preserving hidden files `.htaccess` and `.env.example`).
4. Ensure `storage/`, `storage/database/`, `storage/uploads/jds/`, `storage/uploads/resumes/`, and `storage/edited/` exist and are writable (`chmod 750` or `755`).

### Step 2 — Enable Required PHP Extensions in cPanel
1. In cPanel, open **Select PHP Version** (or **MultiPHP Manager**).
2. Select **PHP 8.1, 8.2, or 8.3**.
3. Verify these standard extensions are checked: `pdo_sqlite`, `sqlite3`, `openssl`, `curl`, `zip`, `mbstring`, `zlib`.
4. Under **MultiPHP INI Editor**, set `upload_max_filesize = 25M`, `post_max_size = 64M`, `max_execution_time = 180` (for large batch resume screening).

### Step 3 — Configure `.env` and Encryption Key
1. Copy `.env.example` to `.env` in `public_html/.env` (the included `.htaccess` strictly blocks direct web access to `.env`).
2. Generate a strong 64-character hex encryption key (via cPanel Terminal or locally):
   ```bash
   openssl rand -hex 32
   ```
3. Paste it into `APP_ENCRYPTION_KEY` in `.env`.
4. *(Recommended for shared hosting)* Move `DB_PATH` outside `public_html` (e.g., `DB_PATH="/home/yourcpaneluser/talentlens_data/talentlens.sqlite"`) for an extra layer of isolation.
5. *(Optional)* Set `GEMINI_API_KEY` or `OPENAI_API_KEY` in `.env`, **or** add and encrypt them directly inside **Admin Portal → LLM Provider & Keys**.
6. Uncomment the HTTPS redirect lines in `.htaccess` once SSL/AutoSSL is enabled on `https://refrly.com`.

### Step 4 — Initialize SQLite Database
The API automatically creates and seeds the SQLite database on the first request, or you can run the migration script explicitly via cPanel Terminal / SSH:
```bash
php database/migrate.php
```

### Step 5 — Sign In & Rotate Default Passwords
Default seeded accounts (configured via `.env` on initial bootstrap):
- **Admin Login** (`https://refrly.com/#/admin-login`):
  - Email: `admin@refrly.com`
  - Password: `Admin@1234`
- **User Login** (`https://refrly.com/#/user-login`):
  - Email: `recruiter@refrly.com`
  - Password: `User@1234`

> **Security Action**: Immediately reset both default passwords in **Admin Portal → User Control** after your first login.

### Step 6 — Configure Your Active LLM Key
1. Sign in to **Admin Portal → LLM Provider & Keys**.
2. Click **Edit / Key** on **Google Gemini** (active by default) or another provider, paste your API key, and click **Save Provider**.
3. Click **Test API** to confirm live connectivity and latency before screening resumes.

---

## Alternative Deployment: ResellerClub cPanel "Setup Node.js App" or Local Development

If your ResellerClub hosting plan includes **Setup Node.js App** (Node.js 22+) or you want to run locally without PHP:

```bash
# 1. Copy environment config
cp .env.example .env

# 2. Run SQLite migration & seed (optional — auto-runs on boot)
node database/migrate.mjs

# 3. Start the zero-dependency server (defaults to http://127.0.0.1:3080)
node server.mjs
```

Both `api/index.php` (PHP) and `server.mjs` (Node.js) share the **exact same SQLite schema, password hash format (`pbkdf2_sha256`), AES-256-GCM key encryption format, and REST API contract**.

---

## Swapping the Visual IT Solutions Logo

Replace either or both files with your official brand artwork (no code changes needed):
- **Web UI Logo**: `assets/images/visual-it-logo.svg`
- **Exported DOCX & PDF Header Stamp**: `assets/images/visual-it-logo.png` (recommended 480×100 px 8-bit RGB/RGBA PNG on white or transparent background)

---

## Security Highlights
- **No Raw API Key Exposure**: Stored LLM API keys are encrypted using AES-256-GCM (`APP_ENCRYPTION_KEY`) and API responses return only masked previews (`AIza••••••9xQ2`).
- **Role-Guarded Endpoints**: All `/api/admin/*` routes enforce `role === 'admin'`; `/api/user/*` routes require an active authenticated session.
- **Direct Access Protection**: `.htaccess` rules block web requests to `.env`, `storage/`, `database/`, `runtime/`, `api/src/`, and `.sqlite`/`.sql` files.
- **Strict Grounded Screening**: Zero fake/mock scoring; if no valid API key is configured or an upstream LLM call fails, the UI surfaces the exact actionable error.
