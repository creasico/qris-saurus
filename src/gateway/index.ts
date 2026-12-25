import type { PaymentStatusResult } from "../core/types";
import { DoitAdapter } from "../providers/adapters/doit";
import { DokuAdapter } from "../providers/adapters/doku";
import { DuitkuAdapter } from "../providers/adapters/duitku";
import { DurianpayAdapter } from "../providers/adapters/durianpay";
import { IpaymuAdapter } from "../providers/adapters/ipaymu";
import { MidtransAdapter } from "../providers/adapters/midtrans";
import { PaperAdapter } from "../providers/adapters/paper";
import { PivotAdapter } from "../providers/adapters/pivot";
import type { PollOptions } from "../providers/adapters/poller";
import { TripayAdapter } from "../providers/adapters/tripay";
import type {
  ApiQrCreateOptions,
  CheckoutResult,
  CreateCheckoutRequest,
  CreateEwalletPaymentRequest,
  CreatePaymentRequest,
  CreateQrisPaymentRequest,
  CreateVirtualAccountPaymentRequest,
  DoitConfig,
  DurianpayConfig,
  EwalletPaymentResult,
  MidtransConfig,
  MidtransNotificationOptions,
  PaymentResult,
  PivotConfig,
  QrisPaymentResult,
  ProviderCapabilities,
  VirtualAccountPaymentResult,
  RefundOptions,
  WebhookParseOptions,
  WebhookResult,
} from "../providers/adapters/types";
import { XenditAdapter } from "../providers/adapters/xendit";
import type { GatewayAdapter } from "../providers/adapters/adapter";
import { staticToDynamic } from "../transform/static-to-dynamic";
import { ConfigurationError, ProviderCapabilityError } from "./errors";
import type {
  ChargeOptions,
  GatewayChargeResult,
  GatewayConfig,
  GatewayDynamicOptions,
  GatewayStatusResult,
} from "./types";

/** Built-in adapter factory for known providers. */
const BUILTIN_ADAPTERS: Record<string, () => GatewayAdapter> = {
  midtrans: () => new MidtransAdapter(),
  xendit: () => new XenditAdapter(),
  duitku: () => new DuitkuAdapter(),
  doku: () => new DokuAdapter(),
  doit: () => new DoitAdapter(),
  tripay: () => new TripayAdapter(),
  ipaymu: () => new IpaymuAdapter(),
  durianpay: () => new DurianpayAdapter(),
  pivot: () => new PivotAdapter(),
  paper: () => new PaperAdapter(),
};

function createAdapter(provider: string, customAdapters: Map<string, () => GatewayAdapter>): GatewayAdapter {
  const factory = BUILTIN_ADAPTERS[provider] ?? customAdapters.get(provider);
  if (!factory) {
    throw new ConfigurationError(
      `Unknown provider: "${provider}". Register it first with Gateway.registerProvider().`,
    );
  }
  return factory();
}

