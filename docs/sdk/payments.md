# Gateway Payments

[English](../en/sdk/payments.md) | Bahasa Indonesia

Dokumen ini menjelaskan arah multi-method gateway di `qris-saurus`: **direct payments** untuk UI milik merchant dan **hosted checkout** untuk UI milik provider.

## Prinsip production

- Webhook provider adalah source of truth untuk status `paid`, bukan redirect browser atau polling frontend.
- Semua webhook harus diverifikasi dengan signature/token provider sebelum order di-update.
- SDK tidak menyediakan UI bawaan; SDK hanya menormalisasi request/response provider.
- Gunakan `createPayment()` untuk pembayaran direct API/custom UI.
- Gunakan helper typed `createQrisPayment()`, `createVirtualAccount()`, dan `createEwallet()` agar input/output lebih spesifik.
- Gunakan `createCheckout()` atau alias `createHostedCheckout()` untuk payment page/hosted UI provider.
- Simpan `gatewayOrderId`/reference provider untuk status check dan reconciliation.

## Direct payment vs hosted checkout

| Flow | Siapa yang menyediakan UI | Method | Return utama | Kapan dipakai |
| --- | --- | --- | --- | --- |
| Direct payment | Merchant/app kamu | `gateway.createPayment()` atau helper typed | `qrisString`, `vaNumber`, `deeplinkUrl`, `paymentUrl` | Checkout custom, POS, app mobile |
| Hosted checkout | Provider | `gateway.createCheckout()` / `gateway.createHostedCheckout()` | `checkoutUrl` | Integrasi cepat, provider menampilkan pilihan metode |

Flow aman:

```text
Backend create payment/checkout
        │
        ▼
Frontend tampilkan QRIS / VA / deeplink / checkoutUrl
        │
        ▼
Customer bayar
        │
        ▼
Provider kirim webhook ke backend
        │
        ▼
Backend verify signature/token
        │
        ▼
Backend update order paid/failed/expired
```

## Capability provider

Gunakan `gateway.capabilities()` sebelum menampilkan payment method ke user.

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

Jika method tidak didukung, `createPayment()` akan menolak request dengan `ProviderCapabilityError` sebelum request dikirim ke provider.

## Helper typed

Helper typed adalah wrapper di atas `createPayment()` dan `createCheckout()` supaya TypeScript langsung tahu bentuk request/result yang tepat.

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

### Virtual account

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

Hosted checkout mengembalikan URL payment page provider. Redirect user ke URL itu, tapi tetap tunggu webhook untuk update status order.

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

## Status dan webhook

```ts
const status = await gateway.status("INV-004");
console.log(status.status);
```

```ts
const result = gateway.verify(providerPayload, providerHeaders);
if (result.valid && result.status === "paid") {
  // Update order paid di database kamu.
}
```

Untuk provider yang membutuhkan raw body (misalnya DOKU SNAP), teruskan raw body melalui opsi webhook yang sudah tersedia di adapter/provider terkait.

## Sandbox smoke test

Script sandbox bersifat opt-in dan tidak berjalan otomatis di CI. Ia membuat transaksi sandbox nyata, jadi wajib set flag eksplisit.

```bash
RUN_PAYMENT_SANDBOX=true \
SANDBOX_PROVIDER=midtrans \
MIDTRANS_SERVER_KEY=SB-Mid-server-... \
bun run test:sandbox:payments
```

Provider lain memakai env config masing-masing (`XENDIT_SECRET_KEY`, `DUITKU_MERCHANT_CODE`/`DUITKU_MERCHANT_KEY`, atau `DOKU_CLIENT_ID`/`DOKU_CLIENT_SECRET`/`DOKU_PRIVATE_KEY`). Set `SANDBOX_METHODS=qris,virtual_account,ewallet,checkout` untuk smoke test channel direct; pilih channel dengan `SANDBOX_VA_BANK` dan `SANDBOX_EWALLET_CHANNEL`. DOKU VA juga membutuhkan `DOKU_VA_PARTNER_SERVICE_ID`. Xendit/DOKU/Duitku e-wallet redirect biasanya membutuhkan `SANDBOX_RETURN_URL` atau `SANDBOX_CALLBACK_URL`; OVO membutuhkan `SANDBOX_CUSTOMER_PHONE`.

## Dukungan saat ini

| Provider | QRIS direct | VA direct | E-wallet direct | Hosted checkout | Webhook verification |
| --- | --- | --- | --- | --- | --- |
| Midtrans | Ya | BCA, BNI, BRI, Permata, CIMB | GoPay, ShopeePay | Snap redirect | SHA512 notification signature |
| Xendit | Ya | BCA, BNI, BRI, Mandiri, Permata | OVO, DANA, LinkAja, ShopeePay | Invoice checkout | Callback token |
| Duitku | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | OVO, ShopeePay, DANA, LinkAja | Belum di adapter ini | HMAC-SHA256 callback signature |
| DOKU | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | DANA, ShopeePay | Belum di adapter ini | SNAP signature + timestamp window |
| doit.id | Ya | BNI, BRI, Mandiri, Permata, CIMB | Tidak tersedia (pakai QRIS) | Hosted payment page (`rail: "any"`) | `PayBridge-Signature` HMAC-SHA256 + timestamp window |
| TriPay | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | OVO, DANA, ShopeePay | Belum di adapter ini | `X-Callback-Signature` HMAC-SHA256 |
| iPaymu | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | Tidak tersedia (pakai QRIS) | Redirect payment page | Sorted-key HMAC-SHA256 dengan VA merchant |
| Durianpay | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | GoPay, ShopeePay, OVO, DANA, LinkAja | Payment Link (`is_payment_link`) | HMAC-SHA256 (`payment_id\|amount`) |
| Pivot | Ya | BCA, BNI, BRI, Mandiri, Permata, CIMB | DANA, ShopeePay, OVO | Payment Session UI (`mode: "REDIRECT"`) | Header `X-API-Key` |
| Paper.id | Via hosted checkout | Via hosted checkout | Via hosted checkout | PayPer invoice checkout | Opsional `callbackToken` (rekonsiliasi via status API) |

