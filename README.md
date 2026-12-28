# Invoice with an embedded UPI / QR Ph pay button

A free, single-page invoice maker that puts the **payment** on the invoice itself — a live
**UPI deep link** for India, a **QR Ph** code for GCash, Maya and bank apps in the
Philippines — plus a short **payment reference** that ties each payment back to its
invoice. Part of the **Open MSME** family of free tools for micro and small businesses in
**India and the Philippines**.

Live tool: <https://sreenivas-sadhu-prabhakara.github.io/invoice-embedded-upi-gcash-pay-button/>

## What it does

Enter your details, your customer's details and the lines you are billing, and the tool:

1. **Totals the invoice** — each line is quantity × rate rounded half-up to the minor unit,
   the subtotal is their sum, and the tax rate *you* enter is applied once to the subtotal.
   All money is kept in whole **paise / centavos** as integers; no floating point.
2. **Makes a payment reference** from the invoice number
   (`INV-2026-12-0042` → `INV2026120042`, 4–25 letters and digits).
3. **Builds the pay button offline.**
   - *India:* `upi://pay?pa=…&pn=…&am=…&cu=INR&tr=<reference>&tn=…` — the standard UPI
     intent link, with the exact amount and the reference. Also rendered as a QR code.
   - *Philippines:* you paste the text of the QR code your own bank or e-wallet gave you.
     The tool parses the EMV merchant-presented QR fields, verifies its **CRC-16/CCITT**
     checksum, shows you the payee name inside it, then writes an invoice-specific copy —
     amount in field **54**, reference in field **62** sub-field **05** — and recomputes
     the checksum in field **63**. Your account fields are passed through untouched.
4. **Gives you the invoice three ways** — the on-screen preview, a **link** you can send by
   WhatsApp, Viber, SMS or email (the whole invoice is encoded in the URL fragment, so it
   opens read-only with the pay button live and nothing is uploaded), and a **print / PDF**
   copy carrying the same QR code.
5. **Reconciles.** Saved invoices form a register in your browser. Paste bank-statement
   lines, SMS alerts or app notifications into *Match payments* and each line carrying a
   reference is tied to its invoice, with a check on whether the invoice total also appears
   on that line; one click marks the invoice paid.

The QR encoder (byte mode, error-correction level M, versions 1–40, mask selection) and the
EMV TLV / CRC code are implemented here in plain JavaScript and tested against the published
check values — nothing is fetched and no payment provider is contacted.

## Who it's for

Freelancers and small B2B service firms who email an invoice and then wait, because the
customer has to work out how to pay. Also useful for anyone who needs the same reference on
the invoice and on the bank line.

## The named rules it implements

| Rule / standard | What the tool does with it |
|---|---|
| **NPCI UPI deep link (UPI intent)** — `upi://pay` with `pa`, `pn`, `am`, `cu`, `tr`, `tn` | Builds the link with the payee UPI ID, payee name, exact amount, `cu=INR`, and the payment reference in `tr` (repeated in the note `tn`). Amount is written as a plain `0.00` string. |
| **BSP QR Ph** (the Philippine national QR standard, built on the **EMVCo merchant-presented QR** specification) | Parses the merchant's own QR text as EMV TLV, checks the checksum, sets transaction amount (tag **54**), writes the reference label in the additional-data field (tag **62**, sub-field **05**), and recomputes the CRC in tag **63**. Point-of-initiation (tag 01), currency (53), country (58) and the account templates (26–51) are left as the issuer wrote them. |
| **CRC-16/CCITT-FALSE** (poly `0x1021`, init `0xFFFF`), as EMVCo requires for tag 63 | Implemented and tested against the standard check value for `"123456789"` and against the EMVCo specification's own worked example. |
| **ISO 4217** currency codes | `INR` / `PHP` in the UPI link; the pasted QR's own tag 53 is never rewritten. |
| **Ease of Paying Taxes Act (RA 11976)**, in force 22 January 2024, implementing rules from 27 April 2024 — [lawphil.net](https://lawphil.net/statutes/repacts/ra2024/ra_11976_2024.html), read 22 Dec 2026 | Nothing is computed. The tool tells PH users this page is a payment request and that the BIR-registered invoice (not an official receipt) is the document that supports the sale. |
| GST (IN) / VAT (PH) | **Not** decided for you. The tax label and rate are your inputs, labelled *check current rules*. One tax line only — no CGST/SGST/IGST split, no section or form numbers. |

No rate, threshold or form number is hard-coded anywhere in this tool.

## Install and run

Static page — no build step, no dependencies, no network calls at runtime. Serve the folder:

```sh
python3 -m http.server 20216
```

Then open <http://localhost:20216/>. Opening `index.html` directly works too.

Tests (Node 18+, no packages to install):

```sh
node --test
```

## Scope and accuracy

- **It cannot confirm a payment.** Only your bank or wallet can. *Paid* is a mark you set.
- **It is not a statutory tax document.** It does not produce a GST e-invoice and it is not
  a BIR-registered invoice — keep issuing your BIR-registered invoice for each sale. Under the
  Ease of Paying Taxes Act (RA 11976) the invoice supports a sale of goods or services; an
  official receipt no longer does, and your client cannot claim input VAT on one. Treat this
  as a payment request.
- **Whether the reference reaches your statement depends on the customer's app and your
  bank.** That is why the reference is also printed on the invoice for the customer to
  type, and why matching accepts it with or without dashes and spaces.
- **Wallets differ** in how they treat an amount or reference added to a received QR code.
  Scan one invoice with your own app before you send the first one; both additions can be
  switched off.
- **Matching reads references, not amounts.** It reports whether the invoice total appears
  on the same statement line, and nothing more; it does not parse amounts or dates, and it
  never marks an invoice paid by itself.
- **The invoice link contains the invoice.** Anyone holding the link can read it. It lives
  in the URL fragment, which browsers do not send to the web server.
- **Data stays in your browser** (`localStorage`). Clearing site data erases it — use the
  backup file. There is no server and no account.
- Single tax rate, single currency per invoice, no currency conversion, no partial payments,
  no recurring invoices, no credit notes.

MIT licensed.
