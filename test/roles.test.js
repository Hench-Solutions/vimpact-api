import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, test } from "bun:test";

import { PAGES } from "../src/utils/constants.js";
import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

const { hashSecret } = await import("../src/utils/crypto.js");
beforeEach(() => db.reset());

const keys = (access) => access.pages.map((p) => p.key);
const save = (body, as = 1) => call("/Role", { as, body });
const roles = async () => (await call("/Role/list", { as: 1 })).obj;

describe("seeded access matches the old fixed menus", () => {
  for (const [id, expected, home] of [
    [
      2,
      [
        "dashboard",
        "gatepass.entries",
        "gatepass.missed",
        "dispatch.labels",
        "stock.entry",
        "stock.view",
        "reports.operational",
      ],
      "/dashboard",
    ],
    [3, ["dispatch.labels"], "/dispatch/labels"],
  ]) {
    test(`user ${id}`, async () => {
      const { obj } = await call("/Me", { as: id });
      expect(keys(obj)).toEqual(expected);
      expect(obj.homePath).toBe(home);
    });
  }

  test("Admin gets every page in sidebar order, with names from the database", async () => {
    const { obj } = await call("/Me", { as: 1 });
    expect(keys(obj)).toEqual([
      "dashboard",
      "gatepass.entries",
      "gatepass.missed",
      "users.list",
      "users.roles",
      "dispatch.labels",
      "stock.entry",
      "stock.view",
      "stock.masters",
      "data.uploads",
      "reports.mis",
      "reports.purchases",
      "reports.receipts",
      "reports.operational",
    ]);
    expect(obj.roleName).toBe("Admin");
    expect((await call("/Me", { as: 3 })).obj.roleName).toBe("Dispatch");
  });

  test("login returns the same access plus a token", async () => {
    db.db.run("UPDATE MstUser SET PasswordHash = ? WHERE UserId = 3", [
      await hashSecret("despatch", "pw"),
    ]);
    const res = await call("/User", {
      body: { Mode: "Login", Username: "despatch", Password: "pw" },
    });
    expect(res.obj.token).toBeString();
    expect(res.obj.homePath).toBe("/dispatch/labels");
    expect(keys(res.obj)).toEqual(["dispatch.labels"]);
  });
});

const update = (PageKeys) =>
  save({ Mode: "Update", RoleKey: "Despatch", Name: "Dispatch", PageKeys });

