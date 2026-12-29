// Runs the API's own SQL against in-memory SQLite. SQL Server itself is checked end to end.

import { gunzipSync, gzipSync } from "node:zlib";

import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import jwt from "jsonwebtoken";

import { DUMP_TYPES } from "../src/services/dumps/types.js";
import { COLUMNS } from "../src/services/reconciliation/build.js";
import { NORMALISED } from "../src/services/reconciliation/normalise.js";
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
// Uploaded data files, as storage holds them.
export let dumpFiles = new Map();
// A statement matching this fails once, to test a half-finished save.
let failure = null;
export const failOn = (pattern, after = 0) => (failure = { pattern, after });
// Runs `act` once, just after a matching statement: what another worker or
// person might do at that exact moment.
let interruption = null;
export const afterStatement = (pattern, act) =>
  (interruption = { pattern, act });
// A delay per query lets concurrent requests interleave, as on a real server.
let latency = 0;
export const setLatency = (ms) => (latency = ms);
const pause = () => latency && new Promise((done) => setTimeout(done, latency));

export function reset() {
  writes = [];
  deletedFiles = [];
  storedFiles = new Set();
  latency = 0;
  dumpFiles = new Map();
  failure = null;
  interruption = null;
  db = new Database(":memory:", { strict: true });
  db.run(`CREATE TABLE MstUser (UserId INTEGER PRIMARY KEY, Name TEXT, Mobile TEXT,
    Role TEXT COLLATE NOCASE, GateName TEXT, Designation TEXT, Email TEXT,
    Username TEXT COLLATE NOCASE, PinHash TEXT, PasswordHash TEXT, IsActive INTEGER, CreatedAt TEXT,
    FailedLogins INTEGER NOT NULL DEFAULT 0, LockedUntil TEXT)`);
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
    "CREATE TABLE TrnGatePass (GatePassId INTEGER PRIMARY KEY, GatePassNo TEXT, GuardId INTEGER, EditUsed INTEGER, IsActive INTEGER DEFAULT 1, Status TEXT, CreatedAt TEXT, InvoiceNo TEXT, InvoiceDate TEXT, VendorName TEXT, Amount REAL, OcrStatus TEXT, OcrRawText TEXT, InvoiceVerified INTEGER NOT NULL DEFAULT 0, DeleteReason TEXT, DeletedBy INTEGER, DeletedAt TEXT)",
  );
  db.run(
    "CREATE TABLE TrnGatePassPhoto (PhotoId INTEGER PRIMARY KEY, GatePassId INTEGER, FilePath TEXT, TakenAt TEXT, IsActive INTEGER DEFAULT 1)",
  );
  db.run(`CREATE TABLE TrnDump (DumpId INTEGER PRIMARY KEY AUTOINCREMENT, TypeKey TEXT, FileName TEXT,
    FilePath TEXT, FileSize INTEGER, FileHash TEXT, Status TEXT, Attempt INTEGER NOT NULL DEFAULT 0,
    ProcessingStartedAt TEXT, ErrorMessage TEXT, RowTotal INTEGER, PeriodFrom TEXT, PeriodTo TEXT,
    AccountLast4 TEXT, OpeningBalance REAL, ClosingBalance REAL, UploadedBy INTEGER,
    UploadedAt TEXT DEFAULT CURRENT_TIMESTAMP, CompletedAt TEXT, IsActive INTEGER DEFAULT 1,
    DeletedBy INTEGER, DeletedAt TEXT)`);
  db.run(
    "CREATE UNIQUE INDEX UX_TrnDump_File ON TrnDump (TypeKey, FileHash) WHERE FileHash IS NOT NULL AND IsActive = 1",
  );
  for (const type of Object.values(DUMP_TYPES).filter((t) => t.columns))
    db.run(
      `CREATE TABLE ${type.table} (RowId INTEGER PRIMARY KEY AUTOINCREMENT, DumpId INTEGER NOT NULL, ExcelRow INTEGER NOT NULL, IsActive INTEGER NOT NULL DEFAULT 1, ReplacedBy INTEGER, ${type.columns.map((c) => `${c.name}${c.required ? " NOT NULL" : ""}`).join(", ")})`,
    );
  for (const { table, columns } of Object.values(NORMALISED))
    db.run(
      `CREATE TABLE ${table} (Source, ${columns.map(([name]) => name).join(", ")})`,
    );
  db.run(
    "CREATE TABLE TrnReconReport (ReportId INTEGER PRIMARY KEY, FilesKey TEXT, DayKey TEXT, Report TEXT)",
  );
  db.run(
    `CREATE TABLE TrnReconInvoice (${COLUMNS.slice(1)
      .map((c) => c.name)
      .join(", ")}, [Print], PRIMARY KEY (BillNo))`,
  );
  db.run(
    "CREATE TABLE MstAppSetting (SettingKey TEXT PRIMARY KEY, SettingValue TEXT, UpdatedBy INTEGER)",
  );
  db.run(
    "CREATE TABLE MstStockUnit (UnitId INTEGER PRIMARY KEY AUTOINCREMENT, UnitCode TEXT UNIQUE, UnitName TEXT, AllowsDecimals INTEGER, IsActive INTEGER DEFAULT 1)",
  );
  db.run(
    "CREATE TABLE MstStockGroup (GroupId INTEGER PRIMARY KEY AUTOINCREMENT, GroupName TEXT UNIQUE, ShowInStockEntry INTEGER DEFAULT 1, IsActive INTEGER DEFAULT 1)",
  );
  db.run(
    "CREATE TABLE MstStockItem (ItemId INTEGER PRIMARY KEY AUTOINCREMENT, GroupId INTEGER, ItemName TEXT UNIQUE, SkuCode TEXT, UnitId INTEGER, Price REAL, PcsPerCase INTEGER, IsActive INTEGER DEFAULT 1)",
  );
  db.run(
    "CREATE TABLE TrnStockCount (CountId INTEGER PRIMARY KEY AUTOINCREMENT, CountNo TEXT UNIQUE, CountDate TEXT, SubmittedBy INTEGER, SubmittedAt TEXT DEFAULT CURRENT_TIMESTAMP, ItemCount INTEGER, TotalAmount REAL, IsActive INTEGER DEFAULT 1, VoidReason TEXT, VoidedBy INTEGER, VoidedAt TEXT)",
  );
  db.run(
    "CREATE TABLE TrnStockCountLine (LineId INTEGER PRIMARY KEY AUTOINCREMENT, CountId INTEGER, ItemId INTEGER, ItemName TEXT, GroupName TEXT, UnitCode TEXT, Price REAL, Quantity REAL, Amount REAL)",
  );
  db.run(
    "CREATE TABLE TrnStockCountCounter (CountYear INTEGER PRIMARY KEY, LastNo INTEGER)",
  );
  db.run(`INSERT INTO MstStockUnit (UnitCode, UnitName, AllowsDecimals, IsActive) VALUES
    ('KG', 'Kilogram', 1, 1), ('G', 'Gram', 1, 1), ('LTR', 'Litre', 1, 1),
    ('ML', 'Millilitre', 1, 1), ('PCS', 'Pieces', 0, 1), ('MTRS', 'Metre', 1, 1)`);
  db.run(`INSERT INTO MstPage VALUES ${PAGE_ROWS}`);
  db.run(`INSERT INTO MstRole VALUES ${ROLE_ROWS}`);
  db.run(`INSERT INTO MapRolePage VALUES ${ROLE_PAGE_ROWS}`);
  db.run(`INSERT INTO MstUser (UserId, Name, Mobile, Role, Username, IsActive) VALUES
    (1, 'admin', '9000000001', 'Admin', 'admin', 1),
    (2, 'office', '9000000002', 'OfficeStaff', 'office', 1),
    (3, 'despatch', '9000000003', 'Despatch', 'despatch', 1),
    (4, 'guard A', '9000000004', 'Guard', NULL, 1),
    (5, 'guard B', '9000000005', 'Guard', NULL, 1),
    (6, 'gone', '9000000006', 'Admin', 'gone', 0),
    (9, 'super', '9000000009', 'SuperAdmin', 'super', 1)`);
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

