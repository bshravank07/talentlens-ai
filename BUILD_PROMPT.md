# Master Build Prompt — TalentLens AI & GovTender AI (`refrly.com`)

> [!IMPORTANT]
> **Prompt Document Metadata & Versioning**
> - **Prompt Version:** `v1.0.0`
> - **Application Version:** `1.0.0` (`talentlens-ai`)
> - **Created Date & Time:** `2026-12-23 22:42:11 IST (UTC+05:30)` (`2026-12-23T22:42:11+05:30`)
> - **Organization / Domain:** Visual IT Solutions Pvt Ltd (Hyderabad, India — `https://visualit.in`) · Deployment Domain: `https://refrly.com`
> - **Target Architecture:** Zero-dependency dual-runtime parity (ResellerClub cPanel Apache + PHP 8.1+/PDO SQLite **AND** Node.js 22+ `node:sqlite`)
>
> | Version | Date & Time (IST) | Summary |
> | :--- | :--- | :--- |
> | `v1.0.0` | `2026-12-23 22:42:11 +05:30` | Initial complete specification capturing TalentLens AI (Home, Auth, 5-tab Admin Portal, 2-tab User Portal, 6-Perspective LLM Screening, In-Place DOCX/PDF Invisible Redaction & Company Profile Page Branding, Limitations Guardrails) + GovTender AI (`/tenders` AP & Telangana Tender Radar) + ResellerClub cPanel packaging. |

---

> [!TIP]
> **How to use this prompt in the future:** Copy everything inside the section below (starting from `BUILD SPECIFICATION PROMPT`) into a fresh workspace with an AI coding agent to recreate the exact application with full features, identical UI, and complete dual-runtime functionality. Update the version badge and changelog table whenever you evolve the specification.

---

# BUILD SPECIFICATION PROMPT (v1.0.0 — 2026-12-23 22:42:11 IST)

You are building **TalentLens AI** and its integrated **GovTender AI (`/tenders`)** module for **Visual IT Solutions Pvt Ltd** (Hyderabad, India — `visualit.in`), deployed at `https://refrly.com`.

Build the entire web application from scratch with **exact UI parity, complete features, zero external package dependencies (`npm install` / Composer NOT required), and dual-runtime parity**:
1. **Primary Production Runtime (ResellerClub Linux cPanel Shared Hosting):** Apache + PHP 8.1/8.2/8.3 using only built-in extensions (`pdo_sqlite`, `sqlite3`, `openssl`, `curl`, `dom`, `zip`, `mbstring`, `zlib`).
2. **Local / Node.js App Runtime:** Zero-dependency Node.js `>=22.0.0` ES Modules (`"type": "module"`) using built-in `node:http`, `node:sqlite` (`DatabaseSync`), `node:crypto`, `node:zlib`, `node:fs`, `node:path`, and native `fetch`.

Both runtimes **must share the exact same**:
- SQLite schemas (`storage/database/talentlens.sqlite` and `tenders/data/tenders.db`)
- Password hash format (`pbkdf2_sha256$120000$<hexSalt>$<base64DerivedKey>`)
- Encryption format (`v1:<base64Iv>:<base64Tag>:<base64Ciphertext>` via AES-256-GCM)
- REST API contracts, HTTP status codes, and machine-readable error codes
- Upload/batch/size/truncation limitations configuration

---

## 1. Repository & Directory Structure

Create the exact directory and file structure below:

```text
├── index.html                           # TalentLens AI SPA shell (HTML5 + Tailwind CDN + Vanilla JS)
├── package.json                         # ESM project config & npm scripts (zero dependencies)
├── .env.example                         # Environment template (app, encryption key, LLM defaults, limits)
├── .htaccess                            # Apache security rules, /api/* rewrite, PHP upload limits
├── .user.ini                            # PHP-FPM shared hosting upload/memory/timeout limits
├── server.mjs                           # Zero-dependency Node.js 22+ server (serves SPA, /api/*, /tenders/*)
├── README.md                            # Architecture, deployment, logo swap & security docs
├── api/
│   ├── .htaccess                        # Routes /api/* to api/index.php; blocks /api/src
│   ├── index.php                        # PHP 8+ REST API front controller
│   └── src/
│       ├── Auth.php                     # Session tokens (SHA-256), cookies, Bearer auth, role guards
│       ├── Config.php                   # .env loader & config resolver
│       ├── Crypto.php                   # AES-256-GCM encryption/decryption, masking, PBKDF2-SHA256
│       ├── Database.php                 # PDO SQLite connection, WAL/FK pragmas, auto-migrate & seed
│       ├── DocumentParser.php           # Pure-PHP PDF/DOCX/TXT text extraction
│       ├── LlmClient.php                # Gemini, OpenAI, Anthropic & OpenAI-compatible JSON client
│       ├── PdfGenerator.php             # Pure-PHP PDF 1.4 generator with embedded PNG & company page
│       ├── Response.php                 # JSON output, error helpers, JSON body parser
│       ├── ResumeEditor.php             # In-place DOCX/PDF color-matched redaction & company page branding
│       └── ScreeningService.php         # JD parser & 6-perspective resume evaluator prompts & normalizers
├── assets/
│   ├── css/app.css                      # Enterprise UI refinements, tables, dropzones, animations, scrollbars
│   ├── images/
│   │   ├── visual-it-logo.svg           # Swappable brand logo SVG (#015CA2 blue + #FF6300 orange)
│   │   └── visual-it-logo.png           # Swappable 8-bit RGB/RGBA PNG logo stamped on branded resume page
│   └── js/
│       ├── api.js                       # Fetch client, Bearer + cookie auth, gateway error mapping, file download
│       ├── app.js                       # Hash SPA router, Top Nav state, Home page, User/Admin Login pages
│       ├── ui.js                        # Toasts, Modals, Blocking Alert, Limitations Modal, Full Insight Drawer, CSV/HTML/JSON export
│       ├── admin.js                     # 5-tab Admin Portal (Dashboard, Users, LLM Providers, JDs, Resumes)
│       └── user.js                      # 2-tab User Portal (Resume Screening & Resume Edit)
├── config/
│   ├── limitations.js                   # Frontend single source of truth + magic-byte file validator + 5 limitation sections
│   ├── limitations.mjs                  # Node.js backend limitations & buffer validator (mirrors PHP)
│   └── limitations.php                  # PHP backend limitations & uploaded file validator
├── database/
│   ├── schema.sql                       # SQLite schema for TalentLens AI (7 tables + indexes)
│   ├── migrate.php                      # CLI idempotent migration & seed script (PHP)
│   └── migrate.mjs                      # CLI idempotent migration & seed script (Node.js)
├── runtime/
│   ├── core.mjs                         # Node .env loader, Crypto (AES-256-GCM + PBKDF2), SQLite init/seed
│   ├── llm.mjs                          # Node multi-provider LLM client + JD parser + 6-perspective evaluator
│   ├── docs.mjs                         # Node document parser, in-place DOCX/PDF color-matched redactor & company page builder
│   ├── zip.mjs                          # Zero-dependency pure-JS ZIP reader/writer (CRC32 + Store/Deflate)
│   └── tenders.mjs                      # Node GovTender AI SQLite repo, 4-portal crawler, classifier & REST handler
├── scripts/
│   ├── crawl-tenders.mjs                # Standalone Node CLI scheduled tender crawl runner
│   └── build-resellerclub.mjs           # Builds clean production ZIP for ResellerClub cPanel upload
├── storage/
│   ├── .htaccess                        # Deny all direct web access
│   ├── database/.gitkeep                # Holds talentlens.sqlite
│   ├── uploads/jds/.gitkeep             # Uploaded JDs
│   ├── uploads/resumes/.gitkeep         # Uploaded screening resumes
│   └── edited/.gitkeep                  # Redacted & branded resumes
└── tenders/
    ├── index.html                       # GovTender AI UI with refrly.com continuity navbar
    ├── styles.css                       # Clean enterprise GovTender stylesheet + scoped .refrly-nav styles
    ├── config.js                        # window.APP_CONFIG = { API_BASE_URL: '' }
    ├── app.js                           # GovTender AI frontend (KPIs, filters, columns, pagination, drawer, logs, sync)
    ├── api.php                          # PHP 8+ GovTender REST API front controller
    ├── .env.example                     # Tenders-specific overrides (reuses TalentLens LLM config automatically)
    ├── .htaccess                        # Blocks app/, data/, cron/, *.db; rewrites api/* to api.php?route=$1
    ├── app/
    │   ├── .htaccess                    # Deny direct access
    │   ├── config.php                   # Loads tenders/.env + refrly .env + read-only TalentLens active LLM key
    │   ├── db.php                       # PDO SQLite TenderRepository (tenders & crawl_runs tables + dedup_key)
    │   ├── normalizer.php               # Indian date/INR/location/status parser & raw tender normalizer
    │   ├── ai_extractor.php             # Deterministic 6-category keyword/exclusion classifier + shared LLM enhancer
    │   └── crawler.php                  # Pure-PHP cURL crawlers for 4 AP & Telangana portals + flock concurrency lock
    ├── cron/
    │   ├── .htaccess                    # Deny direct access
    │   └── crawl.php                    # CLI cron script for cPanel (10:00, 14:00, 18:00 IST)
    └── data/
        ├── .htaccess                    # Deny direct access
        └── tenders.db                   # Isolated SQLite DB for GovTender AI
```

