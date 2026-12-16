import { clean, parseAmount, parseDate, withIds } from "../normalize.ts";
import {
  type ParsedDocument,
  ParseError,
  type ParseOptions,
  type Parser,
  type Transaction,
  type Warning,
} from "../types.ts";
import { unescapeXml } from "../xml.ts";

// Works for OFX 1.x (SGML, values end at the next tag or line) and OFX 2.x (XML).
function value(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  const text = match ? clean(unescapeXml(match[1] as string)) : "";
  return text === "" ? undefined : text;
}

function blocks(text: string, tag: string): string[] {
  return [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "gi"))].map(
    (match) => match[1] as string,
  );
}

export const ofxParser: Parser = {
  name: "ofx",

  detect(text) {
    return /^\s*OFXHEADER\s*:|<OFX>|<\?OFX /i.test(text.slice(0, 2_000)) ? 1 : 0;
  },

  parse(text: string, options: ParseOptions): ParsedDocument {
    if (!/<OFX>/i.test(text)) throw new ParseError("no <OFX> element found");
    const warnings: Warning[] = [];
    const statements = [...blocks(text, "STMTRS"), ...blocks(text, "CCSTMTRS")];
    if (statements.length > 1) {
      warnings.push({
        message: `${statements.length} accounts in the file: their transactions are merged`,
      });
    }
    const transactions: Omit<Transaction, "id">[] = [];
    let record = 0;
    for (const statement of statements.length > 0 ? statements : [text]) {
      const currency = (value(statement, "CURDEF") ?? options.currency ?? "").toUpperCase();
      for (const entry of blocks(statement, "STMTTRN")) {
        record++;
        const date = parseDate(value(entry, "DTPOSTED") ?? "");
        const rawAmount = value(entry, "TRNAMT");
        if (!date || rawAmount === undefined) {
          warnings.push({
            line: record,
            message: "skipped: transaction without DTPOSTED or TRNAMT",
          });
          continue;
        }
        if (!/^[A-Z]{3}$/.test(currency))
          throw new ParseError("the currency is unknown, pass one with --currency");
        const name = value(entry, "NAME");
        const memo = value(entry, "MEMO");
        const reference = value(entry, "FITID") ?? value(entry, "CHECKNUM");
        const valueDate = parseDate(value(entry, "DTAVAIL") ?? "");
        transactions.push({
          date,
          ...(valueDate ? { valueDate } : {}),
          amount: parseAmount(rawAmount, currency),
          currency,
          description: [
            ...new Set([name, memo].filter((part): part is string => part !== undefined)),
          ].join(" - "),
          ...(name ? { counterparty: name } : {}),
          ...(reference ? { reference } : {}),
        });
      }
    }
    const first = statements[0] ?? text;
    const number = value(first, "ACCTID");
    const currency = (value(first, "CURDEF") ?? options.currency)?.toUpperCase();
    return {
      schemaVersion: 1,
      kind: "statement",
      source: { format: "ofx", ...(options.file ? { file: options.file } : {}) },
      ...(number
        ? { account: /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(number) ? { iban: number } : { number } }
        : {}),
      ...(currency ? { currency } : {}),
      transactions: withIds(transactions),
      warnings,
    };
  },
};
