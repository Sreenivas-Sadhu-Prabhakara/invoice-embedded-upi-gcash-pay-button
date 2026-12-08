/* Invoice with embedded pay button — DOM wiring. All arithmetic and payload building lives in
   pay.js, the QR symbol in qr.js. No network calls; everything is kept in this browser.
   Every piece of invoice text reaches the page through textContent, never as HTML. */
(function () {
  "use strict";
  var P = window.PayInvoice, Q = window.OMQR;
  var KEY = "omsme-payinvoice-v1";
  // Links made while the tool runs from a file or localhost point at the hosted copy, so a customer can open them.
  var HOSTED = "https://sreenivas-sadhu-prabhakara.github.io/invoice-embedded-upi-gcash-pay-button/";
  var $ = function (id) { return document.getElementById(id); };

  // el("td", {class:"num"}, "text", childNode, ...) — strings become text nodes.
  function el(tag, attrs) {
    var n = document.createElement(tag), k;
    for (k in attrs || {}) if (attrs[k] != null && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c != null && c !== false) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function niceDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || "";
    var m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return +iso.slice(8) + " " + (m[+iso.slice(5, 7) - 1] || "?") + " " + iso.slice(0, 4);
  }
  function say(msg) { $("status").textContent = msg; }

  // ---------- state ----------

  function blank(market) {
    return P.normalizeInvoice({
      v: 1, market: market, title: P.MARKETS[market].title, number: "INV-0001", date: today(),
      lines: [{ desc: "", qty: "", rate: "" }], ref: "INV0001"
    });
  }
  var state = { draft: blank("IN"), register: [] };

  // Untrusted in both directions: local storage can hold an older shape, a backup file can hold anything.
  function adopt(raw) {
    var next = { draft: blank("IN"), register: [] };
    try { next.draft = P.normalizeInvoice(raw.draft); } catch (e) { /* keep the blank draft */ }
    (Array.isArray(raw.register) ? raw.register : []).forEach(function (r) {
      try { next.register.push({ inv: P.normalizeInvoice(r.inv), paid: typeof r.paid === "string" ? r.paid.slice(0, 10) : "" }); }
      catch (e) { /* skip a row that is not an invoice */ }
    });
    if (!next.draft.lines.length) next.draft.lines.push({ desc: "", qty: "", rate: "" });
    return next;
  }
  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(KEY) || "null");
      if (raw) state = adopt(raw);
    } catch (e) { /* unreadable storage: start fresh */ }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { say("Could not save in this browser (storage is full or blocked). Download a backup before closing."); }
  }

  // ---------- QR drawing ----------

  var SVG = "http://www.w3.org/2000/svg", QUIET = 4;
  function qrSvg(qr, label) {
    var n = qr.size + QUIET * 2, svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 " + n + " " + n);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
    svg.setAttribute("shape-rendering", "crispEdges");
    var bg = document.createElementNS(SVG, "rect");
    bg.setAttribute("width", n); bg.setAttribute("height", n); bg.setAttribute("fill", "#fff");
    var path = document.createElementNS(SVG, "path");
    path.setAttribute("d", Q.svgPath(qr, QUIET)); path.setAttribute("fill", "#000");
    svg.appendChild(bg); svg.appendChild(path);
    return svg;
  }
  function download(blob, name) {
    var a = el("a", { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function saveQrPng(qr, name) {
    var scale = 10, n = (qr.size + QUIET * 2) * scale, c = el("canvas", { width: n, height: n }), g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, n, n);
    g.fillStyle = "#000";
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) if (qr.modules[y][x]) g.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
    }
    c.toBlob(function (b) { if (b) download(b, name); }, "image/png");
  }
  function copyText(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    else done(false);
  }

  // ---------- the invoice document ----------

  function shareUrl(inv) {
    var local = location.protocol === "file:" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    return (local ? HOSTED : location.origin + location.pathname) + "#i=" + P.encodeShare(inv);
  }

  function payBox(inv, pay, editing) {
    var money = P.formatMoney(pay.amount, inv.market);
    if (!pay.ok) {
      if (!editing) return el("div", { class: "errors" }, "The sender has not finished the payment details on this invoice. Ask them how to pay.");
      var ul = el("ul");
      pay.problems.forEach(function (p) { ul.appendChild(el("li", null, p)); });
      return el("div", { class: "errors" }, "The pay button will appear when this is sorted out:", ul);
    }
    var qr = Q.encode(pay.payload), upi = pay.kind === "upi";
    var side = el("div", { class: "payside" },
      el("div", { class: "payk" }, upi ? "Pay by UPI" : "Pay by QR Ph"),
      el("div", { class: "payv" }, money));
    var saveBtn = el("button", { type: "button", class: upi ? "btn ghost small" : "btn primary paybtn noprint" }, upi ? "Save QR image" : "Save QR image to pay");
    saveBtn.addEventListener("click", function () { saveQrPng(qr, "pay-" + pay.ref + ".png"); });
    var copyBtn = el("button", { type: "button", class: "btn ghost small" }, "Copy reference");
    copyBtn.addEventListener("click", function () {
      copyText(pay.ref, function (ok) { copyBtn.textContent = ok ? "Copied" : pay.ref; });
    });

    var meta = el("dl", { class: "paymeta" });
    function row(k, v, mono) { meta.appendChild(el("dt", null, k)); meta.appendChild(el("dd", mono ? { class: "mono" } : null, v)); }
    if (upi) {
      // The href is rebuilt here from validated fields; a link never supplies its own URL.
      side.appendChild(el("a", { class: "btn primary paybtn", href: pay.payload }, "Pay " + money + " with a UPI app"));
      row("Pay to", pay.payee); row("UPI ID", pay.vpa, true); row("Reference", pay.ref, true);
      side.appendChild(meta);
      side.appendChild(el("p", { class: "fine" }, "On a phone the button opens your UPI app with the amount filled in. On a computer or on paper, scan the code with any UPI app. Check the payee name in your app before you pay."));
      side.appendChild(el("div", { class: "btnrow tight noprint" }, saveBtn, copyBtn));
    } else {
      side.appendChild(saveBtn);
      row("Pay to", pay.payee);
      row("Amount", pay.embedsAmount ? money : money + " — type this in your app");
      row("Reference", pay.embedsRef ? pay.ref : pay.ref + " — type this as the message", true);
      side.appendChild(meta);
      side.appendChild(el("p", { class: "fine" }, "Scan with GCash, Maya or any bank app that reads QR Ph. Paying from this phone? Save the QR image, then use your app's upload-QR option. Check the payee name in your app before you pay."));
      side.appendChild(el("div", { class: "btnrow tight noprint" }, copyBtn));
    }
    return el("section", { class: "paybox", "aria-label": "Payment" },
      el("div", { class: "qr" }, qrSvg(qr, "QR code to pay " + money + " to " + pay.payee)), side);
  }

  function renderDoc(host, inv, editing) {
    var t = P.computeInvoice(inv), pay = P.payInfo(inv, t), mk = P.MARKETS[inv.market], s = inv.seller, c = inv.customer;
    var fm = function (v) { return P.formatMoney(v, inv.market); };

    var meta = el("dl", { class: "docmeta" });
    [["No.", inv.number], ["Date", niceDate(inv.date)], ["Pay by", niceDate(inv.due)], ["Reference", inv.ref]].forEach(function (r) {
      if (r[1]) { meta.appendChild(el("dt", null, r[0])); meta.appendChild(el("dd", null, r[1])); }
    });
    var head = el("header", { class: "dochead" },
      el("div", null,
        el("h3", { class: "doctitle" }, inv.title || mk.title),
        el("div", { class: "sellername" }, s.name || (editing ? "Your business name" : "")),
        s.address && el("div", { class: "addr" }, s.address),
        s.taxId && el("div", { class: "dk" }, mk.taxIdLabel + ": " + s.taxId),
        s.contact && el("div", { class: "dk" }, s.contact)),
      meta);

    var body = el("tbody");
    t.lines.forEach(function (l) {
      body.appendChild(el("tr", null,
        el("td", null, l.desc), el("td", { class: "num" }, P.formatQty(l.qty)),
        el("td", { class: "num" }, fm(l.rate)), el("td", { class: "num" }, fm(l.amount))));
    });
    var table = el("table", { class: "breakdown doctable" },
      el("thead", null, el("tr", null,
        el("th", { scope: "col" }, "Description"), el("th", { scope: "col", class: "num" }, "Qty"),
        el("th", { scope: "col", class: "num" }, "Rate"), el("th", { scope: "col", class: "num" }, "Amount"))),
      body);

    var tot = el("tbody");
    if (t.tax > 0n || t.taxBp > 0n) {
      tot.appendChild(el("tr", null, el("td", null, "Subtotal"), el("td", { class: "num" }, fm(t.subtotal))));
      tot.appendChild(el("tr", null, el("td", null, (inv.taxLabel || "Tax") + " " + P.formatRate(t.taxBp)), el("td", { class: "num" }, fm(t.tax))));
    }
    tot.appendChild(el("tr", { class: "total" }, el("td", null, "Total due"), el("td", { class: "num" }, fm(t.total))));

    clear(host).appendChild(el("article", { class: "doc" },
      head,
      el("div", { class: "parties" },
        el("div", { class: "dk" }, "Bill to"),
        el("div", null, el("b", null, c.name || (editing ? "Customer name" : ""))),
        c.address && el("div", { class: "addr" }, c.address)),
      el("div", { class: "tablewrap" }, table),
      el("table", { class: "breakdown totals" }, tot),
      payBox(inv, pay, editing),
      inv.notes && el("p", { class: "docnotes" }, inv.notes),
      pay.ok && el("p", { class: "fine weblink" },
        el("a", { href: editing ? shareUrl(inv) : location.href, rel: "noopener" }, "Open this invoice on the web"),
        " — the pay button works there.")));
    return { totals: t, pay: pay };
  }

  // ---------- customer view (page opened from an invoice link) ----------

  function route() {
    var m = /^#i=(.+)$/.exec(location.hash);
    document.body.classList.toggle("viewing", !!m);
    $("viewer").hidden = !m;
    if (!m) { document.title = baseTitle; return; }
    try {
      var inv = P.decodeShare(m[1]);
      renderDoc($("viewdoc"), inv, false);
      document.title = (inv.title || "Invoice") + " " + inv.number + " · " + inv.seller.name;
    } catch (e) {
      clear($("viewdoc")).appendChild(el("div", { class: "errors", role: "alert" }, e.message));
    }
    window.scrollTo(0, 0);
  }

  // ---------- editor ----------

  function getPath(o, path) { return path.split(".").reduce(function (a, k) { return a[k]; }, o); }
  function setPath(o, path, v) {
    var ks = path.split("."), last = ks.pop();
    ks.reduce(function (a, k) { return a[k]; }, o)[last] = v;
  }

  function lineRow(l, i) {
    function cell(f, label, mode) {
      return el("td", null, el("input", { type: "text", "data-i": i, "data-f": f, value: l[f], "aria-label": label + ", line " + (i + 1), inputmode: mode, maxlength: f === "desc" ? 300 : 20 }));
    }
    return el("tr", null, cell("desc", "Description"), cell("qty", "Quantity", "decimal"), cell("rate", "Rate", "decimal"),
      el("td", null, el("button", { type: "button", class: "btn ghost rm", "data-rm": i, "aria-label": "Remove line " + (i + 1), disabled: state.draft.lines.length === 1 }, "×")));
  }
  function fillLines() {
    var body = clear($("lines"));
    state.draft.lines.forEach(function (l, i) { body.appendChild(lineRow(l, i)); });
    $("add-line").disabled = state.draft.lines.length >= P.MAX_LINES;
  }
  // Push the whole draft into the form (after load, market switch, new, example, open, restore).
  function fillForm() {
    var d = state.draft, mk = P.MARKETS[d.market];
    document.querySelectorAll("#form [data-k]").forEach(function (inp) {
      var v = getPath(d, inp.getAttribute("data-k"));
      if (inp.type === "checkbox") inp.checked = !!v; else inp.value = v;
    });
    document.querySelectorAll("[data-market]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-market") === d.market));
    });
    $("pay-in").hidden = d.market !== "IN";
    $("pay-ph").hidden = d.market !== "PH";
    $("taxid-lab").textContent = mk.taxIdLabel;
    document.querySelectorAll(".cursym").forEach(function (n) { n.textContent = mk.symbol; });
    fillLines();
  }

  function render() {
    var d = state.draft, out = renderDoc($("preview"), d, true);
    var box = $("formerrors"), errs = out.totals.errors;
    box.hidden = !errs.length;
    clear(box);
    if (errs.length) {
      var ul = el("ul");
      errs.forEach(function (e) { ul.appendChild(el("li", null, e)); });
      box.appendChild(document.createTextNode("Check the lines:")); box.appendChild(ul);
    }
    var sum = clear($("qrsummary"));
    sum.className = "summary";
    if (d.market === "PH" && d.qr.payload.trim()) {
      var q = P.parseEmvQr(d.qr.payload);
      if (q.ok) {
        sum.textContent = "Code reads fine. Payee: " + q.name + (q.city ? ", " + q.city : "") +
          " · country " + (q.country || "?") + " · currency " + (q.currency || "?") +
          (q.schemes.length ? " · scheme " + q.schemes.join(", ") : "") +
          (q.amount ? " · this code already carries a fixed amount of " + q.amount : "") +
          ". Make sure that payee is you.";
      } else {
        sum.className = "summary bad";
        sum.textContent = q.errors.join(" ");
      }
    }
    renderRegister();
  }

  function changed() { save(); render(); }

  function onInput(e) {
    var t = e.target, d = state.draft;
    if (t.hasAttribute("data-k")) {
      var k = t.getAttribute("data-k");
      if (k === "number" && (!d.ref || d.ref === P.makeReference(d.number))) { // reference follows the number until edited by hand
        d.ref = P.makeReference(t.value);
        $("f-ref").value = d.ref;
      }
      setPath(d, k, t.type === "checkbox" ? t.checked : t.value);
      if (k === "ref") { d.ref = P.makeReference(t.value); if (t.value !== d.ref) t.value = d.ref; }
    } else if (t.hasAttribute("data-f")) {
      d.lines[+t.getAttribute("data-i")][t.getAttribute("data-f")] = t.value;
    } else return;
    changed();
  }

  function hasWork() {
    var d = state.draft;
    return !!(d.customer.name || d.lines.some(function (l) { return l.desc || l.rate; }));
  }
  function setDraft(inv, msg) {
    state.draft = inv;
    if (!inv.lines.length) inv.lines.push({ desc: "", qty: "", rate: "" });
    $("linkbox").hidden = true;
    fillForm(); changed(); say(msg || "");
  }

  // ---------- register & reconciliation ----------

  function findSaved(inv) {
    for (var i = 0; i < state.register.length; i++) {
      var r = state.register[i].inv;
      if (r.number === inv.number && r.market === inv.market) return i;
    }
    return -1;
  }
  function saveToRegister() {
    var d = state.draft, copy = P.normalizeInvoice(JSON.parse(JSON.stringify(d))), i = findSaved(d);
    if (!d.number.trim()) { say("Give the invoice a number before saving it."); return false; }
    if (i >= 0) state.register[i].inv = copy; else state.register.unshift({ inv: copy, paid: "" });
    changed();
    return true;
  }
  function renderRegister() {
    var rows = clear($("reg-rows")), reg = state.register, due = { IN: 0n, PH: 0n }, unpaid = 0;
    $("reg-table").hidden = !reg.length;
    reg.forEach(function (r, i) {
      var total = P.computeInvoice(r.inv).total;
      if (!r.paid) { unpaid++; due[r.inv.market] += total; }
      function act(label, name, cls) { return el("button", { type: "button", class: "btn ghost small" + (cls || ""), "data-act": name, "data-i": i }, label); }
      rows.appendChild(el("tr", null,
        el("td", null, r.inv.number), el("td", null, r.inv.customer.name), el("td", null, niceDate(r.inv.date)),
        el("td", { class: "num" }, P.formatMoney(total, r.inv.market)), el("td", null, r.inv.ref),
        el("td", null, el("span", { class: r.paid ? "status-paid" : "status-unpaid" }, r.paid ? "Paid " + niceDate(r.paid) : "Unpaid")),
        el("td", null, el("div", { class: "acts" }, act("Open", "open"), act(r.paid ? "Mark unpaid" : "Mark paid", "paid"), act("Delete", "del", " danger")))));
    });
    if (reg.length) {
      var owed = ["IN", "PH"].filter(function (m) { return due[m] > 0n; }).map(function (m) { return P.formatMoney(due[m], m); });
      $("reg-summary").textContent = reg.length + (reg.length === 1 ? " invoice" : " invoices") + " saved in this browser · " + unpaid + " unpaid" +
        (owed.length ? " · outstanding " + owed.join(" + ") : "");
    } else {
      $("reg-summary").textContent = "No invoices saved yet. \"Save to register\" keeps a copy in this browser.";
    }
  }
  function onRegisterClick(e) {
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var i = +b.getAttribute("data-i"), r = state.register[i], act = b.getAttribute("data-act");
    if (!r) return;
    if (act === "open") {
      setDraft(P.normalizeInvoice(JSON.parse(JSON.stringify(r.inv))), "Opened " + r.inv.number + ".");
      $("formcard").scrollIntoView();
    } else if (act === "paid") {
      r.paid = r.paid ? "" : today();
      changed(); runMatch(true);
    } else if (act === "del" && window.confirm("Delete " + r.inv.number + " from the register? This cannot be undone.")) {
      state.register.splice(i, 1);
      changed(); runMatch(true);
    }
  }

  // quiet = refresh an existing result list without announcing an empty paste
  function runMatch(quiet) {
    var out = $("match-out"), text = $("statement").value;
    if (quiet && !out.firstChild) return;
    clear(out);
    if (!text.trim()) { if (!quiet) out.appendChild(el("p", { class: "fine" }, "Paste at least one line first.")); return; }
    if (!state.register.length) { out.appendChild(el("p", { class: "fine" }, "Save an invoice to the register first — there is nothing to match against.")); return; }
    var byRef = {};
    state.register.forEach(function (r, i) { if (!(r.inv.ref in byRef)) byRef[r.inv.ref] = i; });
    var lines = P.matchPayments(text, Object.keys(byRef)), list = el("ul", { class: "matchlist" }), hits = 0, misses = 0;
    lines.forEach(function (ln) {
      if (!ln.refs.length) { misses++; return; }
      ln.refs.forEach(function (ref) {
        var i = byRef[ref], r = state.register[i], total = P.computeInvoice(r.inv).total;
        hits++;
        list.appendChild(el("li", null,
          el("div", { class: "what" },
            el("b", null, r.inv.number), " · " + (r.inv.customer.name || "no customer name") + " · " + P.formatMoney(total, r.inv.market) + " — " +
              (P.lineHasAmount(ln.line, total) ? "amount found on this line" : "amount NOT found on this line, check it"),
            el("span", { class: "src" }, ln.line)),
          r.paid ? el("span", { class: "status-paid" }, "Paid " + niceDate(r.paid))
            : el("button", { type: "button", class: "btn primary small", "data-act": "paid", "data-i": i }, "Mark paid")));
      });
    });
    out.appendChild(el("p", { class: "fine" }, hits + (hits === 1 ? " match" : " matches") + " · " + misses + (misses === 1 ? " line" : " lines") + " with no invoice reference."));
    if (hits) out.appendChild(list);
  }

  function exportBackup() {
    download(new Blob([JSON.stringify({ app: KEY, exported: today(), draft: state.draft, register: state.register }, null, 1)], { type: "application/json" }),
      "invoice-register-" + today() + ".json");
  }
  function importBackup(file) {
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var raw = JSON.parse(String(rd.result));
        if (!raw || raw.app !== KEY) throw new Error("not ours");
        var next = adopt(raw);
        if (!window.confirm("Replace what is in this browser with the backup (" + next.register.length + " saved invoices)?")) return;
        state = next;
        fillForm(); changed(); say("Backup restored.");
      } catch (e) { say("That file is not a backup from this tool."); }
    };
    rd.onerror = function () { say("Could not read that file."); };
    rd.readAsText(file);
  }

  // ---------- wiring ----------

  var baseTitle = document.title;
  load();
  fillForm(); render(); route();
  window.addEventListener("hashchange", route);

  $("form").addEventListener("input", onInput);
  $("form").addEventListener("submit", function (e) { e.preventDefault(); });
  $("form").addEventListener("click", function (e) {
    var m = e.target.closest("[data-market]"), rm = e.target.closest("[data-rm]"), d = state.draft;
    if (m) {
      var to = m.getAttribute("data-market");
      if (to === d.market) return;
      if (d.title === P.MARKETS[d.market].title) d.title = P.MARKETS[to].title;
      d.market = to;
      fillForm(); changed();
    } else if (rm && d.lines.length > 1) {
      d.lines.splice(+rm.getAttribute("data-rm"), 1);
      fillLines(); changed();
    }
  });
  $("add-line").addEventListener("click", function () {
    if (state.draft.lines.length >= P.MAX_LINES) return;
    state.draft.lines.push({ desc: "", qty: "", rate: "" });
    fillLines(); changed();
    $("lines").lastChild.querySelector("input").focus();
  });
  $("new").addEventListener("click", function () {
    var d = state.draft;
    if (hasWork() && findSaved(d) < 0 && !window.confirm("Start a new invoice? This one is not in the register and will be cleared.")) return;
    var n = P.normalizeInvoice(JSON.parse(JSON.stringify(d)));
    n.number = P.nextNumber(d.number); n.ref = P.makeReference(n.number); n.date = today(); n.due = "";
    n.customer = { name: "", address: "" }; n.lines = [{ desc: "", qty: "", rate: "" }]; n.notes = "";
    setDraft(n, "New invoice " + n.number + " — your own details were kept.");
  });
  $("example").addEventListener("click", function () {
    if (hasWork() && !window.confirm("Replace the invoice on screen with the example?")) return;
    setDraft(P.sampleInvoice(state.draft.market, today()), "Example loaded. Its payee details are placeholders — replace them with yours.");
  });
  $("print").addEventListener("click", function () { window.print(); });
  $("view-print").addEventListener("click", function () { window.print(); });
  $("save").addEventListener("click", function () {
    if (saveToRegister()) say("Saved " + state.draft.number + " to the register.");
  });
  $("copy-link").addEventListener("click", function () {
    var d = state.draft, t = P.computeInvoice(d);
    if (!P.payInfo(d, t).ok || t.errors.length) { say("Finish the invoice first — the preview lists what is missing."); return; }
    if (!saveToRegister()) return;
    var url = shareUrl(d);
    $("linkbox").hidden = false;
    $("linkout").value = url;
    copyText(url, function (ok) {
      say((ok ? "Link copied" : "Copy the link from the box below") + " and saved to the register (" + url.length + " characters). Anyone with the link can read this invoice.");
    });
  });
  $("linkout").addEventListener("focus", function () { this.select(); });
  $("register").addEventListener("click", onRegisterClick);
  $("match").addEventListener("click", function () { runMatch(false); });
  $("export").addEventListener("click", exportBackup);
  $("import").addEventListener("change", function () {
    if (this.files && this.files[0]) importBackup(this.files[0]);
    this.value = "";
  });
})();
