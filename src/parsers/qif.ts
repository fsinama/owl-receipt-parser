import { clean, inferDateOrder, parseAmount, parseDate, withIds } from "../normalize.ts";
import {
  type ParsedDocument,
  ParseError,
  type ParseOptions,
  type Parser,
  type Transaction,
  type Warning,
} from "../types.ts";

const MONEY_SECTIONS = /^!type:(bank|cash|ccard|oth a|oth l)\s*$/i;

// Quicken writes 1/15'26 for the year 2026.
const qifDate = (raw: string): string => raw.replace(/\s/g, "").replace("'", "/");

export const qifParser: Parser = {
  name: "qif",

  detect(text) {
    return /^\s*!(Type|Account|Option):/i.test(text) ? 1 : 0;
  },

  parse(text: string, options: ParseOptions): ParsedDocument {
    const currency = (options.currency ?? "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new ParseError("QIF files do not state their currency, pass one with --currency");
    }
    const lines = text.split(/\r?\n/);
    const warnings: Warning[] = [];
    const records: { line: number; fields: Map<string, string> }[] = [];
    let inMoney = false;
    let seenType = false;
    let fields = new Map<string, string>();
    let start = 0;
    lines.forEach((raw, index) => {
      const line = raw.trimEnd();
      if (line.startsWith("!")) {
        const money = MONEY_SECTIONS.test(line);
        if (/^!type:/i.test(line)) {
          seenType = true;
          if (!money)
            warnings.push({
              line: index + 1,
              message: `section ${line} is not a list of transactions: skipped`,
            });
        }
        inMoney = money;
        fields = new Map();
        return;
      }
      if (!inMoney || line === "") return;
      if (line === "^") {
        if (fields.size > 0) records.push({ line: start, fields });
        fields = new Map();
        return;
      }
      if (fields.size === 0) start = index + 1;
      const code = line[0] as string;
      // Split lines (S, E, $) repeat inside one record: the T total already covers them.
      if (!fields.has(code)) fields.set(code, line.slice(1).trim());
    });
    if (fields.size > 0) records.push({ line: start, fields });
    if (!seenType) throw new ParseError("no !Type: header found");

    const order =
      options.dateOrder ??
      inferDateOrder(records.map((record) => qifDate(record.fields.get("D") ?? ""))) ??
      "dmy";
    const transactions: Omit<Transaction, "id">[] = [];
    for (const record of records) {
      const date = parseDate(qifDate(record.fields.get("D") ?? ""), order);
      const rawAmount = record.fields.get("T") ?? record.fields.get("U");
      if (!date || rawAmount === undefined) {
        warnings.push({
          line: record.line,
          message: "skipped: record without a valid D date or T amount",
        });
        continue;
      }
      const payee = clean(record.fields.get("P"));
      const memo = clean(record.fields.get("M"));
      const reference = clean(record.fields.get("N"));
      transactions.push({
        date,
        amount: parseAmount(rawAmount, currency),
        currency,
        description: [...new Set([payee, memo].filter((part) => part !== ""))].join(" - "),
        ...(payee ? { counterparty: payee } : {}),
        ...(reference ? { reference } : {}),
      });
    }
    return {
      schemaVersion: 1,
      kind: "statement",
      source: { format: "qif", ...(options.file ? { file: options.file } : {}) },
      currency,
      transactions: withIds(transactions),
      warnings,
    };
  },
};
