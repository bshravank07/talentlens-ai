<?php
declare(strict_types=1);

/**
 * Loads `.env` key=value pairs from a file without external libraries.
 */
function load_env_file(string $envPath): array {
    $vars = [];
    if (!is_file($envPath) || !is_readable($envPath)) {
        return $vars;
    }
    $lines = file($envPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if (!is_array($lines)) {
        return $vars;
    }
    foreach ($lines as $line) {
        $trimmed = trim($line);
        if ($trimmed === '' || str_starts_with($trimmed, '#')) {
            continue;
        }
        $pos = strpos($trimmed, '=');
        if ($pos === false) {
            continue;
        }
        $key = trim(substr($trimmed, 0, $pos));
        $val = trim(substr($trimmed, $pos + 1));
        if (strlen($val) >= 2 && (
            ($val[0] === '"' && $val[strlen($val) - 1] === '"') ||
            ($val[0] === "'" && $val[strlen($val) - 1] === "'")
        )) {
            $val = substr($val, 1, -1);
        }
        $vars[$key] = $val;
    }
    return $vars;
}

/**
 * Resolves the active LLM provider, endpoint, model, and decrypted API key
 * directly from refrly.com / TalentLens AI (read-only) without duplicating keys
 * or mutating TalentLens AI's database.
 */
function resolve_shared_llm_config(string $tendersRoot, array $tendersEnv, array $refrlyEnv, int $maxItemsPerRun): array {
    $refrlyRoot = dirname($tendersRoot);
    $apiSrcDir = $refrlyRoot . '/api/src';

    // 1. Primary source: TalentLens AI's active provider (DB encrypted key or root .env fallback)
    if (
        is_file($apiSrcDir . '/Config.php') &&
        is_file($apiSrcDir . '/Crypto.php') &&
        is_file($apiSrcDir . '/LlmClient.php')
    ) {
        require_once $apiSrcDir . '/Config.php';
        require_once $apiSrcDir . '/Crypto.php';
        require_once $apiSrcDir . '/LlmClient.php';

        try {
            $talentDbPath = \TalentLens\Config::dbPath();
            if (is_file($talentDbPath) && is_readable($talentDbPath)) {
                $pdo = new PDO('sqlite:' . $talentDbPath, null, null, [
                    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                ]);
                $pdo->exec('PRAGMA query_only = ON;');
                $pdo->exec('PRAGMA busy_timeout = 3000;');

                $row = $pdo->query('SELECT * FROM llm_providers WHERE is_active = 1 AND is_enabled = 1 LIMIT 1')->fetch();
                if (is_array($row)) {
                    $resolved = \TalentLens\LlmClient::resolveProviderKey($row);
                    if (!empty($resolved['key'])) {
                        $row['_resolved_key'] = $resolved['key'];
                        $row['_key_source'] = $resolved['source'];
                        return [
                            'apiKey' => (string)$resolved['key'],
                            'providerType' => (string)($row['provider_type'] ?? 'gemini'),
                            'providerKey' => (string)($row['provider_key'] ?? 'gemini'),
                            'displayName' => (string)($row['display_name'] ?? 'TalentLens LLM'),
                            'baseUrl' => rtrim((string)($row['api_base_url'] ?? ''), '/'),
                            'model' => trim((string)($row['model_name'] ?? '')),
                            'source' => 'talentlens_' . (string)($resolved['source'] ?? 'db'),
                            'maxItemsPerRun' => $maxItemsPerRun,
                            'talentlensProvider' => $row,
                        ];
                    }
                }
            }
        } catch (\Throwable $e) {
            // Fall through cleanly to root .env / deterministic fallback
        }
    }

    // 2. Fallback: refrly.com root .env LLM variables (same defaults as TalentLens AI)
    $getRefrly = static function (string $key, string $default = '') use ($refrlyEnv): string {
        $sys = getenv($key);
        if ($sys !== false && $sys !== '') {
            return (string)$sys;
        }
        return (isset($refrlyEnv[$key]) && $refrlyEnv[$key] !== '') ? (string)$refrlyEnv[$key] : $default;
    };

    $preferred = strtolower(trim($getRefrly('LLM_PROVIDER', 'gemini')));
    $envProviders = [
        'gemini' => [
            'provider_key' => 'gemini',
            'display_name' => 'Google Gemini',
            'provider_type' => 'gemini',
            'api_base_url' => 'https://generativelanguage.googleapis.com/v1beta',
            'model_name' => $getRefrly('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
            'api_key' => trim($getRefrly('GEMINI_API_KEY', '')),
        ],
        'openai' => [
            'provider_key' => 'openai',
            'display_name' => 'OpenAI',
            'provider_type' => 'openai',
            'api_base_url' => 'https://api.openai.com/v1',
            'model_name' => $getRefrly('OPENAI_MODEL', 'gpt-4o-mini'),
            'api_key' => trim($getRefrly('OPENAI_API_KEY', '')),
        ],
        'anthropic' => [
            'provider_key' => 'anthropic',
            'display_name' => 'Anthropic Claude',
            'provider_type' => 'anthropic',
            'api_base_url' => 'https://api.anthropic.com/v1',
            'model_name' => $getRefrly('ANTHROPIC_MODEL', 'claude-3-5-sonnet-latest'),
            'api_key' => trim($getRefrly('ANTHROPIC_API_KEY', '')),
        ],
    ];

    $orderedKeys = array_values(array_unique([$preferred, 'gemini', 'openai', 'anthropic']));
    foreach ($orderedKeys as $pk) {
        if (!isset($envProviders[$pk])) {
            continue;
        }
        $p = $envProviders[$pk];
        if ($p['api_key'] !== '') {
            $providerRow = [
                'provider_key' => $p['provider_key'],
                'display_name' => $p['display_name'],
                'provider_type' => $p['provider_type'],
                'api_base_url' => $p['api_base_url'],
                'model_name' => $p['model_name'],
                '_resolved_key' => $p['api_key'],
            ];
            return [
                'apiKey' => $p['api_key'],
                'providerType' => $p['provider_type'],
                'providerKey' => $p['provider_key'],
                'displayName' => $p['display_name'],
                'baseUrl' => rtrim($p['api_base_url'], '/'),
                'model' => $p['model_name'],
                'source' => 'refrly_env',
                'maxItemsPerRun' => $maxItemsPerRun,
                'talentlensProvider' => $providerRow,
            ];
        }
    }

    // 3. Optional Tenders-local .env fallback (if explicitly provided)
    $localKey = trim((string)($tendersEnv['LLM_API_KEY'] ?? getenv('LLM_API_KEY') ?: ''));
    if ($localKey !== '') {
        $baseUrl = rtrim((string)($tendersEnv['LLM_BASE_URL'] ?? getenv('LLM_BASE_URL') ?: 'https://api.openai.com/v1'), '/');
        $model = trim((string)($tendersEnv['LLM_MODEL'] ?? getenv('LLM_MODEL') ?: 'gpt-4o-mini'));
        $providerType = str_contains($baseUrl, 'generativelanguage.googleapis.com') ? 'gemini' : 'openai_compatible';
        return [
            'apiKey' => $localKey,
            'providerType' => $providerType,
            'providerKey' => $providerType,
            'displayName' => $providerType === 'gemini' ? 'Google Gemini' : 'Custom OpenAI-Compatible',
            'baseUrl' => $baseUrl,
            'model' => $model,
            'source' => 'tenders_env',
            'maxItemsPerRun' => $maxItemsPerRun,
            'talentlensProvider' => [
                'provider_key' => $providerType,
                'display_name' => $providerType === 'gemini' ? 'Google Gemini' : 'Custom OpenAI-Compatible',
                'provider_type' => $providerType,
                'api_base_url' => $baseUrl,
                'model_name' => $model,
                '_resolved_key' => $localKey,
            ],
        ];
    }

    return [
        'apiKey' => '',
        'providerType' => 'deterministic',
        'providerKey' => 'deterministic',
        'displayName' => 'Deterministic Rules',
        'baseUrl' => '',
        'model' => '',
        'source' => 'deterministic',
        'maxItemsPerRun' => $maxItemsPerRun,
        'talentlensProvider' => null,
    ];
}

function get_app_config(): array {
    static $cfg = null;
    if ($cfg !== null) {
        return $cfg;
    }

    $rootDir = dirname(__DIR__);
    $refrlyRoot = dirname($rootDir);
    $tendersEnv = load_env_file($rootDir . '/.env');
    $refrlyEnv = load_env_file($refrlyRoot . '/.env');

    // Tenders-specific vars check tenders/.env first, then refrly root .env, then OS env.
    // Note: DB_PATH is intentionally NEVER inherited from refrly root .env so tenders.db stays isolated.
    $get = static function (string $key, string $default = '') use ($tendersEnv, $refrlyEnv): string {
        if (isset($tendersEnv[$key]) && $tendersEnv[$key] !== '') {
            return (string)$tendersEnv[$key];
        }
        if (isset($refrlyEnv[$key]) && $refrlyEnv[$key] !== '') {
            return (string)$refrlyEnv[$key];
        }
        if (isset($_ENV[$key]) && $_ENV[$key] !== '') {
            return (string)$_ENV[$key];
        }
        $sys = getenv($key);
        return ($sys !== false && $sys !== '') ? (string)$sys : $default;
    };

    $getBool = static function (string $key, bool $default) use ($get): bool {
        $raw = strtolower(trim($get($key, $default ? 'true' : 'false')));
        return in_array($raw, ['1', 'true', 'yes', 'on'], true);
    };

    $tz = $get('TENDERS_CRON_TIMEZONE', $get('CRON_TIMEZONE', $get('TZ', 'Asia/Kolkata')));
    @date_default_timezone_set($tz);

    $rawDbPath = '';
    if (!empty($tendersEnv['TENDERS_DB_PATH'])) {
        $rawDbPath = (string)$tendersEnv['TENDERS_DB_PATH'];
    } elseif (!empty($refrlyEnv['TENDERS_DB_PATH'])) {
        $rawDbPath = (string)$refrlyEnv['TENDERS_DB_PATH'];
    } elseif (getenv('TENDERS_DB_PATH') !== false && getenv('TENDERS_DB_PATH') !== '') {
        $rawDbPath = (string)getenv('TENDERS_DB_PATH');
    } elseif (!empty($tendersEnv['DB_PATH'])) {
        $rawDbPath = (string)$tendersEnv['DB_PATH'];
    } else {
        $rawDbPath = './data/tenders.db';
    }

    $isAbsolute = str_starts_with($rawDbPath, '/') || (bool)preg_match('/^[A-Za-z]:[\\\\\/]/', $rawDbPath);
    $dbPath = $isAbsolute
        ? $rawDbPath
        : $rootDir . '/' . ltrim($rawDbPath, './');

    $maxItems = max(1, (int)$get('LLM_MAX_ITEMS_PER_RUN', '40'));

    $cfg = [
        'rootDir' => $rootDir,
        'timezone' => $tz,
        'cronSchedule' => $get('CRON_SCHEDULE', '0 10,14,18 * * *'),
        'autoSeedSampleData' => false,
        'dbPath' => $dbPath,
        'syncApiToken' => trim($get('SYNC_API_TOKEN', '')),
        'corsOrigins' => trim($get('CORS_ALLOWED_ORIGINS', '*')),
        'crawler' => [
            'rateLimitMs' => max(300, (int)$get('CRAWL_RATE_LIMIT_MS', '900')),
            'timeoutSec' => max(15, (int)ceil(((int)$get('CRAWL_TIMEOUT_MS', '35000')) / 1000)),
            'maxPagesPerPortal' => max(1, min(10, (int)$get('CRAWL_MAX_PAGES_PER_PORTAL', '5'))),
            'allowInsecureGovTls' => $getBool('ALLOW_INSECURE_GOV_TLS', false),
        ],
        'llm' => resolve_shared_llm_config($rootDir, $tendersEnv, $refrlyEnv, $maxItems),
    ];

    return $cfg;
}
