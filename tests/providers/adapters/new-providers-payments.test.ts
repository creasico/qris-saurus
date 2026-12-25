import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { ProviderCapabilityError } from "../../../src/gateway/errors";
import { doitAdapter } from "../../../src/providers/adapters/doit";
import { durianpayAdapter } from "../../../src/providers/adapters/durianpay";
import { ipaymuAdapter } from "../../../src/providers/adapters/ipaymu";
import { paperAdapter } from "../../../src/providers/adapters/paper";
import { pivotAdapter } from "../../../src/providers/adapters/pivot";
import { tokenManager } from "../../../src/providers/adapters/token-manager";
import { tripayAdapter } from "../../../src/providers/adapters/tripay";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  tokenManager.clear();
});

// ─── Capabilities ────────────────────────────────────────────────────────────

describe("new provider capabilities", () => {
  test("declares exact documented capabilities for all 6 new providers", () => {
    expect(doitAdapter.capabilities()).toEqual({
      qris: true,
      virtualAccount: { banks: ["bni", "bri", "mandiri", "permata", "cimb"] },
      hostedCheckout: true,
    });
    expect(tripayAdapter.capabilities()).toEqual({
      qris: true,
      virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
      ewallet: { channels: ["ovo", "dana", "shopeepay"] },
    });
    expect(ipaymuAdapter.capabilities()).toEqual({
      qris: true,
      virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
      hostedCheckout: true,
    });
    expect(durianpayAdapter.capabilities()).toEqual({
      qris: true,
      virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
      ewallet: { channels: ["gopay", "shopeepay", "ovo", "dana", "linkaja"] },
      hostedCheckout: true,
    });
    expect(pivotAdapter.capabilities()).toEqual({
      qris: true,
      virtualAccount: { banks: ["bca", "bni", "bri", "mandiri", "permata", "cimb"] },
      ewallet: { channels: ["dana", "shopeepay", "ovo"] },
      hostedCheckout: true,
    });
    expect(paperAdapter.capabilities()).toEqual({
      qris: false,
      hostedCheckout: true,
    });
  });
});

// ─── doit.id ─────────────────────────────────────────────────────────────────

