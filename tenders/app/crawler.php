<?php
declare(strict_types=1);

require_once __DIR__ . '/normalizer.php';
require_once __DIR__ . '/ai_extractor.php';

function get_portal_registry(): array {
    return [
        [
            'id' => 'tender.apeprocurement.gov.in',
            'name' => 'AP eProcurement',
            'baseUrl' => 'https://tender.apeprocurement.gov.in',
            'defaultDepartment' => 'Government of Andhra Pradesh',
            'defaultOrganization' => 'Andhra Pradesh eProcurement Portal (APTS)',
            'type' => 'vupadhi',
        ],
        [
            'id' => 'etender.apgenco.gov.in',
            'name' => 'APGENCO eTender',
            'baseUrl' => 'https://etender.apgenco.gov.in',
            'publicNoticesUrl' => 'https://www.apgenco.gov.in/Main/page/3/2',
            'defaultDepartment' => 'APGENCO Procurement Wing',
            'defaultOrganization' => 'Andhra Pradesh Power Generation Corporation Ltd (APGENCO)',
            'type' => 'apgenco',
        ],
        [
            'id' => 'tender.telangana.gov.in',
            'name' => 'Telangana Tender Portal',
            'baseUrl' => 'https://tender.telangana.gov.in',
            'defaultDepartment' => 'Government of Telangana',
            'defaultOrganization' => 'Telangana State eProcurement Portal (TSTS)',
            'type' => 'vupadhi',
        ],
        [
            'id' => 'eprocurement.telangana.gov.in',
            'name' => 'Telangana eProcurement',
            'baseUrl' => 'https://eprocurement.telangana.gov.in',
            'defaultDepartment' => 'Government of Telangana',
            'defaultOrganization' => 'Telangana eProcurement Portal',
            'type' => 'ts_gateway',
        ],
    ];
}

function curl_request(string $url, array $opts = []): array {
    $timeout = (int)($opts['timeout'] ?? 35);
    $insecure = !empty($opts['insecure']);
    $cookieFile = $opts['cookieFile'] ?? null;
    $maxRetries = max(0, (int)($opts['retries'] ?? 2));

    $headers = array_merge([
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language: en-IN,en;q=0.9',
    ], $opts['headers'] ?? []);

    $lastError = "cURL failed for {$url}";
    for ($attempt = 0; $attempt <= $maxRetries; $attempt++) {
        $ch = curl_init($url);
        $curlOpts = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 5,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_ENCODING => '',
            CURLOPT_SSL_VERIFYPEER => !$insecure,
            CURLOPT_SSL_VERIFYHOST => $insecure ? 0 : 2,
        ];

        if ($cookieFile) {
            $curlOpts[CURLOPT_COOKIEJAR] = $cookieFile;
            $curlOpts[CURLOPT_COOKIEFILE] = $cookieFile;
        }

        if (!empty($opts['post'])) {
            $curlOpts[CURLOPT_POST] = true;
            $curlOpts[CURLOPT_POSTFIELDS] = $opts['body'] ?? '';
        }

        curl_setopt_array($ch, $curlOpts);
        $body = curl_exec($ch);
        $err = curl_error($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $effectiveUrl = (string)curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
        curl_close($ch);

        if ($body !== false && ($status < 500 || $attempt === $maxRetries)) {
            return [
                'status' => $status,
                'url' => $effectiveUrl,
                'body' => (string)$body,
            ];
        }

        $lastError = $body === false
            ? ($err !== '' ? $err : "cURL failed for {$url}")
            : "HTTP {$status} from {$url}";

        if ($attempt < $maxRetries) {
            usleep((1 + $attempt) * 1000000);
        }
    }

    throw new RuntimeException($lastError);
}

