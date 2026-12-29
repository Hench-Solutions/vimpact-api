import { setTimeout as sleep } from "node:timers/promises";

import { beforeEach, describe, expect, test } from "bun:test";

import {
  BANK_ENTRIES,
  bankGrid,
  GRN_HEADERS,
  grnRow,
  INVOICE_LINES,
  invoiceGrid,
  PAYOUT_HEADERS,
  payoutRow,
  PURCHASE_LINES,
  purchaseGrid,
  RECEIPT_HEADERS,
  receiptGrid,
  returnGrid,
  serial,
  workbook,
} from "./dumpFixtures.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

beforeEach(() => db.reset());

const post = (body, as = 1) => call("/Dump", { as, body });
const get = (path, as = 1) => call(`/Dump${path}`, { as });
const one = async (id) => (await get(`/${id}`)).obj;
const count = (table) =>
  db.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const stored = (id) =>
  db.db.query("SELECT * FROM TrnDump WHERE DumpId = ?").get(id);

const bankFile = () => workbook(bankGrid(), "xls");
const grnFile = (...rows) =>
  workbook([GRN_HEADERS, ...(rows.length ? rows : [grnRow()])]);
const payoutFile = (n) =>
  workbook([
    PAYOUT_HEADERS,
    ...Array.from({ length: n }, (_, i) =>
      payoutRow({ "Check Number": `C${i}` }),
    ),
  ]);

/** Reserve an upload and, as the browser would, put the file in storage. */
async function begin(TypeKey, bytes, FileName = "report.xlsx") {
  const res = await post({
    Mode: "Initiate",
    TypeKey,
    FileName,
    Size: bytes.length,
  });
  expect(res.message).toBe("Record found.");
  const id = res.obj.dumpId;
  db.dumpFiles.set(stored(id).FilePath, bytes);
  return { id, ...res.obj };
}

/** Wait for the background work to finish. */
async function settled(id) {
  for (let i = 0; i < 400; i++) {
    const dump = await one(id);
    if (dump.status !== "processing") return dump;
    await sleep(5);
  }
  throw new Error("still processing");
}

async function upload(type, bytes, name) {
  const { id } = await begin(type, bytes, name);
  expect((await post({ Mode: "Complete", DumpId: id })).obj.status).toBe(
    "processing",
  );
  return settled(id);
}

describe("a good file", () => {
  test("is saved with its file, who uploaded it and every row tied to it", async () => {
    const dump = await upload("bank", bankFile(), "statement.xls");
    expect(dump).toMatchObject({
      status: "completed",
      typeKey: "bank",
      typeLabel: "Bank Statement - HDFC",
      fileName: "statement.xls",
      uploadedBy: "admin",
      rowCount: 3,
      periodFrom: "2026-10-01",
      periodTo: "2026-11-26",
      accountLast4: "1234",
      openingBalance: 1000,
      closingBalance: 5799.75,
      error: null,
    });
    expect(dump.uploadedAt).toBeTruthy();
    expect(stored(dump.dumpId).FilePath).toMatch(
      /^dumps\/bank\/[0-9a-f-]{36}\.xls$/,
    );
    expect(stored(dump.dumpId).FileHash).toHaveLength(64);

    const rows = (await get(`/${dump.dumpId}/rows`)).obj;
    expect(rows.total).toBe(3);
    expect(rows.columns[0]).toEqual({
      name: "TxnDate",
      heading: "Date",
      kind: "bankdate",
    });
    expect(rows.items[0]).toMatchObject({
      ExcelRow: 8,
      TxnDate: "2026-10-01",
      Withdrawal: 200,
      Deposit: null,
    });
    expect(new Set(rows.items.map((r) => r.RowId)).size).toBe(3);
  });

  test("the storage name never uses the uploaded file's name", async () => {
    const { id, uploadUrl, contentType } = await begin(
      "grn",
      grnFile(),
      "../../gatepass/1.xlsx",
    );
    expect(stored(id).FilePath).toMatch(/^dumps\/grn\/[0-9a-f-]{36}\.xlsx$/);
    expect(uploadUrl).toContain(stored(id).FilePath);
    expect(contentType).toContain("spreadsheetml");
  });

  test("many rows are all saved", async () => {
    const dump = await upload("payout", payoutFile(150));
    expect(dump).toMatchObject({ status: "completed", rowCount: 150 });
    expect(count("TrnDumpPayoutRow")).toBe(150);
  });

  test("rows can be searched and paged; wildcards are plain text", async () => {
    const dump = await upload("payout", payoutFile(25));
    const page = (query) =>
      get(`/${dump.dumpId}/rows?${query}`).then((r) => r.obj);
    expect((await page("page=3&pageSize=10")).items).toHaveLength(5);
    expect((await page("search=C24")).total).toBe(1);
    expect((await page("search=%25")).total).toBe(0);
  });
});

describe("a file that cannot be saved", () => {
  test("fails with the reason, keeps the file and saves no rows", async () => {
    const bad = workbook(
      bankGrid({ entries: [BANK_ENTRIES[0], BANK_ENTRIES[2]] }),
      "xls",
    );
    const dump = await upload("bank", bad, "statement.xls");
    expect(dump.status).toBe("failed");
    expect(dump.error).toMatch(/Row 9: .*balance/i);
    expect(count("TrnDumpBankRow")).toBe(0);
    expect(db.dumpFiles.size).toBe(1);
    expect((await get(`/${dump.dumpId}/rows`)).status).toBe(422);
  });

  test("a save that breaks halfway leaves no rows, and Retry completes it", async () => {
    db.failOn(/INSERT INTO TrnDumpPayoutRow/, 1);
    const dump = await upload("payout", payoutFile(150));
    expect(dump.status).toBe("failed");
    expect(dump.error).toMatch(/Retry/);
    expect(dump.error).not.toMatch(/connection lost/);
    expect(count("TrnDumpPayoutRow")).toBe(0);

    expect(
      (await post({ Mode: "Retry", DumpId: dump.dumpId })).obj.status,
    ).toBe("processing");
    expect((await settled(dump.dumpId)).status).toBe("completed");
    expect(count("TrnDumpPayoutRow")).toBe(150);
  });

  test("a stored file over the size limit is not read", async () => {
    const { id } = await begin("grn", grnFile());
    db.dumpFiles.set(stored(id).FilePath, Buffer.alloc(20 * 1024 * 1024 + 1));
    await post({ Mode: "Complete", DumpId: id });
    expect((await settled(id)).error).toMatch(/20 MB/);
  });

  test("Complete before the file arrives is refused and can be repeated", async () => {
    const { id } = await begin("grn", grnFile());
    const path = stored(id).FilePath;
    const bytes = db.dumpFiles.get(path);
    db.dumpFiles.delete(path);
    const early = await post({ Mode: "Complete", DumpId: id });
    expect(early.status).toBe(422);
    expect(early.message).toMatch(/did not finish uploading/);
    expect(stored(id).Status).toBe("uploading");
    db.dumpFiles.set(path, bytes);
    await post({ Mode: "Complete", DumpId: id });
    expect((await settled(id)).status).toBe("completed");
  });
});

