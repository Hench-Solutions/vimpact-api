import { createHash, randomUUID } from "node:crypto";

import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

beforeEach(() => db.reset());

const PASSWORD = randomUUID();
const NEW_PASSWORD = randomUUID();
const oldHash = (text) =>
  createHash("sha256").update(text).digest("hex").toUpperCase();
const save = (column, value) =>
  db.db.run(`UPDATE MstUser SET ${column} = ? WHERE UserId = 2`, [value]);
const stored = () =>
  db.db.query("SELECT * FROM MstUser WHERE UserId = 2").get();
const login = (Password, Username = "office") =>
  call("/User", { body: { Mode: "Login", Username, Password } });

beforeEach(() => save("PasswordHash", oldHash(`office:${PASSWORD}`)));

describe("office sign-in", () => {
  test("capitals and spaces in the username do not matter", async () => {
    expect((await login(PASSWORD, " OFFICE ")).status).toBe(200);
  });

  test("an old hash is replaced by a slow one at sign-in", async () => {
    expect((await login(PASSWORD)).status).toBe(200);
    expect(stored().PasswordHash).toMatch(/^s\$.{62}$/);
    expect((await login(PASSWORD)).status).toBe(200);
    expect((await login("wrong")).status).toBe(401);
  });

  test("five wrong tries lock the account, even for the right password", async () => {
    await Promise.all(Array.from({ length: 8 }, () => login("wrong")));
    expect(stored().FailedLogins).toBe(5);
    const res = await login(PASSWORD);
    expect(res.status).toBe(401);
    expect(res.message).toContain("Too many wrong tries");
  });

  test("the lock ends, and one more wrong try locks again", async () => {
    for (let i = 0; i < 5; i++) await login("wrong");
    save("LockedUntil", "2000-01-01 00:00:00");
    expect((await login("wrong")).status).toBe(401);
    expect((await login(PASSWORD)).message).toContain("Too many wrong tries");
    save("LockedUntil", "2000-01-01 00:00:00");
    expect((await login(PASSWORD)).status).toBe(200);
    expect(stored()).toMatchObject({ FailedLogins: 0, LockedUntil: null });
  });

  test("a new password from the office lifts the lock", async () => {
    for (let i = 0; i < 5; i++) await login("wrong");
    const res = await call("/User", {
      as: 1,
      body: {
        Mode: "Update",
        UserId: 2,
        Name: "office",
        Mobile: "9000000002",
        Role: "OfficeStaff",
        Username: "office",
        Password: NEW_PASSWORD,
      },
    });
    expect(res.status).toBe(200);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
  });
});

describe("replies that used to be a 500", () => {
  test("unreadable JSON is a 400 that says nothing about the server", async () => {
    const res = await fetch(`${db.base}/Auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).errorObj[0].errorMessage).toBe(
      "The request could not be read.",
    );
  });

  test("a gate pass id that is not a number", async () => {
    expect((await call("/GatePass/abc/photos", { as: 1 })).status).toBe(400);
  });
});

test("the reconciliation reply is compressed", async () => {
  const res = await fetch(`${db.base}/Report/reconciliation`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${db.tokenFor(1)}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  expect(res.headers.get("content-encoding")).toBe("gzip");
  expect((await res.json()).errorObj).toBeDefined();
});

test("replies that hold a whole file or period are compressed", async () => {
  for (const path of ["/Label/invoices?from=2026-04-01", "/Dump/1/filled"]) {
    const res = await fetch(`${db.base}${path}`, {
      headers: { authorization: `Bearer ${db.tokenFor(9)}` },
    });
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect((await res.json()).errorObj).toBeDefined();
  }
});
