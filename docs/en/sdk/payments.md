# Gateway Payments

English | [Bahasa Indonesia](../../sdk/payments.md)

This document explains the multi-method gateway direction in `qris-saurus`: **direct payments** for merchant-owned UI and **hosted checkout** for provider-owned UI.

## Production Principles

- Provider webhooks are the source of truth for `paid`, not browser redirects or frontend polling.
- Always verify provider webhook signatures/tokens before updating orders.
- The SDK does not ship a payment UI; it normalizes provider requests and responses.
- Use `createPayment()` for direct API/custom UI payments.
- Use typed helpers `createQrisPayment()`, `createVirtualAccount()`, and `createEwallet()` for more specific input/output types.
- Use `createCheckout()` or the `createHostedCheckout()` alias for provider-hosted payment pages.
- Store `gatewayOrderId`/provider references for status checks and reconciliation.

## Direct Payment vs Hosted Checkout

| Flow | Payment UI owner | Method | Main return value | Use case |
| --- | --- | --- | --- | --- |
| Direct payment | Your merchant/app UI | `gateway.createPayment()` or typed helpers | `qrisString`, `vaNumber`, `deeplinkUrl`, `paymentUrl` | Custom checkout, POS, mobile app |
| Hosted checkout | Provider | `gateway.createCheckout()` / `gateway.createHostedCheckout()` | `checkoutUrl` | Fast integration, provider shows payment choices |

Safe flow:

```text
Backend creates payment/checkout
        │
        ▼
Frontend displays QRIS / VA / deeplink / checkoutUrl
        │
        ▼
Customer pays
        │
        ▼
Provider sends webhook to backend
        │
        ▼
Backend verifies signature/token
        │
        ▼
Backend updates order paid/failed/expired
```

## Provider Capabilities

Use `gateway.capabilities()` before showing payment methods to users.

```ts
gateway.configure({
  provider: "midtrans",
  serverKey: process.env.MIDTRANS_SERVER_KEY!,
  sandbox: true,
});

const capabilities = gateway.capabilities();
console.log(capabilities.virtualAccount?.banks);
console.log(capabilities.ewallet?.channels);
```

If a method is not supported, `createPayment()` rejects with `ProviderCapabilityError` before sending any request to the provider.

## Typed Helpers

Typed helpers wrap `createPayment()` and `createCheckout()` so TypeScript knows the exact request/result shape.

```ts
const qris = await gateway.createQrisPayment({ orderId: "INV-001", amount: 50_000 });
const va = await gateway.createVirtualAccount({ orderId: "INV-002", amount: 50_000, bank: "bca" });
const ewallet = await gateway.createEwallet({ orderId: "INV-003", amount: 50_000, channel: "gopay" });
const checkout = await gateway.createHostedCheckout({ orderId: "INV-004", amount: 50_000 });

console.log(qris.qrisString);
console.log(va.vaNumber);
console.log(ewallet.deeplinkUrl ?? ewallet.paymentUrl);
console.log(checkout.checkoutUrl);
```

## createPayment()

### QRIS

```ts
const payment = await gateway.createPayment({
  method: "qris",
  orderId: "INV-001",
  amount: 50_000,
  notificationUrl: "https://merchant.example/webhooks/midtrans",
});

if (payment.method === "qris") {
  console.log(payment.qrisString);
  console.log(payment.qrImageUrl);
}
```

### Virtual Account

```ts
const payment = await gateway.createPayment({
  method: "virtual_account",
  orderId: "INV-002",
  amount: 50_000,
  bank: "bca",
  customerName: "Syakirin Amin",
  customerEmail: "akrinmin@gmail.com",
});

if (payment.method === "virtual_account") {
  console.log(payment.bank);
  console.log(payment.vaNumber);
}
```

### E-wallet

```ts
const payment = await gateway.createPayment({
  method: "ewallet",
  orderId: "INV-003",
  amount: 50_000,
  channel: "gopay",
  callbackUrl: "https://merchant.example/payments/callback",
});

if (payment.method === "ewallet") {
  console.log(payment.deeplinkUrl);
  console.log(payment.paymentUrl);
}
```

## createCheckout()

Hosted checkout returns the provider payment page URL. Redirect the user to this URL, but still wait for the webhook before updating the order status.

