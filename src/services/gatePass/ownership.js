// A pass by id, and whether a guard owns it.
import { queryFirst } from "../../db/index.js";
import { refused } from "../../utils/response.js";

export async function getPass(gatePassId) {
  return queryFirst(
    `SELECT GatePassId, GatePassNo, GuardId, Status, IsActive
     FROM dbo.TrnGatePass WHERE GatePassId = @GatePassId`,
    { GatePassId: gatePassId },
  );
}

/** The pass if this guard owns it, otherwise the error to return. */
export async function ownPass(gatePassId, guardId) {
  const pass = await getPass(gatePassId);
  if (!pass) return { error: refused("Gate pass not found.") };
  if (Number(pass.GuardId) !== Number(guardId))
    return { error: refused("This gate pass does not belong to you.") };
  return { pass };
}
