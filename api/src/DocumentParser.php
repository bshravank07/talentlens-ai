<?php
declare(strict_types=1);

namespace TalentLens;

use ZipArchive;

final class DocumentParser
{
    public static function extractText(string $filePath, string $extension): string
    {
        $ext = strtolower(ltrim($extension, '.'));
        if (!is_file($filePath) || !is_readable($filePath)) {
            throw new \RuntimeException('Uploaded file could not be read.');
        }

        return match ($ext) {
            'txt', 'md', 'csv' => self::extractTxt($filePath),
            'docx' => self::extractDocx($filePath),
            'pdf' => self::extractPdf($filePath),
            default => throw new \RuntimeException("Unsupported file format: .{$ext}. Please upload PDF, DOCX, or TXT."),
        };
    }

    private static function extractTxt(string $filePath): string
    {
        $content = file_get_contents($filePath);
        if ($content === false) {
            throw new \RuntimeException('Failed to read TXT file.');
        }
        $content = preg_replace('/^\xEF\xBB\xBF/', '', $content);
        return self::normalizeWhitespace($content);
    }

    private static function extractDocx(string $filePath): string
    {
        $zip = new ZipArchive();
        if ($zip->open($filePath) !== true) {
            throw new \RuntimeException('Invalid or corrupted DOCX archive.');
        }

        $chunks = [];
        // Read headers first (often hold candidate name & contact info)
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $name = $zip->getNameIndex($i);
            if (is_string($name) && preg_match('#^word/header\d*\.xml$#i', $name)) {
                $xml = $zip->getFromIndex($i);
                if (is_string($xml)) {
                    $chunks[] = self::docxXmlToText($xml);
                }
            }
        }

        $docXml = $zip->getFromName('word/document.xml');
        if ($docXml === false) {
            $zip->close();
            throw new \RuntimeException('DOCX file is missing word/document.xml.');
        }
        $chunks[] = self::docxXmlToText($docXml);

        // Also inspect hyperlinks in relationships for LinkedIn / mailto URLs
        $relsXml = $zip->getFromName('word/_rels/document.xml.rels');
        if (is_string($relsXml)) {
            if (preg_match_all('/Target="(https?:\/\/[^"]*linkedin\.com[^"]*|mailto:[^"]+)"/i', $relsXml, $matches)) {
                $links = array_unique($matches[1]);
                if (!empty($links)) {
                    $chunks[] = "Links:\n" . implode("\n", $links);
                }
            }
        }

        for ($i = 0; $i < $zip->numFiles; $i++) {
            $name = $zip->getNameIndex($i);
            if (is_string($name) && preg_match('#^word/footer\d*\.xml$#i', $name)) {
                $xml = $zip->getFromIndex($i);
                if (is_string($xml)) {
                    $chunks[] = self::docxXmlToText($xml);
                }
            }
        }

