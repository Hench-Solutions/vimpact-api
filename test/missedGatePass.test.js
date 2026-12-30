import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

const line = (dump, date, bill, party, item, amount, gst, active = 1) =>
  db.db.run(
    `INSERT INTO TrnDumpPurchaseRow
       (DumpId, ExcelRow, IsActive, VoucherDate, BillNo, Particulars, ItemDetails, Quantity, Amount, GstAmount)
     VALUES (?, 1, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [dump, active, date, bill, party, item, amount, gst],
  );
const dump = (id, active = 1, status = "completed") =>
  db.db.run(
    `INSERT INTO TrnDump (DumpId, TypeKey, FileName, FilePath, FileSize, Status, UploadedBy, IsActive)
     VALUES (?, 'purchase', 'p.xlsx', 'p.xlsx', 1, ?, 1, ?)`,
    [id, status, active],
  );
const pass = (id, invoice, active = 1) =>
  db.db.run(
    `UPDATE TrnGatePass SET InvoiceNo = ?, IsActive = ? WHERE GatePassId = ?`,
    [invoice, active, id],
  );
const list = async (query = "", as = 1) =>
  (await call(`/Report/missed-gate-passes?${query}`, { as })).obj;
const bills = async (query) =>
  (await list(query)).items.map((v) => `${v.billNo} ${v.supplier}`);

beforeEach(() => {
  db.reset();
  dump(901);
  dump(902);
  dump(903, 0);
  dump(904, 1, "processing");
  line(901, "2026-11-10", "7", "Alpha", "Caps", 100, 18);
  line(901, "2026-11-12", "B/8", "Beta", "Labels", 50, null);
  line(902, "2026-11-20", "0705/26-27", "Gamma", "Boxes", 10, 1.8);
  line(901, "2026-11-20", "OLD", "Alpha", "Replaced", 1, 0, 0);
  line(903, "2026-11-21", "GONE", "Alpha", "Deleted upload", 1, 0);
  line(904, "2026-11-21", "HALF", "Alpha", "Unfinished upload", 1, 0);
});

describe("missed gate pass report", () => {
  test("shows uploaded purchase invoices that have no gate pass", async () => {
    const res = await list();
    expect(res.items.map((v) => [v.date, v.billNo, v.supplier])).toEqual([
      ["2026-11-20", "0705/26-27", "Gamma"],
      ["2026-11-12", "B/8", "Beta"],
      ["2026-11-10", "7", "Alpha"],
    ]);
    expect(res.items[2]).toMatchObject({
      itemCount: 1,
      amount: 100,
      gst: 18,
      total: 118,
    });
  });

  test("hides a voucher once an active gate pass names the same bill", async () => {
    pass(10, "7");
    expect(await bills()).toEqual(["0705/26-27 Gamma", "B/8 Beta"]);
  });

  test("matches bills the same way gate passes already do, ignoring spaces and punctuation", async () => {
    pass(10, " 0705 / 26-27 ");
    expect(await bills()).toEqual(["B/8 Beta", "7 Alpha"]);
  });

  test("a deleted gate pass, or one with no invoice, does not hide the voucher", async () => {
    pass(10, "7", 0);
    pass(11, null);
    expect(await bills()).toContain("7 Alpha");
  });

  test("amount is not part of the match: the invoice number is the identity", async () => {
    pass(10, "7");
    db.db.run("UPDATE TrnGatePass SET Amount = 1 WHERE GatePassId = 10");
    expect(await bills()).not.toContain("7 Alpha");
  });

  test("dates and search still apply, and inactive uploads stay out", async () => {
    expect(await bills("from=2026-11-12&to=2026-11-12")).toEqual(["B/8 Beta"]);
    expect(await bills("search=gamma")).toEqual(["0705/26-27 Gamma"]);
    expect(await bills()).not.toContain("OLD Alpha");
    expect(await bills()).not.toContain("GONE Alpha");
    expect(await bills()).not.toContain("HALF Alpha");
  });

  test("office staff with the Gate Pass page can open it", async () => {
    expect((await call("/Report/missed-gate-passes", { as: 2 })).status).toBe(
      200,
    );
  });
});
