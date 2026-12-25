import { queryFirst } from "../db/index.js";
import { GUARD_ROLE, PAGES } from "../utils/constants.js";
import { succeeded } from "../utils/response.js";

/** Gate passes not yet tagged with a BUSY purchase voucher, and since when. */
async function gatePassSummary() {
  const row = await queryFirst(
    `SELECT COUNT(*) AS Total,
       SUM(CASE WHEN InvoiceVerified = 0 THEN 1 ELSE 0 END) AS Untagged,
       MIN(CASE WHEN InvoiceVerified = 0 THEN CreatedAt END) AS Oldest
     FROM dbo.TrnGatePass WHERE IsActive = 1`,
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
export async function getDashboard(access) {
  const has = (key) => access.pages.some((page) => page.key === key);
  // Each section is its own trip to the database, so they run together.
  const [gatePasses, users] = await Promise.all([
    has(PAGES.gatePassEntries) ? gatePassSummary() : null,
    has(PAGES.users) ? userSummary() : null,
  ]);
  const responseObj = {};
  if (gatePasses) responseObj.gatePasses = gatePasses;
  if (users) responseObj.users = users;
  return succeeded(responseObj);
}
