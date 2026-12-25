import type { PaymentStatusCode, PaymentStatusResult } from "../../core/types";
import type { GatewayAdapter } from "./adapter";
import { pollUntilSettled, type PollOptions } from "./poller";
import { tokenManager } from "./token-manager";
import type {
  ApiQrCreateOptions,
  ApiQrResult,
  CheckoutResult,
  CreateCheckoutRequest,
  CreateEwalletPaymentRequest,
  CreatePaymentRequest,
  CreateVirtualAccountPaymentRequest,
  EwalletChannel,
  EwalletPaymentResult,
  PaymentResult,
  PivotConfig,
  ProviderCapabilities,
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
  getHeader,
  invalidWebhookResult,
  parseAmount,
  parseDateValue,
  sanitizeProviderMessage,
  trimString,
} from "./utils";

const PIVOT_VA_CHANNELS: Record<VirtualAccountBank, string> = {
  bca: "BCA",
  bni: "BNI",
  bri: "BRI",
  mandiri: "MANDIRI",
  permata: "PERMATA",
  cimb: "CIMB",
};

const PIVOT_EWALLET_CHANNELS: Partial<Record<EwalletChannel, string>> = {
  dana: "DANA",
  shopeepay: "SHOPEEPAY",
  ovo: "OVO",
};

const PIVOT_CAPABILITIES: ProviderCapabilities = {
  qris: true,
  virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
  ewallet: { channels: ["dana", "shopeepay", "ovo"] },
  hostedCheckout: true,
};

const DEFAULT_EWALLET_EXPIRY_MS = 15 * 60 * 1000;

interface PivotApiResponse<T> {
  code?: string;
  message?: string;
  error?: { message?: string; details?: Array<{ field?: string; message?: string }> };
  data?: T;
}

interface PivotTokenData {
  accessToken?: string;
  expiresIn?: string | number;
  tokenType?: string;
}

interface PivotQrObject {
  acquirer?: string;
  qrContent?: string;
  qrUrl?: string;
  qrType?: string;
  expiryAt?: string;
  retrievalReferenceNumber?: string;
}

interface PivotVaObject {
  channel?: string;
  virtualAccountNumber?: string;
  virtualAccountName?: string;
  expiryAt?: string;
}

interface PivotEwalletObject {
  channel?: string;
}

interface PivotChargeDetail {
  id?: string;
  status?: string;
  paidAt?: string | null;
  qr?: PivotQrObject;
  virtualAccount?: PivotVaObject;
  ewallet?: PivotEwalletObject;
  [key: string]: unknown;
}

interface PivotPaymentSession {
  id?: string;
  clientReferenceId?: string;
  amount?: { value?: number | string; currency?: string };
  status?: string;
  expiryAt?: string | null;
  paymentUrl?: string;
  paymentMethod?: {
    type?: string;
    qr?: PivotQrObject;
    virtualAccount?: PivotVaObject;
    ewallet?: PivotEwalletObject;
  } | null;
  chargeDetails?: PivotChargeDetail[] | null;
  [key: string]: unknown;
}

function splitCustomerName(name: string | undefined): { givenName: string; surname?: string } {
  const cleaned = trimString(name) ?? "Customer";
  const parts = cleaned.split(/\s+/);
  const givenName = parts[0] || "Customer";
  const surname = parts.slice(1).join(" ").trim();
  return surname ? { givenName, surname } : { givenName };
}

function formatPivotPhone(phone: string | undefined): { countryCode: string; number: string } | undefined {
  const cleaned = trimString(phone)?.replace(/[^\d+]/g, "");
  if (!cleaned) return undefined;
  if (cleaned.startsWith("+62")) {
    return { countryCode: "+62", number: cleaned.slice(3) };
  }
  if (cleaned.startsWith("62")) {
    return { countryCode: "+62", number: cleaned.slice(2) };
  }
  if (cleaned.startsWith("0")) {
    return { countryCode: "+62", number: cleaned.slice(1) };
  }
  return { countryCode: "+62", number: cleaned };
}

function normalizePivotVaBank(channel: unknown): VirtualAccountBank | undefined {
  const upper = trimString(channel)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(PIVOT_VA_CHANNELS).find(([, ch]) => ch === upper);
  return entry?.[0] as VirtualAccountBank | undefined;
}

function normalizePivotEwalletChannel(channel: unknown): EwalletChannel | undefined {
  const upper = trimString(channel)?.toUpperCase();
  if (!upper) return undefined;
  const entry = Object.entries(PIVOT_EWALLET_CHANNELS).find(([, ch]) => ch === upper);
  return entry?.[0] as EwalletChannel | undefined;
}

