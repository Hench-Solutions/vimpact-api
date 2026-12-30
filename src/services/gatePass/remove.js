// A guard deleting a pass or one of its photos, and the office hiding a pass.
import { execute, query, queryFirst } from "../../db/index.js";
import { MSG_DELETED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { getStorage } from "../storage/index.js";
import { ownPass } from "./ownership.js";

/** Saved once and hidden since. One the office hid keeps its photos. */
const isDeleted = (pass) => !pass.IsActive && pass.Status !== "uploading";

export async function deleteGatePass(gatePassId, guardId) {
  const { pass, error } = await ownPass(gatePassId, guardId);
  if (error) return error;
  if (isDeleted(pass)) return succeeded(null, MSG_DELETED);

  const photos = await query(
    `SELECT FilePath FROM dbo.TrnGatePassPhoto WHERE GatePassId = @GatePassId AND IsActive = 1`,
    { GatePassId: gatePassId },
  );
  const storage = getStorage(); // before changing anything, so a setup problem stops here
  // Both or neither: a live pass is never left without its photos.
  const rows = await execute(
    `SET XACT_ABORT ON; BEGIN TRANSACTION;
     UPDATE dbo.TrnGatePassPhoto SET IsActive = 0 WHERE GatePassId = @GatePassId;
     UPDATE dbo.TrnGatePass SET IsActive = 0 WHERE GatePassId = @GatePassId;
     COMMIT TRANSACTION;`,
    { GatePassId: gatePassId },
  );

  // Files last: if the update had failed, the pass would still need them.
  await Promise.all(
    (photos.recordset || [])
      .filter((row) => row.FilePath)
      .map(async (row) => {
        try {
          await storage.deleteByRelativePath(row.FilePath);
        } catch (err) {
          console.warn("[storage] delete failed:", row.FilePath, err?.message);
        }
      }),
  );

  return rows > 0 ?
      succeeded(null, MSG_DELETED)
    : refused("Gate pass not found.");
}

const MAX_REASON = 300; // the column's size

/** The office's delete: the pass is hidden with who and why; nothing is removed. */
export async function hideGatePass(gatePassId, userId, reason) {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) return refused("Enter a reason for deleting this gate pass.");
  if (why.length > MAX_REASON)
    return refused(`The reason can be at most ${MAX_REASON} characters.`);
  const rows = await execute(
    `UPDATE dbo.TrnGatePass
     SET IsActive = 0, DeleteReason = @Reason, DeletedBy = @UserId, DeletedAt = GETDATE()
     WHERE GatePassId = @GatePassId AND IsActive = 1`,
    { GatePassId: gatePassId, UserId: userId, Reason: why },
  );
  return rows > 0 ?
      succeeded(null, MSG_DELETED)
    : refused("Gate pass not found.");
}

export async function deletePhoto(gatePassId, photoId, guardId) {
  const { pass, error } = await ownPass(gatePassId, guardId);
  if (error) return error;
  if (isDeleted(pass)) return refused("This gate pass was deleted.");

  // A saved pass must keep a photo. Locking the pass row first stops two
  // parallel calls from removing the last two.
  const photo = await queryFirst(
    `SET XACT_ABORT ON; BEGIN TRANSACTION;
     UPDATE dbo.TrnGatePass SET EditUsed = EditUsed WHERE GatePassId = @GatePassId;
     UPDATE dbo.TrnGatePassPhoto SET IsActive = 0
     WHERE PhotoId = @PhotoId AND GatePassId = @GatePassId
       AND (SELECT COUNT(*) FROM dbo.TrnGatePassPhoto
            WHERE GatePassId = @GatePassId AND IsActive = 1) > 1;
     SELECT FilePath, IsActive FROM dbo.TrnGatePassPhoto
     WHERE PhotoId = @PhotoId AND GatePassId = @GatePassId;
     COMMIT TRANSACTION;`,
    { PhotoId: photoId, GatePassId: gatePassId },
  );

  if (!photo) return refused("Photo not found.");
  if (photo.IsActive) {
    return refused(
      "A gate pass needs at least one photo. Delete the whole entry instead.",
    );
  }
  const filePath = photo.FilePath;

  const storage = getStorage();
  try {
    await storage.deleteByRelativePath(filePath);
  } catch (err) {
    console.warn("[storage] delete failed:", filePath, err?.message);
  }

  await execute(
    `UPDATE dbo.TrnGatePass SET EditUsed = 1 WHERE GatePassId = @GatePassId`,
    {
      GatePassId: gatePassId,
    },
  );

  return succeeded(null, MSG_DELETED);
}
