import { Router } from "express";

import { requireAuth, requirePage } from "../middleware/auth.js";
import {
  addRole,
  deleteRole,
  listPages,
  listRoles,
  updateRole,
} from "../services/roleService.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope, validationError } from "../utils/response.js";

const router = Router();
const manageRoles = requirePage(PAGES.roles);
// The Users screen needs the role list too.
const readRoles = requireAuth((access) =>
  access.pages.some((p) => p.key === PAGES.roles || p.key === PAGES.users),
);

const handle = (action) => async (req, res, next) => {
  try {
    return sendEnvelope(res, await action(req.body || {}, req.user));
  } catch (err) {
    return next(err);
  }
};

router.get(
  "/list",
  readRoles,
  handle((_, user) => listRoles(user)),
);
router.get(
  "/pages",
  manageRoles,
  handle((_, user) => listPages(user)),
);

const ACTIONS = { Add: addRole, Update: updateRole, Delete: deleteRole };

router.post("/", manageRoles, (req, res, next) => {
  const mode = req.body?.Mode;
  if (!Object.hasOwn(ACTIONS, mode)) {
    return validationError(res, "Mode must be Add, Update or Delete.");
  }
  return handle(ACTIONS[mode])(req, res, next);
});

export default router;
