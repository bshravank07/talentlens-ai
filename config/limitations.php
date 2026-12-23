<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;

/**
 * Single source of truth for TalentLens AI upload, parsing, hosting, and AI limits (PHP runtime).
 * Defaults are tuned for ResellerClub cPanel shared hosting (60-180s Apache/PHP-FPM timeouts).
 */
final class Limitations
{
    public static function get(?PDO $pdo = null): array
    {
        $maxScreeningBatch = max(1, min(50, (int)Config::get('MAX_SCREENING_BATCH_SIZE', '10')));
        $maxEditBatch = max(1, min(50, (int)Config::get('MAX_EDIT_BATCH_SIZE', '10')));
        $maxFileMb = max(1, min(25, (int)Config::get('MAX_FILE_SIZE_MB', '10')));
        $maxTotalMb = max(5, min(64, (int)Config::get('MAX_TOTAL_UPLOAD_MB', '50')));

        // Optional Admin DB overrides from app_settings
        if ($pdo !== null) {
            try {
                $stmt = $pdo->query("SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('max_screening_batch_size','max_edit_batch_size','max_file_size_mb','max_total_upload_mb')");
                foreach ($stmt->fetchAll() as $row) {
                    $v = (int)$row['setting_value'];
                    if ($v <= 0) continue;
                    if ($row['setting_key'] === 'max_screening_batch_size') $maxScreeningBatch = max(1, min(50, $v));
                    if ($row['setting_key'] === 'max_edit_batch_size') $maxEditBatch = max(1, min(50, $v));
                    if ($row['setting_key'] === 'max_file_size_mb') $maxFileMb = max(1, min(25, $v));
                    if ($row['setting_key'] === 'max_total_upload_mb') $maxTotalMb = max(5, min(64, $v));
                }
            } catch (\Throwable $e) {
                // Table may not exist yet during early bootstrap; safely fall back to defaults/env.
            }
        }

        return [
            'allowed_extensions' => ['pdf', 'docx', 'txt'],
            'allowed_dot_extensions' => ['.pdf', '.docx', '.txt'],
            'blocked_legacy_extensions' => ['doc'],
            'recommended_batch_min' => 5,
            'recommended_batch_max' => min(10, $maxScreeningBatch),
            'max_screening_batch_size' => $maxScreeningBatch,
            'max_edit_batch_size' => $maxEditBatch,
            'max_file_size_mb' => $maxFileMb,
            'max_file_size_bytes' => $maxFileMb * 1024 * 1024,
            'max_total_upload_mb' => $maxTotalMb,
            'max_total_upload_bytes' => $maxTotalMb * 1024 * 1024,
            'truncation' => [
                'jd_parse_chars' => 18000,
                'eval_jd_chars' => 10000,
                'eval_resume_chars' => 16000,
            ],
            'hosting_guidance' => [
                'sqlite_concurrent_recruiters' => '20–30',
                'php_timeout_window_sec' => '60–180s',
                'db_backup_note' => 'Back up storage/database/talentlens.sqlite and storage/ regularly; prefer placing DB_PATH outside public_html.',
                'storage_cleanup_note' => 'Uploaded JDs, resumes, and edited downloads are retained in storage/ until manually deleted.',
            ],
        ];
    }

    /**
     * Validate file extension and binary magic bytes (catches legacy OLE2 .doc renamed to .docx or renamed images).
     */
    public static function validateUploadedFile(string $filename, string $tmpPath, int $sizeBytes, array $limits): ?array
    {
        $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
        if ($ext === 'doc') {
            return [
                'status' => 400,
                'code' => 'UNSUPPORTED_FORMAT',
                'message' => "Legacy binary .doc file detected (\"{$filename}\"). Legacy Word 97–2003 .doc files are blocked. Please re-save as .docx, .pdf, or .txt and try again.",
            ];
        }
        if (!in_array($ext, $limits['allowed_extensions'], true)) {
            $allowed = implode(', ', $limits['allowed_dot_extensions']);
            return [
                'status' => 400,
                'code' => 'UNSUPPORTED_FORMAT',
                'message' => "Unsupported file format for \"{$filename}\". Allowed formats are {$allowed} only (legacy .doc is blocked).",
            ];
        }
        if ($sizeBytes <= 0) {
            return [
                'status' => 400,
                'code' => 'EMPTY_OR_CORRUPT_FILE',
                'message' => "File \"{$filename}\" is empty (0 bytes). Please upload a valid non-empty document.",
            ];
        }
        if ($sizeBytes > $limits['max_file_size_bytes']) {
            $actualMb = round($sizeBytes / (1024 * 1024), 2);
            return [
                'status' => 413,
                'code' => 'FILE_TOO_LARGE',
                'message' => "File \"{$filename}\" is {$actualMb} MB, exceeding the maximum allowed per-file limit of {$limits['max_file_size_mb']} MB.",
            ];
        }

        // Magic byte inspection
        $fh = @fopen($tmpPath, 'rb');
        if ($fh !== false) {
            $head = fread($fh, 8) ?: '';
            fclose($fh);
            if (str_starts_with($head, "\xD0\xCF\x11\xE0")) {
                return [
                    'status' => 400,
                    'code' => 'UNSUPPORTED_FORMAT',
                    'message' => "\"{$filename}\" is a legacy binary Word (.doc / OLE2) file. Please convert it to modern .docx or text-based .pdf before uploading.",
                ];
            }
            if ($ext === 'pdf' && !str_starts_with($head, '%PDF')) {
                return [
                    'status' => 400,
                    'code' => 'UNSUPPORTED_FORMAT',
                    'message' => "\"{$filename}\" does not have a valid PDF header (%PDF). Please upload a valid text-based PDF, DOCX, or TXT file.",
                ];
            }
            if ($ext === 'docx' && !str_starts_with($head, "PK")) {
                return [
                    'status' => 400,
                    'code' => 'UNSUPPORTED_FORMAT',
                    'message' => "\"{$filename}\" is not a valid DOCX (ZIP/OOXML) archive. Please re-save as .docx or upload a .pdf / .txt file.",
                ];
            }
        }
        return null;
    }
}
