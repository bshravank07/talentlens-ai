import { decryptSecret, getConfig, maskSecret } from './core.mjs';
import { getLimitations } from '../config/limitations.mjs';

export function resolveProviderKey(provider) {
  const dbKey = decryptSecret(provider.api_key_encrypted);
  if (dbKey) return { key: dbKey, source: 'db', masked: maskSecret(dbKey) };
  const envName = (provider.env_key_name || '').trim();
  if (envName) {
    const envVal = getConfig(envName, '');
    if (envVal) return { key: envVal, source: 'env', masked: maskSecret(envVal) };
  }
  return { key: '', source: 'none', masked: '' };
}

export function getActiveProvider(db) {
  const provider = db.prepare('SELECT * FROM llm_providers WHERE is_active = 1 AND is_enabled = 1 LIMIT 1').get();
  if (!provider) {
    const err = new Error('No active LLM provider is enabled. Please ask an Administrator to enable and select an active LLM provider in Admin -> LLM Provider Manager.');
    err.status = 422;
    throw err;
  }
  const resolved = resolveProviderKey(provider);
  if (!resolved.key) {
    const hint = provider.env_key_name ? ` or set ${provider.env_key_name} in .env` : '';
    const err = new Error(`Active LLM provider '${provider.display_name}' does not have a valid API key configured. Please add an API key in Admin -> LLM Provider Manager${hint}.`);
    err.status = 422;
    throw err;
  }
  return { ...provider, _resolved_key: resolved.key, _key_source: resolved.source };
}

function extractJsonFromText(text) {
  const clean = String(text || '').trim();
  try { return JSON.parse(clean); } catch {}
  const fence = clean.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch {}
  }
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { return JSON.parse(clean.slice(start, end + 1)); } catch {}
  }
  return null;
}

async function postJson(url, payload, headers) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90000),
    });
  } catch (e) {
    const isTimeout = e?.name === 'TimeoutError' || /timeout|aborted/i.test(String(e?.message || ''));
    const err = new Error(isTimeout
      ? 'LLM provider request timed out. Split your upload into smaller batches (5–10 resumes).'
      : `Network error contacting LLM provider: ${e.message}`);
    err.status = isTimeout ? 504 : 502;
    err.code = isTimeout ? 'UPSTREAM_TIMEOUT' : 'LLM_NETWORK_ERROR';
    throw err;
  }
  const bodyText = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(bodyText); } catch {}
  if (!res.ok) {
    const msg = parsed?.error?.message || parsed?.message || bodyText.replace(/<[^>]+>/g, '').slice(0, 260);
    if (res.status === 429) {
      const err = new Error(`LLM provider rate limit or quota exceeded (HTTP 429): ${msg}`);
      err.status = 429;
      err.code = 'RATE_LIMIT_EXCEEDED';
      throw err;
    }
    if (res.status === 504 || res.status === 408) {
      const err = new Error(`LLM provider gateway timed out (HTTP ${res.status}): ${msg}`);
      err.status = 504;
      err.code = 'UPSTREAM_TIMEOUT';
      throw err;
    }
    const err = new Error(`LLM API request failed (HTTP ${res.status}): ${msg}`);
    err.status = 502;
    err.code = 'LLM_UPSTREAM_ERROR';
    throw err;
  }
  if (!parsed || typeof parsed !== 'object') {
    const err = new Error('LLM API returned invalid JSON payload.');
    err.status = 502;
    throw err;
  }
  return parsed;
}

export async function generateJson(provider, systemPrompt, userPrompt, overrideKey = null) {
  const apiKey = overrideKey || provider._resolved_key || resolveProviderKey(provider).key;
  if (!apiKey) {
    const err = new Error(`No API key configured for provider '${provider.display_name}'.`);
    err.status = 422;
    throw err;
  }
  const baseUrl = String(provider.api_base_url).replace(/\/+$/, '');
  const model = String(provider.model_name);
  let rawText = '';

  if (provider.provider_type === 'gemini') {
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await postJson(url, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
    }, { 'Content-Type': 'application/json' });
    rawText = res?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText.trim()) {
      const reason = res?.candidates?.[0]?.finishReason || res?.promptFeedback?.blockReason || 'empty response';
      const err = new Error(`Gemini API returned no content (${reason}).`);
      err.status = 502;
      throw err;
    }
  } else if (provider.provider_type === 'anthropic') {
    const url = baseUrl.endsWith('/messages') ? baseUrl : `${baseUrl}/messages`;
    const res = await postJson(url, {
      model,
      max_tokens: 4096,
      temperature: 0.2,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }, {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    });
    rawText = res?.content?.[0]?.text || '';
  } else {
    const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    const res = await postJson(url, {
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }, {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    });
    rawText = res?.choices?.[0]?.message?.content || '';
  }

  const parsed = extractJsonFromText(rawText);
  if (!parsed || typeof parsed !== 'object') {
    const err = new Error(`LLM provider '${provider.display_name}' returned an unreadable non-JSON response.`);
    err.status = 502;
    throw err;
  }
  return parsed;
}

export async function testProviderConnection(provider, overrideKey = null) {
  const start = Date.now();
  const reply = await generateJson(
    provider,
    'You are a connectivity check responder. Always return valid JSON only.',
    'Reply with {"status":"ok","service":"TalentLens AI"} and nothing else.',
    overrideKey
  );
  return {
    ok: true,
    latency_ms: Date.now() - start,
    model: provider.model_name,
    provider: provider.display_name,
    reply,
  };
}

