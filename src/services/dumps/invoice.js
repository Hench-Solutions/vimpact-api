// The BUSY voucher exports (sales, purchase). A voucher's first item line carries
// its date, bill number, party and more; its other lines leave those blank. The
// Total line closes the list and proves no line is missing.
import { isBlank } from "./cells.js";
import { DumpFileError } from "./errors.js";

const filled = (row) => row.some((cell) => !isBlank(cell));

/**
 * Which rows are item lines, each filled in with its invoice's cells, and the
 * Total line (null where the type does not need one and the file has none).
 * Writes the filled-in lines back into `grid`.
 * `cells`: how many leading columns a voucher's later lines leave blank.
 */
export function readInvoices(
  grid,
  headingRow,
  columns,
  { cells, totalRequired, totalIn = "ItemDetails" },
) {
  const at = (name) => columns.findIndex((c) => c.name === name);
  const end = grid.findIndex(
    (row, i) =>
      i > headingRow &&
      isBlank(row[at("BillNo")]) &&
      /^(grand\s*)?total$/i.test(String(row[at(totalIn)] ?? "").trim()),
  );
  if (end === -1 && totalRequired)
    throw new DumpFileError(
      "The Total line at the end is missing. Upload the complete export from BUSY.",
    );
  const stop = end === -1 ? grid.length : end;
  const late = grid.findIndex((row, i) => i > stop && filled(row));
  if (late !== -1)
    throw new DumpFileError(
      `Row ${late + 1}: there is a value below the Total line.`,
    );

  const rowIndexes = [];
  let invoice = null;
  for (let r = headingRow + 1; r < stop; r++) {
    const row = grid[r];
    if (!filled(row)) continue;
    if (isBlank(row[at("BillNo")]) && !invoice)
      throw new DumpFileError(
        `Row ${r + 1}: this item line has no invoice number above it.`,
      );
    if (!isBlank(row[at("BillNo")])) invoice = row.slice(0, cells);
    // A cell BUSY repeats on a later line is used from there on.
    invoice = Array.from({ length: cells }, (_, i) =>
      isBlank(row[i]) ? (invoice[i] ?? "") : row[i],
    );
    grid[r] = [...invoice, ...row.slice(cells)];
    rowIndexes.push(r);
  }
  return { rowIndexes, total: end === -1 ? null : grid[end] };
}

/** Each column the Total line sums must match the lines. */
export function checkInvoiceTotals(rows, { total }, columns, totals) {
  if (!total) return;
  for (const [name, scale] of totals) {
    const index = columns.findIndex((c) => c.name === name);
    if (typeof total[index] !== "number") continue; // BUSY left it blank
    const sum = rows.reduce(
      (s, row) => s + Math.round((row[name] ?? 0) * scale),
      0,
    );
    if (sum !== Math.round(total[index] * scale))
      throw new DumpFileError(
        `The ${columns[index].heading} values do not add up to the Total line. A line may be missing or changed.`,
      );
  }
}

/**
 * The sales export also lists returns (SR- vouchers), which have their own
 * upload, and may leave "AMT WITH GST" blank. Runs after the totals check, which
 * counts the returns. The GST is rounded on the invoice's running total, so its
 * lines add up to the reconciliation's figure to the paisa.
 */
export function salesInvoices(rows) {
  const sales = rows.filter((row) => !/^SR-/i.test(row.BillNo));
  if (!sales.length)
    throw new DumpFileError(
      "This file has only sales returns (SR-), no invoices. Upload it as Sales Return.",
    );
  const running = new Map();
  for (const row of sales) {
    if (row.AmountWithGst != null || row.Amount == null) continue;
    const before = running.get(row.BillNo) ?? 0;
    const after = before + Math.round(row.Amount * 100);
    running.set(row.BillNo, after);
    row.AmountWithGst = (withGst(after) - withGst(before)) / 100;
  }
  return sales;
}

const withGst = (cents) => Math.round((cents * 118) / 100);
