// Creating a pass: reserve a number, take the photos, then publish.
import path from "node:path";

import { config } from "../../config/index.js";
import { execute, queryFirst } from "../../db/index.js";
import { MSG_SAVED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { getStorage } from "../storage/index.js";
import { getPass, ownPass } from "./ownership.js";

async function createGatePassRow(guardId) {
  const sql = `
    DECLARE @Today DATE = CAST(GETDATE() AS DATE);
    DECLARE @Seq INT;
    DECLARE @SeqTable TABLE (LastNo INT);

    MERGE dbo.TrnGatePassCounter WITH (HOLDLOCK) AS target
    USING (SELECT @Today AS CounterDate) AS src
    ON target.CounterDate = src.CounterDate
    WHEN MATCHED THEN
        UPDATE SET LastNo = LastNo + 1
    WHEN NOT MATCHED THEN
        INSERT (CounterDate, LastNo) VALUES (@Today, 1)
    OUTPUT inserted.LastNo INTO @SeqTable;

    SELECT @Seq = LastNo FROM @SeqTable;

    DECLARE @No VARCHAR(12) = CONCAT(FORMAT(@Today, 'ddMMyy'), RIGHT('000' + CAST(@Seq AS VARCHAR(3)), 3));

    INSERT INTO dbo.TrnGatePass (GatePassNo, GuardId, Status, CreatedAt, EditUsed, IsActive)
    OUTPUT INSERTED.GatePassId, INSERTED.GatePassNo
    VALUES (@No, @GuardId, 'uploading', GETDATE(), 0, 0);`;

  const row = await queryFirst(sql, { GuardId: guardId });
  return { gatePassId: row.GatePassId, gatePassNo: row.GatePassNo };
}

/** Waiting for its photos: hidden from every list until publishPass runs. */
const isUploading = (pass) => pass.Status === "uploading";

/**
 * Record the photos and make the pass visible, in one transaction. Only an
 * uploading pass changes, so a repeated or parallel call cannot add photos twice.
 */
async function publishPass(gatePassId, paths) {
  const inserts = paths.map(
    (_, i) =>
      `INSERT INTO dbo.TrnGatePassPhoto (GatePassId, FilePath, TakenAt, IsActive)
       SELECT GatePassId, @Path${i}, GETDATE(), 1 FROM dbo.TrnGatePass
       WHERE GatePassId = @GatePassId AND Status = 'publishing';`,
  );
  await execute(
    [
      "SET XACT_ABORT ON; BEGIN TRANSACTION;",
      // Takes the row lock first, so a second caller waits and then finds nothing to do.
      "UPDATE dbo.TrnGatePass SET Status = 'publishing' WHERE GatePassId = @GatePassId AND Status = 'uploading';",
      ...inserts,
      "UPDATE dbo.TrnGatePass SET Status = 'queued', IsActive = 1 WHERE GatePassId = @GatePassId AND Status = 'publishing';",
      "COMMIT TRANSACTION;",
    ].join("\n"),
    {
      GatePassId: gatePassId,
      ...Object.fromEntries(paths.map((path, i) => [`Path${i}`, path])),
    },
  );
}

/**
 * Reserve a pass number and return upload links. The pass stays hidden until
 * completeGatePass. Pass the earlier id on a retry to reuse the same pass.
 */
export async function initiateGatePass(
  guardId,
  photoCount = 1,
  retryId = null,
) {
  const count = Math.max(1, Math.min(20, Number(photoCount) || 1));
  const storage = getStorage(); // before reserving, so a setup problem uses no number

  let pass = retryId == null ? null : await getPass(retryId);
  if (pass && Number(pass.GuardId) !== Number(guardId)) pass = null;
  if (pass && !isUploading(pass) && pass.IsActive) {
    return succeeded({
      gatePassId: pass.GatePassId,
      gatePassNo: pass.GatePassNo,
      alreadySubmitted: true,
    });
  }
  const { gatePassId, gatePassNo } =
    pass && isUploading(pass) ?
      { gatePassId: pass.GatePassId, gatePassNo: pass.GatePassNo }
    : await createGatePassRow(guardId);

  const uploadUrls = [];
  for (let i = 1; i <= count; i++) {
    const fileName = `${i}.jpg`;
    const up = await storage.getUploadPresignedUrl(
      gatePassNo,
      fileName,
      "image/jpeg",
    );
    uploadUrls.push({
      index: i,
      fileName,
      relativePath: up.relativePath,
      uploadUrl: up.uploadUrl,
    });
  }

  return succeeded({ gatePassId, gatePassNo, uploadUrls });
}

export async function completeGatePass(gatePassId, guardId, photos = []) {
  const { pass, error } = await ownPass(gatePassId, guardId);
  if (error) return error;
  const saved = succeeded({ gatePassId, status: "queued" }, MSG_SAVED);
  if (!isUploading(pass)) {
    // The reply to an earlier call may have been lost; a deleted pass stays deleted.
    return pass.IsActive ? saved : refused("This gate pass was deleted.");
  }

  const paths = (Array.isArray(photos) ? photos : [])
    .map((item) => (typeof item === "string" ? item : item?.relativePath))
    .filter(Boolean);
  if (!paths.length) return refused("A gate pass needs at least one photo.");

  // Only files inside this pass's own folder, so no other pass's photo or outside URL.
  const prefix = `/${config.photo.urlPrefix}/${pass.GatePassNo}/`;
  const isOwnFile = (path) =>
    typeof path === "string" &&
    path.startsWith(prefix) &&
    /^[\w-]+\.(jpe?g|png|webp)$/i.test(path.slice(prefix.length));
  if (paths.length > 20 || !paths.every(isOwnFile))
    return refused("Invalid photo path.");

  const storage = getStorage();
  const found = await Promise.all(paths.map((path) => storage.exists(path)));
  if (!found.every(Boolean))
    return refused("A photo did not finish uploading. Please try again.");

  await publishPass(gatePassId, [...new Set(paths)]);
  return saved;
}

export async function submitGatePass(guardId, photos) {
  const files = photos.filter((photo) => photo.size > 0);
  if (!files.length || files.length !== photos.length)
    return refused("A gate pass needs at least one photo.");

  const storage = getStorage();
  const { gatePassId, gatePassNo } = await createGatePassRow(guardId);

  // If storing any photo fails, the pass is never published.
  const paths = [];
  for (const [i, photo] of files.entries()) {
    const ext = path.extname(photo.originalname || "") || ".jpg";
    paths.push(
      await storage.writePhoto(gatePassNo, `${i + 1}${ext}`, photo.buffer),
    );
  }
  await publishPass(gatePassId, paths);

  return succeeded({ gatePassId, gatePassNo, status: "queued" }, MSG_SAVED);
}
