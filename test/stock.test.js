import { setTimeout as sleep } from "node:timers/promises";

import { beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import { readStockDump } from "../src/services/stockImport.js";
import { countDate, readQuantity } from "../src/services/stockQty.js";
import { workbook } from "./dumpFixtures.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

beforeEach(() => db.reset());

const masters = (body, as = 1) => call("/Stock/masters", { as, body });

async function seedItem({
  group = "RAW MATERIAL",
  name = "Acid Thickner",
  unit = "KG",
} = {}) {
  await masters({ Mode: "AddGroup", GroupName: group, ShowInStockEntry: true });
  const listed = await call("/Stock/masters", { as: 1 });
  const groupId = listed.obj.groups.find((g) => g.groupName === group).groupId;
  const unitId = listed.obj.units.find((u) => u.unitCode === unit).unitId;
  const saved = await masters({
    Mode: "AddItem",
    ItemName: name,
    GroupId: groupId,
    UnitId: unitId,
  });
  expect(saved.status).toBe(200);
  const again = await call("/Stock/masters", { as: 1 });
  return again.obj.items.find((i) => i.itemName === name);
}

describe("stock masters", () => {
  test("adds a group, item and rejects a twin name", async () => {
    const item = await seedItem();
    expect(item.unitCode).toBe("KG");
    const twin = await masters({
      Mode: "AddItem",
      ItemName: "Acid Thickner",
      GroupId: item.groupId,
      UnitId: item.unitId,
    });
    expect(twin.status).toBe(422);
    expect(twin.message).toMatch(/already used/);
  });

  test("an inactive unit cannot be put on a new item", async () => {
    const listed = await call("/Stock/masters", { as: 1 });
    const litre = listed.obj.units.find((u) => u.unitCode === "LTR");
    expect(
      (
        await masters({
          Mode: "UpdateUnit",
          UnitId: litre.unitId,
          UnitName: "Litre",
          IsActive: false,
        })
      ).status,
    ).toBe(200);
    await masters({ Mode: "AddGroup", GroupName: "RAW MATERIAL" });
    const groups = (await call("/Stock/masters", { as: 1 })).obj.groups;
    const refused = await masters({
      Mode: "AddItem",
      ItemName: "Water",
      GroupId: groups[0].groupId,
      UnitId: litre.unitId,
    });
    expect(refused.status).toBe(400);
  });
});

describe("stock upload", () => {
  const file = () =>
    workbook([
      ["VIMPACT CARE"],
      ["As On : 27-12-2026"],
      [
        "SKU CODE",
        "Item Details",
        "Parent Group",
        "Packaging Qty.",
        "Qty.",
        "Unit",
        "Price",
      ],
      [null, "Test Paste", "RAW MATERIAL", null, 10, "Kgs.", 12.5],
      [
        "SKU1",
        "Test Bottle",
        "FINISHED GOODS",
        "30.000 CASE 0.000 PCS",
        240,
        "PCS",
        33.26,
      ],
      [null, null, "Total", null, 250, null, null],
    ]);

  async function uploadStock(bytes, as = 1) {
    const started = await call("/Dump", {
      as,
      body: {
        Mode: "Initiate",
        TypeKey: "stock",
        FileName: "stock.xlsx",
        Size: bytes.length,
      },
    });
    if (started.status !== 200) return started;
    const id = started.obj.dumpId;
    const stored = db.db
      .query("SELECT FilePath FROM TrnDump WHERE DumpId = ?")
      .get(id);
    db.dumpFiles.set(stored.FilePath, bytes);
    await call("/Dump", { as, body: { Mode: "Complete", DumpId: id } });
    for (let i = 0; i < 400; i++) {
      const dump = (await call(`/Dump/${id}`, { as })).obj;
      if (dump.status !== "processing") return { status: 200, obj: dump, id };
      await sleep(5);
    }
    throw new Error("still processing");
  }

  test("saves a Stock Status file as an upload and updates masters, mapping Kgs. to KG", async () => {
    const saved = await uploadStock(file());
    expect(saved.obj.status).toBe("completed");
    expect(saved.obj.rowCount).toBe(2);
    expect(saved.obj.periodFrom).toBe("2026-12-27");
    const rows = (await call(`/Dump/${saved.id}/rows`, { as: 1 })).obj;
    expect(rows.total).toBe(2);
    expect(rows.items[0].ItemName).toBe("Test Paste");
    expect(rows.items[0].UnitCode).toBe("KG");
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items.map((i) => i.itemName).sort()).toEqual([
      "Test Bottle",
      "Test Paste",
    ]);
    expect(items.find((i) => i.itemName === "Test Paste").unitCode).toBe("KG");
    const groups = (await call("/Stock/masters", { as: 1 })).obj.groups;
    expect(groups.map((g) => g.groupName).sort()).toEqual([
      "FINISHED GOODS",
      "RAW MATERIAL",
    ]);
    const counts = db.db
      .query("SELECT COUNT(*) AS n FROM TrnStockCount")
      .get().n;
    expect(counts).toBe(0);
  });

  test("refuses an unknown unit and saves no masters", async () => {
    const bad = workbook([
      ["Item Details", "Parent Group", "Unit", "Price"],
      ["Mystery", "RAW MATERIAL", "BOX", 1],
    ]);
    const saved = await uploadStock(bad);
    expect(saved.obj.status).toBe("failed");
    expect(saved.obj.error).toMatch(/not a known unit/);
    expect((await call("/Stock/masters", { as: 1 })).obj.items).toEqual([]);
    expect(
      db.db.query("SELECT COUNT(*) AS n FROM TrnDumpStockRow").get().n,
    ).toBe(0);
  });

  test("accepts a simple masters sheet and keeps the SKUs it has no column for", async () => {
    const item = await seedItem();
    await masters({ Mode: "UpdateItem", ItemId: item.itemId, SkuCode: "S1" });
    const bytes = workbook([
      ["As On : 31-02-2026"],
      ["Item name", "Parent group", "Unit"],
      ["Acid Thickner", "RAW MATERIAL", "KG"],
      ["Test Paste", "RAW MATERIAL", "KG"],
    ]);
    const saved = await uploadStock(bytes);
    expect(saved.obj.status).toBe("completed");
    expect(saved.obj.periodFrom ?? null).toBe(null);
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items.map((i) => [i.itemName, i.skuCode])).toEqual([
      ["Acid Thickner", "S1"],
      ["Test Paste", null],
    ]);
  });

  test("accepts a unit added in Stock Masters", async () => {
    await masters({ Mode: "AddUnit", UnitCode: "BOX", UnitName: "Box" });
    const saved = await uploadStock(
      workbook([
        ["Item name", "Parent group", "Unit", "Qty."],
        ["Test Carton", "PACKING MATERIAL", "box", "1,200.5"],
      ]),
    );
    expect(saved.obj.status).toBe("completed");
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items[0].unitCode).toBe("BOX");
    const rows = (await call(`/Dump/${saved.id}/rows`, { as: 1 })).obj;
    expect(rows.items[0].Quantity).toBe(1200.5);
  });

  test("refuses an item listed twice in different letter case", async () => {
    const saved = await uploadStock(
      workbook([
        ["Item name", "Parent group", "Unit"],
        ["Test Paste", "RAW MATERIAL", "KG"],
        ["TEST  PASTE", "RAW MATERIAL", "KG"],
      ]),
    );
    expect(saved.obj.status).toBe("failed");
    expect(saved.obj.error).toMatch(/listed twice/);
  });

  test("hides FIXED ASSET and General from stock entry", async () => {
    const bytes = workbook([
      ["Item name", "Parent group", "Unit"],
      ["Lathe", "FIXED ASSET", "PCS"],
      ["Misc", "GENERAL", "PCS"],
    ]);
    expect((await uploadStock(bytes)).obj.status).toBe("completed");
    const groups = (await call("/Stock/masters", { as: 1 })).obj.groups;
    expect(
      groups.find((g) => g.groupName === "FIXED ASSET").showInStockEntry,
    ).toBe(false);
    expect(groups.find((g) => g.groupName === "GENERAL").showInStockEntry).toBe(
      false,
    );
  });

  test("a later Stock Status file replaces earlier dump rows for the same item, still completes, and still imports new items", async () => {
    const firstBytes = workbook([
      ["Item Details", "Parent Group", "Unit", "Price"],
      ["Test Paste", "RAW MATERIAL", "KG", 12.5],
      ["Test Bottle", "FINISHED GOODS", "PCS", 33.26],
    ]);
    const first = await uploadStock(firstBytes);
    expect(first.obj.status).toBe("completed");

    const laterBytes = workbook([
      ["Item Details", "Parent Group", "Unit", "Price"],
      ["Test Paste", "RAW MATERIAL", "KG", 19.75],
      ["Test Cap", "PACKING MATERIAL", "PCS", 1.5],
    ]);
    const later = await uploadStock(laterBytes);
    expect(later.obj.status).toBe("completed");
    expect(later.obj.rowCount).toBe(2);

    const rows = db.db
      .query(
        "SELECT DumpId, ItemName, IsActive, ReplacedBy FROM TrnDumpStockRow ORDER BY RowId",
      )
      .all();
    expect(
      rows.map(({ DumpId, ItemName, IsActive, ReplacedBy }) => [
        DumpId,
        ItemName,
        IsActive,
        ReplacedBy,
      ]),
    ).toEqual([
      [first.id, "Test Paste", 0, later.id],
      [first.id, "Test Bottle", 1, null],
      [later.id, "Test Paste", 1, null],
      [later.id, "Test Cap", 1, null],
    ]);

    expect((await call(`/Dump/${first.id}`, { as: 1 })).obj).toMatchObject({
      status: "completed",
      replacedRows: 1,
      replacedOlder: 0,
    });
    expect((await call(`/Dump/${later.id}`, { as: 1 })).obj).toMatchObject({
      status: "completed",
      replacedRows: 0,
      replacedOlder: 1,
    });
    const shown = (await call(`/Dump/${first.id}/rows`, { as: 1 })).obj.items;
    expect(shown.map((r) => [r.ItemName, r.ReplacedBy])).toEqual([
      ["Test Paste", later.id],
      ["Test Bottle", null],
    ]);

    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items.map((i) => i.itemName).sort()).toEqual([
      "Test Bottle",
      "Test Cap",
      "Test Paste",
    ]);
    expect(items.find((i) => i.itemName === "Test Paste").unitCode).toBe("KG");
    expect(items.find((i) => i.itemName === "Test Paste").isActive).toBe(true);
    expect(items.every((i) => i.isActive)).toBe(true);
  });

  test("an item already in masters is updated from a Stock Status file instead of refusing the upload", async () => {
    const item = await seedItem();
    const saved = await uploadStock(
      workbook([
        ["Item Details", "Parent Group", "Unit", "Price"],
        ["Acid Thickner", "RAW MATERIAL", "KG", 290.32],
        ["Test Paste", "RAW MATERIAL", "KG", 12.5],
      ]),
    );
    expect(saved.obj.status).toBe("completed");
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items.map((i) => i.itemName).sort()).toEqual([
      "Acid Thickner",
      "Test Paste",
    ]);
    expect(items.find((i) => i.itemName === "Acid Thickner")).toMatchObject({
      itemId: item.itemId,
      unitCode: "KG",
      isActive: true,
    });
  });

  test("a Stock Status file reactivates a matching inactive master and uses the new values", async () => {
    const item = await seedItem();
    expect(
      (
        await masters({
          Mode: "UpdateItem",
          ItemId: item.itemId,
          ItemName: item.itemName,
          GroupId: item.groupId,
          UnitId: item.unitId,
          IsActive: false,
        })
      ).status,
    ).toBe(200);
    const saved = await uploadStock(
      workbook([
        ["Item Details", "Parent Group", "Unit", "Price"],
        ["Acid Thickner", "FINISHED GOODS", "PCS", 290.32],
      ]),
    );
    expect(saved.obj.status).toBe("completed");
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      itemId: item.itemId,
      itemName: "Acid Thickner",
      groupName: "FINISHED GOODS",
      unitCode: "PCS",
      isActive: true,
    });
  });

  test("a later file updates every known item of a long list", async () => {
    const sheet = (unit, sku) =>
      workbook([
        ["Item name", "Parent group", "Unit", "SKU Code"],
        ...Array.from({ length: 450 }, (_, i) => [
          `Item ${i}`,
          "RAW MATERIAL",
          unit,
          sku && i % 2 ? `${sku}${i}` : null,
        ]),
      ]);
    expect((await uploadStock(sheet("KG", "A"))).obj.status).toBe("completed");
    expect((await uploadStock(sheet("PCS", "B"))).obj.status).toBe("completed");
    const items = (await call("/Stock/masters", { as: 1 })).obj.items;
    expect(items).toHaveLength(450);
    for (const item of items) {
      const i = Number(item.itemName.slice(5));
      expect([item.unitCode, item.skuCode]).toEqual([
        "PCS",
        i % 2 ? `B${i}` : null,
      ]);
    }
  });

  test("a file over the size or row limits is refused", async () => {
    // The Total line is not an item row.
    expect((await readStockDump(file(), { maxRows: 2 })).rows).toHaveLength(2);
    await expect(readStockDump(file(), { maxRows: 1 })).rejects.toThrow(
      /has 2 rows.*at most 1/,
    );
    const big = Buffer.alloc(10 * 1024 * 1024 + 1);
    big.set([0xd0, 0xcf, 0x11, 0xe0]);
    await expect(readStockDump(big)).rejects.toThrow(/at most 10 MB/);
  });

  test("a role with Data Uploads but not Masters can upload Stock Status", async () => {
    db.db.run("INSERT INTO MapRolePage VALUES ('OfficeStaff', 'data.uploads')");
    const types = (await call("/Dump/types", { as: 2 })).obj.map((t) => t.key);
    expect(types).toContain("stock");
    const saved = await uploadStock(file(), 2);
    expect(saved.status).toBe(200);
    expect(saved.obj.status).toBe("completed");
    expect(saved.obj.rowCount).toBe(2);
    const history = (await call("/Dump/list?type=stock", { as: 2 })).obj;
    expect(history.items.map((i) => i.dumpId)).toContain(saved.id);
    const rows = (await call(`/Dump/${saved.id}/rows`, { as: 2 })).obj;
    expect(rows.total).toBe(2);
    expect((await call("/Stock/masters", { as: 2 })).status).toBe(403);
  });
});

