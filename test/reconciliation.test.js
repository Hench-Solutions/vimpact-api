import { beforeEach, describe, expect, test } from "bun:test";

import { reconcile } from "../src/services/reconciliation/build.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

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
  reconcile({ invoices: [], irns: [], payments: [], bank: [], ...data }).rows;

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
      "IRN Pending Reconciliation",
      "Awaiting payment",
      "Awaiting IRN",
      "IRN missing (> 12 days)",
    ]);
    expect(rows[2].IrnId).toBe("IRN3");
    expect(rows[2].Checks).toContain("IRN report has it as VIJ/3/2025-27");
  });
});

describe("GET /v1/Report/reconciliation", () => {
  beforeEach(() => db.reset());

  test("is for the MIS Reports page only", async () => {
    const admin = await call("/v1/Report/reconciliation", { as: 1 });
    expect([admin.status, admin.obj.rows]).toEqual([200, []]);
    for (const as of [2, 3])
      expect((await call("/v1/Report/reconciliation", { as })).status).toBe(
        403,
      );
  });
});
