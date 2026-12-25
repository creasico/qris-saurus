import type { PaymentStatusCode, PaymentStatusResult } from "../../core/types";
import { ProviderCapabilityError } from "../../gateway/errors";
import type { GatewayAdapter } from "./adapter";
import { pollUntilSettled, type PollOptions } from "./poller";
import type {
  ApiQrCreateOptions,
  ApiQrResult,
  CheckoutResult,
  CreateCheckoutRequest,
  CreatePaymentRequest,
  EwalletChannel,
  PaperConfig,
  PaymentResult,
  ProviderCapabilities,
  VirtualAccountBank,
  WebhookParseOptions,
  WebhookResult,
} from "./types";
import {
  constantTimeEqual,
  createProviderError,
  ensureHttpsUrl,
  fetchProviderJson,
  getHeader,
  invalidWebhookResult,
  parseAmount,
  parseDateValue,
  sanitizeProviderMessage,
  trimString,
} from "./utils";

const PAPER_CAPABILITIES: ProviderCapabilities = {
  qris: false,
  hostedCheckout: true,
};

interface PaperStoreInvoiceResponse {
  status_code?: number;
  data?: {
    id?: string;
    number?: string;
    payper_url?: string;
    payper_payment_method_url?: string;
    pdf_url?: string;
    pdf_url_short?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface PaperRetrieveInvoiceResponse {
  data?: {
    number?: string;
    invoice_date?: string;
    due_date?: string;
    status?: {
      payment_status?: string;
      acceptance_status?: string;
    };
    payment_link?: string;
    payment_method_link?: string;
    pdf_link?: string;
    [key: string]: unknown;
  };
  total?: number;
  subtotal?: number;
  [key: string]: unknown;
}

function formatPaperDate(date: Date): string {
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear());
  return `${day}-${month}-${year}`;
}

function extractPaperError(data: Record<string, unknown>, statusText: string): unknown {
  const err = data.error;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const errObj = err as Record<string, unknown>;
    if (typeof errObj.message === "string") return errObj.message;
  }
  if (typeof data.message === "string") return data.message;
  if (data.message && typeof data.message === "object") {
    const values = Object.values(data.message as Record<string, unknown>).flat();
    if (typeof values[0] === "string") return values[0];
  }
  return statusText;
}

function mapPaperStatus(status: unknown): PaymentStatusCode {
  const upper = String(status ?? "").toUpperCase();
  if (upper === "PAID" || upper === "SETTLED" || upper === "SUCCESS") return "paid";
  if (upper === "EXPIRED") return "expired";
  if (upper === "FAILED") return "failed";
  if (upper === "CANCELLED" || upper === "CANCELED" || upper === "VOID") return "cancelled";
  if (upper === "REFUNDED") return "refunded";
  return "pending";
}

function normalizePaperBank(channel: unknown): VirtualAccountBank | undefined {
  const lower = trimString(channel)?.toLowerCase() ?? "";
  if (lower.includes("bca")) return "bca";
  if (lower.includes("bni")) return "bni";
  if (lower.includes("bri")) return "bri";
  if (lower.includes("mandiri")) return "mandiri";
  if (lower.includes("permata")) return "permata";
  if (lower.includes("cimb")) return "cimb";
  return undefined;
}

function normalizePaperEwallet(channel: unknown): EwalletChannel | undefined {
  const lower = trimString(channel)?.toLowerCase() ?? "";
  if (lower.includes("gopay")) return "gopay";
  if (lower.includes("shopee")) return "shopeepay";
  if (lower.includes("ovo")) return "ovo";
  if (lower.includes("dana")) return "dana";
  if (lower.includes("linkaja")) return "linkaja";
  return undefined;
}