function crawl_vupadhi_php(array $portal, array $crawlerCfg, int $maxPagesOverride = 0): array {
    $started = microtime(true);
    $baseUrl = rtrim($portal['baseUrl'], '/');
    $rateSleepUs = max(300, (int)($crawlerCfg['rateLimitMs'] ?? 800)) * 1000;
    $timeout = max(35, (int)($crawlerCfg['timeoutSec'] ?? 35));
    $insecure = !empty($crawlerCfg['allowInsecureGovTls']);
    $maxPages = $maxPagesOverride > 0 ? $maxPagesOverride : max(1, min(6, (int)($crawlerCfg['maxPagesPerPortal'] ?? 4)));

    $cookieFile = tempnam(sys_get_temp_dir(), 'govtender_ck_');
    $warnings = [];
    $rawTenders = [];
    $seen = [];

    try {
        // Step 1: GET /login.html for session cookies & CSRFToken
        $r1 = curl_request("{$baseUrl}/login.html", [
            'timeout' => $timeout,
            'insecure' => $insecure,
            'cookieFile' => $cookieFile,
        ]);

        libxml_use_internal_errors(true);
        $dom1 = new DOMDocument();
        @$dom1->loadHTML($r1['body']);
        $formFields = [];
        foreach ($dom1->getElementsByTagName('input') as $inp) {
            $name = $inp->getAttribute('name');
            $type = strtolower($inp->getAttribute('type'));
            if ($name !== '' && $type !== 'submit' && $type !== 'button') {
                $formFields[$name] = $inp->getAttribute('value');
            }
        }
        $formFields['hdnType'] = 'current';

        // Step 2: POST /TenderDetailsHome.html
        usleep(min($rateSleepUs, 600000));
        $r2 = curl_request("{$baseUrl}/TenderDetailsHome.html", [
            'timeout' => $timeout,
            'insecure' => $insecure,
            'cookieFile' => $cookieFile,
            'post' => true,
            'body' => http_build_query($formFields),
            'headers' => [
                'Content-Type: application/x-www-form-urlencoded',
                "Referer: {$baseUrl}/login.html",
                "Origin: {$baseUrl}",
            ],
        ]);

        if (stripos($r2['url'], 'SessionTimeOut') !== false || !str_contains($r2['body'], 'pagetable13')) {
            throw new RuntimeException("Session did not reach TenderDetailsHome (#pagetable13). URL: {$r2['url']}");
        }

        $dom2 = new DOMDocument();
        @$dom2->loadHTML($r2['body']);
        $xpath2 = new DOMXPath($dom2);
        $baseQuery = [];
        $nodes = $xpath2->query('//*[@id="tenderDetailsHome"]//input | //*[@id="tenderDetailsHome"]//select');
        if ($nodes) {
            foreach ($nodes as $el) {
                $name = $el->getAttribute('name');
                if ($name !== '' && $name !== 'CSRFToken') {
                    $baseQuery[$name] = $el->tagName === 'input' ? $el->getAttribute('value') : '';
                }
            }
        }

        $buckets = [
            ['code' => '104', 'label' => 'SERVICES', 'pages' => $maxPages],
            ['code' => '102', 'label' => 'PRODUCTS', 'pages' => $maxPages],
            ['code' => '', 'label' => 'ALL_LATEST', 'pages' => min(2, $maxPages)],
        ];
        $pageSize = 100;

        foreach ($buckets as $bucket) {
            for ($page = 0; $page < $bucket['pages']; $page++) {
                usleep($rateSleepUs);
                $q = $baseQuery;
                if ($bucket['code'] !== '') {
                    $q['sProcurementType'] = $bucket['code'];
                } else {
                    unset($q['sProcurementType']);
                }
                $q['iDisplayStart'] = (string)($page * $pageSize);
                $q['iDisplayLength'] = (string)$pageSize;
                $q['sEcho'] = (string)($page + 1);

                $jsonUrl = "{$baseUrl}/TenderDetailsHomeJson.html?" . http_build_query($q);
                try {
                    $r3 = curl_request($jsonUrl, [
                        'timeout' => $timeout,
                        'insecure' => $insecure,
                        'cookieFile' => $cookieFile,
                        'headers' => [
                            'Accept: application/json, text/javascript, */*; q=0.01',
                            'X-Requested-With: XMLHttpRequest',
                            "Referer: {$baseUrl}/TenderDetailsHome.html",
                        ],
                    ]);
                } catch (Throwable $pe) {
                    $warnings[] = "{$bucket['label']} page " . ($page + 1) . ' failed: ' . $pe->getMessage();
                    break;
                }

                $text = trim($r3['body']);
                if ($text === '') break;

                if ($text[0] !== '{' && preg_match('/^[A-Za-z0-9+\/=\r\n]+$/', $text)) {
                    $decoded = base64_decode($text, true);
                    if ($decoded !== false) $text = trim($decoded);
                }

                $payload = json_decode($text, true);
                if (!is_array($payload)) {
                    $warnings[] = "{$bucket['label']} page " . ($page + 1) . ' returned non-JSON payload';
                    break;
                }

                $rows = $payload['aaData'] ?? $payload['data'] ?? [];
                if (!is_array($rows) || count($rows) === 0) break;

                foreach ($rows as $row) {
                    if (!is_array($row) || count($row) < 8) continue;

                    $dept = clean_text((string)$row[0]);
                    $tid = clean_text((string)$row[1]);
                    $ref = clean_text((string)$row[2]);
                    $cat = clean_text((string)$row[3]);
                    $title = clean_text((string)$row[4]);
                    $est = clean_text((string)$row[5]);

                    $isTen = count($row) >= 10;
                    $pubDate = clean_text((string)$row[6]);
                    $closeDate = clean_text((string)($isTen ? $row[8] : $row[7]));
                    $actionHtml = (string)($isTen ? $row[9] : $row[8]);

                    $uniq = $tid !== '' ? $tid : ($ref . '|' . substr($title, 0, 60));
                    if (isset($seen[$uniq])) continue;
                    $seen[$uniq] = true;

                    $procMeta = [];
                    if (preg_match('/viewBtn\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i', $actionHtml, $vm)) {
                        $procMeta = ['procurement_id' => $vm[1], 'category_code' => $vm[2], 'notice_id' => $vm[3]];
                    }

                    $rawTenders[] = [
                        'tender_id' => $tid,
                        'reference_no' => $ref,
                        'department' => $dept,
                        'organization' => $portal['defaultOrganization'],
                        'title' => $title,
                        'description' => $title . ($dept !== '' ? " — Issuing Department: {$dept}" : '') . ($ref !== '' ? " (NIT/Ref: {$ref})" : ''),
                        'tender_type' => $cat !== '' ? $cat : 'Open Tender',
                        'estimated_value' => $est,
                        'published_date' => $pubDate,
                        'closing_date' => $closeDate,
                        'source_url' => "{$baseUrl}/login.html",
                        'raw_payload' => array_merge([
                            'portal_engine' => 'Vupadhi eProcurement (PHP cURL)',
                            'query_bucket' => $bucket['label'],
                            'department' => $dept,
                            'tender_id' => $tid,
                            'notice_no' => $ref,
                            'category' => $cat,
                            'estimated_value_raw' => $est,
                            'published_date_raw' => $pubDate,
                            'closing_date_raw' => $closeDate,
                        ], $procMeta),
                    ];
                }

                $totalDisplay = (int)($payload['iTotalDisplayRecords'] ?? 0);
                if (count($rows) < $pageSize || ($totalDisplay > 0 && ($page + 1) * $pageSize >= $totalDisplay)) {
                    break;
                }
            }
        }

        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => count($rawTenders) > 0 ? 'ok' : 'no_public_listings',
            'mode' => 'php-curl-json',
            'httpStatus' => 200,
            'foundCount' => count($rawTenders),
            'rawTenders' => $rawTenders,
            'warnings' => $warnings,
            'error' => null,
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    } catch (Throwable $e) {
        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => count($rawTenders) > 0 ? 'ok' : 'error',
            'mode' => 'php-curl-json',
            'httpStatus' => null,
            'foundCount' => count($rawTenders),
            'rawTenders' => $rawTenders,
            'warnings' => $warnings,
            'error' => count($rawTenders) > 0 ? null : $e->getMessage(),
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    } finally {
        if ($cookieFile && is_file($cookieFile)) {
            @unlink($cookieFile);
        }
    }
}