function resolveConfig(config: GatewayConfig, customAdapters: Map<string, () => GatewayAdapter>): GatewayConfig {
  const env = typeof process !== "undefined" ? process.env : {};

  if (config.provider === "midtrans") {
    const key = config.serverKey || env.MIDTRANS_SERVER_KEY;
    if (!key) {
      throw new ConfigurationError(
        "Midtrans serverKey is required. Pass it in config or set MIDTRANS_SERVER_KEY env var.",
      );
    }
    const sandbox = config.sandbox ?? env.MIDTRANS_SANDBOX === "true";
    return { ...config, serverKey: key, sandbox };
  }

  if (config.provider === "xendit") {
    const key = config.secretKey || env.XENDIT_SECRET_KEY;
    if (!key) {
      throw new ConfigurationError(
        "Xendit secretKey is required. Pass it in config or set XENDIT_SECRET_KEY env var.",
      );
    }
    return { ...config, secretKey: key };
  }

  if (config.provider === "duitku") {
    const code = config.merchantCode || env.DUITKU_MERCHANT_CODE;
    const key = config.merchantKey || env.DUITKU_MERCHANT_KEY;
    if (!code || !key) {
      throw new ConfigurationError(
        "Duitku merchantCode and merchantKey are required. Pass them in config or set DUITKU_MERCHANT_CODE and DUITKU_MERCHANT_KEY env vars.",
      );
    }
    if (!config.returnUrl || !config.callbackUrl) {
      throw new ConfigurationError(
        "Duitku returnUrl and callbackUrl are required at configure() time.",
      );
    }
    const sandbox = config.sandbox ?? env.DUITKU_SANDBOX === "true";
    return { ...config, merchantCode: code, merchantKey: key, sandbox };
  }

  if (config.provider === "doku") {
    const clientId = config.clientId || env.DOKU_CLIENT_ID;
    const clientSecret = config.clientSecret || env.DOKU_CLIENT_SECRET;
    const privateKey = config.privateKey || env.DOKU_PRIVATE_KEY;
    const merchantId = config.merchantId || env.DOKU_MERCHANT_ID;
    const terminalId = config.terminalId || env.DOKU_TERMINAL_ID;
    if (!clientId || !clientSecret || !privateKey || !merchantId || !terminalId) {
      throw new ConfigurationError(
        "DOKU clientId, clientSecret, privateKey, merchantId, and terminalId are required. Pass them in config or set DOKU_CLIENT_ID, DOKU_CLIENT_SECRET, DOKU_PRIVATE_KEY, DOKU_MERCHANT_ID, and DOKU_TERMINAL_ID env vars.",
      );
    }
    const sandbox = config.sandbox ?? env.DOKU_SANDBOX === "true";
    const virtualAccountPartnerServiceId = config.virtualAccountPartnerServiceId
      || env.DOKU_VA_PARTNER_SERVICE_ID
      || env.DOKU_VIRTUAL_ACCOUNT_PARTNER_SERVICE_ID;
    return {
      ...config,
      clientId,
      clientSecret,
      privateKey,
      merchantId,
      terminalId,
      sandbox,
      ...(virtualAccountPartnerServiceId ? { virtualAccountPartnerServiceId } : {}),
    };
  }

  if (config.provider === "doit") {
    const apiKey = config.apiKey || env.DOIT_API_KEY;
    if (!apiKey) {
      throw new ConfigurationError(
        "doit.id apiKey is required. Pass it in config or set DOIT_API_KEY env var.",
      );
    }
    const webhookSecret = config.webhookSecret || env.DOIT_WEBHOOK_SECRET;
    const returnUrl = config.returnUrl || env.DOIT_RETURN_URL;
    return {
      ...config,
      apiKey,
      ...(webhookSecret ? { webhookSecret } : {}),
      ...(returnUrl ? { returnUrl } : {}),
    };
  }

  if (config.provider === "tripay") {
    const apiKey = config.apiKey || env.TRIPAY_API_KEY;
    const privateKey = config.privateKey || env.TRIPAY_PRIVATE_KEY;
    const merchantCode = config.merchantCode || env.TRIPAY_MERCHANT_CODE;
    if (!apiKey || !privateKey || !merchantCode) {
      throw new ConfigurationError(
        "TriPay apiKey, privateKey, and merchantCode are required. Pass them in config or set TRIPAY_API_KEY, TRIPAY_PRIVATE_KEY, and TRIPAY_MERCHANT_CODE env vars.",
      );
    }
    const sandbox = config.sandbox ?? env.TRIPAY_SANDBOX === "true";
    const callbackUrl = config.callbackUrl || env.TRIPAY_CALLBACK_URL;
    const returnUrl = config.returnUrl || env.TRIPAY_RETURN_URL;
    return {
      ...config,
      apiKey,
      privateKey,
      merchantCode,
      sandbox,
      ...(callbackUrl ? { callbackUrl } : {}),
      ...(returnUrl ? { returnUrl } : {}),
    };
  }

  if (config.provider === "ipaymu") {
    const va = config.va || env.IPAYMU_VA;
    const apiKey = config.apiKey || env.IPAYMU_API_KEY;
    const notifyUrl = config.notifyUrl || env.IPAYMU_NOTIFY_URL;
    if (!va || !apiKey) {
      throw new ConfigurationError(
        "iPaymu va and apiKey are required. Pass them in config or set IPAYMU_VA and IPAYMU_API_KEY env vars.",
      );
    }
    if (!notifyUrl) {
      throw new ConfigurationError(
        "iPaymu notifyUrl is required. Pass it in config or set IPAYMU_NOTIFY_URL env var.",
      );
    }
    const sandbox = config.sandbox ?? env.IPAYMU_SANDBOX === "true";
    const returnUrl = config.returnUrl || env.IPAYMU_RETURN_URL;
    const cancelUrl = config.cancelUrl || env.IPAYMU_CANCEL_URL;
    return {
      ...config,
      va,
      apiKey,
      notifyUrl,
      sandbox,
      ...(returnUrl ? { returnUrl } : {}),
      ...(cancelUrl ? { cancelUrl } : {}),
    };
  }

  if (config.provider === "durianpay") {
    const apiKey = config.apiKey || env.DURIANPAY_API_KEY;
    if (!apiKey) {
      throw new ConfigurationError(
        "Durianpay apiKey is required. Pass it in config or set DURIANPAY_API_KEY env var.",
      );
    }
    return { ...config, apiKey };
  }

  if (config.provider === "pivot") {
    const merchantId = config.merchantId || env.PIVOT_MERCHANT_ID;
    const merchantSecret = config.merchantSecret || env.PIVOT_MERCHANT_SECRET;
    if (!merchantId || !merchantSecret) {
      throw new ConfigurationError(
        "Pivot merchantId and merchantSecret are required. Pass them in config or set PIVOT_MERCHANT_ID and PIVOT_MERCHANT_SECRET env vars.",
      );
    }
    const sandbox = config.sandbox ?? env.PIVOT_SANDBOX === "true";
    const callbackApiKey = config.callbackApiKey || env.PIVOT_CALLBACK_API_KEY;
    const returnUrl = config.returnUrl || env.PIVOT_RETURN_URL;
    return {
      ...config,
      merchantId,
      merchantSecret,
      sandbox,
      ...(callbackApiKey ? { callbackApiKey } : {}),
      ...(returnUrl ? { returnUrl } : {}),
    };
  }

  if (config.provider === "paper") {
    const clientId = config.clientId || env.PAPER_CLIENT_ID;
    const clientSecret = config.clientSecret || env.PAPER_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ConfigurationError(
        "Paper.id clientId and clientSecret are required. Pass them in config or set PAPER_CLIENT_ID and PAPER_CLIENT_SECRET env vars.",
      );
    }
    const sandbox = config.sandbox ?? env.PAPER_SANDBOX === "true";
    const callbackToken = config.callbackToken || env.PAPER_CALLBACK_TOKEN;
    const defaultCustomerId = config.defaultCustomerId || env.PAPER_CUSTOMER_ID;
    const defaultCustomerPhone = config.defaultCustomerPhone || env.PAPER_CUSTOMER_PHONE;
    return {
      ...config,
      clientId,
      clientSecret,
      sandbox,
      ...(callbackToken ? { callbackToken } : {}),
      ...(defaultCustomerId ? { defaultCustomerId } : {}),
      ...(defaultCustomerPhone ? { defaultCustomerPhone } : {}),
    };
  }

  if (customAdapters.has((config as any).provider)) {
    return config;
  }

  throw new ConfigurationError(`Unknown provider: ${(config as GatewayConfig).provider}`);
}

