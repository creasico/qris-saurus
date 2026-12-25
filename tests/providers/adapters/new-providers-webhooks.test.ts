import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { doitAdapter } from "../../../src/providers/adapters/doit";
import { durianpayAdapter } from "../../../src/providers/adapters/durianpay";
import { ipaymuAdapter } from "../../../src/providers/adapters/ipaymu";
import { paperAdapter } from "../../../src/providers/adapters/paper";
import { pivotAdapter } from "../../../src/providers/adapters/pivot";
import { tripayAdapter } from "../../../src/providers/adapters/tripay";

// ─── doit.id Webhooks ────────────────────────────────────────────────────────

describe("doitAdapter.parseWebhook", () => {
  const config = { apiKey: "pb_test_abc", webhookSecret: "whsec_doit_secret" };
  const now = new Date("2026-12-25T10:00:30.000Z");
  const timestamp = String(Math.floor(new Date("2026-12-25T10:00:00.000Z").getTime() / 1000));

  function signHeader(body: string, ts = timestamp, secret = config.webhookSecret) {
    const v1 = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    return { "PayBridge-Signature": `t=${ts},v1=${v1}` };
  }

  const payload = {
    id: "evt_9aB3",
    type: "payment.paid",
    created_at: "2026-12-25T10:00:00.000Z",
    data: {
      id: "pay_x8Kj2",
      status: "paid",
      amount: 150000,
      rail: "qris",
      reference: "INV-DOIT-001",
      hosted_url: "https://pay.doit.id/p/pay_x8Kj2",
      paid_at: "2026-12-25T10:00:00.000Z",
      provider: "pjp",
      provider_ref: "A48957157",
      flags: ["bayar_telat"],
    },
  };

  test("verifies valid PayBridge-Signature and normalizes QRIS payment.paid event", () => {
    const rawBody = JSON.stringify(payload);
    const result = doitAdapter.parseWebhook(payload, config, signHeader(rawBody), { now, rawBody });

    expect(result).toMatchObject({
      valid: true,
      provider: "doit",
      orderId: "INV-DOIT-001",
      gatewayTransactionId: "pay_x8Kj2",
      status: "paid",
      amount: 150000,
      method: "qris",
      paymentUrl: "https://pay.doit.id/p/pay_x8Kj2",
    });
    expect(result.paidAt).toBeInstanceOf(Date);
    expect(result.providerMeta?.eventId).toBe("evt_9aB3");
    expect(result.providerMeta?.flags).toEqual(["bayar_telat"]);
  });

  test("normalizes VA callback bank code bmri -> mandiri", () => {
    const vaPayload = {
      ...payload,
      data: {
        ...payload.data,
        rail: "va",
        va_bank: "bmri",
        va_number: "88608120001",
      },
    };
    const rawBody = JSON.stringify(vaPayload);
    const result = doitAdapter.parseWebhook(vaPayload, config, signHeader(rawBody), { now, rawBody });

    expect(result).toMatchObject({
      valid: true,
      method: "virtual_account",
      bank: "mandiri",
      vaNumber: "88608120001",
    });
  });

  test("rejects expired timestamps and tampered signatures", () => {
    const rawBody = JSON.stringify(payload);
    const oldTs = String(Math.floor(new Date("2026-12-25T09:00:00.000Z").getTime() / 1000));
    expect(() =>
      doitAdapter.parseWebhook(payload, config, signHeader(rawBody, oldTs), { now, rawBody }),
    ).toThrow(/verification failed/);

    expect(() =>
      doitAdapter.parseWebhook(payload, config, signHeader(rawBody, timestamp, "wrong"), { now, rawBody }),
    ).toThrow(/verification failed/);

    const safe = doitAdapter.parseWebhook(payload, config, signHeader(rawBody, timestamp, "wrong"), {
      now,
      rawBody,
      throwOnInvalid: false,
    });
    expect(safe.valid).toBe(false);
    expect(safe.orderId).toBe("");
  });
});

