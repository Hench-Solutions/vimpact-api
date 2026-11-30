import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

const { hashPassword } = await import("../src/utils/crypto.js");
beforeEach(() => db.reset());

const keys = (access) => access.pages.map((p) => p.key);
const save = (body, as = 1) => call("/v1/Role", { as, body });
const roles = async () => (await call("/v1/Role/list", { as: 1 })).obj;

describe("seeded access matches the old fixed menus", () => {
  for (const [id, expected, home] of [
    [
      2,
      ["dashboard", "gatepass.review", "gatepass.entries", "dispatch.labels"],
      "/dashboard",
    ],
    [3, ["dispatch.labels"], "/dispatch/labels"],
  ]) {
    test(`user ${id}`, async () => {
      const { obj } = await call("/v1/Me", { as: id });
      expect(keys(obj)).toEqual(expected);
      expect(obj.homePath).toBe(home);
    });
  }

  test("Admin gets every page in sidebar order, with names from the database", async () => {
    const { obj } = await call("/v1/Me", { as: 1 });
    expect(keys(obj)).toEqual([
      "dashboard",
      "gatepass.review",
      "gatepass.entries",
      "users.list",
      "users.roles",
      "dispatch.labels",
      "reports.mis",
    ]);
    expect(obj.roleName).toBe("Admin");
    expect((await call("/v1/Me", { as: 3 })).obj.roleName).toBe("Dispatch");
  });

  test("login returns the same access plus a token", async () => {
    db.db.run("UPDATE MstUser SET PasswordHash = ? WHERE UserId = 3", [
      hashPassword("despatch", "pw"),
    ]);
    const res = await call("/v1/User", {
      body: { Mode: "Login", Username: "despatch", Password: "pw" },
    });
    expect(res.obj.token).toBeString();
    expect(res.obj.homePath).toBe("/dispatch/labels");
    expect(keys(res.obj)).toEqual(["dispatch.labels"]);
  });
});

describe("changing a role's pages", () => {
  const update = (PageKeys) =>
    save({ Mode: "Update", RoleKey: "Despatch", Name: "Dispatch", PageKeys });

  test("applies to the next request of an existing session", async () => {
    expect((await call("/v1/GatePass/all", { as: 3 })).status).toBe(403);
    expect((await update(["gatepass.entries"])).status).toBe(200);
    expect((await call("/v1/GatePass/all", { as: 3 })).status).not.toBe(403);
    expect((await update([])).status).toBe(200);
    expect((await call("/v1/GatePass/all", { as: 3 })).status).toBe(403);
  });

  test("a role with no pages can still read its (empty) access", async () => {
    await update([]);
    const { status, obj } = await call("/v1/Me", { as: 3 });
    expect(status).toBe(200);
    expect(obj.pages).toEqual([]);
    expect(obj.homePath).toBeNull();
  });

  test("Admin-only and unknown pages cannot be given to a role", async () => {
    for (const bad of [
      ["users.list"],
      ["users.roles"],
      ["nope"],
      "dashboard",
    ]) {
      expect((await update(bad)).status).toBe(400);
    }
  });

  test("an Admin-only row added by hand is still ignored", async () => {
    db.db.run("INSERT INTO MapRolePage VALUES ('Despatch', 'users.list')");
    expect(keys((await call("/v1/Me", { as: 3 })).obj)).toEqual([
      "dispatch.labels",
    ]);
    expect((await call("/v1/User/list", { as: 3 })).status).toBe(403);
  });

  test("Admin and Guard cannot be changed or deleted", async () => {
    for (const RoleKey of ["Admin", "Guard"]) {
      expect(
        (await save({ Mode: "Update", RoleKey, Name: "x", PageKeys: [] }))
          .status,
      ).toBe(400);
      expect((await save({ Mode: "Delete", RoleKey })).status).toBe(400);
    }
  });
});

describe("adding and deleting roles", () => {
  const add = (Name, PageKeys = []) => save({ Mode: "Add", Name, PageKeys });

  test("a new role can be given to a user and works at once", async () => {
    const res = await add("  Gate Supervisor  ", ["gatepass.entries"]);
    expect(res.status).toBe(200);
    expect(res.obj.key).toBe("GateSupervisor");
    const user = await call("/v1/User", {
      as: 1,
      body: {
        Mode: "Add",
        Name: "S",
        Mobile: "9000000050",
        Role: "GateSupervisor",
        Username: "sup",
        Password: "pw",
      },
    });
    expect(user.status).toBe(200);
    expect(
      (await call("/v1/GatePass/all", { as: user.obj.userId })).status,
    ).not.toBe(403);
    expect(
      (await roles()).find((r) => r.key === "GateSupervisor"),
    ).toMatchObject({
      name: "Gate Supervisor",
      appType: "office",
      isSystem: false,
      userCount: 1,
      pageKeys: ["gatepass.entries"],
    });
  });

  test("blank, too long and duplicate names are refused", async () => {
    for (const name of [
      "",
      "   ",
      "x".repeat(51),
      "office staff",
      "DISPATCH",
      5,
    ]) {
      expect((await add(name)).status).toBe(400);
    }
  });

  test("renaming to another role's name is refused, keeping own name is fine", async () => {
    const rename = (Name) =>
      save({ Mode: "Update", RoleKey: "Despatch", Name, PageKeys: [] });
    expect((await rename("Office Staff")).status).toBe(400);
    expect((await rename("Dispatch")).status).toBe(200);
  });

  test("names without Latin letters still get valid, unique keys", async () => {
    const first = (await add("पैकिंग")).obj.key;
    const second = (await add("लोडिंग")).obj.key;
    const clash1 = (await add("Packing Team Number One")).obj.key;
    const clash2 = (await add("Packing Team Number Two")).obj.key;
    for (const key of [first, second, clash1, clash2])
      expect(key).toMatch(/^[A-Za-z0-9]{1,20}$/);
    expect(new Set([first, second, clash1, clash2]).size).toBe(4);
  });

  test("a role in use cannot be deleted; an unused one can", async () => {
    expect((await save({ Mode: "Delete", RoleKey: "Despatch" })).status).toBe(
      400,
    );
    const { key } = (await add("Temp")).obj;
    expect((await save({ Mode: "Delete", RoleKey: key })).status).toBe(200);
    expect((await roles()).some((r) => r.key === key)).toBe(false);
  });

  test("users can only be given roles that exist, with exact keys", async () => {
    for (const Role of ["Boss", "admin"]) {
      const res = await call("/v1/User", {
        as: 1,
        body: {
          Mode: "Add",
          Name: "x",
          Mobile: "9000000051",
          Role,
          Username: "q",
          Password: "p",
        },
      });
      expect(res.status).toBe(400);
    }
  });
});

describe("the last active Admin", () => {
  const move = (UserId, Role) =>
    call("/v1/User", {
      as: 1,
      body: {
        Mode: "Update",
        UserId,
        Name: "admin",
        Mobile: "9000000001",
        Role,
        Username: "admin",
      },
    });

  test("cannot be moved to another role", async () => {
    const res = await move(1, "OfficeStaff");
    expect(res.status).toBe(422);
    expect(res.message).toContain("last active Admin");
  });

  test("can be moved once another active Admin exists", async () => {
    db.db.run("UPDATE MstUser SET IsActive = 1 WHERE UserId = 6");
    expect((await move(1, "OfficeStaff")).status).toBe(200);
  });
});
