import { execute, query, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { likePattern, searchText } from "../utils/listFilters.js";
import { refused, succeeded } from "../utils/response.js";
import {
  bit,
  canonicalUnit,
  readPcsPerCase,
  readPrice,
  trim,
} from "./stockQty.js";

const DUPLICATE = [2627, 2601];

const unitOut = (row) => ({
  unitId: row.UnitId,
  unitCode: row.UnitCode,
  unitName: row.UnitName,
  allowsDecimals: bit(row.AllowsDecimals),
  isActive: bit(row.IsActive),
  itemCount: Number(row.ItemCount || 0),
});

const groupOut = (row) => ({
  groupId: row.GroupId,
  groupName: row.GroupName,
  showInStockEntry: bit(row.ShowInStockEntry),
  isActive: bit(row.IsActive),
  itemCount: Number(row.ItemCount || 0),
});

const itemOut = (row) => ({
  itemId: row.ItemId,
  itemName: row.ItemName,
  skuCode: row.SkuCode || null,
  groupId: row.GroupId,
  groupName: row.GroupName,
  unitId: row.UnitId,
  unitCode: row.UnitCode,
  allowsDecimals: bit(row.AllowsDecimals),
  price: Number(row.Price),
  pcsPerCase: row.PcsPerCase == null ? null : Number(row.PcsPerCase),
  isActive: bit(row.IsActive),
});

export async function listMasters(filters = {}) {
  const search = searchText(filters.search);
  const groupId = Number(filters.groupId || filters.group) || null;
  const inactive = String(filters.inactive ?? "") === "1";
  const units = await query(
    `SELECT u.UnitId, u.UnitCode, u.UnitName, u.AllowsDecimals, u.IsActive,
       (SELECT COUNT(*) FROM dbo.MstStockItem i WHERE i.UnitId = u.UnitId) AS ItemCount
     FROM dbo.MstStockUnit u ORDER BY u.UnitCode`,
  );
  const groups = await query(
    `SELECT g.GroupId, g.GroupName, g.ShowInStockEntry, g.IsActive,
       (SELECT COUNT(*) FROM dbo.MstStockItem i WHERE i.GroupId = g.GroupId) AS ItemCount
     FROM dbo.MstStockGroup g ORDER BY g.GroupName`,
  );
  const where = ["1 = 1"];
  const params = {};
  if (!inactive) where.push("i.IsActive = 1");
  if (groupId) {
    where.push("i.GroupId = @GroupId");
    params.GroupId = groupId;
  }
  if (search) {
    where.push(
      "(i.ItemName LIKE @Search ESCAPE '!' OR i.SkuCode LIKE @Search ESCAPE '!')",
    );
    params.Search = likePattern(search);
  }
  const items = await query(
    `SELECT i.ItemId, i.ItemName, i.SkuCode, i.GroupId, g.GroupName, i.UnitId,
       u.UnitCode, u.AllowsDecimals, i.Price, i.PcsPerCase, i.IsActive
     FROM dbo.MstStockItem i
     JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
     JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
     WHERE ${where.join(" AND ")}
     ORDER BY g.GroupName, i.ItemName`,
    params,
  );
  return succeeded({
    units: units.recordset.map(unitOut),
    groups: groups.recordset.map(groupOut),
    items: items.recordset.map(itemOut),
  });
}

async function unitById(id) {
  return queryFirst(`SELECT * FROM dbo.MstStockUnit WHERE UnitId = @Id`, {
    Id: id,
  });
}
async function groupById(id) {
  return queryFirst(`SELECT * FROM dbo.MstStockGroup WHERE GroupId = @Id`, {
    Id: id,
  });
}

function flag(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return bit(value) || value === "true" || value === true;
}

export async function saveMasters(body) {
  const mode = body.Mode ?? body.mode;
  if (mode === "AddUnit") return addUnit(body);
  if (mode === "UpdateUnit") return updateUnit(body);
  if (mode === "AddGroup") return addGroup(body);
  if (mode === "UpdateGroup") return updateGroup(body);
  if (mode === "AddItem") return addItem(body);
  if (mode === "UpdateItem") return updateItem(body);
  return refused(
    `Unknown Mode '${mode}'. Expected AddUnit, UpdateUnit, AddGroup, UpdateGroup, AddItem or UpdateItem.`,
    VALIDATION_ERROR,
  );
}

async function addUnit(body) {
  const code = trim(body.UnitCode ?? body.unitCode, 20);
  if (code.error) return refused(`Unit code ${code.error}.`, VALIDATION_ERROR);
  const canonical = canonicalUnit(code.value) || code.value.toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(canonical))
    return refused(
      "Unit code can use letters and numbers only.",
      VALIDATION_ERROR,
    );
  const name = trim(body.UnitName ?? body.unitName, 50);
  if (name.error) return refused(`Unit name ${name.error}.`, VALIDATION_ERROR);
  const allows = flag(body.AllowsDecimals ?? body.allowsDecimals, false);
  try {
    await execute(
      `INSERT INTO dbo.MstStockUnit (UnitCode, UnitName, AllowsDecimals, IsActive)
       VALUES (@Code, @Name, @Allows, 1)`,
      { Code: canonical, Name: name.value, Allows: allows ? 1 : 0 },
    );
  } catch (err) {
    if (DUPLICATE.includes(err.number))
      return refused("That unit code is already used.");
    throw err;
  }
  return succeeded(null, "Unit saved.");
}

