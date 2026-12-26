<?php
declare(strict_types=1);

// TalentLens AI — PHP 8+ / PDO SQLite REST API Front Controller (ResellerClub cPanel ready)

error_reporting(E_ALL);
ini_set('display_errors', '0');

require_once __DIR__ . '/src/Config.php';
require_once dirname(__DIR__) . '/config/limitations.php';
require_once __DIR__ . '/src/Response.php';
require_once __DIR__ . '/src/Crypto.php';
require_once __DIR__ . '/src/Database.php';
require_once __DIR__ . '/src/Auth.php';
require_once __DIR__ . '/src/DocumentParser.php';
require_once __DIR__ . '/src/PdfGenerator.php';
require_once __DIR__ . '/src/ResumeEditor.php';
require_once __DIR__ . '/src/LlmClient.php';
require_once __DIR__ . '/src/ScreeningService.php';

use TalentLens\{Auth, Config, Crypto, Database, DocumentParser, Limitations, LlmClient, Response, ResumeEditor, ScreeningService};

header('X-Frame-Options: SAMEORIGIN');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Parse request path relative to /api (supports root domain refrly.com or subdirectory)
$requestUri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$path = preg_replace('#^.*?/api(?:/index\.php)?/?#', '/', $requestUri);
$path = '/' . trim((string)$path, '/');

