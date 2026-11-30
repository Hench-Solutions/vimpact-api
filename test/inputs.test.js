// Bad input gets a clear message, never a database or crash error.
import { beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

beforeEach(() => db.reset());

const ADMIN = 1;
let mobile = 0;
const addUser = (extra) =>
  call("/v1/User", {
    as: ADMIN,
    body: {
      Mode: "Add",
      Name: "T",
      Mobile: `90000009${String(10 + mobile++)}`,
      Role: "OfficeStaff",
      Username: `u${mobile}`,
      Password: "pw",
      ...extra,
    },
  });
const refused = async (request, message) => {
  const res = await request;
  expect(res.message).toBe(message);
  expect([400, 422]).toContain(res.status);
  expect(db.writes).toEqual([]);
};

describe("user details", () => {
  for (const [field, max, label, extra] of [
    ["Name", 100, "Name"],
    ["Designation", 50, "Designation"],
    ["Email", 100, "Email"],
    ["Username", 50, "Username"],
    ["GateName", 50, "Gate", { Role: "Guard" }],
  ]) {
    test(`${label} longer than the column is refused`, () =>
      refused(
        addUser({ ...extra, [field]: "x".repeat(max + 1) }),
        `${label} can be at most ${max} characters.`,
      ));
  }

  test("values that exactly fit are saved", async () => {
    const res = await addUser({
      Name: "n".repeat(100),
      Designation: "d".repeat(50),
      Username: "u".repeat(50),
    });
    expect(res.status).toBe(200);
  });

  test("an edit is checked too", () =>
    refused(
      call("/v1/User", {
        as: ADMIN,
        body: {
          Mode: "Update",
          UserId: 2,
          Name: "office",
          Mobile: "9000000002",
          Role: "OfficeStaff",
          Username: "office",
          Designation: "d".repeat(51),
        },
      }),
      "Designation can be at most 50 characters.",
    ));

  // The database column cannot hold these, so such a user could never log in.
  test("a username the database cannot store is refused", () =>
    refused(
      addUser({ Username: "शर्मा" }),
      "Use English letters, numbers or symbols for the username.",
    ));

  test("an accented username is still allowed", async () => {
    expect((await addUser({ Username: "José" })).status).toBe(200);
  });

  test("a value that is not text is refused", () =>
    refused(addUser({ Email: 5 }), "Email must be text."));

  test("a mobile that could never sign in is refused", () =>
    refused(
      addUser({ Mobile: "abcdefghij" }),
      "A valid 10-digit mobile number is required.",
    ));

  test("a login with non-text values is refused, not a crash", async () => {
    const res = await call("/v1/User", {
      body: { Mode: "Login", Username: 5, Password: 6 },
    });
    expect(res.status).toBe(401);
  });
});

describe("invoice values", () => {
  const invoice = (fields) =>
    call("/v1/GatePass/invoice", {
      as: ADMIN,
      body: { GatePassId: 10, ...fields },
    });

  for (const Amount of [1e20, "abc", -1e20]) {
    test(`amount ${Amount} is refused`, () =>
      refused(invoice({ Amount }), "Enter a valid amount."));
  }

  for (const InvoiceDate of ["abc", "+020000-01-01"]) {
    test(`invoice date ${InvoiceDate} is refused`, () =>
      refused(invoice({ InvoiceDate }), "Enter a valid invoice date."));
  }

  test("a normal date and amount are saved", async () => {
    const res = await invoice({ InvoiceDate: "2026-11-05", Amount: "1250.50" });
    expect(res.status).toBe(200);
  });
});

test("a huge page number gives an empty page, not an error", async () => {
  const res = await call("/v1/GatePass/all?page=1e300", { as: ADMIN });
  expect(res.status).toBe(200);
  expect(res.obj.page).toBe(1_000_000);
});