describe("work that is interrupted", () => {
  test("an upload is never completed with rows missing", async () => {
    db.afterStatement(/INSERT INTO TrnDumpGrnRow/, () =>
      db.db.run("DELETE FROM TrnDumpGrnRow"),
    );
    const dump = await upload("grn", grnFile());
    expect(dump).toMatchObject({ status: "failed", canRetry: true });
    expect(count("TrnDumpGrnRow")).toBe(0);
  });

  test("a failing attempt cannot delete the rows of the Retry that follows it", async () => {
    db.failOn(/INSERT INTO TrnDumpPayoutRow/, 1);
    // The moment it is marked failed, someone presses Retry and rows arrive.
    db.afterStatement(/SET Status = 'failed'/, () => {
      db.db.run(
        "UPDATE TrnDump SET Status = 'processing', Attempt = Attempt + 1",
      );
      db.db.run(
        "INSERT INTO TrnDumpPayoutRow (DumpId, ExcelRow, InvoiceNumber, CheckNumber, PaymentAmount) VALUES (1, 2, 'A', 'B', 1)",
      );
    });
    const { id } = await begin("payout", payoutFile(150));
    await post({ Mode: "Complete", DumpId: id });
    await sleep(200);
    expect(count("TrnDumpPayoutRow")).toBe(1);
  });
});

test("a large .xls is refused before it is sent; the same size as .xlsx is not", async () => {
  const ask = (FileName) =>
    post({
      Mode: "Initiate",
      TypeKey: "grn",
      FileName,
      Size: 10 * 1024 * 1024 + 1,
    });
  expect((await ask("a.XLS")).message).toMatch(
    /\.xls file can be at most 10 MB/,
  );
  expect((await ask("a.xlsx")).status).toBe(200);
});

describe("only an Admin or Super Admin can delete", () => {
  const givePage = () =>
    db.db.run("INSERT INTO MapRolePage VALUES ('OfficeStaff', 'data.uploads')");
  const OFFICE = 2;

  test("another role with the page can use it but not delete", async () => {
    givePage();
    const dump = await upload("grn", grnFile());
    expect((await get("/list", OFFICE)).status).toBe(200);
    const res = await post({ Mode: "Delete", DumpId: dump.dumpId }, OFFICE);
    expect(res.status).toBe(403);
    expect(stored(dump.dumpId).IsActive).toBe(1);
    expect((await post({ Mode: "Delete", DumpId: dump.dumpId })).status).toBe(
      200,
    );
  });

  test("the replies say who may delete", async () => {
    givePage();
    const dump = await upload("grn", grnFile());
    for (const [user, allowed] of [
      [1, true],
      [9, true],
      [OFFICE, false],
    ]) {
      expect((await get("/list", user)).obj.items[0].canDelete).toBe(allowed);
      expect((await get(`/${dump.dumpId}`, user)).obj.canDelete).toBe(allowed);
    }
  });

  test("an uploader can cancel an upload whose file never arrived", async () => {
    givePage();
    const res = await post(
      { Mode: "Initiate", TypeKey: "grn", FileName: "a.xlsx", Size: 5 },
      OFFICE,
    );
    expect(
      (await post({ Mode: "Cancel", DumpId: res.obj.dumpId }, OFFICE)).status,
    ).toBe(200);
    expect(stored(res.obj.dumpId)).toMatchObject({
      IsActive: 0,
      DeletedBy: OFFICE,
    });
  });

  test("Cancel cannot remove someone else's upload, or one that moved on", async () => {
    givePage();
    const theirs = await begin("grn", grnFile()); // the Admin's
    expect(
      (await post({ Mode: "Cancel", DumpId: theirs.id }, OFFICE)).status,
    ).toBe(422);
    const dump = await upload("bank", bankFile(), "s.xls");
    db.db.run("UPDATE TrnDump SET UploadedBy = 2 WHERE DumpId = ?", [
      dump.dumpId,
    ]);
    expect(
      (await post({ Mode: "Cancel", DumpId: dump.dumpId }, OFFICE)).status,
    ).toBe(422);
    expect(count("TrnDump WHERE IsActive = 1")).toBe(2);
  });
});

describe("requests that are not what they seem", () => {
  test.each([
    ["true", true],
    ["a list", ["1"]],
    ["a decimal string", "1.0"],
    ["a padded string", " 1 "],
    ["an object", { id: 1 }],
  ])("Delete with an id sent as %s touches nothing", async (_, DumpId) => {
    await begin("grn", grnFile());
    expect((await post({ Mode: "Delete", DumpId })).status).toBe(422);
    expect(stored(1).IsActive).toBe(1);
  });

  test("an id sent as digits still works", async () => {
    await begin("grn", grnFile());
    expect((await post({ Mode: "Delete", DumpId: "1" })).status).toBe(200);
  });

  test.each([[["grn"]], [{ key: "grn" }], [7]])(
    "a file type sent as %j is refused, not a crash",
    async (TypeKey) => {
      const res = await post({
        Mode: "Initiate",
        TypeKey,
        FileName: "a.xlsx",
        Size: 5,
      });
      expect(res.status).toBe(422);
      expect(res.message).toMatch(/Choose a file type/);
      expect(count("TrnDump")).toBe(0);
    },
  );
});

describe("Retry does the work before it replies", () => {
  // If a host stops work after the reply, Retry must still get the file saved.
  test("the upload is already saved when Retry answers", async () => {
    db.failOn(/INSERT INTO TrnDumpPayoutRow/);
    const dump = await upload("payout", payoutFile(150));
    db.setLatency(3);
    expect((await post({ Mode: "Retry", DumpId: dump.dumpId })).status).toBe(
      200,
    );
    expect((await one(dump.dumpId)).status).toBe("completed");
    expect(count("TrnDumpPayoutRow")).toBe(150);
  });

  test("Complete still answers while the work is running", async () => {
    const { id } = await begin("payout", payoutFile(150));
    db.setLatency(15);
    expect((await post({ Mode: "Complete", DumpId: id })).obj.status).toBe(
      "processing",
    );
    expect((await one(id)).status).toBe("processing");
    expect((await settled(id)).status).toBe("completed");
  });
});

