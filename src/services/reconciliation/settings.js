// The day limits the office can change: how long a wait is before it is
// "IRN Pending" or "Payment Due".
import { execute, query } from "../../db/index.js";
import { MSG_SAVED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { DEFAULT_DAYS, IRN_DAYS } from "./build.js";

/** Past IRN_DAYS an invoice is "IRN missing", so a pending limit must be below it. */
const LIMITS = [
  ["irnDays", "IRN days", IRN_DAYS - 1],
  ["paymentDays", "Payment days", 365],
];

/** The saved limits; the usual ones where nothing was saved or the table is missing. */
export async function waitDays() {
  const days = { ...DEFAULT_DAYS };
  try {
    const { recordset } = await query(
      "SELECT SettingKey, SettingValue FROM dbo.MstAppSetting WHERE SettingKey IN ('irnDays', 'paymentDays')",
    );
    for (const { SettingKey, SettingValue } of recordset || [])
      days[SettingKey] = Number(SettingValue);
  } catch (err) {
    console.error("Day limits unavailable, using the usual ones:", err.message);
  }
  return days;
}

export async function saveWaitDays(body, userId) {
  const params = { UserId: userId };
  for (const [key, label, max] of LIMITS) {
    const value = body?.[key];
    if (!Number.isInteger(value) || value < 1 || value > max)
      return refused(`${label} must be a whole number from 1 to ${max}.`);
    params[key] = String(value);
  }
  await execute(
    `SET XACT_ABORT ON; BEGIN TRAN;
     DELETE FROM dbo.MstAppSetting WHERE SettingKey IN ('irnDays', 'paymentDays');
     INSERT INTO dbo.MstAppSetting (SettingKey, SettingValue, UpdatedBy)
     VALUES ('irnDays', @irnDays, @UserId), ('paymentDays', @paymentDays, @UserId);
     COMMIT`,
    params,
  );
  return succeeded(null, MSG_SAVED);
}
