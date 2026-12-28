import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { WebhookEventPayload } from "../db/store.js";
import {
  isLoopbackIp,
  isPrivateOrReservedIp,
  signWebhookPayload,
} from "../security/crypto.js";

export const MAX_WEBHOOK_ATTEMPTS = 8;

export interface WebhookDispatchInput {
  url: string;
  secret: string;
  payload: WebhookEventPayload;
  attemptNumber: number;
  allowLoopbackForTest?: boolean;
  timeoutMs?: number;
}

export interface WebhookDispatchResult {
  status: "DELIVERED" | "RETRYING" | "FAILED";
  responseCode: number;
  errorSummary?: string;
  timestamp: string;
  signature: string;
  headers: Record<string, string>;
}

/**
 * Dispatches a real outbound HTTP POST webhook with:
 * - Single-shot DNS resolution + net.BlockList private/loopback/reserved IP verification
 * - Custom pinned socket lookup (prevents DNS rebinding TOCTOU)
 * - Redirects disabled (3xx treated as FAILED, never followed)
 * - 5000ms socket timeout
 * - HMAC-SHA256 signature header (`X-Reconcile-Signature: v1=<hex>`)
 */
export async function dispatchWebhookHttp(
  input: WebhookDispatchInput
): Promise<WebhookDispatchResult> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const rawBody = JSON.stringify(input.payload);
  const signature = signWebhookPayload(input.secret, timestamp, rawBody);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(rawBody, "utf8").toString(),
    "X-Reconcile-Event-Id": input.payload.event_id,
    "X-Reconcile-Timestamp": timestamp,
    "X-Reconcile-Signature": signature,
  };

  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return {
      status: "FAILED",
      responseCode: 0,
      errorSummary: "Invalid webhook URL",
      timestamp,
      signature,
      headers,
    };
  }

  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  const isLoopbackHost =
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "0:0:0:0:0:0:0:1" ||
    /^127\./.test(hostname);

  if (parsed.protocol !== "https:") {
    if (!(input.allowLoopbackForTest && isLoopbackHost && parsed.protocol === "http:")) {
      return {
        status: "FAILED",
        responseCode: 0,
        errorSummary: "Webhook URL must use https://",
        timestamp,
        signature,
        headers,
      };
    }
  }

  // Resolve DNS once and validate EVERY resolved IP against BlockList
  let pinnedAddress: string;
  let pinnedFamily: 4 | 6;
  try {
    const resolved = await dns.promises.lookup(hostname, { all: true });
    if (!resolved.length) {
      return {
        status: "FAILED",
        responseCode: 0,
        errorSummary: `DNS lookup returned no addresses for ${hostname}`,
        timestamp,
        signature,
        headers,
      };
    }
    for (const entry of resolved) {
      if (input.allowLoopbackForTest && isLoopbackIp(entry.address)) {
        continue;
      }
      if (isPrivateOrReservedIp(entry.address)) {
        return {
          status: "FAILED",
          responseCode: 0,
          errorSummary: `SSRF blocked resolved private/reserved IP ${entry.address} for ${hostname}`,
          timestamp,
          signature,
          headers,
        };
      }
    }
    pinnedAddress = resolved[0].address;
    pinnedFamily = resolved[0].family === 6 ? 6 : 4;
  } catch (err) {
    return {
      status: "FAILED",
      responseCode: 0,
      errorSummary: `DNS lookup failed for ${hostname}: ${err instanceof Error ? err.message : String(err)}`,
      timestamp,
      signature,
      headers,
    };
  }

  const timeoutMs = input.timeoutMs ?? 5000;

  // Pinned lookup callback so Node's http/https connects directly to the verified IP (anti DNS-rebinding)
  const pinnedLookup = (
    _host: string,
    opts: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
    cb?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
  ) => {
    const callback = typeof opts === "function" ? opts : cb;
    const allRequested = typeof opts === "object" && opts !== null && Boolean(opts.all);
    if (!callback) {
      return;
    }
    if (allRequested) {
      (
        callback as unknown as (
          err: NodeJS.ErrnoException | null,
          addresses: dns.LookupAddress[]
        ) => void
      )(null, [{ address: pinnedAddress, family: pinnedFamily }]);
    } else {
      (
        callback as unknown as (
          err: NodeJS.ErrnoException | null,
          address: string,
          family: number
        ) => void
      )(null, pinnedAddress, pinnedFamily);
    }
  };

  try {
    const responseCode = await new Promise<number>((resolve, reject) => {
      const isHttps = parsed.protocol === "https:";
      const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
      const reqOptions: https.RequestOptions = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port,
        path: `${parsed.pathname}${parsed.search}`,
        method: "POST",
        headers,
        timeout: timeoutMs,
        lookup: pinnedLookup as unknown as http.RequestOptions["lookup"],
        ...(isHttps && !isIP(hostname) ? { servername: hostname } : {}),
      };

      const req = (isHttps ? https.request : http.request)(reqOptions, (res) => {
        // Drain response body to release socket cleanly
        res.resume();
        res.on("end", () => {
          resolve(res.statusCode ?? 0);
        });
        res.on("error", reject);
      });

      req.on("timeout", () => {
        const timeoutErr = new Error(`Webhook request timed out after ${timeoutMs}ms`);
        timeoutErr.name = "TimeoutError";
        req.destroy(timeoutErr);
      });
      req.on("error", reject);
      req.write(rawBody, "utf8");
      req.end();
    });

    if (responseCode >= 200 && responseCode < 300) {
      return {
        status: "DELIVERED",
        responseCode,
        timestamp,
        signature,
        headers,
      };
    }

    if (responseCode >= 300 && responseCode < 400) {
      return {
        status: "FAILED",
        responseCode,
        errorSummary: `Redirects are disabled for webhooks (HTTP ${responseCode})`,
        timestamp,
        signature,
        headers,
      };
    }

    const isRetryableHttp =
      responseCode === 408 ||
      responseCode === 429 ||
      (responseCode >= 500 && responseCode < 600);

    if (isRetryableHttp && input.attemptNumber < MAX_WEBHOOK_ATTEMPTS) {
      return {
        status: "RETRYING",
        responseCode,
        errorSummary: `HTTP ${responseCode} (retryable)`,
        timestamp,
        signature,
        headers,
      };
    }

    return {
      status: "FAILED",
      responseCode,
      errorSummary: `HTTP ${responseCode}`,
      timestamp,
      signature,
      headers,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isTimeoutOrTransient =
      err instanceof Error &&
      (err.name === "TimeoutError" ||
        err.name === "AbortError" ||
        message.toLowerCase().includes("timeout") ||
        message.toLowerCase().includes("econnreset") ||
        message.toLowerCase().includes("etimedout"));

    if (isTimeoutOrTransient && input.attemptNumber < MAX_WEBHOOK_ATTEMPTS) {
      return {
        status: "RETRYING",
        responseCode: 0,
        errorSummary: message,
        timestamp,
        signature,
        headers,
      };
    }

    return {
      status: "FAILED",
      responseCode: 0,
      errorSummary: message,
      timestamp,
      signature,
      headers,
    };
  }
}