async function updateUnit(body) {
  const id = Number(body.UnitId ?? body.unitId);
  const row = await unitById(id);
  if (!row) return refused("That unit was not found.");
  const name = trim(body.UnitName ?? body.unitName ?? row.UnitName, 50);
  if (name.error) return refused(`Unit name ${name.error}.`, VALIDATION_ERROR);
  const allows = flag(
    body.AllowsDecimals ?? body.allowsDecimals,
    bit(row.AllowsDecimals),
  );
  const active = flag(body.IsActive ?? body.isActive, bit(row.IsActive));
  if (!active) {
    const used = await queryFirst(
      `SELECT COUNT(*) AS Cnt FROM dbo.MstStockItem WHERE UnitId = @Id`,
      { Id: id },
    );
    if (Number(used.Cnt) > 0)
      return refused("This unit is on an item, so it cannot be made inactive.");
  }
  await execute(
    `UPDATE dbo.MstStockUnit
     SET UnitName = @Name, AllowsDecimals = @Allows, IsActive = @Active
     WHERE UnitId = @Id`,
    {
      Id: id,
      Name: name.value,
      Allows: allows ? 1 : 0,
      Active: active ? 1 : 0,
    },
  );
  return succeeded(null, "Unit saved.");
}

async function addGroup(body) {
  const name = trim(body.GroupName ?? body.groupName, 100);
  if (name.error) return refused(`Group name ${name.error}.`, VALIDATION_ERROR);
  const show = flag(body.ShowInStockEntry ?? body.showInStockEntry, true);
  try {
    await execute(
      `INSERT INTO dbo.MstStockGroup (GroupName, ShowInStockEntry, IsActive)
       VALUES (@Name, @Show, 1)`,
      { Name: name.value, Show: show ? 1 : 0 },
    );
  } catch (err) {
    if (DUPLICATE.includes(err.number))
      return refused("That group name is already used.");
    throw err;
  }
  return succeeded(null, "Group saved.");
}

async function updateGroup(body) {
  const id = Number(body.GroupId ?? body.groupId);
  const row = await groupById(id);
  if (!row) return refused("That group was not found.");
  const name = trim(body.GroupName ?? body.groupName ?? row.GroupName, 100);
  if (name.error) return refused(`Group name ${name.error}.`, VALIDATION_ERROR);
  const show = flag(
    body.ShowInStockEntry ?? body.showInStockEntry,
    bit(row.ShowInStockEntry),
  );
  const active = flag(body.IsActive ?? body.isActive, bit(row.IsActive));
  if (!active) {
    const used = await queryFirst(
      `SELECT COUNT(*) AS Cnt FROM dbo.MstStockItem WHERE GroupId = @Id`,
      { Id: id },
    );
    if (Number(used.Cnt) > 0)
      return refused(
        "This group still has items, so it cannot be made inactive.",
      );
  }
  try {
    await execute(
      `UPDATE dbo.MstStockGroup
       SET GroupName = @Name, ShowInStockEntry = @Show, IsActive = @Active
       WHERE GroupId = @Id`,
      { Id: id, Name: name.value, Show: show ? 1 : 0, Active: active ? 1 : 0 },
    );
  } catch (err) {
    if (DUPLICATE.includes(err.number))
      return refused("That group name is already used.");
    throw err;
  }
  return succeeded(null, "Group saved.");
}