`package.json` scripts:
- `"migrate": "node database/migrate.mjs"`
- `"start": "node server.mjs"`
- `"dev": "node server.mjs"`
- `"crawl:tenders": "node scripts/crawl-tenders.mjs"`
- `"build:resellerclub": "node scripts/build-resellerclub.mjs"`

---

## 2. Design System, Typography & Visual Styling

### 2.1 TalentLens AI Main Application (`index.html` & `assets/css/app.css`)
- **Fonts (Google Fonts CDN):**
  - Body (`font-sans`): `Inter` (400, 500, 600, 700)
  - Display headings (`font-display`): `Plus Jakarta Sans` (600, 700, 800)
  - Monospace (`font-mono`): `JetBrains Mono` (400, 500)
- **Tailwind CSS CDN** with inline `tailwind.config`:
  - `navy`: `{ 950: '#061325', 900: '#0B1F3A', 800: '#132D52', 700: '#1E3F6E' }`
  - `brand`: `{ 50: '#EFF6FF', 100: '#DBEAFE', 500: '#3B82F6', 600: '#2563EB', 700: '#1D4ED8' }`
- **Page Base:** `bg-slate-50 text-slate-900 font-sans antialiased min-h-screen flex flex-col`
- **Match Score Semantic Color Scale (`matchTone(pct)`):**
  - `>= 80%`: Emerald (`bg-emerald-50 text-emerald-700 border-emerald-200`, bar `bg-emerald-500`)
  - `60–79%`: Blue (`bg-blue-50 text-blue-700 border-blue-200`, bar `bg-blue-500`)
  - `40–59%`: Amber (`bg-amber-50 text-amber-700 border-amber-200`, bar `bg-amber-500`)
  - `< 40%`: Rose (`bg-rose-50 text-rose-700 border-rose-200`, bar `bg-rose-500`)
- **Custom CSS (`assets/css/app.css`):**
  - `.nav-link.active`: `#1D4ED8` text on `#EFF6FF` background, `font-weight: 600`.
  - `.sidebar-link`: flex gap `0.75rem`, padding `0.65rem 0.9rem`, rounded `0.65rem`, `#475569`; hover `#F1F5F9` + `#0B1F3A`; `.active`: `#EFF6FF` bg, `#1D4ED8` text, `box-shadow: inset 3px 0 0 #2563EB`.
  - `.dropzone`: `2px dashed #CBD5E1`; hover/`.dragover`: `#2563EB` border + `#EFF6FF` background.
  - `.data-table th`: `0.72rem` uppercase bold `#64748B` on `#F8FAFC`, `white-space: nowrap`; row hover `#F8FAFC`.
  - `.match-bar-track` (`6px` pill `#E2E8F0`) and `.match-bar-fill` (`transition: width 0.35s ease`).
  - Animations: `toastSlideIn` (0.22s translateY), `drawerSlideIn` (0.22s translateX from 100%), `.spinner` & `.spinner-dark` (18px 0.7s spin).
  - Thin custom scrollbars (`7px`, `#CBD5E1` thumb, `#94A3B8` hover).
- **Persistent Sticky Top Navigation (`#top-nav`, height `h-16`, `bg-white/95 backdrop-blur border-b`):**
  - Left brand link (`#/`): `w-9 h-9 rounded-xl` gradient icon (`from-navy-900 via-brand-700 to-sky-500`) with stylized `V` SVG path + sky-blue dot, wordmark **TalentLens AI** (`AI` in `text-brand-600`), pill badge `refrly.com`, subtitle `Visual IT Solutions Pvt Ltd`.
  - Center/Right nav links: `Home` (`#/`), `Tenders` (`/tenders`), `User Login` (`#/user-login`), `Admin Login` (`#/admin-login`).
  - Authenticated slot (`#nav-auth-slot`): shows `Admin Portal` (`#/admin`) or `User Portal` (`#/user`) pill + `Sign Out` button.
- **Global Containers in `index.html`:** `#app-root`, `#modal-root` (`z-50`), `#drawer-root` (`z-50`), `#toast-root` (`fixed bottom-5 right-5 z-[60]`).

