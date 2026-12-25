import { timingSafeEqual } from "node:crypto";
import type { WebhookRawBody, WebhookResult } from "./types";

export const DEFAULT_FETCH_TIMEOUT_MS = 30000;
export const DEFAULT_WEBHOOK_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const MAX_PROVIDER_ERROR_MESSAGE_LENGTH = 160;

export function constantTimeEqual(a: string, b: string): boolean {
  try {
    return a.length === b.length && timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

export function sanitizeProviderMessage(value: unknown): string {
  const message = typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : "request failed";
  return message.replace(/[\r\n\t]+/g, " ").slice(0, MAX_PROVIDER_ERROR_MESSAGE_LENGTH);
}

export function createProviderError(message: string, cause?: unknown): Error {
  const error = new Error(message);
  if (cause !== undefined) (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

export function invalidWebhookResult(raw: unknown): WebhookResult {
  return { valid: false, orderId: "", status: "pending", raw };
}

export function parseAmount(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function trimString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function compactPaymentCode(value: unknown): string | undefined {
  const str = typeof value === "number" ? String(value) : trimString(value);
  return str?.replace(/\s+/g, "");
}

export function getHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === target);
  if (!key) return undefined;
  const value = headers[key];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

export function bodyToString(body: WebhookRawBody | undefined, fallback: unknown): string {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
  return JSON.stringify(fallback) ?? "";
}

export function isTimestampMsWithinSkew(
  timestampMs: number,
  maxSkewMs: number,
  now = new Date(),
): boolean {
  if (!Number.isFinite(timestampMs) || !Number.isFinite(maxSkewMs) || maxSkewMs < 0) return false;
  return Math.abs(now.getTime() - timestampMs) <= maxSkewMs;
}

export function parseDateValue(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Treat 10-digit unix timestamps as seconds; larger values as milliseconds
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^\d{10,13}$/.test(trimmed)) {
      return parseDateValue(Number(trimmed));
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}

export function ensureHttpsUrl(value: unknown): string | undefined {
  const str = trimString(value);
  if (!str) return undefined;
  if (/^https?:\/\//i.test(str)) return str;
  return `https://${str.replace(/^\/+/, "")}`;
}

export async function fetchProviderJson<T>(
  providerLabel: string,
  url: string,
  init: RequestInit,
  extractError?: (data: Record<string, unknown>, statusText: string) => unknown,
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const contentType = response.headers.get("content-type") ?? "";

    if (!contentType.includes("application/json")) {
      await response.text();
      throw new Error(
        `${providerLabel} error [${response.status}]: ${sanitizeProviderMessage(response.statusText)}`,
      );
    }

    const data = (await response.json()) as T & Record<string, unknown>;

    if (!response.ok) {
      const rawMessage = extractError
        ? extractError(data, response.statusText)
        : (data.message ?? response.statusText);
      throw createProviderError(
        `${providerLabel} error [${response.status}]: ${sanitizeProviderMessage(rawMessage)}`,
        data,
      );
    }

    return data;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`${providerLabel} request timeout (${DEFAULT_FETCH_TIMEOUT_MS}ms)`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}
