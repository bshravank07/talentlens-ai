<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;

/**
 * Real LLM API client supporting Google Gemini, OpenAI, Anthropic, and custom OpenAI-compatible providers.
 * Strictly NO mock or fallback fake scores — returns clear errors if unconfigured or upstream fails.
 */
final class LlmClient
{
    public static function resolveProviderKey(array $provider): array
    {
        $dbKey = Crypto::decryptSecret($provider['api_key_encrypted'] ?? null);
        if ($dbKey !== '') {
            return ['key' => $dbKey, 'source' => 'db', 'masked' => Crypto::maskSecret($dbKey)];
        }
        $envName = trim((string)($provider['env_key_name'] ?? ''));
        if ($envName !== '') {
            $envVal = Config::get($envName, '');
            if ($envVal !== null && $envVal !== '') {
                return ['key' => $envVal, 'source' => 'env', 'masked' => Crypto::maskSecret($envVal)];
            }
        }
        return ['key' => '', 'source' => 'none', 'masked' => ''];
    }

    public static function getActiveProvider(PDO $pdo): array
    {
        $stmt = $pdo->query('SELECT * FROM llm_providers WHERE is_active = 1 AND is_enabled = 1 LIMIT 1');
        $provider = $stmt->fetch();
        if (!$provider) {
            throw new \RuntimeException('No active LLM provider is enabled. Please ask an Administrator to enable and select an active LLM provider in Admin -> LLM Provider Manager.', 422);
        }
        $resolved = self::resolveProviderKey($provider);
        if ($resolved['key'] === '') {
            $envHint = !empty($provider['env_key_name']) ? " or set {$provider['env_key_name']} in .env" : '';
            throw new \RuntimeException("Active LLM provider '{$provider['display_name']}' does not have a valid API key configured. Please add an API key in Admin -> LLM Provider Manager{$envHint}.", 422);
        }
        $provider['_resolved_key'] = $resolved['key'];
        $provider['_key_source'] = $resolved['source'];
        return $provider;
    }

    public static function generateJson(array $provider, string $systemPrompt, string $userPrompt, ?string $overrideKey = null): array
    {
        $apiKey = $overrideKey !== null && $overrideKey !== '' ? $overrideKey : ($provider['_resolved_key'] ?? self::resolveProviderKey($provider)['key']);
        if ($apiKey === '') {
            throw new \RuntimeException("No API key configured for provider '{$provider['display_name']}'.", 422);
        }

        $type = $provider['provider_type'];
        $baseUrl = rtrim((string)$provider['api_base_url'], '/');
        $model = (string)$provider['model_name'];

        $rawText = match ($type) {
            'gemini' => self::callGemini($baseUrl, $model, $apiKey, $systemPrompt, $userPrompt),
            'anthropic' => self::callAnthropic($baseUrl, $model, $apiKey, $systemPrompt, $userPrompt),
            default => self::callOpenAiCompatible($baseUrl, $model, $apiKey, $systemPrompt, $userPrompt),
        };

        $parsed = self::extractJson($rawText);
        if (!is_array($parsed)) {
            throw new \RuntimeException("LLM provider '{$provider['display_name']}' returned an unreadable non-JSON response. Please retry or verify the selected model.", 502);
        }
        return $parsed;
    }

    public static function testConnection(array $provider, ?string $overrideKey = null): array
    {
        $started = microtime(true);
        $result = self::generateJson(
            $provider,
            'You are a connectivity check responder. Always return valid JSON only.',
            'Reply with {"status":"ok","service":"TalentLens AI"} and nothing else.',
            $overrideKey
        );
        $latencyMs = (int)round((microtime(true) - $started) * 1000);
        return [
            'ok' => true,
            'latency_ms' => $latencyMs,
            'model' => $provider['model_name'],
            'provider' => $provider['display_name'],
            'reply' => $result,
        ];
    }

    private static function callGemini(string $baseUrl, string $model, string $apiKey, string $systemPrompt, string $userPrompt): string
    {
        $url = "{$baseUrl}/models/" . rawurlencode($model) . ":generateContent?key=" . rawurlencode($apiKey);
        $payload = [
            'systemInstruction' => ['parts' => [['text' => $systemPrompt]]],
            'contents' => [
                ['role' => 'user', 'parts' => [['text' => $userPrompt]]],
            ],
            'generationConfig' => [
                'temperature' => 0.2,
                'responseMimeType' => 'application/json',
            ],
        ];
        $res = self::httpPostJson($url, $payload, ['Content-Type: application/json']);
        $text = $res['candidates'][0]['content']['parts'][0]['text'] ?? null;
        if (!is_string($text) || trim($text) === '') {
            $blockReason = $res['candidates'][0]['finishReason'] ?? $res['promptFeedback']['blockReason'] ?? 'empty response';
            throw new \RuntimeException("Gemini API returned no content ({$blockReason}).", 502);
        }
        return $text;
    }

