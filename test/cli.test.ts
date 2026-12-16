import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "../src/cli.ts";

function cli(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = run(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    cwd: fileURLToPath(new URL("./fixtures", import.meta.url)),
  });
  return { code, stdout, stderr };
}

describe("cli", () => {
  it("prints one document per file and warnings on stderr", () => {
    const { code, stdout, stderr } = cli("--compact", "bank-us.csv", "statement.ofx");
    assert.equal(code, 0);
    const documents = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      documents.map((document) => [
        document.source.format,
        document.source.file,
        document.transactions.length,
      ]),
      [
        ["csv", "bank-us.csv", 3],
        ["ofx", "statement.ofx", 2],
      ],
    );
    assert.equal(stderr, "statement.ofx:3: skipped: transaction without DTPOSTED or TRNAMT\n");
  });

  it("prints transactions as JSON lines", () => {
    const { code, stdout } = cli("--transactions", "-c", "usd", "quicken.qif");
    assert.equal(code, 0);
    const rows = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      rows.map((row) => row.amount),
      [-475, 250000, -12000],
    );
  });

  it("exits 1 when a file cannot be parsed, and still handles the others", () => {
    const { code, stdout, stderr } = cli("--compact", "quicken.qif", "missing.csv", "bank-us.csv");
    assert.equal(code, 1);
    assert.match(stderr, /^quicken\.qif: QIF files do not state their currency/m);
    assert.match(stderr, /^missing\.csv: file not found$/m);
    assert.equal(stdout.trim().split("\n").length, 1);
  });

  it("prints the schema, the version and usage errors", () => {
    assert.equal(JSON.parse(cli("--schema").stdout).title, "owl-receipt-parser document");
    assert.equal(cli("--version").stdout, "0.1.0\n");
    assert.equal(cli().code, 2);
    assert.equal(cli("--format", "pdf", "bank-us.csv").code, 2);
    assert.equal(cli("--date-order", "ymd", "bank-us.csv").code, 2);
    assert.equal(cli("--currency", "euro", "bank-us.csv").code, 2);
    assert.equal(cli("--nope").code, 2);
  });
});
