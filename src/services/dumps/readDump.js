// Turns an uploaded workbook into database rows, or says exactly why it cannot.
import * as XLSX from "xlsx";

import { checkStatement, readStatement } from "./bank.js";
import { readCell } from "./cells.js";
import { DumpFileError } from "./errors.js";
import { checkInvoiceTotals, readInvoices, salesInvoices } from "./invoice.js";
import { readyType } from "./types.js";

export { DumpFileError };

/**
 * Largest file accepted, and the most data rows one upload may hold. A file over
 * either is refused whole. Set from measurements against the function's 1 GB and
 * 60 s: 45,000 rows used about 580 MB and saved in seconds.
 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
// The old .xls format takes far more memory to read: worst case, a 10 MB one
// brought the reader to about 480 MB and a 16 MB one to 700 MB.
export const MAX_XLS_BYTES = 10 * 1024 * 1024;
export const XLS_TOO_BIG =
  "An .xls file can be at most 10 MB. Open it in Excel, save it as .xlsx and upload that.";
export const MAX_ROWS = 50_000;

// 45,000 rows of a report unzip to about 63 MB; at this limit, reading even
// millions of tiny cells stays near 550 MB.
const MAX_UNZIPPED_BYTES = 80 * 1024 * 1024;
const HEADING_SEARCH = 40;
const MAX_DETAILS = 10;

const tidy = (value) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b; // .xlsx
const isWorkbook = (bytes) =>
  isZip(bytes) || (bytes[0] === 0xd0 && bytes[1] === 0xcf); // .xls

/**
 * The size an .xlsx says it unzips to, read from the list at its end, so an
 * oversized one is refused before it fills the memory.
 */
function unzippedSize(bytes) {
  const zip = Buffer.from(bytes);
  const lowest = Math.max(0, zip.length - 65_557);
  for (let end = zip.length - 22; end >= lowest; end--) {
    if (zip.readUInt32LE(end) !== 0x06054b50) continue;
    let at = zip.readUInt32LE(end + 16);
    let total = 0;
    for (let left = zip.readUInt16LE(end + 10); left; left--) {
      if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) break;
      total += zip.readUInt32LE(at + 24);
      at +=
        46 +
        zip.readUInt16LE(at + 28) +
        zip.readUInt16LE(at + 30) +
        zip.readUInt16LE(at + 32);
    }
    return total;
  }
  return 0; // no list: the Excel reader will reject it
}

/** What a cell holds: "" if nothing, and an error (#N/A) kept as one. */
function cellValue(cell) {
  if (!cell || cell.t === "z") return "";
  if (cell.t === "e") return { excelError: cell.w ?? "#ERROR" };
  return cell.v ?? "";
}

const isEmpty = (value) => String(value).trim() === "";

/**
 * A sheet as { row index: cells up to its last value }, for rows that have one.
 * Built from the cells that exist, never from the size the sheet claims: that
 * can be far too large (leftover formatting) or too small (rows would be lost).
 */
function filledRows(sheet) {
  const rows = new Map();
  const data = sheet?.["!data"] ?? [];
  // Object.keys skips the gaps, so a stray cell far away costs nothing.
  for (const r of Object.keys(data)) {
    const values = [];
    for (const c of Object.keys(data[r] ?? [])) {
      const value = cellValue(data[r][c]);
      if (!isEmpty(value)) values[c] = value;
    }
    if (values.length)
      rows.set(
        Number(r),
        Array.from(values, (value) => value ?? ""),
      );
  }
  return rows;
}

const EMPTY_ROW = Object.freeze([]);

/** Refuses a workbook too large to open safely. */
export function checkWorkbookSize(bytes) {
  // Judged by its contents, so renaming it does not get round the limit.
  if (!isZip(bytes) && bytes.length > MAX_XLS_BYTES)
    throw new DumpFileError(XLS_TOO_BIG);
  if (isZip(bytes) && unzippedSize(bytes) > MAX_UNZIPPED_BYTES)
    throw new DumpFileError(
      "This workbook is too large once opened. Save only the report in a new file.",
    );
}

/**
 * The first sheet as rows of cells; grid[0] is Excel row 1. Refuses a workbook
 * with anything on another sheet, because only the first one is saved.
 */
function firstSheet(bytes) {
  const unreadable = () =>
    new DumpFileError("This file could not be opened as an Excel workbook.");
  if (!isWorkbook(bytes)) throw unreadable();
  checkWorkbookSize(bytes);
  let workbook;
  try {
    workbook = XLSX.read(bytes, {
      type: "buffer",
      dense: true,
      cellFormula: false,
      cellHTML: false,
    });
  } catch {
    throw unreadable();
  }
  const [first, ...others] = workbook.SheetNames;
  const extra = others.find((name) => filledRows(workbook.Sheets[name]).size);
  if (extra)
    throw new DumpFileError(
      `There is also data on the sheet "${extra}". Only one sheet is saved, so put all the rows on the first sheet, or upload each sheet as its own file.`,
    );
  const rows = filledRows(workbook.Sheets[first]);
  if (!rows.size) throw new DumpFileError("The first sheet is empty.");
  const length = Math.max(...rows.keys()) + 1;
  return Array.from({ length }, (_, r) => rows.get(r) ?? EMPTY_ROW);
}