try {
    $pdo = Database::pdo();

    // -------------------------------------------------------------------------
    // PUBLIC HEALTH & LIMITATIONS CONFIG (never exposes keys or sensitive data)
    // -------------------------------------------------------------------------
    if ($method === 'GET' && $path === '/health') {
        Response::json([
            'ok' => true,
            'app' => Config::get('APP_NAME', 'TalentLens AI'),
            'company' => Config::get('APP_COMPANY', 'Visual IT Solutions Pvt Ltd'),
            'runtime' => 'php-' . PHP_VERSION,
            'db_ready' => true,
        ]);
    }

    if ($method === 'GET' && $path === '/config/limitations') {
        Response::json([
            'ok' => true,
            'limits' => Limitations::get($pdo),
        ]);
    }

    // Ensure admin-managed tender portal & category tables exist and are seeded idempotently
    $ensureTenderTaxonomy = static function (PDO $db): void {
        $db->exec("
            CREATE TABLE IF NOT EXISTS tender_portals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
                label TEXT NOT NULL,
                short_label TEXT NOT NULL DEFAULT '',
                base_url TEXT NOT NULL DEFAULT '',
                is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
            CREATE TABLE IF NOT EXISTS tender_categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                description TEXT NOT NULL DEFAULT '',
                is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
            );
        ");
        $now = gmdate('Y-m-d\TH:i:s\Z');
        if ((int)$db->query('SELECT COUNT(*) FROM tender_portals')->fetchColumn() === 0) {
            $seedPortals = [
                ['tender.apeprocurement.gov.in', 'AP eProcurement', 'AP eProc', 'https://tender.apeprocurement.gov.in', 1],
                ['etender.apgenco.gov.in', 'APGENCO eTender', 'APGENCO', 'https://etender.apgenco.gov.in', 2],
                ['tender.telangana.gov.in', 'Telangana Tender', 'TS Tender', 'https://tender.telangana.gov.in', 3],
                ['eprocurement.telangana.gov.in', 'Telangana eProc', 'TS eProc', 'https://eprocurement.telangana.gov.in', 4],
            ];
            $ins = $db->prepare('INSERT OR IGNORE INTO tender_portals (domain, label, short_label, base_url, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)');
            foreach ($seedPortals as $p) {
                $ins->execute([$p[0], $p[1], $p[2], $p[3], $p[4], $now, $now]);
            }
        }
        if ((int)$db->query('SELECT COUNT(*) FROM tender_categories')->fetchColumn() === 0) {
            $seedCats = [
                ['Manpower', 'Manpower supply and outsourcing tenders', 1],
                ['IT Services', 'IT services, support, and managed services', 2],
                ['Software Development', 'Application and software development projects', 3],
                ['Staff Augmentation', 'Technical staffing and resource augmentation', 4],
                ['Facility Management', 'IT & office facility management services', 5],
                ['ERP / Cloud / Networking', 'ERP implementation, cloud, and networking infrastructure', 6],
            ];
            $ins = $db->prepare('INSERT OR IGNORE INTO tender_categories (name, description, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)');
            foreach ($seedCats as $c) {
                $ins->execute([$c[0], $c[1], $c[2], $now, $now]);
            }
        }
    };

    if ($method === 'GET' && $path === '/config/tender-options') {
        $ensureTenderTaxonomy($pdo);
        $portals = $pdo->query('SELECT id, domain, label, short_label, base_url, sort_order FROM tender_portals WHERE is_enabled = 1 ORDER BY sort_order ASC, label ASC')->fetchAll();
        $categories = $pdo->query('SELECT id, name, description, sort_order FROM tender_categories WHERE is_enabled = 1 ORDER BY sort_order ASC, name ASC')->fetchAll();
        Response::json(['ok' => true, 'portals' => $portals, 'categories' => $categories]);
    }

    // -------------------------------------------------------------------------
    // AUTHENTICATION ENDPOINTS
    // -------------------------------------------------------------------------
    if ($method === 'POST' && $path === '/auth/login') {
        $body = Response::readJsonBody();
        $email = strtolower(trim((string)($body['email'] ?? '')));
        $password = (string)($body['password'] ?? '');
        $portal = strtolower(trim((string)($body['portal'] ?? 'user')));

        if ($email === '' || $password === '') {
            Response::json(['error' => 'Email and password are required.'], 400);
        }

        $stmt = $pdo->prepare('SELECT * FROM users WHERE email = ? LIMIT 1');
        $stmt->execute([$email]);
        $user = $stmt->fetch();

        if (!$user || !Crypto::verifyPassword($password, (string)$user['password_hash'])) {
            Response::json(['error' => 'Invalid email or password.'], 401);
        }
        if ((int)$user['is_active'] !== 1) {
            Response::json(['error' => 'This account has been deactivated. Contact your Visual IT administrator.'], 403);
        }
        if ($portal === 'admin' && $user['role'] !== 'admin') {
            Response::json(['error' => 'This account does not have Administrator access. Please use User Login.'], 403);
        }

        $pdo->prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
            ->execute([gmdate('Y-m-d\TH:i:s\Z'), gmdate('Y-m-d\TH:i:s\Z'), $user['id']]);

        $token = Auth::createSession($pdo, (int)$user['id']);
        Response::json([
            'token' => $token,
            'user' => [
                'id' => (int)$user['id'],
                'full_name' => $user['full_name'],
                'email' => $user['email'],
                'role' => $user['role'],
                'is_active' => (int)$user['is_active'],
            ],
        ]);
    }

    if ($method === 'POST' && $path === '/auth/logout') {
        Auth::revokeSession($pdo);
        Response::json(['ok' => true]);
    }

    if ($method === 'GET' && $path === '/auth/me') {
        $user = Auth::currentUser($pdo);
        if (!$user) {
            Response::json(['error' => 'Not authenticated.'], 401);
        }
        Response::json(['user' => $user]);
    }

    // -------------------------------------------------------------------------
    // ADMIN PORTAL ENDPOINTS (strictly role === 'admin')
    // -------------------------------------------------------------------------
    if (str_starts_with($path, '/admin/')) {
        $admin = Auth::requireAdmin($pdo);

        // 1. Dashboard KPIs
        if ($method === 'GET' && $path === '/admin/dashboard') {
            $totalJds = (int)$pdo->query('SELECT COUNT(*) FROM job_descriptions')->fetchColumn();
            $totalResumes = (int)$pdo->query('SELECT COUNT(*) FROM resumes')->fetchColumn();
            $avgMatch = (float)$pdo->query('SELECT COALESCE(ROUND(AVG(match_percentage), 1), 0) FROM resumes')->fetchColumn();
            $activeUsers = (int)$pdo->query('SELECT COUNT(*) FROM users WHERE is_active = 1')->fetchColumn();
            $totalUsers = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
            $editedCount = (int)$pdo->query('SELECT COUNT(*) FROM edited_resumes')->fetchColumn();

            $activeProv = $pdo->query('SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1')->fetch();
            $providerSummary = null;
            if ($activeProv) {
                $resolved = LlmClient::resolveProviderKey($activeProv);
                $providerSummary = [
                    'id' => (int)$activeProv['id'],
                    'provider_key' => $activeProv['provider_key'],
                    'display_name' => $activeProv['display_name'],
                    'model_name' => $activeProv['model_name'],
                    'is_enabled' => (int)$activeProv['is_enabled'] === 1,
                    'has_key' => $resolved['key'] !== '',
                    'key_source' => $resolved['source'],
                    'last_test_status' => $activeProv['last_test_status'],
                    'last_tested_at' => $activeProv['last_tested_at'],
                ];
            }

            $distStmt = $pdo->query("
                SELECT
                    SUM(CASE WHEN match_percentage >= 80 THEN 1 ELSE 0 END) AS strong_fit,
                    SUM(CASE WHEN match_percentage >= 60 AND match_percentage < 80 THEN 1 ELSE 0 END) AS good_fit,
                    SUM(CASE WHEN match_percentage >= 40 AND match_percentage < 60 THEN 1 ELSE 0 END) AS moderate_fit,
                    SUM(CASE WHEN match_percentage < 40 THEN 1 ELSE 0 END) AS low_fit
                FROM resumes
            ");
            $dist = $distStmt->fetch() ?: ['strong_fit' => 0, 'good_fit' => 0, 'moderate_fit' => 0, 'low_fit' => 0];

            $recent = $pdo->query("
                SELECT r.id, r.candidate_name, r.match_percentage, r.candidate_experience_label, r.created_at,
                       j.company_name AS jd_company_name, j.role_title AS jd_role_title,
                       si.overall_verdict
                FROM resumes r
                JOIN job_descriptions j ON j.id = r.jd_id
                LEFT JOIN screening_insights si ON si.resume_id = r.id
                ORDER BY r.created_at DESC
                LIMIT 6
            ")->fetchAll();

            Response::json([
                'kpis' => [
                    'total_jds' => $totalJds,
                    'total_resumes' => $totalResumes,
                    'avg_match_pct' => $avgMatch,
                    'active_users' => $activeUsers,
                    'total_users' => $totalUsers,
                    'edited_resumes_count' => $editedCount,
                ],
                'active_provider' => $providerSummary,
                'match_distribution' => array_map('intval', $dist),
                'recent_screenings' => $recent,
            ]);
        }

        // 2. User Control CRUD
        if ($method === 'GET' && $path === '/admin/users') {
            $search = trim((string)($_GET['search'] ?? ''));
            $role = trim((string)($_GET['role'] ?? ''));
            $status = trim((string)($_GET['status'] ?? ''));
            $page = max(1, (int)($_GET['page'] ?? 1));
            $perPage = min(100, max(5, (int)($_GET['per_page'] ?? 10)));

            $where = [];
            $params = [];
            if ($search !== '') {
                $where[] = '(full_name LIKE ? OR email LIKE ?)';
                $params[] = "%{$search}%";
                $params[] = "%{$search}%";
            }
            if ($role !== '' && in_array($role, ['admin', 'user'], true)) {
                $where[] = 'role = ?';
                $params[] = $role;
            }
            if ($status === 'active' || $status === 'inactive') {
                $where[] = 'is_active = ?';
                $params[] = $status === 'active' ? 1 : 0;
            }
            $whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM users {$whereSql}");
            $countStmt->execute($params);
            $total = (int)$countStmt->fetchColumn();

            $offset = ($page - 1) * $perPage;
            $stmt = $pdo->prepare("SELECT id, full_name, email, role, is_active, last_login_at, created_at FROM users {$whereSql} ORDER BY id DESC LIMIT ? OFFSET ?");
            $stmt->execute([...$params, $perPage, $offset]);
            Response::json([
                'items' => $stmt->fetchAll(),
                'total' => $total,
                'page' => $page,
                'per_page' => $perPage,
            ]);
        }

        if ($method === 'POST' && $path === '/admin/users') {
            $b = Response::readJsonBody();
            $fullName = trim((string)($b['full_name'] ?? ''));
            $email = strtolower(trim((string)($b['email'] ?? '')));
            $password = (string)($b['password'] ?? '');
            $role = in_array(($b['role'] ?? 'user'), ['admin', 'user'], true) ? $b['role'] : 'user';
            $isActive = isset($b['is_active']) ? ((int)(bool)$b['is_active']) : 1;

            if ($fullName === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8) {
                Response::json(['error' => 'Valid full name, email, and password (minimum 8 characters) are required.'], 400);
            }
            $exists = $pdo->prepare('SELECT id FROM users WHERE email = ?');
            $exists->execute([$email]);
            if ($exists->fetch()) {
                Response::json(['error' => 'An account with this email already exists.'], 409);
            }
            $stmt = $pdo->prepare('INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?)');
            $stmt->execute([$fullName, $email, Crypto::hashPassword($password), $role, $isActive]);
            Response::json(['id' => (int)$pdo->lastInsertId(), 'ok' => true], 201);
        }

        if ($method === 'PUT' && preg_match('#^/admin/users/(\d+)$#', $path, $m)) {
            $uid = (int)$m[1];
            $b = Response::readJsonBody();
            $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
            $stmt->execute([$uid]);
            $existing = $stmt->fetch();
            if (!$existing) {
                Response::json(['error' => 'User not found.'], 404);
            }
            $fullName = trim((string)($b['full_name'] ?? $existing['full_name']));
            $email = strtolower(trim((string)($b['email'] ?? $existing['email'])));
            $role = in_array(($b['role'] ?? $existing['role']), ['admin', 'user'], true) ? ($b['role'] ?? $existing['role']) : $existing['role'];
            $isActive = isset($b['is_active']) ? ((int)(bool)$b['is_active']) : (int)$existing['is_active'];

            if ($uid === (int)$admin['id'] && ($isActive === 0 || $role !== 'admin')) {
                Response::json(['error' => 'You cannot deactivate or demote your own currently logged-in Admin account.'], 400);
            }
            if ($fullName === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::json(['error' => 'Valid full name and email are required.'], 400);
            }

            $upd = $pdo->prepare('UPDATE users SET full_name = ?, email = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?');
            $upd->execute([$fullName, $email, $role, $isActive, gmdate('Y-m-d\TH:i:s\Z'), $uid]);
            if ($isActive === 0) {
                $pdo->prepare('DELETE FROM user_sessions WHERE user_id = ?')->execute([$uid]);
            }
            Response::json(['ok' => true]);
        }

        if ($method === 'POST' && preg_match('#^/admin/users/(\d+)/reset-password$#', $path, $m)) {
            $uid = (int)$m[1];
            $b = Response::readJsonBody();
            $newPass = (string)($b['new_password'] ?? '');
            if (strlen($newPass) < 8) {
                Response::json(['error' => 'New password must be at least 8 characters.'], 400);
            }
            $upd = $pdo->prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?');
            $upd->execute([Crypto::hashPassword($newPass), gmdate('Y-m-d\TH:i:s\Z'), $uid]);
            if ($upd->rowCount() === 0) {
                Response::json(['error' => 'User not found.'], 404);
            }
            $pdo->prepare('DELETE FROM user_sessions WHERE user_id = ?')->execute([$uid]);
            Response::json(['ok' => true]);
        }

        if ($method === 'DELETE' && preg_match('#^/admin/users/(\d+)$#', $path, $m)) {
            $uid = (int)$m[1];
            if ($uid === (int)$admin['id']) {
                Response::json(['error' => 'You cannot delete your own currently logged-in Admin account.'], 400);
            }
            $del = $pdo->prepare('DELETE FROM users WHERE id = ?');
            $del->execute([$uid]);
            Response::json(['ok' => true]);
        }

        // 3. LLM Provider & Encrypted API Key Manager
        if ($method === 'GET' && $path === '/admin/llm-providers') {
            $rows = $pdo->query('SELECT * FROM llm_providers ORDER BY is_active DESC, id ASC')->fetchAll();
            $items = array_map(static function (array $r): array {
                $resolved = LlmClient::resolveProviderKey($r);
                return [
                    'id' => (int)$r['id'],
                    'provider_key' => $r['provider_key'],
                    'display_name' => $r['display_name'],
                    'provider_type' => $r['provider_type'],
                    'api_base_url' => $r['api_base_url'],
                    'model_name' => $r['model_name'],
                    'env_key_name' => $r['env_key_name'],
                    'has_key' => $resolved['key'] !== '',
                    'key_source' => $resolved['source'],
                    'api_key_masked' => $resolved['masked'],
                    'is_enabled' => (int)$r['is_enabled'] === 1,
                    'is_active' => (int)$r['is_active'] === 1,
                    'last_tested_at' => $r['last_tested_at'],
                    'last_test_status' => $r['last_test_status'],
                    'last_test_message' => $r['last_test_message'],
                    'updated_at' => $r['updated_at'],
                ];
            }, $rows);
            Response::json(['items' => $items]);
        }

        if ($method === 'POST' && $path === '/admin/llm-providers') {
            $b = Response::readJsonBody();
            $providerKey = strtolower(preg_replace('/[^a-zA-Z0-9_\-]/', '', trim((string)($b['provider_key'] ?? ''))));
            $displayName = trim((string)($b['display_name'] ?? ''));
            $providerType = (string)($b['provider_type'] ?? 'openai_compatible');
            $baseUrl = trim((string)($b['api_base_url'] ?? ''));
            $modelName = trim((string)($b['model_name'] ?? ''));
            $envKeyName = trim((string)($b['env_key_name'] ?? ''));
            $rawKey = trim((string)($b['api_key'] ?? ''));
            $isEnabled = isset($b['is_enabled']) ? (int)(bool)$b['is_enabled'] : 1;
            $isActive = isset($b['is_active']) ? (int)(bool)$b['is_active'] : 0;

            if ($providerKey === '' || $displayName === '' || $baseUrl === '' || $modelName === '') {
                Response::json(['error' => 'Provider key, display name, base URL, and model name are required.'], 400);
            }
            if (!in_array($providerType, ['gemini', 'openai', 'anthropic', 'openai_compatible'], true)) {
                Response::json(['error' => 'Invalid provider_type.'], 400);
            }
            $enc = $rawKey !== '' ? Crypto::encryptSecret($rawKey) : null;
            $masked = $rawKey !== '' ? Crypto::maskSecret($rawKey) : null;

            if ($isActive === 1) {
                $pdo->exec('UPDATE llm_providers SET is_active = 0');
                $isEnabled = 1;
            }
            $stmt = $pdo->prepare('INSERT INTO llm_providers (provider_key, display_name, provider_type, api_base_url, model_name, env_key_name, api_key_encrypted, api_key_masked, is_enabled, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
            $stmt->execute([$providerKey, $displayName, $providerType, $baseUrl, $modelName, $envKeyName ?: null, $enc, $masked, $isEnabled, $isActive]);
            Response::json(['id' => (int)$pdo->lastInsertId(), 'ok' => true], 201);
        }

        if ($method === 'PUT' && preg_match('#^/admin/llm-providers/(\d+)$#', $path, $m)) {
            $pid = (int)$m[1];
            $stmt = $pdo->prepare('SELECT * FROM llm_providers WHERE id = ?');
            $stmt->execute([$pid]);
            $existing = $stmt->fetch();
            if (!$existing) {
                Response::json(['error' => 'LLM provider not found.'], 404);
            }
            $b = Response::readJsonBody();
            $displayName = trim((string)($b['display_name'] ?? $existing['display_name']));
            $providerType = in_array(($b['provider_type'] ?? $existing['provider_type']), ['gemini', 'openai', 'anthropic', 'openai_compatible'], true)
                ? ($b['provider_type'] ?? $existing['provider_type'])
                : $existing['provider_type'];
            $baseUrl = trim((string)($b['api_base_url'] ?? $existing['api_base_url']));
            $modelName = trim((string)($b['model_name'] ?? $existing['model_name']));
            $envKeyName = array_key_exists('env_key_name', $b) ? trim((string)$b['env_key_name']) : $existing['env_key_name'];
            $isEnabled = array_key_exists('is_enabled', $b) ? (int)(bool)$b['is_enabled'] : (int)$existing['is_enabled'];
            $isActive = array_key_exists('is_active', $b) ? (int)(bool)$b['is_active'] : (int)$existing['is_active'];

            $enc = $existing['api_key_encrypted'];
            $masked = $existing['api_key_masked'];
            if (!empty($b['clear_api_key'])) {
                $enc = null;
                $masked = null;
            } elseif (isset($b['api_key']) && trim((string)$b['api_key']) !== '') {
                $rawKey = trim((string)$b['api_key']);
                $enc = Crypto::encryptSecret($rawKey);
                $masked = Crypto::maskSecret($rawKey);
            }

            if ($isActive === 1) {
                $pdo->exec('UPDATE llm_providers SET is_active = 0');
                $isEnabled = 1;
            }
            if ($isEnabled === 0) {
                $isActive = 0;
            }

            $upd = $pdo->prepare('UPDATE llm_providers SET display_name = ?, provider_type = ?, api_base_url = ?, model_name = ?, env_key_name = ?, api_key_encrypted = ?, api_key_masked = ?, is_enabled = ?, is_active = ?, updated_at = ? WHERE id = ?');
            $upd->execute([$displayName, $providerType, $baseUrl, $modelName, $envKeyName ?: null, $enc, $masked, $isEnabled, $isActive, gmdate('Y-m-d\TH:i:s\Z'), $pid]);
            Response::json(['ok' => true]);
        }

        if ($method === 'POST' && preg_match('#^/admin/llm-providers/(\d+)/activate$#', $path, $m)) {
            $pid = (int)$m[1];
            $exists = $pdo->prepare('SELECT id FROM llm_providers WHERE id = ?');
            $exists->execute([$pid]);
            if (!$exists->fetch()) {
                Response::json(['error' => 'Provider not found.'], 404);
            }
            $pdo->exec('UPDATE llm_providers SET is_active = 0');
            $pdo->prepare('UPDATE llm_providers SET is_active = 1, is_enabled = 1, updated_at = ? WHERE id = ?')
                ->execute([gmdate('Y-m-d\TH:i:s\Z'), $pid]);
            Response::json(['ok' => true]);
        }

        if ($method === 'POST' && preg_match('#^/admin/llm-providers/(\d+)/test$#', $path, $m)) {
            $pid = (int)$m[1];
            $stmt = $pdo->prepare('SELECT * FROM llm_providers WHERE id = ?');
            $stmt->execute([$pid]);
            $provider = $stmt->fetch();
            if (!$provider) {
                Response::json(['error' => 'Provider not found.'], 404);
            }
            $b = Response::readJsonBody();
            $overrideKey = isset($b['api_key']) && trim((string)$b['api_key']) !== '' ? trim((string)$b['api_key']) : null;
            $now = gmdate('Y-m-d\TH:i:s\Z');
            try {
                $testRes = LlmClient::testConnection($provider, $overrideKey);
                $msg = "Connected ({$testRes['latency_ms']} ms) using {$testRes['model']}";
                $pdo->prepare('UPDATE llm_providers SET last_tested_at = ?, last_test_status = ?, last_test_message = ? WHERE id = ?')
                    ->execute([$now, 'ok', $msg, $pid]);
                Response::json($testRes + ['message' => $msg]);
            } catch (\Throwable $e) {
                $err = $e->getMessage();
                $pdo->prepare('UPDATE llm_providers SET last_tested_at = ?, last_test_status = ?, last_test_message = ? WHERE id = ?')
                    ->execute([$now, 'error', substr($err, 0, 400), $pid]);
                Response::json(['ok' => false, 'error' => $err], (int)$e->getCode() >= 400 ? (int)$e->getCode() : 502);
            }
        }

        if ($method === 'DELETE' && preg_match('#^/admin/llm-providers/(\d+)$#', $path, $m)) {
            $pid = (int)$m[1];
            $pdo->prepare('DELETE FROM llm_providers WHERE id = ?')->execute([$pid]);
            Response::json(['ok' => true]);
        }

        // 4. Uploaded JDs Table
        if ($method === 'GET' && $path === '/admin/jds') {
            $search = trim((string)($_GET['search'] ?? ''));
            $company = trim((string)($_GET['company'] ?? ''));
            $minExp = $_GET['min_exp'] ?? '';
            $page = max(1, (int)($_GET['page'] ?? 1));
            $perPage = min(100, max(5, (int)($_GET['per_page'] ?? 10)));

            $where = [];
            $params = [];
            if ($search !== '') {
                $where[] = '(j.company_name LIKE ? OR j.role_title LIKE ? OR j.top_skills_json LIKE ? OR j.offered_package LIKE ?)';
                $params = array_merge($params, ["%{$search}%", "%{$search}%", "%{$search}%", "%{$search}%"]);
            }
            if ($company !== '') {
                $where[] = 'j.company_name LIKE ?';
                $params[] = "%{$company}%";
            }
            if ($minExp !== '' && is_numeric($minExp)) {
                $where[] = 'j.required_experience_years >= ?';
                $params[] = (float)$minExp;
            }
            $whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM job_descriptions j {$whereSql}");
            $countStmt->execute($params);
            $total = (int)$countStmt->fetchColumn();

            $offset = ($page - 1) * $perPage;
            $stmt = $pdo->prepare("
                SELECT j.id, j.original_filename, j.company_name, j.role_title, j.top_skills_json,
                       j.required_experience_years, j.required_experience_label, j.offered_package,
                       j.location, j.employment_type, j.llm_provider_used, j.created_at,
                       u.full_name AS uploaded_by_name,
                       (SELECT COUNT(*) FROM resumes r WHERE r.jd_id = j.id) AS resume_count
                FROM job_descriptions j
                LEFT JOIN users u ON u.id = j.uploaded_by
                {$whereSql}
                ORDER BY j.created_at DESC
                LIMIT ? OFFSET ?
            ");
            $stmt->execute([...$params, $perPage, $offset]);
            $rows = array_map(static function (array $r): array {
                $r['top_skills'] = json_decode((string)$r['top_skills_json'], true) ?: [];
                unset($r['top_skills_json']);
                return $r;
            }, $stmt->fetchAll());

            Response::json(['items' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage]);
        }

        if ($method === 'GET' && preg_match('#^/admin/jds/(\d+)$#', $path, $m)) {
            $stmt = $pdo->prepare('SELECT * FROM job_descriptions WHERE id = ?');
            $stmt->execute([(int)$m[1]]);
            $jd = $stmt->fetch();
            if (!$jd) {
                Response::json(['error' => 'Job description not found.'], 404);
            }
            $jd['top_skills'] = json_decode((string)$jd['top_skills_json'], true) ?: [];
            $jd['parsed'] = json_decode((string)$jd['parsed_json'], true) ?: [];
            Response::json(['jd' => $jd]);
        }

        if ($method === 'PUT' && preg_match('#^/admin/jds/(\d+)$#', $path, $m)) {
            $id = (int)$m[1];
            $b = Response::readJsonBody();
            $skills = is_array($b['top_skills'] ?? null)
                ? array_values(array_filter(array_map('trim', $b['top_skills'])))
                : array_values(array_filter(array_map('trim', explode(',', (string)($b['top_skills'] ?? '')))));
            $reqExpYears = isset($b['required_experience_years']) && is_numeric($b['required_experience_years'])
                ? (float)$b['required_experience_years'] : null;

            $upd = $pdo->prepare('UPDATE job_descriptions SET company_name = ?, role_title = ?, top_skills_json = ?, required_experience_years = ?, required_experience_label = ?, offered_package = ?, location = ?, employment_type = ?, updated_at = ? WHERE id = ?');
            $upd->execute([
                trim((string)($b['company_name'] ?? 'Not Specified')),
                trim((string)($b['role_title'] ?? 'Untitled Role')),
                json_encode($skills, JSON_UNESCAPED_UNICODE),
                $reqExpYears,
                trim((string)($b['required_experience_label'] ?? ($reqExpYears !== null ? "{$reqExpYears} years" : 'Not Specified'))),
                trim((string)($b['offered_package'] ?? 'Not Specified')),
                trim((string)($b['location'] ?? 'Not Specified')),
                trim((string)($b['employment_type'] ?? 'Full-Time')),
                gmdate('Y-m-d\TH:i:s\Z'),
                $id,
            ]);
            Response::json(['ok' => true]);
        }

        if ($method === 'DELETE' && preg_match('#^/admin/jds/(\d+)$#', $path, $m)) {
            $pdo->prepare('DELETE FROM job_descriptions WHERE id = ?')->execute([(int)$m[1]]);
            Response::json(['ok' => true]);
        }

        // 5. Uploaded Resumes Table & Full Insights
        if ($method === 'GET' && $path === '/admin/resumes') {
            $search = trim((string)($_GET['search'] ?? ''));
            $jdId = $_GET['jd_id'] ?? '';
            $minMatch = $_GET['min_match'] ?? '';
            $page = max(1, (int)($_GET['page'] ?? 1));
            $perPage = min(100, max(5, (int)($_GET['per_page'] ?? 10)));

            $where = [];
            $params = [];
            if ($search !== '') {
                $where[] = '(r.candidate_name LIKE ? OR r.candidate_email LIKE ? OR r.candidate_phone LIKE ? OR j.company_name LIKE ? OR j.role_title LIKE ? OR j.top_skills_json LIKE ?)';
                $params = array_merge($params, array_fill(0, 6, "%{$search}%"));
            }
            if ($jdId !== '' && is_numeric($jdId)) {
                $where[] = 'r.jd_id = ?';
                $params[] = (int)$jdId;
            }
            if ($minMatch !== '' && is_numeric($minMatch)) {
                $where[] = 'r.match_percentage >= ?';
                $params[] = (float)$minMatch;
            }
            $whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

            $countStmt = $pdo->prepare("SELECT COUNT(*) FROM resumes r JOIN job_descriptions j ON j.id = r.jd_id {$whereSql}");
            $countStmt->execute($params);
            $total = (int)$countStmt->fetchColumn();

            $offset = ($page - 1) * $perPage;
            $stmt = $pdo->prepare("
                SELECT r.id, r.jd_id, r.original_filename, r.candidate_name, r.candidate_email, r.candidate_phone,
                       r.candidate_experience_years, r.candidate_experience_label, r.current_role, r.match_percentage, r.created_at,
                       j.company_name AS jd_company_name, j.role_title AS jd_role_title, j.top_skills_json AS jd_top_skills_json,
                       j.required_experience_years AS jd_required_experience_years, j.required_experience_label AS jd_required_experience_label,
                       j.offered_package AS jd_offered_package,
                       si.overall_verdict
                FROM resumes r
                JOIN job_descriptions j ON j.id = r.jd_id
                LEFT JOIN screening_insights si ON si.resume_id = r.id
                {$whereSql}
                ORDER BY r.created_at DESC, r.match_percentage DESC
                LIMIT ? OFFSET ?
            ");
            $stmt->execute([...$params, $perPage, $offset]);
            $rows = array_map(static function (array $r): array {
                $r['jd_top_skills'] = json_decode((string)$r['jd_top_skills_json'], true) ?: [];
                unset($r['jd_top_skills_json']);
                return $r;
            }, $stmt->fetchAll());

            Response::json(['items' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage]);
        }

        if ($method === 'GET' && preg_match('#^/admin/resumes/(\d+)/insights$#', $path, $m)) {
            $payload = loadFullResumeInsight($pdo, (int)$m[1]);
            if (!$payload) {
                Response::json(['error' => 'Resume insight not found.'], 404);
            }
            Response::json($payload);
        }

        if ($method === 'PUT' && preg_match('#^/admin/resumes/(\d+)$#', $path, $m)) {
            $id = (int)$m[1];
            $b = Response::readJsonBody();
            $expYears = isset($b['candidate_experience_years']) && is_numeric($b['candidate_experience_years'])
                ? (float)$b['candidate_experience_years'] : null;
            $matchPct = isset($b['match_percentage']) && is_numeric($b['match_percentage'])
                ? max(0.0, min(100.0, (float)$b['match_percentage'])) : 0.0;

            $pdo->prepare('UPDATE resumes SET candidate_name = ?, candidate_email = ?, candidate_phone = ?, candidate_experience_years = ?, candidate_experience_label = ?, match_percentage = ?, updated_at = ? WHERE id = ?')
                ->execute([
                    trim((string)($b['candidate_name'] ?? 'Unknown Candidate')),
                    trim((string)($b['candidate_email'] ?? '')),
                    trim((string)($b['candidate_phone'] ?? '')),
                    $expYears,
                    trim((string)($b['candidate_experience_label'] ?? ($expYears !== null ? "{$expYears} years" : 'Not Specified'))),
                    $matchPct,
                    gmdate('Y-m-d\TH:i:s\Z'),
                    $id,
                ]);
            $pdo->prepare('UPDATE screening_insights SET match_percentage = ?, updated_at = ? WHERE resume_id = ?')
                ->execute([$matchPct, gmdate('Y-m-d\TH:i:s\Z'), $id]);
            Response::json(['ok' => true]);
        }

        if ($method === 'DELETE' && preg_match('#^/admin/resumes/(\d+)$#', $path, $m)) {
            $pdo->prepare('DELETE FROM resumes WHERE id = ?')->execute([(int)$m[1]]);
            Response::json(['ok' => true]);
        }

        if ($method === 'PUT' && $path === '/admin/limitations') {
            $b = Response::readJsonBody();
            $allowedKeys = [
                'max_screening_batch_size' => [1, 50],
                'max_edit_batch_size' => [1, 50],
                'max_file_size_mb' => [1, 25],
                'max_total_upload_mb' => [5, 64],
            ];
            $now = gmdate('Y-m-d\TH:i:s\Z');
            $stmt = $pdo->prepare('INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at');
            foreach ($allowedKeys as $key => [$min, $max]) {
                if (isset($b[$key]) && is_numeric($b[$key])) {
                    $clamped = max($min, min($max, (int)$b[$key]));
                    $stmt->execute([$key, (string)$clamped, $now]);
                }
            }
            Response::json(['ok' => true, 'limits' => Limitations::get($pdo)]);
        }

        // ---- Tender Portals Management ----
        if ($path === '/admin/tender-portals' || preg_match('#^/admin/tender-portals/(\d+)$#', $path)) {
            $ensureTenderTaxonomy($pdo);
        }

        if ($method === 'GET' && $path === '/admin/tender-portals') {
            $items = $pdo->query('SELECT * FROM tender_portals ORDER BY sort_order ASC, id ASC')->fetchAll();
            foreach ($items as &$row) {
                $row['id'] = (int)$row['id'];
                $row['is_enabled'] = (int)$row['is_enabled'];
                $row['sort_order'] = (int)$row['sort_order'];
            }
            unset($row);
            Response::json(['items' => $items]);
        }

        if ($method === 'POST' && $path === '/admin/tender-portals') {
            $b = Response::readJsonBody();
            $domain = strtolower(trim((string)($b['domain'] ?? '')));
            $domain = preg_replace('#^https?://#i', '', $domain) ?? $domain;
            $domain = rtrim(explode('/', $domain)[0], '/');
            $label = trim((string)($b['label'] ?? ''));
            $shortLabel = trim((string)($b['short_label'] ?? '')) ?: $label;
            $baseUrl = trim((string)($b['base_url'] ?? ''));
            if ($baseUrl === '' && $domain !== '') {
                $baseUrl = 'https://' . $domain;
            }
            $isEnabled = isset($b['is_enabled']) ? ((int)$b['is_enabled'] ? 1 : 0) : 1;
            $sortOrder = isset($b['sort_order']) && is_numeric($b['sort_order']) ? (int)$b['sort_order'] : 0;

            if ($domain === '' || $label === '') {
                Response::json(['error' => 'Portal domain and display label are required.'], 400);
            }
            $dup = $pdo->prepare('SELECT id FROM tender_portals WHERE domain = ? LIMIT 1');
            $dup->execute([$domain]);
            if ($dup->fetch()) {
                Response::json(['error' => 'A portal with this domain already exists.'], 409);
            }
            $now = gmdate('Y-m-d\TH:i:s\Z');
            $pdo->prepare('INSERT INTO tender_portals (domain, label, short_label, base_url, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$domain, $label, $shortLabel, $baseUrl, $isEnabled, $sortOrder, $now, $now]);
            Response::json(['ok' => true, 'id' => (int)$pdo->lastInsertId()], 201);
        }

        if ($method === 'PUT' && preg_match('#^/admin/tender-portals/(\d+)$#', $path, $m)) {
            $id = (int)$m[1];
            $existing = $pdo->prepare('SELECT * FROM tender_portals WHERE id = ? LIMIT 1');
            $existing->execute([$id]);
            $row = $existing->fetch();
            if (!$row) {
                Response::json(['error' => 'Tender portal not found.'], 404);
            }
            $b = Response::readJsonBody();
            $domain = array_key_exists('domain', $b) ? strtolower(trim((string)$b['domain'])) : (string)$row['domain'];
            $domain = preg_replace('#^https?://#i', '', $domain) ?? $domain;
            $domain = rtrim(explode('/', $domain)[0], '/');
            $label = array_key_exists('label', $b) ? trim((string)$b['label']) : (string)$row['label'];
            $shortLabel = array_key_exists('short_label', $b) ? (trim((string)$b['short_label']) ?: $label) : (string)$row['short_label'];
            $baseUrl = array_key_exists('base_url', $b) ? trim((string)$b['base_url']) : (string)$row['base_url'];
            $isEnabled = array_key_exists('is_enabled', $b) ? ((int)$b['is_enabled'] ? 1 : 0) : (int)$row['is_enabled'];
            $sortOrder = array_key_exists('sort_order', $b) && is_numeric($b['sort_order']) ? (int)$b['sort_order'] : (int)$row['sort_order'];

            if ($domain === '' || $label === '') {
                Response::json(['error' => 'Portal domain and display label are required.'], 400);
            }
            $dup = $pdo->prepare('SELECT id FROM tender_portals WHERE domain = ? AND id != ? LIMIT 1');
            $dup->execute([$domain, $id]);
            if ($dup->fetch()) {
                Response::json(['error' => 'Another portal already uses this domain.'], 409);
            }
            $now = gmdate('Y-m-d\TH:i:s\Z');
            $pdo->prepare('UPDATE tender_portals SET domain = ?, label = ?, short_label = ?, base_url = ?, is_enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?')
                ->execute([$domain, $label, $shortLabel, $baseUrl, $isEnabled, $sortOrder, $now, $id]);
            Response::json(['ok' => true]);
        }

        if ($method === 'DELETE' && preg_match('#^/admin/tender-portals/(\d+)$#', $path, $m)) {
            $pdo->prepare('DELETE FROM tender_portals WHERE id = ?')->execute([(int)$m[1]]);
            Response::json(['ok' => true]);
        }

        // ---- Tender Categories Management ----
        if ($path === '/admin/tender-categories' || preg_match('#^/admin/tender-categories/(\d+)$#', $path)) {
            $ensureTenderTaxonomy($pdo);
        }

        if ($method === 'GET' && $path === '/admin/tender-categories') {
            $items = $pdo->query('SELECT * FROM tender_categories ORDER BY sort_order ASC, id ASC')->fetchAll();
            foreach ($items as &$row) {
                $row['id'] = (int)$row['id'];
                $row['is_enabled'] = (int)$row['is_enabled'];
                $row['sort_order'] = (int)$row['sort_order'];
            }
            unset($row);
            Response::json(['items' => $items]);
        }

        if ($method === 'POST' && $path === '/admin/tender-categories') {
            $b = Response::readJsonBody();
            $name = trim((string)($b['name'] ?? ''));
            $description = trim((string)($b['description'] ?? ''));
            $isEnabled = isset($b['is_enabled']) ? ((int)$b['is_enabled'] ? 1 : 0) : 1;
            $sortOrder = isset($b['sort_order']) && is_numeric($b['sort_order']) ? (int)$b['sort_order'] : 0;

            if ($name === '') {
                Response::json(['error' => 'Category name is required.'], 400);
            }
            $dup = $pdo->prepare('SELECT id FROM tender_categories WHERE name = ? LIMIT 1');
            $dup->execute([$name]);
            if ($dup->fetch()) {
                Response::json(['error' => 'A category with this name already exists.'], 409);
            }
            $now = gmdate('Y-m-d\TH:i:s\Z');
            $pdo->prepare('INSERT INTO tender_categories (name, description, is_enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$name, $description, $isEnabled, $sortOrder, $now, $now]);
            Response::json(['ok' => true, 'id' => (int)$pdo->lastInsertId()], 201);
        }

        if ($method === 'PUT' && preg_match('#^/admin/tender-categories/(\d+)$#', $path, $m)) {
            $id = (int)$m[1];
            $existing = $pdo->prepare('SELECT * FROM tender_categories WHERE id = ? LIMIT 1');
            $existing->execute([$id]);
            $row = $existing->fetch();
            if (!$row) {
                Response::json(['error' => 'Tender category not found.'], 404);
            }
            $b = Response::readJsonBody();
            $name = array_key_exists('name', $b) ? trim((string)$b['name']) : (string)$row['name'];
            $description = array_key_exists('description', $b) ? trim((string)$b['description']) : (string)$row['description'];
            $isEnabled = array_key_exists('is_enabled', $b) ? ((int)$b['is_enabled'] ? 1 : 0) : (int)$row['is_enabled'];
            $sortOrder = array_key_exists('sort_order', $b) && is_numeric($b['sort_order']) ? (int)$b['sort_order'] : (int)$row['sort_order'];

            if ($name === '') {
                Response::json(['error' => 'Category name is required.'], 400);
            }
            $dup = $pdo->prepare('SELECT id FROM tender_categories WHERE name = ? AND id != ? LIMIT 1');
            $dup->execute([$name, $id]);
            if ($dup->fetch()) {
                Response::json(['error' => 'Another category already uses this name.'], 409);
            }
            $now = gmdate('Y-m-d\TH:i:s\Z');
            $pdo->prepare('UPDATE tender_categories SET name = ?, description = ?, is_enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?')
                ->execute([$name, $description, $isEnabled, $sortOrder, $now, $id]);
            Response::json(['ok' => true]);
        }

        if ($method === 'DELETE' && preg_match('#^/admin/tender-categories/(\d+)$#', $path, $m)) {
            $pdo->prepare('DELETE FROM tender_categories WHERE id = ?')->execute([(int)$m[1]]);
            Response::json(['ok' => true]);
        }

        Response::json(['error' => 'Admin endpoint not found.'], 404);
    }

    // -------------------------------------------------------------------------
    // USER PORTAL ENDPOINTS (authenticated user or admin)
    // -------------------------------------------------------------------------
    if (str_starts_with($path, '/user/')) {
        $user = Auth::requireUser($pdo);

        if ($method === 'GET' && $path === '/user/provider-status') {
            $prov = $pdo->query('SELECT * FROM llm_providers WHERE is_active = 1 AND is_enabled = 1 LIMIT 1')->fetch();
            if (!$prov) {
                Response::json([
                    'ready' => false,
                    'provider_name' => null,
                    'model_name' => null,
                    'message' => 'No active LLM provider is enabled. Ask an Admin to configure an LLM API key.',
                ]);
            }
            $resolved = LlmClient::resolveProviderKey($prov);
            Response::json([
                'ready' => $resolved['key'] !== '',
                'provider_name' => $prov['display_name'],
                'model_name' => $prov['model_name'],
                'message' => $resolved['key'] !== ''
                    ? "Active engine: {$prov['display_name']} ({$prov['model_name']})"
                    : "Active provider '{$prov['display_name']}' is missing an API key. Ask an Admin to configure it.",
            ]);
        }

        // 1. Resume Screening (1 JD + Multiple Resumes -> Real LLM Evaluation)
        if ($method === 'POST' && $path === '/user/screen') {
            $limits = Limitations::get($pdo);

            // Detect PHP post_max_size overflow cleanly
            if (empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
                $msg = "Upload payload exceeds server limit (max {$limits['max_total_upload_mb']} MB total). Please upload smaller files or split into smaller batches.";
                Response::json(['code' => 'FILE_TOO_LARGE', 'message' => $msg, 'error' => $msg], 413);
            }

            if (empty($_FILES['jd'])) {
                $msg = 'Please upload one Job Description file (.pdf, .docx, or .txt).';
                Response::json(['code' => 'MISSING_JD', 'message' => $msg, 'error' => $msg], 400);
            }
            $jdFile = $_FILES['jd'];
            if (($jdFile['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_INI_SIZE || ($jdFile['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_FORM_SIZE) {
                $msg = "Job Description exceeds the maximum allowed per-file limit of {$limits['max_file_size_mb']} MB.";
                Response::json(['code' => 'FILE_TOO_LARGE', 'message' => $msg, 'error' => $msg], 413);
            }
            if (($jdFile['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
                $msg = 'Please upload one valid Job Description file (.pdf, .docx, or .txt).';
                Response::json(['code' => 'MISSING_JD', 'message' => $msg, 'error' => $msg], 400);
            }

            $jdCheck = Limitations::validateUploadedFile((string)$jdFile['name'], (string)$jdFile['tmp_name'], (int)($jdFile['size'] ?? 0), $limits);
            if ($jdCheck !== null) {
                Response::json(['code' => $jdCheck['code'], 'message' => $jdCheck['message'], 'error' => $jdCheck['message']], $jdCheck['status']);
            }

            [$resumeFiles, $uploadSizeErr] = normalizeUploadedFilesStrict($_FILES['resumes'] ?? null, $limits);
            if ($uploadSizeErr !== null) {
                Response::json(['code' => $uploadSizeErr['code'], 'message' => $uploadSizeErr['message'], 'error' => $uploadSizeErr['message']], $uploadSizeErr['status']);
            }
            if (empty($resumeFiles)) {
                $msg = 'Please upload at least one candidate resume (.pdf, .docx, or .txt).';
                Response::json(['code' => 'MISSING_RESUMES', 'message' => $msg, 'error' => $msg], 400);
            }
            if (count($resumeFiles) > $limits['max_screening_batch_size']) {
                $cnt = count($resumeFiles);
                $maxB = $limits['max_screening_batch_size'];
                $msg = "Batch limit exceeded: received {$cnt} resumes, but the enforced maximum is {$maxB} resumes per batch (recommended {$limits['recommended_batch_min']}–{$limits['recommended_batch_max']} to avoid shared hosting timeouts). Please split into smaller batches.";
                Response::json(['code' => 'BATCH_LIMIT_EXCEEDED', 'message' => $msg, 'error' => $msg, 'received' => $cnt, 'max' => $maxB], 422);
            }

            // Validate every resume file before incurring any LLM calls
            $totalBytes = (int)($jdFile['size'] ?? 0);
            foreach ($resumeFiles as $rf) {
                $rCheck = Limitations::validateUploadedFile($rf['name'], $rf['tmp_name'], $rf['size'], $limits);
                if ($rCheck !== null) {
                    Response::json(['code' => $rCheck['code'], 'message' => $rCheck['message'], 'error' => $rCheck['message']], $rCheck['status']);
                }
                $totalBytes += $rf['size'];
            }
            if ($totalBytes > $limits['max_total_upload_bytes']) {
                $totalMb = round($totalBytes / (1024 * 1024), 2);
                $msg = "Combined upload size ({$totalMb} MB) exceeds the {$limits['max_total_upload_mb']} MB batch upload limit. Split into smaller batches.";
                Response::json(['code' => 'FILE_TOO_LARGE', 'message' => $msg, 'error' => $msg], 413);
            }

            $provider = LlmClient::getActiveProvider($pdo);

            // Save & parse JD
            $jdExt = strtolower(pathinfo((string)$jdFile['name'], PATHINFO_EXTENSION));
            $jdDir = Config::rootPath('storage/uploads/jds');
            if (!is_dir($jdDir)) mkdir($jdDir, 0750, true);
            $jdStoredName = bin2hex(random_bytes(6)) . '_' . preg_replace('/[^A-Za-z0-9._-]+/', '_', basename((string)$jdFile['name']));
            $jdDest = $jdDir . DIRECTORY_SEPARATOR . $jdStoredName;
            move_uploaded_file($jdFile['tmp_name'], $jdDest);

            try {
                $jdRawText = DocumentParser::extractText($jdDest, $jdExt);
            } catch (\Throwable $e) {
                Response::json(['code' => 'EXTRACTION_FAILED', 'message' => $e->getMessage(), 'error' => $e->getMessage()], 422);
            }
            $jdParsed = ScreeningService::parseJobDescription($provider, $jdRawText);
            $jdId = ScreeningService::persistJd($pdo, (int)$user['id'], (string)$jdFile['name'], 'storage/uploads/jds/' . $jdStoredName, $jdExt, $jdRawText, $jdParsed, (string)$provider['provider_key']);

            $resDir = Config::rootPath('storage/uploads/resumes');
            if (!is_dir($resDir)) mkdir($resDir, 0750, true);

            $results = [];
            $errors = [];
            $firstStatus = 502;
            $firstCode = 'LLM_EVALUATION_FAILED';
            foreach ($resumeFiles as $rf) {
                $rExt = strtolower(pathinfo($rf['name'], PATHINFO_EXTENSION));
                $rStored = bin2hex(random_bytes(6)) . '_' . preg_replace('/[^A-Za-z0-9._-]+/', '_', basename($rf['name']));
                $rDest = $resDir . DIRECTORY_SEPARATOR . $rStored;
                move_uploaded_file($rf['tmp_name'], $rDest);

                try {
                    $rRawText = DocumentParser::extractText($rDest, $rExt);
                    $eval = ScreeningService::evaluateResume($provider, $jdParsed, $jdRawText, $rRawText);
                    $resumeId = ScreeningService::persistResumeAndInsight($pdo, $jdId, (int)$user['id'], $rf['name'], 'storage/uploads/resumes/' . $rStored, $rExt, $rRawText, $eval, $provider);
                    $results[] = [
                        'resume_id' => $resumeId,
                        'filename' => $rf['name'],
                        'candidate_name' => $eval['candidate_name'],
                        'candidate_email' => $eval['candidate_email'],
                        'candidate_phone' => $eval['candidate_phone'],
                        'candidate_experience_label' => $eval['candidate_experience_label'],
                        'match_percentage' => $eval['match_percentage'],
                        'overall_verdict' => $eval['overall_verdict'],
                        'executive_summary' => $eval['executive_summary'],
                        'perspectives' => $eval['perspectives'],
                        'key_gaps' => $eval['key_gaps'],
                        'bonus_skills' => $eval['bonus_skills'],
                        'additional_skills_required' => $eval['additional_skills_required'],
                        'gap_closing_plan' => $eval['gap_closing_plan'],
                    ];
                } catch (\Throwable $e) {
                    $eCode = (int)$e->getCode();
                    $errTag = $eCode === 429 ? 'RATE_LIMIT_EXCEEDED' : ($eCode === 504 ? 'UPSTREAM_TIMEOUT' : (str_contains(strtolower($e->getMessage()), 'extract') ? 'EXTRACTION_FAILED' : 'LLM_EVALUATION_FAILED'));
                    if (empty($errors)) {
                        $firstStatus = ($eCode >= 400 && $eCode < 600) ? $eCode : ($errTag === 'EXTRACTION_FAILED' ? 422 : 502);
                        $firstCode = $errTag;
                    }
                    $errors[] = ['filename' => $rf['name'], 'code' => $errTag, 'error' => $e->getMessage()];
                }
            }

            if (empty($results) && !empty($errors)) {
                $msg = 'All resume evaluations failed: ' . $errors[0]['error'];
                Response::json([
                    'code' => $firstCode,
                    'message' => $msg,
                    'error' => $msg,
                    'errors' => $errors,
                ], $firstStatus);
            }

            usort($results, static fn($a, $b) => $b['match_percentage'] <=> $a['match_percentage']);
            Response::json([
                'ok' => true,
                'jd_id' => $jdId,
                'jd' => $jdParsed,
                'provider' => [
                    'name' => $provider['display_name'],
                    'model' => $provider['model_name'],
                ],
                'results' => $results,
                'errors' => $errors,
            ]);
        }

        if ($method === 'GET' && $path === '/user/screenings') {
            $stmt = $pdo->prepare("
                SELECT r.id, r.jd_id, r.candidate_name, r.candidate_email, r.candidate_phone,
                       r.candidate_experience_label, r.match_percentage, r.created_at,
                       j.company_name AS jd_company_name, j.role_title AS jd_role_title,
                       j.offered_package AS jd_offered_package, j.required_experience_label AS jd_required_experience_label,
                       si.overall_verdict
                FROM resumes r
                JOIN job_descriptions j ON j.id = r.jd_id
                LEFT JOIN screening_insights si ON si.resume_id = r.id
                WHERE r.uploaded_by = ? OR ? = 'admin'
                ORDER BY r.created_at DESC
                LIMIT 50
            ");
            $stmt->execute([(int)$user['id'], $user['role']]);
            Response::json(['items' => $stmt->fetchAll()]);
        }

        if ($method === 'GET' && preg_match('#^/user/screenings/(\d+)/insights$#', $path, $m)) {
            $payload = loadFullResumeInsight($pdo, (int)$m[1]);
            if (!$payload) {
                Response::json(['error' => 'Insight not found.'], 404);
            }
            if ($user['role'] !== 'admin' && (int)$payload['resume']['uploaded_by'] !== (int)$user['id']) {
                Response::json(['error' => 'Access denied.'], 403);
            }
            Response::json($payload);
        }

        // 2. Resume Edit (Batch Redaction + Visual IT Solutions Logo)
        if ($method === 'POST' && $path === '/user/resume-edit') {
            $limits = Limitations::get($pdo);
            if (empty($_FILES) && (int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
                $msg = "Upload payload exceeds server limit (max {$limits['max_total_upload_mb']} MB total).";
                Response::json(['code' => 'FILE_TOO_LARGE', 'message' => $msg, 'error' => $msg], 413);
            }
            [$files, $uploadSizeErr] = normalizeUploadedFilesStrict($_FILES['resumes'] ?? null, $limits);
            if ($uploadSizeErr !== null) {
                Response::json(['code' => $uploadSizeErr['code'], 'message' => $uploadSizeErr['message'], 'error' => $uploadSizeErr['message']], $uploadSizeErr['status']);
            }
            if (empty($files)) {
                $msg = 'Please upload at least one resume file (.pdf, .docx, or .txt).';
                Response::json(['code' => 'MISSING_RESUMES', 'message' => $msg, 'error' => $msg], 400);
            }
            if (count($files) > $limits['max_edit_batch_size']) {
                $cnt = count($files);
                $maxE = $limits['max_edit_batch_size'];
                $msg = "Batch limit exceeded: received {$cnt} files, but the enforced maximum is {$maxE} resumes per Resume Edit batch. Please split into smaller batches.";
                Response::json(['code' => 'BATCH_LIMIT_EXCEEDED', 'message' => $msg, 'error' => $msg, 'received' => $cnt, 'max' => $maxE], 422);
            }

            $totalBytes = 0;
            foreach ($files as $f) {
                $check = Limitations::validateUploadedFile($f['name'], $f['tmp_name'], $f['size'], $limits);
                if ($check !== null) {
                    Response::json(['code' => $check['code'], 'message' => $check['message'], 'error' => $check['message']], $check['status']);
                }
                $totalBytes += $f['size'];
            }
            if ($totalBytes > $limits['max_total_upload_bytes']) {
                $totalMb = round($totalBytes / (1024 * 1024), 2);
                $msg = "Combined upload size ({$totalMb} MB) exceeds the {$limits['max_total_upload_mb']} MB batch limit.";
                Response::json(['code' => 'FILE_TOO_LARGE', 'message' => $msg, 'error' => $msg], 413);
            }

            $removePii = !empty($_POST['remove_personal_details']) && $_POST['remove_personal_details'] !== '0' && $_POST['remove_personal_details'] !== 'false';
            $addLogo = !empty($_POST['add_company_logo']) && $_POST['add_company_logo'] !== '0' && $_POST['add_company_logo'] !== 'false';
            if (!$removePii && !$addLogo) {
                $msg = 'Select at least one option: Remove Personal Details and/or Add Visual IT Solutions Logo.';
                Response::json(['code' => 'NO_OPTION_SELECTED', 'message' => $msg, 'error' => $msg], 400);
            }

            $processed = [];
            $errors = [];
            foreach ($files as $f) {
                $ext = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
                try {
                    $out = ResumeEditor::processFile($f['tmp_name'], $f['name'], $ext, $removePii, $addLogo);
                    $ins = $pdo->prepare(
                        'INSERT INTO edited_resumes (user_id, original_filename, output_filename, stored_path, output_ext, file_size_bytes, remove_personal_details, add_company_logo, detected_first_name, redaction_summary_json)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                    );
                    $ins->execute([
                        (int)$user['id'],
                        $f['name'],
                        $out['output_filename'],
                        $out['stored_path'],
                        $out['output_ext'],
                        $out['file_size_bytes'],
                        $removePii ? 1 : 0,
                        $addLogo ? 1 : 0,
                        $out['detected_first_name'],
                        json_encode($out['redaction_summary'], JSON_UNESCAPED_UNICODE),
                    ]);
                    $id = (int)$pdo->lastInsertId();
                    $processed[] = [
                        'id' => $id,
                        'original_filename' => $f['name'],
                        'output_filename' => $out['output_filename'],
                        'output_ext' => $out['output_ext'],
                        'file_size_bytes' => $out['file_size_bytes'],
                        'remove_personal_details' => $removePii,
                        'add_company_logo' => $addLogo,
                        'detected_first_name' => $out['detected_first_name'],
                        'redaction_summary' => $out['redaction_summary'],
                    ];
                } catch (\Throwable $e) {
                    $errors[] = ['filename' => $f['name'], 'code' => 'EXTRACTION_FAILED', 'error' => $e->getMessage()];
                }
            }
            if (empty($processed) && !empty($errors)) {
                $msg = $errors[0]['error'];
                Response::json(['code' => 'EXTRACTION_FAILED', 'message' => $msg, 'error' => $msg, 'errors' => $errors], 422);
            }
            Response::json(['ok' => true, 'items' => $processed, 'errors' => $errors]);
        }

        if ($method === 'GET' && $path === '/user/edited-resumes') {
            $stmt = $pdo->prepare(
                "SELECT id, original_filename, output_filename, output_ext, file_size_bytes,
                        remove_personal_details, add_company_logo, detected_first_name, redaction_summary_json, created_at
                 FROM edited_resumes
                 WHERE user_id = ? OR ? = 'admin'
                 ORDER BY created_at DESC
                 LIMIT 100"
            );
            $stmt->execute([(int)$user['id'], $user['role']]);
            $rows = array_map(static function (array $r): array {
                $r['remove_personal_details'] = (int)$r['remove_personal_details'] === 1;
                $r['add_company_logo'] = (int)$r['add_company_logo'] === 1;
                $r['redaction_summary'] = json_decode((string)$r['redaction_summary_json'], true) ?: [];
                unset($r['redaction_summary_json']);
                return $r;
            }, $stmt->fetchAll());
            Response::json(['items' => $rows]);
        }

        if ($method === 'GET' && preg_match('#^/user/edited-resumes/(\d+)/download$#', $path, $m)) {
            $stmt = $pdo->prepare('SELECT * FROM edited_resumes WHERE id = ?');
            $stmt->execute([(int)$m[1]]);
            $rec = $stmt->fetch();
            if (!$rec) {
                Response::json(['error' => 'Edited resume not found.'], 404);
            }
            if ($user['role'] !== 'admin' && (int)$rec['user_id'] !== (int)$user['id']) {
                Response::json(['error' => 'Access denied.'], 403);
            }
            $absPath = Config::rootPath((string)$rec['stored_path']);
            if (!is_file($absPath)) {
                Response::json(['error' => 'Processed file is missing on server storage.'], 404);
            }
            $mime = match ($rec['output_ext']) {
                'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'pdf' => 'application/pdf',
                default => 'text/plain; charset=utf-8',
            };
            header('Content-Type: ' . $mime);
            header('Content-Disposition: attachment; filename="' . str_replace('"', '', (string)$rec['output_filename']) . '"');
            header('Content-Length: ' . filesize($absPath));
            header('Cache-Control: private, no-store');
            readfile($absPath);
            exit;
        }

        if ($method === 'DELETE' && preg_match('#^/user/edited-resumes/(\d+)$#', $path, $m)) {
            $stmt = $pdo->prepare('SELECT * FROM edited_resumes WHERE id = ?');
            $stmt->execute([(int)$m[1]]);
            $rec = $stmt->fetch();
            if ($rec && ($user['role'] === 'admin' || (int)$rec['user_id'] === (int)$user['id'])) {
                $absPath = Config::rootPath((string)$rec['stored_path']);
                if (is_file($absPath)) @unlink($absPath);
                $pdo->prepare('DELETE FROM edited_resumes WHERE id = ?')->execute([(int)$rec['id']]);
            }
            Response::json(['ok' => true]);
        }

        // ---- Resume Bank Endpoints (PHP 8+ / cPanel parity) ----
        if (str_starts_with($path, '/user/resume-bank')) {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS resume_bank_state (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    gmail_username TEXT NOT NULL DEFAULT '',
                    gmail_password_encrypted TEXT,
                    gmail_password_masked TEXT,
                    imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
                    imap_port INTEGER NOT NULL DEFAULT 993,
                    imap_folder TEXT NOT NULL DEFAULT 'INBOX',
                    auth_mode TEXT NOT NULL DEFAULT 'app_password',
                    initial_batch_size INTEGER NOT NULL DEFAULT 10,
                    current_batch_size INTEGER NOT NULL DEFAULT 10,
                    min_batch_size INTEGER NOT NULL DEFAULT 2,
                    concurrency INTEGER NOT NULL DEFAULT 1,
                    inter_item_delay_ms INTEGER NOT NULL DEFAULT 1200,
                    inter_batch_delay_ms INTEGER NOT NULL DEFAULT 5000,
                    worker_status TEXT NOT NULL DEFAULT 'idle',
                    is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0, 1)),
                    cooldown_until TEXT,
                    consecutive_failures INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT,
                    last_error_at TEXT,
                    last_backoff_reason TEXT,
                    last_sync_at TEXT,
                    last_uid_seen INTEGER NOT NULL DEFAULT 0,
                    active_job_id INTEGER,
                    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                );
                CREATE TABLE IF NOT EXISTS resume_bank_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    candidate_name TEXT NOT NULL DEFAULT 'Unknown Candidate',
                    phone_raw TEXT NOT NULL DEFAULT '',
                    phone_normalized TEXT NOT NULL DEFAULT '',
                    email_raw TEXT NOT NULL DEFAULT '',
                    email_normalized TEXT NOT NULL DEFAULT '',
                    technology TEXT NOT NULL DEFAULT '',
                    skills_json TEXT NOT NULL DEFAULT '[]',
                    skills_text TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT 'gmail',
                    source_ref TEXT NOT NULL DEFAULT '',
                    file_format TEXT NOT NULL DEFAULT '',
                    original_filename TEXT NOT NULL DEFAULT '',
                    stored_filename TEXT NOT NULL DEFAULT '',
                    stored_path TEXT NOT NULL DEFAULT '',
                    file_size_bytes INTEGER NOT NULL DEFAULT 0,
                    source_date TEXT NOT NULL,
                    parse_method TEXT NOT NULL DEFAULT 'heuristic',
                    parse_notes TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'active',
                    replaced_by_id INTEGER,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                );
                CREATE TABLE IF NOT EXISTS resume_bank_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    trigger_type TEXT NOT NULL DEFAULT 'manual',
                    status TEXT NOT NULL DEFAULT 'running',
                    batch_size_used INTEGER NOT NULL DEFAULT 10,
                    items_scanned INTEGER NOT NULL DEFAULT 0,
                    items_added INTEGER NOT NULL DEFAULT 0,
                    items_updated INTEGER NOT NULL DEFAULT 0,
                    items_deduplicated INTEGER NOT NULL DEFAULT 0,
                    items_failed INTEGER NOT NULL DEFAULT 0,
                    backoff_applied INTEGER NOT NULL DEFAULT 0 CHECK (backoff_applied IN (0, 1)),
                    error_message TEXT,
                    log_summary TEXT,
                    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    finished_at TEXT
                );
            ");
            $pdo->prepare('INSERT OR IGNORE INTO resume_bank_state (id, updated_at) VALUES (1, ?)')->execute([gmdate('Y-m-d\TH:i:s\Z')]);
            $rbDir = Config::rootPath('storage/resume-bank');
            if (!is_dir($rbDir)) @mkdir($rbDir, 0755, true);

            $getPublicState = static function (PDO $db): array {
                $r = $db->query('SELECT * FROM resume_bank_state WHERE id = 1')->fetch() ?: [];
                $nowMs = time();
                $cooldownTs = !empty($r['cooldown_until']) ? strtotime((string)$r['cooldown_until']) : 0;
                $inCooldown = $cooldownTs && $cooldownTs > $nowMs;
                $activeCnt = (int)$db->query("SELECT COUNT(*) FROM resume_bank_items WHERE status = 'active'")->fetchColumn();
                $archCnt = (int)$db->query("SELECT COUNT(*) FROM resume_bank_items WHERE status = 'archived'")->fetchColumn();
                $jobs = $db->query('SELECT * FROM resume_bank_jobs ORDER BY id DESC LIMIT 10')->fetchAll();
                return [
                    'gmail_username' => (string)($r['gmail_username'] ?? ''),
                    'has_password' => !empty($r['gmail_password_encrypted']),
                    'gmail_password_masked' => (string)($r['gmail_password_masked'] ?? ''),
                    'imap_host' => (string)($r['imap_host'] ?? 'imap.gmail.com'),
                    'imap_port' => (int)($r['imap_port'] ?? 993),
                    'imap_folder' => (string)($r['imap_folder'] ?? 'INBOX'),
                    'auth_mode' => (string)($r['auth_mode'] ?? 'app_password'),
                    'initial_batch_size' => (int)($r['initial_batch_size'] ?? 10),
                    'current_batch_size' => (int)($r['current_batch_size'] ?? 10),
                    'min_batch_size' => (int)($r['min_batch_size'] ?? 2),
                    'concurrency' => (int)($r['concurrency'] ?? 1),
                    'inter_item_delay_ms' => (int)($r['inter_item_delay_ms'] ?? 1200),
                    'inter_batch_delay_ms' => (int)($r['inter_batch_delay_ms'] ?? 5000),
                    'worker_status' => $inCooldown ? 'cooldown' : (!empty($r['is_paused']) ? 'paused' : (string)($r['worker_status'] ?? 'idle')),
                    'is_paused' => !empty($r['is_paused']),
                    'in_cooldown' => $inCooldown,
                    'cooldown_until' => $r['cooldown_until'] ?? null,
                    'cooldown_remaining_seconds' => $inCooldown ? ($cooldownTs - $nowMs) : 0,
                    'consecutive_failures' => (int)($r['consecutive_failures'] ?? 0),
                    'last_error' => $r['last_error'] ?? null,
                    'last_error_at' => $r['last_error_at'] ?? null,
                    'last_backoff_reason' => $r['last_backoff_reason'] ?? null,
                    'last_sync_at' => $r['last_sync_at'] ?? null,
                    'last_uid_seen' => (int)($r['last_uid_seen'] ?? 0),
                    'active_job_id' => !empty($r['active_job_id']) ? (int)$r['active_job_id'] : null,
                    'stats' => ['active_resumes' => $activeCnt, 'archived_duplicates' => $archCnt],
                    'recent_jobs' => $jobs,
                ];
            };
        }

        if ($method === 'GET' && $path === '/user/resume-bank/state') {
            Response::json($getPublicState($pdo));
        }

        if ($method === 'PUT' && $path === '/user/resume-bank/credentials') {
            $b = Response::readJsonBody();
            $cur = $pdo->query('SELECT * FROM resume_bank_state WHERE id = 1')->fetch() ?: [];
            $username = array_key_exists('gmail_username', $b) ? strtolower(trim((string)$b['gmail_username'])) : (string)($cur['gmail_username'] ?? '');
            $host = trim((string)($b['imap_host'] ?? $cur['imap_host'] ?? 'imap.gmail.com')) ?: 'imap.gmail.com';
            $port = max(1, min(65535, (int)($b['imap_port'] ?? $cur['imap_port'] ?? 993)));
            $folder = trim((string)($b['imap_folder'] ?? $cur['imap_folder'] ?? 'INBOX')) ?: 'INBOX';
            $authMode = (($b['auth_mode'] ?? 'app_password') === 'oauth') ? 'oauth' : 'app_password';
            $initBatch = max(1, min(50, (int)($b['initial_batch_size'] ?? $cur['initial_batch_size'] ?? 10)));
            $minBatch = max(1, min($initBatch, (int)($b['min_batch_size'] ?? $cur['min_batch_size'] ?? 2)));
            $concurrency = max(1, min(4, (int)($b['concurrency'] ?? $cur['concurrency'] ?? 1)));
            $itemDelay = max(200, min(15000, (int)($b['inter_item_delay_ms'] ?? $cur['inter_item_delay_ms'] ?? 1200)));
            $batchDelay = max(1000, min(60000, (int)($b['inter_batch_delay_ms'] ?? $cur['inter_batch_delay_ms'] ?? 5000)));
            $enc = $cur['gmail_password_encrypted'] ?? null;
            $mask = $cur['gmail_password_masked'] ?? null;
            $newPwd = trim((string)($b['gmail_password'] ?? ''));
            if ($newPwd !== '') {
                $normPwd = str_contains($host, 'gmail.com') ? (string)preg_replace('/\s+/', '', $newPwd) : $newPwd;
                $enc = Crypto::encryptSecret($normPwd);
                $mask = Crypto::maskSecret($normPwd);
            }
            $curBatch = !empty($b['reset_batch_size']) ? $initBatch : max($minBatch, min($initBatch, (int)($cur['current_batch_size'] ?? $initBatch)));
            $pdo->prepare('UPDATE resume_bank_state SET gmail_username=?, gmail_password_encrypted=?, gmail_password_masked=?, imap_host=?, imap_port=?, imap_folder=?, auth_mode=?, initial_batch_size=?, current_batch_size=?, min_batch_size=?, concurrency=?, inter_item_delay_ms=?, inter_batch_delay_ms=?, updated_at=? WHERE id=1')
                ->execute([$username, $enc, $mask, $host, $port, $folder, $authMode, $initBatch, $curBatch, $minBatch, $concurrency, $itemDelay, $batchDelay, gmdate('Y-m-d\TH:i:s\Z')]);
            Response::json(['ok' => true, 'state' => $getPublicState($pdo)]);
        }

        if ($method === 'POST' && $path === '/user/resume-bank/test') {
            $cur = $pdo->query('SELECT * FROM resume_bank_state WHERE id = 1')->fetch() ?: [];
            $userImap = trim((string)($cur['gmail_username'] ?? ''));
            $passImap = !empty($cur['gmail_password_encrypted']) ? Crypto::decryptSecret((string)$cur['gmail_password_encrypted']) : '';
            if ($userImap === '' || $passImap === '') {
                Response::json(['ok' => false, 'error' => 'Gmail username and App Password are required.'], 400);
            }
            $host = (string)($cur['imap_host'] ?? 'imap.gmail.com');
            $port = (int)($cur['imap_port'] ?? 993);
            $folder = (string)($cur['imap_folder'] ?? 'INBOX');
            if (function_exists('imap_open')) {
                $mb = @imap_open("{{$host}:{$port}/imap/ssl}{$folder}", $userImap, $passImap, OP_READONLY, 1);
                if ($mb) {
                    $num = imap_num_msg($mb);
                    imap_close($mb);
                    Response::json(['ok' => true, 'message' => "Connected to {$host}:{$port} ({$folder}). Messages found: {$num}."]);
                }
                $err = (string)(imap_last_error() ?: 'IMAP login failed.');
                if (stripos($err, 'Application-specific password') !== false || stripos($err, 'Invalid credentials') !== false) {
                    $err = 'Google rejected your regular Gmail password. Use a 16-character Google App Password (myaccount.google.com/apppasswords).';
                }
                Response::json(['ok' => false, 'error' => $err], 400);
            }
            // Native PHP TLS IMAP fallback (works on ResellerClub even without php-imap extension)
            $errno = 0;
            $errstr = '';
            $sock = @stream_socket_client("ssl://{$host}:{$port}", $errno, $errstr, 15);
            if (!$sock) {
                Response::json(['ok' => false, 'error' => "TLS connection to {$host}:{$port} failed: {$errstr} ({$errno})"], 400);
            }
            stream_set_timeout($sock, 15);
            $readUntilTag = static function ($fp, string $tag): string {
                $buf = '';
                while (!feof($fp)) {
                    $line = fgets($fp, 8192);
                    if ($line === false) break;
                    $buf .= $line;
                    if (preg_match('/^' . preg_quote($tag, '/') . ' (OK|NO|BAD)/i', $line)) break;
                }
                return $buf;
            };
            $quote = static fn(string $s): string => '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $s) . '"';
            fgets($sock, 8192); // server greeting
            fwrite($sock, 'A1 LOGIN ' . $quote($userImap) . ' ' . $quote($passImap) . "\r\n");
            $loginResp = $readUntilTag($sock, 'A1');
            if (!preg_match('/^A1 OK/im', $loginResp)) {
                @fwrite($sock, "A3 LOGOUT\r\n");
                @fclose($sock);
                if (stripos($loginResp, 'Application-specific password') !== false || stripos($loginResp, 'Invalid credentials') !== false) {
                    Response::json(['ok' => false, 'error' => 'Google rejected your regular Gmail password. Enable 2-Step Verification, generate a 16-character App Password (myaccount.google.com/apppasswords), save it, and test again.'], 400);
                }
                Response::json(['ok' => false, 'error' => trim($loginResp) ?: 'IMAP login failed.'], 400);
            }
            fwrite($sock, 'A2 SELECT ' . $quote($folder) . "\r\n");
            $selResp = $readUntilTag($sock, 'A2');
            @fwrite($sock, "A3 LOGOUT\r\n");
            @fclose($sock);
            if (!preg_match('/^A2 OK/im', $selResp)) {
                Response::json(['ok' => false, 'error' => "Logged in, but could not open folder '{$folder}'."], 400);
            }
            $msgCount = preg_match('/^\*\s+(\d+)\s+EXISTS/im', $selResp, $cm) ? (int)$cm[1] : 0;
            Response::json(['ok' => true, 'message' => "Connected to {$host}:{$port} ({$folder}). Messages found: {$msgCount}."]);
        }

        if ($method === 'POST' && $path === '/user/resume-bank/pause') {
            $b = Response::readJsonBody();
            $pause = array_key_exists('is_paused', $b) ? (!empty($b['is_paused']) ? 1 : 0) : 1;
            $now = gmdate('Y-m-d\TH:i:s\Z');
            if (!empty($b['clear_cooldown'])) {
                $pdo->prepare('UPDATE resume_bank_state SET is_paused=?, worker_status=?, cooldown_until=NULL, updated_at=? WHERE id=1')->execute([$pause, $pause ? 'paused' : 'idle', $now]);
            } else {
                $pdo->prepare("UPDATE resume_bank_state SET is_paused=?, worker_status=CASE WHEN cooldown_until IS NOT NULL THEN worker_status ELSE ? END, updated_at=? WHERE id=1")->execute([$pause, $pause ? 'paused' : 'idle', $now]);
            }
            Response::json(['ok' => true, 'state' => $getPublicState($pdo)]);
        }

        if ($method === 'POST' && $path === '/user/resume-bank/sync') {
            $pub = $getPublicState($pdo);
            if ($pub['is_paused']) Response::json(['ok' => false, 'error' => 'Resume Bank worker is paused.'], 409);
            if ($pub['in_cooldown']) Response::json(['ok' => false, 'error' => 'Queue is in 4-hour cooldown until ' . $pub['cooldown_until'], 'state' => $pub], 429);
            if ($pub['gmail_username'] === '' || !$pub['has_password']) Response::json(['ok' => false, 'error' => 'Please save your Gmail username and App Password first.'], 400);
            $worker = escapeshellarg(Config::rootPath('scripts/resume-bank-worker.mjs'));
            if (function_exists('exec')) {
                @exec("node {$worker} --once --trigger=manual > /dev/null 2>&1 &");
                Response::json(['ok' => true, 'started' => true, 'message' => 'Detached worker triggered via cron/background shell. Check status banner for progress.']);
            }
            Response::json(['ok' => false, 'error' => 'Shell exec is disabled on this PHP host. Configure a cPanel cron job running: node scripts/resume-bank-worker.mjs --once'], 400);
        }

        if ($method === 'GET' && $path === '/user/resume-bank/resumes') {
            $search = trim((string)($_GET['search'] ?? ''));
            $tech = trim((string)($_GET['technology'] ?? ''));
            $src = trim((string)($_GET['source'] ?? ''));
            $fmt = strtolower(trim((string)($_GET['file_format'] ?? '')));
            $sortBy = (string)($_GET['sort_by'] ?? 'date');
            $sortDir = strtolower((string)($_GET['sort_dir'] ?? 'desc')) === 'asc' ? 'ASC' : 'DESC';
            $page = max(1, (int)($_GET['page'] ?? 1));
            $perPage = max(1, min(100, (int)($_GET['per_page'] ?? 15)));
            $sortMap = ['date' => 'source_date', 'name' => 'LOWER(candidate_name)', 'phone' => 'phone_normalized', 'email' => 'LOWER(email_raw)', 'technology' => 'LOWER(technology)', 'skill' => 'LOWER(skills_text)', 'source' => 'LOWER(source)'];
            $orderCol = $sortMap[$sortBy] ?? 'source_date';

            $where = ["status = 'active'"];
            $params = [];
            if ($search !== '') {
                $t = "%{$search}%";
                $where[] = '(candidate_name LIKE ? OR phone_raw LIKE ? OR email_raw LIKE ? OR technology LIKE ? OR skills_text LIKE ? OR source_ref LIKE ? OR original_filename LIKE ?)';
                array_push($params, $t, $t, $t, $t, $t, $t, $t);
            }
            if ($tech !== '' && $tech !== 'all') { $where[] = 'LOWER(technology) = LOWER(?)'; $params[] = $tech; }
            if ($src !== '' && $src !== 'all') { $where[] = 'LOWER(source) = LOWER(?)'; $params[] = $src; }
            if ($fmt !== '' && $fmt !== 'all') { $where[] = 'LOWER(file_format) = ?'; $params[] = $fmt; }
            $wSql = 'WHERE ' . implode(' AND ', $where);
            $cnt = $pdo->prepare("SELECT COUNT(*) FROM resume_bank_items {$wSql}");
            $cnt->execute($params);
            $total = (int)$cnt->fetchColumn();
            $stmt = $pdo->prepare("SELECT id, candidate_name, phone_raw, phone_normalized, email_raw, email_normalized, technology, skills_json, skills_text, source, source_ref, file_format, original_filename, file_size_bytes, source_date, parse_method, parse_notes, status, created_at, updated_at FROM resume_bank_items {$wSql} ORDER BY {$orderCol} {$sortDir}, id DESC LIMIT ? OFFSET ?");
            $stmt->execute(array_merge($params, [$perPage, ($page - 1) * $perPage]));
            $rows = array_map(static function ($r) {
                $r['skills'] = json_decode((string)($r['skills_json'] ?? '[]'), true) ?: [];
                return $r;
            }, $stmt->fetchAll());
            $techs = $pdo->query("SELECT DISTINCT technology FROM resume_bank_items WHERE status = 'active' AND technology != '' ORDER BY LOWER(technology) ASC")->fetchAll(PDO::FETCH_COLUMN);
            Response::json(['items' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage, 'technologies' => $techs]);
        }

        if ($method === 'GET' && preg_match('#^/user/resume-bank/resumes/(\d+)/download$#', $path, $m)) {
            $stmt = $pdo->prepare('SELECT * FROM resume_bank_items WHERE id = ? LIMIT 1');
            $stmt->execute([(int)$m[1]]);
            $rec = $stmt->fetch();
            if (!$rec) Response::json(['error' => 'Resume not found.'], 404);
            $absPath = Config::rootPath((string)$rec['stored_path']);
            if (!is_file($absPath)) Response::json(['error' => 'Stored resume file is missing.'], 404);
            $ext = strtolower((string)($rec['file_format'] ?? pathinfo((string)$rec['original_filename'], PATHINFO_EXTENSION)));
            $mime = match ($ext) {
                'pdf' => 'application/pdf',
                'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'doc' => 'application/msword',
                'csv' => 'text/csv; charset=utf-8',
                default => 'text/plain; charset=utf-8',
            };
            header('Content-Type: ' . $mime);
            header('Content-Disposition: attachment; filename="' . str_replace('"', '', (string)$rec['original_filename']) . '"');
            header('Content-Length: ' . filesize($absPath));
            header('Cache-Control: private, no-store');
            readfile($absPath);
            exit;
        }

        if ($method === 'DELETE' && preg_match('#^/user/resume-bank/resumes/(\d+)$#', $path, $m)) {
            $stmt = $pdo->prepare('SELECT * FROM resume_bank_items WHERE id = ? LIMIT 1');
            $stmt->execute([(int)$m[1]]);
            $rec = $stmt->fetch();
            if ($rec) {
                $absPath = Config::rootPath((string)$rec['stored_path']);
                if (is_file($absPath)) @unlink($absPath);
                $pdo->prepare('DELETE FROM resume_bank_items WHERE id = ?')->execute([(int)$rec['id']]);
            }
            Response::json(['ok' => true]);
        }

        Response::json(['error' => 'User endpoint not found.'], 404);
    }

    Response::json(['error' => 'API endpoint not found.'], 404);
} catch (\Throwable $e) {
    $code = (int)$e->getCode();
    $status = ($code >= 400 && $code < 600) ? $code : 500;
    $errCode = match ($status) {
        429 => 'RATE_LIMIT_EXCEEDED',
        504 => 'UPSTREAM_TIMEOUT',
        422 => str_contains(strtolower($e->getMessage()), 'api key') ? 'LLM_NOT_CONFIGURED' : 'VALIDATION_ERROR',
        413 => 'FILE_TOO_LARGE',
        default => 'SERVER_ERROR',
    };
    Response::json(['code' => $errCode, 'message' => $e->getMessage(), 'error' => $e->getMessage()], $status);
}

function normalizeUploadedFilesStrict(?array $field, array $limits): array
{
    if (!$field || !isset($field['name'])) {
        return [[], null];
    }
    $list = [];
    if (is_array($field['name'])) {
        $count = count($field['name']);
        for ($i = 0; $i < $count; $i++) {
            $err = (int)($field['error'][$i] ?? UPLOAD_ERR_NO_FILE);
            if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
                $fname = (string)$field['name'][$i];
                return [[], [
                    'status' => 413,
                    'code' => 'FILE_TOO_LARGE',
                    'message' => "File \"{$fname}\" exceeds the maximum allowed per-file size of {$limits['max_file_size_mb']} MB.",
                ]];
            }
            if ($err === UPLOAD_ERR_OK) {
                $list[] = [
                    'name' => (string)$field['name'][$i],
                    'tmp_name' => (string)$field['tmp_name'][$i],
                    'size' => (int)($field['size'][$i] ?? 0),
                ];
            }
        }
    } else {
        $err = (int)($field['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
            $fname = (string)$field['name'];
            return [[], [
                'status' => 413,
                'code' => 'FILE_TOO_LARGE',
                'message' => "File \"{$fname}\" exceeds the maximum allowed per-file size of {$limits['max_file_size_mb']} MB.",
            ]];
        }
        if ($err === UPLOAD_ERR_OK) {
            $list[] = [
                'name' => (string)$field['name'],
                'tmp_name' => (string)$field['tmp_name'],
                'size' => (int)($field['size'] ?? 0),
            ];
        }
    }
    return [$list, null];
}

function loadFullResumeInsight(\PDO $pdo, int $resumeId): ?array
{
    $stmt = $pdo->prepare("
        SELECT r.*, j.company_name AS jd_company_name, j.role_title AS jd_role_title,
               j.top_skills_json AS jd_top_skills_json, j.required_experience_years AS jd_required_experience_years,
               j.required_experience_label AS jd_required_experience_label, j.offered_package AS jd_offered_package,
               j.location AS jd_location, j.domain_context AS jd_domain_context,
               si.overall_verdict, si.executive_summary, si.perspectives_json, si.key_gaps_json,
               si.bonus_skills_json, si.additional_skills_required_json, si.gap_closing_plan_json,
               si.llm_provider_key, si.llm_model_name, si.created_at AS insight_created_at
        FROM resumes r
        JOIN job_descriptions j ON j.id = r.jd_id
        LEFT JOIN screening_insights si ON si.resume_id = r.id
        WHERE r.id = ?
        LIMIT 1
    ");
    $stmt->execute([$resumeId]);
    $row = $stmt->fetch();
    if (!$row) {
        return null;
    }

    return [
        'resume' => [
            'id' => (int)$row['id'],
            'jd_id' => (int)$row['jd_id'],
            'uploaded_by' => $row['uploaded_by'] !== null ? (int)$row['uploaded_by'] : null,
            'original_filename' => $row['original_filename'],
            'candidate_name' => $row['candidate_name'],
            'candidate_email' => $row['candidate_email'],
            'candidate_phone' => $row['candidate_phone'],
            'candidate_linkedin' => $row['candidate_linkedin'],
            'candidate_experience_years' => $row['candidate_experience_years'],
            'candidate_experience_label' => $row['candidate_experience_label'],
            'current_role' => $row['current_role'],
            'match_percentage' => (float)$row['match_percentage'],
            'created_at' => $row['created_at'],
        ],
        'jd' => [
            'id' => (int)$row['jd_id'],
            'company_name' => $row['jd_company_name'],
            'role_title' => $row['jd_role_title'],
            'top_skills' => json_decode((string)$row['jd_top_skills_json'], true) ?: [],
            'required_experience_years' => $row['jd_required_experience_years'],
            'required_experience_label' => $row['jd_required_experience_label'],
            'offered_package' => $row['jd_offered_package'],
            'location' => $row['jd_location'],
            'domain_context' => $row['jd_domain_context'],
        ],
        'insights' => [
            'match_percentage' => (float)$row['match_percentage'],
            'overall_verdict' => $row['overall_verdict'] ?? '',
            'executive_summary' => $row['executive_summary'] ?? '',
            'perspectives' => json_decode((string)($row['perspectives_json'] ?? '{}'), true) ?: [],
            'key_gaps' => json_decode((string)($row['key_gaps_json'] ?? '[]'), true) ?: [],
            'bonus_skills' => json_decode((string)($row['bonus_skills_json'] ?? '[]'), true) ?: [],
            'additional_skills_required' => json_decode((string)($row['additional_skills_required_json'] ?? '[]'), true) ?: [],
            'gap_closing_plan' => json_decode((string)($row['gap_closing_plan_json'] ?? '[]'), true) ?: [],
            'llm_provider_key' => $row['llm_provider_key'] ?? '',
            'llm_model_name' => $row['llm_model_name'] ?? '',
            'created_at' => $row['insight_created_at'] ?? $row['created_at'],
        ],
    ];
}
