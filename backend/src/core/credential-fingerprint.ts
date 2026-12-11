import crypto from 'crypto';

const CANONICAL_SHA256_FINGERPRINT_RE = /^sha256:[0-9a-f]{16,64}$/;
const OPENSSH_SHA256_FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{32,64}={0,2}$/;
const OPENSSH_MD5_FINGERPRINT_RE = /^MD5:(?:[0-9a-fA-F]{2}:){15}[0-9a-fA-F]{2}$/;

/**
 * Validates whether a string is a legitimate OpenSSH host key fingerprint
 * (e.g. "SHA256:..." or "MD5:aa:bb:...").
 */
export function isValidSshFingerprint(value: string): boolean {
  const trimmed = value.trim();
  return OPENSSH_SHA256_FINGERPRINT_RE.test(trimmed) || OPENSSH_MD5_FINGERPRINT_RE.test(trimmed);
}

/**
 * Validates whether a stored `credentials.keyFingerprint` value is a safe,
 * non-reversible fingerprint rather than a legacy plaintext secret/API key.
 */
export function isSafeKeyFingerprint(value: string): boolean {
  const trimmed = value.trim();
  return CANONICAL_SHA256_FINGERPRINT_RE.test(trimmed) || isValidSshFingerprint(trimmed);
}

/**
 * Computes a non-reversible cryptographic fingerprint for vault credentials.
 * Preserves legitimate OpenSSH host fingerprints when provided explicitly,
 * and never copies raw API keys, tokens, passwords, or private keys into DB metadata.
 */
export function computeSafeKeyFingerprint(
  credentials: Record<string, unknown> | null | undefined
): string | null {
  if (!credentials || typeof credentials !== 'object') {
    return null;
  }

  for (const field of ['hostFingerprint', 'keyFingerprint']) {
    const candidate = credentials[field];
    if (typeof candidate === 'string' && candidate.trim().length > 0 && isValidSshFingerprint(candidate)) {
      return candidate.trim();
    }
  }

  const entries: Array<[string, string]> = [];
  for (const [key, val] of Object.entries(credentials)) {
    if (key !== 'authType' && typeof val === 'string' && val.trim().length > 0) {
      entries.push([key, val.trim()]);
    }
  }
  entries.sort(([a], [b]) => a.localeCompare(b));

  if (entries.length === 0) {
    return null;
  }

  const hash = crypto.createHash('sha256');
  hash.update('fleetupdate:credential-fingerprint:v1\0', 'utf8');
  for (const [key, val] of entries) {
    hash.update(`${key}=${val}\0`, 'utf8');
  }

  return `sha256:${hash.digest('hex').slice(0, 16)}`;
}

/**
 * Defensive read-path normalizer for `credentials.keyFingerprint`.
 * Redacts legacy raw secrets/API keys already stored in PostgreSQL to `null`
 * while preserving legitimate SHA-256 and OpenSSH fingerprints.
 */
export function sanitizeKeyFingerprint(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return isSafeKeyFingerprint(trimmed) ? trimmed : null;
}
