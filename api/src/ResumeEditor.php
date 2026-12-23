<?php
declare(strict_types=1);

namespace TalentLens;

use ZipArchive;

/**
 * Batch Resume Editor:
 * - Selective PII redaction: ONLY last name (keeps first/given name), phone, email, LinkedIn URL/details.
 *   Preserves work history, education, projects, and skills.
 * - Optional Visual IT Solutions Pvt Ltd logo stamping into exported DOCX or PDF header.
 */
final class ResumeEditor
{
    public static function processFile(
        string $sourcePath,
        string $originalFilename,
        string $ext,
        bool $removePersonalDetails,
        bool $addCompanyLogo
    ): array {
        $ext = strtolower(ltrim($ext, '.'));
        $sourcePdfBinary = ($ext === 'pdf' && ($removePersonalDetails || $addCompanyLogo)) ? @file_get_contents($sourcePath) : false;
        try {
            $rawText = DocumentParser::extractText($sourcePath, $ext);
        } catch (\Throwable $e) {
            if ($ext === 'pdf' && !$removePersonalDetails && $addCompanyLogo && is_string($sourcePdfBinary)) {
                $rawText = '';
            } else {
                throw $e;
            }
        }
        $nameSourceText = $rawText;
        if ($ext === 'pdf' && $removePersonalDetails && is_string($sourcePdfBinary)) {
            $cmapText = self::extractPdfTextWithCMap($sourcePdfBinary);
            if ($cmapText !== '') {
                $nameSourceText = $cmapText;
            }
        }
        $nameInfo = self::detectCandidateName($nameSourceText, $originalFilename);

        $redactionStats = [
            'last_name_redacted' => false,
            'emails_redacted' => 0,
            'phones_redacted' => 0,
            'linkedin_redacted' => 0,
            'first_name_preserved' => $nameInfo['first_name'],
        ];

        $outDir = Config::rootPath('storage/edited');
        if (!is_dir($outDir)) {
            mkdir($outDir, 0750, true);
        }

        $logoPngPath = Config::rootPath('assets/images/visual-it-logo.png');
        $baseStem = pathinfo($originalFilename, PATHINFO_FILENAME);
        if ($removePersonalDetails && $nameInfo['last_name'] !== '') {
            // Also strip candidate surname from output filename to protect blind submission
            $baseStem = preg_replace('/[\s._-]*' . preg_quote($nameInfo['last_name'], '/') . '/iu', '', $baseStem);
            $baseStem = trim((string)$baseStem, " _-.");
            if ($baseStem === '') {
                $baseStem = $nameInfo['first_name'] !== '' ? $nameInfo['first_name'] . '_Resume' : 'Candidate_Resume';
            }
        }
        $safeStem = preg_replace('/[^A-Za-z0-9_\-]+/', '_', $baseStem) ?: 'Resume';
        $suffix = ($removePersonalDetails ? '_redacted' : '') . ($addCompanyLogo ? '_VITS' : '');
        if ($suffix === '') {
            $suffix = '_processed';
        }

        $uniqueId = bin2hex(random_bytes(5));

        if ($ext === 'docx') {
            $outExt = 'docx';
            $outputFilename = "{$safeStem}{$suffix}.docx";
            $storedFilename = "{$uniqueId}_{$outputFilename}";
            $destPath = $outDir . DIRECTORY_SEPARATOR . $storedFilename;
            copy($sourcePath, $destPath);

            if ($removePersonalDetails) {
                $redactionStats = self::redactDocx($destPath, $nameInfo, $redactionStats);
            }
            if ($addCompanyLogo && is_file($logoPngPath)) {
                self::stampLogoIntoDocx($destPath, $logoPngPath);
            }
        } elseif ($ext === 'pdf' && ($removePersonalDetails || $addCompanyLogo)) {
            $outExt = 'pdf';
            $outputFilename = "{$safeStem}{$suffix}.pdf";
            $storedFilename = "{$uniqueId}_{$outputFilename}";
            $destPath = $outDir . DIRECTORY_SEPARATOR . $storedFilename;

            // Preserve exact original PDF resume pages (template, layout, fonts, geometry) via incremental update
            $inPlacePdf = is_string($sourcePdfBinary)
                ? self::redactPdfInPlace(
                    $sourcePdfBinary,
                    $nameInfo,
                    $redactionStats,
                    $addCompanyLogo ? $logoPngPath : null,
                    $removePersonalDetails
                )
                : null;
            if ($inPlacePdf !== null) {
                file_put_contents($destPath, $inPlacePdf);
            } else {
                // Fallback only if PDF is encrypted or uses unsupported stream filters
                $norm = str_replace(["\r\n", "\r"], "\n", $nameSourceText);
                $spans = $removePersonalDetails ? self::findPersonalDetailSpans($norm, $nameInfo, $redactionStats) : [];
                $pdfBinary = PdfGenerator::generate(
                    $norm,
                    $addCompanyLogo ? $logoPngPath : null,
                    $removePersonalDetails ? 'Candidate Profile (Blinded)' : 'Candidate Profile',
                    $spans
                );
                file_put_contents($destPath, $pdfBinary);
            }
        } elseif ($ext === 'pdf' || $addCompanyLogo) {
            $outExt = 'pdf';
            $outputFilename = "{$safeStem}{$suffix}.pdf";
            $storedFilename = "{$uniqueId}_{$outputFilename}";
            $destPath = $outDir . DIRECTORY_SEPARATOR . $storedFilename;
            $headerNote = $removePersonalDetails ? 'Candidate Profile (Blinded)' : 'Candidate Profile';
            $norm = str_replace(["\r\n", "\r"], "\n", $rawText);
            $spans = $removePersonalDetails
                ? self::findPersonalDetailSpans($norm, $nameInfo, $redactionStats)
                : [];
            $pdfBinary = PdfGenerator::generate(
                $norm,
                $addCompanyLogo ? $logoPngPath : null,
                $headerNote,
                $spans
            );
            file_put_contents($destPath, $pdfBinary);
        } else {
            $outExt = 'txt';
            $outputFilename = "{$safeStem}{$suffix}.txt";
            $storedFilename = "{$uniqueId}_{$outputFilename}";
            $destPath = $outDir . DIRECTORY_SEPARATOR . $storedFilename;
            $processedText = $removePersonalDetails
                ? self::redactText($rawText, $nameInfo, $redactionStats)
                : $rawText;
            file_put_contents($destPath, $processedText);
        }

        return [
            'output_filename' => $outputFilename,
            'stored_path' => 'storage/edited/' . $storedFilename,
            'output_ext' => $outExt,
            'file_size_bytes' => is_file($destPath) ? (int)filesize($destPath) : 0,
            'detected_first_name' => $nameInfo['first_name'],
            'redaction_summary' => $redactionStats,
        ];
    }

    /**
     * Detect candidate's first name and last name(s) cleanly from the resume header or filename.
     * Preserves first/given name; marks only surname/last name for redaction.
     */
    public static function detectCandidateName(string $text, string $filename = ''): array
    {
        $stopWords = [
            'resume', 'curriculum', 'vitae', 'cv', 'profile', 'summary', 'experience',
            'objective', 'skills', 'contact', 'email', 'phone', 'mobile', 'address',
            'linkedin', 'github', 'portfolio', 'engineer', 'developer', 'manager',
            'consultant', 'architect', 'analyst', 'lead', 'senior', 'junior', 'staff',
            'software', 'data', 'cloud', 'full', 'stack', 'hyderabad', 'bangalore',
            'bengaluru', 'chennai', 'mumbai', 'pune', 'india', 'usa', 'professional'
        ];

        $lines = array_slice(preg_split('/\R/', trim($text)) ?: [], 0, 12);
        foreach ($lines as $rawLine) {
            $line = trim((string)preg_replace('/^(name|candidate|applicant)\s*[:\-]\s*/i', '', trim($rawLine)));
            // Strip inline contact pieces if header puts "John Doe | john@email.com | +91..."
            $line = trim(explode('|', $line)[0]);
            $line = trim(explode('•', $line)[0]);
            // Strip trailing inline phone/email/URL on the same header line (e.g. "JOHN DOE   +91 9876543210")
            $line = trim((string)preg_replace('/\s+(?:\+?\d[\d\s.\-()]{8,}|[A-Za-z0-9._%+\-]+@[^\s]+|https?:\/\/[^\s]+|www\.[^\s]+).*$/i', '', $line));
            if ($line === '' || strlen($line) > 55) {
                continue;
            }
            if (preg_match('/@|http|www\.|\d{3,}/i', $line)) {
                continue;
            }
            // Remove honorific prefix
            $line = trim((string)preg_replace('/^(Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Prof\.?)\s+/i', '', $line));
            $tokens = preg_split('/\s+/', $line) ?: [];
            if (count($tokens) < 2 || count($tokens) > 4) {
                continue;
            }
            $valid = true;
            foreach ($tokens as $tok) {
                $clean = (string)preg_replace('/[^A-Za-z\'-]/', '', $tok);
                if ($clean === '' || strlen($clean) > 22) {
                    $valid = false;
                    break;
                }
                if (in_array(strtolower($clean), $stopWords, true)) {
                    $valid = false;
                    break;
                }
            }
            if ($valid) {
                $firstName = $tokens[0];
                $lastName = $tokens[count($tokens) - 1];
                return [
                    'full_name' => implode(' ', $tokens),
                    'first_name' => $firstName,
                    'last_name' => $lastName,
                    'middle_names' => count($tokens) > 2 ? array_slice($tokens, 1, -1) : [],
                ];
            }
        }

        // Fallback: try filename like "John_Doe_Resume.docx"
        $stem = pathinfo($filename, PATHINFO_FILENAME);
        $parts = array_values(array_filter(preg_split('/[\s_\-]+/', $stem) ?: [], static function ($p) use ($stopWords) {
            return preg_match('/^[A-Za-z]{2,20}$/', $p) && !in_array(strtolower($p), $stopWords, true);
        }));
        if (count($parts) >= 2) {
            return [
                'full_name' => $parts[0] . ' ' . $parts[1],
                'first_name' => $parts[0],
                'last_name' => $parts[1],
                'middle_names' => [],
            ];
        }

        return ['full_name' => '', 'first_name' => '', 'last_name' => '', 'middle_names' => []];
    }

    /**
     * Locate exact UTF-8 byte spans for qualified personal details without mutating text or layout.
     * Matches existing repo definitions: LinkedIn URLs/handles, email addresses, phone numbers, and last name only (preserving first name).
     *
     * @return array<int, array{start:int, end:int, type:string}>
     */
    public static function findPersonalDetailSpans(string $text, array $nameInfo, ?array &$stats = null): array
    {
        if ($text === '') {
            return [];
        }
        $spans = [];
        $overlaps = static function (int $start, int $end) use (&$spans): bool {
            foreach ($spans as $s) {
                if ($start < $s['end'] && $end > $s['start']) {
                    return true;
                }
            }
            return false;
        };
        $addSpan = static function (int $start, int $end, string $type) use (&$spans, &$stats, $overlaps): void {
            if ($end <= $start || $overlaps($start, $end)) {
                return;
            }
            $spans[] = ['start' => $start, 'end' => $end, 'type' => $type];
            if ($stats !== null) {
                if ($type === 'linkedin') {
                    $stats['linkedin_redacted']++;
                } elseif ($type === 'email') {
                    $stats['emails_redacted']++;
                } elseif ($type === 'phone') {
                    $stats['phones_redacted']++;
                } elseif ($type === 'last_name') {
                    $stats['last_name_redacted'] = true;
                }
            }
        };

        // 1. LinkedIn URLs & handles
        $linkedinPatterns = [
            '/https?:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\/[^\s\)\],;<>"]*/i',
            '/\b(?:www\.)?linkedin\.com\/(?:in|pub|profile)\/[^\s\)\],;<>"]*/i',
            '/\blinkedin\s*[:\-]\s*[^\s|,;\n]+/i',
        ];
        foreach ($linkedinPatterns as $pat) {
            if (preg_match_all($pat, $text, $matches, PREG_OFFSET_CAPTURE)) {
                foreach ($matches[0] as [$mStr, $mOff]) {
                    $addSpan((int)$mOff, (int)$mOff + strlen($mStr), 'linkedin');
                }
            }
        }

        // 2. Email addresses
        if (preg_match_all('/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/', $text, $matches, PREG_OFFSET_CAPTURE)) {
            foreach ($matches[0] as [$mStr, $mOff]) {
                $addSpan((int)$mOff, (int)$mOff + strlen($mStr), 'email');
            }
        }

        // 3. Phone numbers (10-15 digits; supports Indian 5+5, 10-digit, US & international formats without damaging years)
        $phonePattern = '/(?<![A-Za-z0-9])(?:\+?\d{1,3}[\s.\-]?)?(?:\(?\d{2,5}\)?[\s.\-]?){1,4}\d{3,10}(?![A-Za-z0-9])/';
        if (preg_match_all($phonePattern, $text, $matches, PREG_OFFSET_CAPTURE)) {
            foreach ($matches[0] as [$mStr, $mOff]) {
                $digits = (string)preg_replace('/\D/', '', $mStr);
                $len = strlen($digits);
                if ($len < 10 || $len > 15) {
                    continue;
                }
                $addSpan((int)$mOff, (int)$mOff + strlen($mStr), 'phone');
            }
        }

        // 4. ONLY Last Name (keep first/given name intact!)
        $lastName = trim((string)($nameInfo['last_name'] ?? ''));
        $firstName = trim((string)($nameInfo['first_name'] ?? ''));
        if ($lastName !== '' && strlen($lastName) >= 2 && strcasecmp($lastName, $firstName) !== 0) {
            $escapedLast = preg_quote($lastName, '/');
            if (preg_match_all('/\b' . $escapedLast . '\b/iu', $text, $matches, PREG_OFFSET_CAPTURE)) {
                foreach ($matches[0] as [$mStr, $mOff]) {
                    $addSpan((int)$mOff, (int)$mOff + strlen($mStr), 'last_name');
                }
            }
        }

        usort($spans, static fn($a, $b) => $a['start'] <=> $b['start']);
        return $spans;
    }

    /**
     * Layout-preserving plain-text redaction (plain TXT has no color styling, so mask with equal-length spaces to preserve geometry/line breaks).
     */
    public static function redactText(string $text, array $nameInfo, array &$stats): string
    {
        $spans = self::findPersonalDetailSpans($text, $nameInfo, $stats);
        if (empty($spans)) {
            return $text;
        }
        $out = '';
        $cursor = 0;
        $totalLen = strlen($text);
        foreach ($spans as $sp) {
            if ($sp['start'] > $cursor) {
                $out .= substr($text, $cursor, $sp['start'] - $cursor);
            }
            $slice = substr($text, $sp['start'], $sp['end'] - $sp['start']);
            $masked = preg_replace('/[^\r\n\t]/u', ' ', $slice);
            $out .= $masked !== null ? $masked : str_repeat(' ', strlen($slice));
            $cursor = $sp['end'];
        }
        if ($cursor < $totalLen) {
            $out .= substr($text, $cursor);
        }
        return $out;
    }

    // =========================================================================
    // DOCX IN-PLACE BACKGROUND-COLOR-MATCHED INVISIBLE REDACTION
    // =========================================================================

    private const WORD_HIGHLIGHT_HEX = [
        'yellow' => 'FFFF00', 'green' => '00FF00', 'cyan' => '00FFFF', 'magenta' => 'FF00FF',
        'blue' => '0000FF', 'red' => 'FF0000', 'darkblue' => '000080', 'darkcyan' => '008080',
        'darkgreen' => '008000', 'darkmagenta' => '800080', 'darkred' => '800000', 'darkyellow' => '808000',
        'darkgray' => '808080', 'lightgray' => 'C0C0C0', 'black' => '000000', 'white' => 'FFFFFF',
    ];

    private const VML_NAMED_HEX = [
        'white' => 'FFFFFF', 'black' => '000000', 'red' => 'FF0000', 'green' => '008000', 'blue' => '0000FF',
        'yellow' => 'FFFF00', 'cyan' => '00FFFF', 'magenta' => 'FF00FF', 'gray' => '808080', 'grey' => '808080',
        'silver' => 'C0C0C0', 'navy' => '000080', 'teal' => '008080', 'maroon' => '800000', 'purple' => '800080',
        'olive' => '808000', 'aqua' => '00FFFF', 'fuchsia' => 'FF00FF', 'lime' => '00FF00',
    ];

    private static function normalizeHex6(?string $val): ?string
    {
        if ($val === null) {
            return null;
        }
        $clean = strtoupper(ltrim(trim($val), '#'));
        if (preg_match('/^[0-9A-F]{6}$/', $clean)) {
            return $clean;
        }
        if (preg_match('/^[0-9A-F]{3}$/', $clean)) {
            return $clean[0] . $clean[0] . $clean[1] . $clean[1] . $clean[2] . $clean[2];
        }
        return null;
    }