export async function parseJobDescription(provider, jdText) {
  const system = `You are an expert technical recruitment analyst at Visual IT Solutions Pvt Ltd.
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
}`;
  const limits = getLimitations();
  const p = await generateJson(provider, system, `Analyze this Job Description:\n\n${jdText.slice(0, limits.truncation.jd_parse_chars)}`);
  return {
    company_name: String(p.company_name || 'Not Specified').trim() || 'Not Specified',
    role_title: String(p.role_title || 'Untitled Role').trim() || 'Untitled Role',
    top_skills: Array.isArray(p.top_skills) ? p.top_skills.map(String).filter(Boolean) : [],
    required_experience_years: Number.isFinite(Number(p.required_experience_years)) && p.required_experience_years !== null ? Number(p.required_experience_years) : null,
    required_experience_label: String(p.required_experience_label || 'Not Specified').trim() || 'Not Specified',
    offered_package: String(p.offered_package || 'Not Specified').trim() || 'Not Specified',
    location: String(p.location || 'Not Specified').trim() || 'Not Specified',
    employment_type: String(p.employment_type || 'Full-Time').trim() || 'Full-Time',
    domain_context: String(p.domain_context || '').trim(),
    key_responsibilities: Array.isArray(p.key_responsibilities) ? p.key_responsibilities.map(String).filter(Boolean) : [],
  };
}

export async function evaluateResume(provider, jdData, jdRawText, resumeRawText) {
  const system = `You are TalentLens AI, the multi-stakeholder technical hiring calibration engine for Visual IT Solutions Pvt Ltd.
Evaluate the candidate's resume strictly against the Job Description using ONLY factual evidence present in the resume and JD. Never hallucinate skills or experience.

Synthesize six independent stakeholder perspectives:
1. recruiter_ta: Recruiter / Talent Acquisition Partner
2. hiring_manager: Hiring Manager (Technical / Functional Lead)
3. peer_panel: Peer / Panel Interviewers
4. shadow_observer: Shadow / Observer
5. executive_sponsor: Executive / Leadership Sponsor (CTO, VP, or CEO)
6. bar_raiser: Bar Raiser / Calibration Representative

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
  "key_gaps": ["string"],
  "bonus_skills": ["string"],
  "additional_skills_required": ["string"],
  "gap_closing_plan": [
    { "area": "string", "action": "string", "timeframe": "string", "priority": "High | Medium | Low" }
  ]
}`;
  const limits = getLimitations();
  const userPrompt = `=== PARSED JOB DESCRIPTION ===\n${JSON.stringify(jdData, null, 2)}\n\n=== RAW JOB DESCRIPTION ===\n${jdRawText.slice(0, limits.truncation.eval_jd_chars)}\n\n=== CANDIDATE RESUME ===\n${resumeRawText.slice(0, limits.truncation.eval_resume_chars)}`;
  const ev = await generateJson(provider, system, userPrompt);

  const matchPct = Number.isFinite(Number(ev.match_percentage))
    ? Math.max(0, Math.min(100, Math.round(Number(ev.match_percentage) * 10) / 10))
    : 0;

  const pKeys = ['recruiter_ta', 'hiring_manager', 'peer_panel', 'shadow_observer', 'executive_sponsor', 'bar_raiser'];
  const perspectives = {};
  for (const k of pKeys) {
    const p = ev.perspectives?.[k] || {};
    perspectives[k] = {
      score: Number.isFinite(Number(p.score)) ? Math.max(0, Math.min(100, Math.round(Number(p.score)))) : Math.round(matchPct),
      verdict: String(p.verdict || 'Evaluated'),
      assessment: String(p.assessment || ''),
      key_signals: Array.isArray(p.key_signals) ? p.key_signals.map(String) : [],
    };
  }

  return {
    candidate_name: String(ev.candidate_name || 'Unknown Candidate').trim() || 'Unknown Candidate',
    candidate_email: String(ev.candidate_email || '').trim(),
    candidate_phone: String(ev.candidate_phone || '').trim(),
    candidate_linkedin: String(ev.candidate_linkedin || '').trim(),
    candidate_experience_years: Number.isFinite(Number(ev.candidate_experience_years)) && ev.candidate_experience_years !== null ? Number(ev.candidate_experience_years) : null,
    candidate_experience_label: String(ev.candidate_experience_label || 'Not Specified').trim() || 'Not Specified',
    current_role: String(ev.current_role || '').trim(),
    match_percentage: matchPct,
    overall_verdict: String(ev.overall_verdict || 'Evaluated').trim(),
    executive_summary: String(ev.executive_summary || '').trim(),
    perspectives,
    key_gaps: Array.isArray(ev.key_gaps) ? ev.key_gaps.map(String) : [],
    bonus_skills: Array.isArray(ev.bonus_skills) ? ev.bonus_skills.map(String) : [],
    additional_skills_required: Array.isArray(ev.additional_skills_required) ? ev.additional_skills_required.map(String) : [],
    gap_closing_plan: Array.isArray(ev.gap_closing_plan) ? ev.gap_closing_plan : [],
    raw_llm_json: ev,
  };
}
