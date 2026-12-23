<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;

/**
 * Grounded JD Parser & 6-Perspective Technical Resume Evaluation Service.
 */
final class ScreeningService
{
    public static function parseJobDescription(array $provider, string $jdText): array
    {
        $system = <<<'PROMPT'
You are an expert technical recruitment analyst at Visual IT Solutions Pvt Ltd.
Parse the provided Job Description into strict, grounded JSON. Do not invent facts not present in the JD; use "Not Specified" or null when missing.
Return ONLY valid JSON matching this exact schema:
{
  "company_name": "string",
  "role_title": "string",
  "top_skills": ["skill1", "skill2"],
  "required_experience_years": number_or_null,
  "required_experience_label": "string e.g. 4-6 years or Not Specified",
  "offered_package": "string e.g. 18-24 LPA or $120k-$140k or Not Specified",
  "location": "string",
  "employment_type": "Full-Time | Contract | C2H | Hybrid | Remote | Not Specified",
  "domain_context": "concise 2-sentence summary of company context, domain, and business objective",
  "key_responsibilities": ["item1", "item2"]
}
PROMPT;

        $limits = Limitations::get();
        $jdCap = (int)($limits['truncation']['jd_parse_chars'] ?? 18000);
        $userPrompt = "Analyze this Job Description:\n\n" . mb_substr($jdText, 0, $jdCap);
        $parsed = LlmClient::generateJson($provider, $system, $userPrompt);

        return [
            'company_name' => trim((string)($parsed['company_name'] ?? 'Not Specified')) ?: 'Not Specified',
            'role_title' => trim((string)($parsed['role_title'] ?? 'Untitled Role')) ?: 'Untitled Role',
            'top_skills' => array_values(array_filter(array_map('strval', is_array($parsed['top_skills'] ?? null) ? $parsed['top_skills'] : []))),
            'required_experience_years' => is_numeric($parsed['required_experience_years'] ?? null) ? (float)$parsed['required_experience_years'] : null,
            'required_experience_label' => trim((string)($parsed['required_experience_label'] ?? 'Not Specified')) ?: 'Not Specified',
            'offered_package' => trim((string)($parsed['offered_package'] ?? 'Not Specified')) ?: 'Not Specified',
            'location' => trim((string)($parsed['location'] ?? 'Not Specified')) ?: 'Not Specified',
            'employment_type' => trim((string)($parsed['employment_type'] ?? 'Full-Time')) ?: 'Full-Time',
            'domain_context' => trim((string)($parsed['domain_context'] ?? '')),
            'key_responsibilities' => array_values(array_filter(array_map('strval', is_array($parsed['key_responsibilities'] ?? null) ? $parsed['key_responsibilities'] : []))),
        ];
    }

