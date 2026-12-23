<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;

final class Database
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo !== null) {
            return self::$pdo;
        }
        $dbPath = Config::dbPath();
        $dir = dirname($dbPath);
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec('PRAGMA foreign_keys = ON;');
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA busy_timeout = 5000;');
        self::$pdo = $pdo;
        self::ensureMigrated($pdo);
        return $pdo;
    }

    public static function ensureMigrated(PDO $pdo): void
    {
        $stmt = $pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name='users'");
        if (!$stmt->fetch()) {
            self::migrateAndSeed($pdo);
            return;
        }
        // Ensure additive tables exist on upgrades
        $pdo->exec("CREATE TABLE IF NOT EXISTS app_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))");
    }

    public static function migrateAndSeed(PDO $pdo): array
    {
        $schemaPath = Config::rootPath('database/schema.sql');
        $sql = file_get_contents($schemaPath);
        if ($sql === false) {
            throw new \RuntimeException('Missing database/schema.sql');
        }
        $pdo->exec($sql);

        $seeded = ['users' => 0, 'providers' => 0];

        // Seed default admin & user only if users table is empty
        $userCount = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
        if ($userCount === 0) {
            $adminEmail = Config::get('SEED_ADMIN_EMAIL', 'admin@refrly.com');
            $adminPass = Config::get('SEED_ADMIN_PASSWORD', 'Admin@1234');
            $userEmail = Config::get('SEED_USER_EMAIL', 'recruiter@refrly.com');
            $userPass = Config::get('SEED_USER_PASSWORD', 'User@1234');

            $ins = $pdo->prepare('INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)');
            $ins->execute(['Visual IT Admin', $adminEmail, Crypto::hashPassword($adminPass), 'admin']);
            $ins->execute(['Talent Recruiter', $userEmail, Crypto::hashPassword($userPass), 'user']);
            $seeded['users'] = 2;
        }

        // Seed default LLM providers only if table is empty (defaulting to Gemini)
        $provCount = (int)$pdo->query('SELECT COUNT(*) FROM llm_providers')->fetchColumn();
        if ($provCount === 0) {
            $defaultProvider = strtolower((string)Config::get('LLM_PROVIDER', 'gemini'));
            $defaults = [
                [
                    'provider_key' => 'gemini',
                    'display_name' => 'Google Gemini',
                    'provider_type' => 'gemini',
                    'api_base_url' => 'https://generativelanguage.googleapis.com/v1beta',
                    'model_name' => Config::get('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
                    'env_key_name' => 'GEMINI_API_KEY',
                    'is_active' => $defaultProvider === 'gemini' ? 1 : 0,
                ],
                [
                    'provider_key' => 'openai',
                    'display_name' => 'OpenAI',
                    'provider_type' => 'openai',
                    'api_base_url' => 'https://api.openai.com/v1',
                    'model_name' => Config::get('OPENAI_MODEL', 'gpt-4o-mini'),
                    'env_key_name' => 'OPENAI_API_KEY',
                    'is_active' => $defaultProvider === 'openai' ? 1 : 0,
                ],
                [
                    'provider_key' => 'anthropic',
                    'display_name' => 'Anthropic Claude',
                    'provider_type' => 'anthropic',
                    'api_base_url' => 'https://api.anthropic.com/v1',
                    'model_name' => Config::get('ANTHROPIC_MODEL', 'claude-3-5-sonnet-latest'),
                    'env_key_name' => 'ANTHROPIC_API_KEY',
                    'is_active' => $defaultProvider === 'anthropic' ? 1 : 0,
                ],
            ];
            $hasActive = false;
            foreach ($defaults as $d) {
                if ($d['is_active'] === 1) {
                    $hasActive = true;
                }
            }
            if (!$hasActive) {
                $defaults[0]['is_active'] = 1;
            }
            $ins = $pdo->prepare('INSERT INTO llm_providers (provider_key, display_name, provider_type, api_base_url, model_name, env_key_name, is_enabled, is_active) VALUES (?, ?, ?, ?, ?, ?, 1, ?)');
            foreach ($defaults as $d) {
                $ins->execute([
                    $d['provider_key'],
                    $d['display_name'],
                    $d['provider_type'],
                    $d['api_base_url'],
                    $d['model_name'],
                    $d['env_key_name'],
                    $d['is_active'],
                ]);
                $seeded['providers']++;
            }
        }

        return $seeded;
    }
}
