import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  createRegistry,
  detect,
  documentSchema,
  type ParsedDocument,
  ParseError,
  parse,
} from "../src/index.ts";

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const validate = new Ajv2020({ allErrors: true, strict: true, strictRequired: false }).compile(
  documentSchema,
);

function assertValid(document: ParsedDocument): void {
  assert.equal(validate(document), true, JSON.stringify(validate.errors));
}

const lines = (document: ParsedDocument) =>
  document.transactions.map(({ date, amount, description }) => [date, amount, description]);

describe("csv", () => {
  it("reads a French export in Windows-1252 with a preamble, debit and credit columns", () => {
    const document = parse(fixture("bank-fr-latin1.csv"), {
      currency: "EUR",
      file: "bank-fr-latin1.csv",
    });
    assertValid(document);
    assert.equal(document.source.format, "csv");
    assert.deepEqual(lines(document), [
      ["2026-01-05", -8430, "PRLV SEPA ENERGIE EXEMPLE"],
      ["2026-01-13", -390, "CB BOULANGERIE DU PORT; FACT 12"],
      ["2026-01-28", 215000, "VIR SEPA EMPLOYEUR EXEMPLE"],
      ["2026-01-13", -390, "CB BOULANGERIE DU PORT; FACT 12"],
    ]);
    assert.equal(document.transactions[1]?.valueDate, "2026-01-14");
    assert.notEqual(document.transactions[1]?.id, document.transactions[3]?.id);
    assert.deepEqual(document.warnings, [{ line: 9, message: "skipped: 'Total' is not a date" }]);
  });

  it("reads a US export: comma delimiter, month first, currency in the header, parentheses", () => {
    const document = parse(fixture("bank-us.csv"));
    assertValid(document);
    assert.equal(document.currency, "USD");
    assert.deepEqual(lines(document), [
      ["2026-01-15", -475, "ACME COFFEE, SEATTLE"],
      ["2026-01-16", 250000, "PAYROLL EXAMPLE CORP"],
      ["2026-01-31", -1200, "MONTHLY FEE"],
    ]);
    assert.equal(document.transactions[0]?.reference, "T-1001");
    assert.deepEqual(document.warnings, []);
  });

  it("refuses to guess a currency", () => {
    assert.throws(() => parse(fixture("bank-fr-latin1.csv")), /currency is unknown/);
  });

  it("keeps the same ids when the file is parsed again", () => {
    const ids = (document: ParsedDocument) =>
      document.transactions.map((transaction) => transaction.id);
    assert.deepEqual(ids(parse(fixture("bank-us.csv"))), ids(parse(fixture("bank-us.csv"))));
  });
});

describe("ofx", () => {
  it("reads an OFX 1.x SGML statement", () => {
    const document = parse(fixture("statement.ofx"));
    assertValid(document);
    assert.equal(document.source.format, "ofx");
    assert.deepEqual(document.account, { number: "00012345678" });
    assert.deepEqual(
      document.transactions.map(({ id, ...rest }) => rest),
      [
        {
          date: "2026-01-05",
          amount: -8430,
          currency: "EUR",
          description: "ENERGIE EXEMPLE - PRLV SEPA & FRAIS",
          counterparty: "ENERGIE EXEMPLE",
          reference: "2026010500001",
        },
        {
          date: "2026-01-28",
          amount: 215000,
          currency: "EUR",
          description: "EMPLOYEUR EXEMPLE",
          counterparty: "EMPLOYEUR EXEMPLE",
          reference: "2026012800002",
        },
      ],
    );
    assert.deepEqual(document.warnings, [
      { line: 3, message: "skipped: transaction without DTPOSTED or TRNAMT" },
    ]);
  });

  it("reads the same statement written as OFX 2.x XML", () => {
    const xml = `<?xml version="1.0"?><?OFX OFXHEADER="200" VERSION="211"?><OFX><STMTRS><CURDEF>USD</CURDEF>
      <STMTTRN><DTPOSTED>20260115</DTPOSTED><TRNAMT>-4.75</TRNAMT><FITID>A1</FITID><NAME>ACME COFFEE</NAME></STMTTRN>
      </STMTRS></OFX>`;
    const document = parse(xml);
    assertValid(document);
    assert.deepEqual(lines(document), [["2026-01-15", -475, "ACME COFFEE"]]);
  });
});

describe("qif", () => {
  it("reads bank records, infers month-first dates and skips other sections", () => {
    const document = parse(fixture("quicken.qif"), { currency: "USD" });
    assertValid(document);
    assert.deepEqual(lines(document), [
      ["2026-01-15", -475, "Acme Coffee - Latte"],
      ["2026-01-16", 250000, "Payroll Example Corp"],
      ["2026-01-31", -12000, "Rent"],
    ]);
    assert.equal(document.transactions[1]?.reference, "1042");
    assert.deepEqual(document.warnings, [
      { line: 20, message: "section !Type:Cat is not a list of transactions: skipped" },
    ]);
  });

  it("needs a currency", () => {
    assert.throws(() => parse(fixture("quicken.qif")), ParseError);
  });
});

