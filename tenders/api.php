<?php
declare(strict_types=1);

require_once __DIR__ . '/app/config.php';
require_once __DIR__ . '/app/db.php';
require_once __DIR__ . '/app/crawler.php';

$cfg = get_app_config();

// CORS headers
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($cfg['corsOrigins'] === '*') {
    header('Access-Control-Allow-Origin: *');
} elseif ($origin !== '') {
    $allowed = array_map('trim', explode(',', $cfg['corsOrigins']));
    if (in_array($origin, $allowed, true)) {
        header("Access-Control-Allow-Origin: {$origin}");
        header('Vary: Origin');
    }
}
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, x-sync-token');
header('X-Content-Type-Options: nosniff');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function send_json($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function compute_next_scheduled_run(string $cronExpr, string $tzName): array {
    $hours = [10, 14, 18];
    $parts = preg_split('/\s+/', trim($cronExpr));
    if (is_array($parts) && count($parts) >= 2 && preg_match('/^\d+(,\d+)*$/', $parts[1])) {
        $parsed = array_map('intval', explode(',', $parts[1]));
        sort($parsed);
        if (count($parsed) > 0) $hours = $parsed;
    }

    $tz = new DateTimeZone($tzName ?: 'Asia/Kolkata');
    $now = new DateTimeImmutable('now', $tz);
    $curH = (int)$now->format('G');
    $curM = (int)$now->format('i');

    $nextHour = null;
    foreach ($hours as $h) {
        if ($h > $curH || ($h === $curH && $curM === 0)) {
            $nextHour = $h;
            break;
        }
    }

    $dayLabel = 'Today';
    $target = $now;
    if ($nextHour === null) {
        $nextHour = $hours[0];
        $dayLabel = 'Tomorrow';
        $target = $now->modify('+1 day');
    }

    $timeStr = str_pad((string)$nextHour, 2, '0', STR_PAD_LEFT) . ':00';
    $tzShort = $tzName === 'Asia/Kolkata' ? 'IST' : $tzName;

    return [
        'label' => "{$dayLabel}, {$timeStr} {$tzShort}",
        'date' => $target->format('Y-m-d'),
        'time' => $timeStr,
        'timezone' => $tzName,
        'schedule' => $cronExpr,
        'slots' => array_map(fn($h) => str_pad((string)$h, 2, '0', STR_PAD_LEFT) . ':00', $hours),
    ];
}

function escape_csv_cell($value): string {
    if ($value === null) return '';
    $str = is_array($value) ? implode('; ', $value) : (string)$value;
    if ($str !== '' && preg_match('/^[=+\-@\t\r]/', $str)) {
        $str = "'" . $str;
    }
    if (preg_match('/[",\r\n]/', $str)) {
        return '"' . str_replace('"', '""', $str) . '"';
    }
    return $str;
}

function verify_sync_token(string $expected): bool {
    if ($expected === '') return true;
    $headerToken = $_SERVER['HTTP_X_SYNC_TOKEN'] ?? '';
    if ($headerToken !== '' && hash_equals($expected, $headerToken)) {
        return true;
    }
    $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (stripos($auth, 'Bearer ') === 0) {
        $bearer = trim(substr($auth, 7));
        if ($bearer !== '' && hash_equals($expected, $bearer)) {
            return true;
        }
    }
    return false;
}

function is_crawl_locked(string $dbPath): bool {
    $lockPath = dirname($dbPath) . '/crawl.lock';
    if (!is_file($lockPath)) return false;
    $fp = @fopen($lockPath, 'r+');
    if (!$fp) return false;
    $locked = !flock($fp, LOCK_EX | LOCK_NB);
    if (!$locked) flock($fp, LOCK_UN);
    fclose($fp);
    return $locked;
}

try {
    $repo = new TenderRepository($cfg['dbPath']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $route = trim((string)($_GET['route'] ?? ''), '/');
    $llmEnabled = ($cfg['llm']['apiKey'] ?? '') !== '';
    $llmProvider = $llmEnabled ? (string)($cfg['llm']['displayName'] ?? $cfg['llm']['providerKey'] ?? 'Shared LLM') : null;
    $llmModel = $llmEnabled ? (string)($cfg['llm']['model'] ?? '') : null;
    $llmSource = (string)($cfg['llm']['source'] ?? 'deterministic');

    if ($route === 'health' && $method === 'GET') {
        send_json([
            'ok' => true,
            'runtime' => 'php-' . PHP_VERSION,
            'dbDriver' => 'pdo_sqlite',
            'timezone' => $cfg['timezone'],
            'cronSchedule' => $cfg['cronSchedule'],
            'llmEnabled' => $llmEnabled,
            'llmProvider' => $llmProvider,
            'llmModel' => $llmModel,
            'llmSource' => $llmSource,
            'syncProtected' => $cfg['syncApiToken'] !== '',
            'crawlRunning' => is_crawl_locked($cfg['dbPath']),
            'timestamp' => gmdate('c'),
        ]);
    }

    if ($route === 'portals' && $method === 'GET') {
        $portals = array_map(
            fn($p) => ['id' => $p['id'], 'name' => $p['name'], 'url' => $p['baseUrl']],
            get_portal_registry()
        );
        send_json(['portals' => $portals]);
    }

    if ($route === 'stats' && $method === 'GET') {
        $stats = $repo->getStats($_GET);
        $stats['nextScheduledRun'] = compute_next_scheduled_run($cfg['cronSchedule'], $cfg['timezone']);
        $stats['crawlRunning'] = is_crawl_locked($cfg['dbPath']);
        $stats['syncProtected'] = $cfg['syncApiToken'] !== '';
        $stats['llmEnabled'] = $llmEnabled;
        $stats['llmProvider'] = $llmProvider;
        $stats['llmModel'] = $llmModel;
        $stats['llmSource'] = $llmSource;
        send_json($stats);
    }

    if ($route === 'tenders/export.csv' && $method === 'GET') {
        $rows = $repo->exportTenders($_GET);
        $today = date('Y-m-d');
        header('Content-Type: text/csv; charset=utf-8');
        header("Content-Disposition: attachment; filename=\"gov-tenders-{$today}.csv\"");

        $headers = [
            'ID', 'Published Date', 'Tender ID', 'Reference No', 'Department', 'Organization',
            'Title', 'AI Summary', 'Primary Category', 'Category Tags', 'Estimated Value (INR)',
            'EMD Amount (INR)', 'Document Fee (INR)', 'Closing Date', 'Opening Date',
            'Location', 'Tender Type', 'Status', 'Source Portal', 'Source URL', 'Scraped At',
        ];
        echo "\xEF\xBB\xBF" . implode(',', $headers) . "\r\n";
        foreach ($rows as $t) {
            $line = [
                $t['id'], $t['published_date'], $t['tender_id'], $t['reference_no'],
                $t['department'], $t['organization'], $t['title'], $t['ai_summary'],
                $t['primary_category'], $t['category_tags'], $t['estimated_value'],
                $t['emd_amount'], $t['document_fee'], $t['closing_date'], $t['opening_date'],
                $t['location'], $t['tender_type'], $t['status'], $t['source_portal'],
                $t['source_url'], $t['scraped_at'],
            ];
            echo implode(',', array_map('escape_csv_cell', $line)) . "\r\n";
        }
        exit;
    }

    if ($route === 'tenders' && $method === 'GET') {
        send_json($repo->listTenders($_GET));
    }

    if (preg_match('#^tenders/(\d+)$#', $route, $m) && $method === 'GET') {
        $tender = $repo->getTenderById((int)$m[1]);
        if (!$tender) {
            send_json(['error' => 'Tender not found'], 404);
        }
        send_json($tender);
    }

    if ($route === 'crawl/runs' && $method === 'GET') {
        $limit = max(1, min(100, (int)($_GET['limit'] ?? 20)));
        send_json([
            'crawlRunning' => is_crawl_locked($cfg['dbPath']),
            'runs' => $repo->listCrawlRuns($limit),
        ]);
    }

    if ($route === 'crawl/sync' && $method === 'POST') {
        if (!verify_sync_token($cfg['syncApiToken'])) {
            send_json(['error' => 'Unauthorized. Provide a valid x-sync-token header or Bearer token.'], 401);
        }

        @set_time_limit(180);
        @ignore_user_abort(true);

        // Keep interactive web Sync snappy (2 pages/bucket) so shared hosting Apache never times out;
        // cPanel cron/crawl.php runs full pagination with unlimited CLI execution time.
        $result = run_full_crawl($repo, $cfg, 'manual', 2);
        if (!empty($result['alreadyRunning'])) {
            send_json($result, 409);
        }
        send_json($result, 200);
    }

    send_json(['error' => 'API route not found'], 404);
} catch (Throwable $e) {
    send_json(['error' => 'Server error: ' . $e->getMessage()], 500);
}
