import { clean, parseAmount, parseDate, withIds } from "../normalize.ts";
import {
  type ParsedDocument,
  ParseError,
  type ParseOptions,
  type Parser,
  type Transaction,
  type Warning,
} from "../types.ts";
import { find, findAll, parseXml, textOf, type XmlNode } from "../xml.ts";

// camt.052 (intraday report), camt.053 (statement) and camt.054 (notification) share the entry structure.
const ROOTS: [root: string, list: string][] = [
  ["BkToCstmrStmt", "Stmt"],
  ["BkToCstmrAcctRpt", "Rpt"],
  ["BkToCstmrDbtCdtNtfctn", "Ntfctn"],
];

function partyName(details: XmlNode | undefined, role: "Cdtr" | "Dbtr"): string | undefined {
  const party = find(details, "RltdPties", role);
  // Version 08 and later wrap the party in <Pty>.
  return textOf(party, "Pty", "Nm") ?? textOf(party, "Nm");
}

export const camt053Parser: Parser = {
  name: "camt053",

  detect(text) {
    const head = text.slice(0, 4_000);
    return /urn:iso:std:iso:20022:tech:xsd:camt\.05[234]|<(\w+:)?BkToCstmr(Stmt|AcctRpt|DbtCdtNtfctn)[\s>]/.test(
      head,
    )
      ? 1
      : 0;
  },

  parse(text: string, options: ParseOptions): ParsedDocument {
    const document = find(parseXml(text), "Document");
    const located = ROOTS.map(([root, list]) => findAll(find(document, root), list)).find(
      (list) => list.length > 0,
    );
    if (!located) throw new ParseError("no camt.052, camt.053 or camt.054 statement found");

    const warnings: Warning[] = [];
    if (located.length > 1)
      warnings.push({
        message: `${located.length} statements in the file: their entries are merged`,
      });
    const transactions: Omit<Transaction, "id">[] = [];
    let record = 0;
    for (const statement of located) {
      for (const entry of findAll(statement, "Ntry")) {
        record++;
        const status = textOf(entry, "Sts", "Cd") ?? textOf(entry, "Sts");
        if (status !== undefined && status !== "BOOK") {
          warnings.push({
            line: record,
            message: `skipped: entry with status ${status} is not booked`,
          });
          continue;
        }
        const amountNode = find(entry, "Amt");
        const currency = (amountNode?.attributes.Ccy ?? "").toUpperCase();
        const date = parseDate(
          textOf(entry, "BookgDt", "Dt") ?? textOf(entry, "BookgDt", "DtTm") ?? "",
        );
        const direction = textOf(entry, "CdtDbtInd");
        if (
          !amountNode ||
          !/^[A-Z]{3}$/.test(currency) ||
          !date ||
          (direction !== "CRDT" && direction !== "DBIT")
        ) {
          warnings.push({
            line: record,
            message: "skipped: entry without amount, currency, booking date or direction",
          });
          continue;
        }
        const reversal = textOf(entry, "RvslInd") === "true";
        const sign = (direction === "CRDT") !== reversal ? 1 : -1;
        const details = findAll(find(entry, "NtryDtls"), "TxDtls");
        const first = details[0];
        if (details.length > 1) {
          warnings.push({
            line: record,
            message: `batch entry of ${details.length} transactions kept as one line`,
          });
        }
        const remittance = findAll(find(first, "RmtInf"), "Ustrd").map((node) => node.text);
        const counterparty = partyName(first, sign > 0 ? "Dbtr" : "Cdtr");
        const endToEnd = textOf(first, "Refs", "EndToEndId");
        const reference =
          textOf(entry, "AcctSvcrRef") ?? (endToEnd === "NOTPROVIDED" ? undefined : endToEnd);
        const valueDate = parseDate(
          textOf(entry, "ValDt", "Dt") ?? textOf(entry, "ValDt", "DtTm") ?? "",
        );
        transactions.push({
          date,
          ...(valueDate ? { valueDate } : {}),
          amount: sign * parseAmount(amountNode.text, currency),
          currency,
          description: clean(remittance.join(" ") || textOf(entry, "AddtlNtryInf") || counterparty),
          ...(counterparty ? { counterparty: clean(counterparty) } : {}),
          ...(reference ? { reference } : {}),
        });
      }
    }
    const account = find(located[0], "Acct");
    const iban = textOf(account, "Id", "IBAN");
    const number = textOf(account, "Id", "Othr", "Id");
    const name = textOf(account, "Nm") ?? textOf(account, "Ownr", "Nm");
    const currency = textOf(account, "Ccy") ?? options.currency;
    return {
      schemaVersion: 1,
      kind: "statement",
      source: { format: "camt053", ...(options.file ? { file: options.file } : {}) },
      ...(iban || number || name
        ? {
            account: {
              ...(iban ? { iban } : {}),
              ...(!iban && number ? { number } : {}),
              ...(name ? { name } : {}),
            },
          }
        : {}),
      ...(currency ? { currency: currency.toUpperCase() } : {}),
      transactions: withIds(transactions),
      warnings,
    };
  },
};
