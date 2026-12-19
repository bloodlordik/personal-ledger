const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLen);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  );
}

/**
 * Computes lowercase hex-encoded SHA-256 digest via Web Crypto API.
 */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Signs an HS256 JWT via Web Crypto API.
 */
export async function signJwt(
  payload: Record<string, unknown>,
  secret: string,
  options?: { expiresInSec?: number },
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload: Record<string, unknown> = { ...payload };
  if (typeof fullPayload.iat !== 'number') {
    fullPayload.iat = nowSec;
  }
  if (typeof fullPayload.exp !== 'number') {
    fullPayload.exp = (fullPayload.iat as number) + (options?.expiresInSec ?? 3600);
  }

  const headerSegment = bytesToBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadSegment = bytesToBase64Url(encoder.encode(JSON.stringify(fullPayload)));
  const signingInput = `${headerSegment}.${payloadSegment}`;

  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  const signatureSegment = bytesToBase64Url(new Uint8Array(signature));

  return `${signingInput}.${signatureSegment}`;
}

/**
 * Verifies an HS256 JWT signature and `exp` claim via Web Crypto API.
 * Returns the decoded payload or `null` if invalid/expired.
 */
export async function verifyJwt<T extends Record<string, unknown> = Record<string, unknown>>(
  token: string,
  secret: string,
): Promise<T | null> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    return null;
  }

  const headerBytes = base64UrlToBytes(headerSegment);
  const payloadBytes = base64UrlToBytes(payloadSegment);
  const signatureBytes = base64UrlToBytes(signatureSegment);
  if (!headerBytes || !payloadBytes || !signatureBytes) {
    return null;
  }

  let header: unknown;
  try {
    header = JSON.parse(decoder.decode(headerBytes));
  } catch {
    return null;
  }
  if (typeof header !== 'object' || header === null || (header as { alg?: unknown }).alg !== 'HS256') {
    return null;
  }

  const key = await importHmacKey(secret, ['verify']);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes as BufferSource,
    encoder.encode(signingInput),
  );
  if (!valid) {
    return null;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }

  const exp = (payload as { exp?: unknown }).exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return null;
  }

  return payload as T;
}
