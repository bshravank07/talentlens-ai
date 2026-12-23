#!/usr/bin/env php
<?php
declare(strict_types=1);

/**
 * Standalone CLI crawl runner for ResellerClub cPanel Cron Jobs (refrly.com/tenders).
 *
 * Configure in cPanel -> Advanced -> Cron Jobs:
 *   Minute: 0 | Hour: 10,14,18 | Day: * | Month: * | Weekday: *
 *   Command:
 *     /usr/local/bin/php /home/YOUR_CPANEL_USER/public_html/tenders/cron/crawl.php >> /home/YOUR_CPANEL_USER/gov-tender-cron.log 2>&1
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    echo "CLI access only.\n";
    exit(1);
}

@set_time_limit(0);

require_once dirname(__DIR__) . '/app/config.php';
require_once dirname(__DIR__) . '/app/db.php';
require_once dirname(__DIR__) . '/app/crawler.php';

$cfg = get_app_config();
$repo = new TenderRepository($cfg['dbPath']);

echo '[' . date('Y-m-d H:i:s T') . '] Starting scheduled cPanel crawl (LLM: ' . ($cfg['llm']['displayName'] ?? 'Deterministic') . ")...\n";
$result = run_full_crawl($repo, $cfg, 'scheduled', 0);

if (!empty($result['alreadyRunning'])) {
    echo '[' . date('Y-m-d H:i:s T') . "] Another crawl is already running; skipping.\n";
    exit(0);
}

$run = $result['run'] ?? [];
echo json_encode([
    'runId' => $run['id'] ?? null,
    'status' => $run['status'] ?? 'unknown',
    'found' => $run['tenders_found'] ?? 0,
    'relevant' => $run['tenders_relevant'] ?? 0,
    'added' => $run['tenders_added'] ?? 0,
    'updated' => $run['tenders_updated'] ?? 0,
    'portals' => array_map(fn($p) => [
        'portal' => $p['portal'],
        'status' => $p['status'],
        'found' => $p['found'],
        'relevant' => $p['relevant'],
        'added' => $p['added'],
        'error' => $p['error'],
    ], $run['portal_results'] ?? []),
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";

exit(($run['status'] ?? '') === 'failed' ? 1 : 0);