export const tooManyRows = (found, maxRows) =>
  new DumpFileError(
    `This file has ${found} rows; one upload can hold at most ${maxRows}. Nothing was saved. Split it by date into smaller files.`,
  );

/** A value past the last heading has nowhere to be saved. */
function refuseUnheaded(grid, rowIndexes, columns) {
  const problems = [];
  for (const r of rowIndexes) {
    // A row ends at its last value, so being longer means there is one.
    if (grid[r].length <= columns.length) continue;
    const at = grid[r].findIndex(
      (value, c) => c >= columns.length && !isEmpty(value),
    );
    problems.push(
      `Row ${r + 1}: there is a value in column ${XLSX.utils.encode_col(at)}, which has no heading.`,
    );
    if (problems.length >= MAX_DETAILS) break;
  }
  if (problems.length)
    throw new DumpFileError(
      "Some values would be left out, so nothing was saved.",
      problems,
    );
}

/** The heading row's index and the columns this file has, after checking every heading in order. */
function findHeadings(grid, all) {
  const wanted = all.map((c) => tidy(c.heading));
  const index = grid.slice(0, HEADING_SEARCH).findIndex((row) => {
    const cells = new Set(row.map(tidy));
    return wanted.filter((w) => cells.has(w)).length > wanted.length / 2;
  });
  if (index === -1)
    throw new DumpFileError(
      "The headings for this file type were not found on the first sheet. Check the chosen type.",
      [`Expected: ${all.map((c) => c.heading).join(" | ")}`],
    );
  const cells = grid[index].map((c) => String(c).trim());
  const present = new Set(cells.map(tidy));
  const columns = all.filter(
    (c) => !c.optional || present.has(tidy(c.heading)),
  );
  let width = cells.length;
  while (width && !cells[width - 1]) width--;
  const details = [];
  for (let i = 0; i < Math.max(width, columns.length); i++) {
    const want = columns[i]?.heading;
    if (tidy(cells[i]) === tidy(want)) continue;
    const column = XLSX.utils.encode_col(i);
    details.push(
      !want ?
        `Column ${column}: "${cells[i]}" is not expected`
      : `Column ${column}: expected "${want}", found "${cells[i] ?? ""}"`,
    );
  }
  if (details.length)
    throw new DumpFileError(
      "The headings do not match this file type.",
      details.slice(0, MAX_DETAILS),
    );
  return { headingRow: index, columns };
}

/** Converts the cells of the given sheet rows; every problem names its row. */
function convert(grid, rowIndexes, columns) {
  const rows = [];
  const problems = [];
  for (const index of rowIndexes) {
    const row = { ExcelRow: index + 1 };
    columns.forEach((column, i) => {
      const { value, error } = readCell(grid[index][i] ?? "", column);
      if (error) problems.push(`Row ${index + 1}: ${column.heading} ${error}.`);
      else row[column.name] = value;
    });
    rows.push(row);
    if (problems.length >= MAX_DETAILS) break;
  }
  if (problems.length)
    throw new DumpFileError("Some values could not be read.", problems);
  return rows;
}

const filled = (row) => row.some((cell) => String(cell).trim() !== "");

/** First and last day found in one column. */
function period(rows, name) {
  const days = rows
    .map((row) => row[name]?.slice(0, 10))
    .filter(Boolean)
    .sort();
  return { periodFrom: days[0] ?? null, periodTo: days.at(-1) ?? null };
}

/**
 * { rows, summary } for a file of the given type.
 * Throws DumpFileError (message + details) if any part cannot be trusted:
 * a file is saved whole or not at all.
 */
export function readDump(typeKey, bytes, { maxRows = MAX_ROWS } = {}) {
  const type = readyType(typeKey);
  if (!type) throw new DumpFileError("This file type is not supported yet.");
  const grid = firstSheet(bytes);
  const { headingRow, columns } = findHeadings(grid, type.columns);

  const statement = typeKey === "bank" ? readStatement(grid, headingRow) : null;
  const invoices =
    type.vouchers ?
      readInvoices(grid, headingRow, columns, type.vouchers)
    : null;
  const indexes =
    (statement ?? invoices)?.rowIndexes ??
    grid.map((_, i) => i).filter((i) => i > headingRow && filled(grid[i]));
  if (!indexes.length)
    throw new DumpFileError("There are no rows below the headings.");
  if (indexes.length > maxRows) throw tooManyRows(indexes.length, maxRows);
  refuseUnheaded(grid, indexes, columns);

  let rows = convert(grid, indexes, columns);
  if (invoices)
    checkInvoiceTotals(rows, invoices, columns, type.vouchers.totals);
  if (typeKey === "invoice") rows = salesInvoices(rows);
  return {
    rows,
    summary:
      statement ?
        checkStatement(rows, statement)
      : period(rows, type.periodColumn),
  };
}
