import { Router } from "express";

import { requireAuth } from "../middleware/auth.js";
import { toClientAccess } from "../services/accessService.js";
import { OFFICE_APP } from "../utils/constants.js";
import { ok } from "../utils/response.js";

const router = Router();

router.get(
  "/",
  requireAuth((access) => access.appType === OFFICE_APP),
  (req, res) => ok(res, toClientAccess(req.user)),
);

export default router;
