import { createHmac } from "node:crypto";
import type { PaymentStatusCode, PaymentStatusResult } from "../../core/types";
import type { GatewayAdapter } from "./adapter";
import { pollUntilSettled, type PollOptions } from "./poller";
import type {
  ApiQrCreateOptions,
  ApiQrResult,
  CheckoutResult,
  CreateCheckoutRequest,
  CreateEwalletPaymentRequest,
  CreatePaymentRequest,
  CreateVirtualAccountPaymentRequest,
  DurianpayConfig,
  EwalletChannel,
  EwalletPaymentResult,
  PaymentResult,
  ProviderCapabilities,
  RefundOptions,
  VirtualAccountBank,
  VirtualAccountPaymentResult,
  WebhookParseOptions,
  WebhookResult,
} from "./types";
import {
  compactPaymentCode,
  constantTimeEqual,
  createProviderError,
  fetchProviderJson,
  invalidWebhookResult,
  parseAmount,
  parseDateValue,
  trimString,
} from "./utils";

const BASE_URL = "https://api.durianpay.id/v1";
const DEFAULT_PAYMENT_LINK_BASE_URL = "https://links.durianpay.id/payment";

const DURIANPAY_VA_BANKS: Record<VirtualAccountBank, string> = {
  bca: "BCA",
  bni: "BNI",
  bri: "BRI",
  mandiri: "MANDIRI",
  permata: "PERMATA",
  cimb: "CIMB",
};

const DURIANPAY_EWALLETS: Record<EwalletChannel, string> = {
  gopay: "GOPAY",
  shopeepay: "SHOPEEPAY",
  ovo: "OVO",
  dana: "DANA",
  linkaja: "LINKAJA",
};

const DURIANPAY_CAPABILITIES: ProviderCapabilities = {
  qris: true,
  virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
  ewallet: { channels: ["gopay", "shopeepay", "ovo", "dana", "linkaja"] },
  hostedCheckout: true,
};

interface DurianpayOrderData {
  id?: string;
  order_ref_id?: string;
  amount?: string;
  status?: string;
  expiry_date?: string;
  expire_time?: string;
  payment_link_url?: string;
  [key: string]: unknown;
}

