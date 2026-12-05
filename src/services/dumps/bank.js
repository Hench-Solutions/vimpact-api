// The bank statement has a letterhead above its entries and a summary below.
// The summary and the running balance prove that no entry is missing or changed.
import { cents, fromDayFirst, isBlank } from "./cells.js";
import { DumpFileError } from "./errors.js";

const isRule = (row) =>
  row.every((cell) => isBlank(cell) || /^\*+$/.test(String(cell).trim()));
const looksDated = (cell) => /^\d{2}\/\d{2}\/\d{2}$/.test(String(cell).trim());
const label = (cell) => String(cell).trim().toLowerCase();

/** Values written under the named labels: { "debits": 12, ... } */
function under(grid, from, names) {
  for (let r = from; r < grid.length; r++) {
    const at = names.map((name) => grid[r].findIndex((c) => label(c) === name));
    if (at.some((i) => i === -1)) continue;
    const values = grid.slice(r + 1).find((row) => !isRule(row));
    if (!values) break;
    const found = names.map((name, i) => [name, values[at[i]]]);
    if (found.every(([, v]) => typeof v === "number"))
      return Object.fromEntries(found);
    break;
  }
  return null;
}

const incomplete = () =>
  new DumpFileError(
    "The statement summary at the end is missing or unreadable. Upload the complete statement as downloaded from the bank.",
  );

/** Which rows are entries, and what the letterhead and summary say. */
export function readStatement(grid, headingRow) {
  const end = grid.findIndex(
    (row, i) => i > headingRow && row.some((c) => /statement summary/i.test(c)),
  );
  if (end === -1) throw incomplete();

  const rowIndexes = [];
  const stray = [];
  for (let r = headingRow + 1; r < end; r++) {
    if (isRule(grid[r])) continue;
    if (looksDated(grid[r][0])) rowIndexes.push(r);
    else stray.push(`Row ${r + 1}: this is not a transaction line.`);
  }
  if (stray.length)
    throw new DumpFileError(
      "Some lines between the headings and the summary could not be read.",
      stray.slice(0, 10),
    );

  // The summary closes the statement: a dated entry after it would not be saved.
  const late = grid.findIndex(
    (row, i) =>
      i > end &&
      looksDated(row[0] ?? "") &&
      row.some((cell) => typeof cell === "number"),
  );
  if (late !== -1)
    throw new DumpFileError(
      `Row ${late + 1}: there is a transaction below the statement summary.`,
    );

  const totals = under(grid, end, [
    "opening balance",
    "debits",
    "credits",
    "closing bal",
  ]);
  const counts = under(grid, end, ["dr count", "cr count"]);
  if (!totals || !counts) throw incomplete();

  const top = grid.slice(0, headingRow).flat().join("\n");
  const range = /From\s*:\s*([\d/]+)\s*To\s*:\s*([\d/]+)/i.exec(top);
  const account = /Account No\s*:\s*([0-9Xx*]{4,})/i.exec(top);
  return {
    rowIndexes,
    totals,
    counts,
    periodFrom: range ? fromDayFirst(range[1]) : null,
    periodTo: range ? fromDayFirst(range[2]) : null,
    accountLast4: account ? account[1].slice(-4) : null,
  };
}

/** An amount in whole cents as the bank prints it: 5,799.75 */
const money = (inCents) =>
  (inCents / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const NOTHING_SAVED = " Nothing was saved.";

/**
 * Checks the entries against each other and the summary; returns the summary.
 * Each refusal names the figures that disagree, so the cause can be found.
 */
export function checkStatement(rows, statement) {
  const { totals, counts } = statement;
  const refuse = (message) => {
    throw new DumpFileError(message + NOTHING_SAVED);
  };

  let balance = cents(totals["opening balance"]);
  let debits = 0;
  let credits = 0;
  let debitCount = 0;
  let creditCount = 0;
  rows.forEach((row, i) => {
    const out = cents(row.Withdrawal ?? 0);
    const into = cents(row.Deposit ?? 0);
    balance += into - out;
    const stated = cents(row.ClosingBalance);
    if (balance !== stated)
      refuse(
        `Row ${row.ExcelRow}: the closing balance is ${money(stated)}, but ${i === 0 ? "the opening balance" : "the line before it"} and this line's amounts give ${money(balance)}. ${i === 0 ? "The statement's first line may be missing or changed." : "A line above it may be missing or changed."}`,
      );
    debits += out;
    credits += into;
    if (out) debitCount++;
    if (into) creditCount++;
  });
  const closing = cents(totals["closing bal"]);
  if (balance !== closing)
    refuse(
      `The last entry's balance is ${money(balance)}, but the statement summary's closing balance is ${money(closing)}. Lines may have been removed from the end or changed.`,
    );
  if (debits !== cents(totals.debits))
    refuse(
      `The withdrawals add up to ${money(debits)}, but the statement summary's Debits are ${money(cents(totals.debits))}.`,
    );
  if (credits !== cents(totals.credits))
    refuse(
      `The deposits add up to ${money(credits)}, but the statement summary's Credits are ${money(cents(totals.credits))}.`,
    );
  if (debitCount !== counts["dr count"] || creditCount !== counts["cr count"])
    refuse(
      `The file has ${plural(debitCount, "withdrawal")} and ${plural(creditCount, "deposit")}, but the statement summary counts ${counts["dr count"]} and ${counts["cr count"]}.`,
    );

  return {
    periodFrom: statement.periodFrom,
    periodTo: statement.periodTo,
    accountLast4: statement.accountLast4,
    openingBalance: totals["opening balance"],
    closingBalance: totals["closing bal"],
  };
}
