import { waitUntil } from "@vercel/functions";
import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  cancelUpload,
  deleteDump,
  initiateUpload,
  startProcessing,
} from "../services/dumps/uploads.js";
import {
  fileLink,
  filledRows,
  getDump,
  listDumps,
  listRecords,
  listRows,
  listTypes,
} from "../services/dumps/views.js";
import {
  ADMIN_ROLE,
  FORBIDDEN,
  MSG_FORBIDDEN,
  PAGES,
  SUPER_ADMIN_ROLE,
} from "../utils/constants.js";
import { fail, sendEnvelope, validationError } from "../utils/response.js";

const router = Router();
/** The page lets a role upload and read; deleting is for Admin alone. */
const canDelete = (user) =>
  user.role === ADMIN_ROLE || user.role === SUPER_ADMIN_ROLE;
router.use(requirePage(PAGES.dataUploads));

const reply = (handler) => async (req, res, next) => {
  try {
    return sendEnvelope(res, await handler(req));
  } catch (err) {
    return next(err);
  }
};

router.get(
  "/types",
  reply(() => listTypes()),
);
router.get(
  "/list",
  reply((req) => listDumps(req.query, canDelete(req.user))),
);
router.get(
  "/records",
  reply((req) => listRecords(req.query)),
);
router.get(
  "/:id",
  reply((req) => getDump(req.params.id, canDelete(req.user))),
);
router.get(
  "/:id/rows",
  reply((req) => listRows(req.params.id, req.query)),
);
router.get(
  "/:id/filled",
  reply((req) => filledRows(req.params.id)),
);
router.get(
  "/:id/file",
  reply((req) => fileLink(req.params.id)),
);

router.post("/", async (req, res, next) => {
  try {
    const { Mode, DumpId } = req.body ?? {};
    switch (Mode) {
      case "Initiate":
        return sendEnvelope(
          res,
          await initiateUpload(req.user.userId, req.body),
        );
      case "Complete":
      case "Retry": {
        const { reply: answer, job } = await startProcessing(DumpId);
        // Complete replies now and waitUntil keeps the Vercel function running.
        // Retry does the work before replying, so it still gets a file saved
        // if the host ever stops work that outlives its reply.
        if (job && Mode === "Retry") await job();
        else if (job) waitUntil(job().catch((err) => console.error(err)));
        return sendEnvelope(res, answer);
      }
      case "Delete":
        if (!canDelete(req.user)) return fail(res, FORBIDDEN, MSG_FORBIDDEN);
        return sendEnvelope(res, await deleteDump(req.user.userId, DumpId));
      case "Cancel":
        return sendEnvelope(res, await cancelUpload(req.user.userId, DumpId));
      default:
        return validationError(
          res,
          "Unknown Mode. Expected Initiate, Complete, Retry, Cancel or Delete.",
        );
    }
  } catch (err) {
    return next(err);
  }
});

export default router;
