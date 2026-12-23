<?php
declare(strict_types=1);

function clean_text(?string $value): string {
    if ($value === null) return '';
    $s = str_replace("\u{00A0}", ' ', $value);
    return trim((string)preg_replace('/\s+/u', ' ', $s));
}

function parse_indian_date(?string $raw, bool $includeTime = true): ?string {
    $str = clean_text($raw);
    if ($str === '' || $str === '-' || strtolower($str) === 'n/a') {
        return null;
    }

    if (preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/', $str, $m)) {
        if ($includeTime && !empty($m[4]) && !empty($m[5])) {
            return "{$m[1]}-{$m[2]}-{$m[3]}T{$m[4]}:{$m[5]}:00+05:30";
        }
        return "{$m[1]}-{$m[2]}-{$m[3]}";
    }

    if (preg_match('/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})(?:[\s,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i', $str, $m)) {
        $d = (int)$m[1];
        $mo = (int)$m[2];
        $y = strlen($m[3]) === 2 ? '20' . $m[3] : $m[3];
        if ($d >= 1 && $d <= 31 && $mo >= 1 && $mo <= 12) {
            $dd = str_pad((string)$d, 2, '0', STR_PAD_LEFT);
            $mm = str_pad((string)$mo, 2, '0', STR_PAD_LEFT);
            if ($includeTime && isset($m[4]) && $m[4] !== '' && isset($m[5]) && $m[5] !== '') {
                $hh = (int)$m[4];
                if (!empty($m[6])) {
                    $ampm = strtoupper($m[6]);
                    if ($ampm === 'PM' && $hh < 12) $hh += 12;
                    if ($ampm === 'AM' && $hh === 12) $hh = 0;
                }
                $hStr = str_pad((string)$hh, 2, '0', STR_PAD_LEFT);
                $minStr = str_pad($m[5], 2, '0', STR_PAD_LEFT);
                return "{$y}-{$mm}-{$dd}T{$hStr}:{$minStr}:00+05:30";
            }
            return "{$y}-{$mm}-{$dd}";
        }
    }

    $ts = strtotime($str);
    if ($ts !== false) {
        return $includeTime ? gmdate('Y-m-d\TH:i:00+05:30', $ts + 19800) : gmdate('Y-m-d', $ts);
    }
    return null;
}

function parse_inr_amount($raw): ?float {
    if ($raw === null || $raw === '') return null;
    if (is_int($raw) || is_float($raw)) {
        return $raw > 0 ? (float)$raw : null;
    }

    $str = clean_text((string)$raw);
    $str = preg_replace('/(?:inr|rs\.?|₹|\/-)/iu', '', $str) ?? '';
    $str = str_replace(',', '', trim($str));
    if ($str === '' || preg_match('/^(-+|n\/a|nil|exempted?|na|tbd)$/i', $str)) {
        return null;
    }

    if (!preg_match('/(\d+(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?|lacs?|l\b|thousands?|k\b)?/i', $str, $m)) {
        return null;
    }

    $base = (float)$m[1];
    if ($base <= 0) return null;

    $unit = strtolower($m[2] ?? '');
    if (str_starts_with($unit, 'cr')) return round($base * 10000000);
    if (str_starts_with($unit, 'l')) return round($base * 100000);
    if (str_starts_with($unit, 'k') || str_starts_with($unit, 'thousand')) return round($base * 1000);
    return round($base);
}

