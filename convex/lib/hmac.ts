/**
 * Bidirectional HMAC-SHA256 webhook signing and verification.
 * Uses the standard Web Crypto API so it runs identically in Convex runtimes and Node 20+.
 *
 * Signature format:
 *   Header `X-LendLoop-Timestamp`: Unix epoch seconds (string)
 *   Header `X-LendLoop-Signature`: `sha256=<64-char-lowercase-hex>`
 *   Signed message: `${timestamp}.${rawBody}`
 */

export const MAX_CLOCK_SKEW_SECONDS = 300; // ±5 minutes replay protection

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Constant-time UTF-8 string comparison to avoid timing side-channels.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeMacHex(secret: string, message: string): Promise<string> {
  if (!secret || secret.length < 16) {
    throw new Error("HMAC secret must be configured and at least 16 characters long.");
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return toHex(sig);
}

export async function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = String(timestampSeconds);
  const hex = await computeMacHex(secret, `${timestamp}.${rawBody}`);
  return { timestamp, signature: `sha256=${hex}` };
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
}

export async function verifyWebhookSignature(params: {
  rawBody: string;
  secret: string;
  timestampHeader: string | null | undefined;
  signatureHeader: string | null | undefined;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): Promise<VerifyResult> {
  const {
    rawBody,
    secret,
    timestampHeader,
    signatureHeader,
    nowSeconds = Math.floor(Date.now() / 1000),
    maxSkewSeconds = MAX_CLOCK_SKEW_SECONDS,
  } = params;

  if (!secret) {
    return { valid: false, reason: "Missing server webhook secret" };
  }
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: "Missing required signature headers" };
  }
  if (!/^\d{10,13}$/.test(timestampHeader.trim())) {
    return { valid: false, reason: "Malformed timestamp header" };
  }
  const ts = Number(timestampHeader.trim());
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > maxSkewSeconds) {
    return { valid: false, reason: "Timestamp outside replay window" };
  }

  const normalizedSig = signatureHeader.trim().toLowerCase();
  if (!normalizedSig.startsWith("sha256=") || normalizedSig.length !== 71) {
    return { valid: false, reason: "Malformed signature format" };
  }

  const expectedHex = await computeMacHex(secret, `${timestampHeader.trim()}.${rawBody}`);
  const expectedSig = `sha256=${expectedHex}`;

  if (!constantTimeEqual(normalizedSig, expectedSig)) {
    return { valid: false, reason: "Signature mismatch" };
  }

  return { valid: true };
}