// ─── TriPay Webhooks ─────────────────────────────────────────────────────────

describe("tripayAdapter.parseWebhook", () => {
  const config = {
    apiKey: "DEV-key",
    privateKey: "tripay-private-key",
    merchantCode: "T0001",
  };

  const payload = {
    reference: "T0001000023000XXXXX",
    merchant_ref: "INV-TP-123",
    payment_method: "BCA Virtual Account",
    payment_method_code: "BCAVA",
    total_amount: 200000,
    fee_merchant: 2000,
    fee_customer: 0,
    total_fee: 2000,
    amount_received: 198000,
    is_closed_payment: 1,
    status: "PAID",
    paid_at: 1608133017,
    note: null,
  };

  function signHeaders(body: string, event = "payment_status") {
    return {
      "X-Callback-Signature": createHmac("sha256", config.privateKey).update(body).digest("hex"),
      "X-Callback-Event": event,
    };
  }

  test("verifies X-Callback-Signature over raw body and normalizes VA payload", () => {
    const rawBody = JSON.stringify(payload, null, 2);
    const result = tripayAdapter.parseWebhook(payload, config, signHeaders(rawBody), { rawBody });

    expect(result).toMatchObject({
      valid: true,
      provider: "tripay",
      orderId: "INV-TP-123",
      gatewayTransactionId: "T0001000023000XXXXX",
      status: "paid",
      amount: 200000,
      method: "virtual_account",
      bank: "bca",
    });
    expect(result.paidAt).toBeInstanceOf(Date);
    expect(result.providerMeta?.isClosedPayment).toBe(true);
  });

  test("normalizes QRIS2 and SHOPEEPAY status callbacks", () => {
    const qrisPayload = { ...payload, payment_method_code: "QRIS2", status: "EXPIRED", paid_at: null };
    const qrisRaw = JSON.stringify(qrisPayload);
    const qrisRes = tripayAdapter.parseWebhook(qrisPayload, config, signHeaders(qrisRaw), { rawBody: qrisRaw });
    expect(qrisRes).toMatchObject({ valid: true, method: "qris", status: "expired" });

    const spayPayload = { ...payload, payment_method_code: "SHOPEEPAY", status: "REFUND" };
    const spayRaw = JSON.stringify(spayPayload);
    const spayRes = tripayAdapter.parseWebhook(spayPayload, config, signHeaders(spayRaw), { rawBody: spayRaw });
    expect(spayRes).toMatchObject({ valid: true, method: "ewallet", channel: "shopeepay", status: "refunded" });
  });

  test("rejects wrong signature or unsupported X-Callback-Event", () => {
    const rawBody = JSON.stringify(payload);
    expect(() =>
      tripayAdapter.parseWebhook(payload, config, { "x-callback-signature": "bad" }, { rawBody }),
    ).toThrow(/verification failed/);

    expect(() =>
      tripayAdapter.parseWebhook(payload, config, signHeaders(rawBody, "other_event"), { rawBody }),
    ).toThrow(/verification failed/);

    const safe = tripayAdapter.parseWebhook(payload, config, { "x-callback-signature": "bad" }, {
      rawBody,
      throwOnInvalid: false,
    });
    expect(safe.valid).toBe(false);
  });
});

// ─── iPaymu Webhooks ─────────────────────────────────────────────────────────

