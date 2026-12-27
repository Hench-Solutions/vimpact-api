import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

/** 25 saved passes, one per day going back, plus the two seeded ones made hidden. */
beforeEach(() => {
  db.reset();
  db.db.run("UPDATE TrnGatePass SET IsActive = 0");
  const insert = db.db.query(
    `INSERT INTO TrnGatePass (GatePassId, GatePassNo, GuardId, Status, EditUsed, IsActive, CreatedAt, InvoiceNo)
     VALUES (?, ?, ?, 'queued', 0, 1, datetime('now', ?), ?)`,
  );
  for (let i = 0; i < 25; i++)
    insert.run(
      100 + i,
      `PASS${String(i).padStart(3, "0")}`,
      i < 20 ? 4 : 5,
      `-${i} days`,
      i % 5 === 0 ? "INV" : null,
    );
});

const list = async (query, as = 1) =>
  (await call(`/GatePass/all${query}`, { as })).obj;
const numbers = (page) => page.items.map((p) => p.gatePassNo);
const day = (ago) =>
  db.db.query("SELECT date('now', ?) AS d").get(`-${ago} days`).d;

describe("paged gate pass list", () => {
  test("returns one page, newest first, with the total", async () => {
    const first = await list("?page=1&pageSize=10");
    expect(first).toMatchObject({ total: 25, page: 1, pageSize: 10 });
    expect(numbers(first)).toHaveLength(10);
    expect(numbers(first)[0]).toBe("PASS000");
    const last = await list("?page=3&pageSize=10");
    expect(numbers(last)).toEqual([
      "PASS020",
      "PASS021",
      "PASS022",
      "PASS023",
      "PASS024",
    ]);
  });

  test("a page past the end is empty but still reports the total", async () => {
    expect(await list("?page=9&pageSize=10")).toMatchObject({
      total: 25,
      items: [],
    });
  });

  test("silly page values are made safe", async () => {
    expect(await list("?page=-3&pageSize=100000")).toMatchObject({
      page: 1,
      pageSize: 1000,
    });
    expect(await list("?page=abc&pageSize=0")).toMatchObject({
      page: 1,
      pageSize: 20,
    });
  });

  test("filters by date range, both ends included", async () => {
    const result = await list(
      `?page=1&pageSize=50&from=${day(4)}&to=${day(2)}`,
    );
    expect(numbers(result)).toEqual(["PASS002", "PASS003", "PASS004"]);
  });

  test("days follow the viewer's time zone", async () => {
    // 20:00 UTC on 1 Jan is already 2 Jan at +05:30, and still 1 Jan at -05:00.
    db.db.run(
      "UPDATE TrnGatePass SET CreatedAt = '2020-01-01 20:00:00' WHERE GatePassId = 100",
    );
    const on = async (day, tz) =>
      numbers(await list(`?page=1&from=${day}&to=${day}${tz}`));
    expect(await on("2020-01-02", "&tz=330")).toEqual(["PASS000"]);
    expect(await on("2020-01-01", "&tz=330")).toEqual([]);
    expect(await on("2020-01-01", "")).toEqual(["PASS000"]);
    expect(await on("2020-01-01", "&tz=-300")).toEqual(["PASS000"]);
    expect(await on("2020-01-01", "&tz=999999")).toEqual(["PASS000"]);
  });

  test("ignores dates that are not real days", async () => {
    expect((await list("?page=1&from=2026-13-99&to=yesterday")).total).toBe(25);
  });

  test("searches pass number and guard name; wildcards are plain text", async () => {
    expect(
      numbers(await list("?page=1&search=PASS01&pageSize=50")),
    ).toHaveLength(10);
    expect((await list("?page=1&search=guard%20B")).total).toBe(5);
    expect((await list("?page=1&search=%25")).total).toBe(0);
    expect((await list("?page=1&search=_")).total).toBe(0);
    expect(
      (await list("?page=1&search=" + encodeURIComponent("' OR 1=1 --"))).total,
    ).toBe(0);
  });

  test("can show only passes still waiting for invoice details", async () => {
    expect((await list("?page=1&pending=1")).total).toBe(20);
  });
});

describe("one gate pass", () => {
  test("returns its details, including saved invoice fields", async () => {
    const res = await call("/GatePass/100", { as: 1 });
    expect(res.status).toBe(200);
    expect(res.obj).toMatchObject({
      gatePassId: 100,
      gatePassNo: "PASS000",
      invoiceNo: "INV",
    });
  });

  test("hidden, unknown and malformed ids are not found", async () => {
    for (const id of [10, 9999, "abc"]) {
      expect((await call(`/GatePass/${id}`, { as: 1 })).status).toBe(422);
    }
  });

  test("needs the All Entries page", async () => {
    for (const [as, status] of [
      [undefined, 401],
      [3, 403],
      [4, 403],
      [2, 200],
    ]) {
      expect((await call("/GatePass/100", { as })).status).toBe(status);
    }
  });

  test("does not swallow the other gate pass routes", async () => {
    expect((await call("/GatePass/list", { as: 4 })).status).toBe(200);
  });
});

