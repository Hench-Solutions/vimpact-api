import { Router } from "express";

import {
  addUser,
  listUsers,
  loginUser,
  setUserActive,
  updateUser,
} from "../services/usersService.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();

router.post("/", async (req, res, next) => {
  try {
    const body = normalizeUserBody(req.body || {});
    if (body.Mode === "Login") {
      return sendEnvelope(res, await loginUser(body.Username, body.Password));
    }
    if (body.Mode === "Add") {
      return sendEnvelope(res, await addUser(body));
    }
    if (body.Mode === "Update") {
      return sendEnvelope(res, await updateUser(body));
    }
    if (body.Mode === "SetActive") {
      return sendEnvelope(res, await setUserActive(body));
    }
    return sendEnvelope(res, {
      errorObj: [
        {
          errorCode: 644,
          errorMessage: `Unknown Mode '${body.Mode}'. Expected Add, Update, SetActive or Login.`,
        },
      ],
      responseObj: null,
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/list", async (req, res, next) => {
  try {
    return sendEnvelope(res, await listUsers());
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
    ActingUserId: raw.ActingUserId ?? raw.actingUserId,
  };
}

export default router;