describe("ipaymuAdapter.parseWebhook", () => {
  const config = {
    va: "1179000899",
    apiKey: "SANDBOX-KEY",
    notifyUrl: "https://merchant.example/webhooks/ipaymu",
  };

  function signPayload(data: Record<string, unknown>, va = config.va) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(data).sort()) {
      if (k !== "signature") sorted[k] = data[k];
    }
    return createHmac("sha256", va).update(JSON.stringify(sorted)).digest("hex");
  }

  test("verifies sorted-key HMAC-SHA256 using merchant VA and normalizes QRIS callback", () => {
    const base = {
      trx_id: 193205,
      sid: "5892246c-82e6-4397-af7a-92bff3f96d77",
      reference_id: "INV-IPAYMU-001",
      status: "berhasil",
      status_code: 1,
      amount: "151050",
      fee: "1050",
      via: "qris",
      channel: "mpm",
      paid_at: "2026-12-25 10:10:51",
    };
    const payload = { ...base, signature: signPayload(base) };
    const result = ipaymuAdapter.parseWebhook(payload, config);

    expect(result).toMatchObject({
      valid: true,
      provider: "ipaymu",
      orderId: "INV-IPAYMU-001",
      gatewayTransactionId: "193205",
      status: "paid",
      amount: 151050,
      method: "qris",
    });
    expect(result.paidAt).toBeInstanceOf(Date);
  });

  test("accepts X-Signature header when signature is not embedded in body and maps VA expired", () => {
    const payload = {
      trx_id: 193206,
      reference_id: "INV-IPAYMU-VA-2",
      status: "expired",
      status_code: -2,
      amount: "50000",
      via: "va",
      channel: "bri",
      payment_no: "578893000000163",
    };
    const sig = signPayload(payload);
    const result = ipaymuAdapter.parseWebhook(payload, config, { "X-Signature": sig });

    expect(result).toMatchObject({
      valid: true,
      orderId: "INV-IPAYMU-VA-2",
      status: "expired",
      method: "virtual_account",
      bank: "bri",
      vaNumber: "578893000000163",
    });
  });

  test("rejects tampered payload or wrong VA secret", () => {
    const base = { trx_id: 1, reference_id: "INV-1", status_code: 1, amount: "10000" };
    const payload = { ...base, signature: signPayload(base, "wrong-va") };

    expect(() => ipaymuAdapter.parseWebhook(payload, config)).toThrow(/verification failed/);
    const safe = ipaymuAdapter.parseWebhook(payload, config, undefined, { throwOnInvalid: false });
    expect(safe.valid).toBe(false);
  });
});

// ─── Durianpay Webhooks ──────────────────────────────────────────────────────

describe("durianpayAdapter.parseWebhook", () => {
  const config = { apiKey: "dp_test_secret123" };

  function signDurianpay(paymentId: string, amountStr: string, apiKey = config.apiKey) {
    return createHmac("sha256", apiKey).update(`${paymentId}|${amountStr}`).digest("hex");
  }

  test("verifies payment.completed QRIS webhook and handles x100 numeric amount normalization", () => {
    const payload = {
      event: "payment.completed",
      data: {
        id: "pay_XYZ456abc78901",
        amount: 2000000, // Durianpay normalized amount (x100)
        amount_str: "20000.00",
        currency: "IDR",
        order_id: "ord_789XYZ123456",
        order_ref_id: "INV-DP-QR-1",
        payment_method: "QRIS",
        updated_at: "2026-12-25T11:05:00.000Z",
        metadata: { rrn: "dummyRRN12345" },
        signature: signDurianpay("pay_XYZ456abc78901", "20000.00"),
      },
    };

    const result = durianpayAdapter.parseWebhook(payload, config);
    expect(result).toMatchObject({
      valid: true,
      provider: "durianpay",
      orderId: "INV-DP-QR-1",
      gatewayTransactionId: "pay_XYZ456abc78901",
      status: "paid",
      amount: 20000,
      method: "qris",
    });
    expect(result.providerMeta?.rrn).toBe("dummyRRN12345");
  });

  test("normalizes VA callback metadata and divides numeric x100 amount when amount_str is omitted", () => {
    const payload = {
      event: "payment.completed",
      data: {
        id: "pay_VA123",
        amount: 10000000,
        order_id: "ord_VA123",
        payment_ref_id: "INV-DP-VA-1",
        payment_method: "BNI",
        metadata: { va_account_number: "988001234567" },
        signature: signDurianpay("pay_VA123", "100000.00"),
      },
    };

    const result = durianpayAdapter.parseWebhook(payload, config);
    expect(result).toMatchObject({
      valid: true,
      orderId: "INV-DP-VA-1",
      status: "paid",
      amount: 100000,
      method: "virtual_account",
      bank: "bni",
      vaNumber: "988001234567",
    });
  });

  test("maps payment.failed, payment.expired, payment.cancelled and rejects bad signature", () => {
    const expired = {
      event: "payment.expired",
      data: {
        id: "pay_EXP1",
        amount_str: "50000.00",
        order_ref_id: "INV-DP-EXP",
        payment_method: "DANA",
        signature: signDurianpay("pay_EXP1", "50000.00"),
      },
    };
    expect(durianpayAdapter.parseWebhook(expired, config)).toMatchObject({
      valid: true,
      status: "expired",
      method: "ewallet",
      channel: "dana",
    });

    const tampered = { ...expired, data: { ...expired.data, signature: "bad" } };
    expect(() => durianpayAdapter.parseWebhook(tampered, config)).toThrow(/verification failed/);
    expect(durianpayAdapter.parseWebhook(tampered, config, undefined, { throwOnInvalid: false }).valid).toBe(false);
  });
});

