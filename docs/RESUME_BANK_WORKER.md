# Resume Bank Background Worker — Deployment & Operations Guide

The **Resume Bank** ingestion pipeline runs completely outside the web-request lifecycle via [`scripts/resume-bank-worker.mjs`](../scripts/resume-bank-worker.mjs) (Node.js 22+, zero external packages). It stores deduplicated candidate files in `storage/resume-bank/` (blocked from direct web access by `storage/.htaccess`).

## Safety & Adaptive Backoff Defaults
- **Batching:** Starts at `10` messages per batch (configurable in **User Portal → Resume Bank → Gmail & Sync Settings**).
- **Pacing:** `1200 ms` inter-item delay and `5000 ms` inter-batch delay to protect ResellerClub CPU, RAM, and DB connections.
- **Locking:** Single-instance lockfile at `storage/resume-bank/.worker.lock` prevents overlapping runs.
- **4-Hour Cooldown & 50% Step-Down:** On any crash, HTTP 5xx, timeout, or connection error, the worker pauses for **4 hours** (`cooldown_until`), reduces `current_batch_size` by 50% (down to `min_batch_size`, default `2`), and logs the reason in `resume_bank_state` and `resume_bank_jobs`.

## Modes
```bash
# Single batch run (ideal for cPanel cron or detached web trigger)
node scripts/resume-bank-worker.mjs --once --trigger=cron

# Continuous daemon loop (ideal for PM2 / systemd / Supervisor)
node scripts/resume-bank-worker.mjs --daemon

# Verify Gmail IMAP credentials & TLS connectivity
node scripts/resume-bank-worker.mjs --test-imap
```

---

## 1. ResellerClub cPanel Cron (Recommended for Shared Hosting)
In **cPanel → Advanced → Cron Jobs**, run every 15 minutes (the lockfile guarantees no overlap and the 4-hour cooldown is respected automatically):
```cron
*/15 * * * * /usr/local/bin/node /home/YOUR_CPANEL_USER/public_html/scripts/resume-bank-worker.mjs --once --trigger=cron >> /home/YOUR_CPANEL_USER/resume-bank-worker.log 2>&1
```

## 2. PM2 (VPS / Cloud Node.js)
```bash
pm2 start scripts/resume-bank-worker.mjs --name talentlens-resume-bank -- --daemon
pm2 save
pm2 startup
```

## 3. systemd (Linux Server)
Create `/etc/systemd/system/talentlens-resume-bank.service`:
```ini
[Unit]
Description=TalentLens AI Resume Bank Ingestion Worker
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/var/www/talentlens-ai
ExecStart=/usr/bin/node scripts/resume-bank-worker.mjs --daemon
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
```
Enable and start:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now talentlens-resume-bank
```

## 4. Supervisor
Create `/etc/supervisor/conf.d/talentlens-resume-bank.conf`:
```ini
[program:talentlens-resume-bank]
directory=/var/www/talentlens-ai
command=/usr/bin/node scripts/resume-bank-worker.mjs --daemon
autostart=true
autorestart=true
user=www-data
redirect_stderr=true
stdout_logfile=/var/log/talentlens-resume-bank.log
```
Reload:
```bash
sudo supervisorctl reread
sudo supervisorctl update
```

## Gmail Credentials Note
- Google blocks standard account passwords on IMAP. Enable 2-Step Verification and use a **16-character Google App Password** (or OAuth2).
- Credentials are encrypted at rest with **AES-256-GCM** using `APP_ENCRYPTION_KEY` in `.env` and are never returned raw by any API endpoint.
