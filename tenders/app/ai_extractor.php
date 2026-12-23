<?php
declare(strict_types=1);

require_once __DIR__ . '/normalizer.php';

function classify_deterministic(array $tender): array {
    $primaryText = clean_text(($tender['title'] ?? '') . ' ' . ($tender['description'] ?? ''));
    $deptText = clean_text(($tender['department'] ?? '') . ' ' . ($tender['organization'] ?? ''));

    $rules = [
        [
            'category' => 'Software Development',
            'weight' => 32,
            'tags' => ['Software Development'],
            'patterns' => [
                '/\bsoftware\s+(?:development|design|implementation|maintenance|amc|customization|upgrade|suite|solution|licenses?|subscription)\b/i',
                '/\b(?:web\s+application|web\s+portal|mobile\s+app(?:lication)?|android\s+app|ios\s+app|citizen\s+portal|e-?governance)\b/i',
                '/\b(?:full[- ]stack|microservices|api\s+gateway|saas|source\s+code|gis\s+(?:application|software|mapping)|hmis|ifmis|lms|hrms|e-?office)\b/i',
                '/\b(?:application\s+development|custom\s+software|digital\s+platform|dashboard\s+development|ai\s+driven\s+(?:mobile|web|software|platform))\b/i',
                '/\bdesign,?\s+development,?\s+implementation\b/i',
            ],
        ],
        [
            'category' => 'ERP / Cloud / Networking',
            'weight' => 32,
            'tags' => ['ERP / Cloud / Networking'],
            'patterns' => [
                '/\b(?:sap\s+s\/4hana|sap\s+erp|sap\s+basis|sap\s+abap|oracle\s+erp|erp\s+(?:implementation|support|modernization|upgrade|amc|software))\b/i',
                '/\b(?:cloud\s+(?:migration|hosting|infrastructure|services|sandbox|native|mobile|storage|computing)|meity\s+cloud|aws|azure|gcp|kubernetes|vmware|virtualization)\b/i',
                '/\b(?:sd-?wan|mpls|lan\/wan|firewall|next[- ]gen\s+firewall|network\s+(?:security|operations|maintenance|infrastructure|switches)|managed\s+noc|structured\s+cabling|leased\s+line|internet\s+bandwidth)\b/i',
                '/\b(?:data\s*center|apdc|server\s+(?:virtualization|rack|hosting|storage)|scada\s+(?:software|server|network|system))\b/i',
            ],
        ],
        [
            'category' => 'Staff Augmentation',
            'weight' => 30,
            'tags' => ['Staff Augmentation', 'Manpower'],
            'patterns' => [
                '/\bstaff\s+augmentation\b/i',
                '/\b(?:it\s+staffing|technical\s+staffing|resource\s+augmentation|empanelment\s+of\s+(?:it|software|manpower)\s+(?:staffing|manpower|agencies|vendors))\b/i',
                '/\b(?:project\s+management\s+unit|\bpmu\b\s+(?:consultants|resources|team|services)|developers?\s+on\s+contract|resident\s+(?:it\s+)?engineers?)\b/i',
                '/\b(?:software\s+engineers?|it\s+consultants?|devops\s+engineers?|qa\s+testers?|ui\/ux\s+designers?|database\s+administrators?)\b/i',
            ],
        ],
        [
            'category' => 'Manpower',
            'weight' => 28,
            'tags' => ['Manpower'],
            'patterns' => [
                '/\b(?:manpower\s+(?:supply|outsourcing|services|deployment|hiring|agency|support)|outsourcing\s+of\s+.*?(?:manpower|staff|personnel|operators|services))\b/i',
                '/\b(?:providing|supply\s+of|hiring\s+of|engagement\s+of)\s+(?:\d+\s+)?(?:skilled|semi[- ]skilled|technical|it|office|outsourced|contract)\s+(?:manpower|personnel|staff|operators)\b/i',
                '/\b(?:data\s+entry\s+operators?|computer\s+operators?|scanning\s+technicians?|digitization\s+(?:manpower|staff|of\s+records)|digitised|digitized)\b/i',
                '/\b(?:call\s+center|call\s+centre|helpdesk\s+(?:operators|executives|manpower|support\s+team)|outsourcing\s+agency)\b/i',
            ],
        ],
        [
            'category' => 'Facility Management',
            'weight' => 28,
            'tags' => ['Facility Management'],
            'patterns' => [
                '/\b(?:it\s+facility\s+management|facility\s+management\s+services|\bfms\b\s+(?:services|support|engineers))\b/i',
                '/\b(?:desktop\s+support|workstation\s+maintenance|data\s+center\s+(?:operations|maintenance|support)|server\s*(?:&|and|\/)\s*storage\s+maintenance)\b/i',
                '/\b(?:comprehensive\s+amc\s+of\s+(?:computers|desktops|laptops|servers|it\s+infrastructure|pcs|printers|network|cctv|ups))\b/i',
                '/\b(?:annual\s+maintenance\s+contract|amc)\s+(?:of|for)\s+(?:computers|it\s+|servers|software|network|cctv|biometric)\b/i',
            ],
        ],
        [
            'category' => 'IT Services',
            'weight' => 26,
            'tags' => ['IT Services'],
            'patterns' => [
                '/\b(?:it\s+services|system\s+integrator|managed\s+it\s+services|managed\s+soc|security\s+operations\s+center)\b/i',
                '/\b(?:cyber\s*security|vapt|cert-?in|security\s+audit|iso\s*27001|forensics|magnet\s+axiom|msab\s+xry|penetration\s+testing)\b/i',
                '/\b(?:digitization|digitisation|digitised|it\s+consulting|it\s+helpdesk|biometric\s+attendance|facial\s+recognition|cctns|digilocker|abdm|aadhaar\s+center|meeseva)\b/i',
                '/\b(?:information\s+technology|desktop\s+computers|servers\s+and\s+storage|cctv\s+surveillance\s+system|smart\s+class|video\s+conferencing|command\s+control\s+center)\b/i',
            ],
        ],
    ];

    $tagPatterns = [
        'SAP / ERP' => '/\b(?:sap|s\/4hana|oracle\s+erp|erp)\b/i',
        'Cloud' => '/\b(?:cloud|meity|aws|azure|gcp|kubernetes|saas|virtualization)\b/i',
        'Networking' => '/\b(?:sd-?wan|mpls|lan\/wan|firewall|noc|networking|switches|cabling|bandwidth)\b/i',
        'Cybersecurity' => '/\b(?:soc|vapt|cert-?in|cyber\s*security|firewall|forensics|axiom|xry|security\s+audit)\b/i',
        'Web & Mobile' => '/\b(?:web\s+portal|mobile\s+app|mobile\s+based|android|ios|full[- ]stack|api)\b/i',
        'Manpower Outsourcing' => '/\b(?:manpower|outsourcing|data\s+entry|computer\s+operator|contract\s+basis)\b/i',
        'Staff Augmentation' => '/\b(?:staff\s+augmentation|pmu|empanelment|developers|consultants)\b/i',
        'IT FMS / AMC' => '/\b(?:facility\s+management|\bfms\b|desktop\s+support|amc|data\s*center)\b/i',
        'Helpdesk / Call Center' => '/\b(?:helpdesk|call\s+cent(?:er|re)|crm|support\s+desk)\b/i',
        'AI / Biometrics / GIS' => '/\b(?:ai\s+driven|artificial\s+intelligence|facial\s+recognition|biometric|analytics|gis|aadhaar)\b/i',
        'Digitization' => '/\b(?:digiti[sz]ation|digiti[sz]ed|scanning|ingestion\s+of\s+digiti[sz]ed)\b/i',
    ];

    $exclusions = [
        '/\b(?:laying\s+of\s+(?:bt|cc)\s+road|widening\s+of\s+road|construction\s+of\s+(?:culvert|bridge|drain|compound\s+wall|school\s+building|check\s+dam|overhead\s+tank|road))\b/i',
        '/\b(?:desilting|canal\s+lining|borewell|hand\s+pump|pipeline\s+laying|swg\s+line|civil\s+works|earth\s+work|asphalting|white\s+washing)\b/i',
        '/\b(?:supply\s+of\s+(?:cement|bitumen|sand|gravel|bricks|medicines|surgical|fertilizers|seeds|uniforms|food\s+grains|coal|lubricants|hydrogen\s+gas|steel\s+rails|welding))\b/i',
        '/\b(?:ro\s+plant|aerial\s+tower\s+wagon|hydraulically\s+operated|bottom\s+ash|boiler|turbine|kitchen\s+equipment|catering|mess\s+services|sweeping|sanitation|garbage\s+collection|ambulance\s+hiring|hiring\s+of\s+(?:vehicles|cars|jeeps|buses|trucks|tippers|tractors)|cabin\s+acs|hemm)\b/i',
    ];

    $score = 0;
    $catScores = [];
    $tags = [];

    foreach ($rules as $rule) {
        $hits = 0;
        foreach ($rule['patterns'] as $pattern) {
            if (preg_match($pattern, $primaryText)) {
                $hits++;
            }
        }
        if ($hits > 0) {
            $catScore = $rule['weight'] + min($hits - 1, 3) * 12;
            $cat = $rule['category'];
            $catScores[$cat] = ($catScores[$cat] ?? 0) + $catScore;
            $score += $catScore;
            foreach ($rule['tags'] as $t) {
                $tags[$t] = true;
            }
        }
    }

    if ($score > 0 && preg_match('/\b(technology\s+services|apts|tsts|tgts|information\s+technology|cyber\s+security|ite&c|meeseva)\b/i', $deptText)) {
        $score += 12;
    }

    foreach ($tagPatterns as $label => $pattern) {
        if (preg_match($pattern, $primaryText)) {
            $tags[$label] = true;
        }
    }

    foreach ($exclusions as $neg) {
        if (preg_match($neg, $primaryText)) {
            $score -= 45;
        }
    }

    $normalizedScore = max(0, min(100, $score));
    $primaryCategory = 'IT Services';
    $best = -1;
    foreach ($catScores as $cat => $cs) {
        if ($cs > $best) {
            $best = $cs;
            $primaryCategory = $cat;
        }
    }

    $deptLabel = $tender['department'] ?: ($tender['organization'] ?: 'Government Department');
    $val = $tender['estimated_value'] ?? null;
    $valNote = '';
    if (is_numeric($val) && (float)$val > 0) {
        $num = (float)$val;
        if ($num >= 10000000) $valNote = ' (Est. ₹' . number_format($num / 10000000, 2) . ' Cr)';
        elseif ($num >= 100000) $valNote = ' (Est. ₹' . number_format($num / 100000, 2) . ' Lakh)';
        else $valNote = ' (Est. ₹' . number_format($num, 0) . ')';
    }
    $closeNote = !empty($tender['closing_date']) ? ' Bids close on ' . substr((string)$tender['closing_date'], 0, 10) . '.' : '';
    $shortTitle = mb_substr(clean_text((string)($tender['title'] ?? 'procurement tender')), 0, 175);

    return [
        'isRelevant' => $normalizedScore >= 26,
        'relevanceScore' => $normalizedScore,
        'primaryCategory' => $primaryCategory,
        'categoryTags' => array_slice(array_keys($tags), 0, 6),
        'aiSummary' => "{$deptLabel} invites bids for {$shortTitle}{$valNote}. Categorized under {$primaryCategory}.{$closeNote}",
    ];
}

