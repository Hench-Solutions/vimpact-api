// Reads a BUSY Stock Status file (or a simple masters sheet) and writes the
// items, groups and prices it lists. It does not save a stock count.
import * as XLSX from "xlsx";

import { bulkInsert, execute, query, queryFirst } from "../db/index.js";
import { DumpFileError } from "./dumps/errors.js";
import {
  bit,
  canonicalUnit,
  HIDDEN_GROUPS,
  inferPcsPerCase,
  readPcsPerCase,
  readPrice,
} from "./stockQty.js";

const MAX_DETAILS = 10;
const HEADING_SEARCH = 40;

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
      cells.includes("unit") &&
      (cells.includes("price") || cells.includes("price per unit"));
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
    if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  }
  return null;
}

async function loadMasters() {
  const units = (await query(`SELECT * FROM dbo.MstStockUnit`)).recordset;
  const groups = (await query(`SELECT * FROM dbo.MstStockGroup`)).recordset;
  const items = (await query(`SELECT ItemId, ItemName FROM dbo.MstStockItem`))
    .recordset;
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
 * cannot update masters. Unknown units and unread prices refuse the file whole.
 */
export async function readStockDump(bytes) {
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
      ["Expected: Item Details (or Item name) | Parent Group | Unit | Price"],
    );
  const { cells } = headings;
  const nameAt = col(cells, ["item details", "item name"]);
  const groupAt = col(cells, ["parent group"]);
  const unitAt = col(cells, ["unit"]);
  const priceAt = col(cells, ["price", "price per unit"]);
  const skuAt = col(cells, ["sku code", "sku code (optional)"]);
  const packAt = col(cells, ["packaging qty.", "packaging qty", "pcs/case"]);
  const qtyAt = col(cells, ["qty.", "qty"]);
  const masters = await loadMasters();
  const rows = [];
  const errors = [];
  const seen = new Set();
  for (let i = headings.row + 1; i < grid.length; i++) {
    const line = grid[i] || [];
    const excelRow = i + 1;
    const itemName = String(line[nameAt] ?? "").trim();
    const groupName = String(line[groupAt] ?? "").trim();
    if (!itemName && !groupName) continue;
    if (tidy(groupName) === "total" || tidy(itemName) === "total") continue;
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
    if (seen.has(itemName)) {
      errors.push(`Row ${excelRow}: ${itemName} is listed twice in the file.`);
      continue;
    }
    seen.add(itemName);
    const unitCode = canonicalUnit(line[unitAt]);
    const unit = unitCode && masters.units.get(unitCode);
    if (!unit || !bit(unit.IsActive)) {
      errors.push(
        `Row ${excelRow}: ${itemName}: unit ${line[unitAt] ?? ""} is not a known unit.`,
      );
      continue;
    }
    const price = readPrice(line[priceAt] ?? 0);
    if (price.error) {
      errors.push(`Row ${excelRow}: ${itemName}: ${price.error}`);
      continue;
    }
    let pcs = null;
    if (packAt >= 0 && tidy(cells[packAt]) === "pcs/case") {
      const read = readPcsPerCase(line[packAt]);
      if (read.error) {
        errors.push(`Row ${excelRow}: ${itemName}: ${read.error}`);
        continue;
      }
      pcs = read.value;
    } else if (packAt >= 0) {
      pcs = inferPcsPerCase(line[packAt], qtyAt >= 0 ? line[qtyAt] : null);
    }
    const sku = skuAt >= 0 ? String(line[skuAt] ?? "").trim() || null : null;
    if (sku && sku.length > 50) {
      errors.push(`Row ${excelRow}: ${itemName}: SKU is too long.`);
      continue;
    }
    let quantity = null;
    if (qtyAt >= 0 && line[qtyAt] != null && line[qtyAt] !== "") {
      const n = Number(line[qtyAt]);
      quantity = Number.isFinite(n) ? n : null;
    }
    rows.push({
      ExcelRow: excelRow,
      ItemName: itemName,
      GroupName: groupName,
      UnitCode: unitCode,
      Price: price.value,
      SkuCode: sku,
      PcsPerCase: pcs,
      Quantity: quantity,
    });
    if (errors.length >= MAX_DETAILS) break;
  }
  if (errors.length) failFile("Some values could not be read.", errors);
  if (!rows.length) failFile("The file has no item rows.");
  const day = asOnDate(grid);
  return {
    rows,
    summary: { periodFrom: day, periodTo: day },
  };
}

/** Adds new groups and items, and updates items already known by name. */
export async function applyStockMasters(rows) {
  const masters = await loadMasters();
  const newGroups = [
    ...new Map(
      rows
        .filter((row) => !masters.groups.has(tidy(row.GroupName)))
        .map((row) => [tidy(row.GroupName), row.GroupName]),
    ).values(),
  ];
  for (const name of newGroups) {
    await execute(
      `INSERT INTO dbo.MstStockGroup (GroupName, ShowInStockEntry, IsActive)
       VALUES (@Name, @Show, 1)`,
      { Name: name, Show: HIDDEN_GROUPS.has(name) ? 0 : 1 },
    );
    const group = await queryFirst(
      `SELECT * FROM dbo.MstStockGroup WHERE GroupName = @Name`,
      { Name: name },
    );
    masters.groups.set(tidy(name), group);
  }
  const adds = [];
  const updates = [];
  for (const row of rows) {
    const group = masters.groups.get(tidy(row.GroupName));
    const unit = masters.units.get(row.UnitCode);
    const known = masters.items.get(tidy(row.ItemName));
    if (!known) {
      adds.push([
        group.GroupId,
        row.ItemName,
        row.SkuCode,
        unit.UnitId,
        row.Price,
        row.PcsPerCase,
      ]);
      masters.items.set(tidy(row.ItemName), { ItemName: row.ItemName });
    } else {
      // The later file wins: matching masters take its values and stay active.
      updates.push({
        Id: known.ItemId,
        GroupId: group.GroupId,
        Sku: row.SkuCode,
        UnitId: unit.UnitId,
        Price: row.Price,
        Pcs: row.PcsPerCase,
      });
    }
  }
  // A full Stock Status file is hundreds of existing items; one trip each is too slow.
  const UPDATE_BATCH = 25;
  for (let i = 0; i < updates.length; i += UPDATE_BATCH) {
    await Promise.all(
      updates.slice(i, i + UPDATE_BATCH).map((row) =>
        execute(
          `UPDATE dbo.MstStockItem
           SET GroupId = @GroupId, SkuCode = @Sku, UnitId = @UnitId,
               Price = @Price, PcsPerCase = @Pcs, IsActive = 1
           WHERE ItemId = @Id`,
          row,
        ),
      ),
    );
  }
  if (adds.length)
    await bulkInsert(
      "MstStockItem",
      [
        { name: "GroupId", kind: "int", nullable: false },
        { name: "ItemName", kind: "text", nullable: false },
        { name: "SkuCode", kind: "text", nullable: true },
        { name: "UnitId", kind: "int", nullable: false },
        { name: "Price", kind: "money", nullable: false },
        { name: "PcsPerCase", kind: "qty", nullable: true },
      ],
      adds,
    );
}
