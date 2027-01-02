import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";

import { mainParty, reconcile } from "../src/services/reconciliation/build.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

// After fakeDb has swapped in the test environment.
const { summary } = await import("../src/services/reconciliation/report.js");
const { NORMALISED, refreshSql } =
  await import("../src/services/reconciliation/normalise.js");

/** Rows written straight into the dump tables reach the clean ones, as an upload would. */
function sync() {
  for (const type of Object.keys(NORMALISED))
    for (const statement of refreshSql(type).replace(/dbo\./g, "").split(";"))
      try {
        if (statement.trim()) db.db.run(statement);
      } catch (err) {
        // A test that drops a clean table to show it is not read.
        if (!/no such table/.test(err.message)) throw err;
      }
}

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
  });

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
      Status: "Fully paid (UTR Received)",
      AmountWithGst: 1180,
      RejectionReason: null,
      Settled: 1179,
      ReportCharges: 10,
      Tds: 1,
      NetPayable: 1169,
      Paid: 1169,
      Outstanding: 0,
      BankAmount: 1169,
      BankDates: "10-11-2026",
      DebitNoteCount: 1,
      DebitNoteAmount: -20,
      Checks: "",
    });
  });

  test("what Flipkart holds back is the hair cut, and partly paid", () => {
    const [row] = run({
      invoices: [invoice(1)],
      irns: [irn(1)],
      payments: [pay(1, 1061, "HSBCN52026111004016225")],
      bank: [credit("HSBCN30604016225", 1056)],
    });
    // Owed 1180 less 1 TDS; 118 is held and 5 went in bank charges.
    expect(row).toMatchObject({
      Status: "Partly paid (UTR Received)",
      HairCut: 118,
      Charges: 5,
      NetPayable: 1056,
      Paid: 1056,
      Outstanding: 0,
      ToReceive: 118,
    });
  });

  test("a rupee of rounding is not a hair cut", () => {
    const [row] = run({
      invoices: [invoice(1)],
      payments: [pay(1, 1178, "HSBCN52026111004016225")],
      bank: [credit("HSBCN30604016225", 1173)],
    });
    expect([row.Status, row.HairCut, row.Outstanding]).toEqual([
      "Fully paid (UTR Received)",
      null,
      1,
    ]);
  });

  test("the summary adds each status up, in the client's order", () => {
    const list = run({
      invoices: [
        invoice(1),
        invoice(2, { Party: "OTHER LTD" }),
        invoice(3, { InvoiceDate: "2026-11-15" }),
        invoice(4, { InvoiceDate: "2026-11-15" }),
      ],
      payments: [pay(1, 1179, "UTR00000001")],
      bank: [credit("X00000001", 1174)],
    });
    const found = summary(list);
    expect(
      found.map((s) => [s.status, s.count, s.AmountWithGst, s.Paid]),
    ).toEqual([
      ["Awaiting IRN", 2, 2360, 0],
      ["Fully paid (UTR Received)", 1, 1180, 1174],
      ["Party not tracked", 1, 1180, 0],
    ]);
    expect(found[1]).toMatchObject({ Tds: 1, Charges: 5, Outstanding: 0 });
  });

  test("the summary counts overdue payments as awaiting payment, like the client's sheet", () => {
    const list = run({
      invoices: [invoice(1), invoice(2)],
      irns: [
        irn(1, { IrnDate: "2026-11-15" }),
        irn(2, { IrnDate: "2026-11-15" }),
      ],
      days: { irnDays: 12, paymentDays: 10 },
    });
    list[1].Status = "Payment Due";
    expect(summary(list).map((s) => [s.status, s.count, s.ToReceive])).toEqual([
      ["Awaiting payment", 2, 2360],
    ]);
  });

  test("a return lowers the net invoice; one on a paid invoice is noted", () => {
    const back = (bill, no, Quantity, Amount) => ({
      BillNo: no,
      SaleBillNo: bill,
      ReturnDate: "2026-11-18",
      Quantity,
      Amount,
    });
    const [part, twice] = run({
      invoices: [
        invoice(1, { Quantity: 10 }),
        invoice(2, { Quantity: 10, InvoiceDate: "2026-10-01" }),
      ],
      payments: [pay(2, 1179, "UTR00000001")],
      bank: [credit("X00000001", 1174)],
      returns: [
        back("vij/1/2026-27", "SR-1", 3, 300),
        back("VIJ/1/2026-27", "SR-1", 1, 100),
        back("VIJ/2/2026-27", "SR-2", 10, 1000),
        back("VIJ/2/2026-27", "SR-3", 10, 1000),
        back("VIJ/2/2025-26", "SR-4", 10, 1000),
      ],
    });
    expect(part).toMatchObject({
      ReturnNos: "SR-1",
      ReturnDates: "18-11-2026",
      ReturnQty: 4,
      ReturnType: "Returned (4 of 10 qty)",
      ReturnWithGst: 472,
      NetInvoice: 708,
      ToReceive: 708,
    });
    expect(twice).toMatchObject({
      Status: "Fully paid (UTR Received)",
      ReturnNos: "SR-2, SR-3",
      ReturnType: "2 returns (full qty)",
      Outstanding: -2360,
      Checks:
        "Returned but paid: check for a debit note; Returns are more than the invoice",
    });
  });

  test("an unpaid invoice that came back whole is not waiting for anything", () => {
    const back = (n, Amount) => ({
      BillNo: `SR-${n}`,
      SaleBillNo: `VIJ/${n}/2026-27`,
      ReturnDate: "2026-11-18",
      Quantity: 10,
      Amount,
    });
    const rows = run({
      invoices: [
        invoice(1, { Quantity: 10 }), // no IRN, past the limit
        invoice(2, { Quantity: 10, InvoiceDate: "2026-11-15" }), // no IRN yet
        invoice(5, { Quantity: 10 }), // IRN completed
        invoice(6, { Quantity: 10 }), // every piece back, money left over
      ],
      irns: [irn(5), irn(9)],
      returns: [back(1, 1000), back(2, 1000), back(5, 1000), back(6, 900)],
    });
    expect(rows.map((r) => [r.Status, r.ToReceive])).toEqual([
      ["Fully returned", 0],
      ["Fully returned", 0],
      ["Fully returned", 0],
      ["IRN Pending", 118],
    ]);
    expect(rows[2].Checks).not.toContain("Payment missing");
  });

  test("a year Flipkart mistyped is still the same bill; last year's is not", () => {
    for (const typed of [
      "VIJ/1/26-27",
      "VIJ/1/2026/27",
      "VIJ/1/202-27",
      "VIJ/1/2026-237",
      "12026-27",
    ])
      expect(
        run({
          invoices: [invoice(1)],
          irns: [irn(1, { VendorInvoiceId: typed })],
        })[0].IrnId,
      ).toBe("IRN1");
    expect(
      run({
        invoices: [invoice(1)],
        irns: [irn(1, { VendorInvoiceId: "VIJ/1/25-26" })],
      })[0].IrnId,
    ).toBe("No IRN yet");
  });

  test("a party's locations share one main name", () => {
    expect(
      [
        "FLIPKART INDIA PRIVATE  LTD.(KOLKATA)",
        "Flipkart India Private Limited (Nadiad)",
        "Max Hyper Market India Private Limited",
        "MAX HYPERMARKET IND PVT LTD(HR)",
        "OTHER LTD (PUNE)",
      ].map(mainParty),
    ).toEqual([
      "Flipkart",
      "Flipkart",
      "Max Hyper Market India Private Limited",
      "MAX HYPERMARKET IND PVT LTD",
      "OTHER LTD",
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
      "Fully paid (UTR Received)",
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
    }
  });

  test("payments with no UTR that are not set-offs are matched by amount", () => {
    const rows = run({
      invoices: [invoice(1), invoice(2)],
      payments: [pay(1, 1179, null), pay(2, 1179, null)],
      // The payment partner kept 12 of the 2348: half from each.
      bank: [credit("SCBLH1", 2336)],
    });
    for (const row of rows)
      expect(row).toMatchObject({
        Status: "Fully paid (Refer CREDABLE)",
        BankAmount: 1174,
        Financing: 6,
        Charges: 11,
        Paid: 1168,
        PaidNoUtr: 1174,
        Outstanding: 0,
        Checks: "1179 paid with no UTR: probable bank match (by amount only)",
      });
  });

  test("a payment with neither a UTR nor a date is just not seen in the bank", () => {
    const payments = [
      pay(1, 1179, null, { CheckNumber: "C1", PaymentDate: null }),
      pay(2, 1179, null, { CheckNumber: "C2" }),
    ];
    for (const lines of [payments, payments.toReversed()]) {
      const rows = run({
        invoices: [invoice(1), invoice(2)],
        payments: lines,
        bank: [credit("SCBLH1", 1174)],
      });
      expect(rows.map((r) => r.Status)).toEqual([
        "Paid, not in bank",
        "Fully paid (Refer CREDABLE)",
      ]);
      expect(rows[0].Checks).toBe("1179 paid with no UTR: not seen in bank");
    }
  });

  test("payments with no UTR take what a UTR leaves of the same credit", () => {
    const rows = run({
      invoices: [invoice(1), invoice(2)],
      payments: [pay(1, 1179, "UTR00000001"), pay(2, 1179, null)],
      bank: [credit("X00000001", 2342)],
    });
    expect(rows.map((r) => [r.Status, r.Financing, r.Paid])).toEqual([
      ["Fully paid (UTR Received)", null, 1174],
      ["Fully paid (Refer CREDABLE)", 6, 1168],
    ]);
    expect(rows[0].Checks).toBe(""); // the larger credit is explained
  });

  test("each UTR the bank renamed is found by its own amount first", () => {
    const rows = run({
      invoices: [invoice(1), invoice(2)],
      payments: [pay(1, 505, "MHCB1"), pay(2, 305, "MHCB2")],
      bank: [credit("RT1", 300), credit("RT2", 500)],
    });
    expect(rows.map((r) => r.BankRefs)).toEqual(["RT2", "RT1"]);
  });

  test("a debit note taken off a UTR lowers what it should have brought in", () => {
    const [row] = run({
      invoices: [invoice(1)],
      payments: [
        pay(1, 1179, "UTR00000001"),
        pay(9, -100, "UTR00000001", {
          InvoiceType: "CREDIT",
          InvoiceNumber: "20261105-29-RDN-ERP9",
          BankCharges: 0,
        }),
      ],
      bank: [credit("X00000001", 1074)],
    });
    expect(row.Checks).toBe("");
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
    expect(status(1050, 129)).toBe("Fully paid (UTR Received)");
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

  test("debit notes alone settle an invoice, with no UTR to speak of", () => {
    const [row] = run({
      invoices: [invoice(1)],
      payments: [
        pay(1, 1179, null, { CheckNumber: "S1", BankCharges: 0 }),
        pay(9, -1179, null, {
          InvoiceType: "CREDIT",
          InvoiceNumber: "20261105-29-SDN-ERP1",
          InvoiceAmount: -1179,
          CheckNumber: "S1",
          BankCharges: 0,
        }),
      ],
      bank: [],
    });
    expect(row).toMatchObject({
      Status: "Settled by debit note",
      SetOff: 1179,
      Outstanding: 0,
    });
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
      Status: "Fully paid (UTR Received)",
      Settled: 1179,
      SetOff: 179,
      NetPayable: 995,
      Paid: 995,
      Outstanding: 0,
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
      expect([row.Paid, row.ToReceive]).toEqual([0, 1174]);
    }
  });

  test("last year's IRN is not linked; unpaid and odd amounts are flagged", () => {
    const [old, late] = run({
      invoices: [invoice(3), invoice(1, { Amount: 500 })],
      irns: [irn(3, { VendorInvoiceId: "VIJ/3/2025-26" }), irn(1)],
    });
    expect([old.IrnId, old.Checks]).toEqual(["No IRN yet", ""]);
    expect(late.Checks).toBe("Payment missing");
  });

  test("a wait turns into pending after 12 days, or due after 7", () => {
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
      "Awaiting IRN",
      "Awaiting IRN",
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
      "Awaiting IRN", // a receipt still under way, however old
      "Awaiting payment",
      "Awaiting IRN",
      "IRN Pending",
    ]);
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
    });
    const w = row.Working;
    // 50 is held back and 50 is not in the bank.
    expect(row.Status).toBe("Partly paid (UTR Received)");
    expect([row.HairCut, row.ToReceive]).toEqual([50, 95]);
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
    });
    expect(row.Working).toBeUndefined();
  });
});

