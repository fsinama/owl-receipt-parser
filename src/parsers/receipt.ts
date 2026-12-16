import { clean, currencyFromSymbol, parseAmount, parseDate, withIds } from "../normalize.ts";
import {
  type ParsedDocument,
  ParseError,
  type ParseOptions,
  type Parser,
  type Receipt,
  type ReceiptItem,
  type ReceiptTax,
  type Warning,
} from "../types.ts";

// An amount at the end of a line, optionally followed by a currency sign and a one-letter tax code.
const TRAILING_AMOUNT =
  /(?:[$€£]\s?)?(-?\d{1,3}(?:[ ., ]\d{3})*[.,]\d{2}|-?\d+[.,]\d{2})\s*(?:€|EUR|\$|USD|£|GBP|CHF)?\s*[A-Z*]?$/;
const DATE =
  /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\s+[\p{L}.]{3,10}\s+\d{4})\b/u;

// Most specific first: the amount actually paid wins over a generic "total".
const TOTALS = [
  /\b(net|total|montant) a payer\b/,
  /\bamount due\b|\bbalance due\b|\bgrand total\b/,
  /\btotal ttc\b|\bmontant ttc\b|\btotal incl/,
  /\bmontant total\b|\btotal eur\b|\btotal\b/,
];
const NOT_A_TOTAL =
  /sous total|subtotal|sub total|total ht|hors taxe|total tva|total tax|total vat|total remise|total discount|total articles|total items/;
const TAX = /\b(tva|vat|tax|taxe|mwst|gst)\b/;
const NOT_AN_ITEM =
  /\b(carte|cb|card|visa|mastercard|amex|especes|cash|rendu|change|monnaie|paiement|payment|remise|discount|sans contact|contactless|ticket restaurant)\b/;

const fold = (line: string): string =>
  line
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9%.,/ -]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function trailingAmount(line: string, currency: string): number | null {
  const match = TRAILING_AMOUNT.exec(line.trim());
  if (!match) return null;
  try {
    return parseAmount(match[1] as string, currency);
  } catch {
    return null;
  }
}

export const receiptParser: Parser = {
  name: "receipt",

  // Plain text is the fallback: every structured format scores higher when it matches.
  detect(text) {
    const folded = fold(text.slice(0, 6_000));
    return TOTALS.some((pattern) => pattern.test(folded)) &&
      TRAILING_AMOUNT.test(
        text.split(/\r?\n/).find((line) => TRAILING_AMOUNT.test(line.trim())) ?? "",
      )
      ? 0.3
      : 0;
  },

  parse(text: string, options: ParseOptions): ParsedDocument {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/\t/g, " ").trim())
      .filter((line) => line !== "");
    const currency = (
      currencyFromSymbol(text.replace(/\b(TVA|VAT|TTC|TAX|CB|HT)\b/g, "")) ??
      options.currency ??
      ""
    ).toUpperCase();
    const known = /^(EUR|USD|GBP|CHF|JPY|CAD|AUD)$/.test(currency)
      ? currency
      : (options.currency ?? "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(known))
      throw new ParseError("the currency is unknown, pass one with --currency");

    const folded = lines.map(fold);
    let totalIndex = -1;
    for (const pattern of TOTALS) {
      // The last matching line: a receipt prints the final total below the subtotals.
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = folded[index] as string;
        if (
          pattern.test(line) &&
          !NOT_A_TOTAL.test(line) &&
          trailingAmount(lines[index] as string, known) !== null
        ) {
          totalIndex = index;
          break;
        }
      }
      if (totalIndex !== -1) break;
    }
    if (totalIndex === -1) throw new ParseError("no total line found");
    const total = trailingAmount(lines[totalIndex] as string, known) as number;

    const merchantIndex = lines.findIndex(
      (line) => /\p{L}{2}/u.test(line) && !DATE.test(line) && !TRAILING_AMOUNT.test(line),
    );
    const merchant = clean(lines[merchantIndex === -1 ? 0 : merchantIndex]);

    let date: string | undefined;
    for (const line of lines) {
      const found = DATE.exec(line)?.[1];
      const parsed = found ? parseDate(found, options.dateOrder ?? "dmy") : null;
      if (parsed) {
        date = parsed;
        break;
      }
    }

    const firstSummary = folded.findIndex((line) => /total|sous total|subtotal/.test(line));
    const items: ReceiptItem[] = [];
    const taxes: ReceiptTax[] = [];
    lines.forEach((line, index) => {
      const key = folded[index] as string;
      const amount = trailingAmount(line, known);
      if (amount === null) return;
      if (TAX.test(key) && !/total ttc|ttc\b/.test(key.replace(TAX, ""))) {
        if (/total ht|hors taxe/.test(key)) return;
        const rate = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%/.exec(line)?.[1];
        taxes.push({ ...(rate ? { rate: Number(rate.replace(",", ".")) } : {}), amount });
        return;
      }
      if (index <= merchantIndex || index >= firstSummary || NOT_AN_ITEM.test(key)) return;
      const label = clean(line.trim().replace(TRAILING_AMOUNT, ""));
      const quantity = /^(\d{1,3})\s*[x×]\s+/i.exec(label) ?? /\s[x×]\s*(\d{1,3})$/i.exec(label);
      const description = clean(
        label.replace(/^(\d{1,3})\s*[x×]\s+/i, "").replace(/\s[x×]\s*(\d{1,3})$/i, ""),
      );
      if (!/\p{L}/u.test(description)) return;
      items.push({ description, ...(quantity ? { quantity: Number(quantity[1]) } : {}), amount });
    });

    const all = folded.join(" ");
    const paymentMethod: Receipt["paymentMethod"] =
      /\b(carte|cb|card|visa|mastercard|amex|sans contact|contactless)\b/.test(all)
        ? "card"
        : /\b(especes|cash)\b/.test(all)
          ? "cash"
          : undefined;

    const warnings: Warning[] = [];
    const sum = items.reduce((accumulator, item) => accumulator + item.amount, 0);
    if (items.length > 0 && sum !== total) {
      warnings.push({
        message: `the ${items.length} items add up to ${sum} but the total is ${total} (minor units)`,
      });
    }
    if (!date) warnings.push({ message: "no date found: the receipt has no transaction" });

    const receipt: Receipt = {
      merchant,
      ...(date ? { date } : {}),
      total,
      currency: known,
      items,
      taxes,
      ...(paymentMethod ? { paymentMethod } : {}),
    };
    return {
      schemaVersion: 1,
      kind: "receipt",
      source: { format: "receipt", ...(options.file ? { file: options.file } : {}) },
      currency: known,
      transactions: date
        ? withIds([
            {
              date,
              amount: -total,
              currency: known,
              description: merchant,
              counterparty: merchant,
            },
          ])
        : [],
      receipt,
      warnings,
    };
  },
};