    public static function evaluateResume(array $provider, array $jdData, string $jdRawText, string $resumeRawText): array
    {
        $system = <<<'PROMPT'
You are TalentLens AI, the multi-stakeholder technical hiring calibration engine for Visual IT Solutions Pvt Ltd.
Evaluate the candidate's resume strictly against the Job Description using ONLY factual evidence present in the resume and JD. Never hallucinate skills or experience.

Synthesize six independent stakeholder perspectives:
1. recruiter_ta: Recruiter / Talent Acquisition Partner (career trajectory, compensation/location fit, stability, communication clarity, market readiness)
2. hiring_manager: Hiring Manager (Technical / Functional Lead) (core stack depth, day-1 delivery readiness, domain ownership, production impact)
3. peer_panel: Peer / Panel Interviewers (engineering rigor, architecture, debugging/testing maturity, collaboration signals, hands-on depth)
4. shadow_observer: Shadow / Observer (objectivity check, potential blind spots, resume signal quality, ambiguity or unverified claims to probe)
5. executive_sponsor: Executive / Leadership Sponsor (CTO, VP, or CEO) (business ROI, scalability mindset, client-facing maturity, strategic upside)
6. bar_raiser: Bar Raiser / Calibration Representative (hiring bar calibration, long-term growth slope, comparison to top-quartile peers, hire/no-hire calibration)

Return ONLY valid JSON matching this exact schema:
{
  "candidate_name": "string",
  "candidate_email": "string or empty",
  "candidate_phone": "string or empty",
  "candidate_linkedin": "string or empty",
  "candidate_experience_years": number_or_null,
  "candidate_experience_label": "string e.g. 5.5 years",
  "current_role": "string",
  "match_percentage": number_0_to_100,
  "overall_verdict": "Strong Hire | Hire | Lean Hire | Borderline | No Hire",
  "executive_summary": "3-4 sentence grounded synthesis of fit",
  "perspectives": {
    "recruiter_ta": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] },
    "hiring_manager": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] },
    "peer_panel": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] },
    "shadow_observer": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] },
    "executive_sponsor": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] },
    "bar_raiser": { "score": number_0_to_100, "verdict": "string", "assessment": "string", "key_signals": ["string"] }
  },
  "key_gaps": ["specific gap grounded in JD vs resume"],
  "bonus_skills": ["extra high-value skills candidate brings beyond JD"],
  "additional_skills_required": ["concrete skills/tools required to fully meet the JD"],
  "gap_closing_plan": [
    { "area": "string", "action": "concrete upskilling/interview-prep step", "timeframe": "e.g. 2-4 weeks", "priority": "High | Medium | Low" }
  ]
}
PROMPT;

        $limits = Limitations::get();
        $evalJdCap = (int)($limits['truncation']['eval_jd_chars'] ?? 10000);
        $evalResCap = (int)($limits['truncation']['eval_resume_chars'] ?? 16000);
        $jdSummary = json_encode($jdData, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
        $userPrompt = "=== PARSED JOB DESCRIPTION ===\n{$jdSummary}\n\n"
            . "=== RAW JOB DESCRIPTION ===\n" . mb_substr($jdRawText, 0, $evalJdCap) . "\n\n"
            . "=== CANDIDATE RESUME ===\n" . mb_substr($resumeRawText, 0, $evalResCap);

        $ev = LlmClient::generateJson($provider, $system, $userPrompt);

        $matchPct = is_numeric($ev['match_percentage'] ?? null)
            ? max(0.0, min(100.0, round((float)$ev['match_percentage'], 1)))
            : 0.0;

        $perspectiveKeys = ['recruiter_ta', 'hiring_manager', 'peer_panel', 'shadow_observer', 'executive_sponsor', 'bar_raiser'];
        $perspectives = [];
        foreach ($perspectiveKeys as $k) {
            $p = is_array($ev['perspectives'][$k] ?? null) ? $ev['perspectives'][$k] : [];
            $perspectives[$k] = [
                'score' => is_numeric($p['score'] ?? null) ? max(0, min(100, (int)round((float)$p['score']))) : (int)round($matchPct),
                'verdict' => (string)($p['verdict'] ?? 'Evaluated'),
                'assessment' => (string)($p['assessment'] ?? ''),
                'key_signals' => array_values(array_map('strval', is_array($p['key_signals'] ?? null) ? $p['key_signals'] : [])),
            ];
        }

        return [
            'candidate_name' => trim((string)($ev['candidate_name'] ?? 'Unknown Candidate')) ?: 'Unknown Candidate',
            'candidate_email' => trim((string)($ev['candidate_email'] ?? '')),
            'candidate_phone' => trim((string)($ev['candidate_phone'] ?? '')),
            'candidate_linkedin' => trim((string)($ev['candidate_linkedin'] ?? '')),
            'candidate_experience_years' => is_numeric($ev['candidate_experience_years'] ?? null) ? (float)$ev['candidate_experience_years'] : null,
            'candidate_experience_label' => trim((string)($ev['candidate_experience_label'] ?? 'Not Specified')) ?: 'Not Specified',
            'current_role' => trim((string)($ev['current_role'] ?? '')),
            'match_percentage' => $matchPct,
            'overall_verdict' => trim((string)($ev['overall_verdict'] ?? 'Evaluated')),
            'executive_summary' => trim((string)($ev['executive_summary'] ?? '')),
            'perspectives' => $perspectives,
            'key_gaps' => array_values(array_map('strval', is_array($ev['key_gaps'] ?? null) ? $ev['key_gaps'] : [])),
            'bonus_skills' => array_values(array_map('strval', is_array($ev['bonus_skills'] ?? null) ? $ev['bonus_skills'] : [])),
            'additional_skills_required' => array_values(array_map('strval', is_array($ev['additional_skills_required'] ?? null) ? $ev['additional_skills_required'] : [])),
            'gap_closing_plan' => is_array($ev['gap_closing_plan'] ?? null) ? $ev['gap_closing_plan'] : [],
            'raw_llm_json' => $ev,
        ];
    }

    public static function persistJd(PDO $pdo, int $userId, string $origName, string $storedPath, string $ext, string $rawText, array $parsed, string $providerKey): int
    {
        $stmt = $pdo->prepare(
            'INSERT INTO job_descriptions (uploaded_by, original_filename, stored_path, file_ext, company_name, role_title, top_skills_json, required_experience_years, required_experience_label, offered_package, location, employment_type, domain_context, raw_text, parsed_json, llm_provider_used)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $userId,
            $origName,
            $storedPath,
            $ext,
            $parsed['company_name'],
            $parsed['role_title'],
            json_encode($parsed['top_skills'], JSON_UNESCAPED_UNICODE),
            $parsed['required_experience_years'],
            $parsed['required_experience_label'],
            $parsed['offered_package'],
            $parsed['location'],
            $parsed['employment_type'],
            $parsed['domain_context'],
            $rawText,
            json_encode($parsed, JSON_UNESCAPED_UNICODE),
            $providerKey,
        ]);
        return (int)$pdo->lastInsertId();
    }

    public static function persistResumeAndInsight(PDO $pdo, int $jdId, int $userId, string $origName, string $storedPath, string $ext, string $rawText, array $eval, array $provider): int
    {
        $pdo->beginTransaction();
        try {
            $rStmt = $pdo->prepare(
                'INSERT INTO resumes (jd_id, uploaded_by, original_filename, stored_path, file_ext, candidate_name, candidate_email, candidate_phone, candidate_linkedin, candidate_experience_years, candidate_experience_label, current_role, match_percentage, raw_text)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $rStmt->execute([
                $jdId,
                $userId,
                $origName,
                $storedPath,
                $ext,
                $eval['candidate_name'],
                $eval['candidate_email'],
                $eval['candidate_phone'],
                $eval['candidate_linkedin'],
                $eval['candidate_experience_years'],
                $eval['candidate_experience_label'],
                $eval['current_role'],
                $eval['match_percentage'],
                $rawText,
            ]);
            $resumeId = (int)$pdo->lastInsertId();

            $iStmt = $pdo->prepare(
                'INSERT INTO screening_insights (resume_id, jd_id, match_percentage, overall_verdict, executive_summary, perspectives_json, key_gaps_json, bonus_skills_json, additional_skills_required_json, gap_closing_plan_json, llm_provider_key, llm_model_name, raw_llm_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $iStmt->execute([
                $resumeId,
                $jdId,
                $eval['match_percentage'],
                $eval['overall_verdict'],
                $eval['executive_summary'],
                json_encode($eval['perspectives'], JSON_UNESCAPED_UNICODE),
                json_encode($eval['key_gaps'], JSON_UNESCAPED_UNICODE),
                json_encode($eval['bonus_skills'], JSON_UNESCAPED_UNICODE),
                json_encode($eval['additional_skills_required'], JSON_UNESCAPED_UNICODE),
                json_encode($eval['gap_closing_plan'], JSON_UNESCAPED_UNICODE),
                $provider['provider_key'],
                $provider['model_name'],
                json_encode($eval['raw_llm_json'], JSON_UNESCAPED_UNICODE),
            ]);
            $pdo->commit();
            return $resumeId;
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }
}