describe("doitAdapter", () => {
  const config = { apiKey: "pb_test_abc123", returnUrl: "https://merchant.example/done" };

  test("creates dynamic QRIS with Bearer auth and Idempotency-Key", async () => {
    let requestUrl = "";
    let headers: Record<string, string> = {};
    let body: Record<string, unknown> = {};

    globalThis.fetch = (async (input, init) => {
      requestUrl = String(input);
      headers = (init?.headers ?? {}) as Record<string, string>;
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        id: "pay_x8Kj2",
        status: "pending",
        amount: 150000,
        rail: "qris",
        reference: "INV-DOIT-QR-1",
        qr_content: "000201010212-doit-qr",
        hosted_url: "https://pay.doit.id/p/pay_x8Kj2",
        provider: "pjp",
        expires_at: "2026-12-25T15:30:00.000Z",
      }, 201);
    }) as typeof fetch;

    const result = await doitAdapter.createPayment(
      { method: "qris", orderId: "INV-DOIT-QR-1", amount: 150000, customerName: "Budi" },
      config,
    );

    expect(requestUrl).toBe("https://pay.doit.id/v1/payments");
    expect(headers.Authorization).toBe("Bearer pb_test_abc123");
    expect(headers["Idempotency-Key"]).toBe("INV-DOIT-QR-1");
    expect(body).toMatchObject({
      amount: 150000,
      rail: "qris",
      reference: "INV-DOIT-QR-1",
      customer: { name: "Budi" },
      return_url: "https://merchant.example/done",
    });
    expect(result).toMatchObject({
      provider: "doit",
      method: "qris",
      orderId: "INV-DOIT-QR-1",
      gatewayOrderId: "pay_x8Kj2",
      gatewayTransactionId: "pay_x8Kj2",
      status: "pending",
      qrisString: "000201010212-doit-qr",
      paymentUrl: "https://pay.doit.id/p/pay_x8Kj2",
      acquirer: "pjp",
    });
    expect(result.expiresAt).toBeInstanceOf(Date);
  });

  test("creates Mandiri Virtual Account with bank code bmri and custom VA suffix", async () => {
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        id: "pay_va_1",
        status: "pending",
        amount: 250000,
        rail: "va",
        va_bank: "bmri",
        va_number: "8860812010012345",
        reference: "INV-DOIT-VA-1",
        hosted_url: "https://pay.doit.id/p/pay_va_1",
        expires_at: "2026-12-26T15:30:00.000Z",
      }, 201);
    }) as typeof fetch;

    const result = await doitAdapter.createPayment(
      {
        method: "virtual_account",
        bank: "mandiri",
        orderId: "INV-DOIT-VA-1",
        amount: 250000,
        vaNumber: "10012345",
        customerName: "Budi Santoso",
      },
      config,
    );

    expect(body).toMatchObject({
      rail: "va",
      va_bank: "bmri",
      va_custom_number: "10012345",
      reference: "INV-DOIT-VA-1",
    });
    expect(result).toMatchObject({
      provider: "doit",
      method: "virtual_account",
      bank: "mandiri",
      vaNumber: "8860812010012345",
      gatewayOrderId: "pay_va_1",
    });
  });

  test("rejects unsupported BCA Virtual Account on doit.id", async () => {
    await expect(
      doitAdapter.createPayment(
        { method: "virtual_account", bank: "bca", orderId: "INV-DOIT-BCA", amount: 50000 },
        config,
      ),
    ).rejects.toThrow(/bca virtual account is not supported/);
  });

  test("creates hosted checkout link with rail=any", async () => {
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        id: "pay_co_1",
        status: "pending",
        amount: 75000,
        rail: null,
        reference: "INV-DOIT-CO-1",
        hosted_url: "https://pay.doit.id/p/pay_co_1",
      }, 201);
    }) as typeof fetch;

    const result = await doitAdapter.createCheckout(
      { orderId: "INV-DOIT-CO-1", amount: 75000 },
      config,
    );

    expect(body.rail).toBe("any");
    expect(result).toMatchObject({
      provider: "doit",
      orderId: "INV-DOIT-CO-1",
      gatewayOrderId: "pay_co_1",
      checkoutUrl: "https://pay.doit.id/p/pay_co_1",
    });
  });

  test("checks payment status, cancels, refunds, and regenerates QR", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.endsWith("/cancel")) {
        return jsonResponse({ id: "pay_1", status: "expired" });
      }
      if (url.endsWith("/refunds")) {
        return jsonResponse({ id: "ref_1", payment_status: "refunded", refunded_amount: 50000 });
      }
      if (url.endsWith("/regenerate-qr")) {
        return jsonResponse({ id: "pay_1", qr_content: "000201010212-new-qr", regenerated: true });
      }
      return jsonResponse({
        id: "pay_1",
        reference: "INV-DOIT-1",
        status: "paid",
        amount: 150000,
        rail: "va",
        va_bank: "bnia",
        va_number: "98800123456",
        paid_at: "2026-12-25T10:00:00.000Z",
      });
    }) as typeof fetch;

    const status = await doitAdapter.checkPaymentStatus("pay_1", config);
    expect(status).toMatchObject({
      provider: "doit",
      orderId: "INV-DOIT-1",
      status: "paid",
      amount: 150000,
      method: "virtual_account",
      bank: "bni",
      vaNumber: "98800123456",
    });
    expect(status.paidAt).toBeInstanceOf(Date);

    await doitAdapter.cancel("pay_1", config);
    await doitAdapter.refund("pay_1", config, { amount: 50000, reason: "Kelebihan bayar" });
    const regen = await doitAdapter.regenerateQr("pay_1", config);
    expect(regen.qr_content).toBe("000201010212-new-qr");
    expect(calls).toEqual([
      { url: "https://pay.doit.id/v1/payments/pay_1", method: "GET" },
      { url: "https://pay.doit.id/v1/payments/pay_1/cancel", method: "POST" },
      { url: "https://pay.doit.id/v1/payments/pay_1/refunds", method: "POST" },
      { url: "https://pay.doit.id/v1/payments/pay_1/regenerate-qr", method: "POST" },
    ]);
  });
});

// ─── TriPay ──────────────────────────────────────────────────────────────────