export class PaperAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return PAPER_CAPABILITIES;
  }

  private baseUrl(sandbox = false): string {
    return sandbox ? "https://open-api.stag-v2.paper.id" : "https://open-api.paper.id";
  }

  private headers(config: PaperConfig, withJson = false): Record<string, string> {
    return {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      Accept: "application/json",
      ...(withJson ? { "Content-Type": "application/json" } : {}),
    };
  }

  /**
   * Paper.id Open API does not expose a direct QRIS generation endpoint.
   * Use `createCheckout()` / `gateway.createHostedCheckout()` for PayPer payment links (which support QRIS).
   */
  async createDynamicQr(
    _options: ApiQrCreateOptions,
    _config: PaperConfig,
  ): Promise<ApiQrResult> {
    throw new ProviderCapabilityError(
      "Paper.id Open API does not support direct QRIS generation. Use createCheckout() / createHostedCheckout() to create a PayPer payment link.",
    );
  }

  async createPayment(
    request: CreatePaymentRequest,
    _config: PaperConfig,
  ): Promise<PaymentResult> {
    throw new ProviderCapabilityError(
      `Paper.id Open API does not support direct ${request.method} payments. Use createCheckout() / createHostedCheckout().`,
    );
  }

  /**
   * Create a Sales Invoice with a PayPer hosted checkout link via `POST /api/v1/store-invoice`.
   */
  async createCheckout(
    request: CreateCheckoutRequest,
    config: PaperConfig,
  ): Promise<CheckoutResult> {
    const now = new Date();
    const dueDate = request.expiresAt ?? new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const metaCustomerId = typeof request.metadata?.customerId === "string"
      ? request.metadata.customerId
      : undefined;
    const customerId = metaCustomerId ?? config.defaultCustomerId ?? `CUST-${request.orderId}`.slice(0, 50);
    const customerPhone = request.customerPhone ?? config.defaultCustomerPhone ?? "6281200000000";

    const body = {
      invoice_date: formatPaperDate(now),
      due_date: formatPaperDate(dueDate),
      number: request.orderId,
      customer: {
        id: customerId,
        name: request.customerName ?? "Customer",
        phone: customerPhone,
        ...(request.customerEmail ? { email: request.customerEmail } : {}),
        auto_create: true,
      },
      items: [
        {
          name: request.description ?? `Payment ${request.orderId}`,
          quantity: 1,
          price: request.amount,
        },
      ],
      generate_payment_link: true,
      send: {
        email: false,
        whatsapp: false,
        sms: false,
      },
    };

    const res = await fetchProviderJson<PaperStoreInvoiceResponse>(
      "Paper.id",
      `${this.baseUrl(config.sandbox)}/api/v1/store-invoice`,
      {
        method: "POST",
        headers: this.headers(config, true),
        body: JSON.stringify(body),
      },
      extractPaperError,
    );

    const data = res.data;
    const checkoutUrl = ensureHttpsUrl(data?.payper_payment_method_url ?? data?.payper_url);
    if (!data?.id || !checkoutUrl) {
      throw createProviderError(
        `Paper.id response tidak mengandung id atau payper_url: ${sanitizeProviderMessage(res.message)}`,
        res,
      );
    }

    return {
      provider: "paper",
      orderId: request.orderId,
      gatewayOrderId: data.id,
      checkoutUrl,
      expiresAt: dueDate,
      raw: res,
    };
  }

  /**
   * Retrieve Sales Invoice details & payment status via `GET /api/v1/sales-invoices/{invoiceId}`.
   * Pass the `gatewayOrderId` (Paper.id invoice UUID) returned by `createCheckout()`.
   */
  async checkPaymentStatus(
    invoiceId: string,
    config: PaperConfig,
  ): Promise<PaymentStatusResult> {
    const res = await fetchProviderJson<PaperRetrieveInvoiceResponse>(
      "Paper.id",
      `${this.baseUrl(config.sandbox)}/api/v1/sales-invoices/${encodeURIComponent(invoiceId)}`,
      {
        method: "GET",
        headers: this.headers(config, false),
      },
      extractPaperError,
    );

    const data = res.data ?? {};
    const status = mapPaperStatus(data.status?.payment_status);
    const amount = parseAmount(res.total ?? res.subtotal);
    const paymentUrl = ensureHttpsUrl(data.payment_method_link ?? data.payment_link);

    return {
      provider: "paper",
      orderId: String(data.number ?? invoiceId),
      status,
      ...(amount !== undefined ? { amount } : {}),
      gatewayTransactionId: invoiceId,
      ...(paymentUrl ? { paymentUrl } : {}),
      raw: res,
    };
  }

  /**
   * Verify optional shared callback token header when `config.callbackToken` is configured.
   */
  verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    callbackToken: string,
    headerName = "x-callback-token",
  ): boolean {
    if (!callbackToken) return false;
    const received = getHeader(headers, headerName);
    if (!received) return false;
    return constantTimeEqual(received, callbackToken);
  }

  /**
   * Parse Paper.id Open API callbacks (Invoice Paid, Payment In settlement/transaction-status, and Static VA).
   *
   * Security note: Paper.id Open API does not natively sign webhook payloads.
   * - If `config.callbackToken` is configured, the header (`callbackTokenHeader`, default `x-callback-token`)
   *   is verified in constant time (throwing on mismatch unless `throwOnInvalid: false`).
   * - If `config.callbackToken` is omitted, the payload is parsed with `valid: false` and
   *   `providerMeta.verification = "unauthenticated"` so callers reconcile via `checkPaymentStatus()`.
   */
  parseWebhook(
    payload: unknown,
    config: PaperConfig,
    headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("Paper.id webhook payload must be an object");
    }

    let valid = false;
    let verificationMode: "callback_token" | "unauthenticated" = "unauthenticated";

    if (config.callbackToken) {
      verificationMode = "callback_token";
      const headerName = config.callbackTokenHeader ?? "x-callback-token";
      valid = Boolean(headers && this.verifyWebhook(headers, config.callbackToken, headerName));
      if (!valid) {
        if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
        throw new Error(`Paper.id webhook verification failed: invalid or missing ${headerName}`);
      }
    }

    const raw = payload as Record<string, unknown>;

    // Shape 1: Invoice Paid callback (`data.invoice`)
    if (raw.data && typeof raw.data === "object" && (raw.data as Record<string, unknown>).invoice) {
      const invoice = (raw.data as Record<string, unknown>).invoice as Record<string, unknown>;
      const status = mapPaperStatus(invoice.status);
      const amount = parseAmount(invoice.total_amount);
      const paidAt = status === "paid" ? parseDateValue(invoice.updated_at) : undefined;

      return {
        valid,
        provider: "paper",
        orderId: String(invoice.number ?? invoice.id ?? ""),
        status,
        ...(amount !== undefined ? { amount } : {}),
        ...(paidAt ? { paidAt } : {}),
        ...(typeof invoice.id === "string" ? { gatewayTransactionId: invoice.id } : {}),
        providerMeta: {
          callbackType: "invoice_paid",
          verification: verificationMode,
          ...(typeof invoice.partner_id === "string" ? { partnerId: invoice.partner_id } : {}),
          ...(invoice.amount_due !== undefined ? { amountDue: parseAmount(invoice.amount_due) } : {}),
        },
        raw: payload,
      };
    }

    // Shape 2 & 3: Static VA (`company_id` + `data.payment_info`) or Payment In (`payment_info`)
    const container = (raw.data && typeof raw.data === "object" && (raw.data as Record<string, unknown>).payment_info
      ? raw.data
      : raw) as Record<string, unknown>;
    const paymentInfo = (container.payment_info && typeof container.payment_info === "object"
      ? container.payment_info
      : {}) as Record<string, unknown>;
    const additionalInfo = (container.additional_info && typeof container.additional_info === "object"
      ? container.additional_info
      : {}) as Record<string, unknown>;

    const rawMethod = trimString(paymentInfo.method)?.toLowerCase() ?? "";
    const methodObj = (rawMethod && paymentInfo[rawMethod] && typeof paymentInfo[rawMethod] === "object"
      ? paymentInfo[rawMethod]
      : {}) as Record<string, unknown>;

    const status = mapPaperStatus(
      paymentInfo.status ?? methodObj.status ?? methodObj.payment_status ?? container.transaction_status,
    );
    const amount = parseAmount(
      paymentInfo.grand_amount ?? methodObj.paid_amount ?? methodObj.amount ?? methodObj.payment_amount,
    );
    const paidAt = status === "paid"
      ? parseDateValue(methodObj.paid_at ?? methodObj.transaction_time ?? methodObj.updated)
      : undefined;

    const invoices = Array.isArray(additionalInfo.invoices)
      ? (additionalInfo.invoices as Array<Record<string, unknown>>)
      : [];
    const firstInvoice = invoices[0];

    const orderId = String(
      firstInvoice?.number
        ?? container.external_id
        ?? additionalInfo.external_id
        ?? container.ref_id
        ?? container.transaction_id
        ?? "",
    );

    const gatewayTransactionId = trimString(container.transaction_id)
      ?? trimString(container.ref_id)
      ?? trimString(firstInvoice?.uuid);

    const isQris = rawMethod === "qris";
    const isVa = rawMethod === "va_static" || rawMethod === "va_facilitator" || rawMethod === "bank_transfer";
    const isEwallet = rawMethod === "ewallet";
    const bank = isVa ? normalizePaperBank(paymentInfo.channel) : undefined;
    const channel = isEwallet
      ? normalizePaperEwallet(paymentInfo.ewallet_type ?? paymentInfo.channel)
      : undefined;

    const providerMeta: Record<string, unknown> = {
      callbackType: raw.company_id ? "static_va" : "payment_in",
      verification: verificationMode,
    };
    if (typeof container.ref_id === "string") providerMeta.refId = container.ref_id;
    if (typeof paymentInfo.channel === "string") providerMeta.channel = paymentInfo.channel;
    if (typeof firstInvoice?.uuid === "string") providerMeta.invoiceId = firstInvoice.uuid;

    return {
      valid,
      provider: "paper",
      orderId,
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(gatewayTransactionId ? { gatewayTransactionId } : {}),
      ...(isQris
        ? { method: "qris" as const }
        : isVa && bank
          ? { method: "virtual_account" as const, bank }
          : isEwallet && channel
            ? { method: "ewallet" as const, channel }
            : {}),
      providerMeta,
      raw: payload,
    };
  }

  async pollPaymentStatus(
    invoiceId: string,
    config: PaperConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(invoiceId, config), options);
  }
}

export const paperAdapter = new PaperAdapter();
