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
const list = async (query = "") =>
  (await call(`/Report/purchases?${query}`, { as: 1 })).obj;
const bills = async (query) =>
  (await list(query)).items.map((v) => `${v.billNo} ${v.supplier}`);

beforeEach(() => {
  db.reset();
  dump(901);
  dump(902);
  dump(903, 0);
  dump(904, 1, "processing");
  line(901, "2026-11-10", "7", "Alpha", "Caps", 100, 18);
  line(901, "2026-11-10", "7", "Alpha", "Bottles", 200.5, 36.09);
  line(901, "2026-11-12", "7", "Beta", "Labels", 50, null);
  line(902, "2026-11-20", "B/8", "Alpha", "Boxes 50%", 10, 1.8);
  line(901, "2026-11-20", "OLD", "Alpha", "Replaced", 1, 0, 0);
  line(903, "2026-11-21", "GONE", "Alpha", "Deleted upload", 1, 0);
  line(904, "2026-11-21", "HALF", "Alpha", "Unfinished upload", 1, 0);
});

describe("all purchase vouchers", () => {
  test("one row per supplier and bill over every live upload, newest first", async () => {
    const res = await list();
    expect(res.total).toBe(3);
    expect(res.items.map((v) => [v.date, v.billNo, v.supplier])).toEqual([
      ["2026-11-20", "B/8", "Alpha"],
      ["2026-11-12", "7", "Beta"],
      ["2026-11-10", "7", "Alpha"],
    ]);
    expect(res.items[2]).toMatchObject({
      itemCount: 2,
      amount: 300.5,
      gst: 54.09,
      total: 354.59,
    });
    expect(res.items[1]).toMatchObject({ amount: 50, gst: 0, total: 50 });
  });

  test("pages, dates and search work together", async () => {
    const second = await list("page=2&pageSize=2");
    expect([second.total, second.items.length]).toEqual([3, 1]);
    expect(await bills("from=2026-11-12&to=2026-11-12")).toEqual(["7 Beta"]);
    expect(await bills("search=beta")).toEqual(["7 Beta"]);
    expect(await bills("search=%25")).toEqual(["B/8 Alpha"]);
  });

  test("a search that fits one item still totals the whole voucher", async () => {
    const res = await list("search=caps");
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ itemCount: 2, total: 354.59 });
  });

  test("a voucher's items are its own supplier's current lines", async () => {
    const items = async (bill, supplier) =>
      (
        await call(
          `/Report/purchases/items?${new URLSearchParams({ bill, supplier })}`,
          { as: 1 },
        )
      ).obj?.items.map((i) => i.itemDetails);
    expect(await items("7", "Alpha")).toEqual(["Caps", "Bottles"]);
    expect(await items("7", "Beta")).toEqual(["Labels"]);
    expect(await items("OLD", "Alpha")).toBeUndefined();
    expect(await items("GONE", "Alpha")).toBeUndefined();
  });
});