    private static function applyTintShadeHex(string $hex6, ?string $tintHex, ?string $shadeHex): string
    {
        $r = hexdec(substr($hex6, 0, 2));
        $g = hexdec(substr($hex6, 2, 2));
        $b = hexdec(substr($hex6, 4, 2));
        if ($tintHex !== null && preg_match('/^[0-9A-Fa-f]{2}$/', $tintHex)) {
            $t = hexdec($tintHex) / 255.0;
            $r = (int)round($r * $t + 255 * (1.0 - $t));
            $g = (int)round($g * $t + 255 * (1.0 - $t));
            $b = (int)round($b * $t + 255 * (1.0 - $t));
        }
        if ($shadeHex !== null && preg_match('/^[0-9A-Fa-f]{2}$/', $shadeHex)) {
            $s = hexdec($shadeHex) / 255.0;
            $r = (int)round($r * $s);
            $g = (int)round($g * $s);
            $b = (int)round($b * $s);
        }
        return sprintf('%02X%02X%02X', max(0, min(255, (int)$r)), max(0, min(255, (int)$g)), max(0, min(255, (int)$b)));
    }

    private static function blendHex(string $fgHex, string $bgHex, float $alpha): string
    {
        $fr = hexdec(substr($fgHex, 0, 2)); $fg = hexdec(substr($fgHex, 2, 2)); $fb = hexdec(substr($fgHex, 4, 2));
        $br = hexdec(substr($bgHex, 0, 2)); $bg = hexdec(substr($bgHex, 2, 2)); $bb = hexdec(substr($bgHex, 4, 2));
        return sprintf(
            '%02X%02X%02X',
            (int)round($fr * $alpha + $br * (1.0 - $alpha)),
            (int)round($fg * $alpha + $bg * (1.0 - $alpha)),
            (int)round($fb * $alpha + $bb * (1.0 - $alpha))
        );
    }

    private static function getXmlAttr(string $tag, string $attrName): ?string
    {
        if (preg_match('/\b' . preg_quote($attrName, '/') . '\s*=\s*"([^"]*)"/i', $tag, $m)) {
            return $m[1];
        }
        return null;
    }

    private static function parseDocxThemeColors(ZipArchive $zip): array
    {
        $colors = [
            'dk1' => '000000', 'lt1' => 'FFFFFF', 'dk2' => '44546A', 'lt2' => 'E7E6E6',
            'accent1' => '4472C4', 'accent2' => 'ED7D31', 'accent3' => 'A5A5A5', 'accent4' => 'FFC000',
            'accent5' => '5B9BD5', 'accent6' => '70AD47', 'hlink' => '0563C1', 'folHlink' => '954F72',
        ];
        $themeXml = $zip->getFromName('word/theme/theme1.xml');
        if (is_string($themeXml) && preg_match('/<a:clrScheme\b[^>]*>(.*?)<\/a:clrScheme>/is', $themeXml, $cm)) {
            $inner = $cm[1];
            foreach (array_keys($colors) as $slot) {
                if (preg_match('/<a:' . preg_quote($slot, '/') . '\b[^>]*>(.*?)<\/a:' . preg_quote($slot, '/') . '>/is', $inner, $sm)) {
                    if (preg_match('/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i', $sm[1], $srgb)) {
                        $colors[$slot] = strtoupper($srgb[1]);
                    } elseif (preg_match('/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/i', $sm[1], $sys)) {
                        $colors[$slot] = strtoupper($sys[1]);
                    }
                }
            }
        }
        $colors['dark1'] = $colors['dk1'];
        $colors['light1'] = $colors['lt1'];
        $colors['dark2'] = $colors['dk2'];
        $colors['light2'] = $colors['lt2'];
        $colors['text1'] = $colors['dk1'];
        $colors['background1'] = $colors['lt1'];
        $colors['text2'] = $colors['dk2'];
        $colors['background2'] = $colors['lt2'];
        $colors['hyperlink'] = $colors['hlink'];
        $colors['followedHyperlink'] = $colors['folHlink'];
        return $colors;
    }

    private static function extractShdHex(string $xmlFragment, array $themeColors): ?string
    {
        if ($xmlFragment === '' || !preg_match('/<w:shd\b[^>]*\/?>/i', $xmlFragment, $m)) {
            return null;
        }
        $tag = $m[0];
        $val = strtolower(self::getXmlAttr($tag, 'w:val') ?? 'clear');
        if ($val === 'nil') {
            return null;
        }
        $fill = self::normalizeHex6(self::getXmlAttr($tag, 'w:fill'));
        if ($fill === null) {
            $tf = self::getXmlAttr($tag, 'w:themeFill');
            if ($tf !== null && isset($themeColors[$tf])) {
                $fill = self::applyTintShadeHex($themeColors[$tf], self::getXmlAttr($tag, 'w:themeFillTint'), self::getXmlAttr($tag, 'w:themeFillShade'));
            }
        }
        $color = self::normalizeHex6(self::getXmlAttr($tag, 'w:color'));
        if ($color === null) {
            $tc = self::getXmlAttr($tag, 'w:themeColor');
            if ($tc !== null && isset($themeColors[$tc])) {
                $color = self::applyTintShadeHex($themeColors[$tc], self::getXmlAttr($tag, 'w:themeTint'), self::getXmlAttr($tag, 'w:themeShade'));
            }
        }
        if ($val === 'solid') {
            return $color ?? $fill;
        }
        if (preg_match('/^pct(\d+)$/', $val, $pm)) {
            $alpha = max(0, min(100, (int)$pm[1])) / 100.0;
            return self::blendHex($color ?? '000000', $fill ?? 'FFFFFF', $alpha);
        }
        return $fill;
    }

    private static function extractHighlightHex(string $rPrXml): ?string
    {
        if ($rPrXml === '' || !preg_match('/<w:highlight\b[^>]*\bw:val="([^"]+)"/i', $rPrXml, $m)) {
            return null;
        }
        $key = strtolower($m[1]);
        if ($key === 'none') {
            return null;
        }
        return self::WORD_HIGHLIGHT_HEX[$key] ?? null;
    }

    private static function extractShapeFillHex(string $xmlFragment, array $themeColors): ?string
    {
        if ($xmlFragment === '' || !preg_match('/<a:solidFill\b[^>]*>(.*?)<\/a:solidFill>/is', $xmlFragment, $solid)) {
            return null;
        }
        $inner = $solid[1];
        if (preg_match('/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i', $inner, $srgb)) {
            return strtoupper($srgb[1]);
        }
        if (preg_match('/<a:schemeClr\b[^>]*\bval="([^"]+)"/i', $inner, $scheme) && isset($themeColors[$scheme[1]])) {
            $hex = $themeColors[$scheme[1]];
            $hasLumMod = preg_match('/<a:lumMod\b[^>]*\bval="(\d+)"/i', $inner, $lm);
            $hasLumOff = preg_match('/<a:lumOff\b[^>]*\bval="(\d+)"/i', $inner, $lo);
            if ($hasLumMod || $hasLumOff) {
                $mod = $hasLumMod ? ((int)$lm[1] / 100000.0) : 1.0;
                $off = $hasLumOff ? ((int)$lo[1] / 100000.0) : 0.0;
                $r = (int)round(max(0.0, min(1.0, (hexdec(substr($hex, 0, 2)) / 255.0) * $mod + $off)) * 255);
                $g = (int)round(max(0.0, min(1.0, (hexdec(substr($hex, 2, 2)) / 255.0) * $mod + $off)) * 255);
                $b = (int)round(max(0.0, min(1.0, (hexdec(substr($hex, 4, 2)) / 255.0) * $mod + $off)) * 255);
                $hex = sprintf('%02X%02X%02X', $r, $g, $b);
            }
            return $hex;
        }
        return null;
    }

    private static function extractVmlFillHex(string $openTag): ?string
    {
        $filled = strtolower(self::getXmlAttr($openTag, 'filled') ?? '');
        if ($filled === 'f' || $filled === 'false') {
            return null;
        }
        $fc = self::getXmlAttr($openTag, 'fillcolor');
        if ($fc === null) {
            return null;
        }
        $clean = trim(explode(' ', trim($fc))[0]);
        return self::normalizeHex6($clean) ?? (self::VML_NAMED_HEX[strtolower($clean)] ?? null);
    }

    private static function parseDocxStylesShading(ZipArchive $zip, array $themeColors): array
    {
        $rawStyles = [];
        $stylesXml = $zip->getFromName('word/styles.xml');
        if (!is_string($stylesXml)) {
            return ['pStyle' => [], 'rStyle' => [], 'tblStyle' => []];
        }
        if (preg_match_all('/<w:style\b([^>]*)>(.*?)<\/w:style>/s', $stylesXml, $matches, PREG_SET_ORDER)) {
            foreach ($matches as $m) {
                $attrs = $m[1];
                $body = $m[2];
                $id = self::getXmlAttr($attrs, 'w:styleId');
                $type = strtolower(self::getXmlAttr($attrs, 'w:type') ?? '');
                if ($id === null) {
                    continue;
                }
                $basedOn = preg_match('/<w:basedOn\b[^>]*\bw:val="([^"]+)"/i', $body, $bm) ? $bm[1] : null;
                $pPr = preg_match('/<w:pPr\b[^>]*>(.*?)<\/w:pPr>/is', $body, $pm) ? $pm[1] : '';
                $rPr = preg_match('/<w:rPr\b[^>]*>(.*?)<\/w:rPr>/is', $body, $rm) ? $rm[1] : '';
                $tcPr = preg_match('/<w:tcPr\b[^>]*>(.*?)<\/w:tcPr>/is', $body, $tcm) ? $tcm[1] : '';
                $tblPr = preg_match('/<w:tblPr\b[^>]*>(.*?)<\/w:tblPr>/is', $body, $tbm) ? $tbm[1] : '';
                $rawStyles["{$type}:{$id}"] = [
                    'type' => $type,
                    'id' => $id,
                    'basedOn' => $basedOn,
                    'pBg' => self::extractShdHex($pPr, $themeColors),
                    'rBg' => self::extractHighlightHex($rPr) ?? self::extractShdHex($rPr, $themeColors),
                    'tblBg' => self::extractShdHex($tcPr, $themeColors) ?? self::extractShdHex($tblPr, $themeColors),
                ];
            }
        }

        $resolve = static function (string $type, ?string $id, string $field, array $seen = []) use (&$resolve, $rawStyles): ?string {
            if ($id === null || isset($seen[$id])) {
                return null;
            }
            $seen[$id] = true;
            $key = "{$type}:{$id}";
            if (!isset($rawStyles[$key])) {
                return null;
            }
            $entry = $rawStyles[$key];
            if ($entry[$field] !== null) {
                return $entry[$field];
            }
            return $entry['basedOn'] !== null ? $resolve($type, $entry['basedOn'], $field, $seen) : null;
        };

        $pStyle = [];
        $rStyle = [];
        $tblStyle = [];
        foreach ($rawStyles as $entry) {
            $id = $entry['id'];
            if ($entry['type'] === 'paragraph') {
                $bg = $resolve('paragraph', $id, 'pBg') ?? $resolve('paragraph', $id, 'rBg');
                if ($bg !== null) {
                    $pStyle[$id] = $bg;
                }
            } elseif ($entry['type'] === 'character') {
                $bg = $resolve('character', $id, 'rBg');
                if ($bg !== null) {
                    $rStyle[$id] = $bg;
                }
            } elseif ($entry['type'] === 'table') {
                $bg = $resolve('table', $id, 'tblBg');
                if ($bg !== null) {
                    $tblStyle[$id] = $bg;
                }
            }
        }
        return ['pStyle' => $pStyle, 'rStyle' => $rStyle, 'tblStyle' => $tblStyle];
    }

    private static function extractDocxPageBackground(string $docXml, array $themeColors): string
    {
        if (!preg_match('/<w:background\b[^>]*\/?>/i', $docXml, $m)) {
            return 'FFFFFF';
        }
        $tag = $m[0];
        $color = self::normalizeHex6(self::getXmlAttr($tag, 'w:color'));
        if ($color !== null) {
            return $color;
        }
        $tc = self::getXmlAttr($tag, 'w:themeColor');
        if ($tc !== null && isset($themeColors[$tc])) {
            return self::applyTintShadeHex($themeColors[$tc], self::getXmlAttr($tag, 'w:themeTint'), self::getXmlAttr($tag, 'w:themeShade'));
        }
        return 'FFFFFF';
    }

    private static function applyInvisibleColorToRPr(string $existingRPrXml, string $bgHex): string
    {
        $inner = '';
        if ($existingRPrXml !== '' && preg_match('/^<w:rPr\b[^>]*>(.*)<\/w:rPr>$/s', $existingRPrXml, $m)) {
            $inner = $m[1];
        }
        $inner = (string)preg_replace('/<w:color\b[^>]*\/>/', '', $inner);
        $inner = (string)preg_replace('/<w:color\b[^>]*>.*?<\/w:color>/s', '', $inner);
        $inner = (string)preg_replace('/<w:u\b[^>]*\/>/', '', $inner);
        $inner = (string)preg_replace('/<w:u\b[^>]*>.*?<\/w:u>/s', '', $inner);
        $inner = (string)preg_replace('/<w:strike\b[^>]*\/>/', '<w:strike w:val="0"/>', $inner);
        $inner = (string)preg_replace('/<w:dstrike\b[^>]*\/>/', '<w:dstrike w:val="0"/>', $inner);
        $inner = (string)preg_replace('/<w:bdr\b[^>]*\/>/', '<w:bdr w:val="none"/>', $inner);
        $inner = (string)preg_replace('/<w14:textFill\b[^>]*>.*?<\/w14:textFill>/s', '', $inner);
        $inner = (string)preg_replace('/<w14:textOutline\b[^>]*>.*?<\/w14:textOutline>/s', '', $inner);

        $colorTag = '<w:color w:val="' . $bgHex . '"/>';
        $uTag = '<w:u w:val="none"/>';

        if (preg_match('/<w:(?:spacing|w|kern|position|sz|szCs|highlight|u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b/', $inner, $cm, PREG_OFFSET_CAPTURE)) {
            $off = (int)$cm[0][1];
            $inner = substr($inner, 0, $off) . $colorTag . substr($inner, $off);
        } else {
            $inner .= $colorTag;
        }

        if (preg_match('/<w:(?:effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b/', $inner, $um, PREG_OFFSET_CAPTURE)) {
            $off = (int)$um[0][1];
            $inner = substr($inner, 0, $off) . $uTag . substr($inner, $off);
        } else {
            $inner .= $uTag;
        }

        return '<w:rPr>' . $inner . '</w:rPr>';
    }

    private static function scanXmlTagSpans(string $xml, array $trackedTags): array
    {
        $tracked = array_flip($trackedTags);
        $stack = [];
        $results = [];
        $len = strlen($xml);
        $i = 0;
        $nextId = 0;

        while ($i < $len) {
            $lt = strpos($xml, '<', $i);
            if ($lt === false) {
                break;
            }
            if (substr_compare($xml, '<!--', $lt, 4) === 0) {
                $end = strpos($xml, '-->', $lt + 4);
                $i = $end === false ? $len : $end + 3;
                continue;
            }
            if (substr_compare($xml, '<![CDATA[', $lt, 9) === 0) {
                $end = strpos($xml, ']]>', $lt + 9);
                $i = $end === false ? $len : $end + 3;
                continue;
            }
            if (substr_compare($xml, '<?', $lt, 2) === 0 || substr_compare($xml, '<!', $lt, 2) === 0) {
                $end = strpos($xml, '>', $lt + 2);
                $i = $end === false ? $len : $end + 1;
                continue;
            }

            $gt = $lt + 1;
            $quote = null;
            while ($gt < $len) {
                $ch = $xml[$gt];
                if ($quote !== null) {
                    if ($ch === $quote) {
                        $quote = null;
                    }
                } elseif ($ch === '"' || $ch === "'") {
                    $quote = $ch;
                } elseif ($ch === '>') {
                    break;
                }
                $gt++;
            }
            if ($gt >= $len) {
                break;
            }

            $rawTag = substr($xml, $lt, $gt - $lt + 1);
            $isClose = strlen($rawTag) > 1 && $rawTag[1] === '/';
            $isSelfClose = !$isClose && strlen($rawTag) > 2 && $rawTag[strlen($rawTag) - 2] === '/';
            if (preg_match('/^<\/?\s*([A-Za-z_][\w:.-]*)/', $rawTag, $nm)) {
                $tagName = $nm[1];
                if (isset($tracked[$tagName])) {
                    if ($isClose) {
                        for ($s = count($stack) - 1; $s >= 0; $s--) {
                            if ($stack[$s]['tag'] === $tagName) {
                                $opened = $stack[$s];
                                array_splice($stack, $s, 1);
                                $opened['end'] = $gt + 1;
                                $opened['closeStart'] = $lt;
                                $results[$opened['id']] = $opened;
                                break;
                            }
                        }
                    } elseif ($isSelfClose) {
                        $id = $nextId++;
                        $ancIds = array_column($stack, 'id');
                        $results[$id] = [
                            'id' => $id,
                            'tag' => $tagName,
                            'start' => $lt,
                            'openEnd' => $gt + 1,
                            'closeStart' => $gt + 1,
                            'end' => $gt + 1,
                            'openTag' => $rawTag,
                            'selfClosing' => true,
                            'ancestors' => $ancIds,
                        ];
                    } else {
                        $id = $nextId++;
                        $ancIds = array_column($stack, 'id');
                        $stack[] = [
                            'id' => $id,
                            'tag' => $tagName,
                            'start' => $lt,
                            'openEnd' => $gt + 1,
                            'openTag' => $rawTag,
                            'selfClosing' => false,
                            'ancestors' => $ancIds,
                        ];
                    }
                }
            }
            $i = $gt + 1;
        }

        return $results;
    }

