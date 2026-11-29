// Runs the API's own SQL against in-memory SQLite. SQL Server itself is checked end to end.

import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import jwt from "jsonwebtoken";

import { PAGE_ROWS, ROLE_PAGE_ROWS, ROLE_ROWS } from "./rolesFixture.js";

// Bun loads .env, so overwrite everything that could reach a real service.
Object.assign(process.env, {
  DB_CONNECT: "Server=test.invalid;Database=test",
  JWT_SECRET: "access-test-secret",
  AWS_ACCESS_KEY_ID: "",
  AWS_SECRET_ACCESS_KEY: "",
  AWS_S3_BUCKET: "",
  GOOGLE_VISION_API_KEY: "",
});

export let db;
export let writes = [];
export let deletedFiles = [];
export let storedFiles = new Set();
export let storageDown = false;
export const setStorageDown = (value) => (storageDown = value);
// A delay per query lets concurrent requests interleave, as on a real server.
let latency = 0;
export const setLatency = (ms) => (latency = ms);
const pause = () => latency && new Promise((done) => setTimeout(done, latency));

export function reset() {
  writes = [];
  deletedFiles = [];
  storedFiles = new Set();
  storageDown = false;
  latency = 0;
  db = new Database(":memory:", { strict: true });
  db.run(`CREATE TABLE MstUser (UserId INTEGER PRIMARY KEY, Name TEXT, Mobile TEXT,
    Role TEXT COLLATE NOCASE, GateName TEXT, Designation TEXT, Email TEXT,
    Username TEXT COLLATE NOCASE, PinHash TEXT, PasswordHash TEXT, IsActive INTEGER, CreatedAt TEXT)`);
  db.run("CREATE UNIQUE INDEX UQ_Mobile ON MstUser (Mobile)");
  db.run(
    "CREATE UNIQUE INDEX UX_Username ON MstUser (Username) WHERE Username IS NOT NULL",
  );
  db.run(
    "CREATE TABLE MstRole (RoleKey TEXT COLLATE NOCASE PRIMARY KEY, DisplayName TEXT, AppType TEXT, IsSystem INTEGER)",
  );
  db.run(
    "CREATE TABLE MstPage (PageKey TEXT PRIMARY KEY, SectionTitle TEXT, Title TEXT, Path TEXT, Description TEXT, SortOrder INTEGER, IsComingSoon INTEGER, IsAdminOnly INTEGER)",
  );
  db.run(
    "CREATE TABLE MapRolePage (RoleKey TEXT COLLATE NOCASE, PageKey TEXT, PRIMARY KEY (RoleKey, PageKey))",
  );
  db.run(
    "CREATE TABLE TrnGatePass (GatePassId INTEGER PRIMARY KEY, GatePassNo TEXT, GuardId INTEGER, EditUsed INTEGER, IsActive INTEGER DEFAULT 1, Status TEXT, CreatedAt TEXT, InvoiceNo TEXT, InvoiceDate TEXT, VendorName TEXT, Amount REAL, OcrStatus TEXT, OcrRawText TEXT)",
  );
  db.run(
    "CREATE TABLE TrnGatePassPhoto (PhotoId INTEGER PRIMARY KEY, GatePassId INTEGER, FilePath TEXT, TakenAt TEXT, IsActive INTEGER DEFAULT 1)",
  );
  db.run(`INSERT INTO MstPage VALUES ${PAGE_ROWS}`);
  db.run(`INSERT INTO MstRole VALUES ${ROLE_ROWS}`);
  db.run(`INSERT INTO MapRolePage VALUES ${ROLE_PAGE_ROWS}`);
  db.run(`INSERT INTO MstUser (UserId, Name, Mobile, Role, Username, IsActive) VALUES
    (1, 'admin', '9000000001', 'Admin', 'admin', 1),
    (2, 'office', '9000000002', 'OfficeStaff', 'office', 1),
    (3, 'despatch', '9000000003', 'Despatch', 'despatch', 1),
    (4, 'guard A', '9000000004', 'Guard', NULL, 1),
    (5, 'guard B', '9000000005', 'Guard', NULL, 1),
    (6, 'gone', '9000000006', 'Admin', 'gone', 0)`);
  db.run(
    "INSERT INTO TrnGatePass (GatePassId, GatePassNo, GuardId) VALUES (10, '010101010', 4), (11, '010101011', 5)",
  );
  db.run(
    "INSERT INTO TrnGatePassPhoto (PhotoId, GatePassId, FilePath) VALUES (100, 10, '/gatepass/x/100.jpg'), (101, 11, '/gatepass/x/101.jpg')",
  );
}

function newPass(guardId) {
  const row = db
    .query(
      "INSERT INTO TrnGatePass (GatePassNo, GuardId, Status, EditUsed, IsActive) VALUES ('', ?, 'uploading', 0, 0) RETURNING GatePassId",
    )
    .get(guardId);
  const GatePassNo = `020202${String(row.GatePassId).padStart(3, "0")}`;
  db.run("UPDATE TrnGatePass SET GatePassNo = ? WHERE GatePassId = ?", [
    GatePassNo,
    row.GatePassId,
  ]);
  writes.push("INSERT gate pass");
  return { GatePassId: row.GatePassId, GatePassNo };
}