describe("tripayAdapter", () => {
  const config = {
    apiKey: "DEV-api-key",
    privateKey: "DEV-private-key",
    merchantCode: "T0001",
    sandbox: true,
    callbackUrl: "https://merchant.example/webhooks/tripay",
    returnUrl: "https://merchant.example/return",
  };

  test("creates closed QRIS payment with official HMAC-SHA256 request signature", async () => {
    let requestUrl = "";
    let body: Record<string, any> = {};

    globalThis.fetch = (async (input, init) => {
      requestUrl = String(input);
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        success: true,
        message: "",
        data: {
          reference: "T0001000000000000006",
          merchant_ref: "INV-TRIPAY-QR-1",
          payment_method: "QRIS",
          amount: 50000,
          status: "UNPAID",
          expired_time: 1766670000,
          checkout_url: "https://tripay.co.id/checkout/T0001000000000000006",
          qr_string: "000201010212-tripay-qris",
          qr_url: "https://tripay.co.id/qr/T0001000000000000006",
        },
      });
    }) as typeof fetch;

    const result = await tripayAdapter.createPayment(
      { method: "qris", orderId: "INV-TRIPAY-QR-1", amount: 50000, customerName: "Amin", customerEmail: "amin@example.com" },
      config,
    );

    const expectedSig = createHmac("sha256", config.privateKey)
      .update(`${config.merchantCode}INV-TRIPAY-QR-150000`)
      .digest("hex");

    expect(requestUrl).toBe("https://tripay.co.id/api-sandbox/transaction/create");
    expect(body.method).toBe("QRIS");
    expect(body.signature).toBe(expectedSig);
    expect(body.order_items).toEqual([{ name: "Payment INV-TRIPAY-QR-1", price: 50000, quantity: 1 }]);
    expect(result).toMatchObject({
      provider: "tripay",
      method: "qris",
      orderId: "INV-TRIPAY-QR-1",
      gatewayOrderId: "T0001000000000000006",
      status: "pending",
      qrisString: "000201010212-tripay-qris",
      qrImageUrl: "https://tripay.co.id/qr/T0001000000000000006",
      paymentUrl: "https://tripay.co.id/checkout/T0001000000000000006",
    });
    expect(result.expiresAt).toBeInstanceOf(Date);
  });

  test("creates BCA Virtual Account and DANA e-wallet payments", async () => {
    const methods: string[] = [];
    globalThis.fetch = (async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      methods.push(body.method);
      if (body.method === "BCAVA") {
        return jsonResponse({
          success: true,
          data: {
            reference: "T0001VA",
            merchant_ref: body.merchant_ref,
            payment_method: "BCAVA",
            amount: 100000,
            pay_code: "1234567890123",
            checkout_url: "https://tripay.co.id/checkout/T0001VA",
            status: "UNPAID",
          },
        });
      }
      return jsonResponse({
        success: true,
        data: {
          reference: "T0001DANA",
          merchant_ref: body.merchant_ref,
          payment_method: "DANA",
          amount: 45000,
          pay_url: "https://m.dana.id/pay/T0001DANA",
          checkout_url: "https://tripay.co.id/checkout/T0001DANA",
          status: "UNPAID",
        },
      });
    }) as typeof fetch;

    const va = await tripayAdapter.createPayment(
      { method: "virtual_account", bank: "bca", orderId: "INV-TP-VA", amount: 100000 },
      config,
    );
    const ewallet = await tripayAdapter.createPayment(
      { method: "ewallet", channel: "dana", orderId: "INV-TP-DANA", amount: 45000 },
      config,
    );

    expect(methods).toEqual(["BCAVA", "DANA"]);
    expect(va).toMatchObject({ method: "virtual_account", bank: "bca", vaNumber: "1234567890123" });
    expect(ewallet).toMatchObject({ method: "ewallet", channel: "dana", deeplinkUrl: "https://m.dana.id/pay/T0001DANA" });
  });

  test("checks payment status via GET /transaction/detail", async () => {
    let url = "";
    globalThis.fetch = (async (input) => {
      url = String(input);
      return jsonResponse({
        success: true,
        data: {
          reference: "T0001000000000000006",
          merchant_ref: "INV-TP-STATUS",
          payment_method: "BRIVA",
          pay_code: "57585748548596587",
          amount: 1000000,
          status: "PAID",
          paid_at: "1582856000",
        },
      });
    }) as typeof fetch;

    const status = await tripayAdapter.checkPaymentStatus("T0001000000000000006", config);
    expect(url).toBe("https://tripay.co.id/api-sandbox/transaction/detail?reference=T0001000000000000006");
    expect(status).toMatchObject({
      provider: "tripay",
      orderId: "INV-TP-STATUS",
      status: "paid",
      amount: 1000000,
      method: "virtual_account",
      bank: "bri",
      vaNumber: "57585748548596587",
    });
    expect(status.paidAt).toBeInstanceOf(Date);
  });
});

// ─── iPaymu ──────────────────────────────────────────────────────────────────

