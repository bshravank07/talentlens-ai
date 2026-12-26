#!/usr/bin/env node
/**
 * Detached Background Gmail / IMAP Resume Bank Ingestion Worker
 *
 * Modes:
 *   node scripts/resume-bank-worker.mjs --once [--trigger=manual|cron]
 *   node scripts/resume-bank-worker.mjs --daemon
 *   node scripts/resume-bank-worker.mjs --test-imap
 *
 * Features:
 *   - Pure Node.js TLS IMAP client (zero external npm packages)
 *   - Single-instance lockfile (storage/resume-bank/.worker.lock)
 *   - Adaptive batching with inter-item and inter-batch delays for ResellerClub safety
 *   - 4-hour cooldown + 50% multiplicative batch step-down on crash / 5xx / timeout / connection error
 *   - Gemini-powered extraction with deterministic fallback + keep-latest cross-format deduplication
 */

import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { getDb } from '../runtime/core.mjs';
import {
  RESUME_BANK_DIR,
  WORKER_LOCK_PATH,
  ensureResumeBankSchema,
  ensureResumeBankDir,
  getResumeBankStateRow,
  getDecryptedGmailPassword,
  ingestResumeBuffer,
  applyBackoffOnFailure,
  isoNow,
} from '../runtime/resumeBank.mjs';

