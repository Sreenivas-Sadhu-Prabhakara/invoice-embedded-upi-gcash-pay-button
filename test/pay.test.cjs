"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../assets/pay.js");

// EMVCo's published merchant-presented QR example; its checksum is A13A.
const EMV_EXAMPLE = "00020101021229300012D156000000000510A93FO3230Q31280012D15600000001030812345678520441115802CN5914BEST TRANSPORT6007BEIJING64200002ZH0104最佳运输0202北京540523.7253031565502016233030412340603***0708A60086670902ME91320016A0112233449988770708123456786304A13A";

function invoice(over) {
  return Object.assign(P.sampleInvoice("IN", "2026-12-08"), over || {});
}

test("money parsing is exact and rounds half up", () => {
  assert.equal(P.parseMoney("1,23,456.50"), 12345650n);
  assert.equal(P.parseMoney("0.1"), 10n);
  assert.equal(P.parseMoney(".5"), 50n);
  assert.equal(P.parseMoney("10.005"), 1001n);
  assert.equal(P.parseMoney("10.004"), 1000n);
  assert.equal(P.parseMoney(""), 0n);
  assert.equal(P.parseMoney("-5"), null);
  assert.equal(P.parseMoney("12abc"), null);
  assert.equal(P.parseMoney("."), null);
  assert.equal(P.parseQty("2.5"), 2500n);
  assert.equal(P.parseRate("18"), 1800n);
});

test("money formatting: Indian grouping for INR, thousands for PHP", () => {
  assert.equal(P.formatMoney(12345650n, "IN"), "₹1,23,456.50");
  assert.equal(P.formatMoney(1234567890n, "IN"), "₹1,23,45,678.90");
  assert.equal(P.formatMoney(99950n, "IN"), "₹999.50");
  assert.equal(P.formatMoney(12345650n, "PH"), "₱123,456.50");
  assert.equal(P.formatMoney(5n, "PH"), "₱0.05");
  assert.equal(P.amountString(1770000n), "17700.00");
  assert.equal(P.amountString(7n), "0.07");
  assert.equal(P.formatQty(2500n), "2.5");
  assert.equal(P.formatQty(10000n), "10");
  assert.equal(P.formatRate(1800n), "18%");
  assert.equal(P.formatRate(1250n), "12.5%");
});

test("invoice totals: line rounding, then one tax rounding on the subtotal", () => {
  const t = P.computeInvoice({
    lines: [
      { desc: "Design", qty: "1", rate: "15000" },
      { desc: "Hours", qty: "2.5", rate: "1200" },
      { desc: "Odd", qty: "0.333", rate: "100.01" }, // 33.30333 -> 33.30
      { desc: "", qty: "", rate: "" }                // blank row ignored
    ],
    taxRate: "18"
  });
  assert.deepEqual(t.errors, []);
  assert.deepEqual(t.lines.map((l) => l.amount), [1500000n, 300000n, 3330n]);
  assert.equal(t.subtotal, 1803330n);
  assert.equal(t.tax, 324599n); // 18% of 18033.30 = 3245.994 -> 3245.99
  assert.equal(t.total, 2127929n);
});

test("invoice totals: 0.1 + 0.2 style sums stay exact; blank qty counts as 1", () => {
  const t = P.computeInvoice({ lines: [{ desc: "a", qty: "", rate: "0.10" }, { desc: "b", qty: "1", rate: "0.20" }], taxRate: "" });
  assert.equal(t.total, 30n);
  assert.equal(t.lines[0].qty, 1000n);
});

test("invoice totals report bad input instead of guessing", () => {
  const t = P.computeInvoice({ lines: [{ desc: "x", qty: "two", rate: "1e3" }, { desc: "", qty: "1", rate: "5" }], taxRate: "abc" });
  assert.equal(t.errors.length, 4);
  assert.equal(t.total, 500n);
  assert.match(P.computeInvoice({ lines: [], taxRate: "" }).errors[0], /at least one line/);
});

test("payment reference: letters and digits only, tail kept when long", () => {
  assert.equal(P.makeReference("INV-2026-12-0042"), "INV2026120042");
  assert.equal(P.makeReference("inv/26-27 #7"), "INV26277");
  assert.equal(P.makeReference("A".repeat(30) + "0042").length, 25);
  assert.ok(P.makeReference("A".repeat(30) + "0042").endsWith("0042"));
  assert.ok(P.validReference("INV2026120042"));
  assert.ok(!P.validReference("INV"));
  assert.ok(!P.validReference("inv-1234"));
  assert.ok(!P.validReference("X".repeat(26)));
});

