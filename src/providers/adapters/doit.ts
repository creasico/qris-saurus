import { createHmac } from "node:crypto";
import type { PaymentStatusCode, PaymentStatusResult } from "../../core/types";
import type { GatewayAdapter } from "./adapter";
import { pollUntilSettled, type PollOptions } from "./poller";
import type {
  ApiQrCreateOptions,
  ApiQrResult,
  CheckoutResult,
  CreateCheckoutRequest,
  CreatePaymentRequest,
  CreateVirtualAccountPaymentRequest,
  DoitConfig,
  PaymentResult,
  ProviderCapabilities,
  RefundOptions,
  VirtualAccountBank,
  VirtualAccountPaymentResult,
  WebhookParseOptions,
  WebhookResult,
} from "./types";
import {
  bodyToString,
  compactPaymentCode,
  constantTimeEqual,
  DEFAULT_WEBHOOK_TIMESTAMP_SKEW_MS,
  fetchProviderJson,
  getHeader,
  invalidWebhookResult,
  isTimestampMsWithinSkew,
  parseAmount,
  parseDateValue,
  trimString,
} from "./utils";

const DEFAULT_BASE_URL = "https://pay.doit.id";

// doit.id VA bank codes (BCA VA is not available on doit.id; returns method_unavailable)
const DOIT_VA_BANKS: Partial<Record<VirtualAccountBank, string>> = {
  mandiri: "bmri",
  bni: "bnia",
  bri: "brin",
  cimb: "cimb",
  permata: "permata",
};

const DOIT_CAPABILITIES: ProviderCapabilities = {
  qris: true,
  virtualAccount: { banks: ["bni", "bri", "mandiri", "permata", "cimb"] },
  hostedCheckout: true,
};

const STATUS_MAP: Record<string, PaymentStatusCode> = {
  pending: "pending",
  paid: "paid",
  refunded: "refunded",
  expired: "expired",
  failed: "failed",
};

interface DoitPaymentResponse {
  id?: string;
  status?: string;
  amount?: number;
  rail?: string | null;
  reference?: string;
  qr_content?: string | null;
  va_number?: string | null;
  va_bank?: string | null;
  hosted_url?: string;
  return_url?: string | null;
  provider?: string;
  provider_ref?: string;
  fee_amount?: number;
  fee_payer?: string;
  total_amount?: number;
  expires_at?: string | null;
  paid_at?: string | null;
  refunded_amount?: number;
  flags?: string[];
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  [key: string]: unknown;
}

function normalizeDoitVaBank(code: unknown): VirtualAccountBank | undefined {
  const value = trimString(code)?.toLowerCase();
  if (!value) return undefined;
  const entry = Object.entries(DOIT_VA_BANKS).find(([, bankCode]) => bankCode === value);
  return entry?.[0] as VirtualAccountBank | undefined;
}

function mapDoitStatus(status: unknown, eventType?: string): PaymentStatusCode {
  if (typeof status === "string") {
    const mapped = STATUS_MAP[status.toLowerCase()];
    if (mapped) return mapped;
  }
  const event = String(eventType ?? "").toLowerCase();
  if (event === "payment.paid") return "paid";
  if (event === "payment.expired") return "expired";
  if (event === "refund.succeeded") return "refunded";
  return "pending";
}

function extractDoitError(data: Record<string, unknown>, statusText: string): unknown {
  const error = data.error;
  if (error && typeof error === "object") {
    const errObj = error as Record<string, unknown>;
    return errObj.message ?? errObj.code ?? statusText;
  }
  return data.message ?? statusText;
}

function computeExpiresInSeconds(expiresAt: Date | undefined): number | undefined {
  if (!expiresAt) return undefined;
  return Math.max(60, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
}

function parseSignatureHeader(header: string): { timestamp: string; signature: string } | null {
  let timestamp = "";
  let signature = "";
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === "t") timestamp = val;
    if (key === "v1") signature = val;
  }
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return null;
  return { timestamp, signature };
}