function fakeStockCount(params) {
  const itemIds = Object.keys(params)
    .filter((key) => /^Item\d+$/.test(key))
    .map((key) => params[key]);
  if (itemIds.length) {
    const marks = itemIds.map(() => "?").join(", ");
    const hit = db
      .query(
        `SELECT 1 AS n FROM TrnStockCountLine l
         JOIN TrnStockCount c ON c.CountId = l.CountId
         WHERE c.IsActive = 1 AND substr(c.CountDate, 1, 10) = ?
           AND l.ItemId IN (${marks})`,
      )
      .get(params.CountDate, ...itemIds);
    if (hit)
      throw Object.assign(new Error("Already counted"), { number: 50011 });
  }
  const year = params.Year;
  if (
    !db
      .query("SELECT 1 AS n FROM TrnStockCountCounter WHERE CountYear = ?")
      .get(year)
  )
    db.run(
      "INSERT INTO TrnStockCountCounter (CountYear, LastNo) VALUES (?, 0)",
      [year],
    );
  db.run(
    "UPDATE TrnStockCountCounter SET LastNo = LastNo + 1 WHERE CountYear = ?",
    [year],
  );
  const last = db
    .query("SELECT LastNo FROM TrnStockCountCounter WHERE CountYear = ?")
    .get(year).LastNo;
  const CountNo = `PSE/${year}/${String(last).padStart(4, "0")}`;
  const row = db
    .query(
      `INSERT INTO TrnStockCount
         (CountNo, CountDate, SubmittedBy, ItemCount, TotalAmount, IsActive)
       VALUES (?, ?, ?, ?, ?, 1) RETURNING CountId`,
    )
    .get(
      CountNo,
      params.CountDate,
      params.UserId,
      params.ItemCount,
      params.TotalAmount,
    );
  writes.push("INSERT stock count");
  return { CountId: row.CountId, CountNo };
}