function crawl_apgenco_php(array $portal, array $crawlerCfg): array {
    $started = microtime(true);
    $warnings = [];
    $rawTenders = [];
    $insecure = !empty($crawlerCfg['allowInsecureGovTls']);

    try {
        $srm = curl_request('https://etender.apgenco.gov.in/irj/portal', ['timeout' => 12, 'insecure' => $insecure]);
        if (preg_match('/exception occurred|logon|sap\s*netweaver|sap\s*srm/i', $srm['body'])) {
            $warnings[] = 'etender.apgenco.gov.in SAP SRM requires login or returned portal exception; falling back to public APGENCO Tender Notifications.';
        }
    } catch (Throwable $e) {
        $warnings[] = 'etender.apgenco.gov.in probe failed (' . $e->getMessage() . '); using public APGENCO Tender Notifications.';
    }

    try {
        $pubUrl = $portal['publicNoticesUrl'];
        $res = curl_request($pubUrl, ['timeout' => 25, 'insecure' => $insecure]);
        libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        @$dom->loadHTML($res['body']);
        $xpath = new DOMXPath($dom);

        foreach ($dom->getElementsByTagName('table') as $tbl) {
            $headers = [];
            foreach ($xpath->query('.//th', $tbl) as $th) {
                $headers[] = strtolower(clean_text($th->textContent));
            }
            $hasTitle = false;
            $hasClosing = false;
            foreach ($headers as $h) {
                if (str_contains($h, 'title')) $hasTitle = true;
                if (str_contains($h, 'closing')) $hasClosing = true;
            }
            if (!$hasTitle || !$hasClosing) continue;

            foreach ($xpath->query('.//tbody/tr', $tbl) as $tr) {
                $tds = $xpath->query('./td', $tr);
                if (!$tds || $tds->length < 5) continue;

                $titleCell = clean_text($tds->item(1)->textContent);
                $descCell = clean_text($tds->item(2)->textContent);
                $linkNode = $xpath->query('.//a[@href]', $tds->item(3))->item(0);
                $pdfHref = $linkNode ? $linkNode->getAttribute('href') : $pubUrl;
                $closing = clean_text($tds->item(4)->textContent);
                $office = $tds->length > 5 ? clean_text($tds->item(5)->textContent) : '';
                $station = $tds->length > 7 ? clean_text($tds->item(7)->textContent) : '';

                $combinedTitle = strlen($descCell) > strlen($titleCell) ? $descCell : $titleCell;
                if (strlen($combinedTitle) < 6) continue;

                $tid = null;
                if (preg_match('/tender\s*id[^0-9]{0,25}(\d{5,9})/i', $titleCell, $m) || preg_match('/\b(\d{6,8})\b/', $titleCell, $m)) {
                    $tid = $m[1];
                }

                $rawTenders[] = [
                    'tender_id' => $tid,
                    'reference_no' => mb_substr($titleCell, 0, 120),
                    'department' => $office !== '' ? $office : ($station !== '' ? "APGENCO - {$station}" : $portal['defaultDepartment']),
                    'organization' => $portal['defaultOrganization'],
                    'title' => mb_substr($combinedTitle, 0, 450),
                    'description' => $titleCell . ($descCell !== '' && $descCell !== $titleCell ? " — {$descCell}" : '') . ($station !== '' ? " (Station: {$station})" : ''),
                    'closing_date' => $closing,
                    'location' => $station !== '' ? "{$station}, Andhra Pradesh" : 'Andhra Pradesh',
                    'tender_type' => 'APGENCO Tender Notice',
                    'source_url' => str_starts_with($pdfHref, 'http') ? $pdfHref : 'https://www.apgenco.gov.in/' . ltrim($pdfHref, '/'),
                    'raw_payload' => [
                        'portal_engine' => 'APGENCO Public Tender Notifications (PHP cURL)',
                        'title_col' => $titleCell,
                        'description_col' => $descCell,
                        'office' => $office,
                        'station' => $station,
                        'closing_date_raw' => $closing,
                        'document_url' => $pdfHref,
                    ],
                ];
            }
        }

        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => count($rawTenders) > 0 ? 'ok' : 'auth_required',
            'mode' => 'php-curl',
            'httpStatus' => $res['status'],
            'foundCount' => count($rawTenders),
            'rawTenders' => $rawTenders,
            'warnings' => $warnings,
            'error' => null,
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    } catch (Throwable $e) {
        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => 'error',
            'mode' => 'php-curl',
            'httpStatus' => null,
            'foundCount' => 0,
            'rawTenders' => [],
            'warnings' => $warnings,
            'error' => $e->getMessage(),
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    }
}

