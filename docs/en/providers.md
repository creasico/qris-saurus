# Provider Notes

English | [Bahasa Indonesia](../providers.md)

## ShopeePay

- detected from a merchant account identifier containing `shopee`
- supports local QRIS transformation for existing payloads
- there is currently no standalone API adapter (`createDynamicQr()` / `checkPaymentStatus()`) because public evidence for a dynamic QRIS API is still limited

## GoPay

- detected from a merchant account identifier containing `gopay`
- supports local QRIS transformation for existing payloads
- there is currently no standalone API adapter (`createDynamicQr()` / `checkPaymentStatus()`) because QRIS API flows can vary depending on the aggregator or gateway

## Midtrans

- detected from a merchant account identifier containing `midtrans`
- supports local QRIS transformation for existing payloads
- API adapter available: `midtransAdapter.createDynamicQr()` and `midtransAdapter.checkPaymentStatus()`
- GoPay can be reached through Midtrans as the acquirer

## Xendit

- detected from a merchant account identifier containing `xendit`
- supports local QRIS transformation for existing payloads
- API adapter available: `xenditAdapter.createDynamicQr()`, `xenditAdapter.checkPaymentStatus()`, and multi-method gateway helpers
- direct VA supports BCA, BNI, BRI, Mandiri, and Permata through the Callback Virtual Account API; CIMB remains guarded because this adapter has no safe direct channel mapping for it
- direct e-wallet supports OVO, DANA, LinkAja, and ShopeePay through the E-Wallet Charges API with `ID_OVO`, `ID_DANA`, `ID_LINKAJA`, and `ID_SHOPEEPAY`
- hosted invoices remain available through `gateway.createCheckout()` / `gateway.createHostedCheckout()`

## Duitku

- detected from a merchant account identifier containing `duitku`
- supports local QRIS transformation for existing payloads
- API adapter available: `duitkuAdapter.createDynamicQr()`, `duitkuAdapter.checkPaymentStatus()`, and multi-method gateway helpers
- Direct API `/v2/inquiry` uses HMAC-SHA256 over `merchantCode + merchantOrderId + paymentAmount` for QRIS, VA, and e-wallet
- direct VA supports BCA (`BC`), BNI (`I1`), BRI (`BR`), Mandiri (`M2`), Permata (`BT`), and CIMB (`B1`)
- direct e-wallet supports OVO (`OV`), ShopeePay (`SA`), DANA (`DA`), and LinkAja (`LF`)
- webhooks are validated with HMAC-SHA256 over `merchantCode + amount + merchantOrderId` and checked against the configured `merchantCode`

## DOKU

- API adapter available: `dokuAdapter.createDynamicQr()`, `dokuAdapter.checkPaymentStatus()`, and multi-method gateway helpers
- uses SNAP QRIS MPM Generate/Query with RSA-SHA256 B2B access tokens
- direct VA supports BCA, BNI, BRI, Mandiri, Permata, and CIMB; `virtualAccountPartnerServiceId` is required for merchant VA numbers
- direct e-wallet supports DANA and ShopeePay; OVO remains guarded because it requires separate binding/tokenization
- SNAP requests and webhooks are signed with HMAC-SHA512
- webhooks should be verified with `rawBody`, `webhookPath`, and the default 5-minute timestamp window

## doit.id

- API adapter available: `doitAdapter` (`provider: "doit"`) supporting direct QRIS, direct VA (BNI, BRI, Mandiri, Permata, CIMB), hosted checkout (`rail: "any"`), cancel, refund, and QR regeneration
- uses Bearer API key authentication (`pb_test_` for sandbox, `pb_live_` for live) and `Idempotency-Key` headers on POST requests
- BCA VA is intentionally guarded (`method_unavailable` per doit.id docs)
- webhooks are verified using `PayBridge-Signature: t=<unix>,v1=<hmac-sha256>` with a default 5-minute timestamp window

## TriPay

- API adapter available: `tripayAdapter` (`provider: "tripay"`) supporting direct QRIS (`QRIS`, `QRISC`, `QRIS2`, `QRIS_SHOPEEPAY`), direct VA (BCA, BNI, BRI, Mandiri, Permata, CIMB), and redirect e-wallet (OVO, DANA, ShopeePay)
- Closed Payment creation (`POST /transaction/create`) signs `merchantCode + merchantRef + amount` with HMAC-SHA256 (`privateKey`)
- webhooks are verified with `X-Callback-Signature` HMAC-SHA256 over the raw JSON body and `X-Callback-Event: payment_status`

## iPaymu

- API adapter available: `ipaymuAdapter` (`provider: "ipaymu"`) supporting direct QRIS (`paymentMethod: "qris"`, `paymentChannel: "mpm"`), direct VA (BCA, BNI, BRI, Mandiri, Permata, CIMB), and hosted Redirect Payment (`POST /api/v2/payment`)
- outbound API v2 requests sign `METHOD:va:sha256(body):apiKey` with HMAC-SHA256 (`apiKey`)
- status checks map `Data.Status` values `1`, `6`, and `7` to `paid` per iPaymu documentation
- webhooks are verified via sorted-key JSON HMAC-SHA256 using the merchant VA (`config.va`) as the secret key

## Durianpay

- API adapter available: `durianpayAdapter` (`provider: "durianpay"`) supporting direct QRIS, direct VA (BCA, BNI, BRI, Mandiri, Permata, CIMB), direct e-wallet (GoPay, ShopeePay, OVO, DANA, LinkAja), hosted Payment Links, cancel, and refund
- uses HTTP Basic Auth (`Base64(apiKey:)`) across a two-step Order + Payment Charge flow; QRIS maps `qr_code` to raw EMVCo `qrisString` and `qr_string` to base64 `qrImageUrl`
- webhooks verify `HMAC-SHA256(payment_id + "|" + amountStr, apiKey)` and normalize Durianpay's x100 numeric `amount`

## Pivot

- API adapter available: `pivotAdapter` (`provider: "pivot"`) supporting direct QRIS, direct VA (BCA, BNI, BRI, Mandiri, Permata, CIMB), direct e-wallet (DANA, ShopeePay, OVO), hosted Payment UI (`mode: "REDIRECT"`), and session cancellation
- authenticates via OAuth client credentials (`POST /v1/access-token`) with `X-MERCHANT-ID` / `X-MERCHANT-SECRET` and caches tokens via `tokenManager`
- webhooks verify the `X-API-Key` callback header in constant time

## Paper.id

- API adapter available: `paperAdapter` (`provider: "paper"`) supporting hosted PayPer checkout via Sales Invoice creation (`POST /api/v1/store-invoice`) and invoice status retrieval (`GET /api/v1/sales-invoices/{invoiceId}`)
- direct QRIS / VA / e-wallet creation is guarded with `ProviderCapabilityError` because Paper.id Open API exposes payment methods through the hosted PayPer checkout page
- parses Invoice Paid, Payment In (settlement and transaction-status formats), and Static VA reconciliation callbacks; since Paper.id Open API does not natively sign webhooks, configure `callbackToken` behind a proxy or reconcile via `checkPaymentStatus()`

## Detection strategy

Provider detection is performed by reading subtag `00` from the merchant account information (`26`-`51`) and matching it against known identifiers.
