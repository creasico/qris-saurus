import type { DynamicOptions, PaymentStatusCode, PaymentStatusResult } from "../../core/types";

export interface MidtransConfig {
  serverKey: string;
  /** Gunakan sandbox endpoint. Default: false */
  sandbox?: boolean;
}

export interface MidtransNotificationOptions {
  /** Override webhook URL untuk transaksi ini. */
  overrideNotificationUrl?: string;
  /** Tambahkan webhook URL tambahan untuk transaksi ini. */
  appendNotificationUrls?: string[];
}

export interface XenditConfig {
  secretKey: string;
  /** Callback verification token from Xendit dashboard. If omitted, webhook verification will return valid: false. */
  callbackToken?: string;
}

export interface DokuConfig {
  /** DOKU Client ID / X-PARTNER-ID. */
  clientId: string;
  /** DOKU Secret Key used for SNAP symmetric signatures. */
  clientSecret: string;
  /** Merchant private key used to sign B2B token requests. */
  privateKey: string;
  /** DOKU merchant ID / mall ID for QRIS. */
  merchantId: string;
  /** QRIS terminal ID registered in DOKU. */
  terminalId: string;
  /** DOKU Virtual Account partner service ID / company code (BIN), left-padded by the adapter. */
  virtualAccountPartnerServiceId?: string;
  /** Enable reusable DOKU VA payment code. Default follows DOKU behavior (false). */
  virtualAccountReusableStatus?: boolean;
  /** Gunakan sandbox endpoint. Default: false */
  sandbox?: boolean;
  /** SNAP channel ID for QRIS. Default: H2H */
  channelId?: string;
  /** QRIS status service code. Default: 47 */
  serviceCode?: string;
  /** Optional QRIS expiry time in ISO 8601 format. */
  validityPeriod?: string;
  /** Additional QRIS metadata, e.g. postalCode and feeType. */
  additionalInfo?: Record<string, unknown>;
  /** Merchant webhook path used to verify DOKU notifications, e.g. /webhooks/doku. */
  webhookPath?: string;
  /** Maximum allowed DOKU webhook timestamp skew in ms. Default: 5 minutes. */
  webhookMaxTimestampSkewMs?: number;
}

export interface DuitkuConfig {
  merchantCode: string;
  /** Duitku API key. Kept as merchantKey for backwards compatibility. */
  merchantKey: string;
  /** Gunakan sandbox endpoint. Default: false */
  sandbox?: boolean;
  /** URL redirect setelah pembayaran. Wajib untuk Duitku createInvoice. */
  returnUrl: string;
  /** URL callback notifikasi pembayaran dari Duitku. Wajib untuk Duitku createInvoice. */
  callbackUrl: string;
  /** Duitku QRIS payment method code. Common values: SP, NQ, GQ, SQ. Default: SP */
  paymentMethod?: string;
  customerVaName?: string;
  phoneNumber?: string;
  expiryPeriod?: number;
  additionalParam?: string;
  merchantUserInfo?: string;
}

export interface DoitConfig {
  /** doit.id API key (`pb_test_...` for sandbox, `pb_live_...` for live). */
  apiKey: string;
  /** Webhook signing secret from doit.id portal (Developer menu). */
  webhookSecret?: string;
  /** Maximum allowed `PayBridge-Signature` timestamp skew in ms. Default: 5 minutes. */
  webhookMaxTimestampSkewMs?: number;
  /** Optional default return URL shown on doit.id hosted checkout page. */
  returnUrl?: string;
  /** Optional base URL override. Default: https://pay.doit.id */
  baseUrl?: string;
}

export interface TripayConfig {
  /** TriPay merchant API key (Bearer token). */
  apiKey: string;
  /** TriPay merchant private key used for HMAC-SHA256 request and callback signatures. */
  privateKey: string;
  /** TriPay merchant code, e.g. T0001. */
  merchantCode: string;
  /** Gunakan sandbox endpoint (`https://tripay.co.id/api-sandbox`). Default: false */
  sandbox?: boolean;
  /** TriPay QRIS channel code. Default: `QRIS` */
  qrisChannel?: "QRIS" | "QRISC" | "QRIS2" | "QRIS_SHOPEEPAY";
  /** Optional default callback URL for payment notifications. */
  callbackUrl?: string;
  /** Optional default redirect URL after payment. */
  returnUrl?: string;
}

export interface IpaymuConfig {
  /** iPaymu merchant Virtual Account number (also used as callback HMAC secret). */
  va: string;
  /** iPaymu API key used for outbound request signatures. */
  apiKey: string;
  /** Webhook callback URL (`notifyUrl`), required for payment creation. */
  notifyUrl: string;
  /** Optional default return URL for hosted checkout (`POST /api/v2/payment`). */
  returnUrl?: string;
  /** Optional default cancel URL for hosted checkout. */
  cancelUrl?: string;
  /** Gunakan sandbox endpoint (`https://sandbox.ipaymu.com/api/v2`). Default: false */
  sandbox?: boolean;
  /** Custom fee bearer (`MERCHANT` or `BUYER`). */
  feeDirection?: "MERCHANT" | "BUYER";
}

