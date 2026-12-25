import { createHash, createHmac } from "node:crypto";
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
  IpaymuConfig,
  PaymentResult,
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

const IPAYMU_VA_CHANNELS: Record<VirtualAccountBank, string> = {
  bca: "bca",
  bni: "bni",
  bri: "bri",
  mandiri: "mandiri",
  permata: "permata",
  cimb: "cimb",
};

const IPAYMU_CAPABILITIES: ProviderCapabilities = {
  qris: true,
  virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
  hostedCheckout: true,
};

// Official iPaymu status codes:
// 1 = Berhasil, 6 = Berhasil - Unsettled, 7 = Escrow (all considered paid)
// 0 = Pending, -2 = Expired, 2 = Batal, 3 = Refund, 4 = Error, 5 = Gagal
const STATUS_CODE_MAP: Record<string, PaymentStatusCode> = {
  "1": "paid",
  "6": "paid",
  "7": "paid",
  "0": "pending",
  "-2": "expired",
  "2": "cancelled",
  "3": "refunded",
  "4": "failed",
  "5": "failed",
};

interface IpaymuApiResponse<T> {
  Status?: number;
  Success?: boolean;
  Message?: string;
  Data?: T;
  Error?: unknown;
}

interface IpaymuDirectPaymentData {
  SessionId?: string;
  TransactionId?: number | string;
  ReferenceId?: string;
  Via?: string;
  Channel?: string;
  PaymentNo?: string;
  QrString?: string;
  PaymentName?: string;
  SubTotal?: number;
  Fee?: number;
  Total?: number;
  Expired?: string;
  QrImage?: string;
  QrTemplate?: string;
  [key: string]: unknown;
}

interface IpaymuRedirectPaymentData {
  SessionID?: string;
  Url?: string;
  [key: string]: unknown;
}

interface IpaymuTransactionData {
  TransactionId?: number | string;
  SessionId?: string;
  ReferenceId?: string | null;
  Amount?: number | string;
  Fee?: number | string;
  Status?: number | string;
  StatusDesc?: string;
  PaidStatus?: string;
  Type?: number;
  TypeDesc?: string;
  SuccessDate?: string | null;
  PaymentChannel?: string;
  PaymentCode?: string;
  [key: string]: unknown;
}

function ipaymuTimestamp(): string {
  return new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
}

function signIpaymuRequest(
  method: string,
  body: unknown,
  va: string,
  apiKey: string,
): string {
  const reqJson = JSON.stringify(body);
  const bodyHash = createHash("sha256").update(reqJson).digest("hex").toLowerCase();
  const stringToSign = `${method.toUpperCase()}:${va}:${bodyHash}:${apiKey}`;
  return createHmac("sha256", apiKey).update(stringToSign).digest("hex");
}

function mapIpaymuStatus(statusCode: unknown, statusText?: unknown, paidStatus?: unknown): PaymentStatusCode {
  if (statusCode !== undefined && statusCode !== null && String(statusCode).trim() !== "") {
    const mapped = STATUS_CODE_MAP[String(statusCode).trim()];
    if (mapped) return mapped;
  }
  const text = String(statusText ?? "").toLowerCase();
  if (text === "berhasil" || text === "success" || text === "paid") return "paid";
  if (text === "expired" || text === "kadaluarsa") return "expired";
  if (text === "batal" || text === "cancelled" || text === "canceled") return "cancelled";
  if (text === "refund" || text === "refunded") return "refunded";
  if (text === "gagal" || text === "error" || text === "failed") return "failed";
  if (String(paidStatus ?? "").toLowerCase() === "paid") return "paid";
  return "pending";
}

function normalizeIpaymuVaBank(channel: unknown): VirtualAccountBank | undefined {
  const lower = trimString(channel)?.toLowerCase();
  if (!lower) return undefined;
  const entry = Object.entries(IPAYMU_VA_CHANNELS).find(([, ch]) => ch === lower);
  return entry?.[0] as VirtualAccountBank | undefined;
}

function mapCheckoutPaymentMethod(
  enabledMethods: CreateCheckoutRequest["enabledMethods"],
): string | undefined {
  if (!enabledMethods || enabledMethods.length !== 1) return undefined;
  if (enabledMethods[0] === "qris") return "qris";
  if (enabledMethods[0] === "virtual_account") return "va";
  return undefined;
}

function computeExpiredHours(expiresAt: Date | undefined): number | undefined {
  if (!expiresAt) return undefined;
  return Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / (60 * 60 * 1000)));
}

