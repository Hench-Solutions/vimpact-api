import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";

import { reconcile } from "../src/services/reconciliation/build.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

// After fakeDb has swapped in the test environment.
const { isClosed, summary } =
  await import("../src/services/reconciliation/report.js");

const invoice = (n, over) => ({
  BillNo: `VIJ/${n}/2026-27`,
  InvoiceDate: "2026-11-01",
  Party: "FLIPKART",
  Amount: 1000,
  ...over,
});
const irn = (n, over) => ({
  IrnId: `IRN${n}`,
  IrnStatus: "Completed",
  VendorInvoiceId: `VIJ/${n}/2026-27`,
  InvoiceId: `ERP${n}`,
  IrnDate: "2026-11-20",
  InvoiceQuantity: 10,
  ReceivedQuantity: 10,
  RejectedQuantity: 0,
  RejectionReason: "NA",
  InvoiceAmount: 1180,
  ...over,
});
const pay = (n, amount, utr, over) => ({
  InvoiceNumber: `20261101-29-VIJ/${n}/2026-27`,
  InvoiceType: "STANDARD",
  InvoiceAmount: 1180,
  ErpId: `ERP${n}`,
  TdsAmount: -1,
  PaymentAmount: amount,
  PaymentDate: "2026-11-10",
  UtrNumber: utr,
  BankCharges: -5,
  ...over,
});
const credit = (RefNo, Deposit, TxnDate = "2026-11-10") => ({
  TxnDate,
  RefNo,
  Deposit,
});
const run = (data) =>
  reconcile({
    invoices: [],
    irns: [],
    payments: [],
    bank: [],
    today: "2026-11-20",
    ...data,
  }).rows;

