import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

beforeEach(() => db.reset());

const GUARD = 4;
const OTHER_GUARD = 5;
const pass = (id) =>
  db.db.query("SELECT * FROM TrnGatePass WHERE GatePassId = ?").get(id);
const photos = (id) =>
  db.db.query("SELECT * FROM TrnGatePassPhoto WHERE GatePassId = ?").all(id);
const passCount = () =>
  db.db.query("SELECT COUNT(*) AS n FROM TrnGatePass").get().n;
const action = (body, as = GUARD) => call("/v1/GatePass", { as, body });
const initiate = (extra = {}, as = GUARD) =>
  action({ Mode: "InitiateUpload", PhotoCount: 2, ...extra }, as);
const complete = (id, Photos, as = GUARD) =>
  action({ Mode: "CompleteUpload", GatePassId: id, Photos }, as);
const upload = (urls) =>
  urls.forEach((u) => db.storedFiles.add(u.relativePath));

describe("a gate pass is never saved without its photos", () => {
  test("starting an upload leaves the pass hidden", async () => {
    const { obj } = await initiate();
    expect(pass(obj.gatePassId)).toMatchObject({
      IsActive: 0,
      Status: "uploading",
    });
  });

  test("completing with no photos is refused", async () => {
    const { obj } = await initiate();
    for (const nothing of [[], undefined, [{}], ""]) {
      expect((await complete(obj.gatePassId, nothing)).status).toBe(422);
    }
    expect(pass(obj.gatePassId).IsActive).toBe(0);
  });

  test("completing is refused unless every file really reached storage", async () => {
    const { obj } = await initiate();
    db.storedFiles.add(obj.uploadUrls[0].relativePath);
    const res = await complete(obj.gatePassId, obj.uploadUrls);
    expect(res.status).toBe(422);
    expect(pass(obj.gatePassId).IsActive).toBe(0);
    expect(photos(obj.gatePassId)).toEqual([]);
  });

  test("the pass appears once its files are uploaded, and only once", async () => {
    const { obj } = await initiate();
    upload(obj.uploadUrls);
    expect((await complete(obj.gatePassId, obj.uploadUrls)).status).toBe(200);
    expect((await complete(obj.gatePassId, obj.uploadUrls)).status).toBe(200);
    expect(pass(obj.gatePassId)).toMatchObject({
      IsActive: 1,
      Status: "queued",
    });
    expect(photos(obj.gatePassId).length).toBe(2);
  });

  test("a deleted pass cannot be brought back", async () => {
    db.db.run(
      "UPDATE TrnGatePass SET IsActive = 0, Status = 'queued' WHERE GatePassId = 10",
    );
    const res = await complete(10, ["/gatepass/010101010/1.jpg"]);
    expect(res.status).toBe(422);
    expect(pass(10).IsActive).toBe(0);
  });

  const form = (count, size = 10) => {
    const f = new FormData();
    f.append("Mode", "Add");
    for (let i = 0; i < count; i++)
      f.append("Photos", new Blob([new Uint8Array(size)]), `page-${i}.jpg`);
    return f;
  };

  test("direct submit needs at least one non-empty photo", async () => {
    const before = passCount();
    for (const body of [form(0), form(1, 0)]) {
      const res = await call("/v1/GatePass", { as: GUARD, form: body });
      expect(res.status).toBe(422);
    }
    expect(passCount()).toBe(before);
  });

  test("direct submit stays hidden if storage fails", async () => {
    db.setStorageDown(true);
    const res = await call("/v1/GatePass", { as: GUARD, form: form(1) });
    expect(res.status).toBe(500);
    expect(
      db.db
        .query("SELECT COUNT(*) AS n FROM TrnGatePass WHERE IsActive = 1")
        .get().n,
    ).toBe(2);
  });

  test("direct submit saves the pass with its photos", async () => {
    const res = await call("/v1/GatePass", { as: GUARD, form: form(2) });
    expect(res.status).toBe(200);
    expect(pass(res.obj.gatePassId).IsActive).toBe(1);
    expect(photos(res.obj.gatePassId).length).toBe(2);
  });
});

describe("deleting photos", () => {
  const remove = (PhotoId) =>
    action({ Mode: "DeletePhoto", GatePassId: 10, PhotoId });
  const active = () => photos(10).filter((p) => p.IsActive).length;

  test("the last photo cannot be deleted", async () => {
    const res = await remove(100);
    expect(res.status).toBe(422);
    expect(res.message).toContain("at least one photo");
    expect(active()).toBe(1);
    expect(db.deletedFiles).toEqual([]);
    expect(pass(10).EditUsed).toBeFalsy();
  });
});

describe("retrying an upload", () => {
  test("reuses the same pass instead of creating another", async () => {
    const first = (await initiate()).obj;
    const count = passCount();
    const again = (await initiate({ GatePassId: first.gatePassId })).obj;
    expect(again.gatePassNo).toBe(first.gatePassNo);
    expect(passCount()).toBe(count);
  });

  test("reports a pass that already saved, so nothing is uploaded twice", async () => {
    const first = (await initiate()).obj;
    upload(first.uploadUrls);
    await complete(first.gatePassId, first.uploadUrls);
    const count = passCount();
    const again = (await initiate({ GatePassId: first.gatePassId })).obj;
    expect(again).toMatchObject({
      alreadySubmitted: true,
      gatePassNo: first.gatePassNo,
    });
    expect(passCount()).toBe(count);
  });

  test("never takes over another guard's pass", async () => {
    const first = (await initiate()).obj;
    const other = (
      await initiate({ GatePassId: first.gatePassId }, OTHER_GUARD)
    ).obj;
    expect(other.gatePassId).not.toBe(first.gatePassId);
  });
});

describe("guard PIN", () => {
  const auth = (body) => call("/v1/Auth", { body });
  const user = (body, as = 1) => call("/v1/User", { as, body });
  const pinHash = () =>
    db.db.query("SELECT PinHash FROM MstUser WHERE UserId = 4").get().PinHash;
  const setPin = (Mobile = "9000000004") =>
    auth({ Mode: "SetPin", Mobile, Pin: "1234" });
  const update = (Mobile) =>
    user({ Mode: "Update", UserId: 4, Name: "guard A", Mobile, Role: "Guard" });

  test("mobile and PIN must be digits", async () => {
    expect(
      (await auth({ Mode: "ValidateMobile", Mobile: "abcdefghij" })).status,
    ).toBe(400);
    expect(
      (await auth({ Mode: "SetPin", Mobile: "9000000004", Pin: "abcd" }))
        .status,
    ).toBe(400);
    expect(
      (await auth({ Mode: "VerifyPin", Mobile: "9000000004", Pin: "12 4" }))
        .status,
    ).toBe(400);
  });

  test("changing the mobile clears the PIN so the guard can set a new one", async () => {
    await setPin();
    await update("9000000004");
    expect(pinHash()).not.toBeNull();
    await update("9000000099");
    expect(pinHash()).toBeNull();
    expect((await setPin("9000000099")).status).toBe(200);
  });

  test("an Admin can reset a guard's PIN", async () => {
    await setPin();
    expect((await user({ Mode: "ResetPin", UserId: 4 }, 2)).status).toBe(403);
    expect((await user({ Mode: "ResetPin", UserId: 4 })).status).toBe(200);
    expect(pinHash()).toBeNull();
  });

  test("ResetPin only applies to guards", async () => {
    for (const UserId of [1, 999, "x"]) {
      expect((await user({ Mode: "ResetPin", UserId })).status).toBe(422);
    }
  });
});