class Gateway {
  /** Custom adapters registered via Gateway.registerProvider(). */
  private static _customAdapters = new Map<string, () => GatewayAdapter>();

  private _provider: string | null = null;
  private _config: unknown = null;
  private _adapter: GatewayAdapter | null = null;

  /**
   * Register a custom provider adapter so it can be used with `configure()`.
   *
   * @example
   *   Gateway.registerProvider("finpay", () => new FinpayAdapter());
   *   gateway.configure({ provider: "finpay" as any, apiKey: "..." });
   */
  static registerProvider(name: string, factory: () => GatewayAdapter): void {
    if (BUILTIN_ADAPTERS[name]) {
      throw new ConfigurationError(
        `Cannot override built-in provider "${name}". Choose a different name.`,
      );
    }
    Gateway._customAdapters.set(name, factory);
  }

  /**
   * Remove a previously registered custom provider.
   */
  static unregisterProvider(name: string): boolean {
    return Gateway._customAdapters.delete(name);
  }

  configure(config: GatewayConfig): void {
    if (this._provider !== null) {
      throw new ConfigurationError(
        "Gateway is already configured. Call gateway.reset() before re-configuring.",
      );
    }

    this._config = resolveConfig(config, Gateway._customAdapters);
    this._provider = config.provider;
    this._adapter = createAdapter(config.provider, Gateway._customAdapters);
  }