    private static function splitRunWithColorRedaction(string $runXml, array $tEntries, array $spans, string $bgHex): string
    {
        if (!preg_match('/^(<w:r\b[^>]*>)(.*)(<\/w:r>)$/s', $runXml, $om)) {
            return $runXml;
        }
        $runOpen = $om[1];
        $runBody = $om[2];
        $runClose = $om[3];

        $origRPr = '';
        $bodyWithoutRPr = $runBody;
        if (preg_match('/<w:rPr\b[^>]*>.*?<\/w:rPr>|<w:rPr\b[^>]*\/>/s', $runBody, $rm, PREG_OFFSET_CAPTURE)) {
            $origRPr = $rm[0][0];
            $rPrPos = (int)$rm[0][1];
            $bodyWithoutRPr = substr($runBody, 0, $rPrPos) . substr($runBody, $rPrPos + strlen($origRPr));
        }
        $redactedRPr = self::applyInvisibleColorToRPr($origRPr, $bgHex);

        $childTags = array_values(self::scanXmlTagSpans($bodyWithoutRPr, ['w:t']));
        usort($childTags, static fn($a, $b) => $a['start'] <=> $b['start']);

        $outRuns = [];
        $cursor = 0;
        $tIdx = 0;
        $pushOrig = static function (string $frag) use (&$outRuns, $runOpen, $origRPr, $runClose): void {
            if ($frag !== '') {
                $outRuns[] = $runOpen . $origRPr . $frag . $runClose;
            }
        };

        foreach ($childTags as $tTag) {
            if ($tTag['start'] > $cursor) {
                $pushOrig(substr($bodyWithoutRPr, $cursor, $tTag['start'] - $cursor));
            }
            $entry = $tEntries[$tIdx] ?? null;
            $tIdx++;
            if ($entry === null || $tTag['selfClosing']) {
                $pushOrig(substr($bodyWithoutRPr, $tTag['start'], $tTag['end'] - $tTag['start']));
                $cursor = $tTag['end'];
                continue;
            }

            $decoded = $entry['decoded'];
            $tStart = $entry['charStart'];
            $tEnd = $entry['charEnd'];
            $slices = [];
            $pos = 0;
            foreach ($spans as $sp) {
                $ovStart = max($sp['start'], $tStart) - $tStart;
                $ovEnd = min($sp['end'], $tEnd) - $tStart;
                if ($ovEnd <= $ovStart) {
                    continue;
                }
                if ($ovStart > $pos) {
                    $slices[] = ['text' => substr($decoded, $pos, $ovStart - $pos), 'redacted' => false];
                }
                $slices[] = ['text' => substr($decoded, $ovStart, $ovEnd - $ovStart), 'redacted' => true];
                $pos = $ovEnd;
            }
            if ($pos < strlen($decoded)) {
                $slices[] = ['text' => substr($decoded, $pos), 'redacted' => false];
            }

            foreach ($slices as $sl) {
                if ($sl['text'] === '') {
                    continue;
                }
                $rPr = $sl['redacted'] ? $redactedRPr : $origRPr;
                $needsSpace = preg_match('/^\s|\s$/', $sl['text']) || str_contains($sl['text'], '  ');
                $tOpen = $needsSpace ? '<w:t xml:space="preserve">' : '<w:t>';
                $escaped = htmlspecialchars($sl['text'], ENT_XML1 | ENT_QUOTES, 'UTF-8');
                $outRuns[] = "{$runOpen}{$rPr}{$tOpen}{$escaped}</w:t>{$runClose}";
            }
            $cursor = $tTag['end'];
        }
        if ($cursor < strlen($bodyWithoutRPr)) {
            $pushOrig(substr($bodyWithoutRPr, $cursor));
        }

        return !empty($outRuns) ? implode('', $outRuns) : $runXml;
    }

    /**
     * Redact DOCX in-place via background-color-matched invisible run styling while preserving exact template, layout, fonts, and spacing.
     */
    private static function redactDocx(string $docxPath, array $nameInfo, array $stats): array
    {
        $zip = new ZipArchive();
        if ($zip->open($docxPath) !== true) {
            throw new \RuntimeException('Failed to open DOCX for redaction.');
        }

        $themeColors = self::parseDocxThemeColors($zip);
        $styles = self::parseDocxStylesShading($zip, $themeColors);
        $docXmlRaw = $zip->getFromName('word/document.xml');
        $pageBg = is_string($docXmlRaw) ? self::extractDocxPageBackground($docXmlRaw, $themeColors) : 'FFFFFF';
        $ctx = ['themeColors' => $themeColors, 'styles' => $styles, 'pageBg' => $pageBg];

        for ($i = 0; $i < $zip->numFiles; $i++) {
            $name = (string)$zip->getNameIndex($i);
            if ($name === 'word/document.xml' || preg_match('#^word/(header|footer)\d*\.xml$#i', $name) || $name === 'word/footnotes.xml' || $name === 'word/endnotes.xml') {
                $content = $zip->getFromIndex($i);
                if (!is_string($content)) {
                    continue;
                }
                $updated = self::redactWordXmlParagraphs($content, $nameInfo, $stats, $ctx);
                if ($updated !== $content) {
                    $zip->addFromString($name, $updated);
                }
            } elseif ($name === 'docProps/core.xml') {
                $content = $zip->getFromIndex($i);
                if (is_string($content)) {
                    $scrubbed = (string)preg_replace('/<(dc:creator|cp:lastModifiedBy)[^>]*>[\s\S]*?<\/\1>/', '<$1>Visual IT Solutions Pvt Ltd</$1>', $content);
                    if ($scrubbed !== $content) {
                        $zip->addFromString($name, $scrubbed);
                    }
                }
            } elseif (str_ends_with($name, '.rels')) {
                $content = $zip->getFromIndex($i);
                if (is_string($content)) {
                    $updated = (string)preg_replace_callback(
                        '/Target="(https?:\/\/[^"]*linkedin\.com[^"]*|mailto:[^"]+)"/i',
                        static function (array $m) use (&$stats): string {
                            if (stripos($m[1], 'linkedin.com') !== false) {
                                $stats['linkedin_redacted']++;
                            } else {
                                $stats['emails_redacted']++;
                            }
                            return 'Target="https://refrly.com"';
                        },
                        $content
                    );
                    if ($updated !== $content) {
                        $zip->addFromString($name, $updated);
                    }
                }
            }
        }

        $zip->close();
        return $stats;
    }

    private static function redactWordXmlParagraphs(string $xml, array $nameInfo, array &$stats, ?array $ctx = null): string
    {
        $themeColors = $ctx['themeColors'] ?? [];
        $styles = $ctx['styles'] ?? ['pStyle' => [], 'rStyle' => [], 'tblStyle' => []];
        $pageBg = $ctx['pageBg'] ?? 'FFFFFF';

        $elements = self::scanXmlTagSpans($xml, ['w:tbl', 'w:tc', 'wps:wsp', 'v:shape', 'w:p', 'w:r', 'w:t', 'w:tab', 'w:br', 'w:cr', 'w:del']);

        $containerBg = [];
        foreach ($elements as $idx => $el) {
            if ($el['selfClosing']) {
                continue;
            }
            $body = substr($xml, $el['openEnd'], $el['closeStart'] - $el['openEnd']);
            if ($el['tag'] === 'w:tc') {
                if (preg_match('/<w:tcPr\b[^>]*>([\s\S]*?)<\/w:tcPr>/i', $body, $m)) {
                    $bg = self::extractShdHex($m[1], $themeColors);
                    if ($bg !== null) {
                        $containerBg[$idx] = $bg;
                    }
                }
            } elseif ($el['tag'] === 'w:tbl') {
                if (preg_match('/<w:tblPr\b[^>]*>([\s\S]*?)<\/w:tblPr>/i', $body, $m)) {
                    $bg = self::extractShdHex($m[1], $themeColors);
                    if ($bg === null && preg_match('/<w:tblStyle\b[^>]*\bw:val="([^"]+)"/i', $m[1], $ts)) {
                        $bg = $styles['tblStyle'][$ts[1]] ?? null;
                    }
                    if ($bg !== null) {
                        $containerBg[$idx] = $bg;
                    }
                }
            } elseif ($el['tag'] === 'wps:wsp') {
                if (preg_match('/<wps:spPr\b[^>]*>([\s\S]*?)<\/wps:spPr>/i', $body, $m)) {
                    $bg = self::extractShapeFillHex($m[1], $themeColors);
                    if ($bg !== null) {
                        $containerBg[$idx] = $bg;
                    }
                }
            } elseif ($el['tag'] === 'v:shape') {
                $bg = self::extractVmlFillHex($el['openTag']);
                if ($bg !== null) {
                    $containerBg[$idx] = $bg;
                }
            }
        }

        $paraItems = [];
        $runTMap = [];
        foreach ($elements as $idx => $el) {
            $inDel = false;
            $nearestPIdx = null;
            $nearestRIdx = null;
            for ($a = count($el['ancestors']) - 1; $a >= 0; $a--) {
                $ancIdx = $el['ancestors'][$a];
                $ancTag = $elements[$ancIdx]['tag'];
                if ($ancTag === 'w:del') {
                    $inDel = true;
                    break;
                }
                if ($nearestRIdx === null && $ancTag === 'w:r' && $nearestPIdx === null) {
                    $nearestRIdx = $ancIdx;
                }
                if ($nearestPIdx === null && $ancTag === 'w:p') {
                    $nearestPIdx = $ancIdx;
                }
            }
            if ($inDel || $nearestPIdx === null) {
                continue;
            }
            if ($el['tag'] === 'w:t' && !$el['selfClosing']) {
                if ($nearestRIdx === null) {
                    continue;
                }
                $decoded = html_entity_decode(substr($xml, $el['openEnd'], $el['closeStart'] - $el['openEnd']), ENT_XML1 | ENT_QUOTES, 'UTF-8');
                $tEntry = ['elIdx' => $idx, 'runIdx' => $nearestRIdx, 'start' => $el['start'], 'decoded' => $decoded, 'charStart' => 0, 'charEnd' => 0];
                $paraItems[$nearestPIdx][] = ['kind' => 't', 'tEntry' => $tEntry, 'pos' => $el['start']];
            } elseif ($el['tag'] === 'w:tab' || $el['tag'] === 'w:br' || $el['tag'] === 'w:cr') {
                $paraItems[$nearestPIdx][] = ['kind' => 'sep', 'ch' => $el['tag'] === 'w:tab' ? "\t" : "\n", 'pos' => $el['start']];
            }
        }

        $replacements = [];
        foreach ($paraItems as $pIdx => $items) {
            usort($items, static fn($a, $b) => $a['pos'] <=> $b['pos']);
            $paraText = '';
            $runEntriesForP = [];
            foreach ($items as $k => $it) {
                if ($it['kind'] === 't') {
                    $items[$k]['tEntry']['charStart'] = strlen($paraText);
                    $paraText .= $it['tEntry']['decoded'];
                    $items[$k]['tEntry']['charEnd'] = strlen($paraText);
                    $runEntriesForP[$it['tEntry']['runIdx']][] = $items[$k]['tEntry'];
                } else {
                    $paraText .= $it['ch'];
                }
            }
            if (trim($paraText) === '') {
                continue;
            }

            $spans = self::findPersonalDetailSpans($paraText, $nameInfo, $stats);
            if (empty($spans)) {
                continue;
            }

            $pEl = $elements[$pIdx];
            $pBody = substr($xml, $pEl['openEnd'], $pEl['closeStart'] - $pEl['openEnd']);
            $pBg = null;
            if (preg_match('/^\s*<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i', $pBody, $pPrM)) {
                $pBg = self::extractShdHex($pPrM[1], $themeColors);
                if ($pBg === null && preg_match('/<w:pStyle\b[^>]*\bw:val="([^"]+)"/i', $pPrM[1], $ps)) {
                    $pBg = $styles['pStyle'][$ps[1]] ?? null;
                }
            }
            $inheritedBg = $pBg;
            if ($inheritedBg === null) {
                for ($a = count($pEl['ancestors']) - 1; $a >= 0; $a--) {
                    $ancIdx = $pEl['ancestors'][$a];
                    if (isset($containerBg[$ancIdx])) {
                        $inheritedBg = $containerBg[$ancIdx];
                        break;
                    }
                }
            }
            if ($inheritedBg === null) {
                $inheritedBg = $pageBg ?: 'FFFFFF';
            }

            $affectedRunIds = [];
            foreach ($items as $it) {
                if ($it['kind'] !== 't') {
                    continue;
                }
                $te = $it['tEntry'];
                foreach ($spans as $sp) {
                    if ($sp['start'] < $te['charEnd'] && $sp['end'] > $te['charStart']) {
                        $affectedRunIds[$te['runIdx']] = true;
                        break;
                    }
                }
            }

            foreach (array_keys($affectedRunIds) as $runIdx) {
                $runEl = $elements[$runIdx];
                $runXml = substr($xml, $runEl['start'], $runEl['end'] - $runEl['start']);
                $runBg = null;
                if (preg_match('/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i', $runXml, $rPrM)) {
                    $runBg = self::extractHighlightHex($rPrM[1]) ?? self::extractShdHex($rPrM[1], $themeColors);
                    if ($runBg === null && preg_match('/<w:rStyle\b[^>]*\bw:val="([^"]+)"/i', $rPrM[1], $rs)) {
                        $runBg = $styles['rStyle'][$rs[1]] ?? null;
                    }
                }
                $effectiveBg = $runBg ?? $inheritedBg;
                $tEntries = $runEntriesForP[$runIdx] ?? [];
                usort($tEntries, static fn($a, $b) => $a['start'] <=> $b['start']);
                $replacedRun = self::splitRunWithColorRedaction($runXml, $tEntries, $spans, $effectiveBg);
                if ($replacedRun !== $runXml) {
                    $replacements[] = ['start' => $runEl['start'], 'end' => $runEl['end'], 'replacement' => $replacedRun];
                }
            }
        }

        if (empty($replacements)) {
            return $xml;
        }
        usort($replacements, static fn($a, $b) => $b['start'] <=> $a['start']);
        $out = $xml;
        foreach ($replacements as $rep) {
            $out = substr($out, 0, $rep['start']) . $rep['replacement'] . substr($out, $rep['end']);
        }
        return $out;
    }

    // =========================================================================
    // PDF IN-PLACE BACKGROUND-COLOR-MATCHED INVISIBLE REDACTION
    // =========================================================================

    private static function undoPngPredictor(string $raw, int $columns, int $predictor): string
    {
        if ($predictor < 10 || $columns <= 0) {
            return $raw;
        }
        $stride = $columns + 1;
        $rows = intdiv(strlen($raw), $stride);
        $out = '';
        $prev = str_repeat("\0", $columns);
        for ($r = 0; $r < $rows; $r++) {
            $rowOff = $r * $stride;
            $filter = ord($raw[$rowOff]);
            $cur = '';
            for ($c = 0; $c < $columns; $c++) {
                $x = ord($raw[$rowOff + 1 + $c]);
                $a = $c > 0 ? ord($cur[$c - 1]) : 0;
                $b = ord($prev[$c]);
                $upLeft = $c > 0 ? ord($prev[$c - 1]) : 0;
                $v = match ($filter) {
                    1 => ($x + $a) & 0xFF,
                    2 => ($x + $b) & 0xFF,
                    3 => ($x + intdiv($a + $b, 2)) & 0xFF,
                    4 => ($x + self::paethPredictor($a, $b, $upLeft)) & 0xFF,
                    default => $x,
                };
                $cur .= chr($v);
            }
            $out .= $cur;
            $prev = $cur;
        }
        return $out;
    }