describe("what the page needs", () => {
  test("Retry is offered only where trying the same file again can help", async () => {
    const bad = workbook(bankGrid({ opening: 900 }), "xls");
    expect(await upload("bank", bad, "s.xls")).toMatchObject({
      status: "failed",
      canRetry: false,
    });
    const first = await upload("grn", grnFile());
    expect(first).toMatchObject({ status: "completed", canRetry: false });

    db.failOn(/INSERT INTO TrnDumpPayoutRow/);
    expect(await upload("payout", payoutFile(3))).toMatchObject({
      status: "failed",
      canRetry: true,
    });
  });

  test("stopped and unfinished uploads can be retried", async () => {
    const { id } = await begin("grn", grnFile());
    expect((await one(id)).canRetry).toBe(false);
    // The file arrived but the browser never managed to say so.
    db.db.run(
      "UPDATE TrnDump SET UploadedAt = datetime('now', '-2 hours') WHERE DumpId = ?",
      [id],
    );
    expect(await one(id)).toMatchObject({
      status: "unfinished",
      canRetry: true,
    });
    await post({ Mode: "Retry", DumpId: id });
    expect((await settled(id)).status).toBe("completed");
  });

  test("a completed upload says what its columns are", async () => {
    const dump = await upload("bank", bankFile(), "s.xls");
    expect(dump.columns).toHaveLength(7);
    expect(dump.columns[0]).toEqual({
      name: "TxnDate",
      heading: "Date",
      kind: "bankdate",
    });
    const waiting = await begin("grn", grnFile());
    expect((await one(waiting.id)).columns).toBeUndefined();
  });
});

describe("the same file twice", () => {
  const active = () =>
    db.db
      .query("SELECT DumpId FROM TrnDumpGrnRow WHERE IsActive = 1")
      .all()
      .map((r) => r.DumpId);

  test("is saved again, and its rows replace the earlier ones", async () => {
    const bytes = grnFile();
    await upload("grn", bytes);
    const again = await upload("grn", bytes);
    expect(again.status).toBe("completed");
    expect(active()).toEqual([again.dumpId]);
  });

  test("two at the same moment: both are saved, one set of rows counts", async () => {
    const bytes = grnFile();
    const a = await begin("grn", bytes);
    const b = await begin("grn", bytes);
    db.setLatency(3);
    await Promise.all(
      [a, b].map(({ id }) => post({ Mode: "Complete", DumpId: id })),
    );
    const results = [await settled(a.id), await settled(b.id)];
    expect(results.map((r) => r.status)).toEqual(["completed", "completed"]);
    expect(active()).toHaveLength(1);
  });

  test("is allowed again once the first upload is deleted", async () => {
    const bytes = grnFile();
    const first = await upload("grn", bytes);
    await post({ Mode: "Delete", DumpId: first.dumpId });
    expect((await upload("grn", bytes)).status).toBe("completed");
  });

  test("Complete sent twice saves one set of rows", async () => {
    const { id } = await begin("grn", grnFile());
    db.setLatency(3);
    await Promise.all([1, 2].map(() => post({ Mode: "Complete", DumpId: id })));
    await settled(id);
    expect((await post({ Mode: "Complete", DumpId: id })).obj.status).toBe(
      "completed",
    );
    expect(count("TrnDumpGrnRow")).toBe(1);
  });
});

describe("the same records uploaded again", () => {
  const rowsOf = (table) =>
    db.db
      .query(`SELECT * FROM ${table} ORDER BY RowId`)
      .all()
      .map(({ DumpId, IsActive, ReplacedBy }) => [
        DumpId,
        IsActive,
        ReplacedBy,
      ]);
  const irn = (id, amount = 100) =>
    grnRow({ "IRN ID": id, "Invoice Amount": amount });

  test("a later GRN replaces the older row with the same IRN; the rest stay", async () => {
    const first = await upload("grn", grnFile(irn("A"), irn("B")));
    const later = await upload("grn", grnFile(irn("B", 200), irn("C")));
    expect(later.status).toBe("completed");
    expect(rowsOf("TrnDumpGrnRow")).toEqual([
      [first.dumpId, 1, null],
      [first.dumpId, 0, later.dumpId],
      [later.dumpId, 1, null],
      [later.dumpId, 1, null],
    ]);
    expect(await one(first.dumpId)).toMatchObject({
      replacedRows: 1,
      replacedOlder: 0,
    });
    expect(await one(later.dumpId)).toMatchObject({
      replacedRows: 0,
      replacedOlder: 1,
    });
    const shown = (await get(`/${first.dumpId}/rows`)).obj.items;
    expect(shown.map((r) => r.ReplacedBy)).toEqual([null, later.dumpId]);
  });

  test("deleting the later upload brings the older rows back", async () => {
    const first = await upload("grn", grnFile(irn("A"), irn("B")));
    const later = await upload("grn", grnFile(irn("B", 200)));
    await post({ Mode: "Delete", DumpId: later.dumpId });
    expect(rowsOf("TrnDumpGrnRow").slice(0, 2)).toEqual([
      [first.dumpId, 1, null],
      [first.dumpId, 1, null],
    ]);
  });

  test("a row stays replaced while an upload newer than the deleted one has it", async () => {
    const first = await upload("grn", grnFile(irn("A")));
    const middle = await upload("grn", grnFile(irn("A", 200)));
    const last = await upload("grn", grnFile(irn("A", 300)));
    await post({ Mode: "Delete", DumpId: middle.dumpId });
    expect(rowsOf("TrnDumpGrnRow")).toEqual([
      [first.dumpId, 0, last.dumpId],
      [middle.dumpId, 0, last.dumpId],
      [last.dumpId, 1, null],
    ]);
    // With the newest gone too, the oldest is the one left.
    await post({ Mode: "Delete", DumpId: last.dumpId });
    expect(rowsOf("TrnDumpGrnRow")[0]).toEqual([first.dumpId, 1, null]);
  });

  test("rows of a deleted upload never come back as active", async () => {
    const first = await upload("grn", grnFile(irn("A")));
    const later = await upload("grn", grnFile(irn("A", 200)));
    await post({ Mode: "Delete", DumpId: first.dumpId });
    await post({ Mode: "Delete", DumpId: later.dumpId });
    expect(rowsOf("TrnDumpGrnRow")[0]).toEqual([first.dumpId, 0, later.dumpId]);
  });

  test("an invoice sent again replaces all of its earlier item lines", async () => {
    const first = await upload("invoice", workbook(invoiceGrid()));
    const resent = INVOICE_LINES[0].map((cell, i) => (i === 9 ? 11 : cell));
    const later = await upload(
      "invoice",
      workbook(invoiceGrid({ lines: [resent] })),
    );
    expect(later.status).toBe("completed");
    expect(rowsOf("TrnDumpInvoiceRow")).toEqual([
      [first.dumpId, 0, later.dumpId],
      [first.dumpId, 0, later.dumpId],
      [first.dumpId, 1, null],
      [later.dumpId, 1, null],
    ]);
  });

  test("a purchase voucher is told apart by its supplier, and sent again replaces only its own lines", async () => {
    const first = await upload("purchase", workbook(purchaseGrid()));
    // The same bill number from another supplier is another voucher.
    const other = await upload(
      "purchase",
      workbook(
        purchaseGrid([
          [
            "18-11-2026",
            "P/1",
            "TEST SUPPLIER THREE",
            "RAW",
            "X",
            1,
            "KG",
            1,
            1,
            0,
          ],
        ]),
      ),
    );
    expect(other.status).toBe("completed");
    expect(rowsOf("TrnDumpPurchaseRow").every(([, active]) => active)).toBe(
      true,
    );
    const resent = await upload(
      "purchase",
      workbook(purchaseGrid([PURCHASE_LINES[0]])),
    );
    expect(resent.status).toBe("completed");
    expect(rowsOf("TrnDumpPurchaseRow")).toEqual([
      [first.dumpId, 0, resent.dumpId],
      [first.dumpId, 0, resent.dumpId],
      [first.dumpId, 1, null],
      [other.dumpId, 1, null],
      [resent.dumpId, 1, null],
    ]);
  });

  test("bank entries match on all their values, blanks included", async () => {
    const first = await upload("bank", bankFile());
    const next = [
      BANK_ENTRIES[2],
      ["04/10/26", "TEST CHARGE TWO", "REF9", "04/10/26", 99.75, "", 5700],
    ];
    const later = await upload(
      "bank",
      workbook(
        bankGrid({
          entries: next,
          opening: 799.5,
          debits: 99.75,
          closing: 5700,
          drCount: 1,
        }),
        "xls",
      ),
    );
    expect(later.status).toBe("completed");
    expect(rowsOf("TrnDumpBankRow").slice(0, 3)).toEqual([
      [first.dumpId, 1, null],
      [first.dumpId, 1, null],
      [first.dumpId, 0, later.dumpId],
    ]);
  });

  test("a file that fails replaces nothing", async () => {
    await upload("grn", grnFile(irn("A")));
    const bad = await upload(
      "grn",
      grnFile(irn("A"), grnRow({ "Received Quantity": "many" })),
    );
    expect(bad.status).toBe("failed");
    expect(rowsOf("TrnDumpGrnRow")).toEqual([[1, 1, null]]);
  });
});