  /**
   * Configure the gateway with a custom adapter instance directly.
   * Bypasses the built-in factory and config resolver — you own the adapter lifecycle.
   *
   * @param provider  A label for this provider (used in error messages).
   * @param adapter   An object implementing the GatewayAdapter interface.
   * @param config    Provider-specific config — passed through to adapter methods as-is.
   *
   * @example
   *   gateway.useAdapter("finpay", new FinpayAdapter(), { apiKey: "..." });
   *   const result = await gateway.charge("INV-001", 50000);
   */
  useAdapter(provider: string, adapter: GatewayAdapter, config: unknown = {}): void {
    if (this._provider !== null) {
      throw new ConfigurationError(
        "Gateway is already configured. Call gateway.reset() before re-configuring.",
      );
    }

    this._provider = provider;
    this._adapter = adapter;
    this._config = config;
  }

  reset(): void {
    this._provider = null;
    this._config = null;
    this._adapter = null;
  }

  private createAdapter(provider: string): GatewayAdapter {
    const factory = BUILTIN_ADAPTERS[provider] ?? Gateway._customAdapters.get(provider);
    if (!factory) {
      throw new ConfigurationError(
        `Unknown provider: "${provider}". Register it first with Gateway.registerProvider().`,
      );
    }
    return factory();
  }

  private assertConfigured(): { provider: string; config: unknown; adapter: GatewayAdapter } {
    if (this._provider == null || this._config == null || this._adapter == null) {
      throw new ConfigurationError("Gateway is not configured. Call gateway.configure() first.");
    }
    return {
      provider: this._provider,
      config: this._config,
      adapter: this._adapter,
    };
  }

  private buildChargeConfig(config: unknown, options: ChargeOptions): unknown {
    const cfg = config as Record<string, unknown>;
    if (this._provider === "duitku") {
      return {
        ...cfg,
        ...(options.returnUrl ? { returnUrl: options.returnUrl } : {}),
        ...(options.callbackUrl ? { callbackUrl: options.callbackUrl } : {}),
      };
    }
    if (this._provider === "tripay") {
      const callbackUrl = options.notificationUrl ?? options.callbackUrl;
      return {
        ...cfg,
        ...(options.returnUrl ? { returnUrl: options.returnUrl } : {}),
        ...(callbackUrl ? { callbackUrl } : {}),
      };
    }
    if (this._provider === "ipaymu") {
      const notifyUrl = options.notificationUrl ?? options.callbackUrl;
      return {
        ...cfg,
        ...(options.returnUrl ? { returnUrl: options.returnUrl } : {}),
        ...(notifyUrl ? { notifyUrl } : {}),
      };
    }
    if (this._provider === "doit" || this._provider === "pivot") {
      return {
        ...cfg,
        ...(options.returnUrl ? { returnUrl: options.returnUrl } : {}),
      };
    }
    return config;
  }

  private buildNotificationExtra(
    _config: unknown,
    options: ChargeOptions,
  ): MidtransNotificationOptions | undefined {
    if (this._provider === "midtrans" && options.notificationUrl) {
      return { overrideNotificationUrl: options.notificationUrl };
    }
    return undefined;
  }

  capabilities(): ProviderCapabilities {
    const { adapter } = this.assertConfigured();
    return adapter.capabilities?.() ?? { qris: true };
  }

  async charge(
    orderId: string,
    amount: number,
    options: ChargeOptions = {},
  ): Promise<GatewayChargeResult> {
    const { config, adapter } = this.assertConfigured();

    const qrOptions: ApiQrCreateOptions = {
      orderId,
      amount,
      ...(options.description ? { description: options.description } : {}),
      ...(options.customerEmail ? { customerEmail: options.customerEmail } : {}),
    };

    const mergedConfig = this.buildChargeConfig(config, options);
    const extra = this.buildNotificationExtra(config, options);

    return adapter.createDynamicQr(qrOptions, mergedConfig, extra);
  }