describe("reconciliation rules", () => {
  test("fully paid follows the bank's rewritten references and debit notes", () => {
    const [row] = run({
      invoices: [invoice(1)],
      irns: [irn(1)],
      payments: [
        pay(1, 1079, "HSBCN52026111004016225"),
        pay(1, 100, "NFT-/XUTR/DEUTH02628139172X"),
        pay(9, -20, null, {
          InvoiceType: "CREDIT",
          InvoiceNumber: "20261105-29-SDN-ERP1",
          InvoiceAmount: -20,
        }),
      ],
      bank: [credit("HSBCN30604016225", 1074), credit("DEUTH02628139172", 95)],
    });
    expect(row).toMatchObject({
      Status: "Fully paid",
      AmountWithGst: 1180,
      RejectionReason: null,
      Settled: 1179,
      BankCharges: 10,
      BankAmount: 1169,
      BankDates: "10-11-2026",
      DebitNoteCount: 1,
      DebitNoteAmount: -20,
      Checks: "",
    });
  });

  test("paid but for up to 11% held back is fully paid; more is partly paid", () => {
    const status = (amount) =>
      run({
        invoices: [invoice(1)],
        irns: [irn(1)],
        payments: [pay(1, amount, "HSBCN52026111004016225")],
        bank: [credit("HSBCN30604016225", amount - 5)],
      })[0].Status;
    // Owed 1179 (1180 less 1 TDS): 11% is 129.69.
    expect(status(1050)).toBe("Fully paid"); // 129 held
    expect(status(1049)).toBe("Partly paid"); // 130 held
  });

  test("a row with money still held back is not closed for good", () => {
    const [row] = run({
      invoices: [invoice(1)],
      irns: [irn(1)],
      payments: [pay(1, 1100, "HSBCN52026111004016225")],
      bank: [credit("HSBCN30604016225", 1095)],
    });
    expect([row.Status, row.Balance]).toEqual(["Fully paid", 79]);
    expect(isClosed(row)).toBe(false);
  });

  test("a paid invoice adds only what reached the bank; an unpaid one its invoice", () => {
    const row = (Status, Settled, BankAmount) => ({
      Status,
      Settled,
      BankAmount,
      AmountWithGst: 118,
    });
    expect(
      summary([
        row("Fully paid", 105, 100),
        row("Paid, not in bank", 105, null),
        row("Awaiting IRN", null, null),
      ]).map((s) => [s.status, s.amount]),
    ).toEqual([
      ["Fully paid", 100],
      ["Paid, not in bank", 0],
      ["Awaiting IRN", 118],
    ]);
  });

  test("a UTR credited with more than the file lists is received, and noted", () => {
    const [row] = run({
      invoices: [invoice(1)],
      irns: [irn(1)],
      payments: [pay(1, 1179, "UTR00000001")],
      bank: [credit("X00000001", 5000)],
    });
    expect([row.Status, row.BankAmount, row.BankDates, row.Checks]).toEqual([
      "Fully paid",
      1174,
      "10-11-2026",
      "UTR00000001 is in bank with a larger amount (5000)",
    ]);
  });

  test("paid by the file but not found in the bank is not fully paid", () => {
    for (const [utr, bank] of [
      ["UTR00000001", []],
      ["UTR00000001", [credit("X00000001", 60)]],
      [null, []],
    ]) {
      const [row] = run({
        invoices: [invoice(1)],
        irns: [irn(1)],
        payments: [pay(1, 1179, utr)],
        bank,
      });
      expect([row.Status, row.BankAmount]).toEqual(["Paid, not in bank", null]);
      expect(isClosed(row)).toBe(false);
    }
  });

  test("payments with no UTR that are not set-offs are matched by amount", () => {
    const rows = run({
      invoices: [invoice(1), invoice(2)],
      payments: [pay(1, 1179, null), pay(2, 1179, null)],
      // The bank took 12 on 2348: within 1%.
      bank: [credit("SCBLH1", 2336)],
    });
    expect([rows[0].Status, rows[0].BankAmount]).toEqual(["Fully paid", 1174]);
    expect(rows[1].Status).toBe("Fully paid");
    expect(rows[0].Checks).toBe(
      "1179 paid with no UTR; probable bank match (by amount only)",
    );
  });

  test("fully paid while no more than 11% of the amount due is missing from the bank", () => {
    const status = (first, rest) =>
      run({
        invoices: [invoice(1)],
        irns: [irn(1)],
        payments: [
          pay(1, first, "UTR00000001"),
          pay(1, rest, "UTR00000002", { PaymentDate: "2026-11-18" }),
        ],
        bank: [credit("X00000001", first - 5)],
      })[0].Status;
    // Owed 1179: 11% is 129.69.
    expect(status(1050, 129)).toBe("Fully paid");
    expect(status(1049, 130)).toBe("Paid, not in bank");
  });

  test("a negative line lowers what its UTR should have brought in", () => {
    const [row] = run({
      invoices: [invoice(1)],
      payments: [
        pay(1, 1279, "UTR00000001"),
        pay(1, -100, "UTR00000001", { BankCharges: 0 }),
      ],
      bank: [credit("X00000001", 1174)],
    });
    expect(row.Checks).toBe("");
  });

  test("one day's unmatched references against one credit, marked probable", () => {
    const rows = run({
      invoices: [invoice(1), invoice(2)],
      payments: [pay(1, 505, "CC1/26"), pay(2, 305, "CC2/26")],
      bank: [credit("BOFAH1", 800)],
    });
    expect(rows.map((r) => r.BankAmount)).toEqual([500, 300]);
    expect(rows[0].Checks).toBe("CC1/26 probable bank match (by amount only)");
  });

  test("a set-off settles without money in the bank", () => {
    const note = {
      InvoiceType: "CREDIT",
      InvoiceNumber: "20261105-29-SDN-ERP1",
      InvoiceAmount: -179,
      CheckNumber: "S1",
      BankCharges: 0,
    };
    const [row] = run({
      invoices: [invoice(1)],
      payments: [
        pay(1, 1000, "UTR00000001", { CheckNumber: "C1" }),
        pay(1, 179, null, { CheckNumber: "S1", BankCharges: 0 }),
        pay(9, -179, null, note),
      ],
      bank: [credit("X00000001", 995)],
    });
    expect(row).toMatchObject({
      Status: "Fully paid",
      Settled: 1179,
      SetOff: 179,
      Balance: 0,
      NetBalance: -179,
      BankAmount: 995,
      Checks: "",
    });
  });

  test("a reference with another amount, or a late credit, is not received", () => {
    for (const [bank, check] of [
      [
        [credit("X00000001", 60)],
        "UTR00000001 is in bank with a different amount (60)",
      ],
      [
        [credit("X00000001", 100, "2026-11-13")],
        "UTR00000001 not found in bank",
      ],
      [[credit("A", 100), credit("B", 100)], "UTR00000001 not found in bank"],
    ]) {
      const [row] = run({
        invoices: [invoice(1)],
        payments: [pay(1, 105, "UTR00000001", { InvoiceAmount: 1180 })],
        bank,
      });
      expect(row.BankAmount).toBeNull();
      expect(row.Checks).toBe(check);
      expect(row.Balance).toBe(1074);
    }
  });

  test("last year's IRN is not linked; unpaid and odd amounts are flagged", () => {
    const [old, late] = run({
      invoices: [invoice(3), invoice(1, { Amount: 500 })],
      irns: [irn(3, { VendorInvoiceId: "VIJ/3/2025-26" }), irn(1)],
    });
    expect([old.IrnId, old.Checks]).toEqual([null, ""]);
    expect(late.Checks).toBe("Payment missing");
  });

  test("a wait turns into pending or due after 7 days", () => {
    // Today is 2026-11-20. Past 12 days it is still only "IRN Pending".
    const rows = run({
      invoices: [
        invoice(1, { InvoiceDate: "2026-11-13" }),
        invoice(2, { InvoiceDate: "2026-11-12" }),
        invoice(3, { InvoiceDate: "2026-11-08" }),
        invoice(4, { InvoiceDate: "2026-11-07" }),
        invoice(5),
        invoice(6),
      ],
      irns: [
        irn(5, { IrnDate: "2026-11-13" }),
        irn(6, { IrnDate: "2026-11-12" }),
        irn(9),
      ],
    });
    expect(rows.map((r) => r.Status)).toEqual([
      "Awaiting IRN",
      "IRN Pending",
      "IRN Pending",
      "IRN Pending",
      "Awaiting payment",
      "Payment Due",
    ]);
  });

  test("the day limits can be changed", () => {
    const rows = run({
      invoices: [invoice(1, { InvoiceDate: "2026-11-15" }), invoice(5)],
      irns: [irn(5, { IrnDate: "2026-11-15" }), irn(9)],
      days: { irnDays: 3, paymentDays: 10 },
    });
    expect(rows.map((r) => r.Status)).toEqual([
      "IRN Pending",
      "Awaiting payment",
    ]);
  });

  test("ages are counted to today, not to the newest IRN date", () => {
    const rows = run({
      invoices: [invoice(1, { InvoiceDate: "2026-11-18" }), invoice(2)],
      irns: [irn(2, { IrnDate: "2026-11-24" })],
      today: "2026-12-20",
    });
    expect(rows.map((r) => r.Status)).toEqual(["IRN Pending", "Payment Due"]);
  });

  test("of two IRNs made the same day, the rejected one is passed over", () => {
    const pair = [irn(1), irn(1, { IrnId: "IRN1R", IrnStatus: "Rejected" })];
    for (const irns of [pair, [...pair].reverse()]) {
      const [row] = run({ invoices: [invoice(1)], irns });
      expect([row.IrnId, row.Status]).toEqual(["IRN1", "Awaiting payment"]);
    }
  });

  test("unpaid invoices take their status from the IRN and its age", () => {
    const rows = run({
      invoices: [
        invoice(1),
        invoice(2),
        invoice(3),
        invoice(4, { InvoiceDate: "2026-11-15" }),
        invoice(5),
      ],
      irns: [
        irn(1),
        irn(2, { IrnStatus: "Pending Reconciliation" }),
        irn(3, { VendorInvoiceId: "VIJ/3/2025-27" }),
      ],
      payments: [pay(5, null, null)],
    });
    expect(rows.map((r) => r.Status)).toEqual([
      "Awaiting payment",
      "Awaiting payment",
      "Awaiting payment",
      "Awaiting IRN",
      "IRN Pending",
    ]);
    // A receipt still under way waits for payment too; Checks says where it is.
    expect(rows[1].Checks).toContain("IRN report says Pending Reconciliation");
    expect(rows[2].IrnId).toBe("IRN3");
    expect(rows[2].Checks).toContain("IRN report has it as VIJ/3/2025-27");
  });
});

