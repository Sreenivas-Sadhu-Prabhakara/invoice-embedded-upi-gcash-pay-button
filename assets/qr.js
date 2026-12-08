/* QR Code encoder (ISO/IEC 18004 model 2) — pure logic, no DOM, no network.
   Byte mode, error-correction level M, versions 1-40. Works as a browser global
   (window.OMQR) and as a CommonJS module for node --test.
   shortcut: byte mode + level M only, add other modes/levels if a payload ever needs them. */
(function (root) {
  "use strict";

  // Level M tables, index = version (1..40).
  var ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
    26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  var NUM_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
    17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

  // Modules left for data + error correction once function patterns are placed.
  function rawDataModules(ver) {
    var n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var a = Math.floor(ver / 7) + 2;
      n -= (25 * a - 10) * a - 55;
      if (ver >= 7) n -= 36;
    }
    return n;
  }
  function dataCodewords(ver) {
    return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver];
  }
  // Most bytes a byte-mode symbol of this version holds (4-bit mode + 8/16-bit count header).
  function byteCapacity(ver) {
    return Math.floor((dataCodewords(ver) * 8 - 4 - (ver < 10 ? 8 : 16)) / 8);
  }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    var n = Math.floor(ver / 7) + 2;
    var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    var out = [6];
    for (var pos = ver * 4 + 17 - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
    return out;
  }

  // ---------- Reed-Solomon over GF(2^8), polynomial 0x11D ----------

  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(degree) {
    var out = [];
    for (var i = 0; i < degree - 1; i++) out.push(0);
    out.push(1);
    var r = 1;
    for (var k = 0; k < degree; k++) {
      for (var j = 0; j < out.length; j++) {
        out[j] = gfMul(out[j], r);
        if (j + 1 < out.length) out[j] ^= out[j + 1];
      }
      r = gfMul(r, 2);
    }
    return out;
  }
  function rsRemainder(data, divisor) {
    var out = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ out.shift();
      out.push(0);
      divisor.forEach(function (c, i) { out[i] ^= gfMul(c, f); });
    });
    return out;
  }

  // Split data into blocks, append ECC to each, interleave.
  function addEcc(data, ver) {
    var nb = NUM_BLOCKS[ver], el = ECC_PER_BLOCK[ver];
    var raw = Math.floor(rawDataModules(ver) / 8);
    var nShort = nb - raw % nb, shortLen = Math.floor(raw / nb);
    var div = rsDivisor(el), blocks = [], k = 0;
    for (var i = 0; i < nb; i++) {
      var dat = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1));
      k += dat.length;
      var ecc = rsRemainder(dat, div);
      if (i < nShort) dat.push(0); // placeholder so every block has the same length
      blocks.push(dat.concat(ecc));
    }
    var out = [];
    for (var c = 0; c < blocks[0].length; c++) {
      for (var b = 0; b < nb; b++) {
        if (c !== shortLen - el || b >= nShort) out.push(blocks[b][c]);
      }
    }
    return out;
  }

  function utf8(text) {
    return Array.prototype.slice.call(new TextEncoder().encode(String(text)));
  }

  // Byte-mode data codewords, padded to the version's capacity.
  function dataBytes(bytes, ver) {
    var bits = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    var cap = dataCodewords(ver) * 8;
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
    var out = [];
    for (var i = 0; i < bits.length; i += 8) {
      var v = 0;
      for (var j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      out.push(v);
    }
    return out;
  }

  var MASKS = [
    function (x, y) { return (x + y) % 2 === 0; },
    function (x, y) { return y % 2 === 0; },
    function (x) { return x % 3 === 0; },
    function (x, y) { return (x + y) % 3 === 0; },
    function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
    function (x, y) { return x * y % 2 + x * y % 3 === 0; },
    function (x, y) { return (x * y % 2 + x * y % 3) % 2 === 0; },
    function (x, y) { return ((x + y) % 2 + x * y % 3) % 2 === 0; }
  ];

  // Penalty score of a finished symbol (rules N1-N4 of the standard); lower is better.
  function penalty(m, size) {
    var score = 0, dark = 0, x, y;
    function runs(get) {
      for (var a = 0; a < size; a++) {
        var line = "", run = 1;
        for (var b = 0; b < size; b++) {
          var v = get(a, b);
          line += v ? "1" : "0";
          if (b > 0 && v === get(a, b - 1)) {
            run++;
            if (run === 5) score += 3; else if (run > 5) score++;
          } else run = 1;
        }
        // finder-like 1:1:3:1:1 with four light modules on either side
        for (var i = line.indexOf("10111010000"); i !== -1; i = line.indexOf("10111010000", i + 1)) score += 40;
        for (var k = line.indexOf("00001011101"); k !== -1; k = line.indexOf("00001011101", k + 1)) score += 40;
      }
    }
    runs(function (a, b) { return m[a][b]; });
    runs(function (a, b) { return m[b][a]; });
    for (y = 0; y < size; y++) {
      for (x = 0; x < size; x++) {
        if (m[y][x]) dark++;
        if (x + 1 < size && y + 1 < size && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
      }
    }
    var total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  }

  // text -> { version, size, mask, modules } where modules[y][x] is 1 for dark.
  // opts.mask forces a mask pattern 0-7 (default: lowest penalty).
  function encode(text, opts) {
    var bytes = utf8(text), ver = 1;
    while (ver <= 40 && byteCapacity(ver) < bytes.length) ver++;
    if (ver > 40) throw new RangeError("Too much data for a QR code (" + bytes.length + " bytes)");
    var size = ver * 4 + 17, m = [], fn = [], x, y, i;
    for (y = 0; y < size; y++) {
      m.push(new Array(size).fill(0));
      fn.push(new Array(size).fill(false));
    }
    function setFn(px, py, dark) { m[py][px] = dark ? 1 : 0; fn[py][px] = true; }

    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var d = Math.max(Math.abs(dx), Math.abs(dy)), xx = cx + dx, yy = cy + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFn(xx, yy, d !== 2 && d !== 4);
        }
      }
    }
    function formatBits(mask) {
      var data = mask, rem = data; // level M's two format bits are 00
      for (var k = 0; k < 10; k++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var bits = ((data << 10) | rem) ^ 0x5412;
      function bit(n) { return ((bits >>> n) & 1) !== 0; }
      for (k = 0; k <= 5; k++) setFn(8, k, bit(k));
      setFn(8, 7, bit(6)); setFn(8, 8, bit(7)); setFn(7, 8, bit(8));
      for (k = 9; k < 15; k++) setFn(14 - k, 8, bit(k));
      for (k = 0; k < 8; k++) setFn(size - 1 - k, 8, bit(k));
      for (k = 8; k < 15; k++) setFn(8, size - 15 + k, bit(k));
      setFn(8, size - 8, true);
    }

    for (i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    var al = alignmentPositions(ver);
    al.forEach(function (ax, ai) {
      al.forEach(function (ay, aj) {
        var last = al.length - 1;
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) return;
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      });
    });
    formatBits(0); // reserves the format area; real bits are written after masking
    if (ver >= 7) {
      var rem = ver;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      var vbits = (ver << 12) | rem;
      for (i = 0; i < 18; i++) {
        var dark = ((vbits >>> i) & 1) !== 0, a = size - 11 + i % 3, b = Math.floor(i / 3);
        setFn(a, b, dark); setFn(b, a, dark);
      }
    }

    // zigzag placement of the interleaved codewords
    var code = addEcc(dataBytes(bytes, ver), ver), n = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          x = right - j;
          y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
          if (!fn[y][x] && n < code.length * 8) {
            m[y][x] = (code[n >>> 3] >>> (7 - (n & 7))) & 1;
            n++;
          }
        }
      }
    }

    function applyMask(k) {
      for (var yy = 0; yy < size; yy++) {
        for (var xx = 0; xx < size; xx++) if (!fn[yy][xx] && MASKS[k](xx, yy)) m[yy][xx] ^= 1;
      }
    }
    var mask = opts && opts.mask != null ? opts.mask : -1;
    if (mask < 0) {
      var best = Infinity;
      for (i = 0; i < 8; i++) {
        applyMask(i); formatBits(i);
        var p = penalty(m, size);
        if (p < best) { best = p; mask = i; }
        applyMask(i); // XOR again to undo
      }
    }
    applyMask(mask); formatBits(mask);
    return { version: ver, size: size, mask: mask, modules: m };
  }

  // SVG path data for the dark modules, with a quiet zone of `border` modules.
  function svgPath(qr, border) {
    var d = [];
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) d.push("M" + (x + border) + "," + (y + border) + "h1v1h-1z");
      }
    }
    return d.join("");
  }

  var api = {
    encode: encode, svgPath: svgPath, byteCapacity: byteCapacity, dataCodewords: dataCodewords,
    alignmentPositions: alignmentPositions
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OMQR = api;
})(typeof window !== "undefined" ? window : globalThis);
