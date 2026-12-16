export const VERSION = "0.1.0";

export type DocumentKind = "statement" | "receipt";

export interface Transaction {
  /** Stable identifier: the same line of the same export always gets the same id. */
  id: string;
  /** Booking date, YYYY-MM-DD. */
  date: string;
  /** Value date, YYYY-MM-DD, when the source has one. */
  valueDate?: string;
  /** Signed integer in minor units: negative for money out, positive for money in. */
  amount: number;
  /** ISO 4217 code. */
  currency: string;
  description: string;
  counterparty?: string;
  /** Identifier given by the bank (FITID, AcctSvcrRef, cheque number). */
  reference?: string;
}

export interface Account {
  iban?: string;
  number?: string;
  name?: string;
}

export interface ReceiptItem {
  description: string;
  quantity?: number;
  /** Line total in minor units. */
  amount: number;
}

export interface ReceiptTax {
  /** Rate in percent, for instance 20 or 5.5. */
  rate?: number;
  /** Tax amount in minor units. */
  amount: number;
}

export interface Receipt {
  merchant: string;
  date?: string;
  /** Amount paid, in minor units. */
  total: number;
  currency: string;
  items: ReceiptItem[];
  taxes: ReceiptTax[];
  paymentMethod?: "card" | "cash" | "other";
}

export interface Warning {
  /** 1-based line or record number in the source, when known. */
  line?: number;
  message: string;
}

export interface ParsedDocument {
  schemaVersion: 1;
  kind: DocumentKind;
  source: { format: string; file?: string };
  account?: Account;
  /** Default currency of the document. */
  currency?: string;
  transactions: Transaction[];
  receipt?: Receipt;
  /** What the parser skipped or guessed. An empty list means every record was understood. */
  warnings: Warning[];
}

export interface ParseOptions {
  /** Currency of the amounts when the source does not say. */
  currency?: string;
  /** Meaning of 03/04/2026. Default "dmy". */
  dateOrder?: "dmy" | "mdy";
  file?: string;
}

export interface Parser {
  /** Format name, used by --format. */
  name: string;
  /** Confidence from 0 (not this format) to 1 (certain). */
  detect(text: string, file?: string): number;
  parse(text: string, options: ParseOptions): ParsedDocument;
}

export class ParseError extends Error {
  override name = "ParseError";
}