describe("an upload's size is its documents, not their lines", () => {
  test("the list and the details agree; a bill number is counted per supplier", async () => {
    const [label, , soda] = PURCHASE_LINES;
    const sameBill = [...soda];
    sameBill[1] = "P/1";
    const { dumpId } = await upload(
      "purchase",
      workbook(purchaseGrid([label, PURCHASE_LINES[1], sameBill])),
    );
    const size = { rowCount: 3, recordCount: 2, recordName: "vouchers" };
    expect(await one(dumpId)).toMatchObject(size);
    expect((await get("/list")).obj.items[0]).toMatchObject(size);
    // Still true once a later upload has replaced its rows.
    await upload("purchase", workbook(purchaseGrid([label])));
    const [later, first] = (await get("/list")).obj.items;
    expect(first).toMatchObject(size);
    expect(later).toMatchObject({ recordCount: 1, recordName: "voucher" });
  });

  test("each bank row is an entry, and a failed file has no count", async () => {
    await upload("bank", bankFile());
    await upload("purchase", workbook([["Wrong"], ["file"]]));
    const [failed, bank] = (await get("/list")).obj.items;
    expect(bank).toMatchObject({ recordCount: 3, recordName: "entries" });
    expect(failed).toMatchObject({ rowCount: null, recordCount: null });
  });
});

describe("invoice: one row per invoice, its items on request", () => {
  test("an upload's rows are its invoices with item count and totals", async () => {
    const dump = await upload("invoice", workbook(invoiceGrid()));
    expect(await one(dump.dumpId)).toMatchObject({
      rowCount: 3,
      recordCount: 2,
      recordName: "invoices",
    });
    const rows = (await get(`/${dump.dumpId}/rows`)).obj;
    expect(rows.grouped).toBe(true);
    expect(rows.total).toBe(2);
    expect(rows.items[0]).toMatchObject({
      DumpId: dump.dumpId,
      BillNo: "INV/001",
      InvoiceDate: "2026-10-01",
      Particulars: "TEST PARTY ONE",
      ItemCount: 2,
      Boxes: 3,
      Quantity: 14,
      Amount: 245,
      AmountWithGst: 289.1,
      ReplacedBy: null,
    });
    const items = (await get(`/${dump.dumpId}/rows?bill=INV%2F001`)).obj;
    expect(items.grouped).toBe(false);
    expect(items.items.map((r) => r.SkuCode)).toEqual(["SKU1", "SKU2"]);
  });

  test("a chosen heading sorts invoices and items; unknown ones are ignored", async () => {
    const dump = await upload("invoice", workbook(invoiceGrid()));
    const bills = async (query) =>
      (await get(`/${dump.dumpId}/rows?${query}`)).obj.items.map(
        (r) => r.BillNo,
      );
    const first = await bills("");
    expect(await bills("sort=BillNo&dir=down")).toEqual([...first].reverse());
    expect(await bills("sort=Nope&dir=down")).toEqual(first);
    for (const sort of [
      "ItemCount",
      "Amount",
      "Particulars",
      "InvoiceDate",
      "DumpId",
    ])
      expect(await bills(`sort=${sort}`)).toHaveLength(2);
    const skus = (
      await get(`/${dump.dumpId}/rows?bill=INV%2F001&sort=SkuCode&dir=down`)
    ).obj.items.map((r) => r.SkuCode);
    expect(skus).toEqual(["SKU2", "SKU1"]);
    const uploads = (await get("/list?sort=file")).obj.items;
    expect(uploads.length).toBeGreaterThan(0);
  });

  test("searching finds an invoice by any of its lines", async () => {
    const dump = await upload("invoice", workbook(invoiceGrid()));
    const found = (await get(`/${dump.dumpId}/rows?search=SKU2`)).obj;
    expect(found.items.map((r) => r.BillNo)).toEqual(["INV/001"]);
  });
});