export interface DurianpayConfig {
  /** Durianpay API key (`dp_test_...` for sandbox, `dp_live_...` for live). */
  apiKey: string;
  /** Optional base URL for Durianpay Payment Links. Default: https://links.durianpay.id/payment */
  paymentLinkBaseUrl?: string;
}

export interface PivotConfig {
  /** Pivot merchant/client ID sent in `X-MERCHANT-ID`. */
  merchantId: string;
  /** Pivot merchant/client secret sent in `X-MERCHANT-SECRET`. */
  merchantSecret: string;
  /** Callback API key sent by Pivot in the `X-API-Key` webhook header. */
  callbackApiKey?: string;
  /** Gunakan sandbox endpoint (`https://api-stg.pivot-payment.com`). Default: false */
  sandbox?: boolean;
  /** Default redirect URL used for Pivot payment sessions. */
  returnUrl?: string;
  /** Optional statement descriptor (max 20 characters). */
  statementDescriptor?: string;
}

export interface PaperConfig {
  /** Paper.id Open API `client_id` header. */
  clientId: string;
  /** Paper.id Open API `client_secret` header. */
  clientSecret: string;
  /** Gunakan staging endpoint (`https://open-api.stag-v2.paper.id`). Default: false */
  sandbox?: boolean;
  /** Default Paper.id customer/partner ID when not provided in request metadata. */
  defaultCustomerId?: string;
  /** Default customer phone number when not provided in checkout request. */
  defaultCustomerPhone?: string;
  /**
   * Optional shared token to authenticate webhook requests (e.g. via a reverse proxy header).
   * Paper.id Open API does not natively sign webhook payloads; if omitted, `parseWebhook()`
   * returns `valid: false` so callers reconcile via `checkPaymentStatus()`.
   */
  callbackToken?: string;
  /** Header name carrying `callbackToken`. Default: `x-callback-token` */
  callbackTokenHeader?: string;
}

export type PaymentMethod = "qris" | "virtual_account" | "ewallet" | "payment_link";

export type VirtualAccountBank =
  | "bca"
  | "bni"
  | "bri"
  | "mandiri"
  | "permata"
  | "cimb";

export type EwalletChannel = "gopay" | "shopeepay" | "ovo" | "dana" | "linkaja";

export interface ProviderCapabilities {
  qris?: boolean;
  virtualAccount?: {
    banks: VirtualAccountBank[];
  };
  ewallet?: {
    channels: EwalletChannel[];
  };
  paymentLink?: boolean;
  hostedCheckout?: boolean;
}

interface BasePaymentRequest {
  orderId: string;
  amount: number;
  currency?: "IDR";
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  description?: string;
  expiresAt?: Date;
  metadata?: Record<string, unknown>;
  /** Override webhook notification URL for this transaction if the provider supports it. */
  notificationUrl?: string;
  /** Redirect URL after payment if the provider supports it. */
  returnUrl?: string;
  /** Callback URL used by app-switching e-wallet flows if the provider supports it. */
  callbackUrl?: string;
}

export interface CreateQrisPaymentRequest extends BasePaymentRequest {
  method: "qris";
}

export interface CreateVirtualAccountPaymentRequest extends BasePaymentRequest {
  method: "virtual_account";
  bank: VirtualAccountBank;
  /** Optional custom virtual account number for providers that support it. */
  vaNumber?: string;
}

export interface CreateEwalletPaymentRequest extends BasePaymentRequest {
  method: "ewallet";
  channel: EwalletChannel;
}

export interface CreatePaymentLinkRequest extends BasePaymentRequest {
  method: "payment_link";
  enabledMethods?: PaymentMethod[];
}

export type CreatePaymentRequest =
  | CreateQrisPaymentRequest
  | CreateVirtualAccountPaymentRequest
  | CreateEwalletPaymentRequest
  | CreatePaymentLinkRequest;

export interface BasePaymentResult {
  provider: string;
  method: PaymentMethod;
  orderId: string;
  gatewayOrderId: string;
  gatewayTransactionId?: string;
  status: PaymentStatusCode;
  amount: number;
  currency: "IDR";
  expiresAt?: Date;
  paymentUrl?: string;
  raw: unknown;
}

export interface QrisPaymentResult extends BasePaymentResult {
  method: "qris";
  qrisString?: string;
  qrImageUrl?: string;
  qrImageUrlV2?: string;
  acquirer?: string;
}

export interface VirtualAccountPaymentResult extends BasePaymentResult {
  method: "virtual_account";
  bank: VirtualAccountBank;
  vaNumber: string;
  billKey?: string;
  billerCode?: string;
}

