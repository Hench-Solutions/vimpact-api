import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

/** Adds a row, by column name. */
const add = (table, row) =>
  db.db.run(
    `INSERT INTO ${table} (${Object.keys(row).join(", ")})
     VALUES (${Object.keys(row).map(() => "?")})`,
    Object.values(row),
  );
const dump = (id, type, over) =>
  add("TrnDump", {
    DumpId: id,
    TypeKey: type,
    FileName: "f.xlsx",
    FilePath: `f${id}`,
    FileSize: 1,
    Status: "completed",
    UploadedBy: 1,
    IsActive: 1,
    ...over,
  });
const line = (id, date, receipt, bill, credit, over) =>
  add("TrnDumpReceiptRow", {
    DumpId: id,
    ExcelRow: 1,
    IsActive: 1,
    VoucherDate: date,
    BillNo: receipt,
    InvoiceNo: bill,
    Account: "FLIPKART TEST",
    Debit: 0,
    Credit: credit,
    ...over,
  });
const invoice = (bill, date = "2026-10-01") =>
  add("TrnNormInvoice", {
    Source: "invoice",
    DumpId: 1,
    BillNo: bill,
    InvoiceDate: date,
    Party: "FLIPKART TEST",
    Quantity: 1,
    Amount: 1000,
  });
/** A payment in both the uploaded rows and the clean ones, seen in the bank. */
const pay = (bill, date, amount, utr, invoiceDate = "2026-01-01") => {
  const ref = `20261001-29-${bill}`;
  add("TrnDumpPayoutRow", {
    DumpId: 2,
    ExcelRow: 1,
    IsActive: 1,
    InvoiceNumber: ref,
    InvoiceDate: invoiceDate,
    InvoiceType: "STANDARD",
    PaymentAmount: amount,
    UtrNumber: utr,
    CheckNumber: ref,
  });
  add("TrnNormPayment", {
    Source: "payout",
    DumpId: 2,
    RowId: Number(utr.slice(-3)),
    Party: "Flipkart",
    InvoiceRef: ref,
    InvoiceType: "STANDARD",
    InvoiceAmount: 1180,
    PaymentAmount: amount,
    PaymentDate: date,
    UtrNumber: utr,
    PaymentRef: ref,
  });
  add("TrnNormBankCredit", {
    Source: "bank",
    DumpId: 3,
    RowId: Number(utr.slice(-3)),
    TxnDate: date,
    RefNo: utr,
    Deposit: amount,
  });
};
const report = async (as = 1) => await call("/Report/receipts", { as });
const items = async () => (await report()).obj.items;

beforeEach(() => {
  db.reset();
  dump(901, "receipt");
  dump(902, "receipt");
  dump(903, "receipt", { IsActive: 0 });
  dump(2, "payout");
  invoice("VIJ/1/2026-27", "2026-10-03");
  invoice("VIJ/2/2026-27", "2026-10-02");
  invoice("VIJ/3/2026-27", "2026-10-01");
  invoice("VIJ/4/2026-27", "2026-10-01"); // not paid, so not missed
  pay("VIJ/1/2026-27", "2026-10-10", 1180.4, "UTR10000001");
  pay("VIJ/2/2026-27", "2026-10-12", 500, "UTR10000002");
  // Flipkart typed the year its own way; the receipt has it in full.
  pay("VIJ/3/26-27", "2026-10-12", 1180, "UTR10000003");
  line(902, "2026-10-15", "RECP/9", "VIJ/3/2026-27", 900);
  line(901, "2026-10-10", "RECP/1", "VIJ/1/2026-27", 1180);
  line(901, "2026-10-12", "RECP/2", null, 0.4, { Account: "Rounded Off" });
  line(901, "2026-10-12", "RECP/2", null, 0, { Account: "BANK", Debit: 9 });
  line(901, "2026-10-09", "RECP/0", null, 77);
  line(901, "2026-10-13", "OLD", "VIJ/2/2026-27", 500, { IsActive: 0 });
  line(903, "2026-10-13", "GONE", "VIJ/2/2026-27", 500);
});

describe("receipts against what was paid", () => {
  test("by invoice date: money received and missed; no bank or rounding lines", async () => {
    expect(
      (await items()).map((r) => [
        r.invoiceNo,
        r.invoiceDate,
        r.receiptNo,
        r.receiptDate,
        r.gap,
      ]),
    ).toEqual([
      ["VIJ/3/2026-27", "2026-10-01", "RECP/9", "2026-10-15", "unmatched"],
      ["VIJ/2/2026-27", "2026-10-02", null, null, "missing"],
      ["VIJ/1/2026-27", "2026-10-03", "RECP/1", "2026-10-10", null],
      // Names no invoice, so it goes by its receipt's date.
      [null, null, "RECP/0", "2026-10-09", "unmatched"],
    ]);
    expect((await report()).obj.receiptsUpTo).toBe("2026-10-15");
  });

  test("a recorded line has the bank's three columns, a missed one its payment", async () => {
    const [unmatched, missing, recorded] = await items();
    expect(recorded).toMatchObject({
      amount: 1180,
      paid: 1180.4,
      utr: "UTR10000001",
      diff: -0.4,
    });
    expect(missing).toMatchObject({
      account: "FLIPKART TEST",
      amount: null,
      narration: "Missed in receipt",
      paid: 500,
      utr: "UTR10000002",
      diff: -500,
    });
    // Booked at another amount: the reconciliation's figure says by how much.
    expect(unmatched).toMatchObject({ paid: null, diff: null, settled: 1180 });
  });

  test("an invoice from before the uploads has the payment file's date", async () => {
    pay("VIJ/9/2025-26", "2026-10-05", 50, "UTR10000009", "2026-03-11");
    line(901, "2026-10-05", "RECP/L", "VIJ/9/2025-26", 50);
    line(901, "2026-10-02", "RECP/M", null, 5);
    expect(
      (await items()).slice(0, 4).map((r) => [r.receiptNo, r.invoiceDate]),
    ).toEqual([
      ["RECP/L", "2026-03-11"],
      ["RECP/9", "2026-10-01"],
      // The missed VIJ/2 and RECP/M are both of 2 October; the unnamed is first.
      ["RECP/M", null],
      [null, "2026-10-02"],
    ]);
  });

  test("one invoice's receipts stay together, invoices in number order", async () => {
    invoice("VIJ/10/2026-27", "2026-10-01");
    line(901, "2026-10-08", "RECP/A", "VIJ/10/2026-27", 5);
    line(901, "2026-10-20", "RECP/B", "VIJ/3/2026-27", 5);
    expect((await items()).slice(0, 3).map((r) => r.receiptNo)).toEqual([
      "RECP/9",
      "RECP/B",
      "RECP/A",
    ]);
  });

  test("a payment is given to one line, even across uploads", async () => {
    line(902, "2026-10-16", "RECP/10", "VIJ/1/2026-27", 1180);
    const both = (await items()).filter((r) => r.invoiceNo === "VIJ/1/2026-27");
    expect(both.map((r) => [r.paid, r.gap])).toEqual([
      [1180.4, null],
      [null, "unmatched"],
    ]);
  });

  test("nothing is called missing before any receipt is uploaded", async () => {
    db.db.run("UPDATE TrnDump SET IsActive = 0 WHERE TypeKey = 'receipt'");
    expect((await report()).obj).toEqual({ items: [], receiptsUpTo: null });
  });
});