### 2.2 GovTender AI Module (`tenders/index.html` & `tenders/styles.css`)
- **Pure CSS** (no Tailwind dependency inside `/tenders/`) using CSS variables:
  - `--bg: #f5f7fa`, `--surface: #ffffff`, `--surface-subtle: #f8fafc`, `--border: #e2e8f0`, `--border-strong: #cbd5e1`
  - `--text: #0f172a`, `--text-secondary: #475569`, `--text-muted: #64748b`
  - `--accent: #1d4ed8`, `--accent-hover: #1e40af`, `--accent-soft: #eff6ff`
  - `--success: #15803d / #dcfce7`, `--warning: #b45309 / #fef3c7`, `--danger: #b91c1c / #fee2e2`
- **Scoped Continuity Navbar (`.refrly-nav`):** Mirrors the TalentLens AI navbar (`Home` → `/#/`, `Tenders` active → `/tenders`, `User Login` → `/#/user-login`, `Admin Login` → `/#/admin-login`) with zero CSS collisions.
- **GovTender Sub-Header (`.topbar`, sticky):** 38x38 gradient badge `GT` (`#1d4ed8` → `#0f766e`), title `GovTender AI`, subtitle `AP & Telangana eProcurement Radar · Manpower, IT Services, Software & ERP/Cloud`, right actions: `Crawl Logs`, `Export CSV`, and primary `Sync Now` (with spinner).

---

## 3. TalentLens AI — Complete Pages, UI Flows & Functionality

### 3.1 Hash SPA Routing (`assets/js/app.js`)
- `#/` → **Home Portal**
- `#/user-login` → **User Portal Login** (redirects to `#/user` if already authenticated)
- `#/admin-login` → **Admin Portal Login** (redirects to `#/admin` if authenticated as `admin`)
- `#/admin` and `#/admin/{dashboard|users|llm|jds|resumes}` → **Admin Portal** (strict guard: requires logged-in user with `role === 'admin'`; otherwise redirects with toast)
- `#/user` and `#/user/{screening|edit}` → **User Portal** (requires any authenticated active session)
- `/tenders` → HTTP 301 redirect to `/tenders/` serving GovTender AI.

### 3.2 Home Portal
1. **Hero Section (`bg-gradient-to-b from-white via-slate-50 to-slate-100/70`):**
   - Pill: `Visual IT Solutions Pvt Ltd • Hyderabad • visualit.in`
   - H1: `Precision IT Staffing & 6-Perspective AI Resume Intelligence`
   - Subtitle describing TalentLens AI (`refrly.com`), grounded multi-stakeholder LLM screening, skill-gap calibration, and instant privacy-redacted client submissions.
   - Primary CTAs: `User Login →` (`bg-brand-600`) and `Admin Login` (`bg-navy-900` with lock icon).
   - 3 left-bordered highlight metrics: `6 Personas` (Hiring panel calibration), `Zero-Leak PII` (Selective blind redaction), `Multi-LLM` (Gemini, OpenAI & custom).
   - Right-hand **Executive Preview Card** (`rounded-3xl shadow-xl`): displays `/assets/images/visual-it-logo.svg`, `Enterprise Ready` emerald pill, and all 6 evaluation personas with subtitles:
     1. Recruiter / Talent Acquisition Partner — Trajectory, compensation & retention fit
     2. Hiring Manager (Technical / Functional Lead) — Core stack depth & day-1 ownership
     3. Peer / Panel Interviewers — Architecture, testing & hands-on rigor
     4. Shadow / Observer — Objectivity audit & blind-spot signals
     5. Executive Sponsor (CTO / VP / CEO) — Strategic ROI & client-delivery maturity
     6. Bar Raiser / Calibration Representative — Hiring bar alignment & growth slope
2. **5-Stage IT Recruitment, Consulting & Staffing Workflow Grid (`lg:grid-cols-5`):**
   - `01` Talent Sourcing
   - `02` Technical & Soft-Skills Vetting
   - `03` Contract & Full-Time IT Staffing
   - `04` AI/ML & Consulting Alignment
   - `05` Client Delivery & Branded Dossiers
3. **Portal Access Cards (`md:grid-cols-2`):**
   - White card for **User Portal** (`Recruiter & Delivery Team`) → `#/user-login`
   - Dark `bg-navy-900` card for **Admin Portal** (`Operations & Governance`) → `#/admin-login`
4. **Footer:** `TalentLens AI • Built for Visual IT Solutions Pvt Ltd (Hyderabad, India)` + links to `refrly.com` and `visualit.in`.

### 3.3 Dedicated Login Pages (User & Admin)
- Centered `max-w-md rounded-3xl shadow-xl` card with role icon (`bg-brand-600` user icon vs `bg-navy-900 text-sky-400` lock icon).
- Email & password inputs, inline error banner (`#login-error`), submit button with spinner.
- Sends `POST /api/auth/login` with `{ email, password, portal }`. Server rejects non-admin accounts attempting `portal === 'admin'` with HTTP 403.
- Stores returned session token in `sessionStorage` (`talentlens_auth_token`) in addition to the server's `HttpOnly; SameSite=Lax` cookie so both same-origin and bearer auth work seamlessly.
- Includes **Account & Platform Notice** explaining password resets are Admin-managed in User Control (no self-service SMTP/2FA) + `View Known Limitations →` button + portal switch link.

### 3.4 Admin Portal (`assets/js/admin.js`)
Layout: Persistent sticky left sidebar (`lg:w-64`) showing admin name/email, 5 tab buttons, and `Open User Screening Portal →` button; right main content area.

1. **Tab 1: Dashboard**
   - Header actions: `Known Limitations` button + `Export KPI Snapshot (CSV)` button.
   - **5 KPI Cards:** `Total JDs`, `Total Resumes` (with edited/branded file count), `Average Match %`, `Active Users` (of total accounts), and clickable **API Provider Status** card (green dot when enabled & key present; amber warning linking directly to LLM Provider Manager when missing).
   - **Candidate Match Distribution** card: 4 animated horizontal bars (`Strong Fit 80–100%`, `Good Fit 60–79%`, `Moderate Fit 40–59%`, `Low Fit <40%`).
   - **Recent AI Resume Screenings** table: latest 6 screened candidates with Candidate/Exp, Company/Role, Match % pill, and `Insights` action opening the Full Insight Drawer.
   - **ResellerClub Hosting & Ops Notice + Configurable Ceilings Form:** Shows SQLite WAL concurrency note (`20–30` concurrent recruiters), backup/storage notes, `View All 5 Limitations` button, and live form (`PUT /api/admin/limitations`) to update `max_screening_batch_size` (1–50), `max_edit_batch_size` (1–50), and `max_file_size_mb` (1–25).
2. **Tab 2: User Control**
   - `+ Create User` modal (Full Name, Work Email, Role `user`/`admin`, Initial Password min 8 chars).
   - Search box + Role filter + Status filter + Paginated table (`Name & Email` with `You` badge for current user, `Role`, `Status`, `Last Login`, `Actions`).
   - Row actions: `Activate`/`Deactivate` (revokes active sessions on deactivate; blocks self-deactivation/self-demotion), `Reset PW` modal (min 8 chars, clears existing sessions), `Delete` (with confirmation; blocks self-deletion).