describe("ipaymuAdapter", () => {
  const config = {
    va: "1179000899",
    apiKey: "SANDBOX-API-KEY",
    notifyUrl: "https://merchant.example/webhooks/ipaymu",
    returnUrl: "https://merchant.example/return",
    sandbox: true,
  };

  test("creates direct QRIS payment with verified v2 HMAC-SHA256 request signature", async () => {
    let requestUrl = "";
    let headers: Record<string, string> = {};
    let rawBody = "";

    globalThis.fetch = (async (input, init) => {
      requestUrl = String(input);
      headers = (init?.headers ?? {}) as Record<string, string>;
      rawBody = String(init?.body);
      return jsonResponse({
        Status: 200,
        Success: true,
        Message: "Success",
        Data: {
          SessionId: "sess-1",
          TransactionId: 130770,
          ReferenceId: "INV-IPAYMU-QR-1",
          Via: "QRIS",
          Channel: "MPM",
          QrString: "000201010212-ipaymu-qris",
          QrImage: "https://sandbox.ipaymu.com/qr/130770",
          QrTemplate: "https://sandbox.ipaymu.com/qr/template/130770",
          Expired: "2026-12-26 14:43:51",
          Total: 100000,
        },
      });
    }) as typeof fetch;

    const result = await ipaymuAdapter.createPayment(
      { method: "qris", orderId: "INV-IPAYMU-QR-1", amount: 100000, customerName: "Putu" },
      config,
    );

    const bodyHash = createHash("sha256").update(rawBody).digest("hex").toLowerCase();
    const expectedSig = createHmac("sha256", config.apiKey)
      .update(`POST:${config.va}:${bodyHash}:${config.apiKey}`)
      .digest("hex");

    expect(requestUrl).toBe("https://sandbox.ipaymu.com/api/v2/payment/direct");
    expect(headers.va).toBe(config.va);
    expect(headers.signature).toBe(expectedSig);
    expect(headers.timestamp).toMatch(/^\d{14}$/);
    expect(JSON.parse(rawBody)).toMatchObject({
      paymentMethod: "qris",
      paymentChannel: "mpm",
      referenceId: "INV-IPAYMU-QR-1",
      amount: 100000,
    });
    expect(result).toMatchObject({
      provider: "ipaymu",
      method: "qris",
      orderId: "INV-IPAYMU-QR-1",
      gatewayOrderId: "130770",
      qrisString: "000201010212-ipaymu-qris",
      qrImageUrl: "https://sandbox.ipaymu.com/qr/130770",
      qrImageUrlV2: "https://sandbox.ipaymu.com/qr/template/130770",
    });
  });

  test("creates VA, hosted checkout, and checks transaction status (codes 1/6/7 = paid)", async () => {
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body));
      if (url.endsWith("/payment/direct")) {
        return jsonResponse({
          Status: 200,
          Message: "success",
          Data: {
            TransactionId: 3084673,
            ReferenceId: body.referenceId,
            Via: "VA",
            Channel: "BCA",
            PaymentNo: "578893000000163",
            Total: body.amount,
          },
        });
      }
      if (url.endsWith("/payment")) {
        return jsonResponse({
          Status: 200,
          Message: "success",
          Data: {
            SessionID: "91538218-5158-459B-8716-DD97FFE3EDAB",
            Url: "https://sandbox.ipaymu.com/payment/91538218-5158-459B-8716-DD97FFE3EDAB",
          },
        });
      }
      return jsonResponse({
        Status: 200,
        Success: true,
        Data: {
          TransactionId: 3084673,
          ReferenceId: "INV-IPAYMU-VA-1",
          Amount: 50000,
          Status: 6,
          StatusDesc: "Berhasil - Unsettled",
          PaidStatus: "paid",
          PaymentChannel: "BCA",
          PaymentCode: "578893000000163",
          SuccessDate: "2026-12-25 12:00:00",
        },
      });
    }) as typeof fetch;

    const va = await ipaymuAdapter.createPayment(
      { method: "virtual_account", bank: "bca", orderId: "INV-IPAYMU-VA-1", amount: 50000 },
      config,
    );
    expect(va).toMatchObject({ method: "virtual_account", bank: "bca", vaNumber: "578893000000163", gatewayOrderId: "3084673" });

    const checkout = await ipaymuAdapter.createCheckout(
      { orderId: "INV-IPAYMU-CO-1", amount: 75000, enabledMethods: ["qris"] },
      config,
    );
    expect(checkout).toMatchObject({
      provider: "ipaymu",
      gatewayOrderId: "91538218-5158-459B-8716-DD97FFE3EDAB",
      checkoutUrl: "https://sandbox.ipaymu.com/payment/91538218-5158-459B-8716-DD97FFE3EDAB",
    });

    const status = await ipaymuAdapter.checkPaymentStatus("3084673", config);
    expect(status).toMatchObject({
      provider: "ipaymu",
      orderId: "INV-IPAYMU-VA-1",
      status: "paid",
      amount: 50000,
      method: "virtual_account",
      bank: "bca",
      vaNumber: "578893000000163",
    });
  });
});

// ─── Durianpay ───────────────────────────────────────────────────────────────