interface DurianpayChargeBody {
  payment_id?: string;
  order_id?: string;
  status?: string;
  expiration_time?: string;
  qr_code?: string;
  qr_string?: string;
  account_number?: string;
  checkout_url?: string;
  amount?: string;
  paid_amount?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface DurianpayChargeEnvelope {
  data?: {
    type?: string;
    response?: DurianpayChargeBody;
  };
  type?: string;
  response?: DurianpayChargeBody;
  [key: string]: unknown;
}

function normalizeDurianpayBank(code: unknown): VirtualAccountBank | undefined {
  const upper = trimString(code)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(DURIANPAY_VA_BANKS).find(([, bankCode]) => bankCode === upper);
  return entry?.[0] as VirtualAccountBank | undefined;
}

function normalizeDurianpayEwallet(code: unknown): EwalletChannel | undefined {
  const upper = trimString(code)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(DURIANPAY_EWALLETS).find(([, ch]) => ch === upper);
  return entry?.[0] as EwalletChannel | undefined;
}

function mapDurianpayStatus(status: unknown, event?: string): PaymentStatusCode {
  const normalized = String(status ?? "").toLowerCase();
  if (normalized === "completed" || normalized === "paid" || normalized === "settled") return "paid";
  if (normalized === "expired") return "expired";
  if (normalized === "failed") return "failed";
  if (normalized === "cancelled" || normalized === "canceled") return "cancelled";
  if (normalized === "refunded") return "refunded";
  if (normalized === "processing" || normalized === "started" || normalized === "pending") return "pending";

  const ev = String(event ?? "").toLowerCase();
  if (ev === "payment.completed" || ev === "order.completed") return "paid";
  if (ev === "payment.failed") return "failed";
  if (ev === "payment.expired") return "expired";
  if (ev === "payment.cancelled") return "cancelled";
  return "pending";
}

function extractDurianpayError(data: Record<string, unknown>, statusText: string): unknown {
  if (typeof data.error === "string") return data.error;
  if (data.data && typeof data.data === "object") {
    const inner = data.data as Record<string, unknown>;
    if (typeof inner.error === "string") return inner.error;
  }
  return data.message ?? data.error_code ?? statusText;
}

function unwrapCharge(envelope: DurianpayChargeEnvelope): DurianpayChargeBody {
  return envelope.data?.response ?? envelope.response ?? {};
}

function formatPaymentLinkUrl(codeOrUrl: string, baseUrl = DEFAULT_PAYMENT_LINK_BASE_URL): string {
  if (/^https?:\/\//i.test(codeOrUrl)) return codeOrUrl;
  return `${baseUrl.replace(/\/+$/, "")}/${codeOrUrl.replace(/^\/+/, "")}`;
}

function buildWebhookAmountCandidates(data: Record<string, unknown>): string[] {
  const candidates: string[] = [];
  if (typeof data.amount_str === "string" && data.amount_str.trim().length > 0) {
    candidates.push(data.amount_str.trim());
  }
  if (typeof data.amount === "number" && Number.isFinite(data.amount)) {
    // Per Durianpay webhook docs, numeric `amount` is normalized (multiplied by 100)
    candidates.push((data.amount / 100).toFixed(2));
    candidates.push(data.amount.toFixed(2));
  } else if (typeof data.amount === "string" && data.amount.trim().length > 0) {
    const trimmed = data.amount.trim();
    candidates.push(trimmed);
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      candidates.push(num.toFixed(2));
    }
  }
  return Array.from(new Set(candidates));
}

export class DurianpayAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return DURIANPAY_CAPABILITIES;
  }

  private authHeader(apiKey: string): string {
    return "Basic " + btoa(`${apiKey}:`);
  }

  private jsonHeaders(config: DurianpayConfig): Record<string, string> {
    return {
      Authorization: this.authHeader(config.apiKey),
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    return fetchProviderJson<T>("Durianpay", url, init, extractDurianpayError);
  }

  private async createOrder(
    params: {
      orderId: string;
      amount: number;
      description?: string;
      customerName?: string;
      customerEmail?: string;
      customerPhone?: string;
      expiresAt?: Date;
      isPaymentLink?: boolean;
      includeItems?: boolean;
    },
    config: DurianpayConfig,
  ): Promise<DurianpayOrderData> {
    const customer: Record<string, string> = {
      given_name: params.customerName ?? "Customer",
      email: params.customerEmail ?? "no-reply@durianpay.local",
      ...(params.customerPhone ? { mobile: params.customerPhone } : {}),
    };

    const body: Record<string, unknown> = {
      amount: String(params.amount),
      payment_option: "full_payment",
      currency: "IDR",
      order_ref_id: params.orderId,
      customer,
      ...(params.description ? { description: params.description } : {}),
      ...(params.expiresAt ? { expiry_date: params.expiresAt.toISOString() } : {}),
      ...(params.isPaymentLink ? { is_payment_link: true } : {}),
      ...(params.includeItems
        ? {
            items: [
              {
                name: params.description ?? `Payment ${params.orderId}`,
                qty: 1,
                price: String(params.amount),
              },
            ],
          }
        : {}),
    };

    const res = await this.request<{ data?: DurianpayOrderData }>(
      `${BASE_URL}/orders`,
      {
        method: "POST",
        headers: this.jsonHeaders(config),
        body: JSON.stringify(body),
      },
    );

    const order = res.data;
    if (!order?.id) {
      throw createProviderError("Durianpay order response tidak mengandung data.id", res);
    }
    return order;
  }

  /**
   * Create dynamic QRIS via Durianpay Orders + Payment Charge API (`POST /v1/orders` -> `POST /v1/payments/charge`).
   * Note: In Durianpay's QRIS response, `qr_code` is the raw EMVCo QRIS payload and `qr_string` is a base64 PNG data URL.
   */
  async createDynamicQr(
    options: ApiQrCreateOptions,
    config: DurianpayConfig,
  ): Promise<ApiQrResult> {
    const order = await this.createOrder(
      {
        orderId: options.orderId,
        amount: options.amount,
        ...(options.description ? { description: options.description } : {}),
        ...(options.customerEmail ? { customerEmail: options.customerEmail } : {}),
      },
      config,
    );

    const chargeEnvelope = await this.request<DurianpayChargeEnvelope>(
      `${BASE_URL}/payments/charge`,
      {
        method: "POST",
        headers: this.jsonHeaders(config),
        body: JSON.stringify({
          type: "QRIS",
          request: {
            order_id: order.id,
            name: options.description ?? "Customer",
            amount: String(options.amount),
          },
        }),
      },
    );

    const charge = unwrapCharge(chargeEnvelope);
    const qrisString = trimString(charge.qr_code);
    if (!qrisString) {
      throw new Error("Durianpay response tidak mengandung qr_code");
    }

    const paymentId = String(charge.payment_id ?? order.id ?? options.orderId);
    const expiresAt = parseDateValue(charge.expiration_time);
    const qrImageUrl = trimString(charge.qr_string);

    return {
      qrisString,
      gatewayOrderId: paymentId,
      gatewayTransactionId: paymentId,
      ...(expiresAt ? { expiresAt } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      paymentType: "QRIS",
      raw: chargeEnvelope,
    };
  }

  async createPayment(
    request: CreatePaymentRequest,
    config: DurianpayConfig,
  ): Promise<PaymentResult> {
    if (request.method === "qris") {
      const order = await this.createOrder(request, config);
      const chargeEnvelope = await this.request<DurianpayChargeEnvelope>(
        `${BASE_URL}/payments/charge`,
        {
          method: "POST",
          headers: this.jsonHeaders(config),
          body: JSON.stringify({
            type: "QRIS",
            request: {
              order_id: order.id,
              name: request.customerName ?? request.description ?? "Customer",
              amount: String(request.amount),
            },
          }),
        },
      );

      const charge = unwrapCharge(chargeEnvelope);
      const qrisString = trimString(charge.qr_code);
      if (!qrisString) {
        throw new Error("Durianpay response tidak mengandung qr_code");
      }

      const paymentId = String(charge.payment_id ?? order.id ?? request.orderId);
      const expiresAt = parseDateValue(charge.expiration_time);
      const qrImageUrl = trimString(charge.qr_string);

      return {
        provider: "durianpay",
        method: "qris",
        orderId: request.orderId,
        gatewayOrderId: paymentId,
        gatewayTransactionId: paymentId,
        status: mapDurianpayStatus(charge.status),
        amount: request.amount,
        currency: "IDR",
        qrisString,
        ...(qrImageUrl ? { qrImageUrl } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        raw: chargeEnvelope,
      };
    }

    if (request.method === "virtual_account") {
      return this.createVirtualAccountPayment(request, config);
    }

    if (request.method === "ewallet") {
      return this.createEwalletPayment(request, config);
    }

    throw new Error(`Durianpay ${request.method} direct payment is not supported by this adapter.`);
  }

  private async createVirtualAccountPayment(
    request: CreateVirtualAccountPaymentRequest,
    config: DurianpayConfig,
  ): Promise<VirtualAccountPaymentResult> {
    const order = await this.createOrder(request, config);
    const bankCode = DURIANPAY_VA_BANKS[request.bank];

    const chargeEnvelope = await this.request<DurianpayChargeEnvelope>(
      `${BASE_URL}/payments/charge`,
      {
        method: "POST",
        headers: this.jsonHeaders(config),
        body: JSON.stringify({
          type: "VA",
          request: {
            order_id: order.id,
            bank_code: bankCode,
            name: request.customerName ?? "Customer",
            amount: String(request.amount),
            payment_ref_id: request.orderId,
          },
        }),
      },
    );

    const charge = unwrapCharge(chargeEnvelope);
    const vaNumber = compactPaymentCode(charge.account_number);
    if (!vaNumber) {
      throw new Error("Durianpay response tidak mengandung account_number");
    }

    const paymentId = String(charge.payment_id ?? order.id ?? request.orderId);
    const expiresAt = parseDateValue(charge.expiration_time);

    return {
      provider: "durianpay",
      method: "virtual_account",
      orderId: request.orderId,
      gatewayOrderId: paymentId,
      gatewayTransactionId: paymentId,
      status: mapDurianpayStatus(charge.status),
      amount: request.amount,
      currency: "IDR",
      bank: request.bank,
      vaNumber,
      ...(expiresAt ? { expiresAt } : {}),
      raw: chargeEnvelope,
    };
  }

  private async createEwalletPayment(
    request: CreateEwalletPaymentRequest,
    config: DurianpayConfig,
  ): Promise<EwalletPaymentResult> {
    if (!request.customerPhone) {
      throw new Error("Durianpay e-wallet payments require customerPhone.");
    }

    const walletType = DURIANPAY_EWALLETS[request.channel];
    const order = await this.createOrder(
      {
        ...request,
        includeItems: request.channel === "linkaja",
      },
      config,
    );

    const chargeEnvelope = await this.request<DurianpayChargeEnvelope>(
      `${BASE_URL}/payments/charge`,
      {
        method: "POST",
        headers: this.jsonHeaders(config),
        body: JSON.stringify({
          type: "EWALLET",
          request: {
            order_id: order.id,
            mobile: request.customerPhone,
            amount: String(request.amount),
            wallet_type: walletType,
          },
        }),
      },
    );

    const charge = unwrapCharge(chargeEnvelope);
    const paymentId = String(charge.payment_id ?? order.id ?? request.orderId);
    const paymentUrl = trimString(charge.checkout_url);
    const expiresAt = parseDateValue(charge.expiration_time);

    return {
      provider: "durianpay",
      method: "ewallet",
      orderId: request.orderId,
      gatewayOrderId: paymentId,
      gatewayTransactionId: paymentId,
      status: mapDurianpayStatus(charge.status),
      amount: request.amount,
      currency: "IDR",
      channel: request.channel,
      ...(paymentUrl ? { paymentUrl, deeplinkUrl: paymentUrl } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      raw: chargeEnvelope,
    };
  }

  /**
   * Create hosted payment link via `POST /v1/orders` with `is_payment_link: true`.
   */
  async createCheckout(
    request: CreateCheckoutRequest,
    config: DurianpayConfig,
  ): Promise<CheckoutResult> {
    const order = await this.createOrder(
      {
        ...request,
        isPaymentLink: true,
        includeItems: true,
      },
      config,
    );

    const linkCode = trimString(order.payment_link_url);
    if (!linkCode) {
      throw new Error("Durianpay order response tidak mengandung payment_link_url");
    }

    const checkoutUrl = formatPaymentLinkUrl(linkCode, config.paymentLinkBaseUrl);
    const expiresAt = parseDateValue(order.expiry_date ?? order.expire_time);

    return {
      provider: "durianpay",
      orderId: request.orderId,
      gatewayOrderId: String(order.id ?? request.orderId),
      checkoutUrl,
      ...(expiresAt ? { expiresAt } : {}),
      raw: order,
    };
  }

  /**
   * Check payment status via `GET /v1/payments/{id}` using `gatewayOrderId` (`pay_...`).
   */
  async checkPaymentStatus(
    paymentId: string,
    config: DurianpayConfig,
  ): Promise<PaymentStatusResult> {
    const raw = await this.request<Record<string, unknown>>(
      `${BASE_URL}/payments/${encodeURIComponent(paymentId)}`,
      {
        method: "GET",
        headers: {
          Authorization: this.authHeader(config.apiKey),
          Accept: "application/json",
        },
      },
    );

    const data = (raw.data && typeof raw.data === "object"
      ? raw.data
      : raw) as Record<string, unknown>;

    const status = mapDurianpayStatus(data.status);
    const amount = parseAmount(data.amount_str ?? data.paid_amount ?? data.amount);
    const paidAt = status === "paid" ? parseDateValue(data.updated_at) : undefined;
    const methodId = trimString(data.method_id)?.toUpperCase();
    const bank = normalizeDurianpayBank(methodId);
    const channel = normalizeDurianpayEwallet(methodId);
    const isQris = methodId === "QRIS";

    return {
      provider: "durianpay",
      orderId: String(data.OrderRefID || data.order_ref_id || data.payment_ref_id || data.order_id || data.id || paymentId),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : channel
          ? { method: "ewallet" as const, channel }
          : isQris
            ? { method: "qris" as const }
            : {}),
      raw,
    };
  }

  /**
   * Cancel a payment via `PUT /v1/payments/{id}/cancel`.
   */
  async cancel(paymentId: string, config: DurianpayConfig): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      `${BASE_URL}/payments/${encodeURIComponent(paymentId)}/cancel`,
      {
        method: "PUT",
        headers: {
          Authorization: this.authHeader(config.apiKey),
          Accept: "application/json",
        },
      },
    );
  }

  /**
   * Create a refund via `POST /v1/refunds`.
   */
  async refund(
    paymentId: string,
    config: DurianpayConfig,
    options: RefundOptions = {},
  ): Promise<Record<string, unknown>> {
    if (options.amount === undefined) {
      throw new Error("Durianpay refund requires options.amount.");
    }

    return this.request<Record<string, unknown>>(
      `${BASE_URL}/refunds`,
      {
        method: "POST",
        headers: this.jsonHeaders(config),
        body: JSON.stringify({
          ref_id: options.refundKey ?? `refund-${paymentId}-${Date.now()}`,
          payment_id: paymentId,
          amount: String(options.amount),
          ...(options.reason ? { notes: options.reason } : {}),
        }),
      },
    );
  }

  /**
   * Verify a Durianpay webhook signature locally.
   * Formula from Durianpay docs: `HMAC-SHA256(payment_id + "|" + amountStr, apiKey)` (hex lowercase).
   */
  verifyWebhook(
    payload: Record<string, unknown>,
    config: Pick<DurianpayConfig, "apiKey">,
  ): boolean {
    if (!config.apiKey) return false;
    const data = (payload.data && typeof payload.data === "object"
      ? payload.data
      : payload) as Record<string, unknown>;

    const paymentId = trimString(data.id);
    const provided = trimString(data.signature)?.toLowerCase();
    if (!paymentId || !provided) return false;

    const amountCandidates = buildWebhookAmountCandidates(data);
    for (const amountStr of amountCandidates) {
      const expected = createHmac("sha256", config.apiKey)
        .update(`${paymentId}|${amountStr}`)
        .digest("hex");
      if (constantTimeEqual(provided, expected)) return true;
    }

    return false;
  }

  parseWebhook(
    payload: unknown,
    config: DurianpayConfig,
    _headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("Durianpay webhook payload must be an object");
    }

    const envelope = payload as Record<string, unknown>;
    const valid = this.verifyWebhook(envelope, config);
    if (!valid) {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("Durianpay webhook verification failed");
    }

    const event = trimString(envelope.event);
    const data = (envelope.data && typeof envelope.data === "object"
      ? envelope.data
      : envelope) as Record<string, unknown>;
    const metadata = (data.metadata && typeof data.metadata === "object"
      ? data.metadata
      : {}) as Record<string, unknown>;

    const status = mapDurianpayStatus(data.status, event);
    const amount = parseAmount(data.amount_str)
      ?? (typeof data.amount === "number" ? data.amount / 100 : parseAmount(data.amount));
    const paidAt = status === "paid"
      ? parseDateValue(data.paid_at ?? data.updated_at)
      : undefined;

    const paymentMethod = trimString(data.payment_method)?.toUpperCase();
    const bank = normalizeDurianpayBank(paymentMethod);
    const channel = normalizeDurianpayEwallet(paymentMethod);
    const isQris = paymentMethod === "QRIS";
    const vaNumber = bank
      ? compactPaymentCode(metadata.va_account_number ?? metadata.static_va_account_number)
      : undefined;

    const orderId = String(
      data.order_ref_id
        || data.payment_ref_id
        || metadata.order_ref_id
        || data.order_id
        || data.id
        || "",
    );

    const providerMeta: Record<string, unknown> = {};
    if (event) providerMeta.event = event;
    if (typeof data.order_id === "string") providerMeta.durianpayOrderId = data.order_id;
    if (paymentMethod) providerMeta.paymentMethod = paymentMethod;
    if (typeof metadata.rrn === "string") providerMeta.rrn = metadata.rrn;

    return {
      valid: true,
      provider: "durianpay",
      orderId,
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof data.id === "string" ? { gatewayTransactionId: data.id } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : channel
          ? { method: "ewallet" as const, channel }
          : isQris
            ? { method: "qris" as const }
            : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(Object.keys(providerMeta).length > 0 ? { providerMeta } : {}),
      raw: payload,
    };
  }

  async pollPaymentStatus(
    paymentId: string,
    config: DurianpayConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(paymentId, config), options);
  }
}

export const durianpayAdapter = new DurianpayAdapter();
