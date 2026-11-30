import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call, setLatency } from "./fakeDb.js";

beforeEach(() => db.reset());

const ADMIN = 1;
// Made up on every run, so no password is ever written in the file.
const FIRST = randomUUID();
const CHANGED = randomUUID();
const user = (body) => call("/v1/User", { as: ADMIN, body });
const login = (Username, Password) =>
  call("/v1/User", { body: { Mode: "Login", Username, Password } });
const DETAILS = { Name: "Omi", Mobile: "9000000060", Role: "OfficeStaff" };
const add = async (Username = "omi") =>
  (await user({ Mode: "Add", ...DETAILS, Username, Password: FIRST })).obj
    .userId;
const update = (UserId, extra) =>
  user({ Mode: "Update", UserId, ...DETAILS, ...extra });

describe("changing a username", () => {
  test("is refused without a new password, and the old login keeps working", async () => {
    const id = await add();
    for (const Username of ["omi2", "OMI"]) {
      const res = await update(id, { Username });
      expect(res.status).not.toBe(200);
      expect(res.message).toContain("new password");
    }
    expect((await login("omi", FIRST)).status).toBe(200);
  });

  test("works with a new password", async () => {
    const id = await add();
    expect(
      (await update(id, { Username: "omi2", Password: CHANGED })).status,
    ).toBe(200);
    expect((await login("omi2", CHANGED)).status).toBe(200);
  });

  test("is not needed to edit other details", async () => {
    const id = await add();
    expect(
      (await update(id, { Username: " omi ", Designation: "Lead" })).status,
    ).toBe(200);
    expect((await login("omi", FIRST)).status).toBe(200);
  });

  test("spaces around a username do not break the login", async () => {
    await add("  spaced  ");
    expect((await login("spaced", FIRST)).status).toBe(200);
  });
});

describe("invoice text limits", () => {
  const invoice = (fields) =>
    call("/v1/GatePass/invoice", {
      as: ADMIN,
      body: { GatePassId: 10, ...fields },
    });
  const stored = () =>
    db.db
      .query(
        "SELECT InvoiceNo, VendorName FROM TrnGatePass WHERE GatePassId = 10",
      )
      .get();

  test("text that fits the columns is saved", async () => {
    const fields = { InvoiceNo: "N".repeat(50), VendorName: "V".repeat(150) };
    expect((await invoice(fields)).status).toBe(200);
    expect(stored()).toEqual(fields);
  });

  for (const [field, max, label] of [
    ["VendorName", 150, "Vendor name"],
    ["InvoiceNo", 50, "Invoice number"],
  ]) {
    test(`too long: ${label.toLowerCase()} gets a clear message`, async () => {
      const res = await invoice({ [field]: "x".repeat(max + 1) });
      expect(res.status).not.toBe(200);
      expect(res.message).toBe(`${label} can be at most ${max} characters.`);
      expect(db.writes).toEqual([]);
    });
  }
});

describe("saving the same role name at once", () => {
  beforeEach(() => setLatency(3));
  const save = (body) => call("/v1/Role", { as: ADMIN, body });
  const named = async (name) =>
    (await call("/v1/Role/list", { as: ADMIN })).obj.filter(
      (r) => r.name === name,
    );
  const expectOneWinner = (results) => {
    expect(results.filter((r) => r.status === 200).length).toBe(1);
    for (const r of results.filter((r) => r.status !== 200))
      expect(r.message).toBe("A role with this name already exists.");
  };

  test("creates one role and tells the others why", async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        save({ Mode: "Add", Name: "Twin", PageKeys: ["dashboard"] }),
      ),
    );
    expectOneWinner(results);
    expect(await named("Twin")).toHaveLength(1);
  });

  test("renaming two roles to one name lets only one through", async () => {
    const keys = [];
    for (const Name of ["Left", "Right"])
      keys.push((await save({ Mode: "Add", Name, PageKeys: [] })).obj.key);
    const results = await Promise.all(
      keys.map((RoleKey) =>
        save({ Mode: "Update", RoleKey, Name: "Same", PageKeys: [] }),
      ),
    );
    expectOneWinner(results);
    expect(await named("Same")).toHaveLength(1);
  });
});
