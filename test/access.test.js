import { beforeEach, describe, expect, test } from "bun:test";
import jwt from "jsonwebtoken";

import * as db from "./fakeDb.js";
import { call, tokenFor } from "./fakeDb.js";

const { hashSecret } = await import("../src/utils/crypto.js");
beforeEach(async () => {
  db.reset();
  db.db.run("UPDATE MstUser SET PasswordHash = ? WHERE UserId = 1", [
    await hashSecret("admin", "pw"),
  ]);
});

const ADMIN = [1];
const OFFICE = [1, 2];
const GUARD = [4];
// No sample role has been given the upload page, so only Admin has it.
const OFFICE_WITH_UPLOADS = [1];
const ENDPOINTS = [
  ["user list", "/User/list", undefined, ADMIN],
  ["user add", "/User", { Mode: "Add", Role: "Admin" }, ADMIN],
  ["user update", "/User", { mode: "Update" }, ADMIN],
  ["user set active", "/User", { Mode: "SetActive" }, ADMIN],
  ["user unknown mode", "/User", { Mode: "Other" }, ADMIN],
  ["role pages", "/Role/pages", undefined, ADMIN],
  ["role list", "/Role/list", undefined, ADMIN],
  ["role save", "/Role", { Mode: "Other" }, ADMIN],
  ["my access", "/Me", undefined, [1, 2, 3]],
  ["all gate passes", "/GatePass/all", undefined, OFFICE],
  ["ocr", "/GatePass/ocr", { GatePassId: 10 }, OFFICE],
  ["invoice", "/GatePass/invoice", { GatePassId: 10 }, OFFICE],
  ["delete", "/GatePass/delete", { GatePassId: 10 }, OFFICE],
  ["photo file", "/gatepass/010101010/1.jpg", undefined, OFFICE],
  ["pass photos", "/GatePass/10/photos", undefined, [1, 2, 4]],
  ["upload types", "/Dump/types", undefined, OFFICE_WITH_UPLOADS],
  ["upload list", "/Dump/list", undefined, OFFICE_WITH_UPLOADS],
  ["upload detail", "/Dump/1", undefined, OFFICE_WITH_UPLOADS],
  ["upload rows", "/Dump/1/rows", undefined, OFFICE_WITH_UPLOADS],
  ["upload file", "/Dump/1/file", undefined, OFFICE_WITH_UPLOADS],
  ["upload actions", "/Dump", { Mode: "Other" }, OFFICE_WITH_UPLOADS],
  ["stock masters", "/Stock/masters", undefined, ADMIN],
  ["stock masters save", "/Stock/masters", { Mode: "AddGroup" }, ADMIN],
  ["stock entry options", "/Stock/entry/options", undefined, OFFICE],
  ["stock entry submit", "/Stock/entry", { CountDate: "2026-12-28" }, OFFICE],
  ["stock view dates", "/Stock/view/dates", undefined, OFFICE],
  ["stock view", "/Stock/view", undefined, OFFICE],
  ["stock void", "/Stock/view/void", { CountId: 1, Reason: "x" }, OFFICE],
  ["purchase vouchers", "/Report/purchases", undefined, ADMIN],
  ["voucher items", "/Report/purchases/items", undefined, ADMIN],
  ["missed gate passes", "/Report/missed-gate-passes", undefined, OFFICE],
  ["receipt report", "/Report/receipts", undefined, ADMIN],
  ["guard history", "/GatePass/list", undefined, GUARD],
  ["guard actions", "/GatePass", { Mode: "none" }, GUARD],
];

describe("every protected endpoint", () => {
  for (const [name, path, body, allowed] of ENDPOINTS) {
    test(name, async () => {
      expect((await call(path, { body })).status).toBe(401);
      expect(db.writes).toEqual([]);
      for (const id of [1, 2, 3, 4]) {
        const { status } = await call(path, { as: id, body });
        if (allowed.includes(id)) expect([401, 403]).not.toContain(status);
        else expect(status).toBe(403);
      }
    });
  }

  test("deactivated, unknown, expired and forged tokens get 401", async () => {
    for (const options of [
      { as: 6 },
      { as: 999 },
      { token: tokenFor(1, { expiresIn: -5 }) },
      { token: jwt.sign({ sub: "1" }, "some-other-secret") },
    ]) {
      expect((await call("/User/list", options)).status).toBe(401);
    }
  });
});

describe("office login", () => {
  test("returns a token that opens office endpoints", async () => {
    const login = await call("/User", {
      body: { Mode: "Login", Username: "admin", Password: "pw" },
    });
    expect(login.status).toBe(200);
    const { token } = login.json.responseObj;
    expect((await call("/GatePass/all", { token })).status).not.toBe(401);
    expect((await call("/GatePass/list", { token })).status).toBe(403);
  });
});

