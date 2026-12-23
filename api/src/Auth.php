<?php
declare(strict_types=1);

namespace TalentLens;

use PDO;

final class Auth
{
    public static function cookieName(): string
    {
        return (string)Config::get('SESSION_COOKIE_NAME', 'talentlens_session');
    }

    public static function extractToken(): ?string
    {
        $authHeader = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if (preg_match('/^Bearer\s+([A-Za-z0-9._-]+)$/i', trim($authHeader), $m)) {
            return $m[1];
        }
        $cookie = $_COOKIE[self::cookieName()] ?? '';
        return $cookie !== '' ? $cookie : null;
    }

    public static function currentUser(PDO $pdo): ?array
    {
        $token = self::extractToken();
        if ($token === null) {
            return null;
        }
        $tokenHash = Crypto::sha256($token);
        $now = gmdate('Y-m-d\TH:i:s\Z');
        $stmt = $pdo->prepare(
            'SELECT u.id, u.full_name, u.email, u.role, u.is_active, u.last_login_at, u.created_at
             FROM user_sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
             LIMIT 1'
        );
        $stmt->execute([$tokenHash, $now]);
        $user = $stmt->fetch();
        return $user ?: null;
    }

    public static function createSession(PDO $pdo, int $userId): string
    {
        $token = Crypto::randomToken(32);
        $tokenHash = Crypto::sha256($token);
        $ttlHours = max(1, (int)Config::get('SESSION_TTL_HOURS', '24'));
        $expiresTs = time() + ($ttlHours * 3600);
        $expiresAt = gmdate('Y-m-d\TH:i:s\Z', $expiresTs);

        // Opportunistic expired session cleanup
        $pdo->prepare('DELETE FROM user_sessions WHERE expires_at <= ?')->execute([gmdate('Y-m-d\TH:i:s\Z')]);

        $stmt = $pdo->prepare('INSERT INTO user_sessions (user_id, token_hash, ip_address, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([
            $userId,
            $tokenHash,
            $_SERVER['REMOTE_ADDR'] ?? '',
            substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255),
            $expiresAt,
        ]);

        $isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
        $secure = Config::bool('COOKIE_SECURE', $isHttps) && $isHttps;

        setcookie(self::cookieName(), $token, [
            'expires' => $expiresTs,
            'path' => '/',
            'secure' => $secure,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);

        return $token;
    }

    public static function revokeSession(PDO $pdo): void
    {
        $token = self::extractToken();
        if ($token !== null) {
            $pdo->prepare('DELETE FROM user_sessions WHERE token_hash = ?')->execute([Crypto::sha256($token)]);
        }
        setcookie(self::cookieName(), '', [
            'expires' => time() - 3600,
            'path' => '/',
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }

    public static function requireUser(PDO $pdo): array
    {
        $user = self::currentUser($pdo);
        if ($user === null) {
            Response::json(['error' => 'Authentication required. Please log in.'], 401);
        }
        return $user;
    }

    public static function requireAdmin(PDO $pdo): array
    {
        $user = self::requireUser($pdo);
        if ($user['role'] !== 'admin') {
            Response::json(['error' => 'Administrator privileges required for this action.'], 403);
        }
        return $user;
    }
}
