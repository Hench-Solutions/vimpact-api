// Reads a BUSY Stock Status file (or a simple masters sheet) and writes the
// items, groups and units it lists. It does not save a stock entry.
import * as XLSX from "xlsx";

import { execute, query } from "../db/index.js";
import { realDay } from "../utils/listFilters.js";
import { DumpFileError } from "./dumps/errors.js";
import { checkWorkbookSize, MAX_ROWS, tooManyRows } from "./dumps/readDump.js";
import { bit, canonicalUnit } from "./stockQty.js";

const MAX_DETAILS = 10;
const HEADING_SEARCH = 40;
const MAX_DUMP_QTY = 1e13;
const HIDDEN_GROUPS = new Set(["fixed asset", "general"]);

const tidy = (value) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

function sheetGrid(bytes) {
  const book = XLSX.read(bytes, { type: "buffer", dense: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: true,
    defval: null,
  });
}

function findHeadings(grid) {
  const limit = Math.min(grid.length, HEADING_SEARCH);
  for (let i = 0; i < limit; i++) {
    const cells = (grid[i] || []).map(tidy);
    const named =
      (cells.includes("item details") || cells.includes("item name")) &&
      cells.includes("parent group") &&
      cells.includes("unit");
    if (named) return { row: i, cells };
  }
  return null;
}

const col = (cells, names) => cells.findIndex((c) => names.includes(c));

/** "As On : 27-12-2026" in the letterhead, as YYYY-MM-DD. */
function asOnDate(grid) {
  for (const row of grid.slice(0, 10)) {
    const text = (row || []).map((cell) => String(cell ?? "")).join(" ");
    const match = /as on\s*:\s*(\d{2})-(\d{2})-(\d{4})/i.exec(text);
    if (match) return realDay(`${match[3]}-${match[2]}-${match[1]}`);
  }
  return null;
}

async function loadMasters() {
  const [units, groups, items] = (
    await Promise.all([
      query(`SELECT * FROM dbo.MstStockUnit`),
      query(`SELECT * FROM dbo.MstStockGroup`),
      query(`SELECT ItemId, ItemName FROM dbo.MstStockItem`),
    ])
  ).map((result) => result.recordset);
  return {
    units: new Map(units.map((u) => [u.UnitCode, u])),
    // Names match the unique keys: trim, collapse spaces, ignore case.
    groups: new Map(groups.map((g) => [tidy(g.GroupName), g])),
    items: new Map(items.map((i) => [tidy(i.ItemName), i])),
  };
}

function failFile(message, details = []) {
  throw new DumpFileError(message, details.slice(0, MAX_DETAILS));
}

/**
 * Rows ready to save on a Stock Status upload, or DumpFileError if the file
 * cannot update masters. Unknown units refuse the file whole. Other columns
 * are ignored.
 */
export async function readStockDump(bytes, { maxRows = MAX_ROWS } = {}) {
  checkWorkbookSize(bytes);
  let grid;
  try {
    grid = sheetGrid(bytes);
  } catch {
    failFile("The file could not be read as Excel.");
  }
  const headings = findHeadings(grid);
  if (!headings)
    failFile(
      "The headings for this file type were not found on the first sheet. Check the chosen type.",
      ["Expected: Item Details (or Item name) | Parent Group | Unit"],
    );
  const { cells } = headings;
  const nameAt = col(cells, ["item details", "item name"]);
  const groupAt = col(cells, ["parent group"]);
  const unitAt = col(cells, ["unit"]);
  const skuAt = col(cells, ["sku code", "sku code (optional)"]);
  const qtyAt = col(cells, ["qty.", "qty"]);
  // The item rows, without blank lines and the Total line.
  const indexes = [];
  for (let i = headings.row + 1; i < grid.length; i++) {
    const line = grid[i] || [];
    const itemName = String(line[nameAt] ?? "").trim();
    const groupName = String(line[groupAt] ?? "").trim();
    if (!itemName && !groupName) continue;
    if (tidy(groupName) === "total" || tidy(itemName) === "total") continue;
    indexes.push(i);
  }
  if (indexes.length > maxRows) throw tooManyRows(indexes.length, maxRows);
  const masters = await loadMasters();
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (const i of indexes) {
    const line = grid[i];
    const excelRow = i + 1;
    const itemName = String(line[nameAt] ?? "").trim();
    const groupName = String(line[groupAt] ?? "").trim();
    if (!itemName) {
      errors.push(`Row ${excelRow}: Item name is missing.`);
      continue;
    }
    if (itemName.length > 200) {
      errors.push(`Row ${excelRow}: Item name is too long.`);
      continue;
    }
    if (!groupName) {
      errors.push(`Row ${excelRow}: ${itemName}: parent group is missing.`);
      continue;
    }
    if (groupName.length > 100) {
      errors.push(`Row ${excelRow}: ${itemName}: parent group is too long.`);
      continue;
    }
    if (seen.has(tidy(itemName))) {
      errors.push(`Row ${excelRow}: ${itemName} is listed twice in the file.`);
      continue;
    }
    seen.add(tidy(itemName));
    // A unit added in Stock Masters is known by its own code.
    const unitCode =
      canonicalUnit(line[unitAt]) ??
      String(line[unitAt] ?? "")
        .trim()
        .toUpperCase();
    const unit = masters.units.get(unitCode);
    if (!unit || !bit(unit.IsActive)) {
      errors.push(
        `Row ${excelRow}: ${itemName}: unit ${line[unitAt] ?? ""} is not a known unit.`,
      );
      continue;
    }
    const sku = skuAt >= 0 ? String(line[skuAt] ?? "").trim() || null : null;
    if (sku && sku.length > 50) {
      errors.push(`Row ${excelRow}: ${itemName}: SKU is too long.`);
      continue;
    }
    let quantity = null;
    const qtyText = qtyAt >= 0 ? String(line[qtyAt] ?? "").trim() : "";
    if (qtyText) {
      const n = Number(qtyText.replace(/,/g, ""));
      // Only shown in the upload's rows, so it is fitted to the column.
      if (Math.abs(n) < MAX_DUMP_QTY) quantity = Math.round(n * 1000) / 1000;
    }
    rows.push({
      ExcelRow: excelRow,
      ItemName: itemName,
      GroupName: groupName,
      UnitCode: unitCode,
      SkuCode: sku,
      Quantity: quantity,
      // A file with no SKU column leaves the SKUs already known.
      keepSku: skuAt < 0,
    });
  }
  if (errors.length) failFile("Some values could not be read.", errors);
  if (!rows.length) failFile("The file has no item rows.");
  const day = asOnDate(grid);
  return {
    rows,
    summary: { periodFrom: day, periodTo: day },
  };
}

