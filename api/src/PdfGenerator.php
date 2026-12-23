<?php
declare(strict_types=1);

namespace TalentLens;

/**
 * Pure-PHP PDF 1.4 generator supporting embedded RGB PNG logo headers (FlateDecode)
 * and clean multi-page wrapped resume text rendering.
 */
final class PdfGenerator
{
    /**
     * @param array<int, array{start:int, end:int, type?:string}> $redactionSpans Optional byte-offset spans in normalized bodyText to render invisibly in white (1 1 1 rg) matching the white page background.
     */
    public static function generate(string $bodyText, ?string $logoPngPath = null, string $headerNote = '', array $redactionSpans = []): string
    {
        $pageW = 595.28; // A4 width in pt
        $pageH = 841.89; // A4 height in pt
        $marginX = 46.0;
        $marginBottom = 48.0;
        $logoInfo = ($logoPngPath !== null && is_file($logoPngPath)) ? self::parseRgbPng($logoPngPath) : null;

        $contentWidth = $pageW - ($marginX * 2);
        $maxCharsBody = 86;
        $lines = self::wrapLines($bodyText, $maxCharsBody, $redactionSpans);

        // Paginate (keep exact resume page top & spacing identical whether appended company page is enabled or disabled)
        $pages = [];
        $currentPage = [];
        $firstPageTop = 785.0;
        $nextPageTop = 785.0;
        $y = $firstPageTop;
        $isFirst = true;

        foreach ($lines as $item) {
            $lineH = $item['kind'] === 'heading' ? 18.0 : ($item['kind'] === 'blank' ? 8.0 : 13.5);
            if ($y - $lineH < $marginBottom) {
                $pages[] = ['isFirst' => $isFirst, 'items' => $currentPage];
                $currentPage = [];
                $isFirst = false;
                $y = $nextPageTop;
            }
            $currentPage[] = ['y' => $y, 'kind' => $item['kind'], 'text' => $item['text'], 'spans' => $item['spans'] ?? []];
            $y -= $lineH;
        }
        if (!empty($currentPage) || empty($pages)) {
            $pages[] = ['isFirst' => $isFirst, 'items' => $currentPage];
        }

        // Build PDF object table
        $objects = [];
        $addObj = static function (string $body) use (&$objects): int {
            $objects[] = $body;
            return count($objects);
        };

        $fontRegularId = $addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
        $fontBoldId = $addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

        $logoObjId = null;
        if ($logoInfo !== null) {
            $compressed = gzcompress($logoInfo['rgb'], 6);
            $len = strlen($compressed);
            $logoObjId = $addObj(
                "<< /Type /XObject /Subtype /Image /Width {$logoInfo['w']} /Height {$logoInfo['h']} " .
                "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {$len} >>\n" .
                "stream\n{$compressed}\nendstream"
            );
        }

        $pagesPlaceholderId = $addObj(''); // reserved for /Pages
        $pageIds = [];
        $resumePageCount = count($pages);
        $hasCompanyPage = ($logoPngPath !== null);
        $totalPages = $resumePageCount + ($hasCompanyPage ? 1 : 0);

        foreach ($pages as $idx => $page) {
            $stream = '';

            // Body lines (original resume layout preserved without header banner overlay)
            foreach ($page['items'] as $entry) {
                if ($entry['kind'] === 'blank') {
                    continue;
                }
                $fontCmd = $entry['kind'] === 'heading' ? '/F2 11.5 Tf' : '/F1 9.5 Tf';
                $normalColor = $entry['kind'] === 'heading' ? '0.04 0.12 0.23 rg' : '0.12 0.16 0.22 rg';
                $lineSpans = $entry['spans'] ?? [];
                if (empty($lineSpans)) {
                    $txt = self::escapePdfText($entry['text']);
                    $stream .= "BT {$fontCmd} {$normalColor}\n";
                    $stream .= sprintf("1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX, $entry['y'], $txt);
                } else {
                    // Render in-place inside one BT..ET block, switching qualified personal-detail slices to white (1 1 1 rg) matching page background
                    $stream .= "BT {$fontCmd} {$normalColor}\n";
                    $stream .= sprintf("1 0 0 1 %.2f %.2f Tm\n", $marginX, $entry['y']);
                    $pos = 0;
                    $lineLen = strlen($entry['text']);
                    foreach ($lineSpans as $sp) {
                        if ($sp['start'] > $pos) {
                            $seg = self::escapePdfText(substr($entry['text'], $pos, $sp['start'] - $pos));
                            $stream .= "{$normalColor} ({$seg}) Tj\n";
                        }
                        if ($sp['end'] > $sp['start']) {
                            $seg = self::escapePdfText(substr($entry['text'], $sp['start'], $sp['end'] - $sp['start']));
                            $stream .= "1 1 1 rg ({$seg}) Tj\n";
                        }
                        $pos = max($pos, $sp['end']);
                    }
                    if ($pos < $lineLen) {
                        $seg = self::escapePdfText(substr($entry['text'], $pos));
                        $stream .= "{$normalColor} ({$seg}) Tj\n";
                    }
                    $stream .= "ET\n";
                }
            }

            // Footer
            $pageNum = $idx + 1;
            $footer = self::escapePdfText("TalentLens AI • Visual IT Solutions Pvt Ltd (refrly.com) — Page {$pageNum} of {$resumePageCount}");
            $stream .= "BT /F1 8 Tf 0.45 0.51 0.60 rg\n";
            $stream .= sprintf("1 0 0 1 %.2f 24.00 Tm (%s) Tj ET\n", $marginX, $footer);

            $streamLen = strlen($stream);
            $contentId = $addObj("<< /Length {$streamLen} >>\nstream\n{$stream}endstream");

            $pageId = $addObj(
                "<< /Type /Page /Parent {$pagesPlaceholderId} 0 R /MediaBox [0 0 {$pageW} {$pageH}] " .
                "/Resources << /Font << /F1 {$fontRegularId} 0 R /F2 {$fontBoldId} 0 R >> >> " .
                "/Contents {$contentId} 0 R >>"
            );
            $pageIds[] = $pageId;
        }

        // Append dedicated Visual IT Solutions Pvt Ltd company page at the end without altering any resume page
        if ($hasCompanyPage) {
            $companyStream = self::buildCompanyPageStream($pageW, $pageH, $logoInfo, $logoObjId !== null ? '/ImLogo' : null);
            $compLen = strlen($companyStream);
            $compContentId = $addObj("<< /Length {$compLen} >>\nstream\n{$companyStream}endstream");
            $xobjDict = $logoObjId !== null ? "/XObject << /ImLogo {$logoObjId} 0 R >>" : '';
            $pageIds[] = $addObj(
                "<< /Type /Page /Parent {$pagesPlaceholderId} 0 R /MediaBox [0 0 {$pageW} {$pageH}] " .
                "/Resources << /Font << /F1 {$fontRegularId} 0 R /F2 {$fontBoldId} 0 R >> {$xobjDict} >> " .
                "/Contents {$compContentId} 0 R >>"
            );
        }

        $kids = implode(' ', array_map(static fn($id) => "{$id} 0 R", $pageIds));
        $objects[$pagesPlaceholderId - 1] = "<< /Type /Pages /Kids [ {$kids} ] /Count {$totalPages} >>";
        $catalogId = $addObj("<< /Type /Catalog /Pages {$pagesPlaceholderId} 0 R >>");

        // Serialize PDF binary
        $pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
        $offsets = [0];
        foreach ($objects as $i => $obj) {
            $offsets[] = strlen($pdf);
            $num = $i + 1;
            $pdf .= "{$num} 0 obj\n{$obj}\nendobj\n";
        }
        $xrefPos = strlen($pdf);
        $count = count($objects) + 1;
        $pdf .= "xref\n0 {$count}\n0000000000 65535 f \n";
        for ($i = 1; $i < $count; $i++) {
            $pdf .= sprintf("%010d 00000 n \n", $offsets[$i]);
        }
        $pdf .= "trailer\n<< /Size {$count} /Root {$catalogId} 0 R >>\nstartxref\n{$xrefPos}\n%%EOF";
        return $pdf;
    }

    private static function wrapLines(string $text, int $maxChars, array $redactionSpans = []): array
    {
        $norm = str_replace(["\r\n", "\r"], "\n", $text);
        $rawLines = explode("\n", $norm);
        $result = [];
        $offset = 0;

        foreach ($rawLines as $idx => $raw) {
            $lineStart = $offset;
            $offset += strlen($raw) + 1;
            $trimmed = trim($raw);
            if ($trimmed === '') {
                $result[] = ['kind' => 'blank', 'text' => '', 'spans' => []];
                continue;
            }
            $leadLen = strlen($raw) - strlen(ltrim($raw));
            $isHeading = ($idx === 0 && strlen($trimmed) < 60)
                || (strlen($trimmed) <= 44 && preg_match('/^[A-Z][A-Z0-9 &\/\-]{2,}$/', $trimmed))
                || preg_match('/^(SUMMARY|PROFILE|OBJECTIVE|EXPERIENCE|WORK EXPERIENCE|PROFESSIONAL EXPERIENCE|EDUCATION|SKILLS|TECHNICAL SKILLS|PROJECTS|CERTIFICATIONS|ACHIEVEMENTS):?$/i', $trimmed);
            $limit = $isHeading ? 70 : $maxChars;
            $kind = $isHeading ? 'heading' : 'body';

            if (empty($redactionSpans)) {
                $wrapped = wordwrap($trimmed, $limit, "\n", true);
                foreach (explode("\n", $wrapped) as $line) {
                    $result[] = ['kind' => $kind, 'text' => $line, 'spans' => []];
                }
                continue;
            }

            preg_match_all('/\S+/', $trimmed, $wMatches, PREG_OFFSET_CAPTURE);
            $words = $wMatches[0] ?? [];
            $current = '';
            $curMap = [];

            $flush = static function () use (&$current, &$curMap, &$result, $kind, $redactionSpans): void {
                if ($current === '') {
                    return;
                }
                $localSpans = [];
                foreach ($redactionSpans as $sp) {
                    foreach ($curMap as $seg) {
                        $segAbsEnd = $seg['absStart'] + ($seg['localEnd'] - $seg['localStart']);
                        $ovStart = max($sp['start'], $seg['absStart']);
                        $ovEnd = min($sp['end'], $segAbsEnd);
                        if ($ovEnd > $ovStart) {
                            $localSpans[] = [
                                'start' => $seg['localStart'] + ($ovStart - $seg['absStart']),
                                'end' => $seg['localStart'] + ($ovEnd - $seg['absStart']),
                            ];
                        }
                    }
                }
                usort($localSpans, static fn($a, $b) => $a['start'] <=> $b['start']);
                $merged = [];
                foreach ($localSpans as $ls) {
                    $cnt = count($merged);
                    if ($cnt > 0 && $ls['start'] <= $merged[$cnt - 1]['end']) {
                        $merged[$cnt - 1]['end'] = max($merged[$cnt - 1]['end'], $ls['end']);
                    } else {
                        $merged[] = $ls;
                    }
                }
                $result[] = ['kind' => $kind, 'text' => $current, 'spans' => $merged];
                $current = '';
                $curMap = [];
            };

            foreach ($words as [$wText, $wRelOff]) {
                $absStart = $lineStart + $leadLen + $wRelOff;
                $candidateLen = strlen($current) + ($current !== '' ? 1 : 0) + strlen($wText);
                if ($candidateLen <= $limit) {
                    if ($current !== '') {
                        $spStart = strlen($current);
                        $current .= ' ';
                        $prev = $curMap[count($curMap) - 1] ?? null;
                        $gapAbs = $prev !== null ? ($prev['absStart'] + ($prev['localEnd'] - $prev['localStart'])) : ($absStart - 1);
                        $curMap[] = ['localStart' => $spStart, 'localEnd' => $spStart + 1, 'absStart' => $gapAbs];
                    }
                    $localStart = strlen($current);
                    $current .= $wText;
                    $curMap[] = ['localStart' => $localStart, 'localEnd' => strlen($current), 'absStart' => $absStart];
                } else {
                    $flush();
                    $chunk = strlen($wText) > $limit ? substr($wText, 0, $limit) : $wText;
                    $current = $chunk;
                    $curMap = [['localStart' => 0, 'localEnd' => strlen($chunk), 'absStart' => $absStart]];
                }
            }
            $flush();
        }
        return $result;
    }

    /**
     * Build PDF content stream for the dedicated appended Visual IT Solutions Pvt Ltd company page.
     * Uses existing repo branding/metadata and keeps all original resume pages completely untouched.
     */
    public static function buildCompanyPageStream(float $pageW, float $pageH, ?array $logoInfo = null, ?string $logoResName = '/ImVitsLogo'): string
    {
        $marginX = min(56.0, max(36.0, $pageW * 0.095));
        $contentW = max(200.0, $pageW - ($marginX * 2.0));
        $stream = "1 1 1 rg 0 0 " . sprintf('%.2f %.2f', $pageW, $pageH) . " re f\n";

        // Top navy & brand accent bar
        $stream .= sprintf("0.043 0.122 0.227 rg 0 %.2f %.2f 8.00 re f\n", $pageH - 8.0, $pageW);
        $stream .= sprintf("0.145 0.388 0.922 rg 0 %.2f %.2f 3.00 re f\n", $pageH - 11.0, $pageW);

        $y = $pageH - 64.0;

        // Centered Visual IT Solutions logo (exact aspect ratio preserved)
        if ($logoInfo !== null && $logoResName !== null && ($logoInfo['w'] ?? 0) > 0 && ($logoInfo['h'] ?? 0) > 0) {
            $maxW = min(220.0, $contentW * 0.55);
            $maxH = 86.0;
            $scale = min($maxW / $logoInfo['w'], $maxH / $logoInfo['h']);
            $drawW = $logoInfo['w'] * $scale;
            $drawH = $logoInfo['h'] * $scale;
            $imgX = ($pageW - $drawW) / 2.0;
            $imgY = $y - $drawH;
            $stream .= sprintf("q %.2f 0 0 %.2f %.2f %.2f cm %s Do Q\n", $drawW, $drawH, $imgX, $imgY, $logoResName);
            $y = $imgY - 28.0;
        } else {
            $y -= 24.0;
        }

        // Helper for approximately centered Helvetica / Helvetica-Bold line
        $drawCentered = static function (string $text, float $fontSize, bool $bold, string $rgb, float $yPos) use ($pageW): string {
            $esc = self::escapePdfText($text);
            $approxW = strlen($text) * $fontSize * ($bold ? 0.54 : 0.49);
            $x = max(36.0, ($pageW - $approxW) / 2.0);
            $font = $bold ? '/F2' : '/F1';
            return sprintf("BT %s %.1f Tf %s rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $font, $fontSize, $rgb, $x, $yPos, $esc);
        };

        $stream .= $drawCentered('Visual IT Solutions Pvt Ltd', 20.0, true, '0.043 0.122 0.227', $y);
        $y -= 22.0;
        $stream .= $drawCentered('IT Services  |  Consulting  |  Software Development  |  Technical Staffing  |  AI/ML & RPA', 9.5, false, '0.145 0.388 0.922', $y);
        $y -= 20.0;

        // Horizontal divider
        $stream .= sprintf("0.82 0.86 0.91 RG 0.8 w %.2f %.2f m %.2f %.2f l S\n", $marginX, $y, $pageW - $marginX, $y);
        $y -= 28.0;

        // Metadata info box
        $boxH = 56.0;
        $stream .= sprintf("0.96 0.97 0.99 rg %.2f %.2f %.2f %.2f re f\n", $marginX, $y - $boxH, $contentW, $boxH);
        $stream .= sprintf("0.85 0.89 0.94 RG 0.6 w %.2f %.2f %.2f %.2f re S\n", $marginX, $y - $boxH, $contentW, $boxH);
        $infoY = $y - 21.0;
        $stream .= sprintf("BT /F2 9.5 Tf 0.043 0.122 0.227 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX + 16.0, $infoY, self::escapePdfText('Headquarters: Hyderabad, India    |    Website: https://visualit.in'));
        $infoY -= 18.0;
        $stream .= sprintf("BT /F1 9.0 Tf 0.25 0.32 0.42 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX + 16.0, $infoY, self::escapePdfText('Recruitment Platform: TalentLens AI (https://refrly.com)'));
        $y -= ($boxH + 30.0);

        // About section
        $stream .= sprintf("BT /F2 12 Tf 0.043 0.122 0.227 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX, $y, self::escapePdfText('ABOUT VISUAL IT SOLUTIONS'));
        $y -= 18.0;
        $aboutLines = [
            'Visual IT Solutions Pvt Ltd is a Hyderabad-based IT services, consulting, software development,',
            'technical staffing, and AI/ML & RPA delivery partner. Through TalentLens AI (refrly.com), our',
            'recruitment workflow aligns thoroughly vetted engineering and consulting talent with enterprise',
            'business outcomes across India and global delivery hubs.',
        ];
        foreach ($aboutLines as $al) {
            $stream .= sprintf("BT /F1 9.8 Tf 0.18 0.24 0.33 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX, $y, self::escapePdfText($al));
            $y -= 15.0;
        }
        $y -= 16.0;

        // Core Capabilities section (from existing repo workflow definitions)
        $stream .= sprintf("BT /F2 12 Tf 0.043 0.122 0.227 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX, $y, self::escapePdfText('RECRUITMENT, CONSULTING & DELIVERY CAPABILITIES'));
        $y -= 20.0;
        $capabilities = [
            ['Talent Sourcing', 'Targeted sourcing across Full-Stack, Cloud, Data Engineering, Enterprise ERP, AI/ML, and RPA.'],
            ['Technical & Soft-Skills Vetting', 'Structured multi-perspective evaluation balancing architecture depth and hiring bar calibration.'],
            ['Contract & Full-Time IT Staffing', 'Staff augmentation, contract-to-hire (C2H), dedicated offshore pods, and permanent placement.'],
            ['AI/ML & Consulting Alignment', 'Domain-aligned engineers for enterprise modernization, MLOps, and RPA transformation roadmaps.'],
            ['Client Delivery & Branded Dossiers', 'Privacy-safe blind candidate submissions and client-ready technical profiles via TalentLens AI.'],
        ];
        foreach ($capabilities as [$title, $desc]) {
            if ($y < 76.0) {
                break;
            }
            $stream .= sprintf("0.145 0.388 0.922 rg %.2f %.2f 4.5 4.5 re f\n", $marginX + 2.0, $y + 2.0);
            $stream .= sprintf("BT /F2 10 Tf 0.043 0.122 0.227 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX + 14.0, $y, self::escapePdfText($title));
            $y -= 14.0;
            $stream .= sprintf("BT /F1 9.0 Tf 0.27 0.33 0.43 rg 1 0 0 1 %.2f %.2f Tm (%s) Tj ET\n", $marginX + 14.0, $y, self::escapePdfText($desc));
            $y -= 20.0;
        }

        // Bottom footer divider + company footer
        $stream .= sprintf("0.85 0.89 0.94 RG 0.6 w %.2f 48.00 m %.2f 48.00 l S\n", $marginX, $pageW - $marginX);
        $stream .= $drawCentered('Presented by Visual IT Solutions Pvt Ltd  |  Hyderabad, India  |  visualit.in  |  refrly.com', 8.5, false, '0.42 0.48 0.57', 30.0);

        return $stream;
    }

    private static function escapePdfText(string $text): string
    {
        $ascii = @iconv('UTF-8', 'Windows-1252//TRANSLIT//IGNORE', $text);
        if ($ascii === false) {
            $ascii = preg_replace('/[^\x20-\x7E]/', ' ', $text);
        }
        return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $ascii);
    }

    /**
     * Minimal PNG parser supporting 8-bit RGB (colorType 2) and RGBA (colorType 6) PNGs.
     */
    public static function parseRgbPng(string $path): ?array
    {
        $data = @file_get_contents($path);
        if ($data === false || strlen($data) < 33 || substr($data, 0, 8) !== "\x89PNG\r\n\x1a\n") {
            return null;
        }
        $pos = 8;
        $len = strlen($data);
        $w = 0; $h = 0; $bitDepth = 0; $colorType = 0;
        $idat = '';
        while ($pos + 8 <= $len) {
            $chunkLen = unpack('N', substr($data, $pos, 4))[1];
            $type = substr($data, $pos + 4, 4);
            $chunkData = substr($data, $pos + 8, $chunkLen);
            $pos += 12 + $chunkLen;
            if ($type === 'IHDR') {
                $hdr = unpack('Nw/Nh/Cbd/Cct', $chunkData);
                $w = $hdr['w']; $h = $hdr['h']; $bitDepth = $hdr['bd']; $colorType = $hdr['ct'];
            } elseif ($type === 'IDAT') {
                $idat .= $chunkData;
            } elseif ($type === 'IEND') {
                break;
            }
        }
        if ($w <= 0 || $h <= 0 || $bitDepth !== 8 || !in_array($colorType, [2, 6], true)) {
            return null;
        }
        $raw = @gzuncompress($idat);
        if ($raw === false) {
            return null;
        }
        $bpp = $colorType === 6 ? 4 : 3;
        $stride = $w * $bpp;
        $rgb = '';
        $prevRow = str_repeat("\0", $stride);
        $offset = 0;
        for ($y = 0; $y < $h; $y++) {
            $filter = ord($raw[$offset++]);
            $row = substr($raw, $offset, $stride);
            $offset += $stride;
            $recon = '';
            for ($x = 0; $x < $stride; $x++) {
                $byte = ord($row[$x]);
                $a = $x >= $bpp ? ord($recon[$x - $bpp]) : 0;
                $b = ord($prevRow[$x]);
                $c = $x >= $bpp ? ord($prevRow[$x - $bpp]) : 0;
                $val = match ($filter) {
                    0 => $byte,
                    1 => ($byte + $a) & 0xFF,
                    2 => ($byte + $b) & 0xFF,
                    3 => ($byte + intdiv($a + $b, 2)) & 0xFF,
                    4 => ($byte + self::paeth($a, $b, $c)) & 0xFF,
                    default => $byte,
                };
                $recon .= chr($val);
            }
            $prevRow = $recon;
            if ($bpp === 3) {
                $rgb .= $recon;
            } else {
                for ($px = 0; $px < $w; $px++) {
                    $i = $px * 4;
                    $alpha = ord($recon[$i + 3]) / 255.0;
                    $r = (int)round(ord($recon[$i]) * $alpha + 255 * (1 - $alpha));
                    $g = (int)round(ord($recon[$i + 1]) * $alpha + 255 * (1 - $alpha));
                    $b2 = (int)round(ord($recon[$i + 2]) * $alpha + 255 * (1 - $alpha));
                    $rgb .= chr($r) . chr($g) . chr($b2);
                }
            }
        }
        return ['w' => $w, 'h' => $h, 'rgb' => $rgb];
    }

    private static function paeth(int $a, int $b, int $c): int
    {
        $p = $a + $b - $c;
        $pa = abs($p - $a);
        $pb = abs($p - $b);
        $pc = abs($p - $c);
        if ($pa <= $pb && $pa <= $pc) return $a;
        if ($pb <= $pc) return $b;
        return $c;
    }
}