const args = process.argv.slice(2);
const MODE_TEST = args.includes('--test-imap');
const MODE_DAEMON = args.includes('--daemon');
const triggerArg = args.find((a) => a.startsWith('--trigger='));
const TRIGGER_TYPE = triggerArg ? triggerArg.split('=')[1] : (MODE_DAEMON ? 'daemon' : 'cron');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function acquireLock() {
  ensureResumeBankDir();
  if (fs.existsSync(WORKER_LOCK_PATH)) {
    try {
      const content = JSON.parse(fs.readFileSync(WORKER_LOCK_PATH, 'utf8'));
      const ageMs = Date.now() - (content.ts || 0);
      if (ageMs < 30 * 60 * 1000 && content.pid) {
        try {
          process.kill(content.pid, 0);
          return false; // actively running
        } catch {}
      }
    } catch {}
  }
  fs.writeFileSync(WORKER_LOCK_PATH, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8');
  return true;
}

function releaseLock() {
  try {
    if (fs.existsSync(WORKER_LOCK_PATH)) fs.unlinkSync(WORKER_LOCK_PATH);
  } catch {}
}

function imapQuote(str) {
  return `"${String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export class MinimalImapClient {
  constructor(host, port = 993, timeoutMs = 20000) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.tagCounter = 0;
    this.buffer = '';
    this.pending = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.socket?.destroy();
          reject(new Error(`IMAP connection timed out after ${this.timeoutMs}ms (${this.host}:${this.port})`));
        }
      }, this.timeoutMs);

      this.socket = tls.connect({ host: this.host, port: this.port, servername: this.host }, () => {});
      this.socket.setEncoding('utf8');

      this.socket.on('data', (chunk) => {
        this.buffer += chunk;
        if (!settled && this.buffer.includes('\r\n')) {
          clearTimeout(timer);
          settled = true;
          const idx = this.buffer.indexOf('\r\n');
          const greeting = this.buffer.slice(0, idx);
          this.buffer = this.buffer.slice(idx + 2);
          resolve(greeting);
          return;
        }
        this._checkPending();
      });

      this.socket.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        } else if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(err);
        }
      });

      this.socket.on('close', () => {
        clearTimeout(timer);
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(new Error('IMAP socket closed unexpectedly'));
        }
      });
    });
  }

  _checkPending() {
    if (!this.pending) return;
    const { tag, resolve, reject, timer } = this.pending;
    const rx = new RegExp(`^${tag} (OK|NO|BAD)(.*)$`, 'm');
    const m = this.buffer.match(rx);
    if (!m) return;
    const lineEnd = this.buffer.indexOf('\r\n', m.index);
    if (lineEnd === -1) return;
    const full = this.buffer.slice(0, lineEnd);
    this.buffer = this.buffer.slice(lineEnd + 2);
    clearTimeout(timer);
    this.pending = null;
    if (m[1] === 'OK') resolve(full);
    else reject(new Error(`IMAP ${m[1]}: ${m[2].trim()}`));
  }

  command(cmd) {
    return new Promise((resolve, reject) => {
      const tag = `T${++this.tagCounter}`;
      const timer = setTimeout(() => {
        if (this.pending?.tag === tag) {
          this.pending = null;
          reject(new Error(`IMAP command timed out: ${cmd.split(' ')[0]}`));
        }
      }, this.timeoutMs);
      this.pending = { tag, resolve, reject, timer };
      this.socket.write(`${tag} ${cmd}\r\n`);
    });
  }

  async login(user, pass) {
    await this.command(`LOGIN ${imapQuote(user)} ${imapQuote(pass)}`);
  }

  async select(folder = 'INBOX') {
    return this.command(`SELECT ${imapQuote(folder)}`);
  }

  async searchAllUids() {
    const res = await this.command('UID SEARCH ALL');
    const m = res.match(/^\* SEARCH(.*)$/m);
    if (!m) return [];
    return m[1].trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  }

  async fetchRawMessage(uid) {
    const res = await this.command(`UID FETCH ${uid} (BODY.PEEK[])`);
    return res;
  }

  async logout() {
    try {
      await this.command('LOGOUT');
    } catch {}
    try {
      this.socket?.end();
    } catch {}
  }
}

function decodeQuotedPrintable(str) {
  return String(str || '')
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseEmailSimple(raw) {
  const sep = raw.search(/\r?\n\r?\n/);
  const headerBlock = sep >= 0 ? raw.slice(0, sep) : raw;
  const bodyBlock = sep >= 0 ? raw.slice(sep).replace(/^\r?\n\r?\n/, '') : '';
  const getHeader = (name) => {
    const rx = new RegExp(`^${name}:\\s*(.+?(?:\\r?\\n[ \\t].+?)*)$`, 'im');
    const m = headerBlock.match(rx);
    return m ? m[1].replace(/\r?\n[ \t]+/g, ' ').trim() : '';
  };

  const subject = getHeader('Subject');
  const from = getHeader('From');
  const dateStr = getHeader('Date');
  const contentType = getHeader('Content-Type');
  const attachments = [];
  let textBody = '';

  const boundaryMatch = contentType.match(/boundary="?([^";]+)"?/i);
  if (boundaryMatch) {
    const boundary = `--${boundaryMatch[1]}`;
    const parts = bodyBlock.split(boundary).slice(1);
    for (const part of parts) {
      if (part.startsWith('--')) break;
      const pSep = part.search(/\r?\n\r?\n/);
      if (pSep < 0) continue;
      const pHeaders = part.slice(0, pSep);
      const pBody = part.slice(pSep).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
      const fnMatch = pHeaders.match(/filename="?([^"\r\n;]+)"?/i) || pHeaders.match(/name="?([^"\r\n;]+)"?/i);
      const cteMatch = pHeaders.match(/Content-Transfer-Encoding:\s*([^\r\n]+)/i);
      const cte = cteMatch ? cteMatch[1].trim().toLowerCase() : '';

      if (fnMatch) {
        const filename = fnMatch[1].trim();
        const ext = path.extname(filename).toLowerCase();
        if (['.pdf', '.docx', '.doc', '.csv', '.txt'].includes(ext)) {
          let buf;
          if (cte === 'base64') buf = Buffer.from(pBody.replace(/\s+/g, ''), 'base64');
          else if (cte === 'quoted-printable') buf = Buffer.from(decodeQuotedPrintable(pBody), 'utf8');
          else buf = Buffer.from(pBody, 'utf8');
          attachments.push({ filename, buffer: buf });
        }
      } else if (/text\/plain/i.test(pHeaders) && !textBody) {
        if (cte === 'base64') textBody = Buffer.from(pBody.replace(/\s+/g, ''), 'base64').toString('utf8');
        else if (cte === 'quoted-printable') textBody = decodeQuotedPrintable(pBody);
        else textBody = pBody;
      }
    }
  } else {
    textBody = bodyBlock;
  }

  return { subject, from, dateStr, textBody, attachments };
}

async function runSingleBatch() {
  const db = getDb();
  ensureResumeBankSchema(db);
  const state = getResumeBankStateRow(db);

  if (Number(state.is_paused) === 1) {
    return { status: 'paused', message: 'Resume Bank worker is paused by user.' };
  }
  if (state.cooldown_until && Date.parse(state.cooldown_until) > Date.now()) {
    return { status: 'cooldown', message: `In 4-hour cooldown until ${state.cooldown_until}` };
  }

  const username = String(state.gmail_username || '').trim();
  const password = getDecryptedGmailPassword(db);
  if (!username || !password) {
    return { status: 'idle', message: 'Gmail credentials not configured yet.' };
  }

  const batchSize = Math.max(1, Number(state.current_batch_size || state.initial_batch_size || 10));
  const interItemDelay = Math.max(200, Number(state.inter_item_delay_ms || 1200));
  const jobInfo = db.prepare(`
    INSERT INTO resume_bank_jobs (trigger_type, status, batch_size_used, log_summary, started_at)
    VALUES (?, 'running', ?, ?, ?)
  `).run(TRIGGER_TYPE, batchSize, `Connecting to ${state.imap_host || 'imap.gmail.com'}:${state.imap_port || 993}...`, isoNow());
  const jobId = Number(jobInfo.lastInsertRowid);

  const updateProgress = (msg, s = 0, a = 0, u = 0, d = 0, f = 0) => {
    db.prepare(`
      UPDATE resume_bank_jobs SET
        items_scanned = ?, items_added = ?, items_updated = ?,
        items_deduplicated = ?, items_failed = ?, log_summary = ?
      WHERE id = ?
    `).run(s, a, u, d, f, String(msg || '').slice(0, 500), jobId);
  };

  db.prepare(`UPDATE resume_bank_state SET worker_status = 'running', active_job_id = ?, updated_at = ? WHERE id = 1`)
    .run(jobId, isoNow());

  const client = new MinimalImapClient(state.imap_host || 'imap.gmail.com', Number(state.imap_port || 993), 25000);
  let scanned = 0, added = 0, updated = 0, deduplicated = 0, skippedNonResume = 0, failed = 0;

  try {
    await client.connect();
    updateProgress(`Logging in and opening ${state.imap_folder || 'INBOX'}...`);
    await client.login(username, password);
    await client.select(state.imap_folder || 'INBOX');

    // Search server-side for resume/CV/profile/application emails first, newest first
    const matched = new Set();
    for (const q of [
      'UID SEARCH OR SUBJECT "resume" SUBJECT "cv"',
      'UID SEARCH OR SUBJECT "profile" SUBJECT "application"',
      'UID SEARCH SUBJECT "biodata"',
    ]) {
      try {
        const res = await client.command(q);
        const m = res.match(/^\* SEARCH(.*)$/m);
        if (m) {
          for (const tok of m[1].trim().split(/\s+/)) {
            const n = Number(tok);
            if (Number.isFinite(n) && n > 0) matched.add(n);
          }
        }
      } catch {}
    }

    const lastUid = Number(state.last_uid_seen || 0);
    let allUids = matched.size > 0
      ? [...matched].sort((a, b) => b - a)
      : (await client.searchAllUids()).sort((a, b) => b - a);
    const newerUids = allUids.filter((u) => u > lastUid);
    const pendingUids = (newerUids.length > 0 ? newerUids : allUids).slice(0, batchSize);
    let maxUidSeen = lastUid;
    updateProgress(`Found ${allUids.length} resume-matched message(s) in ${state.imap_folder || 'INBOX'}. Processing batch of ${pendingUids.length}...`);

    for (let idx = 0; idx < pendingUids.length; idx++) {
      const uid = pendingUids[idx];
      updateProgress(`Processing email ${idx + 1}/${pendingUids.length} (UID ${uid})...`, scanned, added, updated, deduplicated, failed);
      try {
        const raw = await client.fetchRawMessage(uid);
        const parsed = parseEmailSimple(raw);
        const sourceDate = parsed.dateStr && !Number.isNaN(Date.parse(parsed.dateStr))
          ? new Date(parsed.dateStr).toISOString().replace(/\.\d{3}Z$/, 'Z')
          : isoNow();
        const ref = `${parsed.subject || 'No Subject'} (${parsed.from || 'unknown'})`;

        if (parsed.attachments.length > 0) {
          for (const att of parsed.attachments) {
            const res = await ingestResumeBuffer(db, att.buffer, att.filename, {
              source: 'gmail',
              source_date: sourceDate,
              source_ref: ref,
              hint_email: parsed.from,
              hint_subject: parsed.subject,
            });
            scanned += res.scanned;
            added += res.added;
            updated += res.updated;
            deduplicated += res.deduplicated;
            failed += res.failed;
          }
        } else if (parsed.textBody && parsed.textBody.trim().length > 60) {
          const res = await ingestResumeBuffer(db, Buffer.from(parsed.textBody, 'utf8'), `email_${uid}.txt`, {
            source: 'gmail',
            source_date: sourceDate,
            source_ref: ref,
            hint_email: parsed.from,
            hint_subject: parsed.subject,
          });
          scanned += res.scanned;
          added += res.added;
          updated += res.updated;
          deduplicated += res.deduplicated;
          failed += res.failed;
        }
        if (uid > maxUidSeen) maxUidSeen = uid;
        db.prepare('UPDATE resume_bank_state SET last_uid_seen = ?, updated_at = ? WHERE id = 1').run(maxUidSeen, isoNow());
        updateProgress(`Processed ${idx + 1}/${pendingUids.length} (UID ${uid}) — +${added} added, ${updated} updated, ${deduplicated} dupes`, scanned, added, updated, deduplicated, failed);
      } catch (itemErr) {
        failed += 1;
        updateProgress(`Error on UID ${uid}: ${itemErr.message}`, scanned, added, updated, deduplicated, failed);
        if (/5\d\d|timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket/i.test(String(itemErr.message || ''))) {
          throw itemErr; // escalate hosting/network failures to trigger 4h cooldown + backoff
        }
      }
      await sleep(interItemDelay);
    }

    await client.logout();
    const now = isoNow();
    db.prepare(`
      UPDATE resume_bank_state SET
        worker_status = 'idle', cooldown_until = NULL, consecutive_failures = 0,
        last_sync_at = ?, last_uid_seen = ?, active_job_id = NULL, updated_at = ?
      WHERE id = 1
    `).run(now, maxUidSeen, now);

    const summary = `Batch ${batchSize}: scanned ${scanned}, +${added} added, ${updated} updated, ${deduplicated} deduplicated, ${failed} failed. Pending UIDs left: ${Math.max(0, allUids.filter((u) => u > maxUidSeen).length)}.`;
    db.prepare(`
      UPDATE resume_bank_jobs SET
        status = 'completed', items_scanned = ?, items_added = ?, items_updated = ?,
        items_deduplicated = ?, items_failed = ?, log_summary = ?, finished_at = ?
      WHERE id = ?
    `).run(scanned, added, updated, deduplicated, failed, summary, now, jobId);

    return { status: 'completed', summary };
  } catch (err) {
    await client.logout();
    const bo = applyBackoffOnFailure(db, err.message || 'IMAP/worker error', jobId);
    return { status: 'cooldown', error: err.message, backoff: bo };
  }
}

async function main() {
  if (MODE_TEST) {
    const db = getDb();
    ensureResumeBankSchema(db);
    const state = getResumeBankStateRow(db);
    const user = state.gmail_username;
    const pass = getDecryptedGmailPassword(db);
    if (!user || !pass) {
      console.log(JSON.stringify({ ok: false, error: 'Gmail username and App Password are required.' }));
      process.exit(1);
    }
    const client = new MinimalImapClient(state.imap_host || 'imap.gmail.com', Number(state.imap_port || 993), 15000);
    try {
      await client.connect();
      await client.login(user, pass);
      await client.select(state.imap_folder || 'INBOX');
      const uids = await client.searchAllUids();
      await client.logout();
      console.log(JSON.stringify({ ok: true, message: `Connected to ${state.imap_host}:${state.imap_port} (${state.imap_folder}). Messages found: ${uids.length}.`, total_messages: uids.length }));
      process.exit(0);
    } catch (err) {
      await client.logout();
      const rawMsg = String(err.message || '');
      const friendly = /Application-specific password required|WebLoginRequired|Invalid credentials/i.test(rawMsg)
        ? 'Google rejected your regular Gmail password. Enable 2-Step Verification on your Google Account, generate a 16-character App Password (myaccount.google.com/apppasswords), paste it into Password / App Password, click Save Settings, then click Test Connection again.'
        : rawMsg;
      console.log(JSON.stringify({ ok: false, error: friendly }));
      process.exit(1);
    }
  }

  if (!acquireLock()) {
    process.exit(0);
  }
  process.on('exit', releaseLock);
  process.on('SIGINT', () => { releaseLock(); process.exit(0); });
  process.on('SIGTERM', () => { releaseLock(); process.exit(0); });

  if (MODE_DAEMON) {
    while (true) {
      const db = getDb();
      const state = getResumeBankStateRow(db);
      const delay = Math.max(5000, Number(state.inter_batch_delay_ms || 5000));
      const res = await runSingleBatch();
      if (res.status === 'cooldown') {
        await sleep(60 * 1000); // re-check every 60s until 4h cooldown expires
      } else {
        await sleep(delay);
      }
    }
  } else {
    await runSingleBatch();
    releaseLock();
  }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('resume-bank-worker.mjs')) {
  main().catch((err) => {
    try {
      const db = getDb();
      applyBackoffOnFailure(db, `Worker crash: ${err.message}`);
    } catch {}
    releaseLock();
    process.exit(1);
  });
}