/** T-SQL → SQLite for the few differences these queries use. Gate pass reads are left empty. */
function run(sql, params = {}) {
  // COMPRESS((... FOR JSON PATH)) AS Data and DECOMPRESS(@x): gzipped UTF-16 JSON.
  const packed =
    /COMPRESS\(\((SELECT[\s\S]+?) FOR JSON PATH, INCLUDE_NULL_VALUES\)\) AS Data/;
  const inner = packed.exec(sql)?.[1];
  if (inner) {
    const list = run(inner);
    const Data =
      list.length ?
        gzipSync(Buffer.from(JSON.stringify(list), "utf16le"))
      : null;
    return run(sql.replace(packed, "NULL AS Data"), params).map((row) => ({
      ...row,
      Data,
    }));
  }
  if (/DECOMPRESS/.test(sql)) {
    sql = sql.replace(/CAST\(DECOMPRESS\((@\w+)\) AS nvarchar\(max\)\)/g, "$1");
    params = { ...params, Rows: gunzipSync(params.Rows).toString("utf16le") };
  }
  // The gate pass number batch is T-SQL only; stand in for it (the real one runs end to end).
  if (/MERGE/.test(sql)) return [newPass(params.GuardId)];
  if (/vimpact:stock-count/.test(sql)) return [fakeStockCount(params)];
  const statements = sql
    .replace(/dbo\./g, "")
    // OPENJSON is SQLite's json_each, one column at a time.
    .replace(
      /SELECT ([\w[\], ]+) FROM OPENJSON\((@\w+)\) WITH \([^;]+\)/g,
      (_, names, json) =>
        `SELECT ${names
          .replace(/[[\]]/g, "")
          .split(", ")
          .map((name) => `json_extract(value, '$.${name}')`)
          .join(", ")} FROM json_each(${json})`,
    )
    .replace(/ WITH \(INDEX\(\w+\)\)/g, "")
    .replace(/\bLEN\(/g, "length(")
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
    .replace(
      /CONVERT\(varchar\(10\), ((?:M(?:IN|AX)\()?[\w.]+\)?), 23\)/g,
      "substr($1, 1, 10)",
    )
    // Dates in uploaded rows are already stored as the text SQL Server would return.
    .replace(
      /CONVERT\(varchar\(\d+\), ((?:M(?:IN|AX)\()?[\w.]+\)?), (?:23|120)\)/g,
      "$1",
    )
    .replace(
      /DATEADD\(second, (-?\d+), GETDATE\(\)\)/g,
      "datetime('now', '$1 seconds')",
    )
    .replace(/--[^\n]*/g, "")
    .replace(/GETDATE\(\)/g, "CURRENT_TIMESTAMP")
    .replace(/OUTPUT INSERTED\.(UserId|DumpId|Attempt|CountId)\b/i, "")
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
    const missing = statement.match(
      /^IF NOT EXISTS \(([\s\S]+)\)\s+(INSERT[\s\S]+)$/i,
    );
    if (missing) {
      const used = Object.fromEntries(
        [...missing[1].matchAll(/@(\w+)/g)].map(([, n]) => [
          n,
          params[n] ?? null,
        ]),
      );
      if (!db.query(missing[1].replace(/@(\w+)/g, "$$$1")).all(used).length) {
        const insertUsed = Object.fromEntries(
          [...missing[2].matchAll(/@(\w+)/g)].map(([, n]) => [
            n,
            params[n] ?? null,
          ]),
        );
        db.query(missing[2].replace(/@(\w+)/g, "$$$1")).run(insertUsed);
        writes.push(missing[2]);
      }
      continue;
    }
    if (/^(UPDATE|INSERT|DELETE)/i.test(statement)) writes.push(statement);
    if (failure?.pattern.test(statement) && failure.after-- === 0) {
      failure = null;
      throw new Error("connection lost");
    }
    const used = Object.fromEntries(
      Object.entries(params).filter(([name]) =>
        new RegExp(`@${name}\\b`).test(statement),
      ),
    );
    for (const name of Object.keys(used))
      if (used[name] === undefined) used[name] = null;
      else if (used[name] instanceof Date)
        used[name] = used[name].toISOString().replace("T", " ").slice(0, 19);
    const returning = /OUTPUT INSERTED\.(DumpId|Attempt|CountId)\b/i.exec(
      sql,
    )?.[1];
    const wantsReturning = returning && /^(INSERT|UPDATE)/i.test(statement);
    const prepared = db.query(
      statement.replace(/@(\w+)/g, "$$$1") +
        (wantsReturning ? ` RETURNING ${returning}` : ""),
    );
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
    if (interruption?.pattern.test(statement)) {
      const { act } = interruption;
      interruption = null;
      act();
    }
    if (/^\s*SELECT/i.test(statement) || wantsReturning) rows = result;
    if (/OUTPUT INSERTED\.UserId/i.test(sql) && /^INSERT/i.test(statement))
      rows = [db.query("SELECT last_insert_rowid() AS UserId").get()];
  }
  run.changed = changed;
  return rows;
}

