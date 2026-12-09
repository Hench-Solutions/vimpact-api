import cors from "cors";
import express from "express";

import { config } from "./config/index.js";
import { openApiSpec } from "./config/openapi.js";
import { requirePage } from "./middleware/auth.js";
import { errorHandler } from "./middleware/error.js";
import authRoutes from "./routes/auth.js";
import dashboardRoutes from "./routes/dashboard.js";
import dumpRoutes from "./routes/dump.js";
import gatePassRoutes from "./routes/gatePass.js";
import labelRoutes from "./routes/label.js";
import meRoutes from "./routes/me.js";
import reportRoutes from "./routes/report.js";
import roleRoutes from "./routes/role.js";
import userRoutes from "./routes/user.js";
import { contentTypeFor } from "./services/storage/contentType.js";
import { getStorage } from "./services/storage/index.js";
import { swaggerHtml } from "./swaggerHtml.js";
import { PAGES } from "./utils/constants.js";

const app = express();

const corsOrigin = config.corsOrigin;
app.use(
  cors({
    origin:
      corsOrigin === "*" ? true : corsOrigin.split(",").map((s) => s.trim()),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/v1/Auth", authRoutes);
app.use("/v1/User", userRoutes);
app.use("/v1/GatePass", gatePassRoutes);
app.use("/v1/Role", roleRoutes);
app.use("/v1/Me", meRoutes);
app.use("/v1/Dashboard", dashboardRoutes);
app.use("/v1/Dump", dumpRoutes);
app.use("/v1/Label", labelRoutes);
app.use("/v1/Report", reportRoutes);

// The apps load photos from short-lived S3 links; this direct route is for users with the All Entries page.
const photoRoute = `/${config.photo.urlPrefix}`;
app.use(
  photoRoute,
  requirePage(PAGES.gatePassEntries),
  async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    try {
      const relativePath = `/${config.photo.urlPrefix}${req.path}`;
      const storage = getStorage();
      const bytes = await storage.readByRelativePath(relativePath);
      res.setHeader("Content-Type", contentTypeFor(relativePath, bytes));
      res.setHeader("Cache-Control", "private, max-age=86400");
      return res.send(bytes);
    } catch {
      return res.status(404).send("Not found");
    }
  },
);

app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/openapi.json", (_req, res) => res.json(openApiSpec));
app.get("/swagger/v1/swagger.json", (_req, res) => res.json(openApiSpec));
app.get("/", (_req, res) => {
  res.type("html").send(swaggerHtml("/openapi.json"));
});

app.use(errorHandler);

export async function createApp() {
  return app;
}

export default app;