describe("durianpayAdapter", () => {
  const config = { apiKey: "dp_test_secret123" };

  test("creates 2-step QRIS charge mapping qr_code -> qrisString and qr_string -> qrImageUrl", async () => {
    const urls: string[] = [];
    let authHeader = "";

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      urls.push(url);
      authHeader = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? "";
      if (url.endsWith("/orders")) {
        return jsonResponse({ data: { id: "ord_QETgbs2UGL3100", status: "started" } });
      }
      return jsonResponse({
        data: {
          type: "QRIS",
          response: {
            payment_id: "pay_s2sSBlDSWv4167",
            order_id: "ord_QETgbs2UGL3100",
            status: "processing",
            expiration_time: "2026-12-25T15:44:37Z",
            qr_string: "data:image/png;base64,iVBORw0KGgo=",
            qr_code: "000201010212-durianpay-emvco",
            amount: "80000.00",
          },
        },
      });
    }) as typeof fetch;

    const result = await durianpayAdapter.createPayment(
      { method: "qris", orderId: "INV-DP-QR-1", amount: 80000, customerName: "Ajesh" },
      config,
    );

    expect(urls).toEqual([
      "https://api.durianpay.id/v1/orders",
      "https://api.durianpay.id/v1/payments/charge",
    ]);
    expect(authHeader).toBe(`Basic ${btoa("dp_test_secret123:")}`);
    expect(result).toMatchObject({
      provider: "durianpay",
      method: "qris",
      orderId: "INV-DP-QR-1",
      gatewayOrderId: "pay_s2sSBlDSWv4167",
      status: "pending",
      qrisString: "000201010212-durianpay-emvco",
      qrImageUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
  });

  test("creates VA, LinkAja e-wallet (with items), hosted payment link, status, cancel, and refund", async () => {
    const orderBodies: Record<string, any>[] = [];
    const calls: Array<{ url: string; method: string }> = [];

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.endsWith("/orders")) {
        orderBodies.push(body);
        return jsonResponse({
          data: {
            id: "ord_123",
            payment_link_url: "pl_abc123",
            expiry_date: "2026-12-26T10:00:00Z",
          },
        });
      }
      if (url.endsWith("/payments/charge") && body.type === "VA") {
        return jsonResponse({
          data: {
            type: "VA",
            response: {
              payment_id: "pay_va_1",
              order_id: "ord_123",
              account_number: "7001400009085556",
              status: "processing",
            },
          },
        });
      }
      if (url.endsWith("/payments/charge") && body.type === "EWALLET") {
        return jsonResponse({
          type: "EWALLET",
          response: {
            payment_id: "pay_ew_1",
            order_id: "ord_123",
            status: "processing",
            checkout_url: "https://link.to/ewallet-checkout-url",
          },
        });
      }
      if (url.endsWith("/cancel")) {
        return jsonResponse({ data: { id: "pay_va_1", status: "cancelled" } });
      }
      if (url.endsWith("/refunds")) {
        return jsonResponse({ data: { id: "rfn_1", status: "approved", amount: "10000.00" } });
      }
      return jsonResponse({
        id: "pay_ew_1",
        amount: "20000",
        status: "completed",
        order_id: "ord_123",
        payment_ref_id: "INV-DP-EW-1",
        method_id: "LINKAJA",
        updated_at: "2026-12-25T10:00:00Z",
      });
    }) as typeof fetch;

    const va = await durianpayAdapter.createPayment(
      { method: "virtual_account", bank: "mandiri", orderId: "INV-DP-VA-1", amount: 100000 },
      config,
    );
    expect(va).toMatchObject({ method: "virtual_account", bank: "mandiri", vaNumber: "7001400009085556" });

    const ew = await durianpayAdapter.createPayment(
      { method: "ewallet", channel: "linkaja", orderId: "INV-DP-EW-1", amount: 20000, customerPhone: "08123123123" },
      config,
    );
    expect(orderBodies[1]?.items).toEqual([{ name: "Payment INV-DP-EW-1", qty: 1, price: "20000" }]);
    expect(ew).toMatchObject({ method: "ewallet", channel: "linkaja", deeplinkUrl: "https://link.to/ewallet-checkout-url" });

    const checkout = await durianpayAdapter.createCheckout(
      { orderId: "INV-DP-CO-1", amount: 50000 },
      config,
    );
    expect(checkout.checkoutUrl).toBe("https://links.durianpay.id/payment/pl_abc123");

    const status = await durianpayAdapter.checkPaymentStatus("pay_ew_1", config);
    expect(status).toMatchObject({ provider: "durianpay", orderId: "INV-DP-EW-1", status: "paid", method: "ewallet", channel: "linkaja" });

    await durianpayAdapter.cancel("pay_va_1", config);
    await durianpayAdapter.refund("pay_ew_1", config, { amount: 10000, reason: "partial" });

    expect(calls.some((c) => c.url.endsWith("/payments/pay_va_1/cancel") && c.method === "PUT")).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/refunds") && c.method === "POST")).toBe(true);
  });

  test("requires customerPhone for Durianpay e-wallet payments", async () => {
    await expect(
      durianpayAdapter.createPayment(
        { method: "ewallet", channel: "ovo", orderId: "INV-DP-OVO", amount: 10000 },
        config,
      ),
    ).rejects.toThrow(/customerPhone/);
  });
});

// ─── Pivot ───────────────────────────────────────────────────────────────────

