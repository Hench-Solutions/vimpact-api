import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import { labelLines, listLabelUploads } from "../services/dumps/labels.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
router.use(requirePage(PAGES.labels));

router.get("/uploads", async (req, res, next) => {
  try {
    return sendEnvelope(res, await listLabelUploads());
  } catch (err) {
    return next(err);
  }
});
router.get("/uploads/:id", async (req, res, next) => {
  try {
    return sendEnvelope(res, await labelLines(req.params.id));
  } catch (err) {
    return next(err);
  }
});

export default router;