function crawl_ts_gateway_php(array $portal, array $crawlerCfg): array {
    $started = microtime(true);
    try {
        $res = curl_request('https://eprocurement.telangana.gov.in/', [
            'timeout' => 15,
            'insecure' => !empty($crawlerCfg['allowInsecureGovTls']),
        ]);
        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => 'ok',
            'mode' => 'php-curl-gateway',
            'httpStatus' => $res['status'],
            'foundCount' => 0,
            'rawTenders' => [],
            'warnings' => ['eprocurement.telangana.gov.in delegates active listings to tender.telangana.gov.in; ingested via tender.telangana.gov.in without duplicates.'],
            'error' => null,
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    } catch (Throwable $e) {
        return [
            'portal' => $portal['id'],
            'name' => $portal['name'],
            'url' => $portal['baseUrl'],
            'status' => 'error',
            'mode' => 'php-curl-gateway',
            'httpStatus' => null,
            'foundCount' => 0,
            'rawTenders' => [],
            'warnings' => [],
            'error' => $e->getMessage(),
            'durationMs' => (int)round((microtime(true) - $started) * 1000),
        ];
    }
}

function is_safe_external_url_php(string $rawUrl): bool {
    $parts = parse_url(trim($rawUrl));
    if (!$parts || empty($parts['scheme']) || empty($parts['host'])) return false;
    $scheme = strtolower((string)$parts['scheme']);
    if ($scheme !== 'http' && $scheme !== 'https') return false;
    $host = strtolower((string)$parts['host']);
    if ($host === 'localhost' || $host === '::1' || str_ends_with($host, '.local')) return false;
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        if (!filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            return false;
        }
    }
    return true;
}