const ITEM_SHAPE =
  "ItemId int, GroupId int, GroupName nvarchar(100), ItemName nvarchar(200), SkuCode nvarchar(50), UnitId int";
const ITEM_COLUMNS = "ItemId, GroupId, GroupName, ItemName, SkuCode, UnitId";
const itemsIn = (param) =>
  `(SELECT ${ITEM_COLUMNS} FROM OPENJSON(${param}) WITH (${ITEM_SHAPE})) j`;
/** A group this file adds is found by its name. */
const GROUP_OF =
  "COALESCE(j.GroupId, (SELECT g.GroupId FROM dbo.MstStockGroup g WHERE g.GroupName = j.GroupName))";

/**
 * Adds new groups and items, and updates items already known by name: all of
 * them or none, in one trip however long the file.
 */
export async function applyStockMasters(rows) {
  const masters = await loadMasters();
  const newGroups = new Map(
    rows
      .filter((row) => !masters.groups.has(tidy(row.GroupName)))
      .map((row) => [tidy(row.GroupName), row.GroupName]),
  );
  const adds = [];
  const updates = [];
  for (const row of rows) {
    const key = tidy(row.GroupName);
    const unit = masters.units.get(row.UnitCode);
    const known = masters.items.get(tidy(row.ItemName));
    const item = {
      ItemId: known?.ItemId ?? null,
      GroupId: masters.groups.get(key)?.GroupId ?? null,
      GroupName: newGroups.get(key) ?? null,
      ItemName: row.ItemName,
      SkuCode: row.SkuCode,
      UnitId: unit.UnitId,
    };
    (known ? updates : adds).push(item);
  }
  const statements = [];
  const params = {};
  if (newGroups.size) {
    params.Groups = JSON.stringify(
      [...newGroups.values()].map((name) => ({
        GroupName: name,
        ShowInStockEntry: HIDDEN_GROUPS.has(tidy(name)) ? 0 : 1,
      })),
    );
    statements.push(`INSERT INTO dbo.MstStockGroup (GroupName, ShowInStockEntry, IsActive)
       SELECT GroupName, ShowInStockEntry, 1
       FROM (SELECT GroupName, ShowInStockEntry FROM OPENJSON(@Groups) WITH (GroupName nvarchar(100), ShowInStockEntry int)) g;`);
  }
  if (updates.length) {
    params.Updates = JSON.stringify(updates);
    // The later file wins: matching masters take its values and stay active.
    statements.push(`UPDATE dbo.MstStockItem
       SET GroupId = ${GROUP_OF}, UnitId = j.UnitId, ${rows[0].keepSku ? "" : "SkuCode = j.SkuCode, "}IsActive = 1
       FROM ${itemsIn("@Updates")}
       WHERE MstStockItem.ItemId = j.ItemId;`);
  }
  if (adds.length) {
    params.Adds = JSON.stringify(adds);
    statements.push(`INSERT INTO dbo.MstStockItem (GroupId, ItemName, SkuCode, UnitId)
       SELECT ${GROUP_OF}, j.ItemName, j.SkuCode, j.UnitId
       FROM ${itemsIn("@Adds")};`);
  }
  if (!statements.length) return;
  await execute(
    `SET XACT_ABORT ON; BEGIN TRANSACTION;
     ${statements.join("\n")}
     COMMIT TRANSACTION;`,
    params,
  );
}
