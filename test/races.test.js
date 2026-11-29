// Two saves arriving together must behave like one after the other.
import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call, setLatency } from "./fakeDb.js";

const ADMIN = 1;
const SECOND_ADMIN = 7;

beforeEach(() => {
  db.reset();
  db.db.run(
    "INSERT INTO MstUser (UserId, Name, Mobile, Role, Username, IsActive) VALUES (7, 'two', '9000000007', 'Admin', 'two', 1)",
  );
  setLatency(3);
});

const user = (body, as = ADMIN) => call("/v1/User", { as, body });
const newUser = (extra) => ({
  Mode: "Add",
  Name: "N",
  Role: "OfficeStaff",
  Password: "pw",
  ...extra,
});
const activeAdmins = () =>
  db.db
    .query(
      "SELECT COUNT(*) AS n FROM MstUser WHERE Role = 'Admin' AND IsActive = 1",
    )
    .get().n;
const losers = (results) => results.filter((r) => r.status !== 200);

describe("the same user details saved at once", () => {
  for (const [what, details, message] of [
    [
      "mobile",
      (i) => ({ Mobile: "9000000090", Username: `a${i}` }),
      "This mobile number is already registered to another user.",
    ],
    [
      "username",
      (i) => ({ Mobile: `900000009${i}`, Username: "same" }),
      "This username is already taken.",
    ],
  ]) {
    test(`one ${what} wins and the others get the usual message`, async () => {
      const results = await Promise.all(
        [1, 2, 3].map((i) => user(newUser(details(i)))),
      );
      expect(losers(results).length).toBe(2);
      for (const r of losers(results)) {
        expect(r.status).toBe(400);
        expect(r.message).toBe(message);
      }
    });
  }

  test("two users edited to one mobile: one is told why", async () => {
    const edit = (UserId, Role, Username) =>
      user({
        Mode: "Update",
        UserId,
        Name: "N",
        Mobile: "9000000090",
        Role,
        Username,
      });
    const results = await Promise.all([
      edit(2, "OfficeStaff", "office"),
      edit(3, "Despatch", "despatch"),
    ]);
    expect(losers(results).map((r) => [r.status, r.message])).toEqual([
      [422, "This mobile number is already registered to another user."],
    ]);
  });
});

describe("the last active Admin", () => {
  test("two Admins deactivating each other leaves one", async () => {
    const off = (UserId, as) =>
      user({ Mode: "SetActive", UserId, IsActive: false }, as);
    const results = await Promise.all([
      off(SECOND_ADMIN, ADMIN),
      off(ADMIN, SECOND_ADMIN),
    ]);
    expect(activeAdmins()).toBe(1);
    expect(losers(results).map((r) => r.message)).toEqual([
      "This is the last active Admin and cannot be deactivated.",
    ]);
  });

  test("two Admins moved to another role at once leaves one", async () => {
    const move = (UserId, Mobile, Username) =>
      user({
        Mode: "Update",
        UserId,
        Name: "N",
        Mobile,
        Role: "OfficeStaff",
        Username,
      });
    const results = await Promise.all([
      move(ADMIN, "9000000001", "admin"),
      move(SECOND_ADMIN, "9000000007", "two"),
    ]);
    expect(activeAdmins()).toBe(1);
    expect(losers(results).map((r) => r.message)).toEqual([
      "This is the last active Admin and cannot be moved to another role.",
    ]);
  });
});

test("different role names that shorten to one key can be saved at once", async () => {
  const results = await Promise.all(
    ["Gate Lead", "Gate-Lead", "Gate.Lead"].map((Name) =>
      call("/v1/Role", {
        as: ADMIN,
        body: { Mode: "Add", Name, PageKeys: ["dashboard"] },
      }),
    ),
  );
  expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
  expect(new Set(results.map((r) => r.obj.key)).size).toBe(3);
});

// The real server's counting is covered by the end-to-end run; this guards the reply.
test("editing or deactivating a user who does not exist says so", async () => {
  const edit = await user({
    Mode: "Update",
    UserId: 999,
    Name: "x",
    Mobile: "9000000099",
    Role: "OfficeStaff",
    Username: "ghost",
    Password: "pw",
  });
  expect([edit.status, edit.message]).toEqual([422, "User not found."]);
  const off = await user({ Mode: "SetActive", UserId: 999, IsActive: false });
  expect([off.status, off.message]).toEqual([422, "User not found."]);
});
