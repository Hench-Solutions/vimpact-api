import sql from 'mssql';
import { config } from '../config/index.js';

/**
 * Parse ADO.NET-style connection strings used by the .NET API into mssql config.
 * Example: Server=host;Database=db;User Id=u;Password=p;TrustServerCertificate=True;...
 */
export function parseConnectionString(connStr) {
  if (!connStr) throw new Error('DB_CONNECT is not configured.');

  const parts = {};
  for (const segment of connStr.split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const value = trimmed.slice(eq + 1).trim();
    parts[key] = value;
  }

  const server = parts.server || parts['data source'] || parts.address || parts.addr || parts.networkaddress;
  const database = parts.database || parts['initial catalog'];
  const user = parts['user id'] || parts.uid || parts.user;
  const password = parts.password || parts.pwd;
  const trust =
    String(parts.trustservercertificate || '').toLowerCase() === 'true' ||
    String(parts.trustservercertificate || '') === '1';
  const encryptRaw = parts.encrypt;
  const encrypt =
    encryptRaw === undefined
      ? true
      : String(encryptRaw).toLowerCase() === 'true' || encryptRaw === '1';
  const connectTimeout = Number(parts['connect timeout'] || parts.connectiontimeout || 30) * 1000;

  if (!server || !database) {
    throw new Error('DB_CONNECT must include Server and Database.');
  }

  return {
    server,
    database,
    user,
    password,
    options: {
      encrypt,
      trustServerCertificate: trust,
      enableArithAbort: true,
    },
    connectionTimeout: connectTimeout,
    requestTimeout: Math.max(connectTimeout, 60000),
    pool: {
      max: 5,
      min: 0,
      idleTimeoutMillis: 30000,
    },
  };
}

let poolPromise = null;

export function getPool() {
  if (!poolPromise) {
    const cfg = parseConnectionString(config.dbConnect);
    poolPromise = new sql.ConnectionPool(cfg)
      .connect()
      .catch((err) => {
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

export { sql };
