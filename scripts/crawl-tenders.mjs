#!/usr/bin/env node
/**
 * Standalone Node.js CLI crawl runner for GovTender AI (/tenders).
 * Schedule at 10:00, 14:00, and 18:00 IST:
 *   0 10,14,18 * * * node /path/to/refrly/scripts/crawl-tenders.mjs
 */
import { getTendersConfig, runFullCrawl } from '../runtime/tenders.mjs';

const cfg = getTendersConfig();
console.log(`[${new Date().toISOString()}] Starting scheduled Tenders crawl (LLM: ${cfg.llm.enabled ? `${cfg.llm.displayName} / ${cfg.llm.model}` : 'Deterministic Rules'})...`);

const result = await runFullCrawl('scheduled', 0);
if (result.alreadyRunning) {
  console.log('Another crawl is already running; skipping.');
  process.exit(0);
}

const run = result.run || {};
console.log(JSON.stringify({
  runId: run.id ?? null,
  status: run.status ?? 'unknown',
  found: run.tenders_found ?? 0,
  relevant: run.tenders_relevant ?? 0,
  added: run.tenders_added ?? 0,
  updated: run.tenders_updated ?? 0,
  portals: (run.portal_results || []).map((p) => ({
    portal: p.portal,
    status: p.status,
    found: p.found,
    relevant: p.relevant,
    added: p.added,
    error: p.error,
  })),
}, null, 2));

process.exit(run.status === 'failed' ? 1 : 0);