  async createPayment(request: CreatePaymentRequest): Promise<PaymentResult> {
    const { provider, config, adapter } = this.assertConfigured();
    if (!request.orderId.trim()) {
      throw new ProviderCapabilityError("Payment orderId is required.");
    }
    if (request.currency !== undefined && request.currency !== "IDR") {
      throw new ProviderCapabilityError("Only IDR payments are currently supported.");
    }
    if (!Number.isFinite(request.amount) || request.amount <= 0) {
      throw new ProviderCapabilityError("Payment amount must be a positive finite number.");
    }

    const mergedConfig = this.buildChargeConfig(config, {
      ...(request.description ? { description: request.description } : {}),
      ...(request.customerEmail ? { customerEmail: request.customerEmail } : {}),
      ...(request.notificationUrl ? { notificationUrl: request.notificationUrl } : {}),
      ...(request.returnUrl ? { returnUrl: request.returnUrl } : {}),
      ...(request.callbackUrl ? { callbackUrl: request.callbackUrl } : {}),
    });
    const extra = this.buildNotificationExtra(config, {
      ...(request.notificationUrl ? { notificationUrl: request.notificationUrl } : {}),
    });

    if (adapter.createPayment) {
      const capabilities = this.capabilities();
      if (request.method === "qris" && capabilities.qris !== true) {
        throw new ProviderCapabilityError(`Provider "${provider}" does not support QRIS payments.`);
      }
      if (
        request.method === "virtual_account"
        && !capabilities.virtualAccount?.banks.includes(request.bank)
      ) {
        throw new ProviderCapabilityError(
          `Provider "${provider}" does not support ${request.bank.toUpperCase()} virtual accounts.`,
        );
      }
      if (
        request.method === "ewallet"
        && !capabilities.ewallet?.channels.includes(request.channel)
      ) {
        throw new ProviderCapabilityError(
          `Provider "${provider}" does not support ${request.channel} e-wallet payments.`,
        );
      }
      if (request.method === "payment_link" && capabilities.paymentLink !== true) {
        throw new ProviderCapabilityError(
          `Provider "${provider}" does not support payment_link payments through createPayment().`,
        );
      }
      return adapter.createPayment(request, mergedConfig, extra);
    }

    if (request.method !== "qris") {
      throw new ProviderCapabilityError(
        `Provider "${provider}" does not support ${request.method} payments through createPayment().`,
      );
    }

    const qr = await adapter.createDynamicQr(
      {
        orderId: request.orderId,
        amount: request.amount,
        ...(request.description ? { description: request.description } : {}),
        ...(request.customerEmail ? { customerEmail: request.customerEmail } : {}),
      },
      mergedConfig,
      extra,
    );

    return {
      provider,
      method: "qris",
      orderId: request.orderId,
      gatewayOrderId: qr.gatewayOrderId,
      status: "pending",
      amount: request.amount,
      currency: "IDR",
      ...(qr.expiresAt ? { expiresAt: qr.expiresAt } : {}),
      ...(qr.qrisString ? { qrisString: qr.qrisString } : {}),
      ...(qr.qrImageUrl ? { qrImageUrl: qr.qrImageUrl } : {}),
      ...(qr.qrImageUrlV2 ? { qrImageUrlV2: qr.qrImageUrlV2 } : {}),
      ...(qr.gatewayTransactionId ? { gatewayTransactionId: qr.gatewayTransactionId } : {}),
      ...(qr.acquirer ? { acquirer: qr.acquirer } : {}),
      raw: qr.raw,
    };
  }

  async createQrisPayment(
    request: Omit<CreateQrisPaymentRequest, "method">,
  ): Promise<QrisPaymentResult> {
    const result = await this.createPayment({ ...request, method: "qris" });
    if (result.method !== "qris") {
      throw new ProviderCapabilityError("Provider returned a non-QRIS payment result.");
    }
    return result;
  }

  async createVirtualAccount(
    request: Omit<CreateVirtualAccountPaymentRequest, "method">,
  ): Promise<VirtualAccountPaymentResult> {
    const result = await this.createPayment({ ...request, method: "virtual_account" });
    if (result.method !== "virtual_account") {
      throw new ProviderCapabilityError("Provider returned a non-virtual-account payment result.");
    }
    return result;
  }

