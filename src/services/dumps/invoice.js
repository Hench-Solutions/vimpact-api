// The BUSY sales voucher export. An invoice's first item line carries its date,
// PO, docket, transporter, bill number and party; its other lines leave those
// blank. The Total line closes the list and proves no line is missing.
import { isBlank } from "./cells.js";
import { DumpFileError } from "./errors.js";

/** Date to Particulars: the columns an invoice's later lines leave blank. */
const INVOICE_CELLS = 6;
const TOTALS = [
  ["Boxes", 1],
  ["Quantity", 1000],
  ["Amount", 100],
  ["AmountWithGst", 100],
];

const filled = (row) => row.some((cell) => !isBlank(cell));

/**
 * Which rows are item lines, each filled in with its invoice's cells, and the
 * Total line. Writes the filled-in lines back into `grid`.
 */
export function readInvoices(grid, headingRow, columns) {
  const at = (name) => columns.findIndex((c) => c.name === name);
  const end = grid.findIndex(
    (row, i) =>
      i > headingRow &&
      isBlank(row[at("BillNo")]) &&
      /^(grand\s*)?total$/i.test(String(row[at("ItemDetails")] ?? "").trim()),
  );
  if (end === -1)
    throw new DumpFileError(
      "The Total line at the end is missing. Upload the complete export from BUSY.",
    );
  const late = grid.findIndex((row, i) => i > end && filled(row));
  if (late !== -1)
    throw new DumpFileError(
      `Row ${late + 1}: there is a value below the Total line.`,
    );

  const rowIndexes = [];
  let invoice = null;
  for (let r = headingRow + 1; r < end; r++) {
    const row = grid[r];
    if (!filled(row)) continue;
    if (isBlank(row[at("BillNo")]) && !invoice)
      throw new DumpFileError(
        `Row ${r + 1}: this item line has no invoice number above it.`,
      );
    if (!isBlank(row[at("BillNo")])) invoice = row.slice(0, INVOICE_CELLS);
    // A cell BUSY repeats on a later line is used from there on.
    invoice = Array.from({ length: INVOICE_CELLS }, (_, i) =>
      isBlank(row[i]) ? (invoice[i] ?? "") : row[i],
    );
    grid[r] = [...invoice, ...row.slice(INVOICE_CELLS)];
    rowIndexes.push(r);
  }
  return { rowIndexes, total: grid[end] };
}

/** Each column the Total line sums must match the lines. */
export function checkInvoiceTotals(rows, { total }, columns) {
  for (const [name, scale] of TOTALS) {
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