test("next invoice number keeps prefix and zero padding", () => {
  assert.equal(P.nextNumber("INV-2026-12-0042"), "INV-2026-12-0043");
  assert.equal(P.nextNumber("A-0999"), "A-1000");
  assert.equal(P.nextNumber("9"), "10");
  assert.equal(P.nextNumber("DRAFT"), "DRAFT-2");
  assert.equal(P.nextNumber(""), "INV-0001");
});

test("UPI ID validation", () => {
  assert.ok(P.validVpa("asha.design@okhdfcbank"));
  assert.ok(P.validVpa("9876543210@ybl"));
  assert.ok(!P.validVpa("asha.design"));
  assert.ok(!P.validVpa("asha design@okaxis"));
  assert.ok(!P.validVpa("@okaxis"));
  assert.ok(!P.validVpa("a@b@c"));
});

test("UPI deep link carries payee, exact amount, currency and reference", () => {
  const uri = P.upiUri({ pa: "asha.design@okhdfcbank", pn: "Asha & Co Design", amount: 1770000n, ref: "INV2026120042" });
  assert.ok(uri.startsWith("upi://pay?pa=asha.design@okhdfcbank&"));
  const q = new URL(uri).searchParams;
  assert.equal(q.get("pa"), "asha.design@okhdfcbank");
  assert.equal(q.get("pn"), "Asha & Co Design"); // & is escaped, not a parameter break
  assert.equal(q.get("am"), "17700.00");
  assert.equal(q.get("cu"), "INR");
  assert.equal(q.get("tr"), "INV2026120042");
  assert.equal(q.get("tn"), "Invoice INV2026120042");
  assert.ok(!uri.includes(" "));
});

test("CRC-16/CCITT-FALSE matches the standard check value and EMVCo's example", () => {
  assert.equal(P.crc16("123456789"), "29B1");
  assert.equal(P.crc16(EMV_EXAMPLE.slice(0, -4)), "A13A");
  assert.equal(P.crc16(""), "FFFF");
});

test("TLV round-trips and rejects malformed text", () => {
  const items = P.tlvParse(EMV_EXAMPLE);
  assert.equal(items[0].tag, "00");
  assert.equal(items[items.length - 1].tag, "63");
  assert.equal(P.tlvBuild(items), EMV_EXAMPLE);
  assert.throws(() => P.tlvParse("0002"), /cut short/);
  assert.throws(() => P.tlvParse("hello world"), /Not a payment QR/);
  assert.throws(() => P.tlvBuild([{ tag: "59", value: "x".repeat(100) }]), /longer than 99/);
});

test("parseEmvQr reads the payee and catches copy errors", () => {
  const ok = P.parseEmvQr("  " + EMV_EXAMPLE + "\n");
  assert.ok(ok.ok);
  assert.equal(ok.name, "BEST TRANSPORT");
  assert.equal(ok.city, "BEIJING");
  assert.equal(ok.country, "CN");
  assert.equal(ok.currency, "156");
  assert.equal(ok.amount, "23.72");
  assert.deepEqual(ok.schemes, ["D15600000000", "D15600000001"]);

  const typo = P.parseEmvQr(EMV_EXAMPLE.replace("BEST", "BESX"));
  assert.ok(!typo.ok);
  assert.match(typo.errors[0], /Checksum does not match/);
  assert.match(P.parseEmvQr(EMV_EXAMPLE.slice(0, -8)).errors[0], /no checksum/);
  assert.match(P.parseEmvQr("").errors[0], /Paste/);
  assert.ok(!P.parseEmvQr("https://example.com/pay").ok);
  assert.ok(!P.parseEmvQr("upi://pay?pa=a@b").ok);
});

