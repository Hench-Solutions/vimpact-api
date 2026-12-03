import { beforeEach, describe, expect, test } from "bun:test";
import jwt from "jsonwebtoken";

import * as db from "./fakeDb.js";
import { call, tokenFor } from "./fakeDb.js";

const { hashPassword } = await import("../src/utils/crypto.js");
beforeEach(() => {
  db.reset();
  db.db.run("UPDATE MstUser SET PasswordHash = ? WHERE UserId = 1", [
    hashPassword("admin", "pw"),
  ]);
});

const ADMIN = [1];
const OFFICE = [1, 2];
const GUARD = [4];
// No sample role has been given the upload page, so only Admin has it.
const OFFICE_WITH_UPLOADS = [1];
const ENDPOINTS = [
  ["user list", "/v1/User/list", undefined, ADMIN],
  ["user add", "/v1/User", { Mode: "Add", Role: "Admin" }, ADMIN],
  ["user update", "/v1/User", { mode: "Update" }, ADMIN],
  ["user set active", "/v1/User", { Mode: "SetActive" }, ADMIN],
  ["user unknown mode", "/v1/User", { Mode: "Other" }, ADMIN],
  ["role pages", "/v1/Role/pages", undefined, ADMIN],
  ["role list", "/v1/Role/list", undefined, ADMIN],
  ["role save", "/v1/Role", { Mode: "Other" }, ADMIN],
  ["my access", "/v1/Me", undefined, [1, 2, 3]],
  ["all gate passes", "/v1/GatePass/all", undefined, OFFICE],
  ["ocr", "/v1/GatePass/ocr", { GatePassId: 10 }, OFFICE],
  ["invoice", "/v1/GatePass/invoice", { GatePassId: 10 }, OFFICE],
  ["photo file", "/gatepass/010101010/1.jpg", undefined, OFFICE],
  ["pass photos", "/v1/GatePass/10/photos", undefined, [1, 2, 4]],
  ["upload types", "/v1/Dump/types", undefined, OFFICE_WITH_UPLOADS],
  ["upload list", "/v1/Dump/list", undefined, OFFICE_WITH_UPLOADS],
  ["upload detail", "/v1/Dump/1", undefined, OFFICE_WITH_UPLOADS],
  ["upload rows", "/v1/Dump/1/rows", undefined, OFFICE_WITH_UPLOADS],
  ["upload file", "/v1/Dump/1/file", undefined, OFFICE_WITH_UPLOADS],
  ["upload actions", "/v1/Dump", { Mode: "Other" }, OFFICE_WITH_UPLOADS],
  ["guard history", "/v1/GatePass/list", undefined, GUARD],
  ["guard actions", "/v1/GatePass", { Mode: "none" }, GUARD],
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
      expect((await call("/v1/User/list", options)).status).toBe(401);
    }
  });
});

describe("office login", () => {
  test("returns a token that opens office endpoints", async () => {
    const login = await call("/v1/User", {
      body: { Mode: "Login", Username: "admin", Password: "pw" },
    });
    expect(login.status).toBe(200);
    const { token } = login.json.responseObj;
    expect((await call("/v1/GatePass/all", { token })).status).not.toBe(401);
    expect((await call("/v1/GatePass/list", { token })).status).toBe(403);
  });
});

describe("ownership", () => {
  test("a guard cannot view another guard's photos", async () => {
    expect((await call("/v1/GatePass/11/photos", { as: 4 })).status).toBe(403);
  });

  test("a guard cannot delete another guard's photo via own pass", async () => {
    const res = await call("/v1/GatePass", {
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
    const res = await call("/v1/GatePass", {
      as: 4,
      body: { Mode: "DeletePhoto", GatePassId: 10, PhotoId: 100 },
    });
    expect(res.status).toBe(200);
    expect(db.deletedFiles).toEqual(["/gatepass/x/100.jpg"]);
  });

  const stillUploading = () =>
    db.db.run(
      "UPDATE TrnGatePass SET Status = 'uploading', IsActive = 0 WHERE GatePassId = 10",
    );

  const complete = (Photos) =>
    call("/v1/GatePass", {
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