describe("ownership", () => {
  test("a guard cannot view another guard's photos", async () => {
    expect((await call("/GatePass/11/photos", { as: 4 })).status).toBe(403);
  });

  test("a guard cannot delete another guard's photo via own pass", async () => {
    const res = await call("/GatePass", {
      as: 4,
      body: { Mode: "DeletePhoto", GatePassId: 10, PhotoId: 101 },
    });
    expect(res.status).toBe(422);
    expect(db.deletedFiles).toEqual([]);
  });

  test("a guard can delete their own photo", async () => {
    db.db.run(
      "INSERT INTO TrnGatePassPhoto (PhotoId, GatePassId, FilePath) VALUES (102, 10, '/gatepass/x/102.jpg')",
    );
    const res = await call("/GatePass", {
      as: 4,
      body: { Mode: "DeletePhoto", GatePassId: 10, PhotoId: 100 },
    });
    expect(res.status).toBe(200);
    expect(db.deletedFiles).toEqual(["/gatepass/x/100.jpg"]);
  });

  describe("the office deleting a pass", () => {
    const remove = (as, body) => call("/GatePass/delete", { as, body });
    const pass = () =>
      db.db.query("SELECT * FROM TrnGatePass WHERE GatePassId = 10").get();
    const photo = () =>
      db.db
        .query("SELECT IsActive FROM TrnGatePassPhoto WHERE PhotoId = 100")
        .get();

    test("hides it with who and why, and keeps the record and its photos", async () => {
      const res = await remove(1, { GatePassId: 10, Reason: "  Duplicate  " });
      expect(res.status).toBe(200);
      expect(pass()).toMatchObject({
        IsActive: 0,
        DeleteReason: "Duplicate",
        DeletedBy: 1,
        DeletedAt: expect.any(String),
      });
      expect(photo().IsActive).toBe(1);
      expect(db.deletedFiles).toEqual([]);
      expect((await call("/GatePass/10", { as: 1 })).message).toBe(
        "Gate pass not found.",
      );
      // A second try does not replace the first reason.
      expect((await remove(1, { GatePassId: 10, Reason: "x" })).status).toBe(
        422,
      );
      expect(pass().DeleteReason).toBe("Duplicate");
    });

    test("the guard cannot then remove its photos, nor the office its invoice", async () => {
      await remove(1, { GatePassId: 10, Reason: "Duplicate" });
      const asGuard = (body) =>
        call("/GatePass", { as: 4, body: { GatePassId: 10, ...body } });
      expect((await asGuard({ Mode: "Delete" })).status).toBe(200);
      const one = await asGuard({ Mode: "DeletePhoto", PhotoId: 100 });
      expect(one.message).toBe("This gate pass was deleted.");
      expect(photo().IsActive).toBe(1);
      expect(db.deletedFiles).toEqual([]);
      const invoice = { GatePassId: 10, InvoiceNo: "1" };
      expect(
        (await call("/GatePass/invoice", { as: 1, body: invoice })).message,
      ).toBe("Gate pass not found.");
    });

    test("needs a reason that fits, a real pass and the Gate Pass page", async () => {
      for (const Reason of [undefined, "   ", 5, "x".repeat(301)])
        expect((await remove(1, { GatePassId: 10, Reason })).status).toBe(422);
      expect((await remove(1, { Reason: "x" })).status).toBe(400);
      expect((await remove(1, { GatePassId: 999, Reason: "x" })).status).toBe(
        422,
      );
      for (const as of [3, 4])
        expect((await remove(as, { GatePassId: 10, Reason: "x" })).status).toBe(
          403,
        );
      expect(pass().IsActive).toBe(1);
    });
  });

  const stillUploading = () =>
    db.db.run(
      "UPDATE TrnGatePass SET Status = 'uploading', IsActive = 0 WHERE GatePassId = 10",
    );

  const complete = (Photos) =>
    call("/GatePass", {
      as: 4,
      body: { Mode: "CompleteUpload", GatePassId: 10, Photos },
    });

  test("CompleteUpload only accepts paths inside the same pass", async () => {
    stillUploading();
    for (const bad of [
      "/gatepass/010101011/1.jpg",
      "http://127.0.0.1/secret",
      "/gatepass/010101010/../010101011/1.jpg",
      "/gatepass/010101010/sub/1.jpg",
    ]) {
      const res = await complete(["/gatepass/010101010/1.jpg", bad]);
      expect(res.status).toBe(422);
    }
    expect(db.writes).toEqual([]);
  });

  test("CompleteUpload accepts the paths the API issued", async () => {
    stillUploading();
    const paths = [1, 2].map((n) => `/gatepass/010101010/${n}.jpg`);
    paths.forEach((path) => db.storedFiles.add(path));
    const res = await complete(paths.map((relativePath) => ({ relativePath })));
    expect(res.status).toBe(200);
    expect(
      db.db
        .query(
          "SELECT FilePath FROM TrnGatePassPhoto WHERE GatePassId = 10 AND FilePath LIKE '/gatepass/010101010/%'",
        )
        .all().length,
    ).toBe(2);
  });
});