test("invoiceQr sets amount and reference, keeps account fields, recomputes the checksum", () => {
  const base = P.sampleInvoice("PH", "2026-12-08").qr.payload;
  const before = P.parseEmvQr(base);
  assert.ok(before.ok);
  assert.equal(before.initiation, "11");
  assert.equal(before.amount, "");

  const out = P.invoiceQr(base, { amount: 2025000n, reference: "INV2026120042" });
  const after = P.parseEmvQr(out);
  assert.ok(after.ok, after.errors.join("; "));
  assert.equal(after.initiation, "12");
  assert.equal(after.amount, "20250.00");
  assert.equal(after.name, before.name);
  assert.deepEqual(after.schemes, ["com.p2pqrpay"]);
  const get = (items, tag) => (items.find((i) => i.tag === tag) || {}).value;
  assert.equal(get(after.items, "27"), get(before.items, "27")); // account data untouched
  assert.deepEqual(P.tlvParse(get(after.items, "62")), [{ tag: "05", value: "INV2026120042" }]);
  // tags stay in ascending order with the checksum last
  const tags = after.items.map((i) => i.tag);
  assert.deepEqual(tags, tags.slice().sort());
  assert.equal(tags[tags.length - 1], "63");
});

test("invoiceQr: options are independent; existing fields are replaced, not duplicated", () => {
  const base = P.sampleInvoice("PH", "2026-12-08").qr.payload;
  assert.equal(P.invoiceQr(base, {}), base);
  const amountOnly = P.parseEmvQr(P.invoiceQr(base, { amount: 100n }));
  assert.equal(amountOnly.amount, "1.00");
  assert.ok(!amountOnly.items.some((i) => i.tag === "62"));
  const refOnly = P.parseEmvQr(P.invoiceQr(base, { reference: "ABCD1234" }));
  assert.equal(refOnly.amount, "");
  assert.equal(refOnly.initiation, "12");

  // EMVCo's example already has 54 and 62 (with 05 = "***"): both must be replaced in place
  const redo = P.parseEmvQr(P.invoiceQr(EMV_EXAMPLE, { amount: 9900n, reference: "INV0007" }));
  assert.ok(redo.ok);
  assert.equal(redo.amount, "99.00");
  assert.equal(redo.items.filter((i) => i.tag === "54").length, 1);
  const extra = P.tlvParse(redo.items.find((i) => i.tag === "62").value);
  assert.deepEqual(extra.map((i) => i.tag), ["03", "05", "06", "07", "09"]);
  assert.equal(extra.find((i) => i.tag === "05").value, "INV0007");

  assert.throws(() => P.invoiceQr("garbage", { amount: 1n }));
  assert.throws(() => P.invoiceQr(base, { amount: 10n ** 13n }), /too large/);
});

test("payInfo (India): UPI link for the invoice total, or the reasons it cannot be made", () => {
  const inv = invoice();
  const t = P.computeInvoice(inv);
  assert.equal(t.total, 1800000n);
  const pay = P.payInfo(inv, t);
  assert.ok(pay.ok, pay.problems.join("; "));
  assert.equal(pay.kind, "upi");
  assert.equal(new URL(pay.payload).searchParams.get("am"), "18000.00");
  assert.equal(new URL(pay.payload).searchParams.get("tr"), "INV2026120042");

  const bad = P.payInfo(invoice({ upi: { pa: "not-a-vpa", pn: "" }, ref: "x" }), t);
  assert.ok(!bad.ok);
  assert.equal(bad.payload, "");
  assert.equal(bad.problems.length, 2);
  assert.match(P.payInfo(inv, P.computeInvoice({ lines: [], taxRate: "" })).problems[0], /total is zero/);
});

test("payInfo (Philippines): QR Ph code with amount and reference, honouring the switches", () => {
  const inv = P.sampleInvoice("PH", "2026-12-08");
  const t = P.computeInvoice(inv);
  assert.equal(t.total, 2025000n);
  const pay = P.payInfo(inv, t);
  assert.ok(pay.ok, pay.problems.join("; "));
  assert.equal(pay.kind, "qrph");
  assert.equal(pay.payee, "SAMPLE STUDIO");
  assert.equal(P.parseEmvQr(pay.payload).amount, "20250.00");

  inv.qr.amount = false; inv.qr.reference = false;
  assert.equal(P.payInfo(inv, t).payload, inv.qr.payload); // code passed through exactly as issued

  inv.qr.payload = EMV_EXAMPLE; // valid code, but in yuan
  assert.match(P.payInfo(inv, t).problems.join(" "), /not in Philippine pesos/);
  inv.qr.payload = "";
  assert.ok(!P.payInfo(inv, t).ok);
});

test("share link round-trips an invoice, including non-ASCII text", () => {
  const inv = invoice({ notes: "धन्यवाद · Salamat ₱ ₹ — “quotes”" });
  inv.customer.name = "Señor Niño Enterprises";
  const code = P.encodeShare(inv);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  const back = P.decodeShare(code);
  assert.equal(back.notes, inv.notes);
  assert.equal(back.customer.name, "Señor Niño Enterprises");
  assert.deepEqual(P.computeInvoice(back).total, P.computeInvoice(inv).total);
  assert.equal(P.payInfo(back, P.computeInvoice(back)).payload, P.payInfo(inv, P.computeInvoice(inv)).payload);
});