Catatan: Xendit VA/e-wallet direct memakai Callback Virtual Account dan E-Wallet Charges API dengan channel e-wallet `ID_OVO`, `ID_DANA`, `ID_LINKAJA`, dan `ID_SHOPEEPAY`; CIMB VA tetap guarded karena tidak ada mapping channel direct yang aman di adapter ini. Hosted invoice Xendit tetap tersedia lewat `createCheckout()`. Duitku VA dan e-wallet direct memakai Direct API `/v2/inquiry` dengan `paymentMethod` resmi (`BC`, `I1`, `BR`, `M2`, `BT`, `B1`, `OV`, `SA`, `DA`, `LF`) dan callback HMAC-SHA256 yang sama. DOKU VA direct membutuhkan `virtualAccountPartnerServiceId` / `DOKU_VA_PARTNER_SERVICE_ID` dari konfigurasi BIN merchant. DOKU e-wallet direct saat ini hanya mengaktifkan flow redirect DANA dan ShopeePay; OVO tetap guarded karena membutuhkan account binding/tokenization terpisah. doit.id VA tidak menyertakan BCA (`method_unavailable` sesuai dokumentasi resmi) dan menentukan environment dari prefix key (`pb_test_` vs `pb_live_`). Durianpay e-wallet direct membutuhkan `customerPhone` (`mobile`) dan otomatis menyertakan `items` untuk LinkAja. Pivot memakai OAuth B2B (`POST /v1/access-token`) yang di-cache via `tokenManager` dan membutuhkan `customerPhone` untuk OVO. Paper.id Open API membuat Sales Invoice (`POST /api/v1/store-invoice`) dengan tautan PayPer hosted checkout dan tidak menandatangani webhook secara bawaan — gunakan `callbackToken` di proxy atau verifikasi status lewat `gateway.status()`.

## Catatan migrasi

Jika kamu sebelumnya memakai hosted invoice Xendit untuk VA/e-wallet, `createCheckout()` tetap kompatibel. Untuk pindah ke direct method, ganti ke `createVirtualAccount()` atau `createEwallet()` dan simpan field hasil seperti `vaNumber`, `paymentUrl`, atau `deeplinkUrl`; webhook tetap menjadi sumber status final.

Duitku yang sebelumnya QRIS-only sekarang bisa memakai `createVirtualAccount()` dan `createEwallet()` lewat Direct API yang sama. Pastikan `returnUrl` dan `callbackUrl` tetap dikonfigurasi karena dipakai untuk flow e-wallet redirect dan notifikasi.

DOKU VA direct membutuhkan `virtualAccountPartnerServiceId` dari konfigurasi BIN merchant. Jika nilai ini belum tersedia, panggilan VA akan gagal cepat sebelum request provider; tambahkan nilai tersebut di config atau env `DOKU_VA_PARTNER_SERVICE_ID`.

## Referensi dokumentasi provider

- Midtrans Core API: `POST /v2/charge` untuk direct payment, termasuk QRIS, VA, GoPay, dan ShopeePay.
- Midtrans Snap: `POST /snap/v1/transactions` untuk hosted checkout (`redirect_url`).
- Xendit: Payment Request API `POST /v3/payment_requests`, Payment Links, dan callback token.
- Duitku: V2 untuk custom payment page dan POP untuk hosted payment selection; create invoice memakai HMAC-SHA256 header signature.
- DOKU: DOKU Checkout untuk hosted payment page dan Direct API/SNAP untuk direct payment; notification harus diverifikasi dengan signature resmi.
- doit.id: `POST /v1/payments`, `GET /v1/payments/{id}`, `POST /v1/payments/{id}/cancel`, `POST /v1/payments/{id}/refunds`, dan webhook `PayBridge-Signature` (`https://doit.id/docs/`).
- TriPay: Closed Payment `POST /transaction/create`, `GET /transaction/detail`, dan callback `X-Callback-Signature` HMAC-SHA256 (`https://tripay.co.id/developer`).
- iPaymu: API v2 Direct Payment `POST /api/v2/payment/direct`, Redirect Payment `POST /api/v2/payment`, `POST /api/v2/transaction`, dan callback sorted-key HMAC-SHA256 memakai VA merchant (`https://ipaymu.com/api-collection`).
- Durianpay: `POST /v1/orders`, `POST /v1/payments/charge` (`QRIS`, `VA`, `EWALLET`), `GET /v1/payments/{id}`, `PUT /v1/payments/{id}/cancel`, `POST /v1/refunds`, dan signature webhook HMAC-SHA256 (`https://docs.durianpay.id`).
- Pivot: OAuth `POST /v1/access-token`, Payment Session `POST /v2/payments`, `GET /v2/payments/{id}`, `POST /v2/payments/{id}/cancel`, dan callback `X-API-Key` (`https://pivot-payment.gitbook.io/pivot-docs/`).
- Paper.id: Sales Invoice `POST /api/v1/store-invoice` (link PayPer), `GET /api/v1/sales-invoices/{invoiceId}`, serta callback Invoice Paid / Payment In / Static VA (`https://open-api-paper-id.readme.io/reference/get-started`).