3. **Tab 3: LLM Provider & API Key Manager**
   - Default seeded providers: **Google Gemini** (default active, `gemini-3.5-flash-lite`, `GEMINI_API_KEY`), **OpenAI** (`gpt-4o-mini`, `OPENAI_API_KEY`), **Anthropic Claude** (`claude-3-5-sonnet-latest`, `ANTHROPIC_API_KEY`).
   - Supports adding custom `openai_compatible` providers (`+ Add Provider`).
   - Each provider card displays: `ACTIVE ENGINE` badge, disabled badge, model name, protocol type, `.env` fallback variable name, masked key badge (`AIza••••••9xQ2` + `(Encrypted DB)` or `(.env)`), and last test result/message.
   - Actions: `Set Active`, `Test API` (executes live JSON connectivity test, records latency ms & status in DB), `Edit / Key` modal (password input leaves existing key intact if blank; optional checkbox to `Remove Saved DB Key`), `Enable`/`Disable`, and `Delete` (allowed for custom providers; protected for built-in `gemini`/`openai`/`anthropic`).
   - **Strict Security Rule:** Raw API keys are NEVER returned by any API endpoint.
4. **Tab 4: Uploaded Job Descriptions**
   - Search (company/role/skills/CTC) + Min Experience (years) filter + Pagination + `Export JDs CSV`.
   - Table columns: `Company Name` (+ linked resume count), `Role` (+ location), `Top Skills` (up to 5 pills), `Req. Exp`, `Offered Package / CTC`, `Upload Date`, `Actions`.
   - `View / Edit` modal: edit company, role, comma-separated top skills, required experience years & label, offered package, location, employment type + read-only scrollable `raw_text` preview.
   - `Delete` cascades deletion to linked resumes & screening insights.
5. **Tab 5: Uploaded Resumes & Full Insights**
   - Search (candidate/email/phone/company/role/skill) + JD dropdown filter + Min Match % filter + Pagination + `Export Resumes CSV`.
   - 9-column table: `JD Company`, `JD Top Skills`, `Req. Exp`, `Offered Pkg`, `Candidate`, `Cand. Exp`, `Match %`, `Email & Phone`, `Actions` (`Full Insight`, `Edit`, `Del`).
   - `Edit` modal updates candidate name, email, phone, experience years/label, and `match_percentage` (synced to both `resumes` and `screening_insights`).
   - **Full Resume Insight Slide-Over Drawer (`openFullInsightDrawer`):**
     - Header: Candidate Name, Match % badge, Verdict badge (`Strong Hire`/`Hire`/`Lean Hire`/`Borderline`/`No Hire`), target JD role/company, LLM engine/model used, **`Download Report` (printable standalone HTML)** button, **`JSON`** download button, close button.
     - Body: Candidate Details & Target JD Snapshot cards, Executive Synthesis card, **all 6 Stakeholder Perspective cards** (distinct accent badges, per-persona score %, verdict, assessment paragraph, key signal bullets), 3-column grid (`Key Gaps`, `Extra / Bonus Skills Present`, `Additional Skills Required`), and **Actionable Gap-Closing Plan** cards (`area`, `action`, `timeframe`, `priority` High/Medium/Low).

### 3.5 User Portal (`assets/js/user.js`)
Layout: Header card with recruiter identity, `Known Limitations` button, and pill segmented switcher between **Resume Screening** and **Resume Edit**.

1. **Mode 1: Resume Screening**
   - Live Active Provider Status banner (`GET /api/user/provider-status`): emerald if ready, amber with guidance if key missing.
   - Transparent Limitations strip displaying allowed extensions (`.pdf, .docx, .txt`, legacy `.doc` blocked), batch ceiling (`Max 10 resumes`, recommended `5–10`), size caps (`10 MB/file • 50 MB total`), and truncation caps (`18k JD / 16k resume chars`).
   - Persistent inline Upload Violation Banner (`#screen-violation-banner`, disables submit button until dismissed or resolved).
   - Dual drag-and-drop zones:
     1. Single JD upload (`.pdf`, `.docx`, `.txt`) with removable file chip.
     2. Multi-resume upload with live `N / max queued` badge and removable chips.
   - Client-side validation runs immediately on drop/select (extension, 0-byte check, per-file size, combined size, batch count, AND magic-byte sniffing for `%PDF`, `PK`, and legacy binary OLE2 `.doc` `D0 CF 11 E0`). Any violation opens the accessible **Blocking Alert Dialog (`role="alertdialog"`)** requiring `OK / Understood` dismissal.
   - Clicking `Run 6-Perspective AI Screening` sends `POST /api/user/screen` (`multipart/form-data`: `jd`, `resumes[]`).
   - Displays **Screening Batch Results** card (preserved even if a subsequent run fails): parsed JD metadata & skills, `Export Batch CSV`, partial per-resume warnings banner (if some files failed while others succeeded), ranked candidate list sorted descending by `match_percentage` with summary, bonus/needed skill pills, and `Open Full 6-Perspective Insights` button.
   - **Your Recent Screening History** table (last 50 screenings for current user, or all for admin) with `Refresh` and `Full Insight` links.

2. **Mode 2: Resume Edit (Redaction + Visual IT Solutions Branding)**
   - Limitations & Format Note banner explaining `.docx` in-place layout preservation, PDF incremental-update preservation, and heuristic PII review advice.
   - Visual IT Solutions logo preview badge (`/assets/images/visual-it-logo.svg`).
   - Persistent inline Upload Violation Banner + Multi-file drag-and-drop queue (`0 / max queued`).
   - Two checked-by-default options:
     1. **Remove Personal Details:** Redacts **only** last name (preserves first/given name), phone numbers, email addresses, and LinkedIn URLs/details — keeping work history, education, projects, and skills intact.
     2. **Add Visual IT Solutions Logo:** Appends the branded Visual IT Solutions Pvt Ltd company profile page with swappable PNG logo (`assets/images/visual-it-logo.png`).
   - `Proceed` submits `POST /api/user/resume-edit`.
   - **Updated Resumes** list (`GET /api/user/edited-resumes`): clickable items showing file extension badge (`DOCX`/`PDF`/`TXT`), output filename, file size, source filename, timestamp, `PII Redacted` / `Visual IT Logo` badges, detailed redaction stats (`First name kept: ...`, `Last name redacted`, email/phone/LinkedIn counts), `Download` button (authenticated blob download), and `Delete` button.

