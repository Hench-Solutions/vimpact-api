import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  addUser,
  listUsers,
  loginUser,
  resetPin,
  setUserActive,
  superAdminRefusal,
  updateUser,
} from "../services/usersService.js";
import { PAGES } from "../utils/constants.js";
import { refused, sendEnvelope } from "../utils/response.js";

const router = Router();
const usersPage = requirePage(PAGES.users);

// Login is the only public action; any other Mode, known or not, needs the Users page.
const usersPageUnlessLogin = (req, res, next) =>
  normalizeUserBody(req.body || {}).Mode === "Login" ?
    next()
  : usersPage(req, res, next);

router.post("/", usersPageUnlessLogin, async (req, res, next) => {
  try {
    const body = normalizeUserBody(req.body || {});
    if (body.Mode === "Login") {
      return sendEnvelope(res, await loginUser(body.Username, body.Password));
    }
    const refusal = await superAdminRefusal(body, req.user);
    if (refusal) return sendEnvelope(res, refused(refusal));
    if (body.Mode === "Add") {
      return sendEnvelope(res, await addUser(body));
    }
    if (body.Mode === "Update") {
      return sendEnvelope(res, await updateUser(body));
    }
    if (body.Mode === "ResetPin") {
      return sendEnvelope(res, await resetPin(body));
    }
    if (body.Mode === "SetActive") {
      // Who is acting comes from the token, never from the request body.
      return sendEnvelope(
        res,
        await setUserActive({ ...body, ActingUserId: req.user.userId }),
      );
    }
    return sendEnvelope(
      res,
      refused(
        `Unknown Mode '${body.Mode}'. Expected Add, Update, SetActive, ResetPin or Login.`,
        644,
      ),
    );
  } catch (err) {
    return next(err);
  }
});

router.get("/list", usersPage, async (req, res, next) => {
  try {
    return sendEnvelope(res, await listUsers(req.user));
  } catch (err) {
    return next(err);
  }
});

function normalizeUserBody(raw) {
  return {
    Mode: raw.Mode ?? raw.mode,
    UserId: raw.UserId ?? raw.userId,
    Name: raw.Name ?? raw.name ?? "",
    Mobile: raw.Mobile ?? raw.mobile ?? "",
    Role: raw.Role ?? raw.role ?? "",
    GateName: raw.GateName ?? raw.gateName,
    Designation: raw.Designation ?? raw.designation,
    Email: raw.Email ?? raw.email,
    Username: raw.Username ?? raw.username,
    Password: raw.Password ?? raw.password,
    IsActive: raw.IsActive ?? raw.isActive,
  };
}

export default router;