/** Stands in for SQL Server's bulk load with ordinary inserts, in a few steps. */
const FAKE_BULK_STEP = 50;
async function fakeBulkInsert(table, columns, rows) {
  await pause();
  const names = columns.map((c) => c.name);
  for (let start = 0; start < rows.length; start += FAKE_BULK_STEP) {
    const params = {};
    const values = rows.slice(start, start + FAKE_BULK_STEP).map((row, r) => {
      const marks = row.map((value, c) => {
        params[`b${r}_${c}`] = value;
        return `@b${r}_${c}`;
      });
      return `(${marks.join(", ")})`;
    });
    run(
      `INSERT INTO dbo.${table} (${names.join(", ")}) VALUES ${values.join(", ")}`,
      params,
    );
  }
}

mock.module("../src/db/index.js", () => ({
  bulkInsert: fakeBulkInsert,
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
  dumpUploadUrl: async (path) => `http://storage.invalid/put/${path}`,
  dumpSize: async (path) => dumpFiles.get(path)?.length ?? null,
  dumpRead: async (path) => dumpFiles.get(path),
  dumpDownloadUrl: async (path, fileName) =>
    `http://storage.invalid/get/${path}?name=${encodeURIComponent(fileName)}`,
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
export const base = `http://127.0.0.1:${server.address().port}`;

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
