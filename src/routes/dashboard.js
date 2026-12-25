import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import { getDashboard } from "../services/dashboardService.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();

router.get("/", requirePage(PAGES.dashboard), async (req, res) => {
  return sendEnvelope(res, await getDashboard(req.user, req.query.tz));
});

export default router;