function infer_location(?string $rawLocation, string $combinedText, string $sourcePortal): ?string {
    $cleaned = clean_text($rawLocation);
    if ($cleaned !== '' && strlen($cleaned) >= 3 && !preg_match('/^(-+|n\/a|na)$/i', $cleaned)) {
        return $cleaned;
    }

    $cities = [
        'Hyderabad', 'Secunderabad', 'Warangal', 'Karimnagar', 'Nizamabad', 'Khammam', 'Nalgonda', 'Mahabubnagar', 'Adilabad', 'Rangareddy', 'Medchal', 'Sangareddy',
        'Vijayawada', 'Amaravati', 'Visakhapatnam', 'Vizag', 'Guntur', 'Tirupati', 'Nellore', 'Kurnool', 'Kakinada', 'Rajahmundry', 'Anantapur', 'Kadapa', 'Ongole', 'Eluru', 'Mangalagiri', 'Ibrahimpatnam',
    ];
    foreach ($cities as $city) {
        if (preg_match('/\b' . preg_quote($city, '/') . '\b/i', $combinedText)) {
            $state = str_contains($sourcePortal, 'telangana') ? 'Telangana' : 'Andhra Pradesh';
            return "{$city}, {$state}";
        }
    }

    if (str_contains($sourcePortal, 'telangana')) return 'Telangana';
    if (str_contains($sourcePortal, 'apgenco') || str_contains($sourcePortal, 'apeprocurement')) return 'Andhra Pradesh';
    return null;
}

function compute_tender_status(?string $rawStatus, ?string $closingDateIso): string {
    $lower = strtolower(clean_text($rawStatus));
    if (str_contains($lower, 'cancel')) return 'cancelled';
    if (str_contains($lower, 'award')) return 'awarded';
    if (str_contains($lower, 'closed') || str_contains($lower, 'expired')) return 'closed';

    if ($closingDateIso) {
        $ts = strtotime($closingDateIso);
        if ($ts !== false) {
            $diffDays = ($ts - time()) / 86400;
            if ($diffDays < 0) return 'closed';
            if ($diffDays <= 5) return 'closing_soon';
        }
    }
    return 'open';
}

function normalize_raw_tender(array $raw, array $portalMeta): array {
    $title = mb_substr(clean_text($raw['title'] ?? $raw['description'] ?? ''), 0, 500);
    $description = clean_text($raw['description'] ?? $title);
    $combinedText = "{$title} {$description} " . ($raw['department'] ?? '') . ' ' . ($raw['organization'] ?? '');

    $publishedDate = parse_indian_date($raw['published_date'] ?? null, false);
    $closingDate = parse_indian_date($raw['closing_date'] ?? null, true);
    $openingDate = parse_indian_date($raw['opening_date'] ?? null, true);

    $estimatedValue = parse_inr_amount($raw['estimated_value'] ?? null);
    $emdAmount = parse_inr_amount($raw['emd_amount'] ?? null);
    $docFee = parse_inr_amount($raw['document_fee'] ?? null);

    return [
        'source_portal' => $portalMeta['id'],
        'source_url' => $raw['source_url'] ?? $portalMeta['baseUrl'],
        'tender_id' => clean_text($raw['tender_id'] ?? '') ?: null,
        'reference_no' => clean_text($raw['reference_no'] ?? '') ?: null,
        'published_date' => $publishedDate,
        'closing_date' => $closingDate,
        'opening_date' => $openingDate,
        'department' => clean_text($raw['department'] ?? '') ?: ($portalMeta['defaultDepartment'] ?? null),
        'organization' => clean_text($raw['organization'] ?? '') ?: ($portalMeta['defaultOrganization'] ?? null),
        'title' => $title !== '' ? $title : 'Untitled Government Tender',
        'description' => $description !== '' ? $description : $title,
        'estimated_value' => $estimatedValue,
        'currency' => 'INR',
        'emd_amount' => $emdAmount,
        'document_fee' => $docFee,
        'location' => infer_location($raw['location'] ?? null, $combinedText, $portalMeta['id']),
        'tender_type' => clean_text($raw['tender_type'] ?? '') ?: 'Open Tender',
        'status' => compute_tender_status($raw['status'] ?? null, $closingDate),
        'is_sample' => false,
        'raw_payload' => $raw['raw_payload'] ?? $raw,
        'scraped_at' => gmdate('c'),
    ];
}