describe("the working behind a status", () => {
  test("sums, payment lines and the bank credit each was found as", () => {
    const [row] = reconcile({
      invoices: [invoice(1)],
      irns: [irn(1)],
      payments: [
        pay(1, 1079, "HSBCN52026111004016225"),
        pay(1, 50, "NOTINBANK1234"),
        pay(1, 0, null, { CheckNumber: "S1" }),
      ],
      bank: [credit("HSBCN30604016225", 1074)],
      working: true,
    }).rows;
    const w = row.Working;
    expect([w.due, w.settled, w.balance]).toEqual([1179, 1129, 50]);
    expect(row.Status).toBe("Fully paid"); // only 100 of 1179 is not in the bank
    expect(w.payments.map((p) => [p.kind, p.bank.result])).toEqual([
      ["Cash", "Matched"],
      ["Cash", "Not found in the bank statement"],
    ]);
    expect(w.payments[0].bank).toMatchObject({
      reference: "HSBCN30604016225",
      credited: 1074,
      expected: 1074,
    });
  });

  test("is only built when asked for", () => {
    const [row] = reconcile({
      invoices: [invoice(1)],
      irns: [],
      payments: [],
      bank: [],
    }).rows;
    expect(row.Working).toBeUndefined();
  });
});

describe("POST /Report/reconciliation", () => {
  // Statuses age against today, so the day is fixed.
  beforeAll(() => setSystemTime(new Date("2026-11-05T06:00:00Z")));
  afterAll(() => setSystemTime());
  beforeEach(() => db.reset());
  const ask = (body, as = 1) =>
    call("/Report/reconciliation", { as, method: "POST", body });
  const dump = (type) =>
    db.db
      .query(
        "INSERT INTO TrnDump (TypeKey, FileName, FilePath, Status, UploadedBy, IsActive) VALUES (?, 'f.xlsx', 'p', 'completed', 1, 1) RETURNING DumpId",
      )
      .get(type).DumpId;
  const insert = (table, id, values) =>
    db.db.run(
      `INSERT INTO ${table} (DumpId, ExcelRow, ${Object.keys(values).join(", ")}) VALUES (${id}, 1, ${Object.keys(
        values,
      )
        .map(() => "?")
        .join(", ")})`,
      Object.values(values),
    );
  const bill = (n, amount, day = "2026-11-01") =>
    insert("TrnDumpInvoiceRow", dump("invoice"), {
      InvoiceDate: day,
      BillNo: `VIJ/${n}/2026-27`,
      Particulars: n === 2 ? "OTHER LTD" : "FLIPKART",
      ItemDetails: "x",
      AmountWithGst: amount,
    });
  const paid = (n) =>
    insert("TrnDumpPayoutRow", dump("payout"), {
      InvoiceNumber: `20261101-29-VIJ/${n}/2026-27`,
      CheckNumber: `C${n}`,
      InvoiceType: "STANDARD",
      InvoiceAmount: 118,
      TdsAmount: 0,
      PaymentAmount: 118,
      PaymentDate: "2026-11-10",
      UtrNumber: `UTR0000000${n}`,
      BankCharges: 0,
    });
  const deposit = (n) =>
    insert("TrnDumpBankRow", dump("bank"), {
      TxnDate: "2026-11-10",
      ValueDate: "2026-11-10",
      RefNo: `UTR0000000${n}`,
      Deposit: 118,
      ClosingBalance: 1,
    });

  test("is for the Invoice Reconciliation page only, and needs something to look for", async () => {
    const empty = await ask({});
    expect([empty.status, empty.message]).toEqual([
      422,
      "Choose a date range, a status or some text to search.",
    ]);
    const some = await ask({ from: "2026-11-01" });
    expect([some.status, some.obj.rows]).toEqual([200, []]);
    for (const as of [2, 3])
      expect((await ask({ from: "2026-11-01" }, as)).status).toBe(403);
  });

  test("filters, counts by status, and keeps a closed invoice's status", async () => {
    bill(1, 100);
    bill(2, 100);
    bill(3, 100, "2026-12-01");
    paid(1);
    deposit(1);
    const first = (await ask({ from: "2026-11-01", to: "2026-11-30" })).obj;
    expect(first.rows.map((r) => [r.BillNo, r.Status, r.SNo])).toEqual([
      ["VIJ/1/2026-27", "Fully paid", 1],
      ["VIJ/2/2026-27", "Awaiting IRN", 2],
    ]);
    const kept = db.db
      .query(
        "SELECT BillNo, Status, IsClosed FROM TrnInvoiceRecon ORDER BY BillNo",
      )
      .all();
    expect(kept).toEqual([
      { BillNo: "VIJ/1/2026-27", Status: "Fully paid", IsClosed: 1 },
      { BillNo: "VIJ/2/2026-27", Status: "Awaiting IRN", IsClosed: 0 },
    ]);

    // The closed invoice is not worked out again: its payment may go, its row stays.
    db.db.run("DELETE FROM TrnDumpPayoutRow");
    const again = (await ask({ search: "flipkart", from: "2026-11-01" })).obj;
    expect(again.rows.map((r) => [r.BillNo, r.Status])).toEqual([
      ["VIJ/1/2026-27", "Fully paid"],
      ["VIJ/3/2026-27", "Awaiting IRN"],
    ]);
    expect(again.counts).toEqual([
      { status: "Fully paid", count: 1, amount: 118 },
      { status: "Awaiting IRN", count: 1, amount: 118 },
    ]);
    const only = (await ask({ status: "Awaiting IRN", search: "flipkart" }))
      .obj;
    expect(only.rows).toHaveLength(1);
    expect(only.counts).toHaveLength(2);

    // A changed amount means a different invoice: worked out again.
    db.db.run(
      "UPDATE TrnDumpInvoiceRow SET AmountWithGst = 200 WHERE BillNo = 'VIJ/1/2026-27'",
    );
    const changed = (await ask({ from: "2026-11-01", to: "2026-11-01" })).obj;
    expect(changed.rows[0].Status).toBe("Awaiting IRN");
  });

  test("deleting or correcting a payment file clears the saved statuses", async () => {
    bill(1, 100);
    const payout = dump("payout");
    insert("TrnDumpPayoutRow", payout, {
      InvoiceNumber: "20261101-29-VIJ/1/2026-27",
      CheckNumber: "C1",
      InvoiceType: "STANDARD",
      InvoiceAmount: 118,
      TdsAmount: 0,
      PaymentAmount: 118,
      PaymentDate: "2026-11-10",
      UtrNumber: "UTR00000001",
      BankCharges: 0,
    });
    deposit(1);
    const status = async () =>
      (await ask({ from: "2026-11-01" }, 9)).obj.rows[0].Status;
    expect(await status()).toBe("Fully paid");
    expect(
      db.db.query("SELECT COUNT(*) AS n FROM TrnInvoiceRecon").get().n,
    ).toBe(1);
    const gone = await call("/Dump", {
      as: 9,
      body: { Mode: "Delete", DumpId: payout },
    });
    expect(gone.status).toBe(200);
    expect(
      db.db.query("SELECT COUNT(*) AS n FROM TrnInvoiceRecon").get().n,
    ).toBe(0);
    expect(await status()).toBe("Awaiting IRN");
  });

  test("working: one invoice's sums, for the same page only", async () => {
    bill(1, 100);
    paid(1);
    deposit(1);
    const ask2 = (body, as = 1) =>
      call("/Report/reconciliation/working", { as, method: "POST", body });
    const ok = (await ask2({ bill: "VIJ/1/2026-27" })).obj;
    expect(ok).toMatchObject({ status: "Fully paid", balance: 0 });
    expect(ok.payments[0].bank.result).toBe("Matched");
    expect((await ask2({ bill: "VIJ/9/2026-27" })).status).toBe(422);
    expect((await ask2({})).status).toBe(422);
    expect((await ask2({ bill: "VIJ/1/2026-27" }, 2)).status).toBe(403);
  });

  test("the day limits are saved, checked and used", async () => {
    const settings = (body, as = 1) =>
      call("/Report/settings", {
        as,
        ...(body && { method: "POST", body }),
      });
    expect((await settings()).obj).toEqual({ irnDays: 7, paymentDays: 7 });
    for (const bad of [
      { irnDays: 366, paymentDays: 7 },
      { irnDays: 0, paymentDays: 7 },
      { irnDays: 5, paymentDays: 2.5 },
      { irnDays: "5", paymentDays: 7 },
      {},
    ])
      expect((await settings(bad)).status).toBe(422);
    expect((await settings({ irnDays: 3, paymentDays: 20 })).status).toBe(200);
    expect((await settings()).obj).toEqual({ irnDays: 3, paymentDays: 20 });
    expect((await settings({ irnDays: 3, paymentDays: 3 }, 2)).status).toBe(
      403,
    );
  });
});
