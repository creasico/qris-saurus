import { createHmac } from "node:crypto";
import type { PaymentStatusCode, PaymentStatusResult } from "../../core/types";
import type { GatewayAdapter } from "./adapter";
import { pollUntilSettled, type PollOptions } from "./poller";
import type {
  ApiQrCreateOptions,
  ApiQrResult,
  CreateEwalletPaymentRequest,
  CreatePaymentRequest,
  CreateVirtualAccountPaymentRequest,
  EwalletChannel,
  EwalletPaymentResult,
  PaymentResult,
  ProviderCapabilities,
  TripayConfig,
  VirtualAccountBank,
  VirtualAccountPaymentResult,
  WebhookParseOptions,
  WebhookResult,
} from "./types";
import {
  bodyToString,
  compactPaymentCode,
  constantTimeEqual,
  createProviderError,
  fetchProviderJson,
  getHeader,
  invalidWebhookResult,
  parseAmount,
  parseDateValue,
  sanitizeProviderMessage,
  trimString,
} from "./utils";

const TRIPAY_VA_CHANNELS: Record<VirtualAccountBank, string> = {
  bca: "BCAVA",
  bni: "BNIVA",
  bri: "BRIVA",
  mandiri: "MANDIRIVA",
  permata: "PERMATAVA",
  cimb: "CIMBVA",
};

const TRIPAY_EWALLET_CHANNELS: Partial<Record<EwalletChannel, string>> = {
  ovo: "OVO",
  dana: "DANA",
  shopeepay: "SHOPEEPAY",
};

const TRIPAY_QRIS_CHANNELS = new Set(["QRIS", "QRISC", "QRIS2", "QRIS_SHOPEEPAY"]);

const TRIPAY_CAPABILITIES: ProviderCapabilities = {
  qris: true,
  virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
  ewallet: { channels: ["ovo", "dana", "shopeepay"] },
};

const STATUS_MAP: Record<string, PaymentStatusCode> = {
  UNPAID: "pending",
  PAID: "paid",
  EXPIRED: "expired",
  FAILED: "failed",
  REFUND: "refunded",
};

interface TripayTransactionData {
  reference?: string;
  merchant_ref?: string;
  payment_method?: string;
  payment_name?: string;
  amount?: number;
  pay_code?: string | null;
  pay_url?: string | null;
  checkout_url?: string;
  status?: string;
  paid_at?: number | string | null;
  expired_time?: number | string | null;
  qr_string?: string | null;
  qr_url?: string | null;
  [key: string]: unknown;
}

interface TripayApiResponse<T> {
  success?: boolean;
  message?: string;
  data?: T;
}

function hmacSha256(input: string, key: string): string {
  return createHmac("sha256", key).update(input).digest("hex");
}

function normalizeTripayVaBank(code: unknown): VirtualAccountBank | undefined {
  const upper = trimString(code)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(TRIPAY_VA_CHANNELS).find(([, ch]) => ch === upper);
  return entry?.[0] as VirtualAccountBank | undefined;
}

function normalizeTripayEwalletChannel(code: unknown): EwalletChannel | undefined {
  const upper = trimString(code)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(TRIPAY_EWALLET_CHANNELS).find(([, ch]) => ch === upper);
  return entry?.[0] as EwalletChannel | undefined;
}

function mapTripayStatus(status: unknown): PaymentStatusCode {
  const upper = String(status ?? "").toUpperCase();
  return STATUS_MAP[upper] ?? "pending";
}