/** Publishes whatever is waiting for review. */
async function publishAll() {
  const { items } = (await call("/Stock/entry/drafts", { as: 1 })).obj;
  if (!items.length) return;
  const res = await call("/Stock/entry/publish", {
    as: 1,
    body: { CountIds: items.map((i) => i.countId) },
  });
  expect(res.status).toBe(200);
}

describe("stock entry and view", () => {
  test("adds an entry and lists it", async () => {
    const item = await seedItem();
    const first = await call("/Stock/entry", {
      as: 2,
      body: {
        CountDate: "2026-12-21",
        ItemId: item.itemId,
        Quantity: 10,
      },
    });
    expect(first.status).toBe(200);
    expect(first.obj.countNo).toMatch(/^PSE\/2026\/\d{4}$/);
    const second = await call("/Stock/entry", {
      as: 2,
      body: {
        CountDate: "2026-12-28",
        ItemId: item.itemId,
        Quantity: 12.5,
      },
    });
    expect(second.status).toBe(200);
    await publishAll();
    const view = await call("/Stock/view?from=2026-12-28&to=2026-12-28", {
      as: 2,
    });
    expect(view.status).toBe(200);
    expect(view.obj.items[0].quantity).toBe(12.5);
    expect(view.obj.items[0].unitCode).toBe("KG");
    expect(view.obj.items[0].countId).toBe(second.obj.countId);
    expect(view.obj.items[0].submittedBy).toBe("office");
    expect((await call("/Stock/view/dates", { as: 2 })).obj.dates).toEqual([
      { countDate: "2026-12-28", itemCount: 1 },
      { countDate: "2026-12-21", itemCount: 1 },
    ]);
    const stored = db.db
      .query("SELECT Quantity FROM TrnStockCountLine WHERE ItemId = ?")
      .all(item.itemId);
    expect(stored.map((r) => r.Quantity)).toEqual([10, 12.5]);
  });

  test("refuses a future date and a PCS decimal, skipping no entry number", async () => {
    const paste = await seedItem();
    const cap = await seedItem({
      group: "PACKING MATERIAL",
      name: "CAP DISHWASH",
      unit: "PCS",
    });
    expect(
      (
        await call("/Stock/entry", {
          as: 2,
          body: {
            CountDate: "2099-01-01",
            ItemId: paste.itemId,
            Quantity: 1,
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("/Stock/entry", {
          as: 2,
          body: {
            CountDate: "2026-12-28",
            ItemId: cap.itemId,
            Quantity: 1.5,
          },
        })
      ).message,
    ).toMatch(/whole numbers/);
    expect(
      (
        await call("/Stock/entry", {
          as: 2,
          body: {
            CountDate: "2026-12-28",
            ItemId: paste.itemId,
            Quantity: 1,
          },
        })
      ).status,
    ).toBe(200);
    await publishAll();
    const next = await call("/Stock/entry", {
      as: 2,
      body: {
        CountDate: "2026-12-28",
        ItemId: cap.itemId,
        Quantity: 2,
      },
    });
    expect(next.status).toBe(200);
    expect(Number(next.obj.countNo.slice(-4))).toBe(
      Number(
        (
          await call("/Stock/view?from=2026-12-28&to=2026-12-28", { as: 2 })
        ).obj.items
          .find((row) => row.itemName === paste.itemName)
          .countNo.slice(-4),
      ) + 1,
    );
  });

  test("the same item can be added again on one date, each entry on its own", async () => {
    const item = await seedItem();
    const add = (Quantity) =>
      call("/Stock/entry", {
        as: 2,
        body: { CountDate: "2026-12-28", ItemId: item.itemId, Quantity },
      });
    const first = await add(3);
    const second = await add(4);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.obj.countNo).not.toBe(first.obj.countNo);
    await publishAll();
    const listed = async () =>
      (await call("/Stock/view", { as: 2 })).obj.items.map((i) => i.quantity);
    expect(await listed()).toEqual([4, 3]);
    expect((await call("/Stock/view/dates", { as: 2 })).obj.dates).toEqual([
      { countDate: "2026-12-28", itemCount: 2 },
    ]);
    await call("/Stock/view/void", {
      as: 1,
      body: { CountId: first.obj.countId, Reason: "Mistake" },
    });
    expect(await listed()).toEqual([4]);
  });

  test("Admin can delete an entry; office cannot", async () => {
    const item = await seedItem();
    const saved = await call("/Stock/entry", {
      as: 2,
      body: {
        CountDate: "2026-12-28",
        ItemId: item.itemId,
        Quantity: 3,
      },
    });
    await publishAll();
    const remove = (as) =>
      call("/Stock/view/void", {
        as,
        body: { CountId: saved.obj.countId, Reason: "Mistake" },
      });
    const refused = await remove(2);
    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/delete/);
    expect((await remove(1)).status).toBe(200);
    expect((await remove(1)).message).toMatch(/already deleted/);
  });

  test("an entry deleted by someone else at the same moment is refused", async () => {
    const item = await seedItem();
    const saved = await call("/Stock/entry", {
      as: 2,
      body: { CountDate: "2026-12-28", ItemId: item.itemId, Quantity: 3 },
    });
    await publishAll();
    db.afterStatement(/SELECT CountId, IsActive/, () =>
      db.db.run("UPDATE TrnStockCount SET IsActive = 0"),
    );
    const res = await call("/Stock/view/void", {
      as: 1,
      body: { CountId: saved.obj.countId, Reason: "Mistake" },
    });
    expect(res.message).toMatch(/already deleted/);
  });

  test("reads quantities and refuses what is not one", () => {
    expect(readQuantity("1,23,456.789", true)).toEqual({ value: 123456.789 });
    expect(readQuantity(987654321.123, true)).toEqual({ value: 987654321.123 });
    expect(readQuantity("abc", true).error).toMatch(/as a number/);
    expect(readQuantity("1,5", true).error).toMatch(/as a number/);
    expect(readQuantity(-1, true).error).toMatch(/negative/);
  });

  test("today is the viewer's own day", () => {
    setSystemTime(new Date("2026-12-28T20:00:00Z"));
    try {
      expect(countDate("2026-12-29", 330)).toEqual({ value: "2026-12-29" });
      expect(countDate("2026-12-29", 0).error).toMatch(/after today/);
    } finally {
      setSystemTime();
    }
  });

  test("lists a date range newest first, filtered", async () => {
    const paste = await seedItem();
    const cap = await seedItem({ group: "PACKING", name: "Cap", unit: "PCS" });
    for (const [CountDate, item, Quantity] of [
      ["2026-11-30", paste, 5],
      ["2026-12-01", paste, 8],
      ["2026-12-10", cap, 4],
      ["2026-12-20", paste, 6],
    ])
      await call("/Stock/entry", {
        as: 2,
        body: { CountDate, ItemId: item.itemId, Quantity },
      });
    await publishAll();
    const view = async (q) => (await call(`/Stock/view?${q}`, { as: 2 })).obj;
    const range = "from=2026-12-01&to=2026-12-20";
    expect(
      (await view(range)).items.map((i) => [i.countDate, i.quantity]),
    ).toEqual([
      ["2026-12-20", 6],
      ["2026-12-10", 4],
      ["2026-12-01", 8],
    ]);
    expect((await view("to=2026-11-30")).items).toHaveLength(1);
    expect((await view(`${range}&search=cap`)).items).toHaveLength(1);
    const grouped = await view(`${range}&group=PACKING`);
    expect(grouped.items.map((i) => i.itemName)).toEqual(["Cap"]);
    expect(grouped.groups).toEqual(["PACKING", "RAW MATERIAL"]);
  });

  test("refuses an entry with no item", async () => {
    const res = await call("/Stock/entry", {
      as: 2,
      body: { CountDate: "2026-12-28", Quantity: 1 },
    });
    expect(res.status).toBe(400);
  });

  test("each stock page opens only its own calls", async () => {
    const item = await seedItem();
    const body = { CountDate: "2026-12-28", ItemId: item.itemId, Quantity: 1 };
    const status = async (path, options) =>
      (await call(path, { as: 3, ...options })).status;
    db.db.run("INSERT INTO MapRolePage VALUES ('Despatch', 'stock.view')");
    expect(await status("/Stock/view/dates")).toBe(200);
    expect(await status("/Stock/view")).toBe(200);
    for (const path of ["/Stock/entry/options", "/Stock/entry/drafts"])
      expect(await status(path)).toBe(403);
    for (const path of ["entry", "entry/publish", "entry/remove"])
      expect(await status(`/Stock/${path}`, { body })).toBe(403);

    db.db.run(
      "UPDATE MapRolePage SET PageKey = 'stock.entry' WHERE RoleKey = 'Despatch' AND PageKey = 'stock.view'",
    );
    expect(await status("/Stock/entry", { body })).toBe(200);
    expect(await status("/Stock/entry/drafts")).toBe(200);
    expect(await status("/Stock/view")).toBe(403);
    expect(await status("/Stock/view/dates")).toBe(403);
  });
});

describe("review and publish", () => {
  let item;
  beforeEach(async () => {
    item = await seedItem();
  });
  async function addOne(Quantity = 3) {
    const res = await call("/Stock/entry", {
      as: 2,
      body: { CountDate: "2026-12-28", ItemId: item.itemId, Quantity },
    });
    return res.obj.countId;
  }
  const drafts = async () =>
    (await call("/Stock/entry/drafts", { as: 2 })).obj.items;
  const shown = async () =>
    (await call("/Stock/view", { as: 2 })).obj.items.map((i) => i.countId);
  const post = (path, body, as = 2) => call(`/Stock/${path}`, { as, body });

  test("an added entry waits in the review list and is not viewable", async () => {
    const id = await addOne();
    expect(await drafts()).toMatchObject([
      { countId: id, quantity: 3, submittedBy: "office" },
    ]);
    expect(await shown()).toEqual([]);
    expect((await call("/Stock/view/dates", { as: 2 })).obj.dates).toEqual([]);
  });

  test("publishing moves it to the view; publishing again does nothing", async () => {
    const id = await addOne();
    const first = await post("entry/publish", { CountIds: [id] });
    expect(first.obj.published).toBe(1);
    expect(await drafts()).toEqual([]);
    expect(await shown()).toEqual([id]);
    expect((await post("entry/publish", { CountIds: [id] })).status).toBe(422);
  });

  test("only the entries named are published", async () => {
    const first = await addOne();
    const second = await addOne(4);
    await post("entry/publish", { CountIds: [first] });
    expect(await shown()).toEqual([first]);
    expect((await drafts()).map((d) => d.countId)).toEqual([second]);
  });

  test("a wrong entry can be removed in review, but not after publishing", async () => {
    const wrong = await addOne();
    const right = await addOne(4);
    expect((await post("entry/remove", { CountId: wrong })).status).toBe(200);
    expect((await drafts()).map((d) => d.countId)).toEqual([right]);
    await post("entry/publish", { CountIds: [wrong, right] });
    expect(await shown()).toEqual([right]);
    expect((await post("entry/remove", { CountId: right })).status).toBe(422);
    expect(await shown()).toEqual([right]);
  });

  test("publish needs a list of entries", async () => {
    for (const CountIds of [undefined, [], ["x"], [1.5]])
      expect((await post("entry/publish", { CountIds })).status).toBe(400);
  });

  const change = (id, over = {}) => ({
    CountId: id,
    CountDate: "2026-12-27",
    ItemId: item.itemId,
    Quantity: 8,
    ...over,
  });

  test("anyone who can add may edit a waiting entry, someone else's too", async () => {
    const id = await addOne(); // added by user 2; user 1 edits it
    const other = await seedItem({ name: "Soap Noodles" });
    const res = await post(
      "entry/edit",
      change(id, { ItemId: other.itemId }),
      1,
    );
    expect(res.status).toBe(200);
    expect(await drafts()).toMatchObject([
      {
        countId: id,
        countDate: "2026-12-27",
        itemName: "Soap Noodles",
        quantity: 8,
        submittedBy: "office",
      },
    ]);
  });

  test("a bad quantity or a future date changes nothing", async () => {
    const id = await addOne();
    for (const over of [{ Quantity: -1 }, { CountDate: "2999-01-01" }])
      expect((await post("entry/edit", change(id, over))).status).toBe(400);
    expect(await drafts()).toMatchObject([
      { countDate: "2026-12-28", quantity: 3 },
    ]);
  });

  test("after publishing only Admin can edit", async () => {
    const id = await addOne();
    await post("entry/publish", { CountIds: [id] });
    expect((await post("entry/edit", change(id), 1)).status).toBe(422);
    // User 2 is office staff: may view and add, but not change what is published.
    expect((await post("view/edit", change(id), 2)).status).toBe(422);
    expect((await post("view/edit", change(id), 1)).status).toBe(200);
    expect((await call("/Stock/view", { as: 2 })).obj.items).toMatchObject([
      { countId: id, quantity: 8 },
    ]);
  });

  test("an item since deactivated can still have its quantity corrected", async () => {
    const id = await addOne();
    await masters({
      Mode: "UpdateItem",
      ItemId: item.itemId,
      ItemName: item.itemName,
      GroupId: item.groupId,
      UnitId: item.unitId,
      IsActive: false,
    });
    expect((await post("entry/edit", change(id))).status).toBe(200);
    expect((await drafts())[0].quantity).toBe(8);
  });

  test("a removed entry cannot be edited", async () => {
    const id = await addOne();
    await post("entry/remove", { CountId: id });
    expect((await post("entry/edit", change(id))).status).toBe(422);
  });
});