  async createEwallet(
    request: Omit<CreateEwalletPaymentRequest, "method">,
  ): Promise<EwalletPaymentResult> {
    const result = await this.createPayment({ ...request, method: "ewallet" });
    if (result.method !== "ewallet") {
      throw new ProviderCapabilityError("Provider returned a non-e-wallet payment result.");
    }
    return result;
  }

  async createHostedCheckout(request: CreateCheckoutRequest): Promise<CheckoutResult> {
    return this.createCheckout(request);
  }

  async createCheckout(request: CreateCheckoutRequest): Promise<CheckoutResult> {
    const { provider, config, adapter } = this.assertConfigured();
    if (!adapter.createCheckout) {
      throw new ProviderCapabilityError(
        `Provider "${provider}" does not support hosted checkout creation.`,
      );
    }
    if (!request.orderId.trim()) {
      throw new ProviderCapabilityError("Checkout orderId is required.");
    }
    if (request.currency !== undefined && request.currency !== "IDR") {
      throw new ProviderCapabilityError("Only IDR checkout payments are currently supported.");
    }
    if (!Number.isFinite(request.amount) || request.amount <= 0) {
      throw new ProviderCapabilityError("Checkout amount must be a positive finite number.");
    }
    if (this.capabilities().hostedCheckout !== true) {
      throw new ProviderCapabilityError(
        `Provider "${provider}" does not declare hosted checkout support.`,
      );
    }
    const extra = this.buildNotificationExtra(config, {
      ...(request.notificationUrl ? { notificationUrl: request.notificationUrl } : {}),
    });
    return adapter.createCheckout(request, config, extra);
  }

  async status(orderId: string): Promise<GatewayStatusResult> {
    const { config, adapter } = this.assertConfigured();
    return adapter.checkPaymentStatus(orderId, config);
  }

  verify(
    payload: unknown,
    headers?: Record<string, string | string[] | undefined>,
    options?: WebhookParseOptions,
  ): WebhookResult {
    const { config, adapter } = this.assertConfigured();
    return adapter.parseWebhook(payload, config, headers, options);
  }

  toDynamic(
    qrisString: string,
    amount: number,
    options?: GatewayDynamicOptions,
  ): string {
    this.assertConfigured();
    return staticToDynamic(qrisString, {
      amount,
      ...options,
    });
  }

  async cancel(orderId: string): Promise<void> {
    const { provider, config, adapter } = this.assertConfigured();

    if (provider === "midtrans") {
      await (adapter as MidtransAdapter).cancel(orderId, config as MidtransConfig);
      return;
    }
    if (provider === "doit") {
      await (adapter as DoitAdapter).cancel(orderId, config as DoitConfig);
      return;
    }
    if (provider === "durianpay") {
      await (adapter as DurianpayAdapter).cancel(orderId, config as DurianpayConfig);
      return;
    }
    if (provider === "pivot") {
      await (adapter as PivotAdapter).cancel(orderId, config as PivotConfig);
      return;
    }

    throw new ProviderCapabilityError(
      `cancel() is not supported by the ${provider} adapter.`,
    );
  }

  async expire(orderId: string): Promise<void> {
    const { provider, config, adapter } = this.assertConfigured();

    if (provider !== "midtrans") {
      throw new ProviderCapabilityError(
        `expire() is not supported by the ${provider} adapter.`,
      );
    }

    await (adapter as MidtransAdapter).expire(orderId, config as MidtransConfig);
  }

  async refund(orderId: string, options: RefundOptions = {}): Promise<void> {
    const { provider, config, adapter } = this.assertConfigured();

    if (provider === "midtrans") {
      await (adapter as MidtransAdapter).refund(orderId, config as MidtransConfig, options);
      return;
    }
    if (provider === "doit") {
      await (adapter as DoitAdapter).refund(orderId, config as DoitConfig, options);
      return;
    }
    if (provider === "durianpay") {
      await (adapter as DurianpayAdapter).refund(orderId, config as DurianpayConfig, options);
      return;
    }

    throw new ProviderCapabilityError(
      `refund() is not supported by the ${provider} adapter.`,
    );
  }

  async pollPaymentStatus(
    orderId: string,
    options?: PollOptions,
  ): Promise<PaymentStatusResult> {
    const { config, adapter } = this.assertConfigured();
    return adapter.pollPaymentStatus(orderId, config, options);
  }
}

export { Gateway };
export const gateway = new Gateway();