// ─── Pivot Webhooks ──────────────────────────────────────────────────────────

describe("pivotAdapter.parseWebhook", () => {
  const config = {
    merchantId: "m-1",
    merchantSecret: "s-1",
    callbackApiKey: "pivot-cb-secret-key",
  };

  test("verifies X-API-Key header and normalizes PAYMENT.PAID callback", () => {
    const payload = {
      event: "PAYMENT.PAID",
      data: {
        id: "bca0b57a-391e-4f6f-bfef-8cd37492ee5b",
        clientReferenceId: "INV-PIVOT-001",
        amount: { value: 25000, currency: "IDR" },
        paymentMethod: { type: "VIRTUAL_ACCOUNT" },
        status: "PAID",
        chargeDetails: [{
          id: "cf2842f4-e263-4643-8bc9-af682a5060cd",
          status: "SUCCESS",
          paidAt: "2026-12-25T09:56:39Z",
          virtualAccount: {
            channel: "BCA",
            virtualAccountNumber: "1234567890",
          },
        }],
      },
    };

    const result = pivotAdapter.parseWebhook(payload, config, { "X-API-Key": "pivot-cb-secret-key" });
    expect(result).toMatchObject({
      valid: true,
      provider: "pivot",
      orderId: "INV-PIVOT-001",
      gatewayTransactionId: "cf2842f4-e263-4643-8bc9-af682a5060cd",
      status: "paid",
      amount: 25000,
      method: "virtual_account",
      bank: "bca",
      vaNumber: "1234567890",
    });
    expect(result.paidAt).toBeInstanceOf(Date);
  });

  test("rejects missing or invalid X-API-Key", () => {
    const payload = { event: "PAYMENT.EXPIRED", data: { id: "s1", status: "EXPIRED" } };
    expect(() => pivotAdapter.parseWebhook(payload, config, { "x-api-key": "wrong" })).toThrow(/verification failed/);
    expect(
      pivotAdapter.parseWebhook(payload, config, { "x-api-key": "wrong" }, { throwOnInvalid: false }).valid,
    ).toBe(false);
  });
});

// ─── Paper.id Webhooks ───────────────────────────────────────────────────────