export class IpaymuAdapter implements GatewayAdapter {
  capabilities(): ProviderCapabilities {
    return IPAYMU_CAPABILITIES;
  }

  private baseUrl(sandbox = false): string {
    return sandbox
      ? "https://sandbox.ipaymu.com/api/v2"
      : "https://my.ipaymu.com/api/v2";
  }

  private async post<T>(
    path: string,
    body: Record<string, unknown>,
    config: IpaymuConfig,
  ): Promise<T> {
    const signature = signIpaymuRequest("POST", body, config.va, config.apiKey);
    const res = await fetchProviderJson<IpaymuApiResponse<T>>(
      "iPaymu",
      `${this.baseUrl(config.sandbox)}${path}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          va: config.va,
          signature,
          timestamp: ipaymuTimestamp(),
        },
        body: JSON.stringify(body),
      },
      (data, statusText) => data.Message ?? data.message ?? statusText,
    );

    if ((res.Status !== undefined && res.Status !== 200) || res.Success === false || !res.Data) {
      throw createProviderError(
        `iPaymu error [${res.Status ?? "unknown"}]: ${sanitizeProviderMessage(res.Message)}`,
        res,
      );
    }

    return res.Data;
  }

  /**
   * Create dynamic QRIS via iPaymu Direct Payment API (`POST /api/v2/payment/direct`).
   */
  async createDynamicQr(
    options: ApiQrCreateOptions,
    config: IpaymuConfig,
  ): Promise<ApiQrResult> {
    const data = await this.post<IpaymuDirectPaymentData>(
      "/payment/direct",
      {
        name: "Customer",
        phone: "081200000000",
        email: options.customerEmail ?? "no-reply@ipaymu.local",
        amount: options.amount,
        notifyUrl: config.notifyUrl,
        referenceId: options.orderId,
        paymentMethod: "qris",
        paymentChannel: "mpm",
        ...(options.description ? { comments: options.description } : {}),
        ...(config.feeDirection ? { feeDirection: config.feeDirection } : {}),
      },
      config,
    );

    const qrisString = trimString(data.QrString) ?? trimString(data.PaymentNo);
    if (!qrisString) {
      throw new Error("iPaymu response tidak mengandung QrString");
    }

    const transactionId = data.TransactionId !== undefined ? String(data.TransactionId) : options.orderId;
    const expiresAt = parseDateValue(data.Expired);
    const qrImageUrl = trimString(data.QrImage);
    const qrImageUrlV2 = trimString(data.QrTemplate);
    const acquirer = trimString(data.Channel);
    const paymentType = trimString(data.Via);

    return {
      qrisString,
      gatewayOrderId: transactionId,
      gatewayTransactionId: transactionId,
      ...(expiresAt ? { expiresAt } : {}),
      ...(qrImageUrl ? { qrImageUrl } : {}),
      ...(qrImageUrlV2 ? { qrImageUrlV2 } : {}),
      ...(acquirer ? { acquirer } : {}),
      ...(paymentType ? { paymentType } : {}),
      raw: data,
    };
  }

  async createPayment(
    request: CreatePaymentRequest,
    config: IpaymuConfig,
  ): Promise<PaymentResult> {
    if (request.method === "qris") {
      const notifyUrl = request.notificationUrl ?? request.callbackUrl ?? config.notifyUrl;
      const data = await this.post<IpaymuDirectPaymentData>(
        "/payment/direct",
        {
          name: request.customerName ?? "Customer",
          phone: request.customerPhone ?? "081200000000",
          email: request.customerEmail ?? "no-reply@ipaymu.local",
          amount: request.amount,
          notifyUrl,
          referenceId: request.orderId,
          paymentMethod: "qris",
          paymentChannel: "mpm",
          ...(request.description ? { comments: request.description } : {}),
          ...(config.feeDirection ? { feeDirection: config.feeDirection } : {}),
        },
        config,
      );

      const qrisString = trimString(data.QrString) ?? trimString(data.PaymentNo);
      if (!qrisString) {
        throw new Error("iPaymu response tidak mengandung QrString");
      }

      const transactionId = data.TransactionId !== undefined ? String(data.TransactionId) : request.orderId;
      const expiresAt = parseDateValue(data.Expired);
      const qrImageUrl = trimString(data.QrImage);
      const qrImageUrlV2 = trimString(data.QrTemplate);
      const acquirer = trimString(data.Channel);

      return {
        provider: "ipaymu",
        method: "qris",
        orderId: request.orderId,
        gatewayOrderId: transactionId,
        gatewayTransactionId: transactionId,
        status: "pending",
        amount: request.amount,
        currency: "IDR",
        qrisString,
        ...(qrImageUrl ? { qrImageUrl } : {}),
        ...(qrImageUrlV2 ? { qrImageUrlV2 } : {}),
        ...(acquirer ? { acquirer } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        raw: data,
      };
    }

    if (request.method === "virtual_account") {
      return this.createVirtualAccountPayment(request, config);
    }

    throw new Error(`iPaymu ${request.method} direct payment is not supported by this adapter.`);
  }

  private async createVirtualAccountPayment(
    request: CreateVirtualAccountPaymentRequest,
    config: IpaymuConfig,
  ): Promise<VirtualAccountPaymentResult> {
    const channel = IPAYMU_VA_CHANNELS[request.bank];
    const notifyUrl = request.notificationUrl ?? request.callbackUrl ?? config.notifyUrl;
    const expired = computeExpiredHours(request.expiresAt);

    const data = await this.post<IpaymuDirectPaymentData>(
      "/payment/direct",
      {
        name: request.customerName ?? "Customer",
        phone: request.customerPhone ?? "081200000000",
        email: request.customerEmail ?? "no-reply@ipaymu.local",
        amount: request.amount,
        notifyUrl,
        referenceId: request.orderId,
        paymentMethod: "va",
        paymentChannel: channel,
        ...(expired !== undefined ? { expired } : {}),
        ...(request.description ? { comments: request.description } : {}),
        ...(config.feeDirection ? { feeDirection: config.feeDirection } : {}),
      },
      config,
    );

    const vaNumber = compactPaymentCode(data.PaymentNo);
    if (!vaNumber) {
      throw new Error("iPaymu response tidak mengandung PaymentNo");
    }

    const transactionId = data.TransactionId !== undefined ? String(data.TransactionId) : request.orderId;
    const expiresAt = parseDateValue(data.Expired);

    return {
      provider: "ipaymu",
      method: "virtual_account",
      orderId: request.orderId,
      gatewayOrderId: transactionId,
      gatewayTransactionId: transactionId,
      status: "pending",
      amount: request.amount,
      currency: "IDR",
      bank: request.bank,
      vaNumber,
      ...(expiresAt ? { expiresAt } : {}),
      raw: data,
    };
  }

  /**
   * Create hosted payment page via iPaymu Redirect Payment API (`POST /api/v2/payment`).
   */
  async createCheckout(
    request: CreateCheckoutRequest,
    config: IpaymuConfig,
  ): Promise<CheckoutResult> {
    const notifyUrl = request.notificationUrl ?? config.notifyUrl;
    const returnUrl = request.returnUrl ?? config.returnUrl;
    const expired = computeExpiredHours(request.expiresAt);
    const paymentMethod = mapCheckoutPaymentMethod(request.enabledMethods);

    const data = await this.post<IpaymuRedirectPaymentData>(
      "/payment",
      {
        product: [request.description ?? `Payment ${request.orderId}`],
        qty: [1],
        price: [request.amount],
        referenceId: request.orderId,
        notifyUrl,
        ...(returnUrl ? { returnUrl } : {}),
        ...(config.cancelUrl ? { cancelUrl: config.cancelUrl } : {}),
        ...(request.customerName ? { buyerName: request.customerName } : {}),
        ...(request.customerEmail ? { buyerEmail: request.customerEmail } : {}),
        ...(request.customerPhone ? { buyerPhone: request.customerPhone } : {}),
        ...(expired !== undefined ? { expired } : {}),
        ...(config.feeDirection ? { feeDirection: config.feeDirection } : {}),
        ...(paymentMethod ? { paymentMethod } : {}),
      },
      config,
    );

    const checkoutUrl = trimString(data.Url);
    if (!checkoutUrl) {
      throw new Error("iPaymu response tidak mengandung Url");
    }

    const sessionId = trimString(data.SessionID) ?? request.orderId;
    return {
      provider: "ipaymu",
      orderId: request.orderId,
      gatewayOrderId: sessionId,
      checkoutUrl,
      token: sessionId,
      raw: data,
    };
  }

  /**
   * Check transaction status via `POST /api/v2/transaction`.
   * Pass the `gatewayOrderId` (iPaymu `TransactionId`) returned by payment creation.
   */
  async checkPaymentStatus(
    transactionId: string,
    config: IpaymuConfig,
  ): Promise<PaymentStatusResult> {
    const data = await this.post<IpaymuTransactionData>(
      "/transaction",
      {
        transactionId,
        account: config.va,
      },
      config,
    );

    const status = mapIpaymuStatus(data.Status, data.StatusDesc, data.PaidStatus);
    const amount = parseAmount(data.Amount);
    const paidAt = status === "paid" ? parseDateValue(data.SuccessDate) : undefined;
    const bank = normalizeIpaymuVaBank(data.PaymentChannel);
    const isQris = data.Type === 23 || data.Type === 27
      || String(data.TypeDesc ?? "").toLowerCase().includes("qris")
      || String(data.PaymentChannel ?? "").toLowerCase() === "mpm";
    const vaNumber = bank ? compactPaymentCode(data.PaymentCode) : undefined;

    return {
      provider: "ipaymu",
      orderId: String(data.ReferenceId || data.TransactionId || transactionId),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(data.TransactionId !== undefined ? { gatewayTransactionId: String(data.TransactionId) } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : isQris
          ? { method: "qris" as const }
          : {}),
      ...(vaNumber ? { vaNumber } : {}),
      raw: data,
    };
  }

  /**
   * Verify iPaymu callback signature.
   * Per official iPaymu v2 docs: remove `signature`, sort top-level keys ascending,
   * JSON.stringify, then HMAC-SHA256 using merchant VA (`config.va`) as secret key.
   */
  verifyWebhook(
    payload: Record<string, unknown>,
    config: Pick<IpaymuConfig, "va">,
    headers: Record<string, string | string[] | undefined> = {},
  ): boolean {
    if (!config.va) return false;

    const provided = trimString(payload.signature) ?? trimString(getHeader(headers, "x-signature"));
    if (!provided) return false;

    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(payload).sort()) {
      if (key === "signature") continue;
      sorted[key] = payload[key];
    }

    const expected = createHmac("sha256", config.va)
      .update(JSON.stringify(sorted))
      .digest("hex");

    return constantTimeEqual(provided.toLowerCase(), expected);
  }

  parseWebhook(
    payload: unknown,
    config: IpaymuConfig,
    headers?: Record<string, string | string[] | undefined>,
    options: WebhookParseOptions = {},
  ): WebhookResult {
    if (payload === null || typeof payload !== "object") {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("iPaymu webhook payload must be an object");
    }

    const raw = payload as Record<string, unknown>;
    const valid = this.verifyWebhook(raw, config, headers);
    if (!valid) {
      if (options.throwOnInvalid === false) return invalidWebhookResult(payload);
      throw new Error("iPaymu webhook verification failed");
    }

    const status = mapIpaymuStatus(raw.status_code ?? raw.transaction_status_code, raw.status);
    const amount = parseAmount(raw.amount ?? raw.total ?? raw.sub_total);
    const paidAt = status === "paid" ? parseDateValue(raw.paid_at) : undefined;
    const via = trimString(raw.via)?.toLowerCase();
    const bank = via === "va" ? normalizeIpaymuVaBank(raw.channel) : undefined;
    const isQris = via === "qris";
    const vaNumber = bank ? compactPaymentCode(raw.payment_no ?? raw.va) : undefined;

    const providerMeta: Record<string, unknown> = {};
    if (raw.sid !== undefined) providerMeta.sid = String(raw.sid);
    if (via) providerMeta.via = via;
    if (typeof raw.channel === "string") providerMeta.channel = raw.channel;
    if (typeof raw.settlement_status === "string") providerMeta.settlementStatus = raw.settlement_status;
    if (raw.fee !== undefined) providerMeta.fee = parseAmount(raw.fee);

    return {
      valid: true,
      provider: "ipaymu",
      orderId: String(raw.reference_id ?? raw.trx_id ?? ""),
      status,
      ...(amount !== undefined ? { amount } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(raw.trx_id !== undefined ? { gatewayTransactionId: String(raw.trx_id) } : {}),
      ...(bank
        ? { method: "virtual_account" as const, bank }
        : isQris
          ? { method: "qris" as const }
          : {}),
      ...(vaNumber ? { vaNumber } : {}),
      ...(Object.keys(providerMeta).length > 0 ? { providerMeta } : {}),
      raw: payload,
    };
  }

  async pollPaymentStatus(
    transactionId: string,
    config: IpaymuConfig,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    return pollUntilSettled(() => this.checkPaymentStatus(transactionId, config), options);
  }
}

export const ipaymuAdapter = new IpaymuAdapter();
