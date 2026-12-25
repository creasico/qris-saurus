# Catatan provider

[English](./en/providers.md) | Bahasa Indonesia

## ShopeePay

- dideteksi dari merchant account identifier yang mengandung `shopee`
- mendukung local QRIS transformation untuk payload yang sudah ada
- untuk saat ini tidak ada adapter API standalone (`createDynamicQr()` / `checkPaymentStatus()`) karena bukti publik untuk dynamic QRIS API belum tersedia

## GoPay

- dideteksi dari merchant account identifier yang mengandung `gopay`
- mendukung local QRIS transformation untuk payload yang sudah ada
- untuk saat ini tidak ada adapter API standalone (`createDynamicQr()` / `checkPaymentStatus()`) karena flow API QRIS bisa berbeda tergantung aggregator atau gateway

## Midtrans

- dideteksi dari merchant account identifier yang mengandung `midtrans`
- mendukung local QRIS transformation untuk payload yang sudah ada
- API adapter tersedia: `midtransAdapter.createDynamicQr()` dan `midtransAdapter.checkPaymentStatus()`
- GoPay bisa dijangkau via Midtrans sebagai acquirer

## Xendit

- dideteksi dari merchant account identifier yang mengandung `xendit`
- mendukung local QRIS transformation untuk payload yang sudah ada
- API adapter tersedia: `xenditAdapter.createDynamicQr()`, `xenditAdapter.checkPaymentStatus()`, dan helper multi-method gateway
- VA direct mendukung BCA, BNI, BRI, Mandiri, dan Permata lewat Callback Virtual Account API; CIMB tetap guarded karena tidak ada mapping channel direct yang aman di adapter ini
- e-wallet direct mendukung OVO, DANA, LinkAja, dan ShopeePay lewat E-Wallet Charges API dengan channel `ID_OVO`, `ID_DANA`, `ID_LINKAJA`, dan `ID_SHOPEEPAY`
- hosted invoice tetap tersedia lewat `gateway.createCheckout()` / `gateway.createHostedCheckout()`

## Duitku

- dideteksi dari merchant account identifier yang mengandung `duitku`
- mendukung transformasi QRIS lokal untuk payload yang sudah ada
- API adapter tersedia: `duitkuAdapter.createDynamicQr()`, `duitkuAdapter.checkPaymentStatus()`, dan helper multi-method gateway
- Direct API `/v2/inquiry` memakai HMAC-SHA256: `merchantCode + merchantOrderId + paymentAmount` untuk QRIS, VA, dan e-wallet
- VA direct mendukung BCA (`BC`), BNI (`I1`), BRI (`BR`), Mandiri (`M2`), Permata (`BT`), dan CIMB (`B1`)
- e-wallet direct mendukung OVO (`OV`), ShopeePay (`SA`), DANA (`DA`), dan LinkAja (`LF`)
- webhook divalidasi dengan HMAC-SHA256 dari `merchantCode + amount + merchantOrderId` dan dicek terhadap `merchantCode` config

## DOKU

- API adapter tersedia: `dokuAdapter.createDynamicQr()`, `dokuAdapter.checkPaymentStatus()`, dan helper multi-method gateway
- memakai SNAP QRIS MPM Generate/Query dengan access token B2B RSA-SHA256
- VA direct mendukung BCA, BNI, BRI, Mandiri, Permata, dan CIMB; `virtualAccountPartnerServiceId` wajib untuk nomor VA merchant
- e-wallet direct mendukung DANA dan ShopeePay; OVO tetap guarded karena butuh binding/tokenization terpisah
- request dan webhook SNAP ditandatangani HMAC-SHA512
- webhook sebaiknya diverifikasi dengan `rawBody`, `webhookPath`, dan batas timestamp default 5 menit

## doit.id