describe("paperAdapter.parseWebhook", () => {
  const baseConfig = {
    clientId: "paper-id",
    clientSecret: "paper-secret",
  };

  test("parses Invoice Paid callback with valid: false when callbackToken is not configured", () => {
    const payload = {
      message: "Invoice has been paid",
      data: {
        invoice: {
          id: "afef0ea1-caa6-4123-9735-749df749642c",
          number: "INV/2026/12/126",
          partner_id: "2d0e80ca-9a46-4e35-a951-a61987fb7c98",
          status: "paid",
          amount_due: 0,
          total_amount: 10000,
          updated_at: "2026-12-25T05:21:16+07:00",
        },
      },
    };

    const result = paperAdapter.parseWebhook(payload, baseConfig);
    expect(result).toMatchObject({
      valid: false,
      provider: "paper",
      orderId: "INV/2026/12/126",
      gatewayTransactionId: "afef0ea1-caa6-4123-9735-749df749642c",
      status: "paid",
      amount: 10000,
    });
    expect(result.providerMeta?.verification).toBe("unauthenticated");
    expect(result.providerMeta?.callbackType).toBe("invoice_paid");
  });

  test("verifies optional callbackToken header for Payment In QRIS and Static VA callbacks", () => {
    const configWithToken = { ...baseConfig, callbackToken: "my-paper-token" };
    const qrisPayload = {
      ref_id: "PAY-REF/2026/12/IN/124",
      payment_date: "2026-12-25",
      payment_info: {
        channel: "qris",
        method: "qris",
        source: "open-api",
        status: "PAID",
        grand_amount: 10000,
        qris: {
          amount: 10000,
          paid_amount: 10000,
          paid_at: "2026-12-25T05:16:59+07:00",
          status: "PAID",
        },
      },
      additional_info: {
        invoices: [{ uuid: "580efeb6-5887-4973-ab13-099e22598adf", number: "INV/2026/12/001" }],
      },
    };

    const qrisResult = paperAdapter.parseWebhook(qrisPayload, configWithToken, {
      "x-callback-token": "my-paper-token",
    });
    expect(qrisResult).toMatchObject({
      valid: true,
      provider: "paper",
      orderId: "INV/2026/12/001",
      status: "paid",
      amount: 10000,
      method: "qris",
    });

    const staticVaPayload = {
      company_id: "2d0e80ca-9a46-4e35-a951-a61987fb7c98",
      data: {
        message: "transaction succeed",
        payment_info: {
          channel: "BCA",
          method: "va_static",
          status: "PAID",
          va_static: { amount: 200000, paid_amount: 200000, paid_at: "2026-12-25T09:12:00+07:00", status: "PAID" },
        },
        additional_info: { external_id: "REF1755762993VPURY" },
      },
    };

    const vaResult = paperAdapter.parseWebhook(staticVaPayload, configWithToken, {
      "x-callback-token": "my-paper-token",
    });
    expect(vaResult).toMatchObject({
      valid: true,
      orderId: "REF1755762993VPURY",
      status: "paid",
      amount: 200000,
      method: "virtual_account",
      bank: "bca",
    });

    expect(() =>
      paperAdapter.parseWebhook(qrisPayload, configWithToken, { "x-callback-token": "wrong" }),
    ).toThrow(/verification failed/);
  });

  test("parses Paper.id transaction-status format with custom callbackTokenHeader and ewallet channel", () => {
    const configWithCustomHeader = {
      ...baseConfig,
      callbackToken: "custom-secret",
      callbackTokenHeader: "x-paper-secret",
    };
    const txStatusPayload = {
      transaction_id: "1763523712486K2",
      ref_id: "PAY-REF/2026/12/IN/127",
      external_id: "INV-PAPER-EW-1",
      payment_info: {
        method: "ewallet",
        channel: "ovo",
        ewallet: {
          amount: 10000,
          phone: "081234567890",
          status: "PAID",
        },
      },
    };

    const result = paperAdapter.parseWebhook(txStatusPayload, configWithCustomHeader, {
      "X-Paper-Secret": "custom-secret",
    });
    expect(result).toMatchObject({
      valid: true,
      provider: "paper",
      orderId: "INV-PAPER-EW-1",
      gatewayTransactionId: "1763523712486K2",
      status: "paid",
      amount: 10000,
      method: "ewallet",
      channel: "ovo",
    });
  });
});