export class TripayAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return TRIPAY_CAPABILITIES;
  }

  private baseUrl(sandbox = false): string {
    return sandbox ? "https://tripay.co.id/api-sandbox" : "https://tripay.co.id/api";
  }

  private async request<T>(
    url: string,
    init: RequestInit,
  ): Promise<T> {
    const res = await fetchProviderJson<TripayApiResponse<T>>("TriPay", url, init);
    if (res.success === false || res.data === undefined) {
      throw createProviderError(
        `TriPay error: ${sanitizeProviderMessage(res.message)}`,
        res,
      );
    }
    return res.data;
  }

  private async createClosedTransaction(
    method: string,
    request: {
      orderId: string;
      amount: number;
      description?: string;
      customerName?: string;
      customerEmail?: string;
      customerPhone?: string;
      expiresAt?: Date;
      notificationUrl?: string;
      callbackUrl?: string;
      returnUrl?: string;
    },
    config: TripayConfig,
  ): Promise<TripayTransactionData> {
    const signature = hmacSha256(
      `${config.merchantCode}${request.orderId}${request.amount}`,
      config.privateKey,
    );
    const callbackUrl = request.notificationUrl ?? request.callbackUrl ?? config.callbackUrl;
    const returnUrl = request.returnUrl ?? config.returnUrl;
    const expiredTime = request.expiresAt
      ? Math.floor(request.expiresAt.getTime() / 1000)
      : undefined;

    const payload: Record<string, unknown> = {
      method,
      merchant_ref: request.orderId,
      amount: request.amount,
      customer_name: request.customerName ?? "Customer",
      customer_email: request.customerEmail ?? `no-reply+${config.merchantCode}@tripay.local`,
      ...(request.customerPhone ? { customer_phone: request.customerPhone } : {}),
      order_items: [
        {
          name: request.description ?? `Payment ${request.orderId}`,
          price: request.amount,
          quantity: 1,
        },
      ],
      ...(callbackUrl ? { callback_url: callbackUrl } : {}),
      ...(returnUrl ? { return_url: returnUrl } : {}),
      ...(expiredTime !== undefined ? { expired_time: expiredTime } : {}),
      signature,
    };

    return this.request<TripayTransactionData>(
      `${this.baseUrl(config.sandbox)}/transaction/create`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
  }

  /**
   * Create dynamic QRIS via TriPay Closed Payment API (`POST /transaction/create`).
   */
  async createDynamicQr(
    options: ApiQrCreateOptions,
    config: TripayConfig,
  ): Promise<ApiQrResult> {
    const channel = config.qrisChannel ?? "QRIS";
    const data = await this.createClosedTransaction(channel, options, config);

    const qrisString = trimString(data.qr_string);
    if (!qrisString) {
      throw new Error("TriPay response tidak mengandung qr_string");
    }

    const reference = String(data.reference ?? options.orderId);
    const expiresAt = parseDateValue(data.expired_time);
    const qrImageUrl = trimString(data.qr_url);
    const paymentType = trimString(data.payment_method);

    return {
      qrisString,
      gatewayOrderId: reference,
      gatewayTransactionId: reference,
      ...(expiresAt ? { expiresAt } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      ...(paymentType ? { paymentType } : {}),
      raw: data,
    };
  }

  async createPayment(
    request: CreatePaymentRequest,
    config: TripayConfig,
  ): Promise<PaymentResult> {
    if (request.method === "qris") {
      const channel = config.qrisChannel ?? "QRIS";
      const data = await this.createClosedTransaction(channel, request, config);
      const qrisString = trimString(data.qr_string);
      if (!qrisString) {
        throw new Error("TriPay response tidak mengandung qr_string");
      }

      const reference = String(data.reference ?? request.orderId);
      const expiresAt = parseDateValue(data.expired_time);
      const qrImageUrl = trimString(data.qr_url);
      const paymentUrl = trimString(data.checkout_url);

      return {
        provider: "tripay",
        method: "qris",
        orderId: request.orderId,
        gatewayOrderId: reference,
        gatewayTransactionId: reference,
        status: mapTripayStatus(data.status),
        amount: request.amount,
        currency: "IDR",
        qrisString,
        ...(qrImageUrl ? { qrImageUrl } : {}),
        ...(paymentUrl ? { paymentUrl } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        raw: data,
      };
    }

    if (request.method === "virtual_account") {
      return this.createVirtualAccountPayment(request, config);
    }

    if (request.method === "ewallet") {
      return this.createEwalletPayment(request, config);
    }

    throw new Error(`TriPay ${request.method} direct payment is not supported by this adapter.`);
  }

  private async createVirtualAccountPayment(
    request: CreateVirtualAccountPaymentRequest,
    config: TripayConfig,
  ): Promise<VirtualAccountPaymentResult> {
    const channel = TRIPAY_VA_CHANNELS[request.bank];
    const data = await this.createClosedTransaction(channel, request, config);
    const vaNumber = compactPaymentCode(data.pay_code);
    if (!vaNumber) {
      throw new Error("TriPay response tidak mengandung pay_code");
    }

    const reference = String(data.reference ?? request.orderId);
    const expiresAt = parseDateValue(data.expired_time);
    const paymentUrl = trimString(data.checkout_url);

    return {
      provider: "tripay",
      method: "virtual_account",
      orderId: request.orderId,
      gatewayOrderId: reference,
      gatewayTransactionId: reference,
      status: mapTripayStatus(data.status),
      amount: request.amount,
      currency: "IDR",
      bank: request.bank,
      vaNumber,
      ...(paymentUrl ? { paymentUrl } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      raw: data,
    };
  }

  private async createEwalletPayment(
    request: CreateEwalletPaymentRequest,
    config: TripayConfig,
  ): Promise<EwalletPaymentResult> {
    const channel = TRIPAY_EWALLET_CHANNELS[request.channel];
    if (!channel) {
      throw new Error(`TriPay ${request.channel} e-wallet direct payment is not supported by this adapter.`);
    }

    const data = await this.createClosedTransaction(channel, request, config);
    const paymentUrl = trimString(data.pay_url) ?? trimString(data.checkout_url);
    if (!paymentUrl) {
      throw new Error("TriPay response tidak mengandung pay_url atau checkout_url");
    }

    const reference = String(data.reference ?? request.orderId);
    const expiresAt = parseDateValue(data.expired_time);

    return {
      provider: "tripay",
      method: "ewallet",
      orderId: request.orderId,
      gatewayOrderId: reference,
      gatewayTransactionId: reference,
      status: mapTripayStatus(data.status),
      amount: request.amount,
      currency: "IDR",
      channel: request.channel,
      paymentUrl,
      deeplinkUrl: paymentUrl,
      ...(expiresAt ? { expiresAt } : {}),
      raw: data,
    };
  }

  /**
   * Check payment status via TriPay `GET /transaction/detail?reference={reference}`.
   */
  async checkPaymentStatus(
    reference: string,
    config: TripayConfig,
  ): Promise<PaymentStatusResult> {
    const url = `${this.baseUrl(config.sandbox)}/transaction/detail?reference=${encodeURIComponent(reference)}`;
    const data = await this.request<TripayTransactionData>(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        Accept: "application/json",
      },
    });

    const status = mapTripayStatus(data.status);
    const amount = parseAmount(data.amount);
    const paidAt = status === "paid" ? parseDateValue(data.paid_at) : undefined;
    const code = trimString(data.payment_method)?.toUpperCase();
    const bank = normalizeTripayVaBank(code);
    const channel = normalizeTripayEwalletChannel(code);
    const isQris = code ? TRIPAY_QRIS_CHANNELS.has(code) : false;
    const vaNumber = bank ? compactPaymentCode(data.pay_code) : undefined;
    const paymentUrl = trimString(data.pay_url) ?? trimString(data.checkout_url);

    return {
      provider: "tripay",
      orderId: String(data.merchant_ref ?? data.reference ?? reference),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof data.reference === "string" ? { gatewayTransactionId: data.reference } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : channel
          ? { method: "ewallet" as const, channel }
          : isQris
            ? { method: "qris" as const }
            : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(paymentUrl ? { paymentUrl } : {}),
      raw: data,
    };
  }

  /**
   * Verify TriPay webhook `X-Callback-Signature = HMAC-SHA256(rawJson, privateKey)`.
   */
  verifyWebhook(
    payload: unknown,
    config: Pick<TripayConfig, "privateKey">,
    headers: Record<string, string | string[] | undefined> = {},
    options: WebhookParseOptions = {},
  ): boolean {
    const provided = getHeader(headers, "x-callback-signature");
    if (!provided || !config.privateKey) return false;

    const event = getHeader(headers, "x-callback-event");
    if (event && event !== "payment_status") return false;

    const rawBody = bodyToString(options.rawBody, payload);
    const expected = hmacSha256(rawBody, config.privateKey);
    return constantTimeEqual(provided.toLowerCase(), expected);
  }

  parseWebhook(
    payload: unknown,
    config: TripayConfig,
    headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("TriPay webhook payload must be an object");
    }

    const valid = this.verifyWebhook(payload, config, headers, options);
    if (!valid) {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("TriPay webhook verification failed");
    }

    const raw = payload as Record<string, unknown>;
    const status = mapTripayStatus(raw.status);
    const amount = parseAmount(raw.total_amount ?? raw.amount);
    const paidAt = status === "paid" ? parseDateValue(raw.paid_at) : undefined;
    const code = trimString(raw.payment_method_code)?.toUpperCase();
    const bank = normalizeTripayVaBank(code);
    const channel = normalizeTripayEwalletChannel(code);
    const isQris = code ? TRIPAY_QRIS_CHANNELS.has(code) : false;

    const providerMeta: Record<string, unknown> = {};
    if (typeof raw.reference === "string") providerMeta.reference = raw.reference;
    if (typeof raw.payment_method === "string") providerMeta.paymentMethod = raw.payment_method;
    if (code) providerMeta.paymentMethodCode = code;
    if (typeof raw.is_closed_payment === "number") providerMeta.isClosedPayment = raw.is_closed_payment === 1;
    if (typeof raw.amount_received === "number") providerMeta.amountReceived = raw.amount_received;
    if (typeof raw.total_fee === "number") providerMeta.totalFee = raw.total_fee;

    return {
      valid: true,
      provider: "tripay",
      orderId: String(raw.merchant_ref ?? raw.reference ?? ""),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof raw.reference === "string" ? { gatewayTransactionId: raw.reference } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : channel
          ? { method: "ewallet" as const, channel }
          : isQris
            ? { method: "qris" as const }
            : {}),
      ...(Object.keys(providerMeta).length > 0 ? { providerMeta } : {}),
      raw: payload,
    };
  }

  async pollPaymentStatus(
    reference: string,
    config: TripayConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(reference, config), options);
  }
}

export const tripayAdapter = new TripayAdapter();