- API adapter tersedia: `doitAdapter` (`provider: "doit"`) mendukung QRIS direct, VA direct (BNI, BRI, Mandiri, Permata, CIMB), hosted checkout (`rail: "any"`), cancel, refund, dan regenerate QR
- memakai autentikasi Bearer API key (`pb_test_` untuk sandbox, `pb_live_` untuk live) dan header `Idempotency-Key` pada POST
- VA BCA sengaja guarded (`method_unavailable` sesuai dokumentasi doit.id)
- webhook diverifikasi memakai `PayBridge-Signature: t=<unix>,v1=<hmac-sha256>` dengan batas timestamp default 5 menit

## TriPay

- API adapter tersedia: `tripayAdapter` (`provider: "tripay"`) mendukung QRIS direct (`QRIS`, `QRISC`, `QRIS2`, `QRIS_SHOPEEPAY`), VA direct (BCA, BNI, BRI, Mandiri, Permata, CIMB), dan e-wallet redirect (OVO, DANA, ShopeePay)
- pembuatan transaksi Closed Payment (`POST /transaction/create`) menandatangani `merchantCode + merchantRef + amount` dengan HMAC-SHA256 (`privateKey`)
- webhook diverifikasi memakai `X-Callback-Signature` HMAC-SHA256 atas raw JSON body dan `X-Callback-Event: payment_status`

## iPaymu

- API adapter tersedia: `ipaymuAdapter` (`provider: "ipaymu"`) mendukung QRIS direct (`paymentMethod: "qris"`, `paymentChannel: "mpm"`), VA direct (BCA, BNI, BRI, Mandiri, Permata, CIMB), dan Redirect Payment (`POST /api/v2/payment`)
- request keluar API v2 menandatangani `METHOD:va:sha256(body):apiKey` dengan HMAC-SHA256 (`apiKey`)
- pengecekan status memetakan `Data.Status` bernilai `1`, `6`, dan `7` ke `paid` sesuai dokumentasi iPaymu
- webhook diverifikasi dengan HMAC-SHA256 atas JSON key terurut memakai nomor VA merchant (`config.va`)

## Durianpay

- API adapter tersedia: `durianpayAdapter` (`provider: "durianpay"`) mendukung QRIS direct, VA direct (BCA, BNI, BRI, Mandiri, Permata, CIMB), e-wallet direct (GoPay, ShopeePay, OVO, DANA, LinkAja), Payment Link, cancel, dan refund
- memakai HTTP Basic Auth (`Base64(apiKey:)`) dengan alur dua langkah Order + Payment Charge; untuk QRIS, `qr_code` dipetakan ke EMVCo `qrisString` dan `qr_string` ke base64 `qrImageUrl`
- webhook memverifikasi `HMAC-SHA256(payment_id + "|" + amountStr, apiKey)` dan menormalisasi angka `amount` x100 dari Durianpay

## Pivot

- API adapter tersedia: `pivotAdapter` (`provider: "pivot"`) mendukung QRIS direct, VA direct (BCA, BNI, BRI, Mandiri, Permata, CIMB), e-wallet direct (DANA, ShopeePay, OVO), hosted Payment UI (`mode: "REDIRECT"`), dan cancel sesi
- autentikasi lewat OAuth client credentials (`POST /v1/access-token`) dengan `X-MERCHANT-ID` / `X-MERCHANT-SECRET` dan cache token via `tokenManager`
- webhook memverifikasi header `X-API-Key` secara constant-time

## Paper.id

- API adapter tersedia: `paperAdapter` (`provider: "paper"`) mendukung hosted PayPer checkout lewat pembuatan Sales Invoice (`POST /api/v1/store-invoice`) dan cek status (`GET /api/v1/sales-invoices/{invoiceId}`)
- pembuatan QRIS / VA / e-wallet direct di-guard dengan `ProviderCapabilityError` karena Paper.id Open API menyediakan metode pembayaran melalui halaman PayPer hosted
- mem-parsing callback Invoice Paid, Payment In (format settlement dan transaction-status), serta Static VA; karena Paper.id Open API tidak menandatangani webhook secara bawaan, pasang `callbackToken` di proxy atau rekonsiliasi via `checkPaymentStatus()`

## Strategi deteksi

Deteksi provider dilakukan dengan membaca subtag `00` pada merchant account information (`26`-`51`) lalu mencocokkannya dengan identifier yang dikenal.