```ts
const checkout = await gateway.createCheckout({
  orderId: "INV-004",
  amount: 75_000,
  enabledMethods: ["qris", "virtual_account", "ewallet"],
  customerEmail: "customer@example.com",
  notificationUrl: "https://merchant.example/webhooks/midtrans",
});

console.log(checkout.checkoutUrl);
```

## Status and Webhooks

```ts
const status = await gateway.status("INV-004");
console.log(status.status);
```

```ts
const result = gateway.verify(providerPayload, providerHeaders);
if (result.valid && result.status === "paid") {
  // Update the order as paid in your database.
}
```

For providers that require the raw body, such as DOKU SNAP, pass the raw body through the existing webhook options for that provider/adapter.

## Sandbox Smoke Test

The sandbox script is opt-in and does not run in CI by default. It creates real sandbox transactions, so the explicit flag is required.

```bash
RUN_PAYMENT_SANDBOX=true \
SANDBOX_PROVIDER=midtrans \
MIDTRANS_SERVER_KEY=SB-Mid-server-... \
bun run test:sandbox:payments
```

Other providers use their own env config (`XENDIT_SECRET_KEY`, `DUITKU_MERCHANT_CODE`/`DUITKU_MERCHANT_KEY`, or `DOKU_CLIENT_ID`/`DOKU_CLIENT_SECRET`/`DOKU_PRIVATE_KEY`). Set `SANDBOX_METHODS=qris,virtual_account,ewallet,checkout` to smoke test direct channels; choose channels with `SANDBOX_VA_BANK` and `SANDBOX_EWALLET_CHANNEL`. DOKU VA also requires `DOKU_VA_PARTNER_SERVICE_ID`. Xendit/DOKU/Duitku redirect e-wallets usually require `SANDBOX_RETURN_URL` or `SANDBOX_CALLBACK_URL`; OVO requires `SANDBOX_CUSTOMER_PHONE`.

## Current Support

| Provider | Direct QRIS | Direct VA | Direct e-wallet | Hosted checkout | Webhook verification |
| --- | --- | --- | --- | --- | --- |
| Midtrans | Yes | BCA, BNI, BRI, Permata, CIMB | GoPay, ShopeePay | Snap redirect | SHA512 notification signature |
| Xendit | Yes | BCA, BNI, BRI, Mandiri, Permata | OVO, DANA, LinkAja, ShopeePay | Invoice checkout | Callback token |
| Duitku | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | OVO, ShopeePay, DANA, LinkAja | Not yet in this adapter | HMAC-SHA256 callback signature |
| DOKU | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | DANA, ShopeePay | Not yet in this adapter | SNAP signature + timestamp window |
| doit.id | Yes | BNI, BRI, Mandiri, Permata, CIMB | Not exposed (use QRIS) | Hosted payment page (`rail: "any"`) | `PayBridge-Signature` HMAC-SHA256 + timestamp window |
| TriPay | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | OVO, DANA, ShopeePay | Not yet in this adapter | `X-Callback-Signature` HMAC-SHA256 |
| iPaymu | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | Not exposed (use QRIS) | Redirect payment page | Sorted-key HMAC-SHA256 with merchant VA |
| Durianpay | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | GoPay, ShopeePay, OVO, DANA, LinkAja | Payment Link (`is_payment_link`) | HMAC-SHA256 (`payment_id\|amount`) |
| Pivot | Yes | BCA, BNI, BRI, Mandiri, Permata, CIMB | DANA, ShopeePay, OVO | Payment Session UI (`mode: "REDIRECT"`) | `X-API-Key` callback header |
| Paper.id | Via hosted checkout | Via hosted checkout | Via hosted checkout | PayPer invoice checkout | Optional `callbackToken` header (reconcile via status API) |

