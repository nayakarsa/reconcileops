import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";
import { BlockList, isIP } from "node:net";

const PRIVATE_IP_BLOCKLIST = new BlockList();
// IPv4 private / loopback / link-local / CGNAT / multicast / reserved ranges
PRIVATE_IP_BLOCKLIST.addSubnet("0.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("127.0.0.0", 8, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.0.0.0", 24, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("198.18.0.0", 15, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("224.0.0.0", 4, "ipv4");
PRIVATE_IP_BLOCKLIST.addSubnet("240.0.0.0", 4, "ipv4");

// IPv6 loopback / unspecified / ULA / link-local / multicast / NAT64 / 6to4 / IPv4-compatible
PRIVATE_IP_BLOCKLIST.addAddress("::1", "ipv6");
PRIVATE_IP_BLOCKLIST.addAddress("::", "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fc00::", 7, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("fe80::", 10, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("ff00::", 8, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b::", 96, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("64:ff9b:1::", 48, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("2002::", 16, "ipv6");
PRIVATE_IP_BLOCKLIST.addSubnet("::", 96, "ipv6");

let ephemeralMasterKeySeed: string | null = null;

export function getMasterKey(): Buffer {
  const raw = process.env.WEBHOOK_ENCRYPTION_KEY?.trim();
  if (raw) {
    return createHash("sha256").update(raw, "utf8").digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("WEBHOOK_ENCRYPTION_KEY environment variable is required in production");
  }
  if (!ephemeralMasterKeySeed) {
    ephemeralMasterKeySeed = randomBytes(32).toString("hex");
  }
  return createHash("sha256").update(ephemeralMasterKeySeed, "utf8").digest();
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function generateApiKey(environment: "PRODUCTION" | "SANDBOX"): {
  secret: string;
  keyPrefix: string;
  verifierHash: string;
} {
  const prefix = environment === "PRODUCTION" ? "rk_live_" : "rk_test_";
  const secret = `${prefix}${randomBytes(24).toString("hex")}`;
  return {
    secret,
    keyPrefix: secret.slice(0, 14),
    verifierHash: sha256Hex(secret),
  };
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

export function encryptSecretAes256Gcm(plaintext: string): string {
  const key = getMasterKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecretAes256Gcm(encoded: string): string {
  const parts = encoded.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted secret format");
  }
  const [ivHex, authTagHex, ciphertextHex] = parts;
  const key = getMasterKey();
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const ciphertext = Buffer.from(ciphertextHex, "hex");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export function signWebhookPayload(
  secret: string,
  timestamp: string,
  rawBody: string
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `v1=${digest}`;
}

function extractIpv4FromMappedIpv6(normalized: string): string | null {
  const match = normalized.match(/^(?:::ffff:|(?:0{1,4}:){5}ffff:)(.+)$/i);
  if (!match) {
    return null;
  }
  const tail = match[1];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) {
    return tail;
  }
  const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    const c = (lo >> 8) & 0xff;
    const d = lo & 0xff;
    return `${a}.${b}.${c}.${d}`;
  }
  return null;
}

export function isLoopbackIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") {
    return true;
  }
  const mappedIpv4 = extractIpv4FromMappedIpv6(normalized);
  const ipv4 = mappedIpv4 ?? (normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized);
  return /^127\./.test(ipv4);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized) {
    return true;
  }
  const clean = normalized.split("%")[0];
  const family = isIP(clean);
  if (family === 4) {
    return PRIVATE_IP_BLOCKLIST.check(clean, "ipv4");
  }
  if (family === 6) {
    if (PRIVATE_IP_BLOCKLIST.check(clean, "ipv6")) {
      return true;
    }
    const mappedIpv4 = extractIpv4FromMappedIpv6(clean);
    if (mappedIpv4 !== null && isIP(mappedIpv4) === 4) {
      return PRIVATE_IP_BLOCKLIST.check(mappedIpv4, "ipv4");
    }
    return false;
  }
  return false;
}

/**
 * Validates a webhook destination URL against SSRF rules:
 * - Must be HTTPS (unless explicit opt-in allowLoopbackForTest for automated tests)
 * - Strips trailing dots on hostnames (blocks "localhost.")
 * - Blocks localhost, loopback, private RFC1918 ranges, CGNAT, link-local, NAT64, IPv4-compatible/mapped IPv6
 */
export function validateWebhookUrlAntiSsrf(
  rawUrl: string,
  options?: { allowLoopbackForTest?: boolean }
):
  | {
      ok: true;
      normalizedUrl: string;
    }
  | {
      ok: false;
      reason: string;
    } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL format" };
  }

  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  const isLoopbackHost =
    host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1" || /^127\./.test(host);

  if (options?.allowLoopbackForTest && isLoopbackHost) {
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, reason: "Webhook URL must use http:// or https:// protocol" };
    }
    return { ok: true, normalizedUrl: parsed.toString() };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Webhook URL must use https:// protocol" };
  }

  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    isPrivateOrReservedIp(host)
  ) {
    return { ok: false, reason: `Blocked private or loopback host: ${host}` };
  }

  return { ok: true, normalizedUrl: parsed.toString() };
}
