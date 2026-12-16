<p align="center"><img src="docs/banner.svg" alt="owl-receipt-parser" width="100%"></p>

# owl-receipt-parser

[![CI](https://github.com/fsinama/owl-receipt-parser/actions/workflows/ci.yml/badge.svg)](https://github.com/fsinama/owl-receipt-parser/actions/workflows/ci.yml)

Modular parser that turns heterogeneous bank exports and plain-text receipts into one JSON schema, with amounts as integers and no runtime dependency.

## Problem

Every bank exports its own dialect: semicolons and decimal commas in Windows-1252, OFX from 1997 without closing tags, QIF without a currency, ISO 20022 XML five levels deep. Importing them means rewriting the same fragile code, and a float or a swapped day and month corrupts the books silently. owl-receipt-parser reads these formats into one small document, reports what it skipped instead of guessing, and refuses what it cannot read safely.

## Quick start

```bash
npm install -g github:fsinama/owl-receipt-parser
owl-receipt-parser statement.ofx
owl-receipt-parser --currency EUR --transactions export.csv > transactions.ndjson
```

As a library:

```ts
import { readFileSync } from "node:fs";
import { parse } from "owl-receipt-parser";

const document = parse(readFileSync("export.csv"), { currency: "EUR" });
for (const transaction of document.transactions) {
  console.log(transaction.date, transaction.amount, transaction.description);
}
```

## Example

Input, a French bank export in Windows-1252 (`export.csv`):

```text
Compte courant;FR76 0000 0000 0000 0000 0000 000
Solde au 31/01/2026;1 234,56

Date opération;Date de valeur;Libellé;Débit;Crédit
05/01/2026;05/01/2026;"PRLV SEPA ENERGIE EXEMPLE";84,30;
28/01/2026;28/01/2026;VIR SEPA EMPLOYEUR EXEMPLE;;2 150,00
Total;;;84,30;2 150,00
```

`owl-receipt-parser --currency EUR export.csv` prints:

```json
{
  "schemaVersion": 1,
  "kind": "statement",
  "source": { "format": "csv", "file": "export.csv" },
  "currency": "EUR",
  "transactions": [
    {
      "id": "967c76d998af8ecf",
      "date": "2026-01-05",
      "valueDate": "2026-01-05",
      "amount": -8430,
      "currency": "EUR",
      "description": "PRLV SEPA ENERGIE EXEMPLE"
    },
    {
      "id": "0444e67b7db817c3",
      "date": "2026-01-28",
      "valueDate": "2026-01-28",
      "amount": 215000,
      "currency": "EUR",
      "description": "VIR SEPA EMPLOYEUR EXEMPLE"
    }
  ],
  "warnings": [{ "line": 7, "message": "skipped: 'Total' is not a date" }]
}
```

Warnings also go to the standard error stream, as `export.csv:7: skipped: 'Total' is not a date`.

A till receipt (plain text, for instance the output of an OCR step) gives a `receipt` block with the merchant, date, total, items and taxes, plus one transaction for the amount paid.

## Architecture and configuration

### Formats

| Format | `--format` | Notes |
| --- | --- | --- |
| Bank CSV | `csv` | Delimiter `;` `,` tab or `\|` detected; header found after any preamble; English, French and German column names; single amount column or debit and credit columns; quoted and multi-line fields |
| OFX and QFX | `ofx` | OFX 1.x (SGML) and 2.x (XML), bank and credit card statements |
| QIF | `qif` | Bank, cash and card sections; split lines are covered by the record total; needs `--currency` |
| ISO 20022 | `camt053` | camt.052, camt.053 and camt.054; booked entries only; reversals, parties and remittance text |
| Receipt text | `receipt` | Merchant, date, total, items, tax lines, payment method; French and English keywords |

The format is detected from the content. `--format` forces one.

### Output

The JSON Schema is in [`schema/document.schema.json`](schema/document.schema.json), printed by `owl-receipt-parser --schema` and exported as `documentSchema`. The test suite validates the output of every parser against it.

- `amount` is a signed integer in minor units: `-8430` is 84.30 EUR out. Currencies without decimals (JPY) or with three (KWD) follow ISO 4217.
- `date` and `valueDate` are `YYYY-MM-DD`.
- `id` is stable: parsing the same file again gives the same ids, so an import can be repeated without duplicates. It is built from the bank reference when there is one, otherwise from the date, amount and description; identical lines of one file are told apart by their rank.
- `warnings` lists every record that was skipped or interpreted. An empty list means every record was read.

### Rules the parsers follow

- **No floats.** Printed amounts are converted digit by digit. `1 234,56`, `1,234.56`, `1.234,56`, `(12.00)` and `84,30-` are understood; an amount with more decimals than the currency allows is refused.
- **No guessed currency.** When neither the file nor `--currency` gives one, parsing fails.
- **Day and month.** `03/04/2026` is ambiguous. The order is inferred from the other dates of the file (a 13 or more settles it); otherwise `--date-order`, then day first.
- **Encoding.** Input is read as UTF-8 and, when that fails, as Windows-1252.
- **A three-digit group is a thousands separator.** `1,234` and `1.234` mean one thousand two hundred thirty-four, except for three-decimal currencies.

### Options

| Option | Meaning |
| --- | --- |
| `-f, --format <name>` | `auto` (default), `csv`, `ofx`, `qif`, `camt053`, `receipt` |
| `-c, --currency <code>` | Currency when the file does not state it |
| `--date-order <dmy\|mdy>` | Meaning of ambiguous dates |
| `--transactions` | Print the transactions only, one JSON object per line |
| `--compact` | One line per document |
| `--schema` | Print the JSON Schema |

Exit codes: `0` parsed, `1` at least one file could not be parsed, `2` usage error.

### Adding a format

A parser is an object with a name, a `detect` score and a `parse` function. Register it on your own registry:

```ts
import { createRegistry, withIds, type Parser } from "owl-receipt-parser";

const myBank: Parser = {
  name: "my-bank",
  detect: (text) => (text.startsWith("MYBANK-EXPORT") ? 1 : 0),
  parse: (text, options) => ({
    schemaVersion: 1,
    kind: "statement",
    source: { format: "my-bank" },
    transactions: withIds([/* date, amount, currency, description */]),
    warnings: [],
  }),
};

const registry = createRegistry();
registry.register(myBank);
registry.parse(input);
```

`parseAmount`, `parseDate`, `readCsv` and `parseXml` are exported for that purpose.

### Limits

- Receipts are read from text. Turning a photo or a PDF into text is outside this package.
- Receipt reading is heuristic: layouts with discounts, several columns of prices or quantities on their own line may give wrong items. The total, date and merchant are the reliable part; a warning is raised when the items do not add up to the total.
- A camt batch entry with several transactions is kept as one line, with a warning.
- A file with several accounts is merged into one list, with a warning.
- MT940, PDF statements and investment sections of QIF are not supported.
- The fixtures are invented. No real bank data is in this repository; test with your own exports before relying on it.

### Development

```bash
npm ci
npm run lint
npm test
npm run build
```

## License

MIT. See [LICENSE](LICENSE).
