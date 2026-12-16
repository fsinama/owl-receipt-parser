import { createHash } from "node:crypto";
import { ParseError, type Transaction } from "./types.ts";

const EXPONENTS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

/** Number of decimals of a currency (2 unless listed by ISO 4217 otherwise). */
export function exponent(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

const SYMBOLS: Record<string, string> = {
  "€": "EUR",
  $: "USD",
  "£": "GBP",
  "¥": "JPY",
  CHF: "CHF",
};

export function currencyFromSymbol(text: string): string | undefined {
  for (const [symbol, code] of Object.entries(SYMBOLS)) {
    if (text.includes(symbol)) return code;
  }
  return /\b([A-Z]{3})\b/.exec(text)?.[1];
}

/**
 * Reads a printed amount into minor units without going through a float.
 * Accepts "1 234,56", "1,234.56", "1.234,56", "-12.5", "(12.50)", "12,50-", "1234".
 */
export function parseAmount(input: string, currency: string): number {
  let text = input.replace(/[\s  ']/g, "");
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[^\d.,+-]/g, "");
  if (text.endsWith("-") || text.startsWith("-")) negative = !negative;
  text = text.replace(/[+-]/g, "");
  if (!/\d/.test(text)) throw new ParseError(`not an amount: '${input}'`);

  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let decimalAt = Math.max(lastComma, lastDot);
  if (decimalAt !== -1) {
    const separator = text[decimalAt] as string;
    const decimals = text.length - decimalAt - 1;
    const repeated = text.split(separator).length > 2;
    const mixed = lastComma !== -1 && lastDot !== -1;
    // "1,234" or "1.234.567" is a thousands separator, "1,23" or "1.5" is a decimal one.
    if (repeated || (!mixed && decimals === 3 && exponent(currency) !== 3)) decimalAt = -1;
  }
  const whole = (decimalAt === -1 ? text : text.slice(0, decimalAt)).replace(/[.,]/g, "") || "0";
  const fraction = decimalAt === -1 ? "" : text.slice(decimalAt + 1);
  const digits = exponent(currency);
  if (fraction.length > digits && /[1-9]/.test(fraction.slice(digits))) {
    throw new ParseError(`'${input}' has more decimals than ${currency} allows`);
  }
  const minor =
    Number(whole) * 10 ** digits + Number(fraction.slice(0, digits).padEnd(digits, "0") || "0");
  if (!Number.isSafeInteger(minor)) throw new ParseError(`amount out of range: '${input}'`);
  return negative && minor !== 0 ? -minor : minor;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  janv: 1,
  feb: 2,
  fev: 2,
  fevr: 2,
  mar: 3,
  mars: 3,
  apr: 4,
  avr: 4,
  may: 5,
  mai: 5,
  jun: 6,
  juin: 6,
  jul: 7,
  juil: 7,
  aug: 8,
  aou: 8,
  aout: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** Reads the usual bank date formats into YYYY-MM-DD, or returns null. */
export function parseDate(input: string, order: "dmy" | "mdy" = "dmy"): string | null {
  const text = input.trim();
  let match = /^(\d{4})-?(\d{2})-?(\d{2})(?:[T\s[\d].*)?$/.exec(text);
  if (match) return build(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (match) {
    const [a, b] = [Number(match[1]), Number(match[2])];
    const year = Number(match[3]) + ((match[3] as string).length === 2 ? 2000 : 0);
    return order === "mdy" ? build(year, a, b) : build(year, b, a);
  }
  match = /^(\d{1,2})\s+([\p{L}.]+)\s+(\d{4})$/u.exec(text);
  if (match) {
    const key = (match[2] as string).normalize("NFD").replace(/[̀-ͯ.]/g, "").toLowerCase();
    const month = MONTHS[key] ?? MONTHS[key.slice(0, 4)] ?? MONTHS[key.slice(0, 3)];
    return month ? build(Number(match[3]), month, Number(match[1])) : null;
  }
  return null;
}

function build(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function clean(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Gives every transaction a stable id. Two identical lines of one file (same
 * day, amount and label) get different ids through their rank among twins.
 */
export function withIds(transactions: Omit<Transaction, "id">[]): Transaction[] {
  const seen = new Map<string, number>();
  return transactions.map((transaction) => {
    const base = [
      transaction.date,
      transaction.amount,
      transaction.currency,
      transaction.reference ?? "",
      transaction.reference ? "" : transaction.description,
    ].join("|");
    const rank = seen.get(base) ?? 0;
    seen.set(base, rank + 1);
    const id = createHash("sha256").update(`${base}|${rank}`).digest("hex").slice(0, 16);
    return { id, ...transaction };
  });
}

/** Decodes a file: UTF-8 when valid, Windows-1252 otherwise (common in bank CSV exports). */
export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * Decides whether 03/04/2026 means day first or month first from the dates
 * of the whole file. Returns null when no date settles it.
 */
export function inferDateOrder(samples: string[]): "dmy" | "mdy" | null {
  let dayFirst = false;
  let monthFirst = false;
  for (const sample of samples) {
    const match = /^\s*(\d{1,2})[/.'-](\d{1,2})[/.'-]\d{2,4}\s*$/.exec(sample);
    if (!match) continue;
    if (Number(match[1]) > 12) dayFirst = true;
    if (Number(match[2]) > 12) monthFirst = true;
  }
  if (dayFirst === monthFirst) return null;
  return dayFirst ? "dmy" : "mdy";
}