describe("changing a role's pages", () => {
  test("applies to the next request of an existing session", async () => {
    expect((await call("/GatePass/all", { as: 3 })).status).toBe(403);
    expect((await update(["gatepass.entries"])).status).toBe(200);
    expect((await call("/GatePass/all", { as: 3 })).status).not.toBe(403);
    expect((await update([])).status).toBe(200);
    expect((await call("/GatePass/all", { as: 3 })).status).toBe(403);
  });

  test("a role with no pages can still read its (empty) access", async () => {
    await update([]);
    const { status, obj } = await call("/Me", { as: 3 });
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
    expect(keys((await call("/Me", { as: 3 })).obj)).toEqual([
      "dispatch.labels",
    ]);
    expect((await call("/User/list", { as: 3 })).status).toBe(403);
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

describe("Super Admin and Admin", () => {
  const SUPER = 9;
  const pageKeys = async (as) =>
    (await call("/Role/pages", { as })).obj.map((p) => p.key);
  const takeFromAdmin = (key) =>
    db.db.run(
      `DELETE FROM MapRolePage WHERE RoleKey = 'Admin' AND PageKey = '${key}'`,
    );

  test("Super Admin has every page without any being given", async () => {
    db.db.run("DELETE FROM MapRolePage WHERE RoleKey = 'SuperAdmin'");
    const all = db.db
      .query(
        "SELECT PageKey FROM MstPage WHERE IsComingSoon = 0 ORDER BY SortOrder",
      )
      .all();
    expect(keys((await call("/Me", { as: SUPER })).obj)).toEqual(
      all.map((p) => p.PageKey),
    );
  });

  test("Admin has only the pages its role is given", async () => {
    takeFromAdmin("data.uploads");
    expect(keys((await call("/Me", { as: 1 })).obj)).not.toContain(
      "data.uploads",
    );
    expect((await call("/Dump/list", { as: 1 })).status).toBe(403);
    expect((await call("/Dump/list", { as: SUPER })).status).toBe(200);
  });

  test("Admin sees and hands out only its own pages; what it cannot see is kept", async () => {
    takeFromAdmin("data.uploads");
    expect(await pageKeys(1)).not.toContain("data.uploads");
    expect(await pageKeys(SUPER)).toContain("data.uploads");
    expect((await update(["data.uploads"])).status).toBe(400);
    // A Super Admin gives Dispatch the page; an Admin then edits Dispatch.
    expect(
      (
        await save(
          {
            Mode: "Update",
            RoleKey: "Despatch",
            Name: "Dispatch",
            PageKeys: ["dispatch.labels", "data.uploads"],
          },
          SUPER,
        )
      ).status,
    ).toBe(200);
    expect((await update(["dashboard"])).status).toBe(200);
    expect(keys((await call("/Me", { as: 3 })).obj)).toEqual([
      "dashboard",
      "data.uploads",
    ]);
  });

  test("only a Super Admin can change Admin's pages; nobody changes Super Admin", async () => {
    const adminPages = (PageKeys, as) =>
      save({ Mode: "Update", RoleKey: "Admin", Name: "Admin", PageKeys }, as);
    expect((await adminPages(["dashboard"], 1)).status).toBe(400);
    const kept = ["dashboard", "users.list", "users.roles"];
    expect((await adminPages(kept, SUPER)).status).toBe(200);
    expect(keys((await call("/Me", { as: 1 })).obj)).toEqual(kept);
    for (const as of [1, SUPER]) {
      const RoleKey = "SuperAdmin";
      expect(
        (await save({ Mode: "Update", RoleKey, Name: "x", PageKeys: [] }, as))
          .status,
      ).toBe(400);
      expect((await save({ Mode: "Delete", RoleKey }, as)).status).toBe(400);
    }
  });

  test("Admin-only pages can go to the Admin role and no other", async () => {
    expect(
      (
        await save(
          {
            Mode: "Update",
            RoleKey: "Despatch",
            Name: "Dispatch",
            PageKeys: ["users.list"],
          },
          SUPER,
        )
      ).status,
    ).toBe(400);
  });

  test("Admin does not see the Super Admin role or its users", async () => {
    const roleKeys = async (as) =>
      (await call("/Role/list", { as })).obj.map((r) => r.key);
    expect(await roleKeys(1)).not.toContain("SuperAdmin");
    expect(await roleKeys(SUPER)).toContain("SuperAdmin");
    const users = async (as) =>
      (await call("/User/list", { as })).obj.map((u) => u.userId);
    expect(await users(1)).not.toContain(SUPER);
    expect(await users(SUPER)).toContain(SUPER);
  });

  test("Admin cannot give the Super Admin role or change a Super Admin", async () => {
    const user = {
      Name: "x",
      Mobile: "9111111111",
      Username: "x1",
      Password: "pw",
    };
    const add = (as) =>
      call("/User", {
        as,
        body: { Mode: "Add", Role: "SuperAdmin", ...user },
      });
    expect((await add(1)).status).toBe(422);
    const edit = {
      Mode: "Update",
      UserId: SUPER,
      Name: "super",
      Mobile: "9000000009",
      Role: "Admin",
      Username: "super",
    };
    expect((await call("/User", { as: 1, body: edit })).status).toBe(422);
    expect(
      (
        await call("/User", {
          as: 1,
          body: { Mode: "SetActive", UserId: SUPER, IsActive: false },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("/User", {
          as: 1,
          body: {
            Mode: "Update",
            UserId: 2,
            Name: "office",
            Mobile: "9000000002",
            Role: "SuperAdmin",
            Username: "office",
          },
        })
      ).status,
    ).toBe(422);
    expect((await add(SUPER)).status).toBe(200);
  });
});

describe("adding and deleting roles", () => {
  const add = (Name, PageKeys = []) => save({ Mode: "Add", Name, PageKeys });

  test("a new role can be given to a user and works at once", async () => {
    const res = await add("  Gate Supervisor  ", ["gatepass.entries"]);
    expect(res.status).toBe(200);
    expect(res.obj.key).toBe("GateSupervisor");
    const user = await call("/User", {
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
      (await call("/GatePass/all", { as: user.obj.userId })).status,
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
      const res = await call("/User", {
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
    call("/User", {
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

describe("what Roles & Pages saves is what is enforced", () => {
  const stored = (key) =>
    db.db
      .query(
        "SELECT PageKey FROM MapRolePage WHERE RoleKey = ? ORDER BY PageKey",
      )
      .all(key)
      .map((r) => r.PageKey);

  test("saving a role unchanged keeps every stored key", async () => {
    for (const [as, RoleKey] of [
      [1, "OfficeStaff"],
      [9, "OfficeStaff"],
      [9, "Admin"],
    ]) {
      const before = stored(RoleKey);
      const offered = (await call("/Role/pages", { as })).obj.map((p) => p.key);
      const role = (await roles()).find((r) => r.key === RoleKey);
      const res = await save(
        {
          Mode: "Update",
          RoleKey,
          Name: role.name,
          PageKeys: role.pageKeys.filter((k) => offered.includes(k)),
        },
        as,
      );
      expect(res.status).toBe(200);
      expect(stored(RoleKey)).toEqual(before);
    }
  });

  for (const [level, PageKeys, view, add] of [
    ["no access", ["dashboard"], 403, 403],
    ["view only", ["stock.view"], 200, 403],
    ["view and add", ["stock.entry", "stock.view"], 200, 200],
    ["entry only", ["stock.entry"], 403, 200],
  ]) {
    test(`Stock Entries, ${level}`, async () => {
      expect((await update(PageKeys)).status).toBe(200);
      expect(stored("Despatch")).toEqual([...PageKeys].sort());
      const { obj } = await call("/Me", { as: 3 });
      if (add === 200) expect(obj.homePath).toBe("/stock/entry");
      else if (view === 200) expect(obj.homePath).toBe("/stock/view");
      expect((await call("/Stock/view/dates", { as: 3 })).status).toBe(view);
      expect((await call("/Stock/entry/options", { as: 3 })).status).toBe(add);
    });
  }
});

describe("pages seeded by schema.sql", () => {
  const pages = [
    ...readFileSync(
      new URL("../sql/schema.sql", import.meta.url),
      "utf8",
    ).matchAll(
      /\(N'([\w.]+)', N'([^']+)', N'([^']+)', N'([^']+)', (?:NULL|N'[^']*'), (\d+), (\d), (\d)\)/g,
    ),
  ].map(([, key, section, title, path, order, soon, adminOnly]) => ({
    key,
    section,
    title,
    path,
    order,
    soon: soon === "1",
    adminOnly: adminOnly === "1",
  }));
  const live = pages.filter((p) => !p.soon);

  test("every live page is one the API enforces, and the reverse", () => {
    expect(live.map((p) => p.key).sort()).toEqual(Object.values(PAGES).sort());
    expect(new Set(pages.map((p) => p.order)).size).toBe(pages.length);
    expect(new Set(pages.map((p) => `${p.section}/${p.title}`)).size).toBe(
      pages.length,
    );
  });

  test("stock entry and stock view are two pages", () => {
    expect(
      [PAGES.stockEntry, PAGES.stockView].map(
        (key) => live.find((p) => p.key === key).path,
      ),
    ).toEqual(["/stock/entry", "/stock/view"]);
  });

  test("managing users, roles and stock masters is for Admin alone", () => {
    expect(
      live
        .filter((p) => p.adminOnly)
        .map((p) => p.key)
        .sort(),
    ).toEqual([PAGES.stockMasters, PAGES.users, PAGES.roles]);
  });
});