    private static function paethPredictor(int $a, int $b, int $c): int
    {
        $p = $a + $b - $c;
        $pa = abs($p - $a);
        $pb = abs($p - $b);
        $pc = abs($p - $c);
        if ($pa <= $pb && $pa <= $pc) {
            return $a;
        }
        if ($pb <= $pc) {
            return $b;
        }
        return $c;
    }

    private static function readUIntBE(string $buf, int $offset, int $len): int
    {
        $v = 0;
        for ($i = 0; $i < $len; $i++) {
            $v = ($v << 8) | ord($buf[$offset + $i]);
        }
        return $v;
    }

    private static function extractBalancedPdfDict(string $str, int $startIdx): ?array
    {
        $open = strpos($str, '<<', $startIdx);
        if ($open === false) {
            return null;
        }
        $len = strlen($str);
        $depth = 0;
        $i = $open;
        while ($i < $len) {
            if ($str[$i] === '(') {
                $i++;
                $pd = 1;
                while ($i < $len && $pd > 0) {
                    if ($str[$i] === '\\') { $i += 2; continue; }
                    if ($str[$i] === '(') { $pd++; } elseif ($str[$i] === ')') { $pd--; }
                    $i++;
                }
                continue;
            }
            if ($i + 1 < $len && $str[$i] === '<' && $str[$i + 1] === '<') {
                $depth++;
                $i += 2;
                continue;
            }
            if ($i + 1 < $len && $str[$i] === '>' && $str[$i + 1] === '>') {
                $depth--;
                $i += 2;
                if ($depth === 0) {
                    return ['dict' => substr($str, $open, $i - $open), 'start' => $open, 'end' => $i];
                }
                continue;
            }
            $i++;
        }
        return null;
    }

    private static function decodePdfStreamData(string $rawBytes, string $dictStr): ?string
    {
        if (preg_match('/\/(LZWDecode|ASCII85Decode|RunLengthDecode|CCITTFaxDecode|JBIG2Decode|DCTDecode|JPXDecode|Crypt)\b/', $dictStr)) {
            return null;
        }
        $buf = $rawBytes;
        if (preg_match('/\/ASCIIHexDecode\b/', $dictStr)) {
            $clean = (string)preg_replace('/[^0-9A-Fa-f]/', '', $buf);
            if (strlen($clean) % 2 === 1) {
                $clean .= '0';
            }
            $decodedHex = @hex2bin($clean);
            if ($decodedHex === false) {
                return null;
            }
            $buf = $decodedHex;
        }
        if (preg_match('/\/FlateDecode\b/', $dictStr)) {
            $dec = @gzuncompress($buf);
            if ($dec === false) {
                $dec = @gzinflate($buf);
            }
            if ($dec === false && strlen($buf) > 2) {
                $dec = @gzinflate(substr($buf, 2));
            }
            if ($dec === false) {
                return null;
            }
            $buf = $dec;
            if (preg_match('/\/Predictor\s+(\d+)/', $dictStr, $pm) && (int)$pm[1] >= 10) {
                $cols = preg_match('/\/Columns\s+(\d+)/', $dictStr, $cm) ? (int)$cm[1] : 1;
                $buf = self::undoPngPredictor($buf, $cols, (int)$pm[1]);
            }
        }
        return $buf;
    }

    private static function getPdfDictEntry(?string $dictStr, string $keyName): ?string
    {
        if ($dictStr === null || $dictStr === '') {
            return null;
        }
        $trimmed = trim($dictStr);
        $inner = (str_starts_with($trimmed, '<<') && str_ends_with($trimmed, '>>'))
            ? substr($trimmed, 2, -2)
            : $trimmed;
        $len = strlen($inner);
        $i = 0;
        $dictDepth = 0;
        $arrDepth = 0;
        $target = '/' . $keyName;
        $tLen = strlen($target);
        while ($i < $len) {
            $ch = $inner[$i];
            if ($ch === '(') {
                $i++;
                $pd = 1;
                while ($i < $len && $pd > 0) {
                    if ($inner[$i] === '\\') { $i += 2; continue; }
                    if ($inner[$i] === '(') { $pd++; } elseif ($inner[$i] === ')') { $pd--; }
                    $i++;
                }
                continue;
            }
            if ($i + 1 < $len && $ch === '<' && $inner[$i + 1] === '<') { $dictDepth++; $i += 2; continue; }
            if ($i + 1 < $len && $ch === '>' && $inner[$i + 1] === '>') { $dictDepth--; $i += 2; continue; }
            if ($ch === '[') { $arrDepth++; $i++; continue; }
            if ($ch === ']') { $arrDepth--; $i++; continue; }
            if ($dictDepth === 0 && $arrDepth === 0 && substr_compare($inner, $target, $i, $tLen) === 0) {
                $nextCh = ($i + $tLen < $len) ? $inner[$i + $tLen] : ' ';
                if (preg_match('/[\s\/<\[(\[]/', $nextCh)) {
                    $vStart = $i + $tLen;
                    while ($vStart < $len && ctype_space($inner[$vStart])) {
                        $vStart++;
                    }
                    if ($vStart < $len && substr_compare($inner, '<<', $vStart, 2) === 0) {
                        $sub = self::extractBalancedPdfDict($inner, $vStart);
                        return $sub !== null ? $sub['dict'] : null;
                    }
                    if ($vStart < $len && $inner[$vStart] === '[') {
                        $ad = 0;
                        $j = $vStart;
                        while ($j < $len) {
                            if ($inner[$j] === '(') {
                                $j++;
                                $pd = 1;
                                while ($j < $len && $pd > 0) {
                                    if ($inner[$j] === '\\') { $j += 2; continue; }
                                    if ($inner[$j] === '(') { $pd++; } elseif ($inner[$j] === ')') { $pd--; }
                                    $j++;
                                }
                                continue;
                            }
                            if ($inner[$j] === '[') { $ad++; }
                            elseif ($inner[$j] === ']') { $ad--; if ($ad === 0) { return substr($inner, $vStart, $j - $vStart + 1); } }
                            $j++;
                        }
                        return null;
                    }
                    if ($vStart < $len && preg_match('/^(\d+\s+\d+\s+R)\b/', substr($inner, $vStart, 32), $rm)) {
                        return $rm[1];
                    }
                    if ($vStart < $len && preg_match('/^(\/?[^\s\/<>\[\]()]+)/', substr($inner, $vStart, 64), $tm)) {
                        return $tm[1];
                    }
                    return null;
                }
            }
            $i++;
        }
        return null;
    }

    /**
     * Exact balanced top-level PDF dictionary entry setter (handles zero-space /Kids[...], /Count 2, etc.).
     */
    private static function setPdfDictEntry(string $dictStr, string $keyName, string $newValue): string
    {
        $trimmed = trim($dictStr);
        $hasOuter = str_starts_with($trimmed, '<<') && str_ends_with($trimmed, '>>');
        $inner = $hasOuter ? substr($trimmed, 2, -2) : $trimmed;
        $len = strlen($inner);
        $i = 0;
        $dictDepth = 0;
        $arrDepth = 0;
        $target = '/' . $keyName;
        $tLen = strlen($target);

        while ($i < $len) {
            $ch = $inner[$i];
            if ($ch === '(') {
                $i++;
                $pd = 1;
                while ($i < $len && $pd > 0) {
                    if ($inner[$i] === '\\') { $i += 2; continue; }
                    if ($inner[$i] === '(') { $pd++; } elseif ($inner[$i] === ')') { $pd--; }
                    $i++;
                }
                continue;
            }
            if ($i + 1 < $len && $ch === '<' && $inner[$i + 1] === '<') { $dictDepth++; $i += 2; continue; }
            if ($i + 1 < $len && $ch === '>' && $inner[$i + 1] === '>') { $dictDepth--; $i += 2; continue; }
            if ($ch === '[') { $arrDepth++; $i++; continue; }
            if ($ch === ']') { $arrDepth--; $i++; continue; }

            if ($dictDepth === 0 && $arrDepth === 0 && substr_compare($inner, $target, $i, $tLen) === 0) {
                $nextCh = ($i + $tLen < $len) ? $inner[$i + $tLen] : ' ';
                if (preg_match('/[\s\/<\[(\[]/', $nextCh)) {
                    $vStart = $i + $tLen;
                    while ($vStart < $len && ctype_space($inner[$vStart])) {
                        $vStart++;
                    }
                    $vEnd = $vStart;
                    if ($vStart < $len && substr_compare($inner, '<<', $vStart, 2) === 0) {
                        $sub = self::extractBalancedPdfDict($inner, $vStart);
                        if ($sub !== null) {
                            $vEnd = $sub['end'];
                        }
                    } elseif ($vStart < $len && $inner[$vStart] === '[') {
                        $ad = 0;
                        $j = $vStart;
                        while ($j < $len) {
                            if ($inner[$j] === '(') {
                                $j++;
                                $pd = 1;
                                while ($j < $len && $pd > 0) {
                                    if ($inner[$j] === '\\') { $j += 2; continue; }
                                    if ($inner[$j] === '(') { $pd++; } elseif ($inner[$j] === ')') { $pd--; }
                                    $j++;
                                }
                                continue;
                            }
                            if ($inner[$j] === '[') { $ad++; }
                            elseif ($inner[$j] === ']') { $ad--; if ($ad === 0) { $vEnd = $j + 1; break; } }
                            $j++;
                        }
                    } elseif ($vStart < $len && $inner[$vStart] === '(') {
                        $j = $vStart + 1;
                        $pd = 1;
                        while ($j < $len && $pd > 0) {
                            if ($inner[$j] === '\\') { $j += 2; continue; }
                            if ($inner[$j] === '(') { $pd++; } elseif ($inner[$j] === ')') { $pd--; }
                            $j++;
                        }
                        $vEnd = $j;
                    } elseif ($vStart < $len && preg_match('/^(\d+\s+\d+\s+R)\b/', substr($inner, $vStart, 40), $rm)) {
                        $vEnd = $vStart + strlen($rm[1]);
                    } elseif ($vStart < $len && preg_match('/^(\/?[^\s\/<>\[\]()]+)/', substr($inner, $vStart, 64), $tm)) {
                        $vEnd = $vStart + strlen($tm[1]);
                    }
                    $updatedInner = substr($inner, 0, $i) . "/{$keyName} {$newValue}" . substr($inner, $vEnd);
                    return $hasOuter ? "<<{$updatedInner}>>" : $updatedInner;
                }
            }
            $i++;
        }

        $updatedInner = rtrim($inner) . " /{$keyName} {$newValue} ";
        return $hasOuter ? "<<{$updatedInner}>>" : $updatedInner;
    }

    private static function parsePdfDocument(string $raw): ?array
    {
        if (!preg_match_all('/startxref\s+(\d+)/', $raw, $sxMatches) || empty($sxMatches[1])) {
            return null;
        }
        $latestStartXref = (int)$sxMatches[1][count($sxMatches[1]) - 1];
        $rawLen = strlen($raw);
        $objects = [];
        $trailerDict = '';
        $usesXRefStream = false;
        $maxObjSize = 0;
        $visited = [];

        $parseXrefAt = static function (int $offset, bool $isPrimary) use (&$parseXrefAt, $raw, $rawLen, &$objects, &$trailerDict, &$usesXRefStream, &$maxObjSize, &$visited): void {
            if ($offset < 0 || $offset >= $rawLen || isset($visited[$offset])) {
                return;
            }
            $visited[$offset] = true;
            $pos = $offset;
            while ($pos < $rawLen && ctype_space($raw[$pos])) {
                $pos++;
            }
            if ($pos >= $rawLen) {
                return;
            }
            if (substr_compare($raw, 'xref', $pos, 4) === 0) {
                $cur = $pos + 4;
                while ($cur < $rawLen) {
                    while ($cur < $rawLen && ctype_space($raw[$cur])) {
                        $cur++;
                    }
                    if ($cur >= $rawLen || substr_compare($raw, 'trailer', $cur, 7) === 0) {
                        break;
                    }
                    if (!preg_match('/^(\d+)\s+(\d+)/', substr($raw, $cur, 40), $hdr)) {
                        break;
                    }
                    $firstNum = (int)$hdr[1];
                    $count = (int)$hdr[2];
                    $cur += strlen($hdr[0]);
                    while ($cur < $rawLen && ($raw[$cur] === ' ' || $raw[$cur] === "\t" || $raw[$cur] === "\r" || $raw[$cur] === "\n")) {
                        $cur++;
                    }
                    for ($k = 0; $k < $count; $k++) {
                        if (!preg_match('/^(\d{10})\s+(\d{5})\s+([nf])/', substr($raw, $cur, 22), $em)) {
                            break;
                        }
                        $objNum = $firstNum + $k;
                        if (!isset($objects[$objNum]) && $em[3] === 'n') {
                            $objects[$objNum] = ['type' => 1, 'offset' => (int)$em[1], 'gen' => (int)$em[2]];
                        }
                        $cur += strlen($em[0]);
                        while ($cur < $rawLen && ($raw[$cur] === ' ' || $raw[$cur] === "\r" || $raw[$cur] === "\n")) {
                            $cur++;
                        }
                    }
                }
                $trIdx = strpos($raw, 'trailer', $cur);
                if ($trIdx !== false) {
                    $d = self::extractBalancedPdfDict($raw, $trIdx);
                    if ($d !== null) {
                        if ($isPrimary) {
                            $trailerDict = $d['dict'];
                        }
                        if (preg_match('/\/Size\s+(\d+)/', $d['dict'], $szm)) {
                            $maxObjSize = max($maxObjSize, (int)$szm[1]);
                        }
                        if (preg_match('/\/Prev\s+(\d+)/', $d['dict'], $pm)) {
                            $parseXrefAt((int)$pm[1], false);
                        }
                        if (preg_match('/\/XRefStm\s+(\d+)/', $d['dict'], $xm)) {
                            $parseXrefAt((int)$xm[1], false);
                        }
                    }
                }
            } elseif (preg_match('/^\d+\s+\d+\s+obj\b/', substr($raw, $pos, 32))) {
                if ($isPrimary) {
                    $usesXRefStream = true;
                }
                $d = self::extractBalancedPdfDict($raw, $pos);
                if ($d === null) {
                    return;
                }
                if ($isPrimary) {
                    $trailerDict = $d['dict'];
                }
                $size = preg_match('/\/Size\s+(\d+)/', $d['dict'], $szm) ? (int)$szm[1] : 0;
                $maxObjSize = max($maxObjSize, $size);
                if (!preg_match('/\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/', $d['dict'], $wm)) {
                    return;
                }
                $w1 = (int)$wm[1];
                $w2 = (int)$wm[2];
                $w3 = (int)$wm[3];
                $entryLen = $w1 + $w2 + $w3;
                $pairs = [0, $size];
                if (preg_match('/\/Index\s*\[([\d\s]+)\]/', $d['dict'], $im)) {
                    $pairs = array_map('intval', preg_split('/\s+/', trim($im[1])) ?: []);
                }
                $stIdx = strpos($raw, 'stream', $d['end']);
                if ($stIdx === false) {
                    return;
                }
                $dataStart = $stIdx + 6;
                if ($dataStart + 1 < $rawLen && $raw[$dataStart] === "\r" && $raw[$dataStart + 1] === "\n") {
                    $dataStart += 2;
                } elseif ($dataStart < $rawLen && ($raw[$dataStart] === "\n" || $raw[$dataStart] === "\r")) {
                    $dataStart += 1;
                }
                $rawStreamLen = preg_match('/\/Length\s+(\d+)(?!\s+\d+\s+R)/', $d['dict'], $lm)
                    ? (int)$lm[1]
                    : ((strpos($raw, 'endstream', $dataStart) ?: $dataStart) - $dataStart);
                $decoded = self::decodePdfStreamData(substr($raw, $dataStart, $rawStreamLen), $d['dict']);
                if ($decoded !== null && $entryLen > 0) {
                    $decLen = strlen($decoded);
                    $p = 0;
                    for ($pi = 0; $pi + 1 < count($pairs); $pi += 2) {
                        $startObj = $pairs[$pi];
                        $cnt = $pairs[$pi + 1];
                        for ($k = 0; $k < $cnt && $p + $entryLen <= $decLen; $k++) {
                            $type = $w1 === 0 ? 1 : self::readUIntBE($decoded, $p, $w1);
                            $f2 = $w2 > 0 ? self::readUIntBE($decoded, $p + $w1, $w2) : 0;
                            $f3 = $w3 > 0 ? self::readUIntBE($decoded, $p + $w1 + $w2, $w3) : 0;
                            $p += $entryLen;
                            $objNum = $startObj + $k;
                            if (!isset($objects[$objNum])) {
                                if ($type === 1) {
                                    $objects[$objNum] = ['type' => 1, 'offset' => $f2, 'gen' => $f3];
                                } elseif ($type === 2) {
                                    $objects[$objNum] = ['type' => 2, 'objStm' => $f2, 'index' => $f3];
                                }
                            }
                        }
                    }
                }
                if (preg_match('/\/Prev\s+(\d+)/', $d['dict'], $pm)) {
                    $parseXrefAt((int)$pm[1], false);
                }
            }
        };

        $parseXrefAt($latestStartXref, true);
        if ($trailerDict === '' || preg_match('/\/Encrypt\b/', $trailerDict)) {
            return null;
        }
        foreach (array_keys($objects) as $k) {
            if ($k >= $maxObjSize) {
                $maxObjSize = $k + 1;
            }
        }

        return [
            'raw' => $raw,
            'latestStartXref' => $latestStartXref,
            'usesXRefStream' => $usesXRefStream,
            'trailerDict' => $trailerDict,
            'maxObjSize' => $maxObjSize,
            'objects' => $objects,
            'objStmCache' => [],
        ];
    }

