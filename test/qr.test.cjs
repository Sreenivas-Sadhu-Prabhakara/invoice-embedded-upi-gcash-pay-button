"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Q = require("../assets/qr.js");

const rows = (qr) => qr.modules.map((r) => r.map((b) => (b ? "#" : ".")).join(""));
const hash = (qr) => crypto.createHash("sha256").update(qr.modules.map((r) => r.join("")).join("\n")).digest("hex").slice(0, 16);

// Golden symbols. Each of these was decoded back to its input with an independent decoder
// (jsQR) when the encoder was written, as were all 40 versions and all 8 masks; the values
// here pin that verified output so a regression shows up without needing the decoder.
const HELLO = [
  "#######.##.#..#######",
  "#.....#..##.#.#.....#",
  "#.###.#..####.#.###.#",
  "#.###.#.#..#..#.###.#",
  "#.###.#.#...#.#.###.#",
  "#.....#.#.##..#.....#",
  "#######.#.#.#.#######",
  "........#####........",
  "#...#.######.#####..#",
  "...###..#.###..#.####",
  "#.##..#.#.##..###..#.",
  "###..#...#...##.#....",
  "..#.###..#..###...##.",
  "........###.###..#.##",
  "#######.##..##...#.#.",
  "#.....#....##..#...#.",
  "#.###.#.#..#..###.#.#",
  "#.###.#....##....#.##",
  "#.###.#..###..####...",
  "#.....#..#...##......",
  "#######.#...#####.#.#"
];
const UPI = "upi://pay?pa=asha.design@okhdfcbank&pn=Asha%20Design%20Studio&am=17700.00&cu=INR&tr=INV2026120042&tn=Invoice%20INV-2026-12-0042";

test("golden: version 1 symbol for HELLO", () => {
  const qr = Q.encode("HELLO");
  assert.equal(qr.version, 1);
  assert.equal(qr.size, 21);
  assert.equal(qr.mask, 4);
  assert.deepEqual(rows(qr), HELLO);
});

test("golden: multi-block, version-info and UTF-8 symbols", () => {
  const cases = [
    [UPI, 8, "1f93ba216ffd54f7"],             // 4 blocks, version information present
    ["y".repeat(250), 11, "fbedcb03c4857e67"], // 16-bit length header, unequal block sizes
    ["ñ₱₹é".repeat(40), 15, "d79925ac13bdd2cd"],
    ["z".repeat(700), 21, "f2d1f2176d29bb4e"]
  ];
  for (const [text, version, digest] of cases) {
    const qr = Q.encode(text);
    assert.equal(qr.version, version);
    assert.equal(hash(qr), digest);
  }
});

test("capacity matches the standard's table for level M", () => {
  const DATA_CODEWORDS_M = [16, 28, 44, 64, 86, 108, 124, 154, 182, 216, 254, 290, 334, 365, 415, 453, 507, 563, 627, 669,
    714, 782, 860, 914, 1000, 1062, 1128, 1193, 1267, 1373, 1455, 1541, 1631, 1725, 1812, 1914, 1992, 2102, 2216, 2334];
  DATA_CODEWORDS_M.forEach((n, i) => assert.equal(Q.dataCodewords(i + 1), n, "version " + (i + 1)));
  assert.equal(Q.byteCapacity(1), 14);
  assert.equal(Q.byteCapacity(2), 26);
  assert.equal(Q.byteCapacity(9), 180);
  assert.equal(Q.byteCapacity(10), 213);
  assert.equal(Q.byteCapacity(40), 2331);
});

test("smallest version that fits is chosen; bytes are counted, not characters", () => {
  assert.equal(Q.encode("a".repeat(14)).version, 1);
  assert.equal(Q.encode("a".repeat(15)).version, 2);
  assert.equal(Q.encode("₹".repeat(4)).version, 1); // 12 bytes
  assert.equal(Q.encode("₹".repeat(5)).version, 2); // 15 bytes
  assert.equal(Q.encode("a".repeat(2331)).version, 40);
  assert.throws(() => Q.encode("a".repeat(2332)), RangeError);
});

test("alignment pattern centres", () => {
  assert.deepEqual(Q.alignmentPositions(1), []);
  assert.deepEqual(Q.alignmentPositions(2), [6, 18]);
  assert.deepEqual(Q.alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(Q.alignmentPositions(32), [6, 34, 60, 86, 112, 138]);
  assert.deepEqual(Q.alignmentPositions(40), [6, 30, 58, 86, 114, 142, 170]);
});

test("function patterns: finders, timing, dark module", () => {
  const qr = Q.encode(UPI), n = qr.size, m = qr.modules;
  const FINDER = ["#######", "#.....#", "#.###.#", "#.###.#", "#.###.#", "#.....#", "#######"];
  for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let y = 0; y < 7; y++) {
      assert.equal(m[oy + y].slice(ox, ox + 7).map((b) => (b ? "#" : ".")).join(""), FINDER[y]);
    }
  }
  for (let i = 8; i < n - 8; i++) {
    assert.equal(m[6][i], i % 2 === 0 ? 1 : 0);
    assert.equal(m[i][6], i % 2 === 0 ? 1 : 0);
  }
  assert.equal(m[n - 8][8], 1);
});

test("format information encodes level M and the mask actually used", () => {
  for (let mask = 0; mask < 8; mask++) {
    const qr = Q.encode(UPI, { mask }), m = qr.modules;
    assert.equal(qr.mask, mask);
    let bits = 0; // read the copy around the top-left finder, bit 14 first
    const at = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
    at.forEach(([x, y]) => { bits = (bits << 1) | m[y][x]; });
    assert.equal((bits ^ 0x5412) >>> 10, mask); // top two bits 00 = level M, next three = mask
  }
  const all = new Set([0, 1, 2, 3, 4, 5, 6, 7].map((mask) => hash(Q.encode(UPI, { mask }))));
  assert.equal(all.size, 8);
});

test("svgPath draws one square per dark module, offset by the quiet zone", () => {
  const qr = Q.encode("HELLO"), d = Q.svgPath(qr, 4);
  const dark = qr.modules.reduce((n, r) => n + r.reduce((a, b) => a + b, 0), 0);
  assert.equal(d.split("M").length - 1, dark);
  assert.ok(d.startsWith("M4,4h1v1h-1z"));
});
