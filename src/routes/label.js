import { waitUntil } from "@vercel/functions";
import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  invoiceUploadStatus,
  isInvoiceUpload,
  labelInvoices,
} from "../services/dumps/labels.js";
import {
  cancelUpload,
  initiateUpload,
  startProcessing,
} from "../services/dumps/uploads.js";
import { PAGES } from "../utils/constants.js";
import { refused, sendEnvelope, validationError } from "../utils/response.js";

const router = Router();
router.use(requirePage(PAGES.labels));

const reply = (handler) => async (req, res, next) => {
  try {
    return sendEnvelope(res, await handler(req));
  } catch (err) {
    return next(err);
  }
};

router.get(
  "/invoices",
  reply((req) => labelInvoices(req.query)),
);

router.get(
  "/upload/:id",
  reply((req) => invoiceUploadStatus(req.params.id)),
);

/** A file chosen on this screen is also saved as an invoice upload. */
router.post("/upload", async (req, res, next) => {
  try {
    const { Mode, DumpId } = req.body ?? {};
    switch (Mode) {
      case "Initiate":
        return sendEnvelope(
          res,
          await initiateUpload(req.user.userId, {
            ...req.body,
            TypeKey: "invoice",
          }),
        );
      case "Complete": {
        if (!(await isInvoiceUpload(DumpId)))
          return sendEnvelope(res, refused("Upload not found."));
        const { reply: answer, job } = await startProcessing(DumpId);
        if (job) waitUntil(job().catch((err) => console.error(err)));
        return sendEnvelope(res, answer);
      }
      case "Cancel":
        return sendEnvelope(res, await cancelUpload(req.user.userId, DumpId));
      default:
        return validationError(
          res,
          "Unknown Mode. Expected Initiate, Complete or Cancel.",
        );
    }
  } catch (err) {
    return next(err);
  }
});

export default router;