function mapPivotStatus(sessionStatus: unknown, chargeStatus?: unknown, event?: string): PaymentStatusCode {
  const ev = String(event ?? "").toUpperCase();
  if (ev === "PAYMENT.PAID" || ev === "CHARGE.SUCCESS") return "paid";
  if (ev === "PAYMENT.CANCELLED") return "cancelled";
  if (ev === "PAYMENT.EXPIRED") return "expired";

  const status = String(sessionStatus ?? "").toUpperCase();
  if (status === "PAID") return "paid";
  if (status === "CANCELLED") return "cancelled";
  if (status === "EXPIRED" || status === "INACTIVE") return "expired";

  const charge = String(chargeStatus ?? "").toUpperCase();
  if (charge === "SUCCESS") return "paid";
  if (charge === "FAILED") return "failed";
  if (charge === "EXPIRED") return "expired";

  return "pending";
}

function extractPivotError(data: Record<string, unknown>, statusText: string): unknown {
  const errObj = data.error;
  if (errObj && typeof errObj === "object") {
    const details = (errObj as { details?: Array<{ message?: string }> }).details;
    if (Array.isArray(details) && details[0]?.message) return details[0].message;
  }
  return data.message ?? statusText;
}

function formatUtcIsoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export class PivotAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return PIVOT_CAPABILITIES;
  }

  private baseUrl(sandbox = false): string {
    return sandbox ? "https://api-stg.pivot-payment.com" : "https://api.pivot-payment.com";
  }

  private async getAccessToken(config: PivotConfig): Promise<string> {
    const cacheKey = `pivot:${config.sandbox ? "sandbox" : "production"}:${config.merchantId}`;
    return tokenManager.getToken(cacheKey, async () => {
      const res = await fetchProviderJson<PivotApiResponse<PivotTokenData>>(
        "Pivot",
        `${this.baseUrl(config.sandbox)}/v1/access-token`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-MERCHANT-ID": config.merchantId,
            "X-MERCHANT-SECRET": config.merchantSecret,
          },
          body: JSON.stringify({ grantType: "client_credentials" }),
        },
        extractPivotError,
      );

      const accessToken = trimString(res.data?.accessToken);
      if (!accessToken) {
        throw new Error("Pivot token response tidak mengandung accessToken");
      }

      return {
        accessToken,
        expiresInSeconds: Number(res.data?.expiresIn ?? 900),
      };
    });
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    config: PivotConfig,
    body?: unknown,
  ): Promise<T> {
    const accessToken = await this.getAccessToken(config);
    const res = await fetchProviderJson<PivotApiResponse<T>>(
      "Pivot",
      `${this.baseUrl(config.sandbox)}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      extractPivotError,
    );

    if ((res.code && res.code !== "00") || res.data === undefined) {
      throw createProviderError(
        `Pivot error [${res.code ?? "unknown"}]: ${sanitizeProviderMessage(res.message)}`,
        res,
      );
    }

    return res.data;
  }

  private buildSessionBase(
    params: {
      orderId: string;
      amount: number;
      description?: string;
      customerName?: string;
      customerEmail?: string;
      customerPhone?: string;
      expiresAt?: Date;
      returnUrl?: string;
      callbackUrl?: string;
      metadata?: Record<string, unknown>;
    },
    config: PivotConfig,
  ): Record<string, unknown> {
    const returnUrl = params.returnUrl ?? params.callbackUrl ?? config.returnUrl;
    const phoneNumber = formatPivotPhone(params.customerPhone);
    const customer: Record<string, unknown> = {
      ...splitCustomerName(params.customerName),
      email: params.customerEmail ?? "no-reply@pivot.local",
      ...(phoneNumber ? { phoneNumber } : {}),
    };

    return {
      clientReferenceId: params.orderId,
      amount: {
        value: params.amount,
        currency: "IDR",
      },
      paymentType: "SINGLE",
      customer,
      orderInformation: {
        productDetails: [
          {
            type: "DIGITAL",
            name: params.description ?? `Payment ${params.orderId}`,
            quantity: 1,
            price: {
              value: params.amount,
              currency: "IDR",
            },
          },
        ],
      },
      ...(returnUrl
        ? {
            redirectUrl: {
              successReturnUrl: returnUrl,
              failureReturnUrl: returnUrl,
              expirationReturnUrl: returnUrl,
            },
          }
        : {}),
      ...(config.statementDescriptor ? { statementDescriptor: config.statementDescriptor } : {}),
      ...(params.expiresAt ? { expiryAt: formatUtcIsoSeconds(params.expiresAt) } : {}),
      ...(params.metadata ? { metadata: params.metadata } : {}),
    };
  }

  /**
   * Create dynamic QRIS via Pivot Payment Session API (`POST /v2/payments`, `mode: "API"`).
   */
  async createDynamicQr(
    options: ApiQrCreateOptions,
    config: PivotConfig,
  ): Promise<ApiQrResult> {
    const session = await this.request<PivotPaymentSession>(
      "POST",
      "/v2/payments",
      config,
      {
        ...this.buildSessionBase(options, config),
        mode: "API",
        autoConfirm: true,
        paymentMethod: { type: "QR" },
      },
    );

    const charge = session.chargeDetails?.[0];
    const qr = charge?.qr ?? session.paymentMethod?.qr;
    const qrisString = trimString(qr?.qrContent);
    if (!qrisString) {
      throw new Error("Pivot response tidak mengandung qrContent");
    }

    const expiresAt = parseDateValue(qr?.expiryAt ?? session.expiryAt);
    const qrImageUrl = trimString(qr?.qrUrl);
    const acquirer = trimString(qr?.acquirer);
    return {
      qrisString,
      gatewayOrderId: String(session.id ?? options.orderId),
      ...(typeof charge?.id === "string" ? { gatewayTransactionId: charge.id } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      ...(acquirer ? { acquirer } : {}),
      paymentType: "QR",
      raw: session,
    };
  }

  async createPayment(
    request: CreatePaymentRequest,
    config: PivotConfig,
  ): Promise<PaymentResult> {
    if (request.method === "qris") {
      const expiryIso = request.expiresAt ? formatUtcIsoSeconds(request.expiresAt) : undefined;
      const session = await this.request<PivotPaymentSession>(
        "POST",
        "/v2/payments",
        config,
        {
          ...this.buildSessionBase(request, config),
          mode: "API",
          autoConfirm: true,
          paymentMethod: { type: "QR" },
          ...(expiryIso ? { paymentMethodOptions: { qr: { expiryAt: expiryIso } } } : {}),
        },
      );

      const charge = session.chargeDetails?.[0];
      const qr = charge?.qr ?? session.paymentMethod?.qr;
      const qrisString = trimString(qr?.qrContent);
      if (!qrisString) {
        throw new Error("Pivot response tidak mengandung qrContent");
      }

      const expiresAt = parseDateValue(qr?.expiryAt ?? session.expiryAt);
      const qrImageUrl = trimString(qr?.qrUrl);
      const acquirer = trimString(qr?.acquirer);
      return {
        provider: "pivot",
        method: "qris",
        orderId: request.orderId,
        gatewayOrderId: String(session.id ?? request.orderId),
        ...(typeof charge?.id === "string" ? { gatewayTransactionId: charge.id } : {}),
        status: mapPivotStatus(session.status, charge?.status),
        amount: request.amount,
        currency: "IDR",
        qrisString,
        ...(qrImageUrl ? { qrImageUrl } : {}),
        ...(acquirer ? { acquirer } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        raw: session,
      };
    }

    if (request.method === "virtual_account") {
      return this.createVirtualAccountPayment(request, config);
    }

    if (request.method === "ewallet") {
      return this.createEwalletPayment(request, config);
    }

    throw new Error(`Pivot ${request.method} direct payment is not supported by this adapter.`);
  }

  private async createVirtualAccountPayment(
    request: CreateVirtualAccountPaymentRequest,
    config: PivotConfig,
  ): Promise<VirtualAccountPaymentResult> {
    const channel = PIVOT_VA_CHANNELS[request.bank];
    const expiryIso = request.expiresAt ? formatUtcIsoSeconds(request.expiresAt) : undefined;

    const session = await this.request<PivotPaymentSession>(
      "POST",
      "/v2/payments",
      config,
      {
        ...this.buildSessionBase(request, config),
        mode: "API",
        autoConfirm: true,
        paymentMethod: { type: "VIRTUAL_ACCOUNT" },
        paymentMethodOptions: {
          virtualAccount: {
            channel,
            virtualAccountName: request.customerName ?? "Customer",
            ...(request.vaNumber ? { virtualAccountNumber: request.vaNumber } : {}),
            ...(expiryIso ? { expiryAt: expiryIso } : {}),
          },
        },
      },
    );

    const charge = session.chargeDetails?.[0];
    const va = charge?.virtualAccount ?? session.paymentMethod?.virtualAccount;
    const vaNumber = compactPaymentCode(va?.virtualAccountNumber);
    if (!vaNumber) {
      throw new Error("Pivot response tidak mengandung virtualAccountNumber");
    }

    const expiresAt = parseDateValue(va?.expiryAt ?? session.expiryAt);
    return {
      provider: "pivot",
      method: "virtual_account",
      orderId: request.orderId,
      gatewayOrderId: String(session.id ?? request.orderId),
      ...(typeof charge?.id === "string" ? { gatewayTransactionId: charge.id } : {}),
      status: mapPivotStatus(session.status, charge?.status),
      amount: request.amount,
      currency: "IDR",
      bank: request.bank,
      vaNumber,
      ...(expiresAt ? { expiresAt } : {}),
      raw: session,
    };
  }

  private async createEwalletPayment(
    request: CreateEwalletPaymentRequest,
    config: PivotConfig,
  ): Promise<EwalletPaymentResult> {
    const channel = PIVOT_EWALLET_CHANNELS[request.channel];
    if (!channel) {
      throw new Error(`Pivot ${request.channel} e-wallet direct payment is not supported by this adapter.`);
    }

    if (request.channel === "ovo" && !request.customerPhone) {
      throw new Error("Pivot OVO e-wallet payments require customerPhone.");
    }

    const returnUrl = request.returnUrl ?? request.callbackUrl ?? config.returnUrl;
    if (request.channel !== "ovo" && !returnUrl) {
      throw new Error("Pivot redirect-based e-wallet payments require returnUrl or callbackUrl.");
    }

    const expiryIso = formatUtcIsoSeconds(
      request.expiresAt ?? new Date(Date.now() + DEFAULT_EWALLET_EXPIRY_MS),
    );

    const session = await this.request<PivotPaymentSession>(
      "POST",
      "/v2/payments",
      config,
      {
        ...this.buildSessionBase(request, config),
        mode: "API",
        autoConfirm: true,
        paymentMethod: {
          type: "EWALLET",
          ...(request.customerPhone ? { ewallet: { accountIdentifier: request.customerPhone } } : {}),
        },
        paymentMethodOptions: {
          ewallet: {
            channel,
            expiryAt: expiryIso,
          },
        },
      },
    );

    const charge = session.chargeDetails?.[0];
    const paymentUrl = trimString(session.paymentUrl);
    const expiresAt = parseDateValue(session.expiryAt);

    return {
      provider: "pivot",
      method: "ewallet",
      orderId: request.orderId,
      gatewayOrderId: String(session.id ?? request.orderId),
      ...(typeof charge?.id === "string" ? { gatewayTransactionId: charge.id } : {}),
      status: mapPivotStatus(session.status, charge?.status),
      amount: request.amount,
      currency: "IDR",
      channel: request.channel,
      ...(paymentUrl ? { paymentUrl, deeplinkUrl: paymentUrl } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      raw: session,
    };
  }

  /**
   * Create hosted payment page via Pivot Payment UI (`mode: "REDIRECT"`, `autoConfirm: false`).
   */
  async createCheckout(
    request: CreateCheckoutRequest,
    config: PivotConfig,
  ): Promise<CheckoutResult> {
    const session = await this.request<PivotPaymentSession>(
      "POST",
      "/v2/payments",
      config,
      {
        ...this.buildSessionBase(request, config),
        mode: "REDIRECT",
        autoConfirm: false,
      },
    );

    const checkoutUrl = trimString(session.paymentUrl);
    if (!checkoutUrl) {
      throw new Error("Pivot response tidak mengandung paymentUrl");
    }

    const expiresAt = parseDateValue(session.expiryAt);
    return {
      provider: "pivot",
      orderId: request.orderId,
      gatewayOrderId: String(session.id ?? request.orderId),
      checkoutUrl,
      ...(expiresAt ? { expiresAt } : {}),
      raw: session,
    };
  }

  /**
   * Retrieve Payment Session details via `GET /v2/payments/{id}` using `gatewayOrderId`.
   */
  async checkPaymentStatus(
    sessionId: string,
    config: PivotConfig,
  ): Promise<PaymentStatusResult> {
    const session = await this.request<PivotPaymentSession>(
      "GET",
      `/v2/payments/${encodeURIComponent(sessionId)}`,
      config,
    );

    const charge = session.chargeDetails?.[0];
    const status = mapPivotStatus(session.status, charge?.status);
    const amount = parseAmount(session.amount?.value);
    const paidAt = status === "paid" ? parseDateValue(charge?.paidAt) : undefined;
    const methodType = trimString(session.paymentMethod?.type)?.toUpperCase();
    const bank = normalizePivotVaBank(charge?.virtualAccount?.channel ?? session.paymentMethod?.virtualAccount?.channel);
    const channel = normalizePivotEwalletChannel(charge?.ewallet?.channel ?? session.paymentMethod?.ewallet?.channel);
    const vaNumber = compactPaymentCode(charge?.virtualAccount?.virtualAccountNumber);
    const paymentUrl = trimString(session.paymentUrl);

    return {
      provider: "pivot",
      orderId: String(session.clientReferenceId ?? session.id ?? sessionId),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof charge?.id === "string"
        ? { gatewayTransactionId: charge.id }
        : typeof session.id === "string"
          ? { gatewayTransactionId: session.id }
          : {}),
      ...(methodType === "QR"
        ? { method: "qris" as const }
        : methodType === "VIRTUAL_ACCOUNT" || bank
          ? { method: "virtual_account" as const, ...(bank ? { bank } : {}) }
          : methodType === "EWALLET" || channel
            ? { method: "ewallet" as const, ...(channel ? { channel } : {}) }
            : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(paymentUrl ? { paymentUrl } : {}),
      raw: session,
    };
  }

  /**
   * Cancel an unpaid Pivot payment session via `POST /v2/payments/{id}/cancel`.
   */
  async cancel(
    sessionId: string,
    config: PivotConfig,
    reason: "REQUESTED_BY_CUSTOMER" | "DUPLICATED" | "VOID_SESSION" = "VOID_SESSION",
  ): Promise<PivotPaymentSession> {
    return this.request<PivotPaymentSession>(
      "POST",
      `/v2/payments/${encodeURIComponent(sessionId)}/cancel`,
      config,
      { cancellationReason: reason },
    );
  }

  /**
   * Verify Pivot webhook using the `X-API-Key` Callback API Key header.
   */
  verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    callbackApiKey: string,
  ): boolean {
    if (!callbackApiKey) return false;
    const received = getHeader(headers, "x-api-key");
    if (!received) return false;
    return constantTimeEqual(received, callbackApiKey);
  }

  parseWebhook(
    payload: unknown,
    config: PivotConfig,
    headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("Pivot webhook payload must be an object");
    }

    if (!config.callbackApiKey || !headers || !this.verifyWebhook(headers, config.callbackApiKey)) {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("Pivot webhook verification failed: invalid or missing X-API-Key");
    }

    const envelope = payload as Record<string, unknown>;
    const event = trimString(envelope.event);
    const data = (envelope.data && typeof envelope.data === "object"
      ? envelope.data
      : envelope) as PivotPaymentSession;

    const charge = Array.isArray(data.chargeDetails) ? data.chargeDetails[0] : undefined;
    const status = mapPivotStatus(data.status, charge?.status, event);
    const amount = parseAmount(data.amount?.value);
    const paidAt = status === "paid" ? parseDateValue(charge?.paidAt) : undefined;
    const methodType = trimString(data.paymentMethod?.type)?.toUpperCase();
    const bank = normalizePivotVaBank(charge?.virtualAccount?.channel ?? data.paymentMethod?.virtualAccount?.channel);
    const channel = normalizePivotEwalletChannel(charge?.ewallet?.channel ?? data.paymentMethod?.ewallet?.channel);
    const vaNumber = compactPaymentCode(charge?.virtualAccount?.virtualAccountNumber);
    const paymentUrl = trimString(data.paymentUrl);

    const providerMeta: Record<string, unknown> = {};
    if (event) providerMeta.event = event;
    if (typeof data.id === "string") providerMeta.paymentSessionId = data.id;
    if (typeof charge?.id === "string") providerMeta.chargeId = charge.id;

    return {
      valid: true,
      provider: "pivot",
      orderId: String(data.clientReferenceId ?? data.id ?? ""),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(typeof charge?.id === "string"
        ? { gatewayTransactionId: charge.id }
        : typeof data.id === "string"
          ? { gatewayTransactionId: data.id }
          : {}),
      ...(methodType === "QR" || charge?.qr
        ? { method: "qris" as const }
        : methodType === "VIRTUAL_ACCOUNT" || bank
          ? { method: "virtual_account" as const, ...(bank ? { bank } : {}) }
          : methodType === "EWALLET" || channel
            ? { method: "ewallet" as const, ...(channel ? { channel } : {}) }
            : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(paymentUrl ? { paymentUrl } : {}),
      ...(Object.keys(providerMeta).length > 0 ? { providerMeta } : {}),
      raw: payload,
    };
  }

  async pollPaymentStatus(
    sessionId: string,
    config: PivotConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(sessionId, config), options);
  }
}

export const pivotAdapter = new PivotAdapter();
