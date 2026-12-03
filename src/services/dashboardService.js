import { query, queryFirst } from "../db/index.js";
import { GUARD_ROLE, PAGES } from "../utils/constants.js";
import { viewerOffset } from "../utils/listFilters.js";
import { succeeded } from "../utils/response.js";
import { listPassPage } from "./gatePassService.js";

const DAYS = 7;

const isoDayBefore = (today, ago) => {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ago);
  return date.toISOString().slice(0, 10);
};

/** Days are the viewer's calendar days; times are stored on the database clock. */
async function gatePassSummary(offset) {
  const [totals, perDay, recent] = await Promise.all([
    queryFirst(
      `SELECT CONVERT(varchar(10), DATEADD(minute, @Tz, GETDATE()), 23) AS Today,
         COUNT(*) AS Total,
         SUM(CASE WHEN InvoiceNo IS NULL THEN 1 ELSE 0 END) AS AwaitingInvoice
       FROM dbo.TrnGatePass WHERE IsActive = 1`,
      { Tz: offset },
    ),
    query(
      `SELECT DaysAgo, COUNT(*) AS Cnt
       FROM (SELECT DATEDIFF(day, DATEADD(minute, @Tz, CreatedAt), DATEADD(minute, @Tz, GETDATE())) AS DaysAgo
             FROM dbo.TrnGatePass WHERE IsActive = 1) d
       WHERE DaysAgo >= 0 AND DaysAgo < ${DAYS}
       GROUP BY DaysAgo`,
      { Tz: offset },
    ),
    listPassPage({ page: 1, pageSize: 5 }),
  ]);
  const counts = new Map(
    (perDay.recordset || []).map((r) => [Number(r.DaysAgo), Number(r.Cnt)]),
  );
  const daily = Array.from({ length: DAYS }, (_, i) => {
    const ago = DAYS - 1 - i;
    return {
      date: isoDayBefore(totals.Today, ago),
      count: counts.get(ago) ?? 0,
    };
  });
  return {
    today: daily.at(-1).count,
    last7Days: daily.reduce((sum, d) => sum + d.count, 0),
    total: Number(totals.Total || 0),
    awaitingInvoice: Number(totals.AwaitingInvoice || 0),
    daily,
    recent: recent.items,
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
export async function getDashboard(access, tz) {
  const has = (key) => access.pages.some((page) => page.key === key);
  const responseObj = {};
  if (has(PAGES.gatePassEntries))
    responseObj.gatePasses = await gatePassSummary(viewerOffset(tz));
  if (has(PAGES.users)) responseObj.users = await userSummary();
  return succeeded(responseObj);
}
