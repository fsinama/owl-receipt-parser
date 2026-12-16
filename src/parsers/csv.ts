import { clean, inferDateOrder, parseAmount, parseDate, withIds } from "../normalize.ts";
import {
  type ParsedDocument,
  ParseError,
  type ParseOptions,
  type Parser,
  type Transaction,
  type Warning,
} from "../types.ts";

type Field =
  | "date"
  | "valueDate"
  | "description"
  | "counterparty"
  | "amount"
  | "debit"
  | "credit"
  | "currency"
  | "reference";

// Tested in order against the header once lowercased, without accents or punctuation.
const HEADERS: [Field, RegExp][] = [
  ["valueDate", /^(date (de )?valeur|value date|valuta|wertstellung)/],
  [
    "date",
    /^(date|date (de l )?operation|date comptable|date d operation|booking date|transaction date|posting date|posted date|buchungstag|datum)$/,
  ],
  ["debit", /^(debit|debits|withdrawal|withdrawals|paid out|money out|sortie|soll)( .*)?$/],
  ["credit", /^(credit|credits|deposit|deposits|paid in|money in|entree|haben)( .*)?$/],
  ["amount", /^(montant|amount|betrag|value|somme)( .*)?$/],
  ["currency", /^(devise|currency|ccy|wahrung|monnaie)$/],
  [
    "counterparty",
    /^(payee|counterparty|beneficiary|beneficiaire|tiers|merchant|name|nom|empfanger|auftraggeber)( .*)?$/,
  ],
  [
    "reference",
    /^(reference|ref|transaction id|id|numero|cheque number|n de cheque|numero de cheque)( .*)?$/,
  ],
  [
    "description",
    /^(libelle|description|label|memo|details|narrative|intitule|verwendungszweck|communication|text)( .*)?$/,
  ],
];

function headerKey(cell: string): string {
  return cell
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function mapHeader(cells: string[]): Partial<Record<Field, number>> {
  const columns: Partial<Record<Field, number>> = {};
  cells.forEach((cell, index) => {
    const key = headerKey(cell);
    const field = HEADERS.find(
      ([name, pattern]) => columns[name] === undefined && pattern.test(key),
    )?.[0];
    if (field) columns[field] = index;
  });
  return columns;
}

function usable(columns: Partial<Record<Field, number>>): boolean {
  const hasAmount =
    columns.amount !== undefined || columns.debit !== undefined || columns.credit !== undefined;
  return columns.date !== undefined && hasAmount;
}

/** RFC 4180 reader: quoted fields, doubled quotes, line breaks inside quotes. */
export function readCsv(text: string, delimiter: string): { cells: string[]; line: number }[] {
  const rows: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    cells.push(field);
    if (cells.some((cell) => cell.trim() !== "")) rows.push({ cells, line: rowLine });
    cells = [];
    field = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else {
        if (char === "\n") line++;
        field += char;
      }
    } else if (char === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (char === delimiter) {
      cells.push(field);
      field = "";
    } else if (char === "\n") {
      endRow();
      line++;
      rowLine = line;
    } else if (char !== "\r") field += char;
  }
  if (field !== "" || cells.length > 0) endRow();
  return rows;
}

function locateHeader(
  text: string,
): { delimiter: string; index: number; columns: Partial<Record<Field, number>> } | null {
  let best: {
    delimiter: string;
    index: number;
    columns: Partial<Record<Field, number>>;
    score: number;
  } | null = null;
  for (const delimiter of [";", ",", "\t", "|"]) {
    const rows = readCsv(text.split("\n").slice(0, 40).join("\n"), delimiter);
    rows.forEach((row, index) => {
      const columns = mapHeader(row.cells);
      const score = Object.keys(columns).length;
      if (usable(columns) && (best === null || score > best.score))
        best = { delimiter, index, columns, score };
    });
  }
  return best;
}

export const csvParser: Parser = {
  name: "csv",

  detect(text, file) {
    if (!locateHeader(text)) return 0;
    return file?.toLowerCase().endsWith(".csv") ? 0.9 : 0.6;
  },

  parse(text: string, options: ParseOptions): ParsedDocument {
    const header = locateHeader(text);
    if (!header) {
      throw new ParseError(
        "no header row with a date column and an amount, debit or credit column was found",
      );
    }
    const { delimiter, columns } = header;
    const rows = readCsv(text, delimiter);
    const headerRow = rows[header.index] as { cells: string[] };
    const data = rows.slice(header.index + 1);
    const cell = (row: { cells: string[] }, field: Field): string =>
      columns[field] === undefined ? "" : (row.cells[columns[field] as number] ?? "").trim();

    const hinted = [columns.amount, columns.debit, columns.credit]
      .map((index) =>
        index === undefined ? undefined : /\b([A-Z]{3})\b/.exec(headerRow.cells[index] ?? "")?.[1],
      )
      .find((code) => code !== undefined);
    const order =
      options.dateOrder ?? inferDateOrder(data.map((row) => cell(row, "date"))) ?? "dmy";

    const warnings: Warning[] = [];
    const transactions: Omit<Transaction, "id">[] = [];
    for (const row of data) {
      const date = parseDate(cell(row, "date"), order);
      if (!date) {
        // Banks close a file with totals or a balance line: report them instead of failing.
        warnings.push({
          line: row.line,
          message: `skipped: '${clean(cell(row, "date"))}' is not a date`,
        });
        continue;
      }
      const currency = (cell(row, "currency") || hinted || options.currency || "").toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) {
        throw new ParseError(`line ${row.line}: the currency is unknown, pass one with --currency`);
      }
      let amount: number;
      try {
        if (cell(row, "amount") !== "") amount = parseAmount(cell(row, "amount"), currency);
        else {
          const debit =
            cell(row, "debit") === "" ? 0 : Math.abs(parseAmount(cell(row, "debit"), currency));
          const credit =
            cell(row, "credit") === "" ? 0 : Math.abs(parseAmount(cell(row, "credit"), currency));
          if (cell(row, "debit") === "" && cell(row, "credit") === "")
            throw new ParseError("no amount");
          amount = credit - debit;
        }
      } catch (error) {
        warnings.push({ line: row.line, message: `skipped: ${(error as Error).message}` });
        continue;
      }
      const valueDate = parseDate(cell(row, "valueDate"), order);
      const counterparty = clean(cell(row, "counterparty"));
      const reference = clean(cell(row, "reference"));
      transactions.push({
        date,
        ...(valueDate ? { valueDate } : {}),
        amount,
        currency,
        description: clean(cell(row, "description")) || counterparty,
        ...(counterparty ? { counterparty } : {}),
        ...(reference ? { reference } : {}),
      });
    }
    const currencies = [...new Set(transactions.map((transaction) => transaction.currency))];
    return {
      schemaVersion: 1,
      kind: "statement",
      source: { format: "csv", ...(options.file ? { file: options.file } : {}) },
      ...(currencies.length === 1 ? { currency: currencies[0] as string } : {}),
      transactions: withIds(transactions),
      warnings,
    };
  },
};