describe("searching records across uploads", () => {
  const records = (query) => get(`/records?${query}`).then((r) => r);
  const irn = (id, amount = 100, day = 25) =>
    grnRow({
      "IRN ID": id,
      "Invoice Amount": amount,
      "IRN Created At Date": serial(2026, 11, day, 10),
    });

  test("only current rows of uploads that count, each naming its upload", async () => {
    const first = await upload("grn", grnFile(irn("A"), irn("B")));
    const later = await upload("grn", grnFile(irn("B", 200), irn("C")));
    const gone = await upload("grn", grnFile(irn("D")));
    await post({ Mode: "Delete", DumpId: gone.dumpId });
    const res = (await records("type=grn")).obj;
    expect(res.grouped).toBe(false);
    expect(res.items.map((r) => [r.IrnId, r.DumpId]).sort()).toEqual([
      ["A", first.dumpId],
      ["B", later.dumpId],
      ["C", later.dumpId],
    ]);
    expect((await records("type=grn&search=C")).obj.total).toBe(1);
  });

  test("dates filter on the document's own date, both ends included", async () => {
    await upload(
      "grn",
      grnFile(irn("A", 1, 20), irn("B", 1, 22), irn("C", 1, 24)),
    );
    const ids = async (q) =>
      (await records(`type=grn&${q}`)).obj.items.map((r) => r.IrnId).sort();
    expect(await ids("from=2026-11-22&to=2026-11-24")).toEqual(["B", "C"]);
    expect(await ids("to=2026-11-20")).toEqual(["A"]);
    expect(await ids("from=nonsense")).toEqual(["A", "B", "C"]);
    // The last day there is: no day after it to compare with.
    expect(await ids("to=9999-12-31")).toEqual(["A", "B", "C"]);
  });

  test("invoices are one row each, across uploads", async () => {
    await upload("invoice", workbook(invoiceGrid()));
    const res = (await records("type=invoice")).obj;
    expect(res.grouped).toBe(true);
    expect(res.items.map((r) => r.BillNo)).toEqual(["INV/002", "INV/001"]);
  });

  test("a document type is required", async () => {
    expect((await records("")).status).toBe(422);
    expect((await records("type=nope")).status).toBe(422);
  });

  test("all documents at once: each with its total and first rows", async () => {
    await upload("grn", grnFile(irn("INV/001-IRN"), irn("OTHER")));
    await upload("invoice", workbook(invoiceGrid()));
    const res = (await records("type=all&search=INV/001")).obj;
    expect(res.documents.map((d) => [d.key, d.label, d.total])).toEqual([
      ["bank", "Bank Statement - HDFC", 0],
      ["grn", "IRN - Flipkart", 1],
      ["payout", "VPR - Flipkart", 0],
      ["invoice", "Invoice", 1],
      ["return", "Sales Return", 0],
      ["purchase", "Purchase Voucher", 0],
      ["receipt", "Receipt Voucher", 0],
      ["stock", "Stock Status", 0],
    ]);
    const invoice = res.documents[3];
    expect(invoice.grouped).toBe(true);
    expect(invoice.items.map((r) => r.BillNo)).toEqual(["INV/001"]);
    expect(res.documents[1].items.map((r) => r.IrnId)).toEqual(["INV/001-IRN"]);
  });

  test("all documents shows at most a few rows of each", async () => {
    await upload(
      "grn",
      grnFile(...Array.from({ length: 12 }, (_, i) => irn(`MANY-${i}`))),
    );
    const grn = (await records("type=all&search=MANY")).obj.documents[1];
    expect(grn.total).toBe(12);
    expect(grn.items).toHaveLength(5);
  });
});

describe("stuck work", () => {
  const stuck = async (minutes) => {
    const { id } = await begin("grn", grnFile());
    db.db.run(
      "UPDATE TrnDump SET Status = 'processing', Attempt = 1, ProcessingStartedAt = datetime('now', ?) WHERE DumpId = ?",
      [`-${minutes} minutes`, id],
    );
    return id;
  };

  test("processing that stopped shows as failed and Retry finishes it", async () => {
    const id = await stuck(10);
    expect(await one(id)).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/stopped/),
    });
    await post({ Mode: "Retry", DumpId: id });
    expect((await settled(id)).status).toBe("completed");
  });

  test("work that may still be running cannot be started again", async () => {
    const id = await stuck(1);
    expect((await post({ Mode: "Retry", DumpId: id })).obj.status).toBe(
      "processing",
    );
    expect(stored(id).Attempt).toBe(1);
  });

  test("an upload that never finished is shown as unfinished", async () => {
    const { id } = await begin("grn", grnFile());
    expect((await one(id)).status).toBe("uploading");
    db.db.run(
      "UPDATE TrnDump SET UploadedAt = datetime('now', '-2 hours') WHERE DumpId = ?",
      [id],
    );
    expect((await one(id)).status).toBe("unfinished");
  });
});

describe("delete", () => {
  test("hides the upload and records who, keeping its record and file", async () => {
    const dump = await upload("grn", grnFile());
    expect((await post({ Mode: "Delete", DumpId: dump.dumpId })).status).toBe(
      200,
    );
    expect((await get("/list")).obj.total).toBe(0);
    for (const path of ["", "/rows", "/file"])
      expect((await get(`/${dump.dumpId}${path}`)).status).toBe(422);
    expect(stored(dump.dumpId)).toMatchObject({ IsActive: 0, DeletedBy: 1 });
    expect(db.dumpFiles.size).toBe(1);
    expect((await post({ Mode: "Delete", DumpId: dump.dumpId })).status).toBe(
      422,
    );
  });

  test("deleting while it is processing never brings its rows back", async () => {
    const { id } = await begin("payout", payoutFile(150));
    // Deleted between the first batch of rows and the save.
    db.afterStatement(/INSERT INTO TrnDumpPayoutRow/, () =>
      db.db.run(`UPDATE TrnDump SET IsActive = 0 WHERE DumpId = ${id}`),
    );
    await post({ Mode: "Complete", DumpId: id });
    await sleep(50);
    expect(stored(id).IsActive).toBe(0);
    expect(stored(id).Status).not.toBe("completed");
    expect(count("TrnDumpPayoutRow")).toBe(0);
  });
});

