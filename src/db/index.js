import net from "node:net";

import sql from "mssql";

import { config } from "../config/index.js";

function isTruthy(value) {
  const v = String(value ?? "").toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

function parseServerAndPort(raw) {
  let host = String(raw || "").trim();
  if (host.toLowerCase().startsWith("tcp:")) host = host.slice(4).trim();

  let port;

  // Server=host,1433 (ADO.NET)
  const comma = host.lastIndexOf(",");
  if (comma !== -1) {
    const maybePort = Number(host.slice(comma + 1).trim());
    if (Number.isFinite(maybePort) && maybePort > 0) {
      port = maybePort;
      host = host.slice(0, comma).trim();
    }
  } else if (host.startsWith("[") && host.includes("]:")) {
    // [IPv6]:port
    const end = host.indexOf("]:");
    const maybePort = Number(host.slice(end + 2).trim());
    if (Number.isFinite(maybePort) && maybePort > 0) {
      port = maybePort;
      host = host.slice(1, end);
    }
  } else if (!net.isIP(host)) {
    // hostname:port (not bare IPv4/IPv6)
    const colon = host.lastIndexOf(":");
    if (colon !== -1) {
      const maybePort = Number(host.slice(colon + 1).trim());
      if (Number.isFinite(maybePort) && maybePort > 0) {
        port = maybePort;
        host = host.slice(0, colon).trim();
      }
    }
  }

  return { server: host, port };
}

/** Trim, drop BOM, strip outer quotes (dashboards store values literally). */
function normalizeConnectionString(connStr) {
  let s = String(connStr ?? "")
    .replace(/^\uFEFF/, "")
    .trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** Parse ADO.NET-style connection strings into mssql config. */
export function parseConnectionString(connStr) {
  if (!connStr) throw new Error("DB_CONNECT is not configured.");

  const normalized = normalizeConnectionString(connStr);
  if (!normalized) throw new Error("DB_CONNECT is not configured.");

  const parts = {};
  for (const segment of normalized.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const value = trimmed.slice(eq + 1).trim();
    parts[key] = value;
  }

  const rawServer =
    parts.server ||
    parts["data source"] ||
    parts.address ||
    parts.addr ||
    parts.networkaddress;
  const { server, port } = parseServerAndPort(rawServer);
  const database = parts.database || parts["initial catalog"];
  const user = parts["user id"] || parts.uid || parts.user;
  const password = parts.password || parts.pwd;

  const encrypt = parts.encrypt === undefined ? true : isTruthy(parts.encrypt);
  const trust =
    parts.trustservercertificate === undefined ?
      false
    : isTruthy(parts.trustservercertificate);

  const connectTimeout =
    Number(parts["connect timeout"] || parts.connectiontimeout || 30) * 1000;

  if (!server || !database) {
    throw new Error(
      "DB_CONNECT must include Server (or Data Source) and Database (or Initial Catalog). If set in a dashboard, paste without outer quotes; check the value was not truncated.",
    );
  }

  const options = {
    encrypt,
    trustServerCertificate: trust,
    enableArithAbort: true,
  };

  // Node TLS rejects servername=IP; tedious still passes the host unless overridden.
  // A non-IP placeholder is safe when trustServerCertificate is enabled (typical for IP SQL hosts).
  if (net.isIP(server)) {
    options.serverName = "mssql";
    if (parts.trustservercertificate === undefined) {
      options.trustServerCertificate = true;
    }
  }

  const cfg = {
    server,
    database,
    user,
    password,
    options,
    connectionTimeout: connectTimeout,
    requestTimeout: Math.max(connectTimeout, 60000),
    pool: {
      max: 5,
      min: 0,
      // Opening a connection to a remote database takes seconds, so keep it.
      idleTimeoutMillis: 5 * 60_000,
    },
    // The default runs "SELECT 1" before every query, doubling each round trip.
    validateConnection: "socket",
  };

  if (port) cfg.port = port;

  return cfg;
}

let poolPromise = null;

export function getPool() {
  if (!poolPromise) {
    const cfg = parseConnectionString(config.dbConnect);
    poolPromise = new sql.ConnectionPool(cfg).connect().catch((err) => {
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

export async function query(sqlText, params = {}) {
  const pool = await getPool();
  const request = pool.request();
  for (const [key, value] of Object.entries(params)) {
    request.input(key, value);
  }
  return request.query(sqlText);
}

export async function queryFirst(sqlText, params = {}) {
  const result = await query(sqlText, params);
  return result.recordset?.[0] ?? null;
}

export async function execute(sqlText, params = {}) {
  const result = await query(sqlText, params);
  const affected = result.rowsAffected || [];
  return affected.reduce((sum, n) => sum + (Number(n) || 0), 0);
}

export async function executeScalar(sqlText, params = {}) {
  const row = await queryFirst(sqlText, params);
  if (!row) return null;
  const values = Object.values(row);
  return values.length ? values[0] : null;
}

/** Column kinds bulkInsert accepts, as SQL Server types. */
const BULK_TYPES = {
  int: () => sql.Int,
  qty: () => sql.Int,
  text: () => sql.NVarChar(200),
  long: () => sql.NVarChar(1000),
  money: () => sql.Decimal(18, 2),
  decimal: () => sql.Decimal(18, 3),
  date: () => sql.Date,
  bankdate: () => sql.Date,
  datetime: () => sql.DateTime2(0),
};
const DATE_KINDS = new Set(["date", "bankdate", "datetime"]);

/** "YYYY-MM-DD[ HH:mm:ss]" as that same time in UTC, which the driver stores unchanged. */
const asUtc = (text) =>
  new Date(
    `${text.replace(" ", "T")}${text.length === 10 ? "T00:00:00" : ""}Z`,
  );

/**
 * Sends many rows to one table in a single trip (SQL Server's bulk load), all or
 * none. `columns` are { name, kind, nullable }; each row is an array in that
 * order. The table name must be fixed text, never user input.
 */
export async function bulkInsert(tableName, columns, rows) {
  const pool = await getPool();
  const table = new sql.Table(`dbo.${tableName}`);
  table.create = false;
  for (const { name, kind, nullable } of columns)
    table.columns.add(name, BULK_TYPES[kind](), { nullable });
  for (const row of rows)
    table.rows.add(
      ...row.map((value, i) =>
        value != null && DATE_KINDS.has(columns[i].kind) ? asUtc(value) : value,
      ),
    );
  // checkConstraints keeps the foreign keys checked, and needs no extra rights.
  await pool.request().bulk(table, { checkConstraints: true, keepNulls: true });
}

export { sql };