        $zip->close();
        return self::normalizeWhitespace(implode("\n", array_filter($chunks)));
    }

    private static function docxXmlToText(string $xml): string
    {
        $xml = preg_replace('/<w:tab\b[^>]*\/>/i', "\t", $xml);
        $xml = preg_replace('/<w:br\b[^>]*\/>/i', "\n", $xml);
        $xml = preg_replace('/<\/w:p>/i', "\n", $xml);
        $xml = preg_replace('/<\/w:tc>/i', " | ", $xml);
        $xml = preg_replace('/<\/w:tr>/i', "\n", $xml);
        $text = strip_tags($xml);
        return html_entity_decode($text, ENT_QUOTES | ENT_XML1, 'UTF-8');
    }

    /**
     * Pure-PHP PDF text extractor (supports FlateDecode streams, BT/ET, Tj/TJ, hex & literal strings).
     */
    private static function extractPdf(string $filePath): string
    {
        $raw = file_get_contents($filePath);
        if ($raw === false || strlen($raw) < 8) {
            throw new \RuntimeException('Failed to read PDF file.');
        }

        $streams = [];
        if (preg_match_all('/stream\r?\n(.*?)\r?\nendstream/s', $raw, $matches)) {
            foreach ($matches[1] as $streamData) {
                $decoded = @gzuncompress($streamData);
                if ($decoded === false) {
                    $decoded = @gzinflate($streamData);
                }
                if ($decoded === false && strlen($streamData) > 2) {
                    $decoded = @gzinflate(substr($streamData, 2));
                }
                $streams[] = $decoded !== false ? $decoded : $streamData;
            }
        }

        $textParts = [];
        foreach ($streams as $content) {
            if (!str_contains($content, 'BT') || !str_contains($content, 'ET')) {
                continue;
            }
            if (preg_match_all('/BT(.*?)ET/s', $content, $btBlocks)) {
                foreach ($btBlocks[1] as $block) {
                    $line = '';
                    // Match TJ arrays: [(abc) -20 (def)] TJ
                    if (preg_match_all('/\[(.*?)\]\s*TJ|\(([^()]*(?:\\\\.[^()]*)*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj/s', $block, $ops, PREG_SET_ORDER)) {
                        foreach ($ops as $op) {
                            if (!empty($op[1])) {
                                if (preg_match_all('/\(([^()]*(?:\\\\.[^()]*)*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/', $op[1], $items, PREG_SET_ORDER)) {
                                    foreach ($items as $item) {
                                        if (isset($item[1]) && $item[1] !== '') {
                                            $line .= self::unescapePdfString($item[1]);
                                        } elseif (isset($item[2]) && $item[2] !== '') {
                                            $line .= self::decodePdfHex($item[2]);
                                        } elseif (isset($item[3]) && (float)$item[3] < -140) {
                                            $line .= ' ';
                                        }
                                    }
                                }
                            } elseif (isset($op[2]) && $op[2] !== '') {
                                $line .= self::unescapePdfString($op[2]);
                            } elseif (isset($op[3]) && $op[3] !== '') {
                                $line .= self::decodePdfHex($op[3]);
                            }
                        }
                    }
                    $line = trim($line);
                    if ($line !== '') {
                        $textParts[] = $line;
                    }
                }
            }
        }

        // Also grab URI annotations (e.g., LinkedIn links in PDF)
        if (preg_match_all('/\/URI\s*\(([^)]+)\)/', $raw, $uris)) {
            foreach (array_unique($uris[1]) as $uri) {
                $cleanUri = self::unescapePdfString($uri);
                if (stripos($cleanUri, 'linkedin.com') !== false || stripos($cleanUri, 'mailto:') !== false) {
                    $textParts[] = $cleanUri;
                }
            }
        }

        $extracted = self::normalizeWhitespace(implode("\n", $textParts));
        if (strlen(trim($extracted)) < 25) {
            // Fallback: try system pdftotext if available on cPanel host
            if (function_exists('shell_exec')) {
                $which = trim((string)@shell_exec('command -v pdftotext 2>/dev/null'));
                if ($which !== '') {
                    $cmd = escapeshellcmd($which) . ' ' . escapeshellarg($filePath) . ' - 2>/dev/null';
                    $out = (string)@shell_exec($cmd);
                    if (strlen(trim($out)) >= 25) {
                        return self::normalizeWhitespace($out);
                    }
                }
            }
            if (strlen(trim($extracted)) < 10) {
                throw new \RuntimeException('Could not extract readable text from this PDF (it may be a scanned image PDF). Please upload a text-based PDF, DOCX, or TXT file.');
            }
        }
        return $extracted;
    }

    private static function unescapePdfString(string $s): string
    {
        $s = preg_replace_callback('/\\\\([0-7]{1,3})/', static fn($m) => chr(octdec($m[1])), $s);
        $s = str_replace(['\\n', '\\r', '\\t', '\\(', '\\)', '\\\\'], ["\n", "\r", "\t", '(', ')', '\\'], $s);
        return $s;
    }

    private static function decodePdfHex(string $hex): string
    {
        $hex = preg_replace('/\s+/', '', $hex);
        if (strlen($hex) % 2 !== 0) {
            $hex .= '0';
        }
        $bin = @hex2bin($hex);
        if ($bin === false) {
            return '';
        }
        // Detect UTF-16BE BOM or null-interleaved ASCII
        if (str_starts_with($bin, "\xFE\xFF")) {
            return mb_convert_encoding(substr($bin, 2), 'UTF-8', 'UTF-16BE');
        }
        if (strlen($bin) >= 4 && $bin[0] === "\x00") {
            return mb_convert_encoding($bin, 'UTF-8', 'UTF-16BE');
        }
        return preg_replace('/[^\x20-\x7E\r\n\t]/', '', $bin);
    }

    public static function normalizeWhitespace(string $text): string
    {
        $text = str_replace(["\r\n", "\r"], "\n", $text);
        $text = preg_replace('/[ \t]+/', ' ', $text);
        $text = preg_replace('/\n{3,}/', "\n\n", $text);
        return trim($text);
    }
}
