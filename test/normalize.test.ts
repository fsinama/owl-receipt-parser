import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decode,
  inferDateOrder,
  ParseError,
  parseAmount,
  parseDate,
  parseXml,
  readCsv,
  textOf,
  withIds,
} from "../src/index.ts";

describe("parseAmount", () => {
  const cases: [input: string, currency: string, expected: number][] = [
    ["12,50", "EUR", 1250],
    ["12.5", "EUR", 1250],
    ["1 234,56", "EUR", 123456],
    ["1 234,56 €", "EUR", 123456],
    ["1,234.56", "USD", 123456],
    ["1.234,56", "EUR", 123456],
    ["1,234", "USD", 123400],
    ["1.234.567", "EUR", 123456700],
    ["-84.30", "EUR", -8430],
    ["84,30-", "EUR", -8430],
    ["(12.00)", "USD", -1200],
    ["+3", "EUR", 300],
    ["$0.07", "USD", 7],
    ["1500", "JPY", 1500],
    ["1,500", "JPY", 1500],
    ["1.234", "KWD", 1234],
    ["0,00", "EUR", 0],
  ];
  for (const [input, currency, expected] of cases) {
    it(`reads '${input}' ${currency} as ${expected}`, () => {
      assert.equal(parseAmount(input, currency), expected);
    });
  }

  it("never rounds: 0.1 + 0.2 style inputs stay exact and extra decimals are refused", () => {
    assert.equal(parseAmount("0.10", "EUR") + parseAmount("0.20", "EUR"), 30);
    assert.equal(parseAmount("1.15", "EUR"), 115);
    assert.equal(parseAmount("4.35", "EUR"), 435);
    assert.throws(() => parseAmount("0.0051", "EUR"), ParseError);
    assert.throws(() => parseAmount("12,345.678", "USD"), ParseError);
    assert.throws(() => parseAmount("abc", "EUR"), ParseError);
  });
});

describe("parseDate", () => {
  it("reads ISO, compact, European, US and written dates", () => {
    assert.equal(parseDate("2026-01-05"), "2026-01-05");
    assert.equal(parseDate("20260105120000[+1:CET]"), "2026-01-05");
    assert.equal(parseDate("2026-01-28T09:15:00+01:00"), "2026-01-28");
    assert.equal(parseDate("05/01/2026"), "2026-01-05");
    assert.equal(parseDate("5.1.26"), "2026-01-05");
    assert.equal(parseDate("01/05/2026", "mdy"), "2026-01-05");
    assert.equal(parseDate("13 janv. 2026"), "2026-01-13");
    assert.equal(parseDate("1 août 2026"), "2026-08-01");
    assert.equal(parseDate("3 March 2026"), "2026-03-03");
  });

  it("rejects impossible dates", () => {
    assert.equal(parseDate("31/02/2026"), null);
    assert.equal(parseDate("2026-13-01"), null);
    assert.equal(parseDate("Total"), null);
  });

  it("infers the order from the whole file", () => {
    assert.equal(inferDateOrder(["01/02/2026", "13/02/2026"]), "dmy");
    assert.equal(inferDateOrder(["01/02/2026", "01/31/2026"]), "mdy");
    assert.equal(inferDateOrder(["01/02/2026", "03/04/2026"]), null);
  });
});

describe("helpers", () => {
  it("gives twin lines different, stable ids", () => {
    const line = {
      date: "2026-01-13",
      amount: -390,
      currency: "EUR",
      description: "CB BOULANGERIE",
    };
    const first = withIds([line, line, { ...line, amount: -400 }]);
    const second = withIds([line, line, { ...line, amount: -400 }]);
    assert.deepEqual(first, second);
    assert.equal(new Set(first.map((transaction) => transaction.id)).size, 3);
  });

  it("decodes UTF-8 with a BOM and falls back to Windows-1252", () => {
    assert.equal(decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xc3, 0xa9])), "café");
    assert.equal(decode(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80])), "café €");
  });

  it("reads quoted CSV fields with delimiters, quotes and line breaks", () => {
    const rows = readCsv('a;"b;c";"say ""hi"""\n\n"two\nlines";x;y\n', ";");
    assert.deepEqual(rows, [
      { cells: ["a", "b;c", 'say "hi"'], line: 1 },
      { cells: ["two\nlines", "x", "y"], line: 3 },
    ]);
  });

  it("reads XML with namespaces, entities and CDATA, and rejects broken nesting", () => {
    const root = parseXml(
      '<?xml version="1.0"?><n:a xmlns:n="urn:x"><n:b k="v&amp;w">1 &lt; 2</n:b><c><![CDATA[<raw>]]></c><d/></n:a>',
    );
    assert.equal(textOf(root, "a", "b"), "1 < 2");
    assert.equal(root.children[0]?.children[0]?.attributes.k, "v&w");
    assert.equal(textOf(root, "a", "c"), "<raw>");
    assert.throws(() => parseXml("<a><b></a>"), ParseError);
    assert.throws(() => parseXml("<a>"), ParseError);
  });
});