function call_tender_llm_json(array $llmConfig, string $systemPrompt, string $userPrompt): ?array {
    // Prefer TalentLens AI's shared LlmClient directly when available (zero duplicated client logic)
    if (
        class_exists('\\TalentLens\\LlmClient') &&
        !empty($llmConfig['talentlensProvider']) &&
        is_array($llmConfig['talentlensProvider'])
    ) {
        return \TalentLens\LlmClient::generateJson(
            $llmConfig['talentlensProvider'],
            $systemPrompt,
            $userPrompt
        );
    }

    $apiKey = trim((string)($llmConfig['apiKey'] ?? ''));
    if ($apiKey === '') {
        return null;
    }

    $providerType = strtolower((string)($llmConfig['providerType'] ?? 'openai_compatible'));
    $baseUrl = rtrim((string)($llmConfig['baseUrl'] ?? 'https://api.openai.com/v1'), '/');
    $model = trim((string)($llmConfig['model'] ?? 'gpt-4o-mini'));

    if ($providerType === 'gemini') {
        $url = "{$baseUrl}/models/" . rawurlencode($model) . ':generateContent?key=' . rawurlencode($apiKey);
        $headers = ['Content-Type: application/json'];
        $payload = [
            'systemInstruction' => ['parts' => [['text' => $systemPrompt]]],
            'contents' => [['role' => 'user', 'parts' => [['text' => $userPrompt]]]],
            'generationConfig' => ['temperature' => 0.1, 'responseMimeType' => 'application/json'],
        ];
    } elseif ($providerType === 'anthropic') {
        $url = str_ends_with($baseUrl, '/messages') ? $baseUrl : "{$baseUrl}/messages";
        $headers = [
            'Content-Type: application/json',
            'x-api-key: ' . $apiKey,
            'anthropic-version: 2023-06-01',
        ];
        $payload = [
            'model' => $model,
            'max_tokens' => 1024,
            'temperature' => 0.1,
            'system' => $systemPrompt,
            'messages' => [['role' => 'user', 'content' => $userPrompt]],
        ];
    } else {
        $url = str_ends_with($baseUrl, '/chat/completions') ? $baseUrl : "{$baseUrl}/chat/completions";
        $headers = [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $apiKey,
        ];
        $payload = [
            'model' => $model,
            'temperature' => 0.1,
            'response_format' => ['type' => 'json_object'],
            'messages' => [
                ['role' => 'system', 'content' => $systemPrompt],
                ['role' => 'user', 'content' => $userPrompt],
            ],
        ];
    }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
    ]);
    $resp = curl_exec($ch);
    $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    if ($resp === false || $httpCode < 200 || $httpCode >= 300) {
        return null;
    }

    $data = json_decode((string)$resp, true);
    if (!is_array($data)) {
        return null;
    }

    $rawText = match ($providerType) {
        'gemini' => $data['candidates'][0]['content']['parts'][0]['text'] ?? null,
        'anthropic' => $data['content'][0]['text'] ?? null,
        default => $data['choices'][0]['message']['content'] ?? null,
    };

    if (!is_string($rawText) || trim($rawText) === '') {
        return null;
    }

    $clean = trim($rawText);
    $parsed = json_decode($clean, true);
    if (is_array($parsed)) {
        return $parsed;
    }
    if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $clean, $m)) {
        $parsed = json_decode($m[1], true);
        if (is_array($parsed)) {
            return $parsed;
        }
    }
    $start = strpos($clean, '{');
    $end = strrpos($clean, '}');
    if ($start !== false && $end !== false && $end > $start) {
        $parsed = json_decode(substr($clean, $start, $end - $start + 1), true);
        if (is_array($parsed)) {
            return $parsed;
        }
    }
    return null;
}

