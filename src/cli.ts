import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createRegistry,
  documentSchema,
  type ParsedDocument,
  ParseError,
  VERSION,
} from "./index.ts";

const HELP = `Usage: owl-receipt-parser [options] <file...>

Reads bank exports (CSV, OFX/QFX, QIF, camt.052/053/054) and plain-text
receipts, and prints one normalised JSON document per file.

Options:
  -f, --format <name>      auto (default), csv, ofx, qif, camt053 or receipt
  -c, --currency <code>    Currency when the file does not state it (QIF, some CSV)
      --date-order <o>     dmy or mdy, for dates like 03/04/2026 (default: inferred, then dmy)
      --transactions       Print the transactions only, one JSON object per line
      --compact            Print each document on one line
      --schema             Print the JSON Schema of the output and exit
  -h, --help
  -v, --version

Exit codes: 0 parsed, 1 at least one file could not be parsed, 2 usage error.
`;

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
}

const defaultIO: CliIO = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
};

export function run(argv: string[], io: CliIO = defaultIO): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: "string", short: "f", default: "auto" },
        currency: { type: "string", short: "c" },
        "date-order": { type: "string" },
        transactions: { type: "boolean", default: false },
        compact: { type: "boolean", default: false },
        schema: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    io.stderr(`${(error as Error).message}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (values.help) {
    io.stdout(HELP);
    return 0;
  }
  if (values.schema) {
    io.stdout(`${JSON.stringify(documentSchema, null, 2)}\n`);
    return 0;
  }
  const registry = createRegistry();
  const format = String(values.format);
  if (format !== "auto" && !registry.parsers.some((parser) => parser.name === format)) {
    io.stderr(`Unknown format '${format}'\n`);
    return 2;
  }
  const order = values["date-order"];
  if (order !== undefined && order !== "dmy" && order !== "mdy") {
    io.stderr("--date-order must be dmy or mdy\n");
    return 2;
  }
  const currency = typeof values.currency === "string" ? values.currency.toUpperCase() : undefined;
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) {
    io.stderr("--currency must be a 3-letter ISO 4217 code\n");
    return 2;
  }
  if (positionals.length === 0) {
    io.stderr(HELP);
    return 2;
  }

  let failed = false;
  for (const file of positionals) {
    let document: ParsedDocument;
    try {
      document = registry.parse(readFileSync(resolve(io.cwd, file)), {
        format,
        file: basename(file),
        ...(currency ? { currency } : {}),
        ...(order ? { dateOrder: order } : {}),
      });
    } catch (error) {
      const reason =
        error instanceof ParseError
          ? error.message
          : (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "file not found"
            : String(error);
      io.stderr(`${file}: ${reason}\n`);
      failed = true;
      continue;
    }
    for (const warning of document.warnings) {
      io.stderr(`${file}${warning.line ? `:${warning.line}` : ""}: ${warning.message}\n`);
    }
    if (values.transactions) {
      for (const transaction of document.transactions)
        io.stdout(`${JSON.stringify(transaction)}\n`);
    } else io.stdout(`${JSON.stringify(document, null, values.compact ? undefined : 2)}\n`);
  }
  return failed ? 1 : 0;
}
