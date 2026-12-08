/* Invoice with embedded UPI / QR Ph pay button — pure logic, no DOM, no network.
   Money is BigInt minor units (paise / centavos). Quantities are BigInt thousandths.
   Tax rates are BigInt basis points (1800n = 18.00%). Dates are ISO "YYYY-MM-DD" strings.
   Works as a browser global (window.PayInvoice) and as a CommonJS module for node --test. */
(function (root) {
  "use strict";

  var MARKETS = {
    IN: { currency: "INR", symbol: "₹", taxIdLabel: "GSTIN", title: "Invoice" },
    PH: { currency: "PHP", symbol: "₱", taxIdLabel: "TIN", title: "Billing Statement" }
  };
  var MAX_LINES = 100;
  var REF_MAX = 25; // fits both a UPI `tr` and an EMV reference label (62-05)

  // ---------- numbers & money ----------

  // Non-negative decimal string -> BigInt with `dp` decimals. "" -> 0n; invalid/negative -> null.
  function parseScaled(text, dp) {
    var t = String(text == null ? "" : text).trim().replace(/,/g, "");
    if (t === "") return 0n;
    var m = /^(\d*)(?:\.(\d*))?$/.exec(t);
    if (!m || (m[1] === "" && !m[2])) return null;
    var frac = m[2] || "";
    var v = BigInt((m[1] || "0") + (frac + "0".repeat(dp)).slice(0, dp));
    if (frac.length > dp && frac.charCodeAt(dp) >= 53) v += 1n; // half-up on first dropped digit
    return v;
  }
  function parseMoney(t) { return parseScaled(t, 2); } // rupees/pesos -> minor units
  function parseQty(t) { return parseScaled(t, 3); }   // -> thousandths
  function parseRate(t) { return parseScaled(t, 2); }  // percent -> basis points

  // Integer division rounded half up; n >= 0, d > 0.
  function divRound(n, d) { return (n * 2n + d) / (2n * d); }

  // Minor units -> "17700.00": the plain form UPI `am` and EMV tag 54 expect.
  function amountString(minor) {
    var s = minor.toString().padStart(3, "0");
    return s.slice(0, -2) + "." + s.slice(-2);
  }
  // Indian grouping for INR (1,23,456.50), thousands for PHP (123,456.50).
  function formatMoney(minor, market) {
    var s = amountString(minor), whole = s.slice(0, -3), frac = s.slice(-3);
    if (market === "IN" && whole.length > 3) {
      whole = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + whole.slice(-3);
    } else {
      whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }
    return (MARKETS[market] || MARKETS.IN).symbol + whole + frac;
  }
  function formatQty(milli) {
    var s = milli.toString().padStart(4, "0");
    return (s.slice(0, -3) + "." + s.slice(-3)).replace(/\.?0+$/, "");
  }
  function formatRate(bp) {
    return amountString(bp).replace(/\.?0+$/, "") + "%";
  }

  // ---------- invoice arithmetic ----------

  // inv.lines = [{desc, qty, rate}] as typed. A blank quantity counts as 1; fully blank rows are skipped.
  // Each line is rounded to the minor unit, then tax is rounded once on the subtotal.
  function computeInvoice(inv) {
    var errors = [], lines = [], subtotal = 0n;
    (inv.lines || []).forEach(function (l, i) {
      var desc = String(l.desc || "").trim(), qtyText = String(l.qty || "").trim(), rateText = String(l.rate || "").trim();
      if (!desc && !qtyText && !rateText) return;
      var qty = qtyText === "" ? 1000n : parseQty(qtyText), rate = parseMoney(rateText);
      if (qty == null) { errors.push("Line " + (i + 1) + ": quantity is not a number."); qty = 0n; }
      if (rate == null) { errors.push("Line " + (i + 1) + ": rate is not an amount."); rate = 0n; }
      if (!desc) errors.push("Line " + (i + 1) + ": add a description.");
      var amount = divRound(qty * rate, 1000n);
      subtotal += amount;
      lines.push({ desc: desc, qty: qty, rate: rate, amount: amount });
    });
    var taxBp = parseRate(inv.taxRate);
    if (taxBp == null) { errors.push("Tax rate is not a number."); taxBp = 0n; }
    var tax = divRound(subtotal * taxBp, 10000n);
    if (!lines.length) errors.push("Add at least one line.");
    return { lines: lines, subtotal: subtotal, taxBp: taxBp, tax: tax, total: subtotal + tax, errors: errors };
  }

  // ---------- payment reference ----------

  // "INV-2026-12-0042" -> "INV2026120042". Letters and digits only so it survives every
  // payment rail; when too long the tail is kept, because that is where the serial sits.
  function makeReference(invoiceNo) {
    return String(invoiceNo || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(-REF_MAX);
  }
  function validReference(ref) { return /^[A-Z0-9]{4,25}$/.test(String(ref || "")); }

  // "INV-2026-12-0042" -> "INV-2026-12-0043" (zero padding kept); no trailing digits -> "<no>-2".
  function nextNumber(no) {
    var m = /^(.*?)(\d+)$/.exec(String(no || ""));
    if (!m) return no ? no + "-2" : "INV-0001";
    return m[1] + (BigInt(m[2]) + 1n).toString().padStart(m[2].length, "0");
  }

  // ---------- UPI (India) ----------

  // Virtual payment address: handle@provider.
  function validVpa(s) { return /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,63}$/.test(String(s || "")); }

  // UPI deep link: pa = payee address, pn = payee name, am = amount, cu = currency,
  // tr = transaction reference, tn = note. The note repeats the reference because some
  // apps show the payee only the note.
  function upiUri(p) {
    var e = encodeURIComponent;
    return "upi://pay?pa=" + e(p.pa).replace(/%40/g, "@") + "&pn=" + e(p.pn) +
      "&am=" + amountString(p.amount) + "&cu=INR&tr=" + e(p.ref) + "&tn=" + e("Invoice " + p.ref);
  }

  // ---------- EMV merchant-presented QR (QR Ph, Philippines) ----------

  // "000201..." -> [{tag, value}]. Every field is 2-digit tag + 2-digit length + value.
  // shortcut: lengths are counted in characters, fine for the ASCII fields real codes use.
  function tlvParse(s) {
    var out = [], i = 0;
    while (i < s.length) {
      var head = s.slice(i, i + 4);
      if (!/^\d{4}$/.test(head)) throw new Error("Not a payment QR code: unreadable field at position " + (i + 1) + ".");
      var len = Number(head.slice(2)), value = s.slice(i + 4, i + 4 + len);
      if (value.length < len) throw new Error("The code text is cut short (field " + head.slice(0, 2) + ").");
      out.push({ tag: head.slice(0, 2), value: value });
      i += 4 + len;
    }
    return out;
  }
  function tlvBuild(items) {
    return items.map(function (it) {
      if (it.value.length > 99) throw new Error("Field " + it.tag + " is longer than 99 characters.");
      return it.tag + String(it.value.length).padStart(2, "0") + it.value;
    }).join("");
  }
  // CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over the UTF-8 bytes, as 4 hex digits.
  function crc16(str) {
    var crc = 0xFFFF;
    new TextEncoder().encode(str).forEach(function (b) {
      crc ^= b << 8;
      for (var i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    });
    return crc.toString(16).toUpperCase().padStart(4, "0");
  }
  function tlvGet(items, tag) {
    for (var i = 0; i < items.length; i++) if (items[i].tag === tag) return items[i].value;
    return "";
  }
  // Replace a field, or insert it in ascending tag order.
  function tlvSet(items, tag, value) {
    var i;
    for (i = 0; i < items.length; i++) if (items[i].tag === tag) { items[i].value = value; return; }
    for (i = 0; i < items.length && items[i].tag < tag; i++) { /* find the slot */ }
    items.splice(i, 0, { tag: tag, value: value });
  }

  // Read and check the text of a payment QR code. Never throws.
  function parseEmvQr(payload) {
    var s = String(payload || "").trim(), r = {
      ok: false, errors: [], text: s, items: [], name: "", city: "", country: "", currency: "",
      amount: "", initiation: "", schemes: []
    };
    if (!s) { r.errors.push("Paste the text of your QR Ph code."); return r; }
    try { r.items = tlvParse(s); } catch (e) { r.errors.push(e.message); return r; }
    var last = r.items[r.items.length - 1];
    if (r.items[0].tag !== "00" || r.items[0].value !== "01") r.errors.push("Not a payment QR code: it does not start with the format indicator 000201.");
    if (last.tag !== "63" || last.value.length !== 4) r.errors.push("The code text has no checksum at the end (field 63) — copy the whole text.");
    else if (crc16(s.slice(0, -4)) !== last.value.toUpperCase()) r.errors.push("Checksum does not match — a character was changed or lost while copying.");
    r.name = tlvGet(r.items, "59"); r.city = tlvGet(r.items, "60");
    r.country = tlvGet(r.items, "58"); r.currency = tlvGet(r.items, "53");
    r.amount = tlvGet(r.items, "54"); r.initiation = tlvGet(r.items, "01");
    r.items.forEach(function (it) { // merchant account templates carry a scheme identifier in sub-field 00
      if (it.tag >= "26" && it.tag <= "51") {
        try { var g = tlvGet(tlvParse(it.value), "00"); if (g) r.schemes.push(g); } catch (e) { /* opaque account data */ }
      }
    });
    if (!r.name) r.errors.push("The code has no payee name (field 59).");
    r.ok = r.errors.length === 0;
    return r;
  }

  // Make an invoice-specific code from the seller's own static code: mark it dynamic (01 = 12),
  // set the amount (54) and/or the reference label (62-05), then recompute the checksum (63).
  // The account fields issued by the seller's bank or wallet are carried over untouched.
  function invoiceQr(payload, opts) {
    var p = parseEmvQr(payload);
    if (!p.ok) throw new Error(p.errors[0]);
    var amount = opts && opts.amount != null ? opts.amount : null, ref = (opts && opts.reference) || "";
    if (amount == null && !ref) return p.text;
    var items = p.items.slice(0, -1).map(function (it) { return { tag: it.tag, value: it.value }; });
    tlvSet(items, "01", "12");
    if (amount != null) {
      var am = amountString(amount);
      if (am.length > 13) throw new Error("Amount is too large for a QR code.");
      tlvSet(items, "54", am);
    }
    if (ref) {
      var extra = tlvGet(items, "62"), sub = extra ? tlvParse(extra) : [];
      tlvSet(sub, "05", ref);
      tlvSet(items, "62", tlvBuild(sub));
    }
    var body = tlvBuild(items) + "6304";
    return body + crc16(body);
  }

  // ---------- pay block for an invoice ----------

  // Everything the pay button needs, or the list of problems that stop it being shown.
  function payInfo(inv, totals) {
    var problems = [], ref = String(inv.ref || ""), out;
    if (!validReference(ref)) problems.push("Payment reference must be 4-25 letters and digits.");
    if (totals.total <= 0n) problems.push("Invoice total is zero — nothing to pay.");
    if (inv.market === "PH") {
      var q = inv.qr || {}, parsed = parseEmvQr(q.payload);
      problems = problems.concat(parsed.errors);
      if (parsed.ok && parsed.currency !== "608") problems.push("This code is not in Philippine pesos (currency field 53 is " + (parsed.currency || "missing") + ").");
      out = { kind: "qrph", payee: parsed.name, parsed: parsed, embedsAmount: !!q.amount, embedsRef: !!q.reference, payload: "" };
      if (!problems.length) {
        try { out.payload = invoiceQr(q.payload, { amount: q.amount ? totals.total : null, reference: q.reference ? ref : "" }); }
        catch (e) { problems.push(e.message); }
      }
    } else {
      var u = inv.upi || {}, pn = String(u.pn || "").trim() || String((inv.seller || {}).name || "").trim();
      if (!validVpa(u.pa)) problems.push("Enter your UPI ID in the form name@bank.");
      if (!pn) problems.push("Enter the payee name shown to the customer.");
      out = { kind: "upi", payee: pn, vpa: String(u.pa || ""), payload: "" };
      if (!problems.length) out.payload = upiUri({ pa: u.pa, pn: pn, amount: totals.total, ref: ref });
    }
    out.ok = problems.length === 0; out.problems = problems; out.ref = ref; out.amount = totals.total;
    return out;
  }

  // ---------- invoice shape, share link ----------

  function str(v, max) { return typeof v === "string" ? v.slice(0, max) : ""; }

  // Coerce untrusted data (a share link, an imported backup, old local storage) into a clean invoice.
  function normalizeInvoice(o) {
    if (!o || typeof o !== "object" || o.v !== 1 || !MARKETS[o.market]) throw new Error("Not an invoice this tool understands.");
    var s = o.seller || {}, c = o.customer || {}, u = o.upi || {}, q = o.qr || {};
    return {
      v: 1, market: o.market, title: str(o.title, 60), number: str(o.number, 40), date: str(o.date, 10), due: str(o.due, 10),
      seller: { name: str(s.name, 120), address: str(s.address, 400), taxId: str(s.taxId, 40), contact: str(s.contact, 160) },
      customer: { name: str(c.name, 120), address: str(c.address, 400) },
      lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, MAX_LINES).map(function (l) {
        l = l || {};
        return { desc: str(l.desc, 300), qty: str(l.qty, 20), rate: str(l.rate, 20) };
      }),
      taxLabel: str(o.taxLabel, 40), taxRate: str(o.taxRate, 10), notes: str(o.notes, 1000), ref: str(o.ref, REF_MAX),
      upi: { pa: str(u.pa, 320), pn: str(u.pn, 99) },
      qr: { payload: str(q.payload, 600), amount: q.amount !== false, reference: q.reference !== false }
    };
  }

  // The invoice as the customer gets it: the other market's payment details are left out.
  function forShare(inv) {
    var n = normalizeInvoice(inv);
    if (n.market === "IN") n.qr = { payload: "", amount: true, reference: true }; else n.upi = { pa: "", pn: "" };
    return n;
  }
  // Invoice -> URL-fragment-safe text (base64url of UTF-8 JSON) and back.
  function encodeShare(inv) {
    var bin = "";
    new TextEncoder().encode(JSON.stringify(forShare(inv))).forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decodeShare(text) {
    try {
      var bin = atob(String(text).replace(/-/g, "+").replace(/_/g, "/"));
      var bytes = Uint8Array.from(bin, function (ch) { return ch.charCodeAt(0); });
      return normalizeInvoice(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch (e) {
      throw new Error("This invoice link is damaged or incomplete. Ask the sender for a fresh link.");
    }
  }

  // ---------- reconciliation ----------

  // Find invoice references in pasted statement lines, SMS or app notifications.
  // A reference matches when it equals one word of the line, or several neighbouring words joined
  // ("inv-2026-12-0042" -> INV2026120042), so INV1 never matches inside INV12.
  // refs: array of reference strings. Returns [{ line, refs: [matched...] }] for every non-blank line.
  function matchPayments(text, refs) {
    var known = new Set(refs.filter(validReference));
    return String(text || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (line) {
      var words = line.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean), found = [];
      for (var i = 0; i < words.length; i++) {
        var cand = "";
        for (var j = i; j < words.length && cand.length + words[j].length <= REF_MAX; j++) {
          cand += words[j];
          if (known.has(cand) && found.indexOf(cand) === -1) found.push(cand);
        }
      }
      return { line: line, refs: found };
    });
  }

  // Does the invoice total appear as a number on this statement line? ("20,250.00", "20250", "20250.0")
  function lineHasAmount(line, minor) {
    return (String(line).replace(/,/g, "").match(/\d+(?:\.\d{1,2})?/g) || []).some(function (n) { return parseMoney(n) === minor; });
  }

  // ---------- sample data ----------

  // A filled-in example. The payee details are deliberately not real: the UPI handle "@example"
  // and the QR participant "SAMPLEONLY" do not exist, so nobody can pay a stranger by accident.
  function sampleInvoice(market, today) {
    var qrBody = tlvBuild([
      { tag: "00", value: "01" }, { tag: "01", value: "11" },
      { tag: "27", value: tlvBuild([{ tag: "00", value: "com.p2pqrpay" }, { tag: "01", value: "SAMPLEONLY" }]) },
      { tag: "52", value: "0000" }, { tag: "53", value: "608" }, { tag: "58", value: "PH" },
      { tag: "59", value: "SAMPLE STUDIO" }, { tag: "60", value: "QUEZON CITY" }
    ]) + "6304";
    var ph = market === "PH", no = "INV-" + String(today || "2026-01-01").slice(0, 7) + "-0042";
    return normalizeInvoice({
      v: 1, market: ph ? "PH" : "IN", title: MARKETS[ph ? "PH" : "IN"].title, number: no, date: today || "", due: "",
      seller: {
        name: "Sample Studio", address: ph ? "Unit 4, Example Building\nQuezon City" : "12 Example Road\nBengaluru 560001",
        taxId: "", contact: "hello@sample-studio.example"
      },
      customer: { name: ph ? "Example Trading Corp." : "Example Traders Pvt Ltd", address: ph ? "Makati City" : "Pune 411001" },
      lines: [
        { desc: "Brand identity design", qty: "1", rate: ph ? "18000" : "15000" },
        { desc: "Revisions (hours)", qty: "2.5", rate: ph ? "900" : "1200" }
      ],
      taxLabel: "", taxRate: "", notes: "SAMPLE — the payee details on this example are not real.", ref: makeReference(no),
      upi: { pa: "sample.studio@example", pn: "Sample Studio" },
      qr: { payload: qrBody + crc16(qrBody), amount: true, reference: true }
    });
  }

  var api = {
    MARKETS: MARKETS, MAX_LINES: MAX_LINES,
    parseMoney: parseMoney, parseQty: parseQty, parseRate: parseRate, divRound: divRound,
    amountString: amountString, formatMoney: formatMoney, formatQty: formatQty, formatRate: formatRate,
    computeInvoice: computeInvoice, makeReference: makeReference, validReference: validReference, nextNumber: nextNumber,
    validVpa: validVpa, upiUri: upiUri,
    tlvParse: tlvParse, tlvBuild: tlvBuild, crc16: crc16, parseEmvQr: parseEmvQr, invoiceQr: invoiceQr,
    payInfo: payInfo, normalizeInvoice: normalizeInvoice, forShare: forShare, encodeShare: encodeShare, decodeShare: decodeShare,
    matchPayments: matchPayments, lineHasAmount: lineHasAmount, sampleInvoice: sampleInvoice
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PayInvoice = api;
})(typeof window !== "undefined" ? window : globalThis);
