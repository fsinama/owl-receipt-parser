import { decode } from "./normalize.ts";
import { camt053Parser } from "./parsers/camt053.ts";
import { csvParser } from "./parsers/csv.ts";
import { ofxParser } from "./parsers/ofx.ts";
import { qifParser } from "./parsers/qif.ts";
import { receiptParser } from "./parsers/receipt.ts";
import { type ParsedDocument, ParseError, type ParseOptions, type Parser } from "./types.ts";

export {
  clean,
  decode,
  exponent,
  inferDateOrder,
  parseAmount,
  parseDate,
  withIds,
} from "./normalize.ts";
export { readCsv } from "./parsers/csv.ts";
export { documentSchema } from "./schema.ts";
export * from "./types.ts";
export { find, findAll, parseXml, textOf, type XmlNode } from "./xml.ts";
export { camt053Parser, csvParser, ofxParser, qifParser, receiptParser };

export interface Registry {
  readonly parsers: readonly Parser[];
  /** Adds a parser. It takes precedence over a built-in one of the same name. */
  register(parser: Parser): void;
  /** Name of the best matching parser, or null when none recognises the input. */
  detect(input: string | Uint8Array, file?: string): string | null;
  parse(input: string | Uint8Array, options?: ParseOptions & { format?: string }): ParsedDocument;
}

export function createRegistry(
  initial: Parser[] = [camt053Parser, ofxParser, qifParser, csvParser, receiptParser],
): Registry {
  const parsers = [...initial];
  const text = (input: string | Uint8Array): string =>
    typeof input === "string" ? input.replace(/^﻿/, "") : decode(input);
  const best = (content: string, file?: string): Parser | null => {
    let winner: Parser | null = null;
    let top = 0;
    for (const parser of parsers) {
      const score = parser.detect(content, file);
      if (score > top) {
        top = score;
        winner = parser;
      }
    }
    return winner;
  };
  return {
    parsers,
    register(parser) {
      const existing = parsers.findIndex((candidate) => candidate.name === parser.name);
      if (existing !== -1) parsers.splice(existing, 1);
      parsers.unshift(parser);
    },
    detect: (input, file) => best(text(input), file)?.name ?? null,
    parse(input, options = {}) {
      const content = text(input);
      const { format, ...rest } = options;
      const parser =
        format === undefined || format === "auto"
          ? best(content, rest.file)
          : parsers.find((candidate) => candidate.name === format);
      if (!parser) {
        throw new ParseError(
          format === undefined || format === "auto"
            ? "unrecognised format: pass one with --format"
            : `unknown format '${format}' (known: ${parsers.map((candidate) => candidate.name).join(", ")})`,
        );
      }
      return parser.parse(content, rest);
    },
  };
}

const defaultRegistry = createRegistry();

/** Parses a bank export or a receipt with the built-in parsers. */
export function parse(
  input: string | Uint8Array,
  options?: ParseOptions & { format?: string },
): ParsedDocument {
  return defaultRegistry.parse(input, options);
}

export function detect(input: string | Uint8Array, file?: string): string | null {
  return defaultRegistry.detect(input, file);
}
