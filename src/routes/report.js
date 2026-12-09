import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import { reconciliation } from "../services/reconciliation/report.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
router.use(requirePage(PAGES.mis));

router.get("/reconciliation", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliation(req.query));
  } catch (err) {
    return next(err);
  }
});

export default router;