function analyze_tender_with_ai(array $tender, array $llmConfig, int &$llmCallsUsed): array {
    $det = classify_deterministic($tender);
    $apiKey = trim((string)($llmConfig['apiKey'] ?? ''));
    $maxCalls = (int)($llmConfig['maxItemsPerRun'] ?? 40);

    if ($apiKey === '' || $llmCallsUsed >= $maxCalls || $det['relevanceScore'] < 12) {
        return array_merge($tender, [
            'is_relevant' => $det['isRelevant'],
            'relevance_score' => $det['relevanceScore'],
            'primary_category' => $det['primaryCategory'],
            'category_tags' => $det['categoryTags'],
            'ai_summary' => $det['aiSummary'],
        ]);
    }

    $llmCallsUsed++;
    $systemPrompt = 'You are a precise Indian government procurement analyst. Respond ONLY with valid JSON.';
    $userPrompt = implode("\n", [
        'Classify relevance to: Manpower, IT Services, Software Development, Staff Augmentation, Facility Management (IT/Manpower), or ERP / Cloud / Networking.',
        'Return strict JSON keys: is_relevant (bool), relevance_score (0-100), primary_category (one of "Manpower", "IT Services", "Software Development", "Staff Augmentation", "Facility Management", "ERP / Cloud / Networking"), category_tags (array of 2-6 concise tags), ai_summary (max 240 chars plain-English summary).',
        'Portal: ' . ($tender['source_portal'] ?? ''),
        'Tender ID: ' . ($tender['tender_id'] ?? 'N/A'),
        'Department: ' . ($tender['department'] ?? ''),
        'Organization: ' . ($tender['organization'] ?? ''),
        'Title: ' . ($tender['title'] ?? ''),
        'Description: ' . mb_substr((string)($tender['description'] ?? ''), 0, 1200),
        'Estimated Value (INR): ' . (isset($tender['estimated_value']) && $tender['estimated_value'] !== null ? (string)$tender['estimated_value'] : 'Not Disclosed'),
        'Closing Date: ' . ($tender['closing_date'] ?? 'Unknown'),
    ]);

    try {
        $parsed = call_tender_llm_json($llmConfig, $systemPrompt, $userPrompt);
        if (is_array($parsed)) {
            $summary = clean_text((string)($parsed['ai_summary'] ?? ''));
            return array_merge($tender, [
                'is_relevant' => isset($parsed['is_relevant']) ? (bool)$parsed['is_relevant'] : $det['isRelevant'],
                'relevance_score' => max(0, min(100, (int)($parsed['relevance_score'] ?? $det['relevanceScore']))),
                'primary_category' => trim((string)($parsed['primary_category'] ?? '')) !== '' ? (string)$parsed['primary_category'] : $det['primaryCategory'],
                'category_tags' => is_array($parsed['category_tags'] ?? null) && count($parsed['category_tags'])
                    ? array_slice(array_values(array_map('strval', $parsed['category_tags'])), 0, 6)
                    : $det['categoryTags'],
                'ai_summary' => $summary !== '' ? mb_substr($summary, 0, 320) : $det['aiSummary'],
            ]);
        }
    } catch (\Throwable $e) {
        // Gracefully fall back to deterministic keyword/regex classification on any API/rate-limit error
    }

    return array_merge($tender, [
        'is_relevant' => $det['isRelevant'],
        'relevance_score' => $det['relevanceScore'],
        'primary_category' => $det['primaryCategory'],
        'category_tags' => $det['categoryTags'],
        'ai_summary' => $det['aiSummary'],
    ]);
}