Note: Xendit direct VA/e-wallet uses the Callback Virtual Account and E-Wallet Charges APIs with e-wallet channel codes `ID_OVO`, `ID_DANA`, `ID_LINKAJA`, and `ID_SHOPEEPAY`; CIMB VA remains guarded because this adapter has no safe direct channel mapping for it. Xendit hosted invoices remain available through `createCheckout()`. Duitku direct VA and e-wallet use the `/v2/inquiry` Direct API with official `paymentMethod` codes (`BC`, `I1`, `BR`, `M2`, `BT`, `B1`, `OV`, `SA`, `DA`, `LF`) and the same HMAC-SHA256 callback verification. DOKU direct VA requires `virtualAccountPartnerServiceId` / `DOKU_VA_PARTNER_SERVICE_ID` from the merchant BIN configuration. DOKU direct e-wallet currently enables only DANA and ShopeePay redirect flows; OVO remains guarded because it requires separate account binding/tokenization. doit.id VA excludes BCA (`method_unavailable` per doit.id docs) and routes environment by key prefix (`pb_test_` vs `pb_live_`). Durianpay direct e-wallet requires `customerPhone` (`mobile`) and automatically includes order `items` for LinkAja. Pivot uses OAuth B2B access tokens (`POST /v1/access-token`) cached via `tokenManager` and requires `customerPhone` for OVO. Paper.id Open API creates Sales Invoices (`POST /api/v1/store-invoice`) with hosted PayPer checkout links (`payper_payment_method_url` / `payper_url`) and does not natively sign webhooks — configure `callbackToken` behind a proxy or confirm payment status via `gateway.status()`.

## Migration Notes

If you previously used Xendit hosted invoices for VA/e-wallet, `createCheckout()` remains compatible. To move to direct methods, switch to `createVirtualAccount()` or `createEwallet()` and persist result fields such as `vaNumber`, `paymentUrl`, or `deeplinkUrl`; webhooks remain the final status source.

Duitku was previously QRIS-only in this adapter and now supports `createVirtualAccount()` and `createEwallet()` through the same Direct API. Keep `returnUrl` and `callbackUrl` configured because they are used by e-wallet redirects and notifications.

DOKU direct VA requires `virtualAccountPartnerServiceId` from the merchant BIN configuration. If it is missing, VA calls fail fast before contacting the provider; add it to config or env `DOKU_VA_PARTNER_SERVICE_ID`.

## Provider Documentation References

- Midtrans Core API: `POST /v2/charge` for direct payments, including QRIS, VA, GoPay, and ShopeePay.
- Midtrans Snap: `POST /snap/v1/transactions` for hosted checkout (`redirect_url`).
- Xendit: Payment Request API `POST /v3/payment_requests`, Payment Links, and callback token.
- Duitku: V2 for custom payment pages and POP for hosted payment selection; create invoice uses HMAC-SHA256 header signature.
- DOKU: DOKU Checkout for hosted payment pages and Direct API/SNAP for direct payments; notifications must be verified with the official signature.
- doit.id: `POST /v1/payments`, `GET /v1/payments/{id}`, `POST /v1/payments/{id}/cancel`, `POST /v1/payments/{id}/refunds`, and `PayBridge-Signature` webhooks (`https://doit.id/docs/`).
- TriPay: Closed Payment `POST /transaction/create`, `GET /transaction/detail`, and `X-Callback-Signature` HMAC-SHA256 callbacks (`https://tripay.co.id/developer`).
- iPaymu: API v2 Direct Payment `POST /api/v2/payment/direct`, Redirect Payment `POST /api/v2/payment`, `POST /api/v2/transaction`, and sorted-key VA HMAC-SHA256 callbacks (`https://ipaymu.com/api-collection`).
- Durianpay: `POST /v1/orders`, `POST /v1/payments/charge` (`QRIS`, `VA`, `EWALLET`), `GET /v1/payments/{id}`, `PUT /v1/payments/{id}/cancel`, `POST /v1/refunds`, and HMAC-SHA256 callback signatures (`https://docs.durianpay.id`).
- Pivot: OAuth `POST /v1/access-token`, Payment Session `POST /v2/payments`, `GET /v2/payments/{id}`, `POST /v2/payments/{id}/cancel`, and `X-API-Key` callbacks (`https://pivot-payment.gitbook.io/pivot-docs/`).
- Paper.id: Sales Invoice `POST /api/v1/store-invoice` (PayPer payment links), `GET /api/v1/sales-invoices/{invoiceId}`, and Invoice Paid / Payment In / Static VA callbacks (`https://open-api-paper-id.readme.io/reference/get-started`).