describe("pivotAdapter", () => {
  const config = {
    merchantId: "pivot-merchant-1",
    merchantSecret: "pivot-secret-1",
    returnUrl: "https://merchant.example/return",
    sandbox: true,
  };

  test("fetches OAuth token once and creates direct QRIS, VA, e-wallet, checkout, status, and cancel", async () => {
    const urls: string[] = [];
    let tokenCalls = 0;

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      urls.push(url);

      if (url.endsWith("/v1/access-token")) {
        tokenCalls++;
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        expect(hdrs["X-MERCHANT-ID"]).toBe("pivot-merchant-1");
        expect(hdrs["X-MERCHANT-SECRET"]).toBe("pivot-secret-1");
        return jsonResponse({
          code: "00",
          message: "Success",
          data: { accessToken: "pivot-jwt-token", expiresIn: "900", tokenType: "Bearer" },
        });
      }

      if (url.endsWith("/cancel")) {
        return jsonResponse({ code: "00", message: "Success", data: { id: "sess-co", status: "CANCELLED" } });
      }

      if (init?.method === "GET") {
        return jsonResponse({
          code: "00",
          message: "Success",
          data: {
            id: "sess-qr",
            clientReferenceId: "INV-PIVOT-QR",
            amount: { value: 10000, currency: "IDR" },
            paymentMethod: { type: "QR" },
            status: "PAID",
            chargeDetails: [{ id: "chg-qr", status: "SUCCESS", paidAt: "2026-12-25T10:00:00Z", qr: { acquirer: "BNC" } }],
          },
        });
      }

      const body = JSON.parse(String(init?.body));
      if (body.mode === "REDIRECT") {
        return jsonResponse({
          code: "00",
          message: "Success",
          data: {
            id: "sess-co",
            clientReferenceId: body.clientReferenceId,
            status: "REQUIRE_CONFIRMATION",
            paymentUrl: "https://pay-stg.pivot-payment.com/detail?token=abc",
          },
        });
      }

      if (body.paymentMethod?.type === "QR") {
        return jsonResponse({
          code: "00",
          message: "Success",
          data: {
            id: "sess-qr",
            clientReferenceId: body.clientReferenceId,
            status: "REQUIRE_ACTION",
            chargeDetails: [{
              id: "chg-qr",
              status: "WAITING_FOR_USER_ACTION",
              qr: {
                acquirer: "BNC",
                qrContent: "000201010212-pivot-qris",
                qrUrl: "https://img.pivot.test/qr.png",
                expiryAt: "2026-12-25T15:00:00Z",
              },
            }],
          },
        });
      }

      if (body.paymentMethod?.type === "VIRTUAL_ACCOUNT") {
        return jsonResponse({
          code: "00",
          message: "Success",
          data: {
            id: "sess-va",
            clientReferenceId: body.clientReferenceId,
            status: "REQUIRE_ACTION",
            chargeDetails: [{
              id: "chg-va",
              status: "WAITING_FOR_USER_ACTION",
              virtualAccount: {
                channel: "PERMATA",
                virtualAccountNumber: "7663000066992249",
                expiryAt: "2026-12-26T15:00:00Z",
              },
            }],
          },
        });
      }

      return jsonResponse({
        code: "00",
        message: "Success",
        data: {
          id: "sess-ew",
          clientReferenceId: body.clientReferenceId,
          status: "REQUIRE_ACTION",
          paymentUrl: "shopeepayid://main?order_key=xyz",
          chargeDetails: [{
            id: "chg-ew",
            status: "WAITING_FOR_USER_ACTION",
            ewallet: { channel: "SHOPEEPAY" },
          }],
        },
      });
    }) as typeof fetch;

    const qr = await pivotAdapter.createPayment(
      { method: "qris", orderId: "INV-PIVOT-QR", amount: 10000, customerName: "Reforza Jordan" },
      config,
    );
    expect(qr).toMatchObject({
      provider: "pivot",
      method: "qris",
      gatewayOrderId: "sess-qr",
      gatewayTransactionId: "chg-qr",
      qrisString: "000201010212-pivot-qris",
      qrImageUrl: "https://img.pivot.test/qr.png",
      acquirer: "BNC",
    });

    const va = await pivotAdapter.createPayment(
      { method: "virtual_account", bank: "permata", orderId: "INV-PIVOT-VA", amount: 10000 },
      config,
    );
    expect(va).toMatchObject({ method: "virtual_account", bank: "permata", vaNumber: "7663000066992249" });

    const ew = await pivotAdapter.createPayment(
      { method: "ewallet", channel: "shopeepay", orderId: "INV-PIVOT-EW", amount: 10000 },
      config,
    );
    expect(ew).toMatchObject({ method: "ewallet", channel: "shopeepay", deeplinkUrl: "shopeepayid://main?order_key=xyz" });

    const checkout = await pivotAdapter.createCheckout(
      { orderId: "INV-PIVOT-CO", amount: 10000 },
      config,
    );
    expect(checkout.checkoutUrl).toBe("https://pay-stg.pivot-payment.com/detail?token=abc");

    const status = await pivotAdapter.checkPaymentStatus("sess-qr", config);
    expect(status).toMatchObject({ provider: "pivot", orderId: "INV-PIVOT-QR", status: "paid", method: "qris", amount: 10000 });
    expect(status.paidAt).toBeInstanceOf(Date);

    await pivotAdapter.cancel("sess-co", config);
    expect(tokenCalls).toBe(1); // token cached via tokenManager
    expect(urls[0]).toBe("https://api-stg.pivot-payment.com/v1/access-token");
  });

  test("requires customerPhone for Pivot OVO e-wallet payment", async () => {
    await expect(
      pivotAdapter.createPayment(
        { method: "ewallet", channel: "ovo", orderId: "INV-PIVOT-OVO", amount: 10000 },
        config,
      ),
    ).rejects.toThrow(/customerPhone/);
  });
});

// ─── Paper.id ────────────────────────────────────────────────────────────────