/** T-SQL → SQLite for the few differences these queries use. Gate pass reads are left empty. */
function run(sql, params = {}) {
  // The gate pass number batch is T-SQL only; stand in for it (the real one runs end to end).
  if (/MERGE/.test(sql)) return [newPass(params.GuardId)];
  const statements = sql
    .replace(/dbo\./g, "")
    .replace(/SELECT @@ROWCOUNT AS Changed/g, "SELECT changes() AS Changed")
    .replace(
      /\(SELECT TOP 1 ([\w.]+)( FROM [^()]*?ORDER BY \w+)\)/g,
      "(SELECT $1$2 LIMIT 1)",
    )
    .replace(/SELECT TOP (\d+) ([\s\S]+)$/, "SELECT $2 LIMIT $1")
    .replace(
      /OFFSET (@\w+) ROWS FETCH NEXT (@\w+) ROWS ONLY/g,
      "LIMIT $2 OFFSET $1",
    )
    .replace(
      /DATEADD\(minute, (@\w+), (CreatedAt|GETDATE\(\))\)/g,
      (_, offset, value) =>
        `datetime(${value === "CreatedAt" ? value : "'now'"}, ${offset} || ' minutes')`,
    )
    .replace(
      /DATEDIFF\(day, (datetime\([^()]+\)), (datetime\([^()]+\))\)/g,
      "CAST(julianday(date($2)) - julianday(date($1)) AS INTEGER)",
    )
    .replace(/CONVERT\(varchar\(10\), (datetime\([^()]+\)), 23\)/g, "date($1)")
    .replace(/--[^\n]*/g, "")
    .replace(/GETDATE\(\)/g, "CURRENT_TIMESTAMP")
    .replace(/OUTPUT INSERTED\.UserId/i, "")
    .split(";")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s && !/^(SET XACT_ABORT|BEGIN TRAN|COMMIT|EXEC sp_getapplock)/i.test(s),
    );
  let rows = [];
  let changed = 0;
  for (const statement of statements) {
    const guard = statement.match(
      /^IF EXISTS \(([\s\S]+)\)\s+THROW (\d+), '([^']*)', 1$/i,
    );
    if (guard) {
      const select = guard[1].replace(/WITH \(UPDLOCK, HOLDLOCK\)/i, "");
      const used = Object.fromEntries(
        [...select.matchAll(/@(\w+)/g)].map(([, n]) => [n, params[n] ?? null]),
      );
      if (db.query(select.replace(/@(\w+)/g, "$$$1")).all(used).length)
        throw Object.assign(new Error(guard[3]), { number: Number(guard[2]) });
      continue;
    }
    if (/^(UPDATE|INSERT|DELETE)/i.test(statement)) writes.push(statement);
    const used = Object.fromEntries(
      Object.entries(params).filter(([name]) =>
        new RegExp(`@${name}\\b`).test(statement),
      ),
    );
    for (const name of Object.keys(used))
      if (used[name] === undefined) used[name] = null;
      else if (used[name] instanceof Date)
        used[name] = used[name].toISOString().replace("T", " ").slice(0, 19);
    const prepared = db.query(statement.replace(/@(\w+)/g, "$$$1"));
    let result;
    try {
      result = prepared.all(used);
    } catch (err) {
      // 2601 is a unique index, 2627 a unique or primary key constraint.
      if (/UNIQUE constraint/.test(err.message))
        err.number = /Username/.test(err.message) ? 2601 : 2627;
      throw err;
    }
    if (/^(UPDATE|INSERT|DELETE)/i.test(statement))
      changed = db.query("SELECT changes() AS n").get().n;
    if (/^\s*SELECT/i.test(statement)) rows = result;
    if (/OUTPUT INSERTED\.UserId/i.test(sql) && /^INSERT/i.test(statement))
      rows = [db.query("SELECT last_insert_rowid() AS UserId").get()];
  }
  run.changed = changed;
  return rows;
}

mock.module("../src/db/index.js", () => ({
  query: async (s, p) => (await pause(), { recordset: run(s, p) }),
  queryFirst: async (s, p) => (await pause(), run(s, p)[0] ?? null),
  execute: async (s, p) => (await pause(), run(s, p), run.changed),
  executeScalar: async (s, p) => (
    await pause(),
    Object.values(run(s, p)[0] ?? {})[0] ?? null
  ),
}));

const storage = {
  deleteByRelativePath: async (path) => void deletedFiles.push(path),
  readByRelativePath: async () => Buffer.from("photo"),
  exists: async (path) => storedFiles.has(path),
  writePhoto: async (passNo, fileName) => {
    if (storageDown) throw new Error("storage down");
    const path = `/gatepass/${passNo}/${fileName}`;
    storedFiles.add(path);
    return path;
  },
  getUploadPresignedUrl: async (passNo, fileName) => ({
    uploadUrl: "http://storage.invalid/put",
    relativePath: `/gatepass/${passNo}/${fileName}`,
  }),
};
mock.module("../src/services/storage/index.js", () => ({
  getStorage: () => storage,
  tryGetStorage: () => null,
}));

reset();
const { default: app } = await import("../src/app.js");
const server = app.listen(0);
server.unref();
const base = `http://127.0.0.1:${server.address().port}`;

// Claims deliberately say nothing about the role: the API must use the database.
export const tokenFor = (id, options = {}) =>
  jwt.sign({ sub: String(id) }, process.env.JWT_SECRET, {
    issuer: "VimpactCareApi",
    audience: "VimpactCareApi.Client",
    ...options,
  });

export async function call(path, { as, body, token, form } = {}) {
  const headers = {};
  if (as) headers.authorization = `Bearer ${tokenFor(as)}`;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(base + path, {
    method: body || form ? "POST" : "GET",
    headers,
    body: form ?? (body && JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return {
    status: res.status,
    json,
    obj: json?.responseObj,
    message: json?.errorObj?.[0]?.errorMessage,
  };
}
