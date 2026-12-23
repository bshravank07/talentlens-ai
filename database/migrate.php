<?php
declare(strict_types=1);

/**
 * TalentLens AI — Idempotent SQLite Migration & Seed Script (PHP CLI)
 * Usage on ResellerClub SSH / cPanel Terminal:
 *   php database/migrate.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('CLI execution only.');
}

require_once dirname(__DIR__) . '/api/src/Config.php';
require_once dirname(__DIR__) . '/api/src/Crypto.php';
require_once dirname(__DIR__) . '/api/src/Database.php';

use TalentLens\{Config, Database};

$dbPath = Config::dbPath();
echo "TalentLens AI — Migrating SQLite database at: {$dbPath}\n";

$pdo = Database::pdo();
$result = Database::migrateAndSeed($pdo);

echo "Migration complete.\n";
echo "  Seeded users: {$result['users']}\n";
echo "  Seeded LLM providers: {$result['providers']}\n";
echo "  Tables verified: users, user_sessions, llm_providers, job_descriptions, resumes, screening_insights, edited_resumes\n";