describe("history and requests", () => {
  test("lists newest first, filtered by type and by file or person", async () => {
    await upload("grn", grnFile(), "november grn.xlsx");
    await upload("bank", bankFile(), "statement.xls");
    const list = (query = "") => get(`/list${query}`).then((r) => r.obj);
    expect((await list()).items.map((i) => i.typeKey)).toEqual(["bank", "grn"]);
    expect((await list("?type=grn")).total).toBe(1);
    expect((await list("?search=november")).total).toBe(1);
    expect((await list("?search=admin")).total).toBe(2);
    expect((await list("?from=2030-01-01")).total).toBe(0);
  });

  test("types use the client's document names and give their headings", async () => {
    const types = (await get("/types")).obj;
    expect(types.map((t) => [t.key, t.label, t.available])).toEqual([
      ["bank", "Bank Statement - HDFC", true],
      ["grn", "IRN - Flipkart", true],
      ["payout", "VPR - Flipkart", true],
      ["invoice", "Invoice", true],
      ["return", "Sales Return", true],
      ["purchase", "Purchase Voucher", true],
      ["receipt", "Receipt Voucher", true],
      ["stock", "Stock Status", true],
    ]);
    expect(types[1].headings).toEqual(GRN_HEADERS);
    // Invoice is viewed one row per invoice.
    expect(types[3].columns.map((c) => c.name)).toEqual([
      "BillNo",
      "InvoiceDate",
      "Particulars",
      "PoNumber",
      "DocketNo",
      "Transporter",
      "ItemCount",
      "Boxes",
      "Quantity",
      "Amount",
      "AmountWithGst",
    ]);
  });

  test.each([
    [
      "an unknown type",
      { TypeKey: "constructor", FileName: "a.xlsx", Size: 10 },
      /type/i,
    ],
    [
      "a CSV",
      { TypeKey: "grn", FileName: "a.csv", Size: 10 },
      /\.xlsx or \.xls/,
    ],
    ["no name", { TypeKey: "grn", Size: 10 }, /file name/i],
    [
      "a name too long",
      { TypeKey: "grn", FileName: `${"a".repeat(260)}.xlsx`, Size: 10 },
      /name/i,
    ],
    [
      "a name that is not text",
      { TypeKey: "grn", FileName: ["a.xlsx"], Size: 10 },
      /file name/i,
    ],
    [
      "an empty file",
      { TypeKey: "grn", FileName: "a.xlsx", Size: 0 },
      /empty/i,
    ],
    [
      "a file over 20 MB",
      { TypeKey: "grn", FileName: "a.xlsx", Size: 20 * 1024 * 1024 + 1 },
      /20 MB/,
    ],
  ])("%s is refused before anything is stored", async (_, fields, message) => {
    const res = await post({ Mode: "Initiate", ...fields });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.message).toMatch(message);
    expect(count("TrnDump")).toBe(0);
  });

  test("bad ids and modes are refused", async () => {
    for (const path of ["/999", "/abc", "/1.5/rows", "/-1/file"])
      expect((await get(path)).status).toBe(422);
    for (const body of [
      { Mode: "Complete" },
      { Mode: "Retry", DumpId: "1 OR 1=1" },
      { Mode: "Nope", DumpId: 1 },
    ])
      expect((await post(body)).status).toBeGreaterThanOrEqual(400);
  });

  test("the file is downloaded under its own name", async () => {
    const dump = await upload("grn", grnFile(), "November GRN.xlsx");
    const { url } = (await get(`/${dump.dumpId}/file`)).obj;
    expect(url).toContain(encodeURIComponent("November GRN.xlsx"));
  });

  test("a role given the page can use it", async () => {
    expect((await get("/list", 2)).status).toBe(403);
    db.db.run("INSERT INTO MapRolePage VALUES ('OfficeStaff', 'data.uploads')");
    expect((await get("/list", 2)).status).toBe(200);
  });
});

describe("Label Printing and saved invoices", () => {
  const labels = (path, as = 3) => call(`/Label${path}`, { as });
  const labelPost = (body, as = 3) => call("/Label/upload", { as, body });

  test("a role with only the labels page finds invoice lines by date, without prices", async () => {
    await upload("grn", grnFile());
    const dump = await upload("invoice", workbook(invoiceGrid()));
    const { lines } = (await labels("/invoices?from=2026-10-01&to=2026-10-01"))
      .obj;
    expect(lines.map((l) => l.SkuCode).slice(0, 2)).toEqual(["SKU1", "SKU2"]);
    expect(lines[1]).toMatchObject({
      BillNo: "INV/001",
      PoNumber: "PO-TEST-1",
    });
    expect(lines[0]).not.toHaveProperty("Price");
    const none = (await labels("/invoices?from=2026-11-01")).obj.lines;
    expect(none).toEqual([]);
    expect((await labels("/invoices")).message).toBe("Choose a date range.");
    expect((await get("/list", 3)).status).toBe(403);
    expect(dump.status).toBe("completed");
  });

  test("a bill uploaded again is found once, and a deleted upload not at all", async () => {
    await upload("invoice", workbook(invoiceGrid()));
    const newer = await upload("invoice", workbook(invoiceGrid(), "xls"));
    const range = "/invoices?from=2026-10-01&to=2026-10-31";
    expect((await labels(range)).obj.lines).toHaveLength(3);
    await post({ Mode: "Delete", DumpId: newer.dumpId });
    expect((await labels(range)).obj.lines).toHaveLength(3);
    const first = (await get("/list")).obj.items[0];
    await post({ Mode: "Delete", DumpId: first.dumpId });
    expect((await labels(range)).obj.lines).toEqual([]);
  });

  test("a labels-only user can save an invoice file, and nothing else", async () => {
    const bytes = workbook(invoiceGrid());
    const start = await labelPost({
      Mode: "Initiate",
      TypeKey: "bank",
      FileName: "labels.xlsx",
      Size: bytes.length,
    });
    const id = start.obj.dumpId;
    expect(stored(id).TypeKey).toBe("invoice");
    db.dumpFiles.set(stored(id).FilePath, bytes);
    expect((await labelPost({ Mode: "Complete", DumpId: id })).obj.status).toBe(
      "processing",
    );
    expect((await settled(id)).status).toBe("completed");
    const bank = await begin("bank", bankFile());
    expect(
      (await labelPost({ Mode: "Complete", DumpId: bank.id })).message,
    ).toBe("Upload not found.");
    expect((await labelPost({ Mode: "Retry", DumpId: id })).status).toBe(400);
    expect((await labels(`/upload/${id}`)).obj).toEqual({
      status: "completed",
      error: null,
    });
    expect((await labels(`/upload/${bank.id}`)).message).toBe(
      "Upload not found.",
    );
    expect((await call("/Label/upload", { as: 4, body: {} })).status).toBe(403);
  });

  test("a file the label screen could read but the server refuses shows as not saved", async () => {
    const bytes = workbook(invoiceGrid({ total: [] }));
    const id = (
      await labelPost({
        Mode: "Initiate",
        FileName: "labels.xlsx",
        Size: bytes.length,
      })
    ).obj.dumpId;
    db.dumpFiles.set(stored(id).FilePath, bytes);
    await labelPost({ Mode: "Complete", DumpId: id });
    await settled(id);
    const { status, error } = (await labels(`/upload/${id}`)).obj;
    expect(status).toBe("failed");
    expect(error).toContain("Total");
  });
});