describe("paperAdapter", () => {
  const config = {
    clientId: "paper-client-id",
    clientSecret: "paper-client-secret",
    sandbox: true,
    defaultCustomerId: "M0001",
    defaultCustomerPhone: "6281234567890",
  };

  test("rejects direct QRIS and direct createPayment with ProviderCapabilityError", async () => {
    await expect(
      paperAdapter.createDynamicQr({ orderId: "INV-PAPER-1", amount: 50000 }, config),
    ).rejects.toThrow(ProviderCapabilityError);

    await expect(
      paperAdapter.createPayment({ method: "qris", orderId: "INV-PAPER-1", amount: 50000 }, config),
    ).rejects.toThrow(ProviderCapabilityError);
  });

  test("creates sales invoice hosted PayPer checkout and normalizes scheme-less URLs", async () => {
    let requestUrl = "";
    let headers: Record<string, string> = {};
    let body: Record<string, any> = {};

    globalThis.fetch = (async (input, init) => {
      requestUrl = String(input);
      headers = (init?.headers ?? {}) as Record<string, string>;
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        status_code: 201,
        data: {
          id: "3fef1947-36e1-454a-a020-0d35c5186ebb",
          number: "INV/2026/12/001",
          payper_url: "stg-v2.paper.id/frTCP8B",
          payper_payment_method_url: "stg-v2.paper.id/Pm7Xyz1",
          pdf_url: "https://storage.googleapis.com/ppr-stg/invoice.pdf",
          pdf_url_short: "stg-v2.paper.id/HX5w7Z8",
          status_send: { email: false, whatsapp: false, sms: false },
        },
      }, 201);
    }) as typeof fetch;

    const checkout = await paperAdapter.createCheckout(
      {
        orderId: "INV/2026/12/001",
        amount: 300000,
        customerName: "PT Maju Jaya",
        customerEmail: "finance@majujaya.co.id",
        description: "Photobooth Session",
        expiresAt: new Date("2026-12-30T00:00:00Z"),
      },
      config,
    );

    expect(requestUrl).toBe("https://open-api.stag-v2.paper.id/api/v1/store-invoice");
    expect(headers.client_id).toBe("paper-client-id");
    expect(headers.client_secret).toBe("paper-client-secret");
    expect(body.invoice_date).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    expect(body.due_date).toBe("30-12-2026");
    expect(body.number).toBe("INV/2026/12/001");
    expect(body.customer).toMatchObject({
      id: "M0001",
      name: "PT Maju Jaya",
      email: "finance@majujaya.co.id",
      phone: "6281234567890",
      auto_create: true,
    });
    expect(checkout).toMatchObject({
      provider: "paper",
      orderId: "INV/2026/12/001",
      gatewayOrderId: "3fef1947-36e1-454a-a020-0d35c5186ebb",
      checkoutUrl: "https://stg-v2.paper.id/Pm7Xyz1",
    });
  });

  test("checks sales invoice status via GET /api/v1/sales-invoices/{invoiceId}", async () => {
    let url = "";
    globalThis.fetch = (async (input) => {
      url = String(input);
      return jsonResponse({
        data: {
          number: "INV/2026/12/001",
          status: { payment_status: "PAID", acceptance_status: "accepted" },
          payment_link: "https://get.paper.id/xK29dKz",
          payment_method_link: "https://get.paper.id/Pm7Xyz1",
        },
        total: 300000,
        subtotal: 300000,
      });
    }) as typeof fetch;

    const status = await paperAdapter.checkPaymentStatus("3fef1947-36e1-454a-a020-0d35c5186ebb", config);
    expect(url).toBe("https://open-api.stag-v2.paper.id/api/v1/sales-invoices/3fef1947-36e1-454a-a020-0d35c5186ebb");
    expect(status).toMatchObject({
      provider: "paper",
      orderId: "INV/2026/12/001",
      gatewayTransactionId: "3fef1947-36e1-454a-a020-0d35c5186ebb",
      status: "paid",
      amount: 300000,
      paymentUrl: "https://get.paper.id/Pm7Xyz1",
    });
  });

  test("uses production endpoint when sandbox is false and surfaces structured API errors", async () => {
    let url = "";
    globalThis.fetch = (async (input) => {
      url = String(input);
      return jsonResponse({ error: { status_code: 403, message: "The number has already been taken" } }, 403);
    }) as typeof fetch;

    await expect(
      paperAdapter.createCheckout(
        { orderId: "INV-DUP", amount: 10000 },
        { clientId: "prod-id", clientSecret: "prod-secret", sandbox: false },
      ),
    ).rejects.toThrow(/The number has already been taken/);
    expect(url).toBe("https://open-api.paper.id/api/v1/store-invoice");
  });
});

// ─── Direct createDynamicQr + error handling ─────────────────────────────────