async function readItemFields(body, current) {
  const name = trim(body.ItemName ?? body.itemName ?? current?.ItemName, 200);
  if (name.error) return { error: `Item name ${name.error}.` };
  const skuRaw = body.SkuCode ?? body.skuCode ?? current?.SkuCode ?? "";
  const sku = String(skuRaw ?? "").trim();
  if (sku.length > 50)
    return { error: "SKU code is longer than 50 characters." };
  const groupId = Number(body.GroupId ?? body.groupId ?? current?.GroupId);
  const unitId = Number(body.UnitId ?? body.unitId ?? current?.UnitId);
  const group = await groupById(groupId);
  const unit = await unitById(unitId);
  if (!group) return { error: "Choose a parent group." };
  if (!unit) return { error: "Choose a unit." };
  const changingGroup = !current || groupId !== current.GroupId;
  const changingUnit = !current || unitId !== current.UnitId;
  if (changingGroup && !bit(group.IsActive))
    return { error: "That parent group is inactive." };
  if (changingUnit && !bit(unit.IsActive))
    return { error: "That unit is inactive." };
  const price = readPrice(body.Price ?? body.price ?? current?.Price);
  if (price.error) return price;
  const pcs = readPcsPerCase(
    body.PcsPerCase ?? body.pcsPerCase ?? current?.PcsPerCase,
  );
  if (pcs.error) return pcs;
  const active = flag(
    body.IsActive ?? body.isActive,
    current ? bit(current.IsActive) : true,
  );
  return {
    name: name.value,
    sku: sku || null,
    groupId,
    unitId,
    price: price.value,
    pcs: pcs.value,
    active,
  };
}

async function addItem(body) {
  const fields = await readItemFields(body);
  if (fields.error) return refused(fields.error, VALIDATION_ERROR);
  try {
    await execute(
      `INSERT INTO dbo.MstStockItem
         (GroupId, ItemName, SkuCode, UnitId, Price, PcsPerCase, IsActive)
       VALUES (@GroupId, @Name, @Sku, @UnitId, @Price, @Pcs, 1)`,
      {
        GroupId: fields.groupId,
        Name: fields.name,
        Sku: fields.sku,
        UnitId: fields.unitId,
        Price: fields.price,
        Pcs: fields.pcs,
      },
    );
  } catch (err) {
    if (DUPLICATE.includes(err.number))
      return refused("That item name is already used.");
    throw err;
  }
  return succeeded(null, "Item saved.");
}

async function updateItem(body) {
  const id = Number(body.ItemId ?? body.itemId);
  const current = await queryFirst(
    `SELECT * FROM dbo.MstStockItem WHERE ItemId = @Id`,
    { Id: id },
  );
  if (!current) return refused("That item was not found.");
  const fields = await readItemFields(body, current);
  if (fields.error) return refused(fields.error, VALIDATION_ERROR);
  try {
    await execute(
      `UPDATE dbo.MstStockItem
       SET GroupId = @GroupId, ItemName = @Name, SkuCode = @Sku, UnitId = @UnitId,
           Price = @Price, PcsPerCase = @Pcs, IsActive = @Active
       WHERE ItemId = @Id`,
      {
        Id: id,
        GroupId: fields.groupId,
        Name: fields.name,
        Sku: fields.sku,
        UnitId: fields.unitId,
        Price: fields.price,
        Pcs: fields.pcs,
        Active: fields.active ? 1 : 0,
      },
    );
  } catch (err) {
    if (DUPLICATE.includes(err.number))
      return refused("That item name is already used.");
    throw err;
  }
  return succeeded(null, "Item saved.");
}