describe("the stored reconciliation", () => {
  const stored = () =>
    db.db.query("SELECT FilesKey FROM TrnReconReport").get()?.FilesKey;

  test("is prepared again by each file it is worked out from", async () => {
    const seen = new Set([stored()]);
    for (const [type, bytes] of [
      ["payout", payoutFile(2)],
      ["return", workbook(returnGrid())],
      ["invoice", workbook(invoiceGrid())],
    ]) {
      await upload(type, bytes);
      expect(seen.has(stored())).toBe(false);
      seen.add(stored());
    }
  });
});

describe("gate passes checked against purchase vouchers", () => {
  const save = (fields, id = 10) =>
    call("/GatePass/invoice", { as: 1, body: { GatePassId: id, ...fields } });
  const status = (id = 10) =>
    db.db
      .query(
        "SELECT InvoiceNo, InvoiceVerified FROM TrnGatePass WHERE GatePassId = ?",
      )
      .get(id);
  const list = async (filter) =>
    (
      await call(`/GatePass/all?page=1&pending=${filter}`, { as: 1 })
    ).obj.items.map((i) => [i.gatePassId, i.invoiceStatus]);
  // PURCHASE_LINES[2]: bill 1820 from TEST SUPPLIER TWO.
  const total = PURCHASE_LINES[2].at(-2) + PURCHASE_LINES[2].at(-1);
  const seen = { InvoiceNo: " 1820 ", Amount: total };

  test("a saved invoice is verified only when its number and amount are in the dump", async () => {
    const result = async (fields, id) =>
      (await save(fields, id)).obj.invoiceStatus;
    expect(await result(seen)).toBe("review");
    await upload("purchase", workbook(purchaseGrid()));
    // The pass was saved first: the upload turns it verified.
    expect(status().InvoiceVerified).toBe(1);
    // The party name does not matter: missing, misspelt or another one.
    expect(await result(seen, 11)).toBe("verified");
    expect(await result({ ...seen, VendorName: "Someone Else" })).toBe(
      "verified",
    );
    // The number alone, even with the right party, is not enough.
    const party = { InvoiceNo: "1820", VendorName: "TEST SUPPLIER TWO" };
    expect(await result(party)).toBe("review");
    expect(await result({ ...party, Amount: total + 1 })).toBe("review");
    // Nor is the amount under another number, or under none.
    expect(await result({ ...seen, InvoiceNo: "9999" })).toBe("review");
    expect(await result({ Amount: total })).toBe("awaiting");
  });

  test("the amount is the whole bill with GST, and may be rounded to the rupee", async () => {
    // P/1 has two lines, 200.60 in all.
    await save({ InvoiceNo: "P/1", Amount: 201 });
    await save({ InvoiceNo: "P/1", Amount: 199 }, 11);
    await upload("purchase", workbook(purchaseGrid()));
    expect(status().InvoiceVerified).toBe(1);
    expect(status(11).InvoiceVerified).toBe(0);
  });

  test("the list tells awaiting, review and verified apart, and deleting the upload undoes it", async () => {
    const dump = await upload("purchase", workbook(purchaseGrid()));
    await save(seen);
    await save({ InvoiceNo: "nope", VendorName: "x" }, 11);
    expect(await list("verified")).toEqual([[10, "verified"]]);
    expect(await list("review")).toEqual([[11, "review"]]);
    await post({ Mode: "Delete", DumpId: dump.dumpId });
    expect(status().InvoiceVerified).toBe(0);
    expect(await list("review")).toHaveLength(2);
  });

  test("search offers the vouchers that fit a number or a party name, best first", async () => {
    await upload("purchase", workbook(purchaseGrid()));
    const find = (fields, as = 1) =>
      call("/GatePass/purchases", { as, method: "POST", body: fields });
    const both = (await find({ InvoiceNo: "1820", VendorName: "supplier" })).obj
      .items;
    expect(both.map((v) => [v.billNo, v.supplier])).toEqual([
      ["1820", "TEST SUPPLIER TWO"],
      ["P/1", "TEST SUPPLIER ONE"],
    ]);
    expect(both[1]).toMatchObject({
      date: "2026-11-02",
      total: 200.6,
      itemCount: 2,
    });
    expect((await find({ InvoiceNo: "9999" })).obj.items).toEqual([]);
    expect((await find({})).status).toBe(422);
    // A guard's role has no office pages.
    expect((await find({ InvoiceNo: "1820" }, 4)).status).toBe(403);
  });
});