### 3.6 Blocking Alerts, Known Limitations Modal & Error Mapping (`assets/js/ui.js`)
- `openBlockingAlert({ title, message, details, code, actionHint, tone })`: `role="alertdialog"`, displays error code pill, bulleted details, recommended next step box, requires clicking `OK / Understood` or pressing `Escape`.
- `openLimitationsModal(limits)`: 4 summary metric tiles + **5 structured limitation sections** (`01 Document Parsing & Resume Edit`, `02 Shared Hosting & Batch Timeouts`, `03 SQLite & Concurrency`, `04 LLM API & Evaluation`, `05 Security & Ops Gaps`).
- `mapRuntimeErrorAlert(err, limits)`: Cleanly translates HTTP `504` (`UPSTREAM_TIMEOUT`), `429` (`RATE_LIMIT_EXCEEDED`), `413` (`FILE_TOO_LARGE`), `EXTRACTION_FAILED`, `BATCH_LIMIT_EXCEEDED`, `UNSUPPORTED_FORMAT`, and Apache HTML gateway error pages into structured, actionable alerts.

---

## 4. Database Schemas & Seeding

### 4.1 TalentLens AI SQLite Schema (`database/schema.sql`)
Configure SQLite with `PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`.

1. **`users`**: `id` PK, `full_name`, `email` UNIQUE `COLLATE NOCASE`, `password_hash`, `role` (`'admin'|'user'`), `is_active` (0/1), `last_login_at`, `created_at`, `updated_at`. Indexes on `role`, `is_active`.
2. **`user_sessions`**: `id` PK, `user_id` FK→`users(id)` ON DELETE CASCADE, `token_hash` UNIQUE (SHA-256), `ip_address`, `user_agent`, `expires_at`, `created_at`. Indexes on `token_hash`, `user_id`.
3. **`llm_providers`**: `id` PK, `provider_key` UNIQUE `COLLATE NOCASE`, `display_name`, `provider_type` (`'gemini'|'openai'|'anthropic'|'openai_compatible'`), `api_base_url`, `model_name`, `env_key_name`, `api_key_encrypted`, `api_key_masked`, `is_enabled` (0/1), `is_active` (0/1), `last_tested_at`, `last_test_status` (`'ok'|'error'|null`), `last_test_message`, `created_at`, `updated_at`. Index on `(is_active, is_enabled)`.
4. **`job_descriptions`**: `id` PK, `uploaded_by` FK→`users(id)` ON DELETE SET NULL, `original_filename`, `stored_path`, `file_ext`, `company_name`, `role_title`, `top_skills_json`, `required_experience_years` REAL, `required_experience_label`, `offered_package`, `location`, `employment_type`, `domain_context`, `raw_text`, `parsed_json`, `llm_provider_used`, `created_at`, `updated_at`. Indexes on `company_name`, `created_at DESC`.
5. **`resumes`**: `id` PK, `jd_id` FK→`job_descriptions(id)` ON DELETE CASCADE, `uploaded_by` FK→`users(id)` ON DELETE SET NULL, `original_filename`, `stored_path`, `file_ext`, `candidate_name`, `candidate_email`, `candidate_phone`, `candidate_linkedin`, `candidate_experience_years` REAL, `candidate_experience_label`, `current_role`, `match_percentage` REAL, `raw_text`, `created_at`, `updated_at`. Indexes on `jd_id`, `match_percentage DESC`, `created_at DESC`.
6. **`screening_insights`**: `id` PK, `resume_id` UNIQUE FK→`resumes(id)` ON DELETE CASCADE, `jd_id` FK→`job_descriptions(id)` ON DELETE CASCADE, `match_percentage` REAL, `overall_verdict`, `executive_summary`, `perspectives_json`, `key_gaps_json`, `bonus_skills_json`, `additional_skills_required_json`, `gap_closing_plan_json`, `llm_provider_key`, `llm_model_name`, `raw_llm_json`, `created_at`, `updated_at`. Index on `jd_id`.
7. **`edited_resumes`**: `id` PK, `user_id` FK→`users(id)` ON DELETE SET NULL, `original_filename`, `output_filename`, `stored_path`, `output_ext`, `file_size_bytes`, `remove_personal_details` (0/1), `add_company_logo` (0/1), `detected_first_name`, `redaction_summary_json`, `created_at`. Indexes on `user_id`, `created_at DESC`.
8. **`app_settings`**: `setting_key` TEXT PK, `setting_value` TEXT NOT NULL, `updated_at`.

**Idempotent Auto-Seed (on first boot or migration if empty):**
- Default Admin: `Visual IT Admin` / `admin@refrly.com` / `Admin@1234` (configurable via `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`).
- Default User: `Talent Recruiter` / `recruiter@refrly.com` / `User@1234` (configurable via `SEED_USER_EMAIL`/`SEED_USER_PASSWORD`).
- Default Providers: `gemini` (`https://generativelanguage.googleapis.com/v1beta`, `gemini-3.5-flash-lite`, active by default), `openai` (`https://api.openai.com/v1`, `gpt-4o-mini`), `anthropic` (`https://api.anthropic.com/v1`, `claude-3-5-sonnet-latest`).

### 4.2 GovTender AI Isolated SQLite Schema (`tenders/data/tenders.db`)
1. **`schema_migrations`**: `version` PK, `name`, `applied_at`.
2. **`tenders`**: `id` PK, `dedup_key` UNIQUE (`<portal>::id::<cleanId>` if tender_id ≥ 3 chars, else `<portal>::hash::<sha256_24>`), `source_portal`, `source_url`, `tender_id`, `reference_no`, `published_date`, `closing_date`, `opening_date`, `department`, `organization`, `title`, `description`, `ai_summary`, `primary_category`, `category_tags` (JSON array), `estimated_value` REAL, `currency` (`'INR'`), `emd_amount` REAL, `document_fee` REAL, `location`, `tender_type`, `status` (`'open'|'closing_soon'|'closed'|'cancelled'|'awarded'`), `relevance_score` INT, `is_sample` (0/1), `raw_payload_json`, `scraped_at`, `updated_at`. Indexes on `(published_date DESC, scraped_at DESC, id DESC)`, `source_portal`, `primary_category`, `status`, `closing_date`, `estimated_value`, `is_sample`.
3. **`crawl_runs`**: `id` PK, `trigger_type` (`'manual'|'scheduled'`), `started_at`, `finished_at`, `status` (`'running'|'completed'|'partial'|'failed'`), `tenders_found`, `tenders_relevant`, `tenders_added`, `tenders_updated`, `portal_results_json`, `error_message`. Index on `(started_at DESC, id DESC)`.

---

## 5. Complete REST API Specification

### 5.1 TalentLens AI API (`/api/*`)
- **Public:**
  - `GET /api/health` → `{ ok, app, company, runtime, db_ready }`
  - `GET /api/config/limitations` → `{ ok, limits }` (single source of truth merged with `app_settings`)
- **Authentication:**
  - `POST /api/auth/login` → body `{ email, password, portal }` → sets HttpOnly session cookie & returns `{ token, user }`
  - `POST /api/auth/logout` → deletes session hash & clears cookie
  - `GET /api/auth/me` → returns `{ user }` or 401
