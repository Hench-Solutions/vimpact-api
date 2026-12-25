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
const action = (body, as = GUARD) => call("/GatePass", { as, body });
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
  const auth = (body) => call("/Auth", { body });
  const user = (body, as = 1) => call("/User", { as, body });
  const pinHash = () =>
    db.db.query("SELECT PinHash FROM MstUser WHERE UserId = 4").get().PinHash;
  const reset = (Pin, as = 1) => user({ Mode: "ResetPin", UserId: 4, Pin }, as);
  const verify = (Pin, Mobile = "9000000004") =>
    auth({ Mode: "VerifyPin", Mobile, Pin });
  const update = (Mobile, extra) =>
    user({
      Mode: "Update",
      UserId: 4,
      Name: "guard A",
      Mobile,
      Role: "Guard",
      ...extra,
    });

  test("mobile and PIN must be digits", async () => {
    expect(
      (await auth({ Mode: "ValidateMobile", Mobile: "abcdefghij" })).status,
    ).toBe(400);
    expect((await verify("12 4")).status).toBe(400);
  });

  test("only the office sets a PIN", async () => {
    for (const Mode of ["ValidateMobile", "SetPin", "VerifyPin"]) {
      const res = await auth({ Mode, Mobile: "9000000004", Pin: "1234" });
      expect(res.status).not.toBe(200);
      expect(res.message).toContain("Ask the office");
    }
    expect(pinHash()).toBeNull();
  });

  test("an Admin sets a guard's PIN, and the guard signs in with it", async () => {
    expect((await reset("1234", 2)).status).toBe(403);
    expect((await reset("12")).status).toBe(400);
    expect((await reset("1234")).status).toBe(200);
    expect((await verify("1234")).obj.token).toBeTruthy();
    expect((await verify("4321")).status).toBe(401);
  });

  test("a new mobile needs a new PIN", async () => {
    await reset("1234");
    expect((await update("9000000004")).status).toBe(200);
    expect((await verify("1234")).status).toBe(200);
    expect((await update("9000000099")).status).toBe(400);
    expect((await update("9000000099", { Pin: "5678" })).status).toBe(200);
    expect((await verify("5678", "9000000099")).status).toBe(200);
  });

  test("a new guard cannot be added without a PIN", async () => {
    const add = (Pin) =>
      user({
        Mode: "Add",
        Name: "g",
        Mobile: "9000000070",
        Role: "Guard",
        Pin,
      });
    expect((await add()).status).toBe(400);
    expect((await add("2468")).status).toBe(200);
    expect((await verify("2468", "9000000070")).status).toBe(200);
  });

  test("ResetPin only applies to guards", async () => {
    for (const UserId of [1, 999, "x"]) {
      expect(
        (await user({ Mode: "ResetPin", UserId, Pin: "1234" })).status,
      ).toBe(422);
    }
  });
});

test("a failed delete keeps the photos", async () => {
  db.failOn(/UPDATE (dbo\.)?TrnGatePassPhoto/);
  const res = await action({ Mode: "Delete", GatePassId: 10 });
  expect(res.status).toBe(500);
  expect(db.deletedFiles).toEqual([]);
});
