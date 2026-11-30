// All text here is made up. Real OCR reading order can differ, so both common ones are covered.
import { describe, expect, test } from "bun:test";

import { parseInvoiceFields } from "../src/services/invoiceParser.js";

const numberIn = (text) => parseInvoiceFields(text).invoiceNo;

const HEADER = `TAX INVOICE
(ORIGINAL FOR RECIPIENT)
ACME PLASTICS
PLOT NO.114C, 2ND ROAD, IDA
Ph: 9876543210
GSTIN/UIN: 37AAAAA0000A1Z5
`;

describe("the invoice number comes from its label", () => {
  test("not from the heading, the address or the tax number", () => {
    expect(numberIn(`${HEADER}Invoice No. AC/415\nDated 12-Nov-26`)).toBe(
      "AC/415",
    );
  });

  test("labels read across, then their values", () => {
    expect(
      numberIn(
        `${HEADER}Invoice No. e-Way Bill No. Dated\nAC/415 100000000000 12-Nov-26`,
      ),
    ).toBe("AC/415");
  });

  test("each label and value on its own line", () => {
    expect(
      numberIn(
        `${HEADER}Invoice No.\ne-Way Bill No.\n100000000000\nDated\n12-Nov-26\nAC/415\nDelivery Note`,
      ),
    ).toBe("AC/415");
  });

  test("the e-way bill number is never taken, even when it comes first", () => {
    expect(
      numberIn(`${HEADER}e-Way Bill No. 100000000000\nInvoice No. 415`),
    ).toBe("415");
  });

  for (const [label, text] of [
    ["Invoice Number", "Invoice Number: INV-2026-009"],
    ["Invoice #", "Invoice # INV-2026-009"],
    ["Inv. No", "Inv. No: INV-2026-009"],
    ["Bill No", "Bill No. INV-2026-009"],
    ["Invoice with a colon", "Invoice: INV-2026-009"],
    ["Invoice then the number", "Invoice INV-2026-009"],
    ["Vch/Bill No", "Vch/Bill No\nINV-2026-009"],
  ]) {
    test(`written as "${label}"`, () => {
      expect(numberIn(`${HEADER}${text}\nTotal 100.00`)).toBe("INV-2026-009");
    });
  }

  test("an invoice label wins over a bill label printed earlier", () => {
    expect(numberIn("Bill No. 77\nInvoice No. AC/415")).toBe("AC/415");
  });

  test("dates, amounts and phone numbers after the label are passed over", () => {
    expect(
      numberIn(
        "Invoice No.\n12/11/2026\n12-Nov-2026\n1,12,500.00\n9876543210\nAC/415",
      ),
    ).toBe("AC/415");
  });
});

describe("a blank is better than a wrong number", () => {
  test("a heading alone gives nothing", () => {
    expect(numberIn(HEADER)).toBeNull();
  });

  test("a label with no usable value gives nothing", () => {
    expect(numberIn("Invoice No.\nDated\n12-Nov-26")).toBeNull();
  });

  test("'invoice not valid' is not a label", () => {
    expect(
      numberIn("This invoice not valid without stamp. Section 31"),
    ).toBeNull();
  });
});

test("date and total are read as before", () => {
  const fields = parseInvoiceFields(
    `${HEADER}Invoice No. AC/415\n12-Nov-26\n1,125.00\nTotal ₹ 14,750.00`,
  );
  expect(fields.invoiceDate.toISOString()).toStartWith("2026-11-12");
  expect(fields.amount).toBe(14750);
});