describe("POST /Report/reconciliation", () => {
  // Statuses age against today, so the day is fixed.
  beforeAll(() => setSystemTime(new Date("2026-11-05T06:00:00Z")));
  afterAll(() => setSystemTime());
  beforeEach(() => db.reset());
  const ask = (body, as = 1) => {
    sync();
    return call("/Report/reconciliation", { as, method: "POST", body });
  };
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
  // 100 without GST is 118 with it.
  const bill = (n, amount, day = "2026-11-01") =>
    insert("TrnDumpInvoiceRow", dump("invoice"), {
      InvoiceDate: day,
      BillNo: `VIJ/${n}/2026-27`,
      Particulars: n === 2 ? "OTHER LTD" : "FLIPKART",
      ItemDetails: "x",
      Amount: amount,
      Quantity: 10,
      DocketNo: `D${n}`,
      Transporter: "V EXPRESS",
    });
  const paid = (n, amount = 118, due = amount) =>
    insert("TrnDumpPayoutRow", dump("payout"), {
      InvoiceNumber: `20261101-29-VIJ/${n}/2026-27`,
      CheckNumber: `C${n}`,
      InvoiceType: "STANDARD",
      InvoiceAmount: due,
      TdsAmount: 0,
      PaymentAmount: amount,
      PaymentDate: "2026-11-10",
      UtrNumber: `UTR0000000${n}`,
      BankCharges: 0,
    });
  const deposit = (n, amount = 118) =>
    insert("TrnDumpBankRow", dump("bank"), {
      TxnDate: "2026-11-10",
      ValueDate: "2026-11-10",
      RefNo: `UTR0000000${n}`,
      Deposit: amount,
      ClosingBalance: 1,
    });

  test("the dashboard figures count what is unpaid and partly paid, and how far each file reaches", async () => {
    bill(1, 100); // paid in full
    paid(1);
    deposit(1);
    bill(2, 100); // not Flipkart
    bill(3, 100); // nothing received
    bill(4, 200, "2026-12-02"); // 236, of which Flipkart holds 24 back
    paid(4, 212, 236);
    deposit(4, 212);
    sync();
    const { status, obj } = await call("/Report/outstanding", { as: 1 });
    expect(status).toBe(200);
    // Asked again, the figures come from the stored report.
    expect((await call("/Report/outstanding", { as: 1 })).obj).toEqual(obj);
    expect(obj).toEqual({
      unpaid: { count: 1, amount: 118 },
      partlyPaid: { count: 1, amount: 24 },
      received: 330,
      statuses: [
        { status: "Awaiting IRN", count: 1, amount: 118 },
        { status: "Partly paid (UTR Received)", count: 1, amount: 24 },
      ],
      months: [
        { month: "2026-11", invoices: 2, received: 118, pending: 118 },
        { month: "2026-12", invoices: 1, received: 212, pending: 24 },
      ],
      overdue: { days: 60, to: "2026-09-05", count: 0, amount: 0 },
      party: "Flipkart",
      from: "2026-11-01",
      to: null,
      upTo: {
        invoice: "2026-12-02",
        irn: null,
        payment: "2026-11-10",
        bank: null,
        salesReturn: null,
      },
    });
    for (const as of [2, 3])
      expect((await call("/Report/outstanding", { as })).status).toBe(403);
  });

  test("the dashboard counts what has been pending for over 60 days", async () => {
    bill(1, 100, "2026-09-05"); // 61 days before today
    bill(3, 100, "2026-09-06");
    sync();
    const { obj } = await call("/Report/outstanding", { as: 1 });
    expect(obj.unpaid.count).toBe(2);
    expect(obj.overdue).toEqual({
      days: 60,
      to: "2026-09-05",
      count: 1,
      amount: 118,
    });
  });

  test("the dashboard figures can be for the invoices of some dates", async () => {
    bill(1, 100, "2026-09-01"); // 118, over 60 days old
    bill(3, 100, "2026-09-05"); // the same
    bill(4, 200, "2026-12-02"); // 236
    sync();
    const of = async (query) =>
      (await call(`/Report/outstanding${query}`, { as: 1 })).obj;

    const september = await of("?from=2026-09-01&to=2026-09-04");
    expect(september).toMatchObject({
      unpaid: { count: 1, amount: 118 },
      months: [{ month: "2026-09", invoices: 1, pending: 118 }],
      // Its link must not open invoices past the chosen dates.
      overdue: { to: "2026-09-04", count: 1, amount: 118 },
      from: "2026-09-01",
      to: "2026-09-04",
    });
    // How far each file reaches does not depend on the dates.
    expect(september.upTo.invoice).toBe("2026-12-02");

    expect(await of("?from=2026-10-01&to=2026-10-31")).toMatchObject({
      unpaid: { count: 0, amount: 0 },
      statuses: [],
      months: [],
      from: "2026-10-01",
      to: "2026-10-31",
    });
    // Anything that is not a day is ignored.
    expect((await of("?from=soon&to=2026-13-01")).unpaid.count).toBe(3);
  });

  test("is for the Invoice Reconciliation page only, and needs something to look for", async () => {
    const empty = await ask({});
    expect([empty.status, empty.message]).toEqual([
      422,
      "Choose a date range, a party, a status or some text to search.",
    ]);
    const some = await ask({ from: "2026-11-01" });
    expect([some.status, some.obj.rows]).toEqual([200, []]);
    for (const as of [2, 3])
      expect((await ask({ from: "2026-11-01" }, as)).status).toBe(403);
  });

  const operational = (filters = { from: "2026-04-01" }, as = 2) =>
    call("/Report/operational", { as, body: filters });

  test("the operational report has only overdue ones, and no money received", async () => {
    bill(1, 100, "2026-10-01"); // paid in full
    paid(1);
    deposit(1);
    bill(3, 100, "2026-10-01"); // no IRN, long past the wait
    bill(4, 100, "2026-11-04"); // still within it
    bill(5, 100, "2026-10-02"); // IRN, no payment past the wait
    insert("TrnDumpGrnRow", dump("grn"), {
      IrnId: "IRN5",
      IrnStatus: "Completed",
      VendorInvoiceId: "VIJ/5/2026-27",
      IrnCreatedAt: "2026-10-03",
      InvoiceAmount: 118,
    });
    sync();
    const { status, obj } = await operational();
    expect(status).toBe(200);
    expect(obj.columns.map((c) => c.name)).toEqual([
      "SNo",
      "InvoiceDate",
      "BillNo",
      "AmountWithGst",
      "Party",
      "PoNumber",
      "DocketNo",
      "Transporter",
      "IrnId",
      "IrnStatus",
      "IrnDate",
      "Warehouse",
      "InvoiceQty",
      "ReceivedQty",
      "RejectedQty",
      "RejectionReason",
      "IrnAmount",
      "Status",
      "Outstanding",
    ]);
    expect(Object.keys(obj.rows[0])).toEqual(obj.columns.map((c) => c.name));
    expect(obj.rows.map((r) => [r.SNo, r.BillNo, r.Status])).toEqual([
      [1, "VIJ/3/2026-27", "IRN Pending"],
      [2, "VIJ/5/2026-27", "Payment Due"],
    ]);
    expect(obj.counts).toEqual([
      { status: "IRN Pending", count: 1, AmountWithGst: 118, Outstanding: 118 },
      { status: "Payment Due", count: 1, AmountWithGst: 118, Outstanding: 118 },
    ]);
    expect(obj.bankUpTo).toBeUndefined();

    const due = await operational({ status: "Payment Due" });
    expect(due.obj.rows.map((r) => r.BillNo)).toEqual(["VIJ/5/2026-27"]);
    const fully = await operational({ status: "Fully paid (UTR Received)" });
    expect(fully.obj.rows).toEqual([]);
  });

  test("the operational team reaches its report and party names only", async () => {
    expect((await operational()).status).toBe(200);
    expect((await call("/Report/parties", { as: 2 })).status).toBe(200);
    for (const [path, body] of [
      ["/Report/reconciliation", { from: "2026-04-01" }],
      ["/Report/reconciliation/working", { bill: "VIJ/1/2026-27" }],
      ["/Report/settings", undefined],
    ])
      expect((await call(path, { as: 2, body })).status).toBe(403);
    expect((await operational(undefined, 3)).status).toBe(403);
  });

  test("filters, counts by status, and keeps what is worked out", async () => {
    bill(1, 100);
    bill(2, 100);
    bill(3, 100, "2026-12-01");
    paid(1);
    deposit(1);
    const first = (await ask({ from: "2026-11-01", to: "2026-11-30" })).obj;
    expect(first.rows.map((r) => [r.BillNo, r.Status, r.SNo])).toEqual([
      ["VIJ/1/2026-27", "Fully paid (UTR Received)", 1],
      ["VIJ/2/2026-27", "Party not tracked", 2],
    ]);

    // Same files, same day: the stored report is used, no document is read.
    db.db.run("DELETE FROM TrnDumpPayoutRow");
    const again = (await ask({ search: "flipkart", from: "2026-11-01" })).obj;
    expect(again.rows.map((r) => [r.BillNo, r.Status])).toEqual([
      ["VIJ/1/2026-27", "Fully paid (UTR Received)"],
      ["VIJ/3/2026-27", "Awaiting IRN"],
    ]);
    expect(again.counts.map((c) => [c.status, c.count, c.ToReceive])).toEqual([
      ["Awaiting IRN", 1, 118],
      ["Fully paid (UTR Received)", 1, 0],
    ]);
    expect(again.rows[0]).toMatchObject({
      DocketNo: "D1",
      Transporter: "V EXPRESS",
    });
    const only = (await ask({ status: "Awaiting IRN", search: "flipkart" }))
      .obj;
    expect(only.rows).toHaveLength(1);
    expect(only.counts).toHaveLength(2);
  });

  test("a party chosen from the list narrows the report and its summary", async () => {
    bill(1, 100);
    bill(2, 100);
    const parties = (as) => (sync(), call("/Report/parties", { as }));
    expect((await parties(1)).obj).toEqual(["Flipkart", "OTHER LTD"]);
    expect((await parties(3)).status).toBe(403);
    const { rows, counts } = (await ask({ party: "Flipkart" })).obj;
    expect(rows.map((r) => r.BillNo)).toEqual(["VIJ/1/2026-27"]);
    expect(counts).toHaveLength(1);
  });

  test("a return in its own file is taken off; its SR- line in the sales file is not counted", async () => {
    bill(1, 100);
    insert("TrnDumpInvoiceRow", dump("invoice"), {
      InvoiceDate: "2026-11-03",
      BillNo: "SR-VIJ/1/26-27",
      Particulars: "FLIPKART",
      ItemDetails: "x",
      Amount: -40,
    });
    insert("TrnDumpReturnRow", dump("return"), {
      ReturnDate: "2026-11-03",
      BillNo: "SR-VIJ/1/26-27",
      SaleBillNo: "VIJ/1/2026-27",
      ItemDetails: "x",
      Quantity: 4,
      Amount: 40,
    });
    const { rows } = (await ask({ from: "2026-11-01" })).obj;
    expect(rows.map((r) => [r.BillNo, r.NetInvoice])).toEqual([
      ["VIJ/1/2026-27", 70.8],
    ]);
  });

  const statuses = async () =>
    (await ask({ from: "2026-11-01" }, 9)).obj.rows.map((r) => r.Status);

  /** Changes a stored row by hand: it survives only while the row is not worked out again. */
  const mark = (n) =>
    db.db.run(
      `UPDATE TrnReconInvoice SET Warehouse = 'kept' WHERE BillNo = 'VIJ/${n}/2026-27'`,
    );
  const kept = async () =>
    (await ask({ from: "2026-11-01" })).obj.rows
      .filter((r) => r.Warehouse === "kept")
      .map((r) => r.BillNo);

  test("a new file or day leaves fully paid invoices as stored and works out the rest", async () => {
    for (const n of [1, 3, 4]) bill(n, 100);
    for (const n of [1, 4]) {
      paid(n);
      deposit(n);
    }
    expect(await statuses()).toEqual([
      "Fully paid (UTR Received)",
      "Awaiting IRN",
      "Fully paid (UTR Received)",
    ]);
    for (const n of [1, 3, 4]) mark(n);
    // The same payment sent again in a newer file, and the waiting one paid.
    db.db.run(
      "UPDATE TrnDumpPayoutRow SET IsActive = 0 WHERE InvoiceNumber LIKE '%VIJ/1/%'",
    );
    paid(1);
    paid(3);
    deposit(3);
    expect(await kept()).toEqual(["VIJ/1/2026-27", "VIJ/4/2026-27"]);
    expect((await statuses())[1]).toBe("Fully paid (UTR Received)");
    setSystemTime(new Date("2026-11-20T06:00:00Z"));
    try {
      expect(await kept()).toEqual(["VIJ/1/2026-27", "VIJ/4/2026-27"]);
    } finally {
      setSystemTime(new Date("2026-11-05T06:00:00Z"));
    }
    const { rows } = (await ask({ from: "2026-11-01" })).obj;
    expect(rows[0]).not.toHaveProperty("Print");
  });

  test("a fully paid invoice is worked out again when its own data changes, and only that one", async () => {
    const change = {
      "sales amount": () =>
        db.db.run(
          "UPDATE TrnDumpInvoiceRow SET Amount = 200 WHERE BillNo = 'VIJ/1/2026-27'",
        ),
      payment: () =>
        db.db.run(
          "UPDATE TrnDumpPayoutRow SET PaymentAmount = 60 WHERE CheckNumber = 'C1'",
        ),
      "bank line": () =>
        db.db.run("DELETE FROM TrnDumpBankRow WHERE RefNo = 'UTR00000001'"),
      "debit note": () =>
        insert("TrnDumpPayoutRow", dump("payout"), {
          InvoiceNumber: "DN-ERP1",
          CheckNumber: "C9",
          InvoiceType: "CREDIT",
          InvoiceAmount: -20,
          PaymentAmount: 0,
        }),
      IRN: () =>
        insert("TrnDumpGrnRow", dump("grn"), {
          IrnId: "IRN1",
          IrnStatus: "Completed",
          VendorInvoiceId: "VIJ/1/2026-27",
          InvoiceId: "ERP1",
          IrnCreatedAt: "2026-11-02",
        }),
    };
    for (const [name, run] of Object.entries(change)) {
      db.reset();
      for (const n of [1, 4]) {
        bill(n, 100);
        paid(n);
        deposit(n);
      }
      db.db.run(
        "UPDATE TrnDumpPayoutRow SET ErpId = 'ERP1' WHERE CheckNumber = 'C1'",
      );
      await statuses();
      mark(1);
      mark(4);
      run();
      dump("bank"); // the change came with an upload
      expect([name, await kept()]).toEqual([name, ["VIJ/4/2026-27"]]);
    }
  });

  test("a late return changes even a fully paid invoice", async () => {
    bill(1, 100);
    paid(1);
    deposit(1);
    const row = async () => (await ask({ from: "2026-11-01" })).obj.rows[0];
    expect((await row()).ReturnNos).toBeNull();
    insert("TrnDumpReturnRow", dump("return"), {
      ReturnDate: "2026-11-20",
      BillNo: "SR-VIJ/1/26-27",
      SaleBillNo: "VIJ/1/2026-27",
      ItemDetails: "x",
      Quantity: 4,
      Amount: 40,
    });
    expect(await row()).toMatchObject({
      ReturnNos: "SR-VIJ/1/26-27",
      NetInvoice: 70.8,
    });
  });

  test("deleting a payment file is noticed", async () => {
    bill(1, 100);
    paid(1);
    deposit(1);
    expect(await statuses()).toEqual(["Fully paid (UTR Received)"]);
    const { DumpId } = db.db
      .query("SELECT DumpId FROM TrnDump WHERE TypeKey = 'payout'")
      .get();
    const gone = await call("/Dump", {
      as: 9,
      body: { Mode: "Delete", DumpId },
    });
    expect(gone.status).toBe(200);
    expect(await statuses()).toEqual(["Awaiting IRN"]);
  });

  test("each invoice is also saved as a readable row, replaced on every change", async () => {
    const saved = () =>
      db.db
        .query(
          "SELECT BillNo, AmountWithGst, Paid, Status FROM TrnReconInvoice ORDER BY BillNo",
        )
        .all();
    bill(1, 100);
    await statuses();
    expect(saved()).toEqual([
      {
        BillNo: "VIJ/1/2026-27",
        AmountWithGst: 118,
        Paid: 0,
        Status: "Awaiting IRN",
      },
    ]);
    bill(3, 200);
    const { rows } = (await ask({ from: "2026-11-01" })).obj;
    expect(saved()).toEqual(
      rows.map(({ BillNo, AmountWithGst, Paid, Status }) => ({
        BillNo,
        AmountWithGst,
        Paid,
        Status,
      })),
    );
    expect(saved()).toHaveLength(2);
  });

  const at = (day) => setSystemTime(new Date(`${day}T06:00:00Z`));
  const answer = async () => {
    const { rows, counts, asOf, bankUpTo } = (
      await ask({ from: "2026-01-01" }, 9)
    ).obj;
    return { rows, counts, asOf, bankUpTo };
  };
  /** The same question with nothing stored: everything is worked out. */
  const fromScratch = async () => {
    db.db.run("DELETE FROM TrnReconReport");
    db.db.run("DELETE FROM TrnReconInvoice");
    return answer();
  };
  /** Every kind of invoice: settled, partly paid, waiting, set aside. */
  const everyKind = () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) bill(n, 100);
    paid(1);
    deposit(1);
    // 3 is partly paid on the same UTR as 4, which is paid in full.
    const id = dump("payout");
    const line = (n, PaymentAmount, UtrNumber, more = {}) =>
      insert("TrnDumpPayoutRow", id, {
        InvoiceNumber: `20261101-29-VIJ/${n}/2026-27`,
        CheckNumber: `S${n}`,
        InvoiceType: "STANDARD",
        InvoiceAmount: 118,
        TdsAmount: 0,
        PaymentAmount,
        PaymentDate: "2026-11-10",
        UtrNumber,
        BankCharges: 0,
        ...more,
      });
    line(3, 60, "SHARED00000001");
    line(4, 118, "SHARED00000001");
    insert("TrnDumpBankRow", dump("bank"), {
      TxnDate: "2026-11-10",
      ValueDate: "2026-11-10",
      RefNo: "SHARED00000001",
      Deposit: 178,
      ClosingBalance: 1,
    });
    // 5 is listed with no money yet, and has a debit note; 6 has its IRN.
    line(5, 0, null, { ErpId: "ERP5" });
    insert("TrnDumpPayoutRow", id, {
      InvoiceNumber: "DN-ERP5",
      CheckNumber: "D5",
      InvoiceType: "CREDIT",
      InvoiceAmount: -20,
      PaymentAmount: 0,
    });
    insert("TrnDumpGrnRow", dump("grn"), {
      IrnId: "IRN6",
      IrnStatus: "Completed",
      VendorInvoiceId: "VIJ/6/2026-27",
      InvoiceId: "ERP6",
      IrnCreatedAt: "2026-11-02",
    });
  };

  test("on a new day settled invoices come from the table and the bank is not read", async () => {
    bill(1, 100);
    bill(3, 100);
    paid(1);
    deposit(1);
    await statuses();
    mark(1);
    db.db.run("DROP TABLE TrnNormBankCredit");
    try {
      at("2026-11-25");
      expect(await statuses()).toEqual([
        "Fully paid (UTR Received)",
        "IRN Pending",
      ]);
      expect(await kept()).toEqual(["VIJ/1/2026-27"]);
    } finally {
      at("2026-11-05");
    }
  });

  test("over days and limit changes the answer is the same as working everything out", async () => {
    everyKind();
    const days = [
      "2026-11-05",
      // The IRN's payment is overdue here, before any IRN is.
      "2026-11-11",
      "2026-11-14",
      "2026-11-25",
      "2027-01-31",
    ];
    const run = async (read) => {
      const seen = [];
      try {
        for (const day of days) {
          at(day);
          seen.push(await read());
        }
        await call("/Report/settings", {
          as: 1,
          method: "POST",
          body: { irnDays: 200, paymentDays: 200 },
        });
        seen.push(await read());
      } finally {
        at("2026-11-05");
        db.db.run("DELETE FROM MstAppSetting");
      }
      return seen;
    };
    const stored = await run(answer);
    const full = await run(fromScratch);
    expect(stored).toEqual(full);
    // The cases do differ from day to day: overdue, then pending, then limits.
    const statusLists = full.map((a) => a.rows.map((r) => r.Status).join());
    expect(new Set(statusLists).size).toBeGreaterThan(2);
  });

  test("after each kind of file change the answer is the same as working everything out", async () => {
    everyKind();
    const changes = [
      () => {
        insert("TrnDumpReturnRow", dump("return"), {
          ReturnDate: "2026-11-04",
          BillNo: "SR-VIJ/1/26-27",
          SaleBillNo: "VIJ/1/2026-27",
          ItemDetails: "x",
          Quantity: 4,
          Amount: 40,
        });
      },
      () => {
        db.db.run(
          "UPDATE TrnDumpPayoutRow SET IsActive = 0 WHERE CheckNumber = 'C1'",
        );
        paid(1);
      },
      () => deposit(6),
      () => paid(6),
      () => bill(8, 50),
      () => db.db.run("UPDATE TrnDump SET IsActive = 0 WHERE TypeKey = 'bank'"),
    ];
    await answer();
    for (const change of changes) {
      change();
      const stored = await answer();
      expect(stored).toEqual(await fromScratch());
    }
  });

  test("two runs on a new day give the same answer and store each row once", async () => {
    everyKind();
    await answer();
    try {
      at("2026-11-14");
      const [one, two] = await Promise.all([answer(), answer()]);
      expect(one).toEqual(two);
      expect(await answer()).toEqual(one);
      expect(await fromScratch()).toEqual(one);
    } finally {
      at("2026-11-05");
    }
    expect(
      db.db.query("SELECT COUNT(*) AS n FROM TrnReconInvoice").get().n,
    ).toBe(7);
  });

  test("a table that lost a row is not trusted", async () => {
    bill(1, 100);
    bill(3, 100);
    await statuses();
    db.db.run("DELETE FROM TrnReconInvoice WHERE BillNo = 'VIJ/1/2026-27'");
    expect(await statuses()).toHaveLength(2);
    db.db.run("DROP TABLE TrnReconInvoice");
    expect(await statuses()).toHaveLength(2);
  });

  test("a stored report that is missing or damaged is worked out again", async () => {
    bill(1, 100);
    expect(await statuses()).toEqual(["Awaiting IRN"]);
    db.db.run("UPDATE TrnReconReport SET Report = 'broken'");
    expect(await statuses()).toEqual(["Awaiting IRN"]);
    db.db.run("DROP TABLE TrnReconReport");
    expect(await statuses()).toEqual(["Awaiting IRN"]);
  });

  test("working: one invoice's sums, for the same page only", async () => {
    bill(1, 100);
    paid(1);
    deposit(1);
    const ask2 = (body, as = 1) => (
      sync(),
      call("/Report/reconciliation/working", { as, method: "POST", body })
    );
    const ok = (await ask2({ bill: "VIJ/1/2026-27" })).obj;
    expect(ok).toMatchObject({
      status: "Fully paid (UTR Received)",
      AmountWithGst: 118,
      Outstanding: 0,
    });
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
    expect((await settings()).obj).toEqual({ irnDays: 12, paymentDays: 7 });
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