- **Admin (`role === 'admin'` strictly enforced on all `/api/admin/*`):**
  - `GET /api/admin/dashboard` → `{ kpis, active_provider, match_distribution, recent_screenings }`
  - `GET /api/admin/users` (query: `search`, `role`, `status`, `page`, `per_page`)
  - `POST /api/admin/users`, `PUT /api/admin/users/:id`, `POST /api/admin/users/:id/reset-password`, `DELETE /api/admin/users/:id`
  - `GET /api/admin/llm-providers`, `POST /api/admin/llm-providers`, `PUT /api/admin/llm-providers/:id`, `POST /api/admin/llm-providers/:id/activate`, `POST /api/admin/llm-providers/:id/test`, `DELETE /api/admin/llm-providers/:id`
  - `GET /api/admin/jds` (query: `search`, `company`, `min_exp`, `page`, `per_page`), `GET /api/admin/jds/:id`, `PUT /api/admin/jds/:id`, `DELETE /api/admin/jds/:id`
  - `GET /api/admin/resumes` (query: `search`, `jd_id`, `min_match`, `page`, `per_page`), `GET /api/admin/resumes/:id/insights`, `PUT /api/admin/resumes/:id`, `DELETE /api/admin/resumes/:id`
  - `PUT /api/admin/limitations` → persists clamped `max_screening_batch_size`, `max_edit_batch_size`, `max_file_size_mb`, `max_total_upload_mb` in `app_settings`
- **User (any authenticated active user):**
  - `GET /api/user/provider-status` → `{ ready, provider_name, model_name, message }`
  - `POST /api/user/screen` (`multipart/form-data`: `jd`, `resumes[]`) → validates limits & magic bytes, parses JD once via active LLM, evaluates each resume via active LLM, persists JD + resumes + insights, returns sorted `results`, partial `errors`, `jd`, `provider`
  - `GET /api/user/screenings` → latest 50 screenings for user (or all for admin)
  - `GET /api/user/screenings/:id/insights` → full insight object (owner or admin)
  - `POST /api/user/resume-edit` (`multipart/form-data`: `resumes[]`, `remove_personal_details`, `add_company_logo`) → processes batch, saves to `storage/edited/`, records metadata in `edited_resumes`
  - `GET /api/user/edited-resumes` → latest 100 edited files for user (or all for admin)
  - `GET /api/user/edited-resumes/:id/download` → streams file with `Content-Disposition: attachment`
  - `DELETE /api/user/edited-resumes/:id` → removes file from disk and DB record

