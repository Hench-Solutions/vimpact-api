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
const pay = (bill, date, amount, utr) => {
  const ref = `20261001-29-${bill}`;
  add("TrnDumpPayoutRow", {
    DumpId: 2,
    ExcelRow: 1,
    IsActive: 1,
    InvoiceNumber: ref,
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
const items = async () => {
  const first = (await report()).obj.items;
  // Asked again, the invoices come from the stored report.
  expect((await report()).obj.items).toEqual(first);
  return first;
};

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
  test("one row per paid or part paid invoice, by invoice date", async () => {
    // Neither an invoice with no payment nor one never uploaded belongs here.
    line(901, "2026-10-11", "RECP/4", "VIJ/4/2026-27", 60);
    line(901, "2026-10-11", "RECP/L", "VIJ/9/2025-26", 50);
    expect(
      (await items()).map((r) => [
        r.invoiceNo,
        r.invoiceDate,
        r.receipts.map(({ no, date }) => `${no} ${date}`).join(),
        r.gap,
      ]),
    ).toEqual([
      ["VIJ/3/2026-27", "2026-10-01", "RECP/9 2026-10-15", "unmatched"],
      ["VIJ/2/2026-27", "2026-10-02", "", "missing"],
      ["VIJ/1/2026-27", "2026-10-03", "RECP/1 2026-10-10", null],
    ]);
    expect((await report()).obj.receiptsUpTo).toBe("2026-10-15");
  });

  test("one settled by debit notes alone is listed only if a receipt has it", async () => {
    for (const [bill, id] of [
      ["VIJ/5/2026-27", 50],
      ["VIJ/6/2026-27", 60],
    ]) {
      invoice(bill, "2026-10-04");
      const ref = `20261001-29-${bill}`;
      for (const [RowId, InvoiceType, PaymentAmount] of [
        [id, "STANDARD", 1180],
        [id + 1, "CREDIT", -1180],
      ])
        add("TrnNormPayment", {
          Source: "payout",
          DumpId: 2,
          RowId,
          Party: "Flipkart",
          InvoiceRef: InvoiceType === "CREDIT" ? `DN-${id}` : ref,
          InvoiceType,
          InvoiceAmount: PaymentAmount,
          PaymentAmount,
          PaymentDate: "2026-10-14",
          PaymentRef: `CHK-${id}`,
        });
    }
    line(901, "2026-10-15", "RECP/6", "VIJ/6/2026-27", 1180);
    const listed = (await items()).map((r) => r.invoiceNo);
    expect(listed).toContain("VIJ/6/2026-27");
    expect(listed).not.toContain("VIJ/5/2026-27");
    // Neither waits for money: only VIJ/4 is still unpaid.
    const { obj } = await call("/Report/outstanding", { as: 1 });
    expect([obj.unpaid.count, obj.partlyPaid.count]).toEqual([1, 1]);
  });

  test("a recorded invoice has the bank's three columns, a missed one its payment", async () => {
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

  test("an invoice's receipts are added up in one row", async () => {
    pay("VIJ/1/2026-27", "2026-10-20", 20.1, "UTR10000004");
    line(902, "2026-10-20", "RECP/10", "VIJ/1/2026-27", 20, {
      Narration: "Balance",
    });
    // Twice in one voucher: it is still one receipt.
    line(902, "2026-10-20", "RECP/10", "VIJ/1/2026-27", 5);
    pay("VIJ/1/2026-27", "2026-10-20", 5, "UTR10000004");
    expect((await items()).at(-1)).toMatchObject({
      invoiceNo: "VIJ/1/2026-27",
      receipts: [
        { no: "RECP/1", date: "2026-10-10" },
        { no: "RECP/10", date: "2026-10-20" },
      ],
      amount: 1205,
      narration: "Balance",
      paid: 1205.5,
      utr: "UTR10000001, UTR10000004",
      diff: -0.5,
      gap: null,
    });
  });

  test("a payment is given to one receipt, even across uploads", async () => {
    line(902, "2026-10-16", "RECP/10", "VIJ/1/2026-27", 1180);
    // One of its receipts has no payment, so no sum of them can be compared.
    expect((await items()).at(-1)).toMatchObject({
      amount: 2360,
      paid: null,
      diff: null,
      gap: "unmatched",
    });
  });

  test("a receipt a little off its payment shows that payment and the gap", async () => {
    line(902, "2026-10-16", "RECP/10", "VIJ/2/2026-27", 495);
    expect((await items())[1]).toMatchObject({
      amount: 495,
      paid: 500,
      diff: -5,
      utr: "UTR10000002",
      gap: "unmatched",
    });
  });

  test("one receipt line can cover two payments", async () => {
    pay("VIJ/2/2026-27", "2026-10-14", 90.5, "UTR10000005");
    line(902, "2026-10-16", "RECP/10", "VIJ/2/2026-27", 590.5);
    expect((await items())[1]).toMatchObject({
      paid: 590.5,
      diff: 0,
      utr: "UTR10000002, UTR10000005",
      gap: null,
    });
  });

  test("invoices of one day are in number order", async () => {
    invoice("VIJ/10/2026-27", "2026-10-02");
    pay("VIJ/10/2026-27", "2026-10-12", 9, "UTR10000010");
    expect((await items()).map((r) => r.invoiceNo)).toEqual([
      "VIJ/3/2026-27",
      "VIJ/2/2026-27",
      "VIJ/10/2026-27",
      "VIJ/1/2026-27",
    ]);
  });

  test("nothing is called missing before any receipt is uploaded", async () => {
    db.db.run("UPDATE TrnDump SET IsActive = 0 WHERE TypeKey = 'receipt'");
    expect((await report()).obj).toEqual({ items: [], receiptsUpTo: null });
  });
});