    private static function getRawPdfTopLevelObj(array &$pdfDoc, int $objNum): ?array
    {
        $info = $pdfDoc['objects'][$objNum] ?? null;
        if ($info === null || $info['type'] !== 1) {
            return null;
        }
        $raw = $pdfDoc['raw'];
        $rawLen = strlen($raw);
        $start = $info['offset'];
        if (!preg_match('/^\s*(\d+)\s+(\d+)\s+obj\b/', substr($raw, $start, 48), $hdr)) {
            return null;
        }
        $bodyStart = $start + strlen($hdr[0]);
        $pos = $bodyStart;
        while ($pos < $rawLen && ctype_space($raw[$pos])) {
            $pos++;
        }
        if ($pos + 1 < $rawLen && substr_compare($raw, '<<', $pos, 2) === 0) {
            $d = self::extractBalancedPdfDict($raw, $pos);
            if ($d !== null) {
                $afterDict = $d['end'];
                while ($afterDict < $rawLen && ctype_space($raw[$afterDict])) {
                    $afterDict++;
                }
                if ($afterDict < $rawLen && substr_compare($raw, 'stream', $afterDict, 6) === 0) {
                    $dataStart = $afterDict + 6;
                    if ($dataStart + 1 < $rawLen && $raw[$dataStart] === "\r" && $raw[$dataStart + 1] === "\n") {
                        $dataStart += 2;
                    } elseif ($dataStart < $rawLen && ($raw[$dataStart] === "\n" || $raw[$dataStart] === "\r")) {
                        $dataStart += 1;
                    }
                    $streamLen = -1;
                    if (preg_match('/\/Length\s+(\d+)(?!\s+\d+\s+R)/', $d['dict'], $dlm)) {
                        $streamLen = (int)$dlm[1];
                    } elseif (preg_match('/\/Length\s+(\d+)\s+\d+\s+R/', $d['dict'], $rlm)) {
                        $lenBody = self::getPdfObjectBody($pdfDoc, (int)$rlm[1]);
                        if ($lenBody !== null && preg_match('/(\d+)/', $lenBody, $lm)) {
                            $streamLen = (int)$lm[1];
                        }
                    }
                    if ($streamLen < 0) {
                        $es = strpos($raw, 'endstream', $dataStart);
                        $streamLen = $es !== false ? ($es - $dataStart) : 0;
                    }
                    return [
                        'objNum' => $objNum,
                        'gen' => (int)$hdr[2],
                        'dict' => $d['dict'],
                        'isStream' => true,
                        'rawStream' => substr($raw, $dataStart, $streamLen),
                    ];
                }
                $endObj = strpos($raw, 'endobj', $d['end']);
                $body = trim(substr($raw, $bodyStart, ($endObj === false ? $d['end'] : $endObj) - $bodyStart));
                return ['objNum' => $objNum, 'gen' => (int)$hdr[2], 'dict' => $d['dict'], 'isStream' => false, 'body' => $body];
            }
        }
        $endObj = strpos($raw, 'endobj', $bodyStart);
        $body = trim(substr($raw, $bodyStart, ($endObj === false ? $bodyStart : $endObj) - $bodyStart));
        return ['objNum' => $objNum, 'gen' => (int)$hdr[2], 'dict' => null, 'isStream' => false, 'body' => $body];
    }

    private static function getPdfObjectBody(array &$pdfDoc, int $objNum): ?string
    {
        $info = $pdfDoc['objects'][$objNum] ?? null;
        if ($info === null) {
            return null;
        }
        if ($info['type'] === 1) {
            $obj = self::getRawPdfTopLevelObj($pdfDoc, $objNum);
            return $obj !== null ? ($obj['isStream'] ? $obj['dict'] : $obj['body']) : null;
        }
        $stmNum = $info['objStm'];
        if (!array_key_exists($stmNum, $pdfDoc['objStmCache'])) {
            $stmObj = self::getRawPdfTopLevelObj($pdfDoc, $stmNum);
            $map = null;
            if ($stmObj !== null && $stmObj['isStream']) {
                $decoded = self::decodePdfStreamData($stmObj['rawStream'], $stmObj['dict']);
                if ($decoded !== null && preg_match('/\/N\s+(\d+)/', $stmObj['dict'], $nm) && preg_match('/\/First\s+(\d+)/', $stmObj['dict'], $fm)) {
                    $n = (int)$nm[1];
                    $first = (int)$fm[1];
                    $nums = array_map('intval', preg_split('/\s+/', trim(substr($decoded, 0, $first))) ?: []);
                    $entries = [];
                    for ($i = 0; $i < $n && ($i * 2 + 1) < count($nums); $i++) {
                        $entries[] = ['objNum' => $nums[$i * 2], 'relOff' => $nums[$i * 2 + 1]];
                    }
                    $map = [];
                    $decLen = strlen($decoded);
                    for ($i = 0; $i < count($entries); $i++) {
                        $s = $first + $entries[$i]['relOff'];
                        $e = ($i + 1 < count($entries)) ? ($first + $entries[$i + 1]['relOff']) : $decLen;
                        $map[$entries[$i]['objNum']] = trim(substr($decoded, $s, max(0, $e - $s)));
                    }
                }
            }
            $pdfDoc['objStmCache'][$stmNum] = $map;
        }
        $map = $pdfDoc['objStmCache'][$stmNum];
        return is_array($map) ? ($map[$objNum] ?? null) : null;
    }

    private static function getPdfStreamDecoded(array &$pdfDoc, int $objNum): ?array
    {
        $obj = self::getRawPdfTopLevelObj($pdfDoc, $objNum);
        if ($obj === null || !$obj['isStream']) {
            return null;
        }
        $decoded = self::decodePdfStreamData($obj['rawStream'], $obj['dict']);
        if ($decoded === null) {
            return null;
        }
        return ['objNum' => $objNum, 'gen' => $obj['gen'], 'dict' => $obj['dict'], 'text' => $decoded];
    }

    private static function resolvePdfValue(array &$pdfDoc, ?string $str): ?string
    {
        if ($str === null) {
            return null;
        }
        $trimmed = trim($str);
        if (preg_match('/^(\d+)\s+\d+\s+R$/', $trimmed, $m)) {
            return self::getPdfObjectBody($pdfDoc, (int)$m[1]);
        }
        return $trimmed;
    }

    private static function hexToUtf8String(string $hex): string
    {
        $out = '';
        $len = strlen($hex);
        for ($i = 0; $i + 3 < $len; $i += 4) {
            $cp = (int)hexdec(substr($hex, $i, 4));
            if ($cp > 0) {
                $out .= mb_chr($cp, 'UTF-8');
            }
        }
        if ($out === '' && $len >= 2) {
            $cp = (int)hexdec($hex);
            if ($cp > 0) {
                $out = mb_chr($cp, 'UTF-8');
            }
        }
        return $out;
    }

    private static function parsePdfToUnicodeCMap(string $cmapText): array
    {
        $codeBytes = 2;
        if (preg_match('/begincodespacerange([\s\S]*?)endcodespacerange/', $cmapText, $csM)) {
            if (preg_match('/<([0-9A-Fa-f]+)>/', $csM[1], $fh)) {
                $codeBytes = max(1, intdiv(strlen($fh[1]), 2));
            }
        }
        $map = [];
        if (preg_match_all('/beginbfchar([\s\S]*?)endbfchar/', $cmapText, $blks)) {
            foreach ($blks[1] as $blk) {
                if (preg_match_all('/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/', $blk, $pairs, PREG_SET_ORDER)) {
                    foreach ($pairs as $p) {
                        $map[strtoupper($p[1])] = self::hexToUtf8String($p[2]);
                    }
                }
            }
        }
        if (preg_match_all('/beginbfrange([\s\S]*?)endbfrange/', $cmapText, $rBlks)) {
            foreach ($rBlks[1] as $blk) {
                if (preg_match_all('/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/', $blk, $rows, PREG_SET_ORDER)) {
                    foreach ($rows as $row) {
                        $start = (int)hexdec($row[1]);
                        $end = (int)hexdec($row[2]);
                        $width = strlen($row[1]);
                        preg_match_all('/<([0-9A-Fa-f]+)>/', $row[3], $tgts);
                        $targets = $tgts[1] ?? [];
                        for ($c = $start, $idx = 0; $c <= $end && $idx < count($targets); $c++, $idx++) {
                            $key = str_pad(strtoupper(dechex($c)), $width, '0', STR_PAD_LEFT);
                            $map[$key] = self::hexToUtf8String($targets[$idx]);
                        }
                    }
                }
                if (preg_match_all('/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/', $blk, $rows2, PREG_SET_ORDER)) {
                    foreach ($rows2 as $row) {
                        $start = (int)hexdec($row[1]);
                        $end = (int)hexdec($row[2]);
                        $width = strlen($row[1]);
                        $dst = (int)hexdec($row[3]);
                        for ($c = $start; $c <= $end; $c++, $dst++) {
                            $key = str_pad(strtoupper(dechex($c)), $width, '0', STR_PAD_LEFT);
                            $map[$key] = $dst > 0 ? mb_chr($dst, 'UTF-8') : '';
                        }
                    }
                }
            }
        }
        return ['codeBytes' => $codeBytes, 'map' => $map, 'diffMap' => null];
    }

    private static function buildPdfFontDecoder(array &$pdfDoc, string $fontRefOrDict): array
    {
        $dict = self::resolvePdfValue($pdfDoc, $fontRefOrDict);
        if ($dict === null) {
            return ['codeBytes' => 1, 'map' => null, 'diffMap' => null];
        }
        $toUniEntry = self::getPdfDictEntry($dict, 'ToUnicode');
        if ($toUniEntry !== null && preg_match('/^(\d+)\s+\d+\s+R$/', trim($toUniEntry), $rm)) {
            $st = self::getPdfStreamDecoded($pdfDoc, (int)$rm[1]);
            if ($st !== null) {
                return self::parsePdfToUnicodeCMap($st['text']);
            }
        }

        $codeBytes = (preg_match('/\/Subtype\s*\/Type0\b/', $dict) && preg_match('/\/Identity-[HV]\b/', $dict)) ? 2 : 1;
        $diffMap = null;
        $encEntry = self::getPdfDictEntry($dict, 'Encoding');
        if ($encEntry !== null) {
            $encDict = self::resolvePdfValue($pdfDoc, $encEntry);
            if ($encDict !== null && str_contains($encDict, '/Differences')) {
                $diffEntry = self::getPdfDictEntry($encDict, 'Differences');
                if ($diffEntry !== null) {
                    $glyphMap = [
                        'space' => ' ', 'exclam' => '!', 'quotedbl' => '"', 'numbersign' => '#', 'dollar' => '$', 'percent' => '%',
                        'ampersand' => '&', 'quotesingle' => "'", 'parenleft' => '(', 'parenright' => ')', 'asterisk' => '*',
                        'plus' => '+', 'comma' => ',', 'hyphen' => '-', 'minus' => '-', 'period' => '.', 'slash' => '/',
                        'zero' => '0', 'one' => '1', 'two' => '2', 'three' => '3', 'four' => '4', 'five' => '5', 'six' => '6', 'seven' => '7', 'eight' => '8', 'nine' => '9',
                        'colon' => ':', 'semicolon' => ';', 'less' => '<', 'equal' => '=', 'greater' => '>', 'question' => '?', 'at' => '@',
                        'bracketleft' => '[', 'backslash' => '\\', 'bracketright' => ']', 'asciicircum' => '^', 'underscore' => '_', 'grave' => '`',
                        'braceleft' => '{', 'bar' => '|', 'braceright' => '}', 'asciitilde' => '~', 'endash' => '-', 'emdash' => '-', 'bullet' => ' ',
                    ];
                    $diffMap = [];
                    $code = 0;
                    if (preg_match_all('/(\d+)|\/([A-Za-z0-9._-]+)/', substr($diffEntry, 1, -1), $toks, PREG_SET_ORDER)) {
                        foreach ($toks as $tok) {
                            if ($tok[1] !== '') {
                                $code = (int)$tok[1];
                            } elseif (!empty($tok[2])) {
                                $name = $tok[2];
                                if (strlen($name) === 1) {
                                    $diffMap[$code] = $name;
                                } elseif (isset($glyphMap[$name])) {
                                    $diffMap[$code] = $glyphMap[$name];
                                }
                                $code++;
                            }
                        }
                    }
                }
            }
        }
        return ['codeBytes' => $codeBytes, 'map' => null, 'diffMap' => $diffMap];
    }

    private static function parsePdfLiteralBytes(string $litToken): array
    {
        $bytes = [];
        $i = 1;
        $end = strlen($litToken) - 1;
        while ($i < $end) {
            $ch = $litToken[$i];
            if ($ch === '\\') {
                $i++;
                if ($i >= $end) {
                    break;
                }
                $n = $litToken[$i];
                if ($n === 'n') { $bytes[] = 10; $i++; }
                elseif ($n === 'r') { $bytes[] = 13; $i++; }
                elseif ($n === 't') { $bytes[] = 9; $i++; }
                elseif ($n === 'b') { $bytes[] = 8; $i++; }
                elseif ($n === 'f') { $bytes[] = 12; $i++; }
                elseif ($n === "\r") { $i++; if ($i < $end && $litToken[$i] === "\n") { $i++; } }
                elseif ($n === "\n") { $i++; }
                elseif ($n >= '0' && $n <= '7') {
                    $oct = $n;
                    $i++;
                    if ($i < $end && $litToken[$i] >= '0' && $litToken[$i] <= '7') { $oct .= $litToken[$i++]; }
                    if ($i < $end && $litToken[$i] >= '0' && $litToken[$i] <= '7') { $oct .= $litToken[$i++]; }
                    $bytes[] = octdec($oct) & 0xFF;
                } else {
                    $bytes[] = ord($n) & 0xFF;
                    $i++;
                }
            } else {
                $bytes[] = ord($ch) & 0xFF;
                $i++;
            }
        }
        return $bytes;
    }

    private static function encodePdfLiteralBytes(array $bytes): string
    {
        $out = '(';
        foreach ($bytes as $b) {
            if ($b === 0x28) { $out .= '\\('; }
            elseif ($b === 0x29) { $out .= '\\)'; }
            elseif ($b === 0x5C) { $out .= '\\\\'; }
            elseif ($b === 0x0A) { $out .= '\\n'; }
            elseif ($b === 0x0D) { $out .= '\\r'; }
            elseif ($b === 0x09) { $out .= '\\t'; }
            elseif ($b < 0x20 || $b > 0x7E) { $out .= '\\' . str_pad(decoct($b), 3, '0', STR_PAD_LEFT); }
            else { $out .= chr($b); }
        }
        return $out . ')';
    }

    private static function decodePdfStringToGlyphs(array $token, array $fontDecoder): array
    {
        $isHex = $token['type'] === 'hex';
        $bytes = [];
        if ($isHex) {
            $clean = (string)preg_replace('/\s+/', '', substr($token['raw'], 1, -1));
            if (strlen($clean) % 2 === 1) {
                $clean .= '0';
            }
            $clen = strlen($clean);
            for ($i = 0; $i < $clen; $i += 2) {
                $bytes[] = (int)hexdec(substr($clean, $i, 2));
            }
        } else {
            $bytes = self::parsePdfLiteralBytes($token['raw']);
        }
        $step = (($fontDecoder['codeBytes'] ?? 1) === 2 && count($bytes) >= 2) ? 2 : 1;
        $glyphs = [];
        $bCount = count($bytes);
        $map = $fontDecoder['map'] ?? null;
        $diffMap = $fontDecoder['diffMap'] ?? null;
        for ($i = 0; $i < $bCount; $i += $step) {
            $unitBytes = array_slice($bytes, $i, $step);
            $hexKey = '';
            foreach ($unitBytes as $ub) {
                $hexKey .= str_pad(strtoupper(dechex($ub)), 2, '0', STR_PAD_LEFT);
            }
            $text = '';
            if (is_array($map) && array_key_exists($hexKey, $map)) {
                $text = $map[$hexKey];
            } elseif ($step === 1 && is_array($diffMap) && array_key_exists($unitBytes[0], $diffMap)) {
                $text = $diffMap[$unitBytes[0]];
            } elseif ($step === 1) {
                $b = $unitBytes[0];
                $text = ($b >= 0x20 && $b <= 0x7E) ? chr($b) : '';
            } else {
                $code = ($unitBytes[0] << 8) | ($unitBytes[1] ?? 0);
                $text = ($code >= 0x20 && $code <= 0x7E) ? chr($code) : '';
            }
            $glyphs[] = ['isHex' => $isHex, 'bytes' => $unitBytes, 'text' => $text, 'redacted' => false];
        }
        return $glyphs;
    }

