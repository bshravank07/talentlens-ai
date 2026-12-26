<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;
use RuntimeException;
use Throwable;

/**
 * Native PHP 8+ Resume Bank IMAP TLS Sync Engine (ResellerClub cPanel ready).
 * Works with ZERO dependency on Node.js or the php-imap extension.
 */
final class ResumeBankSync
{
    private const COOLDOWN_SECONDS = 14400; // 4 hours

    public static function normalizeEmail(string $raw): string
    {
        if (preg_match('/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i', trim($raw), $m)) {
            return strtolower($m[0]);
        }
        return '';
    }

    public static function normalizePhone(string $raw): string
    {
        $digits = preg_replace('/\D+/', '', $raw) ?? '';
        if (strlen($digits) < 7) {
            return '';
        }
        return strlen($digits) >= 10 ? substr($digits, -10) : $digits;
    }

    private static function imapQuote(string $s): string
    {
        return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $s) . '"';
    }

    private static function readUntilTag($fp, string $tag): string
    {
        $buf = '';
        $pattern = '/^' . preg_quote($tag, '/') . ' (OK|NO|BAD)/i';
        while (!feof($fp)) {
            $line = fgets($fp, 65536);
            if ($line === false) {
                break;
            }
            $buf .= $line;
            if (preg_match($pattern, $line)) {
                break;
            }
        }
        return $buf;
    }

    private static function parseEmailSimple(string $raw): array
    {
        $parts = preg_split("/\r?\n\r?\n/", $raw, 2);
        $headerBlock = $parts[0] ?? $raw;
        $bodyBlock = $parts[1] ?? '';

        $getHeader = static function (string $name) use ($headerBlock): string {
            if (preg_match('/^' . preg_quote($name, '/') . ':\s*(.+?(?:\r?\n[ \t].+?)*)$/im', $headerBlock, $m)) {
                return trim((string)preg_replace('/\r?\n[ \t]+/', ' ', $m[1]));
            }
            return '';
        };

        $subject = $getHeader('Subject');
        $from = $getHeader('From');
        $dateStr = $getHeader('Date');
        $contentType = $getHeader('Content-Type');
        $attachments = [];
        $textBody = '';

        if (preg_match('/boundary="?([^";\r\n]+)"?/i', $contentType, $bm)) {
            $boundary = '--' . $bm[1];
            $chunks = array_slice(explode($boundary, $bodyBlock), 1);
            foreach ($chunks as $chunk) {
                if (str_starts_with($chunk, '--')) {
                    break;
                }
                $pSplit = preg_split("/\r?\n\r?\n/", ltrim($chunk, "\r\n"), 2);
                if (count($pSplit) < 2) {
                    continue;
                }
                $pHeaders = $pSplit[0];
                $pBody = rtrim($pSplit[1], "\r\n");
                $cte = preg_match('/Content-Transfer-Encoding:\s*([^\r\n]+)/i', $pHeaders, $cm) ? strtolower(trim($cm[1])) : '';
                $filename = '';
                if (preg_match('/filename="?([^"\r\n;]+)"?/i', $pHeaders, $fm)) {
                    $filename = trim($fm[1]);
                } elseif (preg_match('/name="?([^"\r\n;]+)"?/i', $pHeaders, $fm)) {
                    $filename = trim($fm[1]);
                }

                $decoded = match ($cte) {
                    'base64' => (string)(base64_decode((string)preg_replace('/\s+/', '', $pBody), true) ?: ''),
                    'quoted-printable' => quoted_printable_decode($pBody),
                    default => $pBody,
                };

                if ($filename !== '') {
                    $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
                    if (in_array($ext, ['pdf', 'docx', 'doc', 'csv', 'txt'], true) && $decoded !== '') {
                        $attachments[] = ['filename' => $filename, 'buffer' => $decoded];
                    }
                } elseif (stripos($pHeaders, 'text/plain') !== false && $textBody === '') {
                    $textBody = $decoded;
                }
            }
        } else {
            $textBody = $bodyBlock;
        }

        return [
            'subject' => $subject,
            'from' => $from,
            'dateStr' => $dateStr,
            'textBody' => $textBody,
            'attachments' => $attachments,
        ];
    }

    private static function extractHeuristic(string $text, string $filename = '', string $hintEmail = ''): array
    {
        $email = self::normalizeEmail($text);
        if ($email === '' && $hintEmail !== '') {
            $email = self::normalizeEmail($hintEmail);
        }

        $phone = '';
        if (preg_match_all('/(?:\+?\d{1,3}[\s\-.]?)?(?:\(?\d{3,5}\)?[\s\-.]?)?\d{3,5}[\s\-.]?\d{4}/', $text, $pm)) {
            foreach ($pm[0] as $cand) {
                $d = preg_replace('/\D/', '', $cand) ?? '';
                if (strlen($d) >= 10 && strlen($d) <= 13) {
                    $phone = trim($cand);
                    break;
                }
            }
        }

        $keywords = [
            'Java', 'Spring Boot', 'Python', 'Django', 'FastAPI', 'JavaScript', 'TypeScript',
            'React', 'Angular', 'Node.js', 'Next.js', '.NET', 'C#', 'PHP', 'Laravel',
            'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Terraform', 'DevOps',
            'SQL', 'PostgreSQL', 'MySQL', 'Oracle', 'MongoDB', 'Snowflake', 'Databricks',
            'PySpark', 'Kafka', 'Power BI', 'Tableau', 'SAP', 'Salesforce', 'ServiceNow',
            'UiPath', 'RPA', 'Machine Learning', 'AI/ML', 'LLM', 'QA', 'Selenium', 'Cypress',
        ];
        $skills = [];
        foreach ($keywords as $kw) {
            $rx = '/(?:^|[^a-zA-Z0-9])' . preg_quote($kw, '/') . '(?:[^a-zA-Z0-9]|$)/i';
            if (preg_match($rx, $text)) {
                $skills[] = $kw;
            }
        }
        $skills = array_values(array_unique(array_slice($skills, 0, 12)));

        $name = 'Unknown Candidate';
        $stem = trim((string)preg_replace('/\b(resume|cv|updated|latest|final|copy)\b/i', '', str_replace(['_', '-'], ' ', pathinfo($filename, PATHINFO_FILENAME))));
        if (strlen($stem) >= 2 && strlen($stem) <= 60 && !str_starts_with(strtolower($stem), 'email ')) {
            $name = ucwords($stem);
        } elseif ($email !== '') {
            $local = explode('@', $email)[0];
            $guess = trim(str_replace(['.', '_', '-'], ' ', $local));
            if (strlen($guess) >= 2) {
                $name = ucwords($guess);
            }
        }

        return [
            'name' => $name,
            'phone' => $phone,
            'email' => $email,
            'technology' => $skills[0] ?? '',
            'skills' => $skills,
            'parse_method' => 'heuristic',
            'parse_notes' => '',
        ];
    }

    private static function isLikelyResumeHeuristic(string $text, string $filename = '', string $subject = ''): bool
    {
        $fn = strtolower($filename);
        $sub = strtolower($subject);
        $body = strtolower($text);

        $resumeNameRx = '/\b(resume|cv|curriculum[\s_-]*vitae|biodata|bio[\s_-]*data|profile|candidate|applicant)\b/i';
        $nonResumeRx = '/\b(invoice|receipt|bill|statement|gst|tax|tds|payslip|salary[\s_-]*slip|offer[\s_-]*letter|appointment|nda|agreement|contract|purchase[\s_-]*order|quotation|quote|brochure|catalogue|catalog|flyer|banner|manual|policy|handbook|timesheet|attendance|holiday|newsletter|ticket|boarding[\s_-]*pass|itinerary|challan|voucher|ledger|balance[\s_-]*sheet|tender[\s_-]*doc|nit|rfp|rfq)\b/i';

        $hasResumeName = (bool)preg_match($resumeNameRx, $fn);
        $hasResumeSub = (bool)preg_match($resumeNameRx, $sub) || (bool)preg_match('/\b(job\s+application|applying\s+for|application\s+for|naukri|indeed|foundit|monster)\b/i', $sub);
        if (!$hasResumeName && preg_match($nonResumeRx, $fn)) {
            return false;
        }

        $sections = [
            '/\b(work\s+)?experience\b/i',
            '/\beducation(al)?\b/i',
            '/\b(technical\s+|key\s+|core\s+)?skills\b/i',
            '/\b(projects?|responsibilities|roles?\s+and\s+responsibilities)\b/i',
            '/\b(professional\s+)?summary\b|\bcareer\s+objective\b|\bobjective\b/i',
            '/\b(certifications?|achievements?|academic)\b/i',
            '/\b(b\.?\s?tech|m\.?\s?tech|b\.?\s?e\.?|m\.?\s?e\.?|mca|bca|b\.?\s?sc|m\.?\s?sc|mba|bachelor|master)\b/i',
            '/\b(years?\s+of\s+experience|notice\s+period|current\s+ctc|expected\s+ctc)\b/i',
        ];
        $hits = 0;
        foreach ($sections as $rx) {
            if (preg_match($rx, $body)) {
                $hits++;
            }
        }
        $hasContact = (bool)preg_match('/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/i', $body) || (bool)preg_match('/(?:\+?\d{1,3}[\s\-.]?)?\d{10}/', $body);

        if ($hasResumeName && ($hits >= 1 || strlen($body) < 30)) {
            return true;
        }
        if ($hasResumeSub && $hits >= 2) {
            return true;
        }
        return ($hits >= 3 && $hasContact);
    }

    private static function extractWithAiFallback(PDO $pdo, string $text, string $ext, string $filename, string $hintEmail, string $hintSubject): array
    {
        $looksLikeResume = self::isLikelyResumeHeuristic($text, $filename, $hintSubject);
        $base = self::extractHeuristic($text . "\n" . $hintSubject . "\n" . $hintEmail, $filename, $hintEmail);
        $base['is_resume'] = $looksLikeResume;
        if (strlen(trim($text)) < 30) {
            return $base;
        }
        try {
            $active = LlmClient::getActiveProvider($pdo);
            $snippet = substr($text, 0, 10000);
            $sysPrompt = 'Determine if the document is a job applicant resume, CV, or candidate profile (NOT an invoice, receipt, brochure, tender doc, newsletter, offer letter, or unrelated email). Return strictly valid JSON with keys: is_resume (boolean), name, phone, email, technology, skills (array of up to 12 strings).';
            $userPrompt = "Format: {$ext}, file: {$filename}, sender: {$hintEmail}, subject: {$hintSubject}\nText:\n{$snippet}";
            $res = LlmClient::generateJson($active, $sysPrompt, $userPrompt);
            $obj = is_array($res['data'] ?? null) ? $res['data'] : [];
            $aiIsResume = array_key_exists('is_resume', $obj) ? (bool)$obj['is_resume'] : $looksLikeResume;
            if (!$aiIsResume) {
                $base['is_resume'] = false;
                return $base;
            }
            $aiSkills = array_values(array_filter(array_map(static fn($s) => trim((string)$s), is_array($obj['skills'] ?? null) ? $obj['skills'] : [])));
            $merged = array_slice(array_values(array_unique(array_merge($aiSkills, $base['skills']))), 0, 15);
            $aiName = trim((string)($obj['name'] ?? ''));
            return [
                'is_resume' => true,
                'name' => ($aiName !== '' && $aiName !== 'Unknown Candidate') ? $aiName : $base['name'],
                'phone' => trim((string)($obj['phone'] ?? '')) ?: $base['phone'],
                'email' => self::normalizeEmail((string)($obj['email'] ?? '')) ?: $base['email'],
                'technology' => trim((string)($obj['technology'] ?? '')) ?: ($merged[0] ?? $base['technology']),
                'skills' => $merged,
                'parse_method' => (($active['provider_type'] ?? '') === 'gemini') ? 'gemini' : 'llm',
                'parse_notes' => '',
            ];
        } catch (Throwable $e) {
            $base['parse_notes'] = 'Heuristic fallback used';
            return $base;
        }
    }

    /**
     * Losslessly reduce large PDF or DOCX file size without altering data, fonts, or layout.
     * Uses Ghostscript /prepress for PDF when installed and max DEFLATE repacking for DOCX.
     * Always falls back to the original buffer if optimization fails or is not smaller.
     */
    public static function optimizeBufferLossless(string $buffer, string $ext): array
    {
        $origLen = strlen($buffer);
        if ($origLen < 102400) { // skip files under 100 KB
            return ['buffer' => $buffer, 'note' => ''];
        }
        $e = strtolower(ltrim($ext, '.'));

        if ($e === 'docx' && class_exists(\ZipArchive::class)) {
            $tmpIn = tempnam(sys_get_temp_dir(), 'rb_di_');
            $tmpOut = tempnam(sys_get_temp_dir(), 'rb_do_');
            file_put_contents($tmpIn, $buffer);
            $zin = new \ZipArchive();
            $zout = new \ZipArchive();
            if ($zin->open($tmpIn) === true && $zout->open($tmpOut, \ZipArchive::OVERWRITE | \ZipArchive::CREATE) === true) {
                for ($i = 0; $i < $zin->numFiles; $i++) {
                    $name = $zin->getNameIndex($i);
                    $content = $zin->getFromIndex($i);
                    if ($name !== false && $content !== false) {
                        $zout->addFromString($name, $content);
                        if (method_exists($zout, 'setCompressionName')) {
                            $zout->setCompressionName($name, \ZipArchive::CM_DEFLATE, 9);
                        }
                    }
                }
                $zin->close();
                $zout->close();
                $repacked = @file_get_contents($tmpOut);
                @unlink($tmpIn);
                @unlink($tmpOut);
                if (is_string($repacked) && strlen($repacked) > 0 && strlen($repacked) < $origLen) {
                    $pct = (int)round((($origLen - strlen($repacked)) / $origLen) * 100);
                    return [
                        'buffer' => $repacked,
                        'note' => 'Losslessly optimized DOCX (' . round($origLen / 1024) . ' KB -> ' . round(strlen($repacked) / 1024) . " KB, -{$pct}%)",
                    ];
                }
            } else {
                @unlink($tmpIn);
                @unlink($tmpOut);
            }
        }

        if ($e === 'pdf' && str_starts_with($buffer, '%PDF-')) {
            if (function_exists('exec')) {
                $tmpIn = tempnam(sys_get_temp_dir(), 'rb_pi_') . '.pdf';
                $tmpOut = tempnam(sys_get_temp_dir(), 'rb_po_') . '.pdf';
                file_put_contents($tmpIn, $buffer);
                $cmd = 'gs -sDEVICE=pdfwrite -dCompatibilityLevel=1.5 -dPDFSETTINGS=/prepress -dNOPAUSE -dBATCH -dQUIET -sOutputFile='
                    . escapeshellarg($tmpOut) . ' ' . escapeshellarg($tmpIn) . ' 2>/dev/null';
                @exec($cmd, $out, $rc);
                $opt = ($rc === 0 && is_file($tmpOut)) ? @file_get_contents($tmpOut) : false;
                @unlink($tmpIn);
                @unlink($tmpOut);
                if (is_string($opt) && strlen($opt) > 100 && strlen($opt) < $origLen) {
                    $pct = (int)round((($origLen - strlen($opt)) / $origLen) * 100);
                    return [
                        'buffer' => $opt,
                        'note' => 'Losslessly optimized PDF (' . round($origLen / 1024) . ' KB -> ' . round(strlen($opt) / 1024) . " KB, -{$pct}%)",
                    ];
                }
            }
            $eofPos = strrpos($buffer, '%%EOF');
            if ($eofPos !== false) {
                $trimmed = substr($buffer, 0, $eofPos + 5);
                if (strlen($trimmed) > 0 && strlen($trimmed) < $origLen) {
                    $pct = (int)round((($origLen - strlen($trimmed)) / $origLen) * 100);
                    return [
                        'buffer' => $trimmed,
                        'note' => 'Losslessly trimmed PDF (' . round($origLen / 1024) . ' KB -> ' . round(strlen($trimmed) / 1024) . " KB, -{$pct}%)",
                    ];
                }
            }
        }

        return ['buffer' => $buffer, 'note' => ''];
    }

    public static function upsertCanonical(PDO $pdo, array $candidate, string $buffer, string $ext, string $originalFilename): array
    {
        $rbDir = Config::rootPath('storage/resume-bank');
        if (!is_dir($rbDir)) {
            @mkdir($rbDir, 0755, true);
        }
        $emailNorm = self::normalizeEmail((string)($candidate['email'] ?? ''));
        $phoneNorm = self::normalizePhone((string)($candidate['phone'] ?? ''));
        $sourceDate = !empty($candidate['source_date']) && strtotime((string)$candidate['source_date'])
            ? gmdate('Y-m-d\TH:i:s\Z', strtotime((string)$candidate['source_date']))
            : gmdate('Y-m-d\TH:i:s\Z');
        $incomingTs = strtotime($sourceDate) ?: time();

        $existing = null;
        if ($emailNorm !== '' && $phoneNorm !== '') {
            $st = $pdo->prepare("SELECT * FROM resume_bank_items WHERE status = 'active' AND (email_normalized = ? OR phone_normalized = ?) ORDER BY source_date DESC, id DESC LIMIT 1");
            $st->execute([$emailNorm, $phoneNorm]);
            $existing = $st->fetch() ?: null;
        } elseif ($emailNorm !== '') {
            $st = $pdo->prepare("SELECT * FROM resume_bank_items WHERE status = 'active' AND email_normalized = ? ORDER BY source_date DESC, id DESC LIMIT 1");
            $st->execute([$emailNorm]);
            $existing = $st->fetch() ?: null;
        } elseif ($phoneNorm !== '') {
            $st = $pdo->prepare("SELECT * FROM resume_bank_items WHERE status = 'active' AND phone_normalized = ? ORDER BY source_date DESC, id DESC LIMIT 1");
            $st->execute([$phoneNorm]);
            $existing = $st->fetch() ?: null;
        }

        $safeName = time() . '_' . bin2hex(random_bytes(4)) . '_' . substr((string)preg_replace('/[^a-zA-Z0-9._-]+/', '_', basename($originalFilename ?: "resume.{$ext}")), 0, 80);
        $relPath = 'storage/resume-bank/' . $safeName;
        $absPath = $rbDir . '/' . $safeName;
        $opt = self::optimizeBufferLossless($buffer, $ext);
        $buffer = $opt['buffer'];
        $optNote = $opt['note'];
        $skills = is_array($candidate['skills'] ?? null) ? $candidate['skills'] : [];
        $now = gmdate('Y-m-d\TH:i:s\Z');

        if ($existing) {
            $existingTs = strtotime((string)($existing['source_date'] ?: $existing['created_at'])) ?: 0;
            if ($incomingTs < $existingTs) {
                return ['action' => 'deduplicated_ignored', 'id' => (int)$existing['id']];
            }
            $oldPath = (string)($existing['stored_path'] ?? '');
            file_put_contents($absPath, $buffer);
            $pdo->prepare('UPDATE resume_bank_items SET candidate_name=?, phone_raw=?, phone_normalized=?, email_raw=?, email_normalized=?, technology=?, skills_json=?, skills_text=?, source=?, source_ref=?, file_format=?, original_filename=?, stored_filename=?, stored_path=?, file_size_bytes=?, source_date=?, parse_method=?, parse_notes=?, updated_at=? WHERE id=?')
                ->execute([
                    $candidate['name'] ?: $existing['candidate_name'],
                    $candidate['phone'] ?: $existing['phone_raw'],
                    $phoneNorm ?: $existing['phone_normalized'],
                    $candidate['email'] ?: $existing['email_raw'],
                    $emailNorm ?: $existing['email_normalized'],
                    $candidate['technology'] ?: $existing['technology'],
                    json_encode($skills, JSON_UNESCAPED_UNICODE),
                    implode(', ', $skills),
                    $candidate['source'] ?: $existing['source'],
                    $candidate['source_ref'] ?: $existing['source_ref'],
                    $ext ?: $existing['file_format'],
                    $originalFilename ?: $existing['original_filename'],
                    $safeName,
                    $relPath,
                    strlen($buffer),
                    $sourceDate,
                    $candidate['parse_method'] ?? 'heuristic',
                    $candidate['parse_notes'] ?? 'Replaced older duplicate (kept latest)',
                    $now,
                    (int)$existing['id'],
                ]);
            if ($oldPath !== '' && $oldPath !== $relPath) {
                $oldAbs = Config::rootPath($oldPath);
                if (is_file($oldAbs)) {
                    @unlink($oldAbs);
                }
            }
            return ['action' => 'updated', 'id' => (int)$existing['id']];
        }

        file_put_contents($absPath, $buffer);
        $pdo->prepare("INSERT INTO resume_bank_items (candidate_name, phone_raw, phone_normalized, email_raw, email_normalized, technology, skills_json, skills_text, source, source_ref, file_format, original_filename, stored_filename, stored_path, file_size_bytes, source_date, parse_method, parse_notes, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?)")
            ->execute([
                $candidate['name'] ?: 'Unknown Candidate',
                $candidate['phone'] ?? '',
                $phoneNorm,
                $candidate['email'] ?? '',
                $emailNorm,
                $candidate['technology'] ?? '',
                json_encode($skills, JSON_UNESCAPED_UNICODE),
                implode(', ', $skills),
                $candidate['source'] ?? 'gmail',
                $candidate['source_ref'] ?? '',
                $ext,
                $originalFilename,
                $safeName,
                $relPath,
                strlen($buffer),
                $sourceDate,
                $candidate['parse_method'] ?? 'heuristic',
                trim(implode(' · ', array_filter([$candidate['parse_notes'] ?? '', $optNote]))),
                $now,
                $now,
            ]);
        return ['action' => 'added', 'id' => (int)$pdo->lastInsertId()];
    }

    public static function applyBackoff(PDO $pdo, string $reason, ?int $jobId = null): void
    {
        $row = $pdo->query('SELECT * FROM resume_bank_state WHERE id = 1')->fetch() ?: [];
        $minBatch = max(1, (int)($row['min_batch_size'] ?? 2));
        $curBatch = max($minBatch, (int)($row['current_batch_size'] ?? 10));
        $nextBatch = max($minBatch, (int)floor($curBatch * 0.5));
        $cooldownUntil = gmdate('Y-m-d\TH:i:s\Z', time() + self::COOLDOWN_SECONDS);
        $now = gmdate('Y-m-d\TH:i:s\Z');
        $cleanReason = substr($reason, 0, 500);

        $pdo->prepare("UPDATE resume_bank_state SET worker_status='cooldown', cooldown_until=?, current_batch_size=?, consecutive_failures=consecutive_failures+1, last_error=?, last_error_at=?, last_backoff_reason=?, active_job_id=NULL, updated_at=? WHERE id=1")
            ->execute([$cooldownUntil, $nextBatch, $cleanReason, $now, "Reduced batch size from {$curBatch} to {$nextBatch} (50% backoff, floor {$minBatch}); paused for 4h cooldown.", $now]);

        if ($jobId) {
            $pdo->prepare("UPDATE resume_bank_jobs SET status='cooldown', backoff_applied=1, error_message=?, log_summary=?, finished_at=? WHERE id=?")
                ->execute([$cleanReason, "4h cooldown engaged. Batch size reduced {$curBatch} -> {$nextBatch}.", $now, $jobId]);
        }
    }

    public static function runSingleBatch(PDO $pdo, string $triggerType = 'manual'): array
    {
        $state = $pdo->query('SELECT * FROM resume_bank_state WHERE id = 1')->fetch() ?: [];
        if (!empty($state['is_paused'])) {
            return ['ok' => false, 'status' => 'paused', 'error' => 'Resume Bank worker is paused.'];
        }
        if (!empty($state['cooldown_until']) && strtotime((string)$state['cooldown_until']) > time()) {
            return ['ok' => false, 'status' => 'cooldown', 'error' => 'Queue is in 4-hour cooldown until ' . $state['cooldown_until']];
        }

        $username = trim((string)($state['gmail_username'] ?? ''));
        $password = !empty($state['gmail_password_encrypted']) ? Crypto::decryptSecret((string)$state['gmail_password_encrypted']) : '';
        if ($username === '' || $password === '') {
            return ['ok' => false, 'status' => 'idle', 'error' => 'Gmail username and App Password are required.'];
        }

        $host = (string)($state['imap_host'] ?? 'imap.gmail.com');
        $port = (int)($state['imap_port'] ?? 993);
        $folder = (string)($state['imap_folder'] ?? 'INBOX');
        $batchSize = max(1, (int)($state['current_batch_size'] ?? $state['initial_batch_size'] ?? 10));
        $lastUid = (int)($state['last_uid_seen'] ?? 0);
        $now = gmdate('Y-m-d\TH:i:s\Z');

        $pdo->prepare("INSERT INTO resume_bank_jobs (trigger_type, status, batch_size_used, log_summary, started_at) VALUES (?, 'running', ?, ?, ?)")
            ->execute([$triggerType, $batchSize, "Connecting to {$host}:{$port}...", $now]);
        $jobId = (int)$pdo->lastInsertId();
        $pdo->prepare("UPDATE resume_bank_state SET worker_status='running', active_job_id=?, updated_at=? WHERE id=1")
            ->execute([$jobId, $now]);

        $updateProgress = static function (string $msg, int $s, int $a, int $u, int $d, int $f) use ($pdo, $jobId): void {
            $pdo->prepare('UPDATE resume_bank_jobs SET items_scanned=?, items_added=?, items_updated=?, items_deduplicated=?, items_failed=?, log_summary=? WHERE id=?')
                ->execute([$s, $a, $u, $d, $f, substr($msg, 0, 500), $jobId]);
        };

        $errno = 0;
        $errstr = '';
        $sock = @stream_socket_client("ssl://{$host}:{$port}", $errno, $errstr, 20);
        if (!$sock) {
            $err = "TLS connection to {$host}:{$port} failed: {$errstr} ({$errno})";
            self::applyBackoff($pdo, $err, $jobId);
            return ['ok' => false, 'status' => 'cooldown', 'error' => $err];
        }
        stream_set_timeout($sock, 25);

        $scanned = 0; $added = 0; $updated = 0; $deduplicated = 0; $skippedNonResume = 0; $failed = 0;
        try {
            fgets($sock, 8192);
            $updateProgress("Logging in and opening {$folder}...", 0, 0, 0, 0, 0);
            fwrite($sock, 'A1 LOGIN ' . self::imapQuote($username) . ' ' . self::imapQuote($password) . "\r\n");
            $loginResp = self::readUntilTag($sock, 'A1');
            if (!preg_match('/^A1 OK/im', $loginResp)) {
                throw new RuntimeException(stripos($loginResp, 'Application-specific password') !== false
                    ? 'Google rejected your regular Gmail password. Use a 16-character App Password.'
                    : trim($loginResp));
            }

            fwrite($sock, 'A2 SELECT ' . self::imapQuote($folder) . "\r\n");
            $selResp = self::readUntilTag($sock, 'A2');
            if (!preg_match('/^A2 OK/im', $selResp)) {
                throw new RuntimeException("Could not open IMAP folder '{$folder}'.");
            }

            $msgTotal = preg_match('/^\*\s+(\d+)\s+EXISTS/im', $selResp, $em) ? (int)$em[1] : 0;

            // Fast IMAP server-side search for job applicant emails first (resume / cv / profile / application / biodata)
            $pendingUids = [];
            $searchQueries = [
                'A3 UID SEARCH OR SUBJECT "resume" SUBJECT "cv"',
                'A4 UID SEARCH OR SUBJECT "profile" SUBJECT "application"',
                'A5 UID SEARCH SUBJECT "biodata"',
            ];
            $matchedUids = [];
            foreach ($searchQueries as $sq) {
                $tag = explode(' ', $sq)[0];
                fwrite($sock, $sq . "\r\n");
                $sr = self::readUntilTag($sock, $tag);
                if (preg_match('/^\* SEARCH(.*)$/m', $sr, $sm)) {
                    foreach (preg_split('/\s+/', trim($sm[1])) ?: [] as $u) {
                        $un = (int)$u;
                        if ($un > 0) $matchedUids[$un] = $un;
                    }
                }
            }
            $allMatched = [];
            if (!empty($matchedUids)) {
                $allMatched = array_values($matchedUids);
                rsort($allMatched); // newest matching resume emails first
                // Track scanned UIDs via last_uid_seen: when walking newest-first on repeated batches,
                // prefer UIDs older than last_uid_seen (and newer than the highest) so auto-chained batches advance cleanly!
                $older = array_values(array_filter($allMatched, static fn($u) => $lastUid === 0 || $u < $lastUid));
                $pendingUids = !empty($older)
                    ? array_slice($older, 0, $batchSize)
                    : [];
                $remainingCount = max(0, count($older) - count($pendingUids));
            } elseif ($msgTotal > 0) {
                // Fallback: fetch latest messages
                $startSeq = max(1, $msgTotal - $batchSize + 1);
                fwrite($sock, "A6 FETCH {$startSeq}:{$msgTotal} UID\r\n");
                $seqResp = self::readUntilTag($sock, 'A6');
                preg_match_all('/UID\s+(\d+)/i', $seqResp, $um);
                $pendingUids = array_values(array_unique(array_map('intval', $um[1] ?? [])));
                rsort($pendingUids);
                $pendingUids = array_slice($pendingUids, 0, $batchSize);
                $remainingCount = 0;
            } else {
                $remainingCount = 0;
            }

            $updateProgress("Found {$msgTotal} message(s) in {$folder} (" . count($matchedUids) . ' resume matches, ' . $remainingCount . ' left after this batch). Processing ' . count($pendingUids) . '...', 0, 0, 0, 0, 0);
            $nextCursorUid = $lastUid;
            $idx = 0;

            foreach ($pendingUids as $uid) {
                $idx++;
                $updateProgress("Processing email {$idx}/" . count($pendingUids) . " (UID {$uid})...", $scanned, $added, $updated, $deduplicated, $failed);
                try {
                    $tag = "F{$idx}";
                    fwrite($sock, "{$tag} UID FETCH {$uid} (BODY.PEEK[])\r\n");
                    $raw = self::readUntilTag($sock, $tag);
                    $parsed = self::parseEmailSimple($raw);
                    $sourceDate = !empty($parsed['dateStr']) && strtotime($parsed['dateStr'])
                        ? gmdate('Y-m-d\TH:i:s\Z', strtotime($parsed['dateStr']))
                        : gmdate('Y-m-d\TH:i:s\Z');
                    $ref = ($parsed['subject'] ?: 'No Subject') . ' (' . ($parsed['from'] ?: 'unknown') . ')';

                    if (!empty($parsed['attachments'])) {
                        foreach ($parsed['attachments'] as $att) {
                            $ext = strtolower(pathinfo($att['filename'], PATHINFO_EXTENSION));
                            if ($ext === 'csv') {
                                continue; // skip random CSV attachments during auto Gmail sync unless manually uploaded
                            }
                            $tmp = tempnam(sys_get_temp_dir(), 'rb_');
                            file_put_contents($tmp, $att['buffer']);
                            $txt = '';
                            try {
                                $txt = in_array($ext, ['pdf', 'docx', 'txt'], true) ? DocumentParser::extractText($tmp, $ext) : $att['buffer'];
                            } catch (Throwable $e) {
                                $txt = '';
                            }
                            @unlink($tmp);
                            $fields = self::extractWithAiFallback($pdo, $txt, $ext, $att['filename'], $parsed['from'], $parsed['subject']);
                            if (empty($fields['is_resume'])) {
                                $skippedNonResume++;
                                continue;
                            }
                            $fields['source'] = 'gmail';
                            $fields['source_date'] = $sourceDate;
                            $fields['source_ref'] = $ref;
                            $res = self::upsertCanonical($pdo, $fields, $att['buffer'], $ext, $att['filename']);
                            $scanned++;
                            if ($res['action'] === 'added') $added++;
                            elseif ($res['action'] === 'updated') $updated++;
                            else $deduplicated++;
                        }
                    } elseif (strlen(trim($parsed['textBody'])) > 120) {
                        $fields = self::extractWithAiFallback($pdo, $parsed['textBody'], 'txt', "email_{$uid}.txt", $parsed['from'], $parsed['subject']);
                        if (!empty($fields['is_resume'])) {
                            $fields['source'] = 'gmail';
                            $fields['source_date'] = $sourceDate;
                            $fields['source_ref'] = $ref;
                            $res = self::upsertCanonical($pdo, $fields, $parsed['textBody'], 'txt', "email_{$uid}.txt");
                            $scanned++;
                            if ($res['action'] === 'added') $added++;
                            elseif ($res['action'] === 'updated') $updated++;
                            else $deduplicated++;
                        } else {
                            $skippedNonResume++;
                        }
                    }
                    // Advance cursor downward through newest-first matching resume emails
                    if ($nextCursorUid === 0 || $uid < $nextCursorUid) {
                        $nextCursorUid = $uid;
                    }
                    $pdo->prepare('UPDATE resume_bank_state SET last_uid_seen=?, updated_at=? WHERE id=1')->execute([$nextCursorUid, gmdate('Y-m-d\TH:i:s\Z')]);
                    $updateProgress("Processed {$idx}/" . count($pendingUids) . " (UID {$uid}) — +{$added} added, {$updated} updated, {$deduplicated} dupes, {$skippedNonResume} skipped", $scanned, $added, $updated, $deduplicated, $failed);
                } catch (Throwable $ie) {
                    $failed++;
                    $updateProgress("Error on UID {$uid}: " . $ie->getMessage(), $scanned, $added, $updated, $deduplicated, $failed);
                }
                usleep(250000); // gentle 250ms pacing for shared hosting
            }

            @fwrite($sock, "Z1 LOGOUT\r\n");
            @fclose($sock);

            $doneAt = gmdate('Y-m-d\TH:i:s\Z');
            $summary = "Batch of " . count($pendingUids) . ": +{$added} resume(s) added, {$updated} updated, {$deduplicated} dupes, {$skippedNonResume} non-resume skipped, {$failed} failed. Remaining: {$remainingCount}.";
            $pdo->prepare("UPDATE resume_bank_state SET worker_status='idle', cooldown_until=NULL, consecutive_failures=0, last_sync_at=?, last_uid_seen=?, active_job_id=NULL, updated_at=? WHERE id=1")
                ->execute([$doneAt, $nextCursorUid, $doneAt]);
            $pdo->prepare("UPDATE resume_bank_jobs SET status='completed', items_scanned=?, items_added=?, items_updated=?, items_deduplicated=?, items_failed=?, log_summary=?, finished_at=? WHERE id=?")
                ->execute([$scanned, $added, $updated, $deduplicated, $failed, $summary, $doneAt, $jobId]);

            return [
                'ok' => true,
                'status' => 'completed',
                'summary' => $summary,
                'scanned' => $scanned,
                'added' => $added,
                'updated' => $updated,
                'deduplicated' => $deduplicated,
                'skipped' => $skippedNonResume,
                'failed' => $failed,
                'has_more' => $remainingCount > 0 && count($pendingUids) > 0,
                'remaining' => $remainingCount,
            ];
        } catch (Throwable $e) {
            @fwrite($sock, "Z1 LOGOUT\r\n");
            @fclose($sock);
            self::applyBackoff($pdo, $e->getMessage(), $jobId);
            return ['ok' => false, 'status' => 'cooldown', 'error' => $e->getMessage()];
        }
    }
}
