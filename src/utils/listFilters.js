// Safe values for paged, filtered lists, whatever the address bar says.

const MAX_PAGE_SIZE = 1000;
const MAX_PAGE = 1_000_000; // keeps the row offset a number SQL accepts
const DEFAULT_PAGE_SIZE = 20;
const MINUTE_MS = 60_000;

const positiveInt = (value, fallback) => {
  const n = Math.floor(Number(value));
  return n >= 1 ? n : fallback;
};

export const paging = ({ page, pageSize } = {}) => ({
  page: Math.min(MAX_PAGE, positiveInt(page, 1)),
  pageSize: Math.min(MAX_PAGE_SIZE, positiveInt(pageSize, DEFAULT_PAGE_SIZE)),
});

export const searchText = (value) =>
  String(value ?? "")
    .trim()
    .slice(0, 100);

/** For "LIKE @x ESCAPE '!'": % _ [ are wildcards; match them as ordinary characters. */
export const likePattern = (text) => `%${text.replace(/[!%_[]/g, "!$&")}%`;

/** "YYYY-MM-DD" if it is a real day, else null. */
export function realDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""))) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ?
      value
    : null;
}

/** Minutes the viewer is ahead of the database clock (UTC). 0 if unusable. */
export function viewerOffset(value) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= -720 && minutes <= 840 ?
      minutes
    : 0;
}

/** The stored time at which the viewer's `day` (plus `add` days) begins. */
export function startOfDay(day, offset, add = 0) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + add);
  return new Date(date.getTime() - offset * MINUTE_MS);
}

/**
 * ORDER BY for the table heading the viewer chose, or null. sortable: { name:
 * SQL, or a list of SQL to order by in turn }, fixed text only. Blanks stay
 * last both ways; `tie` settles equals.
 */
export function sortOrder({ sort, dir } = {}, sortable, tie) {
  if (!Object.hasOwn(sortable, sort)) return null;
  const by = [sortable[sort]].flat();
  const way = dir === "down" ? " DESC" : "";
  return [
    `CASE WHEN ${by.at(-1)} IS NULL THEN 1 ELSE 0 END`,
    ...by.map((sql) => `${sql}${way}`),
    // SQL Server refuses the same column twice.
    !by.includes(tie) && `${tie}${way}`,
  ]
    .filter(Boolean)
    .join(", ");
}