    private static function tokenizePdfContentStream(string $stream): array
    {
        $tokens = [];
        $len = strlen($stream);
        $i = 0;
        $delims = '()<>[]{}/%';
        while ($i < $len) {
            $ch = $stream[$i];
            if (ctype_space($ch)) { $i++; continue; }
            if ($ch === '%') {
                while ($i < $len && $stream[$i] !== "\n" && $stream[$i] !== "\r") { $i++; }
                continue;
            }
            $start = $i;
            if ($ch === '(') {
                $i++;
                $depth = 1;
                while ($i < $len && $depth > 0) {
                    if ($stream[$i] === '\\') { $i += 2; continue; }
                    if ($stream[$i] === '(') { $depth++; } elseif ($stream[$i] === ')') { $depth--; }
                    $i++;
                }
                $tokens[] = ['type' => 'str', 'raw' => substr($stream, $start, $i - $start), 'start' => $start, 'end' => $i];
                continue;
            }
            if ($ch === '<') {
                if ($i + 1 < $len && $stream[$i + 1] === '<') {
                    $depth = 0;
                    while ($i < $len) {
                        if ($stream[$i] === '(') {
                            $i++;
                            $pd = 1;
                            while ($i < $len && $pd > 0) {
                                if ($stream[$i] === '\\') { $i += 2; continue; }
                                if ($stream[$i] === '(') { $pd++; } elseif ($stream[$i] === ')') { $pd--; }
                                $i++;
                            }
                            continue;
                        }
                        if ($i + 1 < $len && $stream[$i] === '<' && $stream[$i + 1] === '<') { $depth++; $i += 2; continue; }
                        if ($i + 1 < $len && $stream[$i] === '>' && $stream[$i + 1] === '>') { $depth--; $i += 2; if ($depth === 0) { break; } continue; }
                        $i++;
                    }
                    $tokens[] = ['type' => 'dict', 'raw' => substr($stream, $start, $i - $start), 'start' => $start, 'end' => $i];
                } else {
                    $i++;
                    while ($i < $len && $stream[$i] !== '>') { $i++; }
                    if ($i < $len) { $i++; }
                    $tokens[] = ['type' => 'hex', 'raw' => substr($stream, $start, $i - $start), 'start' => $start, 'end' => $i];
                }
                continue;
            }
            if ($ch === '[') {
                $i++;
                $items = [];
                while ($i < $len) {
                    while ($i < $len && ctype_space($stream[$i])) { $i++; }
                    if ($i >= $len) { break; }
                    if ($stream[$i] === ']') { $i++; break; }
                    $s = $i;
                    if ($stream[$i] === '(') {
                        $i++;
                        $pd = 1;
                        while ($i < $len && $pd > 0) {
                            if ($stream[$i] === '\\') { $i += 2; continue; }
                            if ($stream[$i] === '(') { $pd++; } elseif ($stream[$i] === ')') { $pd--; }
                            $i++;
                        }
                        $items[] = ['type' => 'str', 'raw' => substr($stream, $s, $i - $s), 'start' => $s, 'end' => $i];
                    } elseif ($stream[$i] === '<') {
                        $i++;
                        while ($i < $len && $stream[$i] !== '>') { $i++; }
                        if ($i < $len) { $i++; }
                        $items[] = ['type' => 'hex', 'raw' => substr($stream, $s, $i - $s), 'start' => $s, 'end' => $i];
                    } elseif ($stream[$i] === '%') {
                        while ($i < $len && $stream[$i] !== "\n" && $stream[$i] !== "\r") { $i++; }
                    } else {
                        while ($i < $len && !ctype_space($stream[$i]) && !str_contains($delims, $stream[$i])) { $i++; }
                        $rawTok = substr($stream, $s, $i - $s);
                        if ($rawTok !== '') {
                            $items[] = ['type' => 'num', 'raw' => $rawTok, 'val' => (float)$rawTok, 'start' => $s, 'end' => $i];
                        } else {
                            $i++;
                        }
                    }
                }
                $tokens[] = ['type' => 'arr', 'items' => $items, 'raw' => substr($stream, $start, $i - $start), 'start' => $start, 'end' => $i];
                continue;
            }
            if ($ch === '/') {
                $i++;
                while ($i < $len && !ctype_space($stream[$i]) && !str_contains($delims, $stream[$i])) { $i++; }
                $tokens[] = ['type' => 'name', 'raw' => substr($stream, $start, $i - $start), 'start' => $start, 'end' => $i];
                continue;
            }
            while ($i < $len && !ctype_space($stream[$i]) && !str_contains($delims, $stream[$i])) { $i++; }
            $word = substr($stream, $start, $i - $start);
            if ($word === '') { $i++; continue; }
            if (preg_match('/^[+-]?(?:\d+\.?\d*|\.\d+)$/', $word)) {
                $tokens[] = ['type' => 'num', 'raw' => $word, 'val' => (float)$word, 'start' => $start, 'end' => $i];
            } else {
                $tokens[] = ['type' => 'op', 'raw' => $word, 'start' => $start, 'end' => $i];
            }
        }
        return $tokens;
    }

    private static function mulMat(array $m1, array $m2): array
    {
        return [
            $m1[0] * $m2[0] + $m1[1] * $m2[2],
            $m1[0] * $m2[1] + $m1[1] * $m2[3],
            $m1[2] * $m2[0] + $m1[3] * $m2[2],
            $m1[2] * $m2[1] + $m1[3] * $m2[3],
            $m1[4] * $m2[0] + $m1[5] * $m2[2] + $m2[4],
            $m1[4] * $m2[1] + $m1[5] * $m2[3] + $m2[5],
        ];
    }

    private static function applyMat(array $m, float $x, float $y): array
    {
        return [$m[0] * $x + $m[2] * $y + $m[4], $m[1] * $x + $m[3] * $y + $m[5]];
    }

    private static function cmykToRgb(float $c, float $m, float $y, float $k): array
    {
        return [(1.0 - $c) * (1.0 - $k), (1.0 - $m) * (1.0 - $k), (1.0 - $y) * (1.0 - $k)];
    }

    private static function fmtPdfRgb(array $rgb): string
    {
        $parts = [];
        foreach ($rgb as $v) {
            $parts[] = number_format(max(0.0, min(1.0, (float)$v)), 4, '.', '');
        }
        return implode(' ', $parts);
    }

    private static function findLocalPdfBackgroundRgb(array $filledRects, float $px, float $py, float $fontSize): array
    {
        $probeY = [$py, $py + $fontSize * 0.35, $py - $fontSize * 0.35];
        for ($i = count($filledRects) - 1; $i >= 0; $i--) {
            $r = $filledRects[$i];
            if ($px >= $r['minX'] - 2.0 && $px <= $r['maxX'] + 2.0) {
                foreach ($probeY as $y) {
                    if ($y >= $r['minY'] - 2.0 && $y <= $r['maxY'] + 2.0) {
                        return $r['rgb'];
                    }
                }
            }
        }
        return [1.0, 1.0, 1.0];
    }

    private static function createInitialPdfGState(): array
    {
        return [
            'ctm' => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            'fillRgb' => [0.0, 0.0, 0.0],
            'strokeRgb' => [0.0, 0.0, 0.0],
            'fillOp' => '0 g',
            'strokeOp' => '0 G',
            'fillCs' => '/DeviceGray',
            'strokeCs' => '/DeviceGray',
            'fontName' => '',
            'fontSize' => 10.0,
            'leading' => 0.0,
        ];
    }