describe("dashboard", () => {
  const dashboard = (as) => call("/Dashboard", { as });

  test("gives the un-tagged gate passes and the active users", async () => {
    const { obj } = await dashboard(1);
    // 20 passes wait for an invoice and 5 have one that is not verified.
    expect(obj.gatePasses).toMatchObject({ untagged: 25, total: 25 });
    db.db.run(
      "UPDATE TrnGatePass SET InvoiceVerified = 1 WHERE GatePassId = (SELECT GatePassId FROM TrnGatePass WHERE IsActive = 1 ORDER BY CreatedAt LIMIT 1)",
    );
    const next = (await dashboard(1)).obj.gatePasses;
    expect(next).toMatchObject({ untagged: 24, total: 25 });
    // The oldest one waiting, not the oldest of all.
    expect(next.oldest > obj.gatePasses.oldest).toBe(true);
    expect(obj.users).toMatchObject({ active: 6, guards: 2 });
  });

  test("counts the gate passes made on the chosen days of the viewer", async () => {
    const of = async (query) =>
      (await call(`/Dashboard?${query}`, { as: 1 })).obj;
    const range = `from=${day(3)}&to=${day(1)}&tz=0`;
    expect((await of(range)).gatePasses).toMatchObject({
      untagged: 3,
      total: 3,
    });
    expect((await of(`from=${day(0)}&tz=0`)).gatePasses.total).toBe(1);
    expect((await of("to=2001-01-01")).gatePasses).toEqual({
      untagged: 0,
      total: 0,
      oldest: null,
    });
    // Users are who is active now, whatever the dates.
    expect((await of(range)).users).toMatchObject({ active: 6 });

    // 20:00 UTC on 1 May is already 2 May in India.
    db.db.run(
      "UPDATE TrnGatePass SET CreatedAt = '2020-05-01 20:00:00' WHERE GatePassId = 100",
    );
    const onTheDay = async (date, tz) =>
      (await of(`from=${date}&to=${date}&tz=${tz}`)).gatePasses.total;
    expect(await onTheDay("2020-05-02", 330)).toBe(1);
    expect(await onTheDay("2020-05-01", 330)).toBe(0);
    expect(await onTheDay("2020-05-01", 0)).toBe(1);
  });

  test("only includes data for pages the role has", async () => {
    const office = (await dashboard(2)).obj;
    expect(office.gatePasses).toBeDefined();
    expect(office.users).toBeUndefined();
    db.db.run(
      "DELETE FROM MapRolePage WHERE RoleKey = 'OfficeStaff' AND PageKey = 'gatepass.entries'",
    );
    expect((await dashboard(2)).obj).toEqual({});
  });

  test.each([
    ["gatepass.entries", "gatePasses"],
    ["users.list", "users"],
  ])(
    "%s decides alone whether the %s section is sent",
    async (page, section) => {
      const all = ["gatePasses", "users"];
      expect(Object.keys((await dashboard(1)).obj).sort()).toEqual(all.sort());
      db.db.run(
        "DELETE FROM MapRolePage WHERE RoleKey = 'Admin' AND PageKey = ?",
        [page],
      );
      expect(Object.keys((await dashboard(1)).obj)).toEqual(
        all.filter((name) => name !== section),
      );
    },
  );

  test("needs the Dashboard page", async () => {
    expect((await dashboard(3)).status).toBe(403);
    expect((await dashboard(4)).status).toBe(403);
    expect((await dashboard()).status).toBe(401);
  });
});

test("a chosen heading sorts the passes; anything else keeps newest first", async () => {
  const numbers = async (query) =>
    (await list(query)).items.map((i) => i.gatePassNo);
  const newest = await numbers("?pageSize=100");
  const up = await numbers("?pageSize=100&sort=no");
  expect(up).toEqual([...newest].sort());
  expect(await numbers("?pageSize=100&sort=no&dir=down")).toEqual(
    [...up].reverse(),
  );
  expect(await numbers("?pageSize=100&sort=DROP&dir=down")).toEqual(newest);
  for (const sort of ["date", "guard", "documents", "invoice"])
    expect(await numbers(`?pageSize=100&sort=${sort}`)).toHaveLength(
      newest.length,
    );
});