test("share link leaves out the other market's payment details", () => {
  const inv = invoice();
  inv.qr.payload = P.sampleInvoice("PH").qr.payload;
  assert.equal(P.decodeShare(P.encodeShare(inv)).qr.payload, "");
  const ph = P.sampleInvoice("PH", "2026-12-08");
  ph.upi.pa = "private@bank";
  assert.equal(P.decodeShare(P.encodeShare(ph)).upi.pa, "");
});

test("share link decoding treats its input as untrusted", () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.throws(() => P.decodeShare("%%%"), /damaged/);
  assert.throws(() => P.decodeShare(enc({ v: 2, market: "IN" })), /damaged/);
  assert.throws(() => P.decodeShare(enc({ v: 1, market: "US" })), /damaged/);
  assert.throws(() => P.decodeShare(enc(null)), /damaged/);
  assert.throws(() => P.decodeShare(P.encodeShare(invoice()).slice(0, 40)), /damaged/);
  const odd = P.decodeShare(enc({
    v: 1, market: "IN", title: { toString: 1 }, number: 42, seller: "x", customer: null,
    lines: new Array(500).fill({ desc: "d".repeat(5000), qty: 1, rate: [] }), ref: "R".repeat(90), href: "javascript:alert(1)"
  }));
  assert.equal(odd.title, "");
  assert.equal(odd.number, "");
  assert.equal(odd.seller.name, "");
  assert.equal(odd.lines.length, P.MAX_LINES);
  assert.equal(odd.lines[0].desc.length, 300);
  assert.equal(odd.lines[0].qty, "");
  assert.equal(odd.ref.length, 25);
  assert.ok(!("href" in odd));
});

test("matchPayments ties statement lines back to invoices by reference", () => {
  const refs = ["INV2026120042", "INV2026120043", "INV1", "INV12345"];
  const text = [
    "UPI/CR/434512345678/RAHUL TRADERS/HDFC/INV2026120042/Payment",
    "GCash: You have received PHP 20,250.00 from J*** D. Msg: inv-2026-12-0043",
    "NEFT CR 000123 SALARY",
    "",
    "upi inv12345 thanks, also Invoice INV 2026 12 0042",
    "INV20261200421 and XINV2026120042"
  ].join("\n");
  const out = P.matchPayments(text, refs);
  assert.equal(out.length, 5); // blank line dropped
  assert.deepEqual(out[0].refs, ["INV2026120042"]);
  assert.deepEqual(out[1].refs, ["INV2026120043"]);
  assert.deepEqual(out[2].refs, []);
  assert.deepEqual(out[3].refs, ["INV12345", "INV2026120042"]);
  assert.deepEqual(out[4].refs, []); // longer look-alikes are not matches
});

test("matchPayments ignores references too short to be safe", () => {
  assert.deepEqual(P.matchPayments("paid INV1 today", ["INV1"])[0].refs, ["INV1"]);
  assert.deepEqual(P.matchPayments("paid 42 today", ["42"])[0].refs, []);
});

test("sample invoices are complete and payable in form, with payees that do not exist", () => {
  for (const m of ["IN", "PH"]) {
    const inv = P.sampleInvoice(m, "2026-12-08");
    const t = P.computeInvoice(inv);
    assert.deepEqual(t.errors, []);
    assert.ok(P.payInfo(inv, t).ok);
    assert.equal(inv.number, "INV-2026-12-0042");
  }
  assert.ok(P.sampleInvoice("IN").upi.pa.endsWith("@example"));
});

test("lineHasAmount finds the invoice total on a statement line in its usual spellings", () => {
  assert.ok(P.lineHasAmount("You have received PHP 20,250.00 from J*** D.", 2025000n));
  assert.ok(P.lineHasAmount("UPI/CR/4345/INV2026120042 18000", 1800000n));
  assert.ok(P.lineHasAmount("Rs.18000.5 credited", 1800050n));
  assert.ok(!P.lineHasAmount("PHP 20,250.00 received", 2025001n));
  assert.ok(!P.lineHasAmount("ref INV2026120042 only", 1800000n));
  assert.ok(!P.lineHasAmount("", 0n));
});