export interface EwalletPaymentResult extends BasePaymentResult {
  method: "ewallet";
  channel: EwalletChannel;
  deeplinkUrl?: string;
  qrString?: string;
  qrImageUrl?: string;
}

export interface PaymentLinkResult extends BasePaymentResult {
  method: "payment_link";
  paymentUrl: string;
}

export type PaymentResult =
  | QrisPaymentResult
  | VirtualAccountPaymentResult
  | EwalletPaymentResult
  | PaymentLinkResult;

export interface CreateCheckoutRequest {
  orderId: string;
  amount: number;
  currency?: "IDR";
  enabledMethods?: PaymentMethod[];
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  description?: string;
  expiresAt?: Date;
  metadata?: Record<string, unknown>;
  notificationUrl?: string;
  returnUrl?: string;
}

export interface CheckoutResult {
  provider: string;
  orderId: string;
  gatewayOrderId: string;
  checkoutUrl: string;
  token?: string;
  expiresAt?: Date;
  raw: unknown;
}

export interface ApiQrCreateOptions extends DynamicOptions {
  /** Order ID unik per transaksi — wajib untuk gateway API */
  orderId: string;
  description?: string;
  customerEmail?: string;
  /**
   * Catatan: field dari DynamicOptions seperti `tipType`, `tipValue`,
   * `merchantRef`, dan `terminalLabel` tidak digunakan oleh gateway adapter.
   * Field-field tersebut hanya berlaku untuk transformasi lokal via `staticToDynamic()`.
   */
}

export interface ApiQrResult {
  qrisString: string;
  /** ID order di sisi gateway, digunakan untuk cek status */
  gatewayOrderId: string;
  expiresAt?: Date;
  /** URL PNG QR bila disediakan gateway. */
  qrImageUrl?: string;
  /** URL PNG QR alternatif, misalnya versi ASPI/bordered. */
  qrImageUrlV2?: string;
  /** ID transaksi di sisi gateway. */
  gatewayTransactionId?: string;
  /** Nama acquirer/provider dari gateway. */
  acquirer?: string;
  /** Payment type mentah dari gateway. */
  paymentType?: string;
  raw: unknown;
}

export type WebhookRawBody = string | Buffer | Uint8Array;

export interface WebhookParseOptions {
  /** Raw request body used for signature verification. Recommended for DOKU SNAP webhooks. */
  rawBody?: WebhookRawBody;
  /** Throw when verification fails. Default: true for strict adapters. */
  throwOnInvalid?: boolean;
  /** Override current time for timestamp-skew validation, mainly for tests. */
  now?: Date;
  /** Override provider/default timestamp-skew validation window in ms. */
  maxTimestampSkewMs?: number;
}

export interface MidtransAction {
  name?: string;
  method?: string;
  url?: string;
}

export interface MidtransVaNumber {
  bank?: string;
  va_number?: string;
}

export interface MidtransChargeResponse {
  status_code?: string;
  status_message?: string;
  transaction_id?: string;
  order_id?: string;
  merchant_id?: string;
  gross_amount?: string;
  currency?: string;
  payment_type?: string;
  transaction_time?: string;
  transaction_status?: string;
  fraud_status?: string;
  acquirer?: string;
  qr_string?: string;
  expiry_time?: string;
  actions?: MidtransAction[];
  va_numbers?: MidtransVaNumber[];
  permata_va_number?: string;
  bill_key?: string;
  biller_code?: string;
  [key: string]: unknown;
}

export interface MidtransWebhookPayload {
  order_id?: string;
  status_code?: string;
  gross_amount?: string;
  transaction_status?: string;
  transaction_id?: string;
  signature_key?: string;
  fraud_status?: string;
  settlement_time?: string;
  payment_type?: string;
  issuer?: string;
  acquirer?: string;
  [key: string]: unknown;
}

export interface MidtransWebhookParseResult extends PaymentStatusResult {
  valid: boolean;
  raw: MidtransWebhookPayload;
  fraudStatus?: string;
  transactionId?: string;
  paymentType?: string;
  acquirer?: string;
}

/**
 * Unified webhook result returned by all adapters' `parseWebhook()` method.
 * Provider-specific details are available via `providerMeta`.
 */
export interface WebhookResult extends PaymentStatusResult {
  /** Whether the webhook signature/token is valid. */
  valid: boolean;
  /** Provider-specific extras (e.g. fraudStatus, transactionId, acquirer). */
  providerMeta?: Record<string, unknown>;
}

export interface RefundOptions {
  /** Unik ID untuk permintaan refund ini */
  refundKey?: string;
  /** Jumlah yang akan direfund. Default: seluruh jumlah transaksi. */
  amount?: number;
  /** Alasan refund */
  reason?: string;
}