### 5.2 GovTender AI API (`/tenders/api/*`)
- `GET /tenders/api/health` → runtime, dbDriver, timezone, cronSchedule, llmEnabled/Provider/Model/Source, syncProtected, crawlRunning
- `GET /tenders/api/portals` → list of the 4 configured AP & Telangana portals
- `GET /tenders/api/stats` → filtered & global counts, `newLast24h`, `openCount`, `closingSoonCount`, `lastCrawl`, `nextScheduledRun` (calculated for 10:00, 14:00, 18:00 IST), portal/category breakdowns, active LLM mode
- `GET /tenders/api/tenders` → paginated list supporting `search`, `portal`, `category`, `status`, `sortBy` (`latest`, `closing_asc`, `closing_desc`, `value_desc`, `value_asc`, `date_asc`), `dateFrom`, `dateTo`, `minValue`, `maxValue`, `page`, `pageSize` (max 100)
- `GET /tenders/api/tenders/:id` → full hydrated tender record including `raw_payload`
- `GET /tenders/api/tenders/export.csv` → UTF-8 BOM CSV download (up to 10,000 filtered rows) with formula-injection escaping (prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`)
- `GET /tenders/api/crawl/runs?limit=20` → crawl history & `crawlRunning` lock status
- `POST /tenders/api/crawl/sync` → validates optional `SYNC_API_TOKEN` via `x-sync-token` or `Authorization: Bearer`, acquires `crawl.lock` (returns HTTP 409 if already running), runs live crawl across all 4 portals (snappy 2 pages/bucket on interactive web sync), returns run summary

---

## 6. Core Engine Specifications

### 6.1 Multi-Provider Grounded LLM Engine (Zero Mock Scoring)
- **Strict Grounding:** Never return fabricated or heuristic mock scores. If no active enabled provider has a key, fail cleanly with HTTP 422 (`LLM_NOT_CONFIGURED`). Propagate HTTP 429 (`RATE_LIMIT_EXCEEDED`) and timeout/504 (`UPSTREAM_TIMEOUT`) distinctly.
- **Protocols Supported (`temperature: 0.2`, 90s timeout):**
  - `gemini`: `POST {baseUrl}/models/{model}:generateContent?key={key}` with `systemInstruction`, `contents`, `generationConfig.responseMimeType = "application/json"`.
  - `openai` & `openai_compatible`: `POST {baseUrl}/chat/completions` with `Authorization: Bearer {key}` and `response_format: { type: "json_object" }`.
  - `anthropic`: `POST {baseUrl}/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, `max_tokens: 4096`.
- **JSON Extraction:** Direct `JSON.parse` → fallback regex inside ```` ```json ... ``` ```` fences → fallback outermost `{ ... }` slice.
- **Context Truncation Caps:** JD parse `18,000` chars; Resume eval `10,000` chars (JD) + `16,000` chars (Resume).
- **Two Structured LLM Calls per Screening (`1 + N` calls):**
  1. `parseJobDescription`: extracts `company_name`, `role_title`, `top_skills[]`, `required_experience_years`, `required_experience_label`, `offered_package`, `location`, `employment_type`, `domain_context`, `key_responsibilities[]`.
  2. `evaluateResume`: evaluates strictly on resume/JD evidence across all 6 perspective keys (`recruiter_ta`, `hiring_manager`, `peer_panel`, `shadow_observer`, `executive_sponsor`, `bar_raiser`, each returning `{ score, verdict, assessment, key_signals[] }`) plus `candidate_name`, `candidate_email`, `candidate_phone`, `candidate_linkedin`, `candidate_experience_years`, `candidate_experience_label`, `current_role`, `match_percentage` (0–100), `overall_verdict`, `executive_summary`, `key_gaps[]`, `bonus_skills[]`, `additional_skills_required[]`, and `gap_closing_plan[]` (`{ area, action, timeframe, priority }`).

### 6.2 Zero-Dependency Document Engine: In-Place Invisible Redaction & Branded Company Page
Implement identically in both `runtime/docs.mjs` (using pure-JS `runtime/zip.mjs`) and `api/src/ResumeEditor.php` + `api/src/DocumentParser.php` + `api/src/PdfGenerator.php`:

1. **Text Extraction:**
   - `.txt`: UTF-8 normalized.
   - `.docx`: Extracts text from `word/header*.xml`, `word/document.xml`, `word/footer*.xml`, plus `mailto:`/`linkedin.com` targets from `word/_rels/document.xml.rels`.
   - `.pdf`: Inflates FlateDecode streams, parses `BT..ET` `Tj`/`TJ` operators (literal & hex UTF-16BE/Latin1 strings), ToUnicode CMaps, and `/URI` annotations. Rejects scanned/image-only PDFs with `EXTRACTION_FAILED` if `< 10` readable chars.
2. **Selective Personal Detail Detection (`detectCandidateName` & `findPersonalDetailSpans`):**
   - Scans top 12 lines (stripping salutations, `Name:` prefixes, pipe/bullet separators, and trailing contact details) against a stopword set to identify `first_name` and `last_name` (falls back to filename tokens).
   - Redacts **ONLY** 4 categories (preserving first name, work history, education, projects, skills):
     1. LinkedIn URLs and `LinkedIn: ...` handles
     2. Email addresses
     3. Phone numbers (10–15 digits, international/Indian/US formats without matching years)
     4. Candidate's **last name only** (case-insensitive word boundary, skipped if identical to first name)
   - Also strips candidate's last name from the output filename stem and appends `_redacted` and/or `_VITS`.
3. **DOCX In-Place Background-Color-Matched Invisible Redaction:**
   - Preserves original Word layout, tables, text boxes, margins, and fonts completely.
   - Parses `word/theme/theme1.xml` color scheme, `word/styles.xml`, document page background (`<w:background>`), DrawingML `<a:solidFill>`, VML fill colors, table/cell/paragraph/run `<w:shd>` shading (including tint/shade/pct blends), and `<w:highlight>` colors.
   - Splits `<w:r>` XML runs across exact personal-detail character spans inside `word/document.xml`, `header*.xml`, `footer*.xml`, `footnotes.xml`, `endnotes.xml`, and paints ONLY the redacted characters with `<w:color w:val="<exactLocalBgHex>"/>` (stripping underline/highlight/themeColor overrides) so geometry never shifts while text becomes invisible against its local background.
   - Scrubs `docProps/core.xml` (`dc:creator`, `cp:lastModifiedBy` → `Visual IT Solutions Pvt Ltd`) and replaces `mailto:` / `linkedin.com` relationship targets in `.rels` with `https://refrly.com`.
4. **PDF In-Place Incremental Update Redaction:**
   - Parses PDF 1.4/1.5+ cross-reference tables AND XRef streams / compressed object streams (`/ObjStm`), font `/ToUnicode` CMaps, graphics state stack (`q`/`Q`, CTM `cm`, fill color `g`/`rg`/`k`, text matrices `Tm`/`Td`/`TD`/`T*`), and filled rectangles (`re f`/`f*`/`B`) to compute exact local background RGB behind every text operator.
   - Groups text operators into visual lines, matches personal-detail spans, and rewrites ONLY affected glyph slices inside `Tj`/`TJ` operators using the exact local background RGB color — preserving 100% of original resume layout, fonts, columns, and page breaks!
   - Also processes Form XObjects (`/Subtype /Form`, e.g., Canva/Figma/Illustrator exports) and neutralizes `mailto:`/`linkedin.com` `/URI` link annotations (`/URI ()`, `/Border [0 0 0]`).
   - Writes a standard **PDF Incremental Update** (supporting both classic xref tables and PDF 1.5+ XRef streams). Falls back to `generatePdfBuffer` only if the input PDF is encrypted or unreadable.
5. **Dedicated Visual IT Solutions Pvt Ltd Company Profile Page (`add_company_logo = true`):**
   - Appends a clean, standalone final page (via `<w:br w:type="page"/>` before final `<w:sectPr>` in DOCX, and by adding a new `/Page` object to `/Pages` `/Kids` & `/Count` in PDF) WITHOUT modifying any resume page:
     - Top navy (`#0B1F3A`) & blue (`#2563EB`) accent bars (PDF)
     - Centered `assets/images/visual-it-logo.png` (parsed natively from 8-bit RGB/RGBA PNG with alpha compositing on white)
     - Title: `Visual IT Solutions Pvt Ltd`
     - Tagline: `IT Services | Consulting | Software Development | Technical Staffing | AI/ML & RPA`
     - Info box: `Headquarters: Hyderabad, India | Website: https://visualit.in | Platform: TalentLens AI (https://refrly.com)`
     - `ABOUT VISUAL IT SOLUTIONS` paragraph
     - `RECRUITMENT, CONSULTING & DELIVERY CAPABILITIES` (all 5 workflow stages)
     - Footer: `Presented by Visual IT Solutions Pvt Ltd | Hyderabad, India | visualit.in | refrly.com`

---

## 7. GovTender AI (`/tenders`) — Full Feature Specification

### 7.1 Target Portals & Crawling Engine
Crawl all 4 Andhra Pradesh & Telangana government portals cleanly (respecting `CRAWL_RATE_LIMIT_MS=900`, retries, and `crawl.lock`):
1. `tender.apeprocurement.gov.in` (**AP eProcurement**, Vupadhi engine)
2. `tender.telangana.gov.in` (**Telangana Tender Portal**, Vupadhi engine)
   - **Vupadhi Flow:** `GET /login.html` (capture session cookie + hidden inputs/CSRFToken) → `POST /TenderDetailsHome.html` (`hdnType=current`, verify `#pagetable13`) → `GET /TenderDetailsHomeJson.html` (`iDisplayLength=100`, decode JSON or base64-encoded JSON) across 3 buckets: `sProcurementType=104` (SERVICES), `102` (PRODUCTS), and `''` (ALL_LATEST). Extracts `dept`, `tender_id`, `ref`, `category`, `title`, `estimated_value`, `published_date`, `closing_date`, and `viewBtn(procId, catCode, noticeId)` metadata.
3. `etender.apgenco.gov.in` (**APGENCO eTender**): probes SAP SRM `/irj/portal`, falls back gracefully to public APGENCO Tender Notifications (`https://www.apgenco.gov.in/Main/page/3/2`) HTML table parser extracting tender ID, NIT ref, office, station, closing date, and PDF document URL.
4. `eprocurement.telangana.gov.in` (**Telangana eProcurement**): probes gateway availability and logs non-duplicate delegation to `tender.telangana.gov.in`.

### 7.2 Normalization & Shared-LLM + Deterministic Classification
- **Normalizer:** Parses Indian dates (`DD/MM/YYYY HH:MM AM/PM` → IST `+05:30` ISO), Indian currency strings (`Crore`/`Cr` × 1e7, `Lakh`/`Lac` × 1e5, `K`/`Thousand` × 1e3), AP/Telangana cities (Hyderabad, Vijayawada, Visakhapatnam, Warangal, Tirupati, Amaravati, etc.), and live status (`open`, `closing_soon` when ≤ 5 days left, `closed`, `cancelled`, `awarded`).
- **6 Target Categories:** `Manpower`, `IT Services`, `Software Development`, `Staff Augmentation`, `Facility Management`, `ERP / Cloud / Networking`.
- **Deterministic Classifier:** Regex rule weights across all 6 categories + IT department bonus (`APTS`, `TSTS`, `ITE&C`, `Meeseva`, etc.) + 11 tag extractors + negative exclusion penalties (`-45` for civil roads/bridges/borewells/boilers/catering/vehicle hiring). Relevance threshold: `score >= 26`.
- **Shared LLM Enhancement (Zero Key Duplication):** Automatically reads TalentLens AI's active enabled LLM provider from `talentlens.sqlite` (read-only `PRAGMA query_only = ON`) → falls back to root `.env` → `tenders/.env` → deterministic rules. Refines up to `LLM_MAX_ITEMS_PER_RUN=40` candidate tenders (`relevanceScore >= 12`) per run into strict JSON (`is_relevant`, `relevance_score`, `primary_category`, `category_tags`, `ai_summary` ≤ 240 chars) with automatic deterministic fallback on any API error.

### 7.3 GovTender AI Frontend Features (`tenders/app.js`)
- **4 KPI Cards:** `Matching Tenders` (with open / closing soon / total breakdown), `New in Last 24h` (shows active AI Extractor provider/model or `Deterministic Rules`), clickable `Last Crawl Run` (IST timestamp, status, +added/updated), `Next Scheduled Run` (10:00 · 14:00 · 18:00 IST).
- **Search & Filters Bar:** Debounced full-text search (260ms), Portal dropdown (4 portals), Category dropdown (6 categories), Status dropdown (`Open`, `Closing Soon ≤5d`, `Closed`), Sort dropdown (`Latest First`, `Closing Soonest`, `Highest Value`, `Lowest Value`, `Oldest First`), collapsible `Filters` row (`Published From`, `Published To`, `Min Value ₹`, `Max Value ₹`, `Reset All`), and `Columns` toggle popover (`Location`, `EMD Amount`, `Document Fee`, `Status` [default on], `Tender Type`, `Reference No`).
- **Table & Pagination:** Displays compact INR (`₹1.25 Cr`, `₹45.00 L`) with full INR tooltip, closing countdown (`Closes today`, `3d left`, `Expired`), portal & category badges, 2-line clamped title + AI summary, row sizes `10/25/50/100`, Prev/Next + 5-page sliding window.
- **Slide-Over Detail Drawer (640px):** Badges, `Copy Tender ID` button, `Open on Official Portal ↗` button, blue AI Executive Summary box with relevance score `/100`, Financial Details grid, Key Dates & Deadlines (IST), Department & Identification grid, Extracted Tags chips, Full Description box, and collapsible `Raw Extracted Metadata (JSON)`.
- **Crawl Logs Modal (760px):** Lists last 20 runs with trigger type, status badge, timestamps, counts, and per-portal breakdown (mode, duration ms, warnings, errors).
- **Live Sync & Optional Token Protection:** `Sync Now` triggers `POST /tenders/api/crawl/sync`, polls status if async, or opens the `Sync Authorization Required` modal (`x-sync-token`) when `SYNC_API_TOKEN` is configured (HTTP 401).
- **Scheduled Cron Runners:** Both `tenders/cron/crawl.php` (cPanel PHP CLI) and `scripts/crawl-tenders.mjs` (Node CLI) designed for `0 10,14,18 * * *` (Asia/Kolkata).

---

## 8. Security, Hosting Hardening & ResellerClub Packaging

- **Apache Security (`.htaccess` & `tenders/.htaccess`):**
  - `Options -Indexes`, pass `Authorization` header through CGI/PHP-FPM.
  - Return HTTP `403 Forbidden` for `.env`, `.env.example`, `.user.ini`, `.git`, `storage/`, `database/`, `runtime/`, `scripts/`, `api/src/`, `tenders/(app|data|cron)/`, `config/limitations.{php,mjs}`, and any `.sqlite*`, `.db*`, `.sql`, `.mjs`, `.lock`, `.log`, `.ini` files.
  - Security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - `.user.ini`: `upload_max_filesize = 25M`, `post_max_size = 64M`, `max_execution_time = 180`, `memory_limit = 256M`, `display_errors = Off`.
- **Node Static Server (`server.mjs`):** Mirrors every blocked path rule above with HTTP 403 and falls back unknown frontend paths to `index.html` (or `tenders/index.html` under `/tenders/`).
- **ResellerClub ZIP Packager (`scripts/build-resellerclub.mjs`):**
  - Bundles only production PHP/frontend/tenders files (excluding dev `.env`, local `talentlens.sqlite`, uploads, WAL/SHM/lock files).
  - Generates a fresh 64-char random hex `APP_ENCRYPTION_KEY` into a packaged `.env`.
  - Includes empty `.gitkeep` folders under `storage/` and a `DEPLOY_RESELLERCLUB.txt` checklist covering upload, PHP extensions, health/403 verification, credential rotation, and cPanel cron setup.

---

## 9. Verification Checklist (Run Before Marking Build Complete)

1. `node database/migrate.mjs` initializes `talentlens.sqlite` idempotently with 2 default users and 3 LLM providers (`gemini` active).
2. `node server.mjs` starts cleanly on `http://127.0.0.1:3080`; `/api/health`, `/api/config/limitations`, and `/tenders/api/health` return `200 OK` JSON.
3. Sensitive paths (`/.env`, `/storage/database/talentlens.sqlite`, `/tenders/data/tenders.db`, `/api/src/Config.php`) return `403 Forbidden`.
4. Admin login succeeds at `#/admin-login` and fails with `403` for non-admin accounts; User login succeeds at `#/user-login`.
5. All 5 Admin tabs (Dashboard KPIs + editable limits, User Control CRUD, LLM Provider encryption/masking/Test API, Uploaded JDs CRUD/CSV, Uploaded Resumes + 6-perspective Full Insight Drawer + HTML/JSON export) work without console errors.
6. Client & server upload guards block legacy `.doc`, renamed OLE2 `.doc`, corrupt PDF/DOCX, oversized files, and >10-file batches with the blocking `alertdialog`.
7. Resume Screening executes live `1 + N` LLM calls when a key is configured (or surfaces a clean actionable 422/429/504 alert when unconfigured/throttled).
8. Resume Edit redacts **only** last name, email, phone, and LinkedIn in-place using local background color matching (preserving first name and full layout in DOCX and PDF) and appends the dedicated Visual IT Solutions Pvt Ltd company profile page when enabled.
9. `/tenders/` renders GovTender AI with refrly.com navigation continuity, working filters/sorting/column toggles/pagination/drawer/CSV export/crawl logs, and shared LLM resolution.
10. `npm run build:resellerclub` generates `talentlens-ai-resellerclub.zip` cleanly.