function get_effective_portals_php(): array {
    $base = get_portal_registry();
    $baseMap = [];
    foreach ($base as $p) {
        $baseMap[strtolower($p['id'])] = $p;
    }

    $rows = [];
    try {
        $apiSrcDir = dirname(__DIR__, 2) . '/api/src';
        if (is_file($apiSrcDir . '/Config.php')) {
            require_once $apiSrcDir . '/Config.php';
            $talentDbPath = \TalentLens\Config::dbPath();
            if (is_file($talentDbPath) && is_readable($talentDbPath)) {
                $pdo = new PDO('sqlite:' . $talentDbPath, null, null, [
                    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                ]);
                $pdo->exec('PRAGMA query_only = ON;');
                $pdo->exec('PRAGMA busy_timeout = 3000;');
                $exists = $pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name='tender_portals'")->fetchColumn();
                if ($exists) {
                    $rows = $pdo->query('SELECT domain, label, short_label, base_url, is_enabled, sort_order FROM tender_portals ORDER BY sort_order ASC, id ASC')->fetchAll();
                }
            }
        }
    } catch (Throwable $e) {
        return $base;
    }

    if (!$rows) return $base;

    $effective = [];
    $seen = [];
    foreach ($rows as $r) {
        $domain = strtolower(trim((string)($r['domain'] ?? '')));
        if ($domain === '' || isset($seen[$domain])) continue;
        $seen[$domain] = true;
        if ((int)($r['is_enabled'] ?? 1) !== 1) continue;

        if (isset($baseMap[$domain])) {
            $p = $baseMap[$domain];
            $p['name'] = (string)($r['label'] ?: $p['name']);
            $p['baseUrl'] = (string)($r['base_url'] ?: $p['baseUrl']);
            $effective[] = $p;
        } else {
            $label = trim((string)($r['label'] ?? $domain)) ?: $domain;
            $baseUrl = trim((string)($r['base_url'] ?? '')) ?: "https://{$domain}";
            $effective[] = [
                'id' => $domain,
                'name' => $label,
                'baseUrl' => $baseUrl,
                'defaultDepartment' => $label,
                'defaultOrganization' => $label,
                'type' => 'generic',
            ];
        }
    }
    return $effective;
}

