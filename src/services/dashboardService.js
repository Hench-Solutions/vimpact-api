import { queryFirst } from "../db/index.js";
import { GUARD_ROLE, PAGES } from "../utils/constants.js";
import { realDay, startOfDay, viewerOffset } from "../utils/listFilters.js";
import { succeeded } from "../utils/response.js";

/**
 * Gate passes not yet tagged with a BUSY purchase voucher, and since when.
 * filters: { from, to, tz }, the viewer's days the passes were made on.
 */
async function gatePassSummary(filters) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const offset = viewerOffset(filters.tz);
  const where = ["IsActive = 1"];
  const params = {};
  if (from) {
    where.push("CreatedAt >= @From");
    params.From = startOfDay(from, offset);
  }
  if (to) {
    where.push("CreatedAt < @Before");
    params.Before = startOfDay(to, offset, 1);
  }
  const row = await queryFirst(
    `SELECT COUNT(*) AS Total,
       SUM(CASE WHEN InvoiceVerified = 0 THEN 1 ELSE 0 END) AS Untagged,
       MIN(CASE WHEN InvoiceVerified = 0 THEN CreatedAt END) AS Oldest
     FROM dbo.TrnGatePass WHERE ${where.join(" AND ")}`,
    params,
  );
  return {
    total: Number(row.Total || 0),
    untagged: Number(row.Untagged || 0),
    oldest: row.Oldest ?? null,
  };
}

async function userSummary() {
  const row = await queryFirst(
    `SELECT COUNT(*) AS Active,
       SUM(CASE WHEN Role = @GuardRole THEN 1 ELSE 0 END) AS Guards
     FROM dbo.MstUser WHERE IsActive = 1`,
    { GuardRole: GUARD_ROLE },
  );
  return { active: Number(row.Active || 0), guards: Number(row.Guards || 0) };
}

/** Each section is included only if the role has the page behind it. */
export async function getDashboard(access, filters = {}) {
  const has = (key) => access.pages.some((page) => page.key === key);
  // Each section is its own trip to the database, so they run together.
  const [gatePasses, users] = await Promise.all([
    has(PAGES.gatePassEntries) ? gatePassSummary(filters) : null,
    has(PAGES.users) ? userSummary() : null,
  ]);
  const responseObj = {};
  if (gatePasses) responseObj.gatePasses = gatePasses;
  if (users) responseObj.users = users;
  return succeeded(responseObj);
}