    private static function parsePdfStreamTextOps(string $streamText, array $fontDecoders, array &$gs, array &$filledRects): array
    {
        $tokens = self::tokenizePdfContentStream($streamText);
        $stack = [];
        $tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        $tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        $pathPts = [];
        $operands = [];
        $textOps = [];

        foreach ($tokens as $tok) {
            if ($tok['type'] !== 'op') {
                $operands[] = $tok;
                continue;
            }
            $op = $tok['raw'];
            $nums = [];
            foreach ($operands as $o) {
                if ($o['type'] === 'num') {
                    $nums[] = (float)$o['val'];
                }
            }
            $nCount = count($nums);

            if ($op === 'q') {
                $stack[] = $gs;
            } elseif ($op === 'Q') {
                if (!empty($stack)) {
                    $gs = array_pop($stack);
                }
            } elseif ($op === 'cm' && $nCount >= 6) {
                $gs['ctm'] = self::mulMat(array_slice($nums, -6), $gs['ctm']);
            } elseif ($op === 'g' && $nCount >= 1) {
                $v = $nums[$nCount - 1];
                $gs['fillCs'] = '/DeviceGray';
                $gs['fillRgb'] = [$v, $v, $v];
                $gs['fillOp'] = "{$v} g";
            } elseif ($op === 'G' && $nCount >= 1) {
                $v = $nums[$nCount - 1];
                $gs['strokeCs'] = '/DeviceGray';
                $gs['strokeRgb'] = [$v, $v, $v];
                $gs['strokeOp'] = "{$v} G";
            } elseif ($op === 'rg' && $nCount >= 3) {
                $c = array_slice($nums, -3);
                $gs['fillCs'] = '/DeviceRGB';
                $gs['fillRgb'] = $c;
                $gs['fillOp'] = "{$c[0]} {$c[1]} {$c[2]} rg";
            } elseif ($op === 'RG' && $nCount >= 3) {
                $c = array_slice($nums, -3);
                $gs['strokeCs'] = '/DeviceRGB';
                $gs['strokeRgb'] = $c;
                $gs['strokeOp'] = "{$c[0]} {$c[1]} {$c[2]} RG";
            } elseif ($op === 'k' && $nCount >= 4) {
                $c = array_slice($nums, -4);
                $gs['fillCs'] = '/DeviceCMYK';
                $gs['fillRgb'] = self::cmykToRgb($c[0], $c[1], $c[2], $c[3]);
                $gs['fillOp'] = "{$c[0]} {$c[1]} {$c[2]} {$c[3]} k";
            } elseif ($op === 'K' && $nCount >= 4) {
                $c = array_slice($nums, -4);
                $gs['strokeCs'] = '/DeviceCMYK';
                $gs['strokeRgb'] = self::cmykToRgb($c[0], $c[1], $c[2], $c[3]);
                $gs['strokeOp'] = "{$c[0]} {$c[1]} {$c[2]} {$c[3]} K";
            } elseif ($op === 'cs') {
                foreach ($operands as $o) {
                    if ($o['type'] === 'name') { $gs['fillCs'] = $o['raw']; break; }
                }
            } elseif ($op === 'CS') {
                foreach ($operands as $o) {
                    if ($o['type'] === 'name') { $gs['strokeCs'] = $o['raw']; break; }
                }
            } elseif ($op === 'sc' || $op === 'scn') {
                $rawArgs = implode(' ', array_map(static fn($o) => $o['raw'], $operands));
                if ($nCount === 1) { $gs['fillRgb'] = [$nums[0], $nums[0], $nums[0]]; }
                elseif ($nCount === 3) { $gs['fillRgb'] = $nums; }
                elseif ($nCount === 4) { $gs['fillRgb'] = self::cmykToRgb($nums[0], $nums[1], $nums[2], $nums[3]); }
                if ($rawArgs !== '') { $gs['fillOp'] = "{$gs['fillCs']} cs {$rawArgs} {$op}"; }
            } elseif ($op === 'SC' || $op === 'SCN') {
                $rawArgs = implode(' ', array_map(static fn($o) => $o['raw'], $operands));
                if ($nCount === 1) { $gs['strokeRgb'] = [$nums[0], $nums[0], $nums[0]]; }
                elseif ($nCount === 3) { $gs['strokeRgb'] = $nums; }
                elseif ($nCount === 4) { $gs['strokeRgb'] = self::cmykToRgb($nums[0], $nums[1], $nums[2], $nums[3]); }
                if ($rawArgs !== '') { $gs['strokeOp'] = "{$gs['strokeCs']} CS {$rawArgs} {$op}"; }
            } elseif ($op === 're' && $nCount >= 4) {
                [$rx, $ry, $rw, $rh] = array_slice($nums, -4);
                $pathPts[] = self::applyMat($gs['ctm'], $rx, $ry);
                $pathPts[] = self::applyMat($gs['ctm'], $rx + $rw, $ry);
                $pathPts[] = self::applyMat($gs['ctm'], $rx + $rw, $ry + $rh);
                $pathPts[] = self::applyMat($gs['ctm'], $rx, $ry + $rh);
            } elseif (($op === 'm' || $op === 'l' || $op === 'c' || $op === 'v' || $op === 'y') && $nCount >= 2) {
                $pathPts[] = self::applyMat($gs['ctm'], $nums[$nCount - 2], $nums[$nCount - 1]);
            } elseif (in_array($op, ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*'], true)) {
                if (count($pathPts) >= 2) {
                    $minX = INF; $minY = INF; $maxX = -INF; $maxY = -INF;
                    foreach ($pathPts as [$px, $py]) {
                        if ($px < $minX) { $minX = $px; }
                        if ($py < $minY) { $minY = $py; }
                        if ($px > $maxX) { $maxX = $px; }
                        if ($py > $maxY) { $maxY = $py; }
                    }
                    if (($maxX - $minX) > 10.0 && ($maxY - $minY) > 8.0) {
                        $filledRects[] = ['minX' => $minX, 'minY' => $minY, 'maxX' => $maxX, 'maxY' => $maxY, 'rgb' => $gs['fillRgb']];
                    }
                }
                $pathPts = [];
            } elseif ($op === 'S' || $op === 's' || $op === 'n') {
                $pathPts = [];
            } elseif ($op === 'BT') {
                $tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
                $tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
            } elseif ($op === 'Tf') {
                foreach ($operands as $o) {
                    if ($o['type'] === 'name') { $gs['fontName'] = $o['raw']; break; }
                }
                if ($nCount > 0) {
                    $gs['fontSize'] = abs($nums[$nCount - 1]) ?: 10.0;
                }
            } elseif ($op === 'TL' && $nCount > 0) {
                $gs['leading'] = $nums[$nCount - 1];
            } elseif ($op === 'Tm' && $nCount >= 6) {
                $tm = array_slice($nums, -6);
                $tlm = $tm;
            } elseif (($op === 'Td' || $op === 'TD') && $nCount >= 2) {
                $tx = $nums[$nCount - 2];
                $ty = $nums[$nCount - 1];
                if ($op === 'TD') { $gs['leading'] = -$ty; }
                $tlm = self::mulMat([1.0, 0.0, 0.0, 1.0, $tx, $ty], $tlm);
                $tm = $tlm;
            } elseif ($op === 'T*') {
                $tlm = self::mulMat([1.0, 0.0, 0.0, 1.0, 0.0, -$gs['leading']], $tlm);
                $tm = $tlm;
            } elseif ($op === 'Tj' || $op === 'TJ' || $op === "'" || $op === '"') {
                if ($op === "'" || $op === '"') {
                    $tlm = self::mulMat([1.0, 0.0, 0.0, 1.0, 0.0, -$gs['leading']], $tlm);
                    $tm = $tlm;
                }
                if (!empty($operands)) {
                    $opStart = $operands[0]['start'];
                    $opEnd = $tok['end'];
                    $decoder = $fontDecoders[$gs['fontName']] ?? ['codeBytes' => 1, 'map' => null, 'diffMap' => null];
                    [$pageX, $pageY] = self::applyMat($gs['ctm'], $tm[4], $tm[5]);
                    $effScale = hypot($gs['ctm'][0], $gs['ctm'][1]) * hypot($tm[0], $tm[1]);
                    $effFontSize = max(4.0, $gs['fontSize'] * ($effScale ?: 1.0));
                    $bgRgb = self::findLocalPdfBackgroundRgb($filledRects, $pageX, $pageY, $effFontSize);

                    $elements = [];
                    $lastOp = $operands[count($operands) - 1];
                    if ($op === 'TJ') {
                        if ($lastOp['type'] === 'arr') {
                            foreach ($lastOp['items'] as $item) {
                                if ($item['type'] === 'str' || $item['type'] === 'hex') {
                                    foreach (self::decodePdfStringToGlyphs($item, $decoder) as $g) {
                                        $elements[] = ['kind' => 'glyph'] + $g;
                                    }
                                } elseif ($item['type'] === 'num') {
                                    $elements[] = ['kind' => 'kern', 'raw' => $item['raw'], 'val' => $item['val']];
                                }
                            }
                        }
                    } elseif ($lastOp['type'] === 'str' || $lastOp['type'] === 'hex') {
                        foreach (self::decodePdfStringToGlyphs($lastOp, $decoder) as $g) {
                            $elements[] = ['kind' => 'glyph'] + $g;
                        }
                    }

                    if (!empty($elements)) {
                        $quoteArgs = ($op === '"' && count($operands) >= 2) ? [$operands[0]['raw'], $operands[1]['raw']] : null;
                        $textOps[] = [
                            'op' => $op,
                            'opStart' => $opStart,
                            'opEnd' => $opEnd,
                            'quoteArgs' => $quoteArgs,
                            'pageX' => $pageX,
                            'pageY' => $pageY,
                            'effFontSize' => $effFontSize,
                            'bgRgb' => $bgRgb,
                            'fillOp' => $gs['fillOp'],
                            'strokeOp' => $gs['strokeOp'],
                            'elements' => $elements,
                        ];
                    }
                }
            }

            $operands = [];
        }

        return $textOps;
    }

    private static function groupPdfTextOpsIntoLines(array $textOps): array
    {
        $lines = [];
        $curIdx = -1;
        foreach ($textOps as $idx => $op) {
            $tol = max(2.5, $op['effFontSize'] * 0.25);
            if ($curIdx < 0 || abs($op['pageY'] - $lines[$curIdx]['pageY']) > $tol) {
                $lines[] = ['pageY' => $op['pageY'], 'opIndices' => [$idx]];
                $curIdx = count($lines) - 1;
            } else {
                $lines[$curIdx]['opIndices'][] = $idx;
            }
        }
        return $lines;
    }

    private static function buildPdfLineTextAndMap(array $textOps, array $opIndices): array
    {
        $text = '';
        $byteOwners = [];
        foreach ($opIndices as $posIdx => $opIdx) {
            $op = $textOps[$opIdx];
            if ($posIdx > 0 && $text !== '' && !preg_match('/\s$/', $text)) {
                $prev = $textOps[$opIndices[$posIdx - 1]];
                if (abs($op['pageX'] - $prev['pageX']) > max(2.0, $op['effFontSize'] * 0.18)) {
                    $byteOwners[strlen($text)] = null;
                    $text .= ' ';
                }
            }
            foreach ($op['elements'] as $elIdx => $el) {
                if ($el['kind'] === 'kern') {
                    if ($el['val'] < -160 && $text !== '' && !preg_match('/\s$/', $text)) {
                        $byteOwners[strlen($text)] = null;
                        $text .= ' ';
                    }
                } elseif ($el['kind'] === 'glyph' && $el['text'] !== '') {
                    $bLen = strlen($el['text']);
                    $baseOff = strlen($text);
                    for ($bi = 0; $bi < $bLen; $bi++) {
                        $byteOwners[$baseOff + $bi] = [$opIdx, $elIdx];
                    }
                    $text .= $el['text'];
                }
            }
        }
        return ['text' => $text, 'byteOwners' => $byteOwners];
    }

    private static function serializePdfElements(array $elements, bool $preferArray): string
    {
        $emitRun = static function (array $glyphs): string {
            if (empty($glyphs)) {
                return '';
            }
            if ($glyphs[0]['isHex']) {
                $hex = '';
                foreach ($glyphs as $g) {
                    foreach ($g['bytes'] as $b) {
                        $hex .= str_pad(strtoupper(dechex($b)), 2, '0', STR_PAD_LEFT);
                    }
                }
                return "<{$hex}>";
            }
            $allBytes = [];
            foreach ($glyphs as $g) {
                foreach ($g['bytes'] as $b) {
                    $allBytes[] = $b;
                }
            }
            return self::encodePdfLiteralBytes($allBytes);
        };

        if (!$preferArray && !empty($elements)) {
            $allGlyphs = true;
            $firstHex = $elements[0]['isHex'] ?? false;
            $allSame = true;
            foreach ($elements as $e) {
                if ($e['kind'] !== 'glyph') { $allGlyphs = false; break; }
                if ($e['isHex'] !== $firstHex) { $allSame = false; }
            }
            if ($allGlyphs && $allSame) {
                return $emitRun($elements) . ' Tj';
            }
        }

        $parts = [];
        $buf = [];
        $flushBuf = static function () use (&$buf, &$parts, $emitRun): void {
            if (empty($buf)) {
                return;
            }
            $parts[] = $emitRun($buf);
            $buf = [];
        };
        foreach ($elements as $el) {
            if ($el['kind'] === 'kern') {
                $flushBuf();
                $parts[] = $el['raw'];
            } else {
                if (!empty($buf) && $buf[0]['isHex'] !== $el['isHex']) {
                    $flushBuf();
                }
                $buf[] = $el;
            }
        }
        $flushBuf();
        return '[' . implode('', $parts) . '] TJ';
    }

    private static function rewritePdfTextOpWithBgColor(array $op): string
    {
        $slices = [];
        $curIdx = -1;
        foreach ($op['elements'] as $el) {
            if ($el['kind'] === 'kern') {
                if ($curIdx < 0) {
                    $slices[] = ['redacted' => false, 'elements' => []];
                    $curIdx = 0;
                }
                $slices[$curIdx]['elements'][] = $el;
            } else {
                if ($curIdx < 0 || $slices[$curIdx]['redacted'] !== $el['redacted']) {
                    $slices[] = ['redacted' => $el['redacted'], 'elements' => [$el]];
                    $curIdx = count($slices) - 1;
                } else {
                    $slices[$curIdx]['elements'][] = $el;
                }
            }
        }

        $bgStr = self::fmtPdfRgb($op['bgRgb']);
        $preferArray = $op['op'] === 'TJ';
        $out = [];
        if ($op['op'] === "'") {
            $out[] = 'T*';
        } elseif ($op['op'] === '"' && !empty($op['quoteArgs']) && count($op['quoteArgs']) >= 2) {
            $out[] = "{$op['quoteArgs'][0]} Tw {$op['quoteArgs'][1]} Tc T*";
        }
        foreach ($slices as $sl) {
            $rendered = self::serializePdfElements($sl['elements'], $preferArray);
            if ($sl['redacted']) {
                $out[] = "{$bgStr} rg {$bgStr} RG {$rendered} {$op['fillOp']} {$op['strokeOp']}";
            } else {
                $out[] = $rendered;
            }
        }
        return implode("\n", $out);
    }

    private static function collectPdfPages(array &$pdfDoc): array
    {
        $rootEntry = self::getPdfDictEntry($pdfDoc['trailerDict'], 'Root');
        if ($rootEntry === null) {
            return [];
        }
        $catalogDict = self::resolvePdfValue($pdfDoc, $rootEntry);
        if ($catalogDict === null) {
            return [];
        }
        $pagesRef = self::getPdfDictEntry($catalogDict, 'Pages');
        if ($pagesRef === null) {
            return [];
        }

        $pages = [];
        $visited = [];
        $visit = static function (?string $refOrDict, ?string $inhRes, ?string $inhMediaBox) use (&$visit, &$pdfDoc, &$pages, &$visited): void {
            if ($refOrDict === null) {
                return;
            }
            $objNum = null;
            if (preg_match('/^(\d+)\s+\d+\s+R$/', trim($refOrDict), $rm)) {
                $objNum = (int)$rm[1];
                if (isset($visited[$objNum])) {
                    return;
                }
                $visited[$objNum] = true;
            }
            $dict = self::resolvePdfValue($pdfDoc, $refOrDict);
            if ($dict === null) {
                return;
            }
            $res = self::getPdfDictEntry($dict, 'Resources') ?? $inhRes;
            $mediaBox = self::getPdfDictEntry($dict, 'MediaBox') ?? $inhMediaBox;
            $typeEntry = self::getPdfDictEntry($dict, 'Type');
            if ($typeEntry === '/Pages') {
                $kidsStr = self::resolvePdfValue($pdfDoc, self::getPdfDictEntry($dict, 'Kids'));
                if ($kidsStr !== null && preg_match_all('/(\d+\s+\d+\s+R)/', $kidsStr, $km)) {
                    foreach ($km[1] as $kidRef) {
                        $visit($kidRef, $res, $mediaBox);
                    }
                }
            } elseif ($typeEntry === '/Page' && $objNum !== null) {
                $pages[] = ['objNum' => $objNum, 'dict' => $dict, 'resourcesEntry' => $res, 'mediaBox' => $mediaBox];
            }
        };

        $visit($pagesRef, null, '[0 0 595.28 841.89]');
        return $pages;
    }

    private static function buildPdfFontDecodersForResources(array &$pdfDoc, ?string $resourcesEntry): array
    {
        $decoders = [];
        $resDict = self::resolvePdfValue($pdfDoc, $resourcesEntry);
        if ($resDict === null) {
            return $decoders;
        }
        $fontDict = self::resolvePdfValue($pdfDoc, self::getPdfDictEntry($resDict, 'Font'));
        if ($fontDict === null) {
            return $decoders;
        }
        $trimmed = trim($fontDict);
        $inner = (str_starts_with($trimmed, '<<') && str_ends_with($trimmed, '>>')) ? substr($trimmed, 2, -2) : $trimmed;
        if (preg_match_all('/(\/[A-Za-z0-9._+-]+)\s+(\d+\s+\d+\s+R)/', $inner, $fm, PREG_SET_ORDER)) {
            foreach ($fm as $m) {
                $decoders[$m[1]] = self::buildPdfFontDecoder($pdfDoc, $m[2]);
            }
        }
        return $decoders;
    }

    private static function extractPdfStreamRefIds(array &$pdfDoc, ?string $contentsEntry): array
    {
        $refs = [];
        if ($contentsEntry === null) {
            return $refs;
        }
        $trimmed = trim($contentsEntry);
        if (preg_match('/^(\d+)\s+\d+\s+R$/', $trimmed, $m)) {
            $refId = (int)$m[1];
            if (self::getPdfStreamDecoded($pdfDoc, $refId) !== null) {
                $refs[] = $refId;
            } else {
                $arr = self::getPdfObjectBody($pdfDoc, $refId);
                if ($arr !== null && str_starts_with(trim($arr), '[') && preg_match_all('/(\d+)\s+\d+\s+R/', $arr, $rm)) {
                    foreach ($rm[1] as $idStr) {
                        $refs[] = (int)$idStr;
                    }
                }
            }
        } elseif (str_starts_with($trimmed, '[') && preg_match_all('/(\d+)\s+\d+\s+R/', $trimmed, $rm)) {
            foreach ($rm[1] as $idStr) {
                $refs[] = (int)$idStr;
            }
        }
        return $refs;
    }

    private static function extractPdfTextWithCMap(string $pdfBinary): string
    {
        $pdfDoc = self::parsePdfDocument($pdfBinary);
        if ($pdfDoc === null) {
            return '';
        }
        $pages = self::collectPdfPages($pdfDoc);
        if (empty($pages)) {
            return '';
        }
        $allLines = [];
        foreach ($pages as $page) {
            $decoders = self::buildPdfFontDecodersForResources($pdfDoc, $page['resourcesEntry']);
            $streamIds = self::extractPdfStreamRefIds($pdfDoc, self::getPdfDictEntry($page['dict'], 'Contents'));
            $gs = self::createInitialPdfGState();
            $filledRects = [];
            foreach ($streamIds as $sId) {
                $st = self::getPdfStreamDecoded($pdfDoc, $sId);
                if ($st === null) {
                    continue;
                }
                $ops = self::parsePdfStreamTextOps($st['text'], $decoders, $gs, $filledRects);
                foreach (self::groupPdfTextOpsIntoLines($ops) as $line) {
                    $built = self::buildPdfLineTextAndMap($ops, $line['opIndices']);
                    if (trim($built['text']) !== '') {
                        $allLines[] = trim($built['text']);
                    }
                }
            }
        }
        return implode("\n", $allLines);
    }

    private static function makeFlatePdfStreamObj(string $data, string $extraDictEntries = ''): string
    {
        $comp = gzcompress($data, 6);
        $len = strlen($comp);
        $extra = $extraDictEntries !== '' ? (' ' . $extraDictEntries) : '';
        return "<< /Filter /FlateDecode /Length {$len}{$extra} >>\nstream\n{$comp}\nendstream";
    }

    private static function buildPdfIncrementalUpdate(array $pdfDoc, array $updatedObjects): string
    {
        if (empty($updatedObjects)) {
            return $pdfDoc['raw'];
        }
        ksort($updatedObjects, SORT_NUMERIC);
        $sortedIds = array_keys($updatedObjects);

        $out = $pdfDoc['raw'];
        if ($out !== '' && $out[strlen($out) - 1] !== "\n") {
            $out .= "\n";
        }

        $offsets = [];
        foreach ($sortedIds as $id) {
            $offsets[$id] = strlen($out);
            $out .= "{$id} 0 obj\n{$updatedObjects[$id]}\nendobj\n";
        }

        $newSize = max($pdfDoc['maxObjSize'], $sortedIds[count($sortedIds) - 1] + 1);
        $rootEntry = self::getPdfDictEntry($pdfDoc['trailerDict'], 'Root');
        $infoEntry = self::getPdfDictEntry($pdfDoc['trailerDict'], 'Info');
        $idEntry = self::getPdfDictEntry($pdfDoc['trailerDict'], 'ID');

        if (!$pdfDoc['usesXRefStream']) {
            $xrefPos = strlen($out);
            $xref = "xref\n";
            $i = 0;
            $n = count($sortedIds);
            while ($i < $n) {
                $j = $i;
                while ($j + 1 < $n && $sortedIds[$j + 1] === $sortedIds[$j] + 1) {
                    $j++;
                }
                $startId = $sortedIds[$i];
                $count = $j - $i + 1;
                $xref .= "{$startId} {$count}\n";
                for ($k = $i; $k <= $j; $k++) {
                    $xref .= sprintf("%010d 00000 n \n", $offsets[$sortedIds[$k]]);
                }
                $i = $j + 1;
            }
            $tr = "<< /Size {$newSize} /Prev {$pdfDoc['latestStartXref']}";
            if ($rootEntry !== null) { $tr .= " /Root {$rootEntry}"; }
            if ($infoEntry !== null) { $tr .= " /Info {$infoEntry}"; }
            if ($idEntry !== null) { $tr .= " /ID {$idEntry}"; }
            $tr .= ' >>';
            $out .= $xref . "trailer\n{$tr}\nstartxref\n{$xrefPos}\n%%EOF\n";
        } else {
            $xrefObjId = $newSize;
            $newSize = $xrefObjId + 1;
            $xrefPos = strlen($out);
            $allIds = $sortedIds;
            $allIds[] = $xrefObjId;
            $offsets[$xrefObjId] = $xrefPos;

            $indexPairs = [];
            $xrefData = '';
            $i = 0;
            $n = count($allIds);
            while ($i < $n) {
                $j = $i;
                while ($j + 1 < $n && $allIds[$j + 1] === $allIds[$j] + 1) {
                    $j++;
                }
                $indexPairs[] = $allIds[$i];
                $indexPairs[] = $j - $i + 1;
                for ($k = $i; $k <= $j; $k++) {
                    $xrefData .= pack('CNn', 1, $offsets[$allIds[$k]], 0);
                }
                $i = $j + 1;
            }
            $idxStr = implode(' ', $indexPairs);
            $xLen = strlen($xrefData);
            $dict = "<< /Type /XRef /Size {$newSize} /Prev {$pdfDoc['latestStartXref']} /W [1 4 2] /Index [{$idxStr}] /Length {$xLen}";
            if ($rootEntry !== null) { $dict .= " /Root {$rootEntry}"; }
            if ($infoEntry !== null) { $dict .= " /Info {$infoEntry}"; }
            if ($idEntry !== null) { $dict .= " /ID {$idEntry}"; }
            $dict .= ' >>';
            $out .= "{$xrefObjId} 0 obj\n{$dict}\nstream\n{$xrefData}\nendstream\nendobj\nstartxref\n{$xrefPos}\n%%EOF\n";
        }
        return $out;
    }

    private static function redactPdfInPlace(string $pdfBinary, array $nameInfo, array &$stats, ?string $logoPngPath = null, bool $removePersonalDetails = true): ?string
    {
        $pdfDoc = self::parsePdfDocument($pdfBinary);
        if ($pdfDoc === null) {
            return null;
        }
        $pages = self::collectPdfPages($pdfDoc);
        if (empty($pages)) {
            return null;
        }

        $updatedObjects = [];
        $nextObjId = $pdfDoc['maxObjSize'];
        $allocId = static function () use (&$nextObjId): int {
            return $nextObjId++;
        };
        $processedStreams = [];

        $redactStreamById = static function (int $streamId, array $fontDecoders, array &$gs, array &$filledRects, string $extraDict = '') use (&$pdfDoc, &$processedStreams, &$updatedObjects, $nameInfo, &$stats): void {
            if (isset($processedStreams[$streamId])) {
                return;
            }
            $processedStreams[$streamId] = true;
            $st = self::getPdfStreamDecoded($pdfDoc, $streamId);
            if ($st === null) {
                return;
            }
            $textOps = self::parsePdfStreamTextOps($st['text'], $fontDecoders, $gs, $filledRects);
            if (empty($textOps)) {
                return;
            }
            $lines = self::groupPdfTextOpsIntoLines($textOps);
            $modifiedOpIndices = [];
            foreach ($lines as $line) {
                $built = self::buildPdfLineTextAndMap($textOps, $line['opIndices']);
                if (trim($built['text']) === '') {
                    continue;
                }
                $spans = self::findPersonalDetailSpans($built['text'], $nameInfo, $stats);
                if (empty($spans)) {
                    continue;
                }
                foreach ($spans as $sp) {
                    for ($bi = $sp['start']; $bi < $sp['end']; $bi++) {
                        $owner = $built['byteOwners'][$bi] ?? null;
                        if ($owner !== null) {
                            $textOps[$owner[0]]['elements'][$owner[1]]['redacted'] = true;
                            $modifiedOpIndices[$owner[0]] = true;
                        }
                    }
                }
            }

            if (empty($modifiedOpIndices)) {
                return;
            }
            $reps = [];
            foreach (array_keys($modifiedOpIndices) as $idx) {
                $reps[] = $textOps[$idx];
            }
            usort($reps, static fn($a, $b) => $b['opStart'] <=> $a['opStart']);
            $rewritten = $st['text'];
            foreach ($reps as $op) {
                $repl = self::rewritePdfTextOpWithBgColor($op);
                $rewritten = substr($rewritten, 0, $op['opStart']) . $repl . substr($rewritten, $op['opEnd']);
            }
            $updatedObjects[$streamId] = self::makeFlatePdfStreamObj($rewritten, $extraDict);
        };

        if ($removePersonalDetails) {
        foreach ($pages as $page) {
            $decoders = self::buildPdfFontDecodersForResources($pdfDoc, $page['resourcesEntry']);
            $streamIds = self::extractPdfStreamRefIds($pdfDoc, self::getPdfDictEntry($page['dict'], 'Contents'));
            $gs = self::createInitialPdfGState();
            $filledRects = [];
            foreach ($streamIds as $sId) {
                $redactStreamById($sId, $decoders, $gs, $filledRects);
            }

            // Also inspect Form XObjects referenced by this page (e.g., Canva/Figma/Illustrator PDFs)
            $resDict = self::resolvePdfValue($pdfDoc, $page['resourcesEntry']);
            if ($resDict !== null) {
                $xobjDict = self::resolvePdfValue($pdfDoc, self::getPdfDictEntry($resDict, 'XObject'));
                if ($xobjDict !== null && preg_match_all('/\/[A-Za-z0-9._+-]+\s+(\d+)\s+\d+\s+R/', $xobjDict, $xm)) {
                    foreach ($xm[1] as $xIdStr) {
                        $xId = (int)$xIdStr;
                        $xSt = self::getPdfStreamDecoded($pdfDoc, $xId);
                        if ($xSt !== null && preg_match('/\/Subtype\s*\/Form\b/', $xSt['dict'])) {
                            $formRes = self::getPdfDictEntry($xSt['dict'], 'Resources') ?? $page['resourcesEntry'];
                            $formDecoders = self::buildPdfFontDecodersForResources($pdfDoc, $formRes);
                            $keepEntries = [];
                            foreach (['Type', 'Subtype', 'BBox', 'Matrix', 'Resources', 'FormType', 'Group'] as $k) {
                                $val = self::getPdfDictEntry($xSt['dict'], $k);
                                if ($val !== null) {
                                    $keepEntries[] = "/{$k} {$val}";
                                }
                            }
                            $formGs = self::createInitialPdfGState();
                            $formRects = $filledRects;
                            $redactStreamById($xId, $formDecoders, $formGs, $formRects, implode(' ', $keepEntries));
                        }
                    }
                }
            }

            // Scrub mailto: / linkedin.com URI link annotations without changing annotation geometry
            $annotsEntry = self::getPdfDictEntry($page['dict'], 'Annots');
            if ($annotsEntry !== null) {
                $annotsVal = self::resolvePdfValue($pdfDoc, $annotsEntry);
                if ($annotsVal !== null && preg_match_all('/(\d+)\s+\d+\s+R/', $annotsVal, $am)) {
                    foreach ($am[1] as $aIdStr) {
                        $aId = (int)$aIdStr;
                        if (isset($updatedObjects[$aId])) {
                            continue;
                        }
                        $aBody = self::getPdfObjectBody($pdfDoc, $aId);
                        if ($aBody === null || !preg_match('/\/URI\s*\(/i', $aBody)) {
                            continue;
                        }
                        $updatedAnnot = (string)preg_replace_callback(
                            '/\/URI\s*\(([^()\\\\]*(?:\\\\.[^()\\\\]*)*)\)/',
                            static function ($m) use (&$stats): string {
                                $u = stripcslashes($m[1]);
                                if (stripos($u, 'linkedin.com') !== false) {
                                    $stats['linkedin_redacted']++;
                                    return '/URI ()';
                                }
                                if (stripos($u, 'mailto:') === 0) {
                                    $stats['emails_redacted']++;
                                    return '/URI ()';
                                }
                                return $m[0];
                            },
                            $aBody
                        );
                        if ($updatedAnnot !== $aBody) {
                            $cleanAnnot = (string)preg_replace('/\/Border\s*\[[^\]]*\]/', '/Border [0 0 0]', $updatedAnnot);
                            $updatedObjects[$aId] = $cleanAnnot;
                        }
                    }
                }
            }
        }
        }

        // Append a dedicated Visual IT Solutions Pvt Ltd company page at the end of the PDF
        // without touching any existing resume page, layout, margins, fonts, or page breaks.
        if ($logoPngPath !== null) {
            $rootEntry = self::getPdfDictEntry($pdfDoc['trailerDict'], 'Root');
            $catalogDict = $rootEntry !== null ? self::resolvePdfValue($pdfDoc, $rootEntry) : null;
            $pagesRootRef = $catalogDict !== null ? self::getPdfDictEntry($catalogDict, 'Pages') : null;
            if ($pagesRootRef !== null && preg_match('/^(\d+)\s+\d+\s+R$/', trim($pagesRootRef), $prm)) {
                $pagesRootId = (int)$prm[1];
                $pagesRootDict = self::resolvePdfValue($pdfDoc, $pagesRootRef);
                if ($pagesRootDict !== null) {
                    // Match appended company page dimensions to the last resume page
                    $lastPage = $pages[count($pages) - 1];
                    $boxEntry = self::getPdfDictEntry($lastPage['dict'], 'CropBox') ?? $lastPage['mediaBox'];
                    $boxStr = self::resolvePdfValue($pdfDoc, $boxEntry) ?? '[0 0 595.28 841.89]';
                    preg_match_all('/-?\d+(?:\.\d+)?/', $boxStr, $bm);
                    $boxNums = array_map('floatval', $bm[0] ?? []);
                    $pageW = count($boxNums) >= 4 ? max(300.0, abs($boxNums[2] - $boxNums[0])) : 595.28;
                    $pageH = count($boxNums) >= 4 ? max(400.0, abs($boxNums[3] - $boxNums[1])) : 841.89;

                    $fontRegularId = $allocId();
                    $updatedObjects[$fontRegularId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
                    $fontBoldId = $allocId();
                    $updatedObjects[$fontBoldId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

                    $logoInfo = is_file($logoPngPath) ? PdfGenerator::parseRgbPng($logoPngPath) : null;
                    $xobjDict = '';
                    if ($logoInfo !== null) {
                        $logoObjId = $allocId();
                        $compLogo = gzcompress($logoInfo['rgb'], 6);
                        $compLen = strlen($compLogo);
                        $updatedObjects[$logoObjId] =
                            "<< /Type /XObject /Subtype /Image /Width {$logoInfo['w']} /Height {$logoInfo['h']} " .
                            "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {$compLen} >>\n" .
                            "stream\n{$compLogo}\nendstream";
                        $xobjDict = "/XObject << /ImVitsLogo {$logoObjId} 0 R >>";
                    }

                    $companyStream = PdfGenerator::buildCompanyPageStream($pageW, $pageH, $logoInfo, $logoInfo !== null ? '/ImVitsLogo' : null);
                    $companyStreamId = $allocId();
                    $updatedObjects[$companyStreamId] = self::makeFlatePdfStreamObj($companyStream);

                    $companyPageId = $allocId();
                    $updatedObjects[$companyPageId] = sprintf(
                        '<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2f %.2f] /Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> %s >> /Contents %d 0 R >>',
                        $pagesRootId,
                        $pageW,
                        $pageH,
                        $fontRegularId,
                        $fontBoldId,
                        $xobjDict,
                        $companyStreamId
                    );

                    // Append new page reference to root /Pages /Kids and increment /Count
                    $kidsEntry = self::getPdfDictEntry($pagesRootDict, 'Kids');
                    $kidsResolved = $kidsEntry !== null ? (self::resolvePdfValue($pdfDoc, $kidsEntry) ?? '[]') : '[]';
                    $kidsTrimmed = trim($kidsResolved);
                    $newKids = str_ends_with($kidsTrimmed, ']')
                        ? (substr($kidsTrimmed, 0, -1) . " {$companyPageId} 0 R ]")
                        : "[ {$companyPageId} 0 R ]";
                    $updatedPagesDict = self::setPdfDictEntry($pagesRootDict, 'Kids', $newKids);
                    $updatedPagesDict = self::setPdfDictEntry($updatedPagesDict, 'Count', (string)(count($pages) + 1));
                    $updatedObjects[$pagesRootId] = $updatedPagesDict;
                }
            }
        }

        return self::buildPdfIncrementalUpdate($pdfDoc, $updatedObjects);
    }

    /**
     * Append a dedicated Visual IT Solutions Pvt Ltd company page at the end of the DOCX document
     * without modifying any existing resume pages, headers, footers, margins, fonts, or layout.
     */
    private static function stampLogoIntoDocx(string $docxPath, string $logoPngPath): void
    {
        $zip = new ZipArchive();
        if ($zip->open($docxPath) !== true) {
            throw new \RuntimeException('Failed to open DOCX for company page append.');
        }

        $hasLogo = is_file($logoPngPath);
        $cx = 2600000; // ~2.84 in
        $cy = 1020000;
        if ($hasLogo) {
            $logoBytes = file_get_contents($logoPngPath);
            if ($logoBytes !== false) {
                $zip->addFromString('word/media/visual_it_logo.png', $logoBytes);
                $logoInfo = PdfGenerator::parseRgbPng($logoPngPath);
                if ($logoInfo !== null && $logoInfo['w'] > 0 && $logoInfo['h'] > 0) {
                    $scale = min(2600000.0 / $logoInfo['w'], 1050000.0 / $logoInfo['h']);
                    $cx = (int)round($logoInfo['w'] * $scale);
                    $cy = (int)round($logoInfo['h'] * $scale);
                }
            } else {
                $hasLogo = false;
            }
        }

        if ($hasLogo) {
            // Register PNG content type if missing
            $ct = $zip->getFromName('[Content_Types].xml');
            if (is_string($ct) && !str_contains($ct, 'Extension="png"')) {
                $ct = str_replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>', $ct);
                $zip->addFromString('[Content_Types].xml', $ct);
            }

            // Register image relationship in word/_rels/document.xml.rels
            $rels = $zip->getFromName('word/_rels/document.xml.rels');
            if (is_string($rels)) {
                if (!str_contains($rels, 'rIdVitsLogo')) {
                    $rels = str_replace(
                        '</Relationships>',
                        '<Relationship Id="rIdVitsLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/visual_it_logo.png"/></Relationships>',
                        $rels
                    );
                    $zip->addFromString('word/_rels/document.xml.rels', $rels);
                }
            } else {
                $zip->addFromString(
                    'word/_rels/document.xml.rels',
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdVitsLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/visual_it_logo.png"/></Relationships>'
                );
            }
        }

        $logoParaXml = $hasLogo ? <<<XML
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="360" w:after="240"/></w:pPr>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="{$cx}" cy="{$cy}"/>
          <wp:effectExtent l="0" t="0" r="0" b="0"/>
          <wp:docPr id="904201" name="Visual IT Solutions Logo"/>
          <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="904201" name="visual_it_logo.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rIdVitsLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{$cx}" cy="{$cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>
XML : '';

        $companyPageXml = <<<XML
  <w:p><w:r><w:br w:type="page"/></w:r></w:p>
{$logoParaXml}
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="80"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="38"/><w:szCs w:val="38"/></w:rPr><w:t>Visual IT Solutions Pvt Ltd</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="200"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="10" w:color="2563EB"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:color w:val="2563EB"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>IT Services  |  Consulting  |  Software Development  |  Technical Staffing  |  AI/ML &amp; RPA</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="160" w:after="200"/><w:shd w:val="clear" w:color="auto" w:fill="F4F7FB"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">Headquarters: Hyderabad, India   |   Website: https://visualit.in   |   Platform: TalentLens AI (https://refrly.com)</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>ABOUT VISUAL IT SOLUTIONS</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="0" w:after="180" w:line="300" w:lineRule="auto"/></w:pPr>
    <w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Visual IT Solutions Pvt Ltd is a Hyderabad-based IT services, consulting, software development, technical staffing, and AI/ML &amp; RPA delivery partner. Through TalentLens AI (refrly.com), our recruitment workflow aligns thoroughly vetted engineering and consulting talent with enterprise business outcomes across India and global delivery hubs.</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="160" w:after="100"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>RECRUITMENT, CONSULTING &amp; DELIVERY CAPABILITIES</w:t></w:r>
  </w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Talent Sourcing: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Targeted sourcing across Full-Stack, Cloud, Data Engineering, Enterprise ERP, AI/ML, and RPA.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Technical &amp; Soft-Skills Vetting: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Structured multi-perspective evaluation balancing architecture depth and hiring bar calibration.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Contract &amp; Full-Time IT Staffing: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Staff augmentation, contract-to-hire (C2H), dedicated offshore pods, and permanent placement.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• AI/ML &amp; Consulting Alignment: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Domain-aligned engineers for enterprise modernization, MLOps, and RPA transformation roadmaps.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="240"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Client Delivery &amp; Branded Dossiers: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Privacy-safe blind candidate submissions and client-ready technical profiles via TalentLens AI.</w:t></w:r></w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="0"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="8" w:color="CBD5E1"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr><w:t>Presented by Visual IT Solutions Pvt Ltd  |  Hyderabad, India  |  visualit.in  |  refrly.com</w:t></w:r>
  </w:p>
XML;

        $docXml = $zip->getFromName('word/document.xml');
        if (is_string($docXml)) {
            // Ensure required OOXML namespaces exist on <w:document> without disturbing existing attributes
            $docXml = (string)preg_replace_callback('/<w:document\b[^>]*>/', static function (array $m): string {
                $tag = $m[0];
                $req = [
                    'xmlns:r' => 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
                    'xmlns:wp' => 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
                    'xmlns:a' => 'http://schemas.openxmlformats.org/drawingml/2006/main',
                    'xmlns:pic' => 'http://schemas.openxmlformats.org/drawingml/2006/picture',
                ];
                $add = '';
                foreach ($req as $attr => $uri) {
                    if (!str_contains($tag, $attr . '=')) {
                        $add .= " {$attr}=\"{$uri}\"";
                    }
                }
                return $add !== '' ? (substr($tag, 0, -1) . $add . '>') : $tag;
            }, $docXml, 1);

            // Insert appended company page right before the final body-level <w:sectPr> (leaving all existing pages & headers untouched)
            if (preg_match('/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>(?=\s*<\/w:body>)/', $docXml)) {
                $docXml = (string)preg_replace(
                    '/(<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>(?=\s*<\/w:body>))/',
                    "\n{$companyPageXml}\n$1",
                    $docXml,
                    1
                );
            } else {
                $docXml = str_replace('</w:body>', "\n{$companyPageXml}\n</w:body>", $docXml);
            }
            $zip->addFromString('word/document.xml', $docXml);
        }

        $zip->close();
    }
}