function resolve_abs_url_php(string $href, string $baseUrl): string {
    $h = trim($href);
    if ($h === '' || str_starts_with($h, '#') || stripos($h, 'javascript:') === 0 || stripos($h, 'mailto:') === 0) {
        return '';
    }
    if (preg_match('#^https?://#i', $h)) return $h;
    $p = parse_url($baseUrl);
    if (!$p || empty($p['scheme']) || empty($p['host'])) return $baseUrl;
    $origin = $p['scheme'] . '://' . $p['host'] . (!empty($p['port']) ? ':' . $p['port'] : '');
    if (str_starts_with($h, '//')) return $p['scheme'] . ':' . $h;
    if (str_starts_with($h, '/')) return $origin . $h;
    $dir = isset($p['path']) ? rtrim(dirname($p['path']), '/') : '';
    return $origin . ($dir !== '' ? $dir . '/' : '/') . $h;
}

function crawl_generic_html_php(array $portal, array $crawlerCfg): array {
    $start = microtime(true);
    $warnings = [];
    $rawTenders = [];
    $seenTitles = [];
    $targetUrl = trim((string)($portal['baseUrl'] ?? ('https://' . $portal['id'])));

    if (!is_safe_external_url_php($targetUrl)) {
        return [
            'status' => 'error',
            'mode' => 'generic-http',
            'httpStatus' => null,
            'foundCount' => 0,
            'rawTenders' => [],
            'durationMs' => (int)round((microtime(true) - $start) * 1000),
            'warnings' => $warnings,
            'error' => "Blocked unsafe or invalid portal URL: {$targetUrl}",
        ];
    }

    $resp = curl_request($targetUrl, [
        'timeout' => (int)($crawlerCfg['timeoutMs'] ?? 25000) / 1000,
        'insecure' => !empty($crawlerCfg['allowInsecureTls']),
    ]);

    if (empty($resp['ok'])) {
        return [
            'status' => 'error',
            'mode' => 'generic-http',
            'httpStatus' => $resp['status'] ?? null,
            'foundCount' => 0,
            'rawTenders' => [],
            'durationMs' => (int)round((microtime(true) - $start) * 1000),
            'warnings' => $warnings,
            'error' => (string)($resp['error'] ?? "Failed fetching {$targetUrl}"),
        ];
    }

    $html = (string)($resp['body'] ?? '');
    $httpStatus = (int)($resp['status'] ?? 200);
    $tenderKw = '/\b(tender|nit|rfp|rfq|eoi|bid|procurement|quotation|proposal|e-?tender|corrigendum|empanelment|manpower|software|cloud|erp|it\s+services?|staffing|outsourcing)\b|\.pdf(\?|$)/i';
    $dateRx = '/\b(\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4})\b/i';
    $idRx = '/\b([A-Z]{2,8}[-\/][A-Z0-9\/-]{3,28}|\d{5,10})\b/';

    $pushCandidate = function (string $title, string $href, array $extra = []) use (&$rawTenders, &$seenTitles, $portal, $targetUrl, $idRx): void {
        $cleanTitle = trim((string)preg_replace('/\s+/', ' ', html_entity_decode(strip_tags($title), ENT_QUOTES | ENT_HTML5, 'UTF-8')));
        if (strlen($cleanTitle) < 18 || strlen($cleanTitle) > 500) return;
        $key = strtolower(substr($cleanTitle, 0, 140));
        if (isset($seenTitles[$key])) return;
        $seenTitles[$key] = true;

        $tenderId = $extra['tender_id'] ?? (preg_match($idRx, $cleanTitle, $im) ? $im[1] : null);
        $rawTenders[] = [
            'tender_id' => $tenderId,
            'reference_no' => $extra['reference_no'] ?? null,
            'title' => $cleanTitle,
            'description' => $extra['description'] ?? $cleanTitle,
            'department' => $extra['department'] ?? ($portal['defaultDepartment'] ?? $portal['name']),
            'organization' => $portal['defaultOrganization'] ?? $portal['name'],
            'published_date' => $extra['published_date'] ?? null,
            'closing_date' => $extra['closing_date'] ?? null,
            'estimated_value' => $extra['estimated_value'] ?? null,
            'source_url' => resolve_abs_url_php($href, $targetUrl) ?: $targetUrl,
            'raw_payload' => [
                'adapter' => 'generic-html',
                'portal' => $portal['id'],
                'sourceUrl' => $targetUrl,
            ],
        ];
    };

    libxml_use_internal_errors(true);
    $dom = new DOMDocument();
    @$dom->loadHTML('<?xml encoding="utf-8" ?>' . $html);
    libxml_clear_errors();
    $xpath = new DOMXPath($dom);

    // Pass 1: HTML table rows
    foreach ($xpath->query('//tr') ?: [] as $tr) {
        $tds = $xpath->query('.//td', $tr);
        if (!$tds || $tds->length < 2) continue;
        $texts = [];
        $href = $targetUrl;
        foreach ($tds as $td) {
            $t = trim((string)preg_replace('/\s+/', ' ', $td->textContent ?? ''));
            if ($t !== '') $texts[] = $t;
            if ($href === $targetUrl) {
                $a = $xpath->query('.//a[@href]', $td);
                if ($a && $a->length > 0) {
                    $href = (string)$a->item(0)->getAttribute('href');
                }
            }
        }
        $joined = implode(' | ', $texts);
        if (!preg_match($tenderKw, $joined) && stripos($href, '.pdf') === false) continue;
        $longest = '';
        foreach ($texts as $t) {
            if (strlen($t) > strlen($longest)) $longest = $t;
        }
        preg_match_all($dateRx, $joined, $dm);
        $dates = $dm[1] ?? [];
        $pushCandidate($longest, $href, [
            'description' => substr($joined, 0, 1000),
            'published_date' => $dates[0] ?? null,
            'closing_date' => $dates[1] ?? ($dates[0] ?? null),
        ]);
        if (count($rawTenders) >= 60) break;
    }

    // Pass 2: Fallback anchor link scan
    if (count($rawTenders) < 5) {
        foreach ($xpath->query('//a[@href]') ?: [] as $a) {
            $href = (string)$a->getAttribute('href');
            $text = trim((string)preg_replace('/\s+/', ' ', $a->textContent ?? ''));
            if (!preg_match($tenderKw, $text) && !preg_match($tenderKw, $href)) continue;
            $pushCandidate($text, $href);
            if (count($rawTenders) >= 60) break;
        }
    }

    if (count($rawTenders) === 0) {
        $warnings[] = "Fetched {$targetUrl} (HTTP {$httpStatus}), but no tender table rows or tender/RFP/PDF links were detected (the site may require login or client-side JS rendering).";
    } else {
        $warnings[] = 'Dynamic HTML adapter extracted ' . count($rawTenders) . " candidate row(s) from {$targetUrl}.";
    }

    return [
        'status' => count($rawTenders) > 0 ? 'ok' : 'warning',
        'mode' => 'generic-http',
        'httpStatus' => $httpStatus,
        'foundCount' => count($rawTenders),
        'rawTenders' => $rawTenders,
        'durationMs' => (int)round((microtime(true) - $start) * 1000),
        'warnings' => $warnings,
        'error' => null,
    ];
}