    private static function callOpenAiCompatible(string $baseUrl, string $model, string $apiKey, string $systemPrompt, string $userPrompt): string
    {
        $url = str_ends_with($baseUrl, '/chat/completions') ? $baseUrl : "{$baseUrl}/chat/completions";
        $payload = [
            'model' => $model,
            'temperature' => 0.2,
            'response_format' => ['type' => 'json_object'],
            'messages' => [
                ['role' => 'system', 'content' => $systemPrompt],
                ['role' => 'user', 'content' => $userPrompt],
            ],
        ];
        $res = self::httpPostJson($url, $payload, [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $apiKey,
        ]);
        $text = $res['choices'][0]['message']['content'] ?? null;
        if (!is_string($text) || trim($text) === '') {
            throw new \RuntimeException('OpenAI-compatible provider returned an empty message.', 502);
        }
        return $text;
    }

    private static function callAnthropic(string $baseUrl, string $model, string $apiKey, string $systemPrompt, string $userPrompt): string
    {
        $url = str_ends_with($baseUrl, '/messages') ? $baseUrl : "{$baseUrl}/messages";
        $payload = [
            'model' => $model,
            'max_tokens' => 4096,
            'temperature' => 0.2,
            'system' => $systemPrompt,
            'messages' => [
                ['role' => 'user', 'content' => $userPrompt],
            ],
        ];
        $res = self::httpPostJson($url, $payload, [
            'Content-Type: application/json',
            'x-api-key: ' . $apiKey,
            'anthropic-version: 2023-06-01',
        ]);
        $text = $res['content'][0]['text'] ?? null;
        if (!is_string($text) || trim($text) === '') {
            throw new \RuntimeException('Anthropic API returned an empty message.', 502);
        }
        return $text;
    }

    private static function httpPostJson(string $url, array $payload, array $headers): array
    {
        if (!function_exists('curl_init')) {
            throw new \RuntimeException('PHP cURL extension is required for LLM API calls.', 500);
        }
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_TIMEOUT => 90,
            CURLOPT_CONNECTTIMEOUT => 15,
        ]);
        $body = curl_exec($ch);
        $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlErrno = curl_errno($ch);
        $curlErr = curl_error($ch);
        curl_close($ch);

        if ($body === false) {
            if ($curlErrno === CURLE_OPERATION_TIMEDOUT) {
                throw new \RuntimeException("LLM provider request timed out: {$curlErr}. Split your batch into smaller groups (5–10 resumes).", 504);
            }
            throw new \RuntimeException("Network error contacting LLM provider: {$curlErr}", 502);
        }

        $decoded = json_decode($body, true);
        if ($httpCode < 200 || $httpCode >= 300) {
            $errMsg = $decoded['error']['message'] ?? $decoded['message'] ?? substr(strip_tags($body), 0, 260);
            if ($httpCode === 429) {
                throw new \RuntimeException("LLM provider rate limit or quota exceeded (HTTP 429): {$errMsg}", 429);
            }
            if ($httpCode === 504 || $httpCode === 408) {
                throw new \RuntimeException("LLM provider gateway timed out (HTTP {$httpCode}): {$errMsg}", 504);
            }
            throw new \RuntimeException("LLM API request failed (HTTP {$httpCode}): {$errMsg}", 502);
        }
        if (!is_array($decoded)) {
            throw new \RuntimeException('LLM API returned invalid JSON payload.', 502);
        }
        return $decoded;
    }

    private static function extractJson(string $text): ?array
    {
        $clean = trim($text);
        $decoded = json_decode($clean, true);
        if (is_array($decoded)) {
            return $decoded;
        }
        if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $clean, $m)) {
            $decoded = json_decode($m[1], true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        $start = strpos($clean, '{');
        $end = strrpos($clean, '}');
        if ($start !== false && $end !== false && $end > $start) {
            $decoded = json_decode(substr($clean, $start, $end - $start + 1), true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return null;
    }
}