describe("camt053", () => {
  it("reads booked entries with direction, reversal, parties and remittance", () => {
    const document = parse(fixture("statement.camt053.xml"));
    assertValid(document);
    assert.deepEqual(document.account, {
      iban: "FR7600000000000000000000000",
      name: "Compte exemple",
    });
    assert.equal(document.currency, "EUR");
    assert.deepEqual(
      document.transactions.map(({ id, ...rest }) => rest),
      [
        {
          date: "2026-01-05",
          valueDate: "2026-01-05",
          amount: -8430,
          currency: "EUR",
          description: "Facture 2026-01 Contrat 778",
          counterparty: "Energie Exemple & Fils",
          reference: "REF-0001",
        },
        {
          date: "2026-01-28",
          amount: 215000,
          currency: "EUR",
          description: "VIREMENT RECU",
          counterparty: "Employeur Exemple",
          reference: "SALAIRE-2026-01",
        },
        {
          date: "2026-01-29",
          amount: 390,
          currency: "EUR",
          description: "ANNULATION CB <BOULANGERIE>",
        },
      ],
    );
    assert.deepEqual(document.warnings, [
      { line: 4, message: "skipped: entry with status PDNG is not booked" },
    ]);
  });
});

describe("receipt", () => {
  it("reads a French till receipt", () => {
    const document = parse(fixture("receipt-fr.txt"));
    assertValid(document);
    assert.equal(document.kind, "receipt");
    assert.deepEqual(document.receipt, {
      merchant: "BOULANGERIE DU PORT",
      date: "2026-01-13",
      total: 555,
      currency: "EUR",
      items: [
        { description: "Croissant", quantity: 2, amount: 240 },
        { description: "Baguette tradition", amount: 135 },
        { description: "Café allongé", amount: 180 },
      ],
      taxes: [
        { rate: 5.5, amount: 20 },
        { rate: 10, amount: 16 },
      ],
      paymentMethod: "card",
    });
    assert.deepEqual(lines(document), [["2026-01-13", -555, "BOULANGERIE DU PORT"]]);
    assert.deepEqual(document.warnings, []);
  });

  it("reads a US receipt with tax added on top and a cash payment", () => {
    const document = parse(fixture("receipt-us.txt"), { dateOrder: "mdy" });
    assertValid(document);
    assert.equal(document.receipt?.total, 2377);
    assert.equal(document.receipt?.date, "2026-01-15");
    assert.equal(document.receipt?.paymentMethod, "cash");
    assert.deepEqual(document.receipt?.taxes, [{ rate: 8.25, amount: 181 }]);
    assert.deepEqual(document.receipt?.items, [
      { description: "Hammer", amount: 1299 },
      { description: "Nails 2in", quantity: 3, amount: 897 },
    ]);
    assert.deepEqual(document.warnings, [
      { message: "the 2 items add up to 2196 but the total is 2377 (minor units)" },
    ]);
  });

  it("fails clearly without a total", () => {
    assert.throws(
      () => parse("SHOP\nCoffee 2,00 €\n", { format: "receipt" }),
      /no total line found/,
    );
  });
});

describe("registry", () => {
  it("detects each fixture", () => {
    const detected = [
      "bank-fr-latin1.csv",
      "bank-us.csv",
      "statement.ofx",
      "quicken.qif",
      "statement.camt053.xml",
      "receipt-fr.txt",
    ].map((name) => detect(fixture(name), name));
    assert.deepEqual(detected, ["csv", "csv", "ofx", "qif", "camt053", "receipt"]);
    assert.equal(detect("hello world"), null);
  });

  it("rejects unknown input and unknown formats", () => {
    assert.throws(() => parse("hello world"), /unrecognised format/);
    assert.throws(() => parse("x", { format: "pdf" }), /unknown format 'pdf'/);
  });

  it("accepts a custom parser", () => {
    const registry = createRegistry();
    registry.register({
      name: "ledger-line",
      detect: (text) => (text.startsWith("LEDGER|") ? 1 : 0),
      parse: (text) => ({
        schemaVersion: 1,
        kind: "statement",
        source: { format: "ledger-line" },
        transactions: [
          {
            id: "0".repeat(16),
            date: "2026-01-01",
            amount: Number(text.split("|")[1]),
            currency: "EUR",
            description: "custom",
          },
        ],
        warnings: [],
      }),
    });
    const document = registry.parse("LEDGER|-250");
    assertValid(document);
    assert.equal(document.transactions[0]?.amount, -250);
  });

  it("publishes the schema file that matches the code", () => {
    const published = JSON.parse(
      readFileSync(new URL("../schema/document.schema.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(published, JSON.parse(JSON.stringify(documentSchema)));
  });
});