describe("new adapters createDynamicQr and error paths", () => {
  test("doitAdapter.createDynamicQr surfaces structured error codes", async () => {
    globalThis.fetch = (async (_input) =>
      jsonResponse({ error: { code: "method_disabled", message: "QRIS disabled" } }, 403)) as typeof fetch;

    await expect(
      doitAdapter.createDynamicQr({ orderId: "INV-ERR", amount: 50000 }, { apiKey: "pb_test_1" }),
    ).rejects.toThrow(/QRIS disabled/);
  });

  test("tripayAdapter.createDynamicQr respects custom qrisChannel and production URL", async () => {
    let url = "";
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return jsonResponse({
        success: true,
        data: {
          reference: "T0001-PROD",
          merchant_ref: "INV-TP-PROD",
          payment_method: "QRIS2",
          qr_string: "000201010212-qris2",
          qr_url: "https://tripay.co.id/qr/T0001-PROD",
          expired_time: 1766670000,
        },
      });
    }) as typeof fetch;

    const qr = await tripayAdapter.createDynamicQr(
      { orderId: "INV-TP-PROD", amount: 25000 },
      { apiKey: "live-key", privateKey: "live-priv", merchantCode: "T0001", qrisChannel: "QRIS2" },
    );
    expect(url).toBe("https://tripay.co.id/api/transaction/create");
    expect(body.method).toBe("QRIS2");
    expect(qr).toMatchObject({ qrisString: "000201010212-qris2", gatewayOrderId: "T0001-PROD" });
  });

  test("tripayAdapter surfaces success=false errors cleanly", async () => {
    globalThis.fetch = (async (_input) =>
      jsonResponse({ success: false, message: "Invalid API Key" })) as typeof fetch;

    await expect(
      tripayAdapter.createDynamicQr(
        { orderId: "INV-TP-ERR", amount: 25000 },
        { apiKey: "bad", privateKey: "priv", merchantCode: "T0001", sandbox: true },
      ),
    ).rejects.toThrow(/Invalid API Key/);
  });

  test("ipaymuAdapter.createDynamicQr uses production URL when sandbox is false and maps all status codes", async () => {
    let url = "";
    globalThis.fetch = (async (input, init) => {
      url = String(input);
      if (url.endsWith("/payment/direct")) {
        return jsonResponse({
          Status: 200,
          Success: true,
          Data: { TransactionId: 777, QrString: "000201010212-prod-ip" },
        });
      }
      const reqBody = JSON.parse(String(init?.body));
      const statusByTx: Record<string, number> = {
        "10": 0,
        "11": -2,
        "12": 2,
        "13": 3,
        "14": 5,
        "15": 7,
      };
      return jsonResponse({
        Status: 200,
        Success: true,
        Data: { TransactionId: Number(reqBody.transactionId), Status: statusByTx[reqBody.transactionId] },
      });
    }) as typeof fetch;

    const cfg = { va: "1179000899", apiKey: "live-key", notifyUrl: "https://merchant.example/cb" };
    const qr = await ipaymuAdapter.createDynamicQr({ orderId: "INV-IP-PROD", amount: 15000 }, cfg);
    expect(url).toBe("https://my.ipaymu.com/api/v2/payment/direct");
    expect(qr.qrisString).toBe("000201010212-prod-ip");

    expect((await ipaymuAdapter.checkPaymentStatus("10", cfg)).status).toBe("pending");
    expect((await ipaymuAdapter.checkPaymentStatus("11", cfg)).status).toBe("expired");
    expect((await ipaymuAdapter.checkPaymentStatus("12", cfg)).status).toBe("cancelled");
    expect((await ipaymuAdapter.checkPaymentStatus("13", cfg)).status).toBe("refunded");
    expect((await ipaymuAdapter.checkPaymentStatus("14", cfg)).status).toBe("failed");
    expect((await ipaymuAdapter.checkPaymentStatus("15", cfg)).status).toBe("paid");
  });

  test("durianpayAdapter.createDynamicQr and refund guard", async () => {
    globalThis.fetch = (async (input) => {
      if (String(input).endsWith("/orders")) {
        return jsonResponse({ data: { id: "ord_direct_1" } });
      }
      return jsonResponse({
        type: "QRIS",
        response: {
          payment_id: "pay_direct_1",
          qr_code: "000201010212-dp-unwrapped",
          qr_string: "data:image/png;base64,AAAA",
        },
      });
    }) as typeof fetch;

    const qr = await durianpayAdapter.createDynamicQr(
      { orderId: "INV-DP-DIR", amount: 12000 },
      { apiKey: "dp_test_1" },
    );
    expect(qr).toMatchObject({
      qrisString: "000201010212-dp-unwrapped",
      qrImageUrl: "data:image/png;base64,AAAA",
      gatewayOrderId: "pay_direct_1",
    });

    await expect(durianpayAdapter.refund("pay_direct_1", { apiKey: "dp_test_1" })).rejects.toThrow(
      /options\.amount/,
    );
  });

  test("pivotAdapter.createDynamicQr uses production base URL when sandbox is false", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (input) => {
      urls.push(String(input));
      if (String(input).endsWith("/v1/access-token")) {
        return jsonResponse({ code: "00", data: { accessToken: "prod-jwt", expiresIn: "900" } });
      }
      return jsonResponse({
        code: "00",
        data: {
          id: "sess-prod-1",
          chargeDetails: [{ id: "chg-prod-1", qr: { qrContent: "000201010212-pivot-prod", acquirer: "BRI" } }],
        },
      });
    }) as typeof fetch;

    const qr = await pivotAdapter.createDynamicQr(
      { orderId: "INV-PV-PROD", amount: 20000 },
      { merchantId: "prod-m", merchantSecret: "prod-s", sandbox: false },
    );
    expect(urls).toEqual([
      "https://api.pivot-payment.com/v1/access-token",
      "https://api.pivot-payment.com/v2/payments",
    ]);
    expect(qr).toMatchObject({ qrisString: "000201010212-pivot-prod", acquirer: "BRI" });
  });
});
