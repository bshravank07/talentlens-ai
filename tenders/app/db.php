<?php
declare(strict_types=1);

/**
 * SQLite Data Access Layer using native PHP PDO_SQLITE (standard on ResellerClub Linux cPanel).
 * Uses the exact same schema and deduplication key format as the Node.js backend so
 * `data/tenders.db` is 100% interchangeable between local/VPS and cPanel hosting.
 */
final class TenderRepository {
    private PDO $pdo;

    public function __construct(string $dbPath) {
        $dir = dirname($dbPath);
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }

        $this->pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);

        // DELETE journal mode is safest on shared Linux filesystems; fallback cleanly from WAL if needed
        $this->pdo->exec('PRAGMA foreign_keys = ON;');
        $this->pdo->exec('PRAGMA busy_timeout = 5000;');
        $this->runMigrations();
    }

    private function runMigrations(): void {
        $this->pdo->exec("
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );
        ");

        $applied = $this->pdo->query('SELECT version FROM schema_migrations')->fetchAll(PDO::FETCH_COLUMN);
        if (!in_array(1, array_map('intval', $applied), true)) {
            $this->pdo->beginTransaction();
            try {
                $this->pdo->exec("
                    CREATE TABLE IF NOT EXISTS tenders (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        dedup_key TEXT NOT NULL UNIQUE,
                        source_portal TEXT NOT NULL,
                        source_url TEXT NOT NULL,
                        tender_id TEXT,
                        reference_no TEXT,
                        published_date TEXT,
                        closing_date TEXT,
                        opening_date TEXT,
                        department TEXT,
                        organization TEXT,
                        title TEXT NOT NULL,
                        description TEXT,
                        ai_summary TEXT,
                        primary_category TEXT,
                        category_tags TEXT NOT NULL DEFAULT '[]',
                        estimated_value REAL,
                        currency TEXT NOT NULL DEFAULT 'INR',
                        emd_amount REAL,
                        document_fee REAL,
                        location TEXT,
                        tender_type TEXT,
                        status TEXT NOT NULL DEFAULT 'open',
                        relevance_score INTEGER NOT NULL DEFAULT 0,
                        is_sample INTEGER NOT NULL DEFAULT 0,
                        raw_payload_json TEXT,
                        scraped_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_tenders_default_sort ON tenders (published_date DESC, scraped_at DESC, id DESC);
                    CREATE INDEX IF NOT EXISTS idx_tenders_source_portal ON tenders (source_portal);
                    CREATE INDEX IF NOT EXISTS idx_tenders_primary_category ON tenders (primary_category);
                    CREATE INDEX IF NOT EXISTS idx_tenders_status ON tenders (status);
                    CREATE INDEX IF NOT EXISTS idx_tenders_closing_date ON tenders (closing_date);
                    CREATE INDEX IF NOT EXISTS idx_tenders_estimated_value ON tenders (estimated_value);
                    CREATE INDEX IF NOT EXISTS idx_tenders_is_sample ON tenders (is_sample);

                    CREATE TABLE IF NOT EXISTS crawl_runs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        trigger_type TEXT NOT NULL,
                        started_at TEXT NOT NULL,
                        finished_at TEXT,
                        status TEXT NOT NULL,
                        tenders_found INTEGER NOT NULL DEFAULT 0,
                        tenders_relevant INTEGER NOT NULL DEFAULT 0,
                        tenders_added INTEGER NOT NULL DEFAULT 0,
                        tenders_updated INTEGER NOT NULL DEFAULT 0,
                        portal_results_json TEXT NOT NULL DEFAULT '[]',
                        error_message TEXT
                    );
                    CREATE INDEX IF NOT EXISTS idx_crawl_runs_started_at ON crawl_runs (started_at DESC, id DESC);
                ");
                $stmt = $this->pdo->prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, :name, :ts)');
                $stmt->execute([':name' => '001_initial_schema', ':ts' => gmdate('c')]);
                $this->pdo->commit();
            } catch (Throwable $e) {
                $this->pdo->rollBack();
                throw $e;
            }
        }
    }

    public static function computeDedupKey(array $tender): string {
        $portal = strtolower(trim((string)($tender['source_portal'] ?? 'unknown')));
        $cleanId = strtolower(preg_replace('/\s+/', ' ', trim((string)($tender['tender_id'] ?? ''))) ?? '');

        if ($cleanId !== '' && strlen($cleanId) >= 3 && $cleanId !== 'n/a' && $cleanId !== '-') {
            return "{$portal}::id::{$cleanId}";
        }

        $fallback = implode('|', [
            $portal,
            strtolower(trim((string)($tender['reference_no'] ?? ''))),
            strtolower(preg_replace('/\s+/', ' ', trim((string)($tender['title'] ?? ''))) ?? ''),
            strtolower(trim((string)($tender['department'] ?? ''))),
            substr(trim((string)($tender['closing_date'] ?? '')), 0, 10),
        ]);
        return "{$portal}::hash::" . substr(hash('sha256', $fallback), 0, 24);
    }

    public function upsertTender(array $t): array {
        $now = gmdate('c');
        $dedupKey = $t['dedup_key'] ?? self::computeDedupKey($t);

        $tags = $t['category_tags'] ?? [];
        if (is_array($tags)) {
            $tagsJson = json_encode(array_values(array_unique(array_filter($tags))), JSON_UNESCAPED_UNICODE);
        } else {
            $tagsJson = (string)$tags;
        }

        $rawJson = is_string($t['raw_payload_json'] ?? null)
            ? $t['raw_payload_json']
            : json_encode($t['raw_payload'] ?? $t['raw_payload_json'] ?? new stdClass(), JSON_UNESCAPED_UNICODE);

        $numOrNull = static function ($v): ?float {
            if ($v === null || $v === '') return null;
            return is_numeric($v) ? (float)$v : null;
        };

        $params = [
            ':dedup_key' => $dedupKey,
            ':source_portal' => (string)$t['source_portal'],
            ':source_url' => (string)$t['source_url'],
            ':tender_id' => ($t['tender_id'] ?? null) ?: null,
            ':reference_no' => ($t['reference_no'] ?? null) ?: null,
            ':published_date' => ($t['published_date'] ?? null) ?: null,
            ':closing_date' => ($t['closing_date'] ?? null) ?: null,
            ':opening_date' => ($t['opening_date'] ?? null) ?: null,
            ':department' => ($t['department'] ?? null) ?: null,
            ':organization' => ($t['organization'] ?? null) ?: null,
            ':title' => (string)($t['title'] ?? 'Untitled Tender'),
            ':description' => ($t['description'] ?? null) ?: null,
            ':ai_summary' => ($t['ai_summary'] ?? null) ?: null,
            ':primary_category' => (string)($t['primary_category'] ?? 'IT Services'),
            ':category_tags' => $tagsJson ?: '[]',
            ':estimated_value' => $numOrNull($t['estimated_value'] ?? null),
            ':currency' => (string)($t['currency'] ?? 'INR'),
            ':emd_amount' => $numOrNull($t['emd_amount'] ?? null),
            ':document_fee' => $numOrNull($t['document_fee'] ?? null),
            ':location' => ($t['location'] ?? null) ?: null,
            ':tender_type' => ($t['tender_type'] ?? null) ?: null,
            ':status' => (string)($t['status'] ?? 'open'),
            ':relevance_score' => (int)($t['relevance_score'] ?? 0),
            ':is_sample' => !empty($t['is_sample']) ? 1 : 0,
            ':raw_payload_json' => $rawJson ?: '{}',
            ':updated_at' => $now,
        ];

        $check = $this->pdo->prepare('SELECT id FROM tenders WHERE dedup_key = :k');
        $check->execute([':k' => $dedupKey]);
        $existing = $check->fetch();

        if ($existing) {
            $sql = "
                UPDATE tenders SET
                    source_url = :source_url,
                    tender_id = COALESCE(:tender_id, tender_id),
                    reference_no = COALESCE(:reference_no, reference_no),
                    published_date = COALESCE(:published_date, published_date),
                    closing_date = COALESCE(:closing_date, closing_date),
                    opening_date = COALESCE(:opening_date, opening_date),
                    department = COALESCE(:department, department),
                    organization = COALESCE(:organization, organization),
                    title = :title,
                    description = COALESCE(:description, description),
                    ai_summary = COALESCE(:ai_summary, ai_summary),
                    primary_category = COALESCE(:primary_category, primary_category),
                    category_tags = :category_tags,
                    estimated_value = COALESCE(:estimated_value, estimated_value),
                    currency = COALESCE(:currency, currency),
                    emd_amount = COALESCE(:emd_amount, emd_amount),
                    document_fee = COALESCE(:document_fee, document_fee),
                    location = COALESCE(:location, location),
                    tender_type = COALESCE(:tender_type, tender_type),
                    status = :status,
                    relevance_score = :relevance_score,
                    is_sample = :is_sample,
                    raw_payload_json = :raw_payload_json,
                    updated_at = :updated_at
                WHERE dedup_key = :dedup_key
            ";
            $stmt = $this->pdo->prepare($sql);
            unset($params[':source_portal']);
            $stmt->execute($params);
            return ['action' => 'updated', 'id' => (int)$existing['id']];
        }

        $params[':scraped_at'] = (string)($t['scraped_at'] ?? $now);
        $sql = "
            INSERT INTO tenders (
                dedup_key, source_portal, source_url, tender_id, reference_no,
                published_date, closing_date, opening_date, department, organization,
                title, description, ai_summary, primary_category, category_tags,
                estimated_value, currency, emd_amount, document_fee, location,
                tender_type, status, relevance_score, is_sample, raw_payload_json,
                scraped_at, updated_at
            ) VALUES (
                :dedup_key, :source_portal, :source_url, :tender_id, :reference_no,
                :published_date, :closing_date, :opening_date, :department, :organization,
                :title, :description, :ai_summary, :primary_category, :category_tags,
                :estimated_value, :currency, :emd_amount, :document_fee, :location,
                :tender_type, :status, :relevance_score, :is_sample, :raw_payload_json,
                :scraped_at, :updated_at
            )
        ";
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        return ['action' => 'added', 'id' => (int)$this->pdo->lastInsertId()];
    }

    public function clearSampleTenders(): int {
        return (int)$this->pdo->exec('DELETE FROM tenders WHERE is_sample = 1');
    }

    private function buildWhere(array $filters): array {
        $clauses = ['is_sample = 0'];
        $params = [];

        $search = trim((string)($filters['search'] ?? ''));
        if ($search !== '') {
            $term = "%{$search}%";
            $clauses[] = '(tender_id LIKE ? OR reference_no LIKE ? OR department LIKE ? OR organization LIKE ? OR title LIKE ? OR description LIKE ? OR ai_summary LIKE ? OR category_tags LIKE ? OR location LIKE ?)';
            for ($i = 0; $i < 9; $i++) {
                $params[] = $term;
            }
        }

        $portal = (string)($filters['portal'] ?? '');
        if ($portal !== '' && $portal !== 'all') {
            $clauses[] = 'source_portal = ?';
            $params[] = $portal;
        }

        $category = (string)($filters['category'] ?? '');
        if ($category !== '' && $category !== 'all') {
            $clauses[] = '(primary_category = ? OR category_tags LIKE ?)';
            $params[] = $category;
            $params[] = "%{$category}%";
        }

        $status = (string)($filters['status'] ?? '');
        if ($status !== '' && $status !== 'all') {
            $clauses[] = 'status = ?';
            $params[] = $status;
        }

        $dateFrom = trim((string)($filters['dateFrom'] ?? ''));
        if ($dateFrom !== '') {
            $clauses[] = 'substr(COALESCE(published_date, scraped_at), 1, 10) >= ?';
            $params[] = substr($dateFrom, 0, 10);
        }

        $dateTo = trim((string)($filters['dateTo'] ?? ''));
        if ($dateTo !== '') {
            $clauses[] = 'substr(COALESCE(published_date, scraped_at), 1, 10) <= ?';
            $params[] = substr($dateTo, 0, 10);
        }

        if (isset($filters['minValue']) && $filters['minValue'] !== '' && is_numeric($filters['minValue'])) {
            $clauses[] = 'estimated_value IS NOT NULL AND estimated_value >= ?';
            $params[] = (float)$filters['minValue'];
        }

        if (isset($filters['maxValue']) && $filters['maxValue'] !== '' && is_numeric($filters['maxValue'])) {
            $clauses[] = 'estimated_value IS NOT NULL AND estimated_value <= ?';
            $params[] = (float)$filters['maxValue'];
        }

        return ['WHERE ' . implode(' AND ', $clauses), $params];
    }

    private function orderSql(string $sortBy): string {
        return match ($sortBy) {
            'date_asc' => 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) ASC, scraped_at ASC, id ASC',
            'date_desc', 'latest' => 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) DESC, scraped_at DESC, id DESC',
            'tender_id_asc' => "ORDER BY CASE WHEN tender_id IS NULL OR trim(tender_id) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_id) ASC, id ASC",
            'tender_id_desc' => "ORDER BY CASE WHEN tender_id IS NULL OR trim(tender_id) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_id) DESC, id DESC",
            'department_asc' => "ORDER BY CASE WHEN department IS NULL OR trim(department) = '' THEN 1 ELSE 0 END ASC, LOWER(department) ASC, id ASC",
            'department_desc' => "ORDER BY CASE WHEN department IS NULL OR trim(department) = '' THEN 1 ELSE 0 END ASC, LOWER(department) DESC, id DESC",
            'title_asc' => 'ORDER BY LOWER(title) ASC, id ASC',
            'title_desc' => 'ORDER BY LOWER(title) DESC, id DESC',
            'closing_asc' => 'ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END ASC, closing_date ASC, id DESC',
            'closing_desc' => 'ORDER BY CASE WHEN closing_date IS NULL THEN 1 ELSE 0 END ASC, closing_date DESC, id DESC',
            'value_desc' => 'ORDER BY CASE WHEN estimated_value IS NULL THEN 1 ELSE 0 END ASC, estimated_value DESC, id DESC',
            'value_asc' => 'ORDER BY CASE WHEN estimated_value IS NULL THEN 1 ELSE 0 END ASC, estimated_value ASC, id DESC',
            'portal_asc' => 'ORDER BY LOWER(source_portal) ASC, id DESC',
            'portal_desc' => 'ORDER BY LOWER(source_portal) DESC, id DESC',
            'category_asc' => 'ORDER BY LOWER(COALESCE(primary_category, \'\')) ASC, id DESC',
            'category_desc' => 'ORDER BY LOWER(COALESCE(primary_category, \'\')) DESC, id DESC',
            'status_asc' => 'ORDER BY LOWER(status) ASC, id DESC',
            'status_desc' => 'ORDER BY LOWER(status) DESC, id DESC',
            'location_asc' => "ORDER BY CASE WHEN location IS NULL OR trim(location) = '' THEN 1 ELSE 0 END ASC, LOWER(location) ASC, id ASC",
            'location_desc' => "ORDER BY CASE WHEN location IS NULL OR trim(location) = '' THEN 1 ELSE 0 END ASC, LOWER(location) DESC, id DESC",
            'emd_asc' => 'ORDER BY CASE WHEN emd_amount IS NULL THEN 1 ELSE 0 END ASC, emd_amount ASC, id DESC',
            'emd_desc' => 'ORDER BY CASE WHEN emd_amount IS NULL THEN 1 ELSE 0 END ASC, emd_amount DESC, id DESC',
            'doc_fee_asc' => 'ORDER BY CASE WHEN document_fee IS NULL THEN 1 ELSE 0 END ASC, document_fee ASC, id DESC',
            'doc_fee_desc' => 'ORDER BY CASE WHEN document_fee IS NULL THEN 1 ELSE 0 END ASC, document_fee DESC, id DESC',
            'tender_type_asc' => "ORDER BY CASE WHEN tender_type IS NULL OR trim(tender_type) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_type) ASC, id ASC",
            'tender_type_desc' => "ORDER BY CASE WHEN tender_type IS NULL OR trim(tender_type) = '' THEN 1 ELSE 0 END ASC, LOWER(tender_type) DESC, id DESC",
            'reference_no_asc' => "ORDER BY CASE WHEN reference_no IS NULL OR trim(reference_no) = '' THEN 1 ELSE 0 END ASC, LOWER(reference_no) ASC, id ASC",
            'reference_no_desc' => "ORDER BY CASE WHEN reference_no IS NULL OR trim(reference_no) = '' THEN 1 ELSE 0 END ASC, LOWER(reference_no) DESC, id DESC",
            default => 'ORDER BY COALESCE(published_date, substr(scraped_at, 1, 10)) DESC, scraped_at DESC, id DESC',
        };
    }

    private function hydrateTender(?array $row): ?array {
        if (!$row) return null;
        $tags = json_decode((string)($row['category_tags'] ?? '[]'), true);
        $raw = json_decode((string)($row['raw_payload_json'] ?? 'null'), true);
        $row['id'] = (int)$row['id'];
        $row['estimated_value'] = $row['estimated_value'] !== null ? (float)$row['estimated_value'] : null;
        $row['emd_amount'] = $row['emd_amount'] !== null ? (float)$row['emd_amount'] : null;
        $row['document_fee'] = $row['document_fee'] !== null ? (float)$row['document_fee'] : null;
        $row['relevance_score'] = (int)$row['relevance_score'];
        $row['is_sample'] = (bool)$row['is_sample'];
        $row['category_tags'] = is_array($tags) ? $tags : [];
        $row['raw_payload'] = $raw;
        return $row;
    }

    public function listTenders(array $filters = []): array {
        $page = max(1, (int)($filters['page'] ?? 1));
        $pageSize = max(1, min(100, (int)($filters['pageSize'] ?? 25)));
        $offset = ($page - 1) * $pageSize;

        [$whereSql, $params] = $this->buildWhere($filters);
        $orderSql = $this->orderSql((string)($filters['sortBy'] ?? 'latest'));

        $countStmt = $this->pdo->prepare("SELECT COUNT(*) FROM tenders {$whereSql}");
        $countStmt->execute($params);
        $total = (int)$countStmt->fetchColumn();

        $stmt = $this->pdo->prepare("SELECT * FROM tenders {$whereSql} {$orderSql} LIMIT ? OFFSET ?");
        $stmt->execute(array_merge($params, [$pageSize, $offset]));
        $rows = array_map(fn($r) => $this->hydrateTender($r), $stmt->fetchAll());

        return [
            'items' => $rows,
            'total' => $total,
            'page' => $page,
            'pageSize' => $pageSize,
            'totalPages' => max(1, (int)ceil($total / $pageSize)),
            'hasSampleData' => false,
            'liveCount' => $total,
            'sampleCount' => 0,
        ];
    }

    public function exportTenders(array $filters = [], int $limit = 10000): array {
        [$whereSql, $params] = $this->buildWhere($filters);
        $orderSql = $this->orderSql((string)($filters['sortBy'] ?? 'latest'));
        $stmt = $this->pdo->prepare("SELECT * FROM tenders {$whereSql} {$orderSql} LIMIT ?");
        $stmt->execute(array_merge($params, [$limit]));
        return array_map(fn($r) => $this->hydrateTender($r), $stmt->fetchAll());
    }

    public function getTenderById(int $id): ?array {
        $stmt = $this->pdo->prepare('SELECT * FROM tenders WHERE id = ? AND is_sample = 0');
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        return $this->hydrateTender($row ?: null);
    }

    public function getStats(array $filters = []): array {
        [$whereSql, $params] = $this->buildWhere($filters);
        $filteredStmt = $this->pdo->prepare("SELECT COUNT(*) FROM tenders {$whereSql}");
        $filteredStmt->execute($params);
        $filteredTotal = (int)$filteredStmt->fetchColumn();

        $total = (int)$this->pdo->query('SELECT COUNT(*) FROM tenders WHERE is_sample = 0')->fetchColumn();
        $cutoff24h = gmdate('c', time() - 86400);
        $newStmt = $this->pdo->prepare('SELECT COUNT(*) FROM tenders WHERE is_sample = 0 AND scraped_at >= ?');
        $newStmt->execute([$cutoff24h]);
        $newLast24h = (int)$newStmt->fetchColumn();

        $openCount = (int)$this->pdo->query("SELECT COUNT(*) FROM tenders WHERE is_sample = 0 AND status IN ('open', 'closing_soon')")->fetchColumn();
        $closingSoonCount = (int)$this->pdo->query("SELECT COUNT(*) FROM tenders WHERE is_sample = 0 AND status = 'closing_soon'")->fetchColumn();

        $portals = $this->pdo->query('SELECT source_portal, COUNT(*) AS count FROM tenders WHERE is_sample = 0 GROUP BY source_portal ORDER BY count DESC')->fetchAll();
        $categories = $this->pdo->query('SELECT primary_category, COUNT(*) AS count FROM tenders WHERE is_sample = 0 GROUP BY primary_category ORDER BY count DESC')->fetchAll();

        return [
            'totalTenders' => $total,
            'filteredTotal' => $filteredTotal,
            'newLast24h' => $newLast24h,
            'openCount' => $openCount,
            'closingSoonCount' => $closingSoonCount,
            'liveCount' => $total,
            'sampleCount' => 0,
            'hasSampleData' => false,
            'lastCrawl' => $this->getLatestCrawlRun(),
            'portalsSummary' => $portals,
            'categoriesSummary' => $categories,
        ];
    }

    public function createCrawlRun(string $triggerType): int {
        $stmt = $this->pdo->prepare("INSERT INTO crawl_runs (trigger_type, started_at, status) VALUES (?, ?, 'running')");
        $stmt->execute([$triggerType, gmdate('c')]);
        return (int)$this->pdo->lastInsertId();
    }

    public function finishCrawlRun(int $id, array $summary): ?array {
        $stmt = $this->pdo->prepare("
            UPDATE crawl_runs SET
                finished_at = ?,
                status = ?,
                tenders_found = ?,
                tenders_relevant = ?,
                tenders_added = ?,
                tenders_updated = ?,
                portal_results_json = ?,
                error_message = ?
            WHERE id = ?
        ");
        $stmt->execute([
            gmdate('c'),
            $summary['status'] ?? 'completed',
            (int)($summary['tendersFound'] ?? 0),
            (int)($summary['tendersRelevant'] ?? 0),
            (int)($summary['tendersAdded'] ?? 0),
            (int)($summary['tendersUpdated'] ?? 0),
            json_encode($summary['portalResults'] ?? [], JSON_UNESCAPED_UNICODE),
            $summary['errorMessage'] ?? null,
            $id,
        ]);
        return $this->getCrawlRunById($id);
    }

    private function hydrateCrawlRun(?array $row): ?array {
        if (!$row) return null;
        $row['id'] = (int)$row['id'];
        $row['tenders_found'] = (int)$row['tenders_found'];
        $row['tenders_relevant'] = (int)$row['tenders_relevant'];
        $row['tenders_added'] = (int)$row['tenders_added'];
        $row['tenders_updated'] = (int)$row['tenders_updated'];
        $decoded = json_decode((string)($row['portal_results_json'] ?? '[]'), true);
        $row['portal_results'] = is_array($decoded) ? $decoded : [];
        return $row;
    }

    public function getCrawlRunById(int $id): ?array {
        $stmt = $this->pdo->prepare('SELECT * FROM crawl_runs WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        return $this->hydrateCrawlRun($row ?: null);
    }

    public function getLatestCrawlRun(): ?array {
        $row = $this->pdo->query('SELECT * FROM crawl_runs ORDER BY started_at DESC, id DESC LIMIT 1')->fetch();
        return $this->hydrateCrawlRun($row ?: null);
    }

    public function listCrawlRuns(int $limit = 20): array {
        $stmt = $this->pdo->prepare('SELECT * FROM crawl_runs ORDER BY started_at DESC, id DESC LIMIT ?');
        $stmt->execute([max(1, min(100, $limit))]);
        return array_map(fn($r) => $this->hydrateCrawlRun($r), $stmt->fetchAll());
    }
}