describe("receipt vouchers: the three bank columns are filled when viewed", () => {
  const rows = async (id) => (await get(`/${id}/rows`)).obj.items;
  const filled = (items) => items.map((r) => [r.PaidInBank, r.UtrNo, r.Diff]);
  const paid = (bill, amount, utr) =>
    payoutRow({
      "Invoice Number": `20261001-1000000-${bill}`,
      "Payment Amount": amount,
      "Utr Number": utr,
      "Check Number": bill,
    });

  test("each line is blank until the payment report and bank statement have it", async () => {
    const dump = await upload("receipt", workbook(receiptGrid()));
    expect(dump).toMatchObject({ status: "completed", rowCount: 3 });
    expect(filled(await rows(dump.dumpId))).toEqual([
      [null, null, null],
      [null, null, null],
      [null, null, null],
    ]);

    await upload("bank", bankFile(), "statement.xls");
    await upload(
      "payout",
      workbook([
        PAYOUT_HEADERS,
        paid("VIJ/1/2026-27", 4000.4, "UTR0001"),
        // Another amount for this bill is not this receipt.
        paid("VIJ/2/2026-27", 55, "UTR0002"),
      ]),
    );
    expect(filled(await rows(dump.dumpId))).toEqual([
      [4000.4, "UTR0001", -0.4],
      [null, null, null],
      [5000.25, "0000000000000042", 0],
    ]);
    // The same figures for the download, and in the search across uploads.
    const sheet = (await get(`/${dump.dumpId}/filled`)).obj;
    expect(filled(sheet.rows)).toEqual(filled(await rows(dump.dumpId)));
    // The download writes each line back to its own row of the file.
    expect(sheet.rows.every((row) => row.ExcelRow > 1)).toBe(true);
    // On screen too, the three columns come after all of the file's own.
    const view = (await get(`/${dump.dumpId}/rows`)).obj.columns;
    expect(view.slice(-4).map((column) => column.name)).toEqual([
      "Narration",
      "PaidInBank",
      "UtrNo",
      "Diff",
    ]);
    expect(sheet.columns.map((c) => c.heading)).toEqual(RECEIPT_HEADERS);
    expect((await get("/records?type=receipt")).obj.items).toHaveLength(3);
  });

  test("one bank deposit is not given to two vouchers", async () => {
    await upload("bank", bankFile(), "statement.xls");
    const bankLine = (no) => [
      serial(2026, 10, 3),
      no,
      "",
      "HDFC Bank A/C TEST",
      5000.25,
      0,
    ];
    const dump = await upload(
      "receipt",
      workbook(receiptGrid([bankLine("RECP/1"), bankLine("RECP/2")])),
    );
    expect(filled(await rows(dump.dumpId))).toEqual([
      [5000.25, "0000000000000042", 0],
      [null, null, null],
    ]);
  });

  const voucher = (credit) => [
    [serial(2026, 10, 3), "RECP/1", "VIJ/1/2026-27", "FLIPKART", 0, credit],
    ["", "", "", "HDFC Bank A/C TEST", credit, 0],
  ];
  const receipt = async (lines) =>
    (await upload("receipt", workbook(receiptGrid(lines)))).dumpId;

  test("of two equal payments the one with the bank's reference is taken, else neither", async () => {
    await upload("bank", bankFile(), "statement.xls");
    const payments = (...utrs) =>
      workbook([
        PAYOUT_HEADERS,
        ...utrs
          .map((utr) => ({ utr, row: paid("VIJ/1/2026-27", 5000.25, utr) }))
          .map(({ utr, row }) => {
            row[PAYOUT_HEADERS.indexOf("Check Number")] = utr;
            return row;
          }),
      ]);
    // Two lines, so the deposit alone says nothing about either.
    const id = await receipt([
      [serial(2026, 10, 3), "RECP/1", "VIJ/1/2026-27", "FLIPKART", 0, 5000.25],
      ["", "", "", "SUSPENSE", 0, 10],
      ["", "", "", "HDFC Bank A/C TEST", 5000.25, 0],
      ["", "", "", "FLIPKART EXPENSES", 10, 0],
    ]);
    await upload("payout", payments("UTR11111111", "UTR22222222"));
    expect(filled(await rows(id))[0]).toEqual([null, null, null]);
    await upload("payout", payments("XX00000042"));
    expect(filled(await rows(id))[0]).toEqual([5000.25, "XX00000042", 0]);
  });

  test("a voucher's only line gets the deposit when the payment report has no such bill", async () => {
    await upload("bank", bankFile(), "statement.xls");
    const id = await receipt(voucher(5000));
    // The bank line is 5000 in the books; no deposit of that, so both stay blank.
    expect(filled(await rows(id))[0]).toEqual([null, null, null]);
    const other = await receipt([
      [serial(2026, 10, 3), "RECP/2", "", "SAFA TEST", 0, 5000],
      ["", "", "", "HDFC Bank A/C TEST", 5000.25, 0],
    ]);
    expect(filled(await rows(other))[0]).toEqual([
      5000.25,
      "0000000000000042",
      -0.25,
    ]);
  });

  test("a file without the three columns is accepted, and only receipts are filled", async () => {
    const dump = await upload(
      "receipt",
      workbook(receiptGrid(undefined, RECEIPT_HEADERS.slice(0, 7))),
    );
    expect(dump.status).toBe("completed");
    const bank = await upload("bank", bankFile(), "statement.xls");
    expect((await get(`/${bank.dumpId}/filled`)).code).not.toBe(200);
  });
});

describe("the clean tables the reconciliation reads", () => {
  const all = (table) => db.db.query(`SELECT * FROM ${table}`).all();
  /** Each clean table with the dump table it is filled from. */
  const pairs = [
    ["TrnNormGoodsReceipt", "TrnDumpGrnRow"],
    ["TrnNormPayment", "TrnDumpPayoutRow"],
    ["TrnNormReturn", "TrnDumpReturnRow"],
  ];
  const inStep = () => {
    for (const [clean, dump] of pairs)
      expect(
        all(clean)
          .map((r) => r.RowId)
          .sort((a, b) => a - b),
      ).toEqual(
        db.db
          .query(
            `SELECT RowId FROM ${dump} WHERE IsActive = 1 AND DumpId IN
            (SELECT DumpId FROM TrnDump WHERE IsActive = 1 AND Status = 'completed')
            ORDER BY RowId`,
          )
          .all()
          .map((r) => r.RowId),
      );
  };

  test("hold one row per current row, through a replacement and a delete", async () => {
    await upload("grn", grnFile(grnRow()));
    expect(all("TrnNormGoodsReceipt")).toMatchObject([
      { Source: "grn", Party: "Flipkart", ReceiptNo: "IRNTEST000000001" },
    ]);
    const later = await upload(
      "grn",
      grnFile(grnRow({ "IRN Status": "Rejected" })),
    );
    expect(all("TrnNormGoodsReceipt")).toMatchObject([
      { DumpId: later.dumpId, ReceiptStatus: "Rejected" },
    ]);
    inStep();
    await post({ Mode: "Delete", DumpId: later.dumpId });
    expect(all("TrnNormGoodsReceipt")).toMatchObject([
      { ReceiptStatus: "Completed" },
    ]);
    inStep();
  });

  test("hold invoices as one row each, without the returns", async () => {
    const dump = await upload("invoice", workbook(invoiceGrid()));
    await upload("return", workbook(returnGrid()));
    await upload("payout", payoutFile(3));
    await upload("bank", bankFile(), "statement.xls");
    const bills = db.db
      .query("SELECT DISTINCT BillNo FROM TrnDumpInvoiceRow ORDER BY BillNo")
      .all();
    expect(
      all("TrnNormInvoice")
        .map((r) => r.BillNo)
        .sort(),
    ).toEqual(bills.map((r) => r.BillNo));
    expect(all("TrnNormBankCredit").every((r) => r.Deposit > 0)).toBe(true);
    expect(all("TrnNormBankCredit").length).toBeGreaterThan(0);
    inStep();
    await post({ Mode: "Delete", DumpId: dump.dumpId });
    expect(all("TrnNormInvoice")).toEqual([]);
  });
});
