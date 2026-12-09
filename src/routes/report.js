import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  reconciliation,
  reconciliationWorking,
} from "../services/reconciliation/report.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
router.use(requirePage(PAGES.reconciliation));

router.post("/reconciliation", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliation(req.body ?? {}));
  } catch (err) {
    return next(err);
  }
});

router.post("/reconciliation/working", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliationWorking(req.body?.bill));
  } catch (err) {
    return next(err);
  }
});

export default router;
