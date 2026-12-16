const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const currency = { type: "string", pattern: "^[A-Z]{3}$" } as const;
const minorUnits = {
  type: "integer",
  description: "Signed integer in minor units of the currency.",
} as const;

/** JSON Schema (draft 2020-12) of the document every parser returns. */
export const documentSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://github.com/fsinama/owl-receipt-parser/schema/document.schema.json",
  title: "owl-receipt-parser document",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "kind", "source", "transactions", "warnings"],
  properties: {
    schemaVersion: { const: 1 },
    kind: { enum: ["statement", "receipt"] },
    source: {
      type: "object",
      additionalProperties: false,
      required: ["format"],
      properties: { format: { type: "string", minLength: 1 }, file: { type: "string" } },
    },
    account: {
      type: "object",
      additionalProperties: false,
      properties: {
        iban: { type: "string" },
        number: { type: "string" },
        name: { type: "string" },
      },
    },
    currency,
    transactions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "date", "amount", "currency", "description"],
        properties: {
          id: { type: "string", pattern: "^[0-9a-f]{16}$" },
          date,
          valueDate: date,
          amount: {
            ...minorUnits,
            description: "Negative for money out, positive for money in, in minor units.",
          },
          currency,
          description: { type: "string" },
          counterparty: { type: "string", minLength: 1 },
          reference: { type: "string", minLength: 1 },
        },
      },
    },
    receipt: {
      type: "object",
      additionalProperties: false,
      required: ["merchant", "total", "currency", "items", "taxes"],
      properties: {
        merchant: { type: "string" },
        date,
        total: minorUnits,
        currency,
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["description", "amount"],
            properties: {
              description: { type: "string", minLength: 1 },
              quantity: { type: "integer", minimum: 1 },
              amount: minorUnits,
            },
          },
        },
        taxes: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["amount"],
            properties: { rate: { type: "number", minimum: 0 }, amount: minorUnits },
          },
        },
        paymentMethod: { enum: ["card", "cash", "other"] },
      },
    },
    warnings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["message"],
        properties: {
          line: { type: "integer", minimum: 1 },
          message: { type: "string", minLength: 1 },
        },
      },
    },
  },
  if: { properties: { kind: { const: "receipt" } } },
  // biome-ignore lint/suspicious/noThenProperty: "then" is a JSON Schema keyword.
  then: { required: ["receipt"] },
} as const;
