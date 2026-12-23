<?php
declare(strict_types=1);

namespace TalentLens;

final class Crypto
{
    /**
     * Derive a 32-byte key from APP_ENCRYPTION_KEY for AES-256-GCM.
     */
    private static function encryptionKey(): string
    {
        $raw = Config::get('APP_ENCRYPTION_KEY', 'talentlens-default-dev-key-change-me');
        if (strlen($raw) === 64 && ctype_xdigit($raw)) {
            return hex2bin($raw);
        }
        return hash('sha256', $raw, true);
    }

    public static function encryptSecret(string $plaintext): string
    {
        if ($plaintext === '') {
            return '';
        }
        $key = self::encryptionKey();
        $iv = random_bytes(12);
        $tag = '';
        $ciphertext = openssl_encrypt($plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, '', 16);
        if ($ciphertext === false) {
            throw new \RuntimeException('Failed to encrypt secret key.');
        }
        return 'v1:' . base64_encode($iv) . ':' . base64_encode($tag) . ':' . base64_encode($ciphertext);
    }

    public static function decryptSecret(?string $payload): string
    {
        if ($payload === null || $payload === '') {
            return '';
        }
        $parts = explode(':', $payload);
        if (count($parts) !== 4 || $parts[0] !== 'v1') {
            return '';
        }
        $iv = base64_decode($parts[1], true);
        $tag = base64_decode($parts[2], true);
        $ciphertext = base64_decode($parts[3], true);
        if ($iv === false || $tag === false || $ciphertext === false) {
            return '';
        }
        $plain = openssl_decrypt($ciphertext, 'aes-256-gcm', self::encryptionKey(), OPENSSL_RAW_DATA, $iv, $tag);
        return $plain === false ? '' : $plain;
    }

    public static function maskSecret(string $secret): string
    {
        $len = strlen($secret);
        if ($len === 0) {
            return '';
        }
        if ($len <= 8) {
            return str_repeat('•', $len);
        }
        return substr($secret, 0, 4) . '••••••' . substr($secret, -4);
    }

    /**
     * Cross-runtime PBKDF2-SHA256 password hash compatible with both PHP & Node.js.
     */
    public static function hashPassword(string $password): string
    {
        $iterations = 120000;
        $salt = bin2hex(random_bytes(16));
        $derived = hash_pbkdf2('sha256', $password, $salt, $iterations, 32, true);
        return sprintf('pbkdf2_sha256$%d$%s$%s', $iterations, $salt, base64_encode($derived));
    }

    public static function verifyPassword(string $password, string $storedHash): bool
    {
        if (str_starts_with($storedHash, 'pbkdf2_sha256$')) {
            $parts = explode('$', $storedHash);
            if (count($parts) !== 4) {
                return false;
            }
            $iterations = (int)$parts[1];
            $salt = $parts[2];
            $expected = $parts[3];
            $derived = base64_encode(hash_pbkdf2('sha256', $password, $salt, $iterations, 32, true));
            return hash_equals($expected, $derived);
        }
        return password_verify($password, $storedHash);
    }

    public static function randomToken(int $bytes = 32): string
    {
        return bin2hex(random_bytes($bytes));
    }

    public static function sha256(string $value): string
    {
        return hash('sha256', $value);
    }
}
