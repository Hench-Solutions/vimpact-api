// A guard deleting a pass or one of its photos.
import { execute, query, queryFirst } from "../../db/index.js";
import { MSG_DELETED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { getStorage } from "../storage/index.js";
import { ownPass } from "./ownership.js";

export async function deleteGatePass(gatePassId, guardId) {
  const { error } = await ownPass(gatePassId, guardId);
  if (error) return error;

  const photos = await query(
    `SELECT FilePath FROM dbo.TrnGatePassPhoto WHERE GatePassId = @GatePassId AND IsActive = 1`,
    { GatePassId: gatePassId },
  );
  const storage = getStorage(); // before changing anything, so a setup problem stops here
  const rows = await execute(
    `UPDATE dbo.TrnGatePassPhoto SET IsActive = 0 WHERE GatePassId = @GatePassId;
     UPDATE dbo.TrnGatePass SET IsActive = 0 WHERE GatePassId = @GatePassId;`,
    { GatePassId: gatePassId },
  );

  // Files last: if the update had failed, the pass would still need them.
  for (const row of photos.recordset || []) {
    if (row.FilePath) {
      try {
        await storage.deleteByRelativePath(row.FilePath);
      } catch (err) {
        console.warn("[storage] delete failed:", row.FilePath, err?.message);
      }
    }
  }

  return rows > 0 ?
      succeeded(null, MSG_DELETED)
    : refused("Gate pass not found.");
}

export async function deletePhoto(gatePassId, photoId, guardId) {
  const { error } = await ownPass(gatePassId, guardId);
  if (error) return error;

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