function run_full_crawl(TenderRepository $repo, array $cfg, string $triggerType = 'manual', int $maxPagesOverride = 0): array {
    $lockPath = dirname($cfg['dbPath']) . '/crawl.lock';
    $lockHandle = @fopen($lockPath, 'c+');
    if ($lockHandle && !flock($lockHandle, LOCK_EX | LOCK_NB)) {
        fclose($lockHandle);
        return ['alreadyRunning' => true, 'message' => 'A crawl run is already in progress.'];
    }

    try {
        $runId = $repo->createCrawlRun($triggerType);
        $portals = get_effective_portals_php();
        $llmCallsUsed = 0;

        $totalFound = 0;
        $totalRelevant = 0;
        $totalAdded = 0;
        $totalUpdated = 0;
        $portalResults = [];
        $errorPortals = 0;
        $okPortals = 0;

        foreach ($portals as $portal) {
            try {
                if ($portal['type'] === 'vupadhi') {
                    $res = crawl_vupadhi_php($portal, $cfg['crawler'], $maxPagesOverride);
                } elseif ($portal['type'] === 'apgenco') {
                    $res = crawl_apgenco_php($portal, $cfg['crawler']);
                } elseif ($portal['type'] === 'ts_gateway') {
                    $res = crawl_ts_gateway_php($portal, $cfg['crawler']);
                } else {
                    $res = crawl_generic_html_php($portal, $cfg['crawler']);
                }

                $pRelevant = 0;
                $pAdded = 0;
                $pUpdated = 0;

                foreach ($res['rawTenders'] as $raw) {
                    $totalFound++;
                    $norm = normalize_raw_tender($raw, $portal);
                    $analyzed = analyze_tender_with_ai($norm, $cfg['llm'], $llmCallsUsed);
                    if (empty($analyzed['is_relevant'])) {
                        continue;
                    }
                    $totalRelevant++;
                    $pRelevant++;

                    $saved = $repo->upsertTender($analyzed);
                    if ($saved['action'] === 'added') {
                        $totalAdded++;
                        $pAdded++;
                    } else {
                        $totalUpdated++;
                        $pUpdated++;
                    }
                }

                if ($res['status'] === 'error') $errorPortals++;
                else $okPortals++;

                $portalResults[] = [
                    'portal' => $portal['id'],
                    'name' => $portal['name'],
                    'url' => $portal['baseUrl'],
                    'status' => $res['status'],
                    'mode' => $res['mode'],
                    'httpStatus' => $res['httpStatus'],
                    'found' => $res['foundCount'],
                    'relevant' => $pRelevant,
                    'added' => $pAdded,
                    'updated' => $pUpdated,
                    'durationMs' => $res['durationMs'],
                    'warnings' => $res['warnings'],
                    'error' => $res['error'],
                ];
            } catch (Throwable $e) {
                $errorPortals++;
                $portalResults[] = [
                    'portal' => $portal['id'],
                    'name' => $portal['name'],
                    'url' => $portal['baseUrl'],
                    'status' => 'error',
                    'mode' => 'php-curl',
                    'httpStatus' => null,
                    'found' => 0,
                    'relevant' => 0,
                    'added' => 0,
                    'updated' => 0,
                    'durationMs' => 0,
                    'warnings' => [],
                    'error' => $e->getMessage(),
                ];
            }
        }

        if ($totalAdded + $totalUpdated > 0) {
            $repo->clearSampleTenders();
        }

        $finalStatus = 'completed';
        if ($errorPortals > 0 && $okPortals === 0) $finalStatus = 'failed';
        elseif ($errorPortals > 0) $finalStatus = 'partial';

        $finished = $repo->finishCrawlRun($runId, [
            'status' => $finalStatus,
            'tendersFound' => $totalFound,
            'tendersRelevant' => $totalRelevant,
            'tendersAdded' => $totalAdded,
            'tendersUpdated' => $totalUpdated,
            'portalResults' => $portalResults,
            'errorMessage' => $errorPortals > 0 ? "{$errorPortals} portal(s) encountered errors." : null,
        ]);

        return [
            'alreadyRunning' => false,
            'completed' => true,
            'run' => $finished,
        ];
    } finally {
        if ($lockHandle) {
            flock($lockHandle, LOCK_UN);
            fclose($lockHandle);
        }
    }
}