export class DoitAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return DOIT_CAPABILITIES;
  }

  private baseUrl(config: DoitConfig): string {
    return (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  }

  private headers(config: DoitConfig, idempotencyKey?: string): Record<string, string> {
    return {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    };
  }

  private async request<T>(
    url: string,
    init: RequestInit,
  ): Promise<T> {
    return fetchProviderJson<T>("doit.id", url, init, extractDoitError);
  }

  private buildCustomer(name?: string, phone?: string): Record<string, string> | undefined {
    const customer: Record<string, string> = {};
    if (name) customer.name = name;
    if (phone) customer.phone = phone;
    return Object.keys(customer).length > 0 ? customer : undefined;
  }

  /**
   * Create dynamic QRIS payment via doit.id `POST /v1/payments`.
   */
  async createDynamicQr(
    options: ApiQrCreateOptions,
    config: DoitConfig,
  ): Promise<ApiQrResult> {
    const body: Record<string, unknown> = {
      amount: options.amount,
      rail: "qris",
      reference: options.orderId,
      ...(config.returnUrl ? { return_url: config.returnUrl } : {}),
    };

    const data = await this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments`,
      {
        method: "POST",
        headers: this.headers(config, options.orderId),
        body: JSON.stringify(body),
      },
    );

    const qrisString = trimString(data.qr_content);
    if (!qrisString) {
      throw new Error("doit.id response tidak mengandung qr_content");
    }

    const expiresAt = parseDateValue(data.expires_at);
    const gatewayOrderId = String(data.id ?? options.orderId);
    const qrImageUrl = trimString(data.hosted_url);
    const acquirer = trimString(data.provider);

    return {
      qrisString,
      gatewayOrderId,
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      ...(acquirer ? { acquirer } : {}),
      raw: data,
    };
  }

  async createPayment(
    request: CreatePaymentRequest,
    config: DoitConfig,
  ): Promise<PaymentResult> {
    if (request.method === "qris") {
      const expiresIn = computeExpiresInSeconds(request.expiresAt);
      const customer = this.buildCustomer(request.customerName, request.customerPhone);
      const returnUrl = request.returnUrl ?? config.returnUrl;
      const body: Record<string, unknown> = {
        amount: request.amount,
        rail: "qris",
        reference: request.orderId,
        ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
        ...(customer ? { customer } : {}),
        ...(returnUrl ? { return_url: returnUrl } : {}),
        ...(request.metadata ? { metadata: request.metadata } : {}),
      };

      const data = await this.request<DoitPaymentResponse>(
        `${this.baseUrl(config)}/v1/payments`,
        {
          method: "POST",
          headers: this.headers(config, request.orderId),
          body: JSON.stringify(body),
        },
      );

      const qrisString = trimString(data.qr_content);
      if (!qrisString) {
        throw new Error("doit.id response tidak mengandung qr_content");
      }

      const expiresAt = parseDateValue(data.expires_at);
      const paymentUrl = trimString(data.hosted_url);
      const gatewayOrderId = String(data.id ?? request.orderId);
      const acquirer = trimString(data.provider);

      return {
        provider: "doit",
        method: "qris",
        orderId: request.orderId,
        gatewayOrderId,
        ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
        status: mapDoitStatus(data.status),
        amount: request.amount,
        currency: "IDR",
        qrisString,
        ...(paymentUrl ? { paymentUrl } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(acquirer ? { acquirer } : {}),
        raw: data,
      };
    }

    if (request.method === "virtual_account") {
      return this.createVirtualAccountPayment(request, config);
    }

    throw new Error(`doit.id ${request.method} direct payment is not supported by this adapter.`);
  }

  private async createVirtualAccountPayment(
    request: CreateVirtualAccountPaymentRequest,
    config: DoitConfig,
  ): Promise<VirtualAccountPaymentResult> {
    const vaBank = DOIT_VA_BANKS[request.bank];
    if (!vaBank) {
      throw new Error(`doit.id ${request.bank} virtual account is not supported by this adapter.`);
    }

    const expiresIn = computeExpiresInSeconds(request.expiresAt);
    const customer = this.buildCustomer(request.customerName, request.customerPhone);
    const returnUrl = request.returnUrl ?? config.returnUrl;

    const body: Record<string, unknown> = {
      amount: request.amount,
      rail: "va",
      va_bank: vaBank,
      reference: request.orderId,
      ...(request.vaNumber ? { va_custom_number: request.vaNumber } : {}),
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
      ...(customer ? { customer } : {}),
      ...(returnUrl ? { return_url: returnUrl } : {}),
      ...(request.metadata ? { metadata: request.metadata } : {}),
    };

    const data = await this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments`,
      {
        method: "POST",
        headers: this.headers(config, request.orderId),
        body: JSON.stringify(body),
      },
    );

    const vaNumber = compactPaymentCode(data.va_number);
    if (!vaNumber) {
      throw new Error("doit.id response tidak mengandung va_number");
    }

    const expiresAt = parseDateValue(data.expires_at);
    const paymentUrl = trimString(data.hosted_url);
    const gatewayOrderId = String(data.id ?? request.orderId);

    return {
      provider: "doit",
      method: "virtual_account",
      orderId: request.orderId,
      gatewayOrderId,
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      status: mapDoitStatus(data.status),
      amount: request.amount,
      currency: "IDR",
      bank: request.bank,
      vaNumber,
      ...(paymentUrl ? { paymentUrl } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      raw: data,
    };
  }

  /**
   * Create hosted checkout link via doit.id (`rail: "any"` -> `hosted_url`).
   */
  async createCheckout(
    request: CreateCheckoutRequest,
    config: DoitConfig,
  ): Promise<CheckoutResult> {
    const expiresIn = computeExpiresInSeconds(request.expiresAt);
    const customer = this.buildCustomer(request.customerName, request.customerPhone);
    const returnUrl = request.returnUrl ?? config.returnUrl;

    const rail = request.enabledMethods?.length === 1 && request.enabledMethods[0] === "qris"
      ? "qris"
      : "any";

    const body: Record<string, unknown> = {
      amount: request.amount,
      rail,
      reference: request.orderId,
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
      ...(customer ? { customer } : {}),
      ...(returnUrl ? { return_url: returnUrl } : {}),
      ...(request.metadata ? { metadata: request.metadata } : {}),
    };

    const data = await this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments`,
      {
        method: "POST",
        headers: this.headers(config, request.orderId),
        body: JSON.stringify(body),
      },
    );

    const checkoutUrl = trimString(data.hosted_url);
    if (!checkoutUrl) {
      throw new Error("doit.id response tidak mengandung hosted_url");
    }

    const expiresAt = parseDateValue(data.expires_at);
    return {
      provider: "doit",
      orderId: request.orderId,
      gatewayOrderId: String(data.id ?? request.orderId),
      checkoutUrl,
      ...(expiresAt ? { expiresAt } : {}),
      raw: data,
    };
  }

  /**
   * Check payment status via `GET /v1/payments/{id}` using `gatewayOrderId`.
   */
  async checkPaymentStatus(
    paymentId: string,
    config: DoitConfig,
  ): Promise<PaymentStatusResult> {
    const data = await this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
      },
    );

    const status = mapDoitStatus(data.status);
    const amount = parseAmount(data.amount);
    const paidAt = status === "paid" ? parseDateValue(data.paid_at) : undefined;
    const bank = data.rail === "va" ? normalizeDoitVaBank(data.va_bank) : undefined;
    const vaNumber = data.rail === "va" ? compactPaymentCode(data.va_number) : undefined;
    const paymentUrl = trimString(data.hosted_url);

    return {
      provider: "doit",
      orderId: String(data.reference ?? data.id ?? paymentId),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      ...(data.rail === "qris"
        ? { method: "qris" as const }
        : data.rail === "va"
          ? { method: "virtual_account" as const }
          : {}),
      ...(bank ? { bank } : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(paymentUrl ? { paymentUrl } : {}),
      raw: data,
    };
  }

  /**
   * Cancel a pending doit.id payment via `POST /v1/payments/{id}/cancel`.
   */
  async cancel(paymentId: string, config: DoitConfig): Promise<DoitPaymentResponse> {
    return this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments/${encodeURIComponent(paymentId)}/cancel`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
      },
    );
  }

  /**
   * Refund a paid doit.id payment via `POST /v1/payments/{id}/refunds`.
   */
  async refund(
    paymentId: string,
    config: DoitConfig,
    options: RefundOptions = {},
  ): Promise<Record<string, unknown>> {
    const idempotencyKey = options.refundKey ?? `${paymentId}-refund-${Date.now()}`;
    const body: Record<string, unknown> = {
      ...(options.amount !== undefined ? { amount: options.amount } : {}),
      ...(options.reason ? { reason: options.reason } : {}),
    };

    return this.request<Record<string, unknown>>(
      `${this.baseUrl(config)}/v1/payments/${encodeURIComponent(paymentId)}/refunds`,
      {
        method: "POST",
        headers: this.headers(config, idempotencyKey),
        body: JSON.stringify(body),
      },
    );
  }

  /**
   * Regenerate expired dynamic QRIS payload for a still-pending doit.id payment.
   */
  async regenerateQr(paymentId: string, config: DoitConfig): Promise<DoitPaymentResponse> {
    return this.request<DoitPaymentResponse>(
      `${this.baseUrl(config)}/v1/payments/${encodeURIComponent(paymentId)}/regenerate-qr`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
      },
    );
  }

  /**
   * Verify doit.id webhook `PayBridge-Signature: t=<sec>,v1=<hmac-sha256>`.
   */
  verifyWebhook(
    payload: unknown,
    config: Pick<DoitConfig, "webhookSecret" | "webhookMaxTimestampSkewMs">,
    headers: Record<string, string | string[] | undefined> = {},
    options: WebhookParseOptions = {},
  ): boolean {
    if (!config.webhookSecret) return false;

    const sigHeader = getHeader(headers, "paybridge-signature");
    if (!sigHeader) return false;

    const parsed = parseSignatureHeader(sigHeader);
    if (!parsed) return false;

    const maxSkewMs = options.maxTimestampSkewMs
      ?? config.webhookMaxTimestampSkewMs
      ?? DEFAULT_WEBHOOK_TIMESTAMP_SKEW_MS;
    if (!isTimestampMsWithinSkew(Number(parsed.timestamp) * 1000, maxSkewMs, options.now)) {
      return false;
    }

    const rawBody = bodyToString(options.rawBody, payload);
    const expected = createHmac("sha256", config.webhookSecret)
      .update(`${parsed.timestamp}.${rawBody}`)
      .digest("hex");

    return constantTimeEqual(parsed.signature.toLowerCase(), expected);
  }

  parseWebhook(
    payload: unknown,
    config: DoitConfig,
    headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("doit.id webhook payload must be an object");
    }

    const valid = this.verifyWebhook(payload, config, headers, options);
    if (!valid) {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("doit.id webhook verification failed");
    }

    const envelope = payload as Record<string, unknown>;
    const eventType = trimString(envelope.type);
    const data = (envelope.data && typeof envelope.data === "object"
      ? envelope.data
      : envelope) as DoitPaymentResponse;

    const status = mapDoitStatus(data.status ?? (data as Record<string, unknown>).payment_status, eventType);
    const amount = parseAmount(data.amount);
    const paidAt = status === "paid" ? parseDateValue(data.paid_at) : undefined;
    const bank = data.rail === "va" ? normalizeDoitVaBank(data.va_bank) : undefined;
    const vaNumber = data.rail === "va" ? compactPaymentCode(data.va_number) : undefined;
    const paymentUrl = trimString(data.hosted_url);

    const providerMeta: Record<string, unknown> = {};
    if (typeof envelope.id === "string") providerMeta.eventId = envelope.id;
    if (eventType) providerMeta.eventType = eventType;
    if (typeof data.provider === "string") providerMeta.provider = data.provider;
    if (typeof data.provider_ref === "string") providerMeta.providerRef = data.provider_ref;
    if (Array.isArray(data.flags) && data.flags.length > 0) providerMeta.flags = data.flags;

    return {
      valid: true,
      provider: "doit",
      orderId: String(data.reference ?? data.id ?? ""),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      ...(data.rail === "qris"
        ? { method: "qris" as const }
        : data.rail === "va"
          ? { method: "virtual_account" as const }
          : {}),
      ...(bank ? { bank } : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(paymentUrl ? { paymentUrl } : {}),
      ...(Object.keys(providerMeta).length > 0 ? { providerMeta } : {}),
      raw: payload,
    };
  }

  async pollPaymentStatus(
    paymentId: string,
    config: DoitConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(paymentId, config), options);
  }
}

export const doitAdapter = new DoitAdapter();
