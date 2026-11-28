import path from "node:path";

import cors from "cors";
import express from "express";

import { config } from "./config/index.js";
import { openApiSpec } from "./config/openapi.js";
import { errorHandler } from "./middleware/error.js";
import authRoutes from "./routes/auth.js";
import gatePassRoutes from "./routes/gatePass.js";
import userRoutes from "./routes/user.js";
import { getStorage } from "./services/storage/index.js";
import { swaggerHtml } from "./swaggerHtml.js";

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

function contentTypeForPhoto(relativePath, bytes) {
  // Prefer magic bytes — uploads are often named *.jpg but are PNG/WebP from the camera.
  if (bytes?.length >= 12) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
      return "image/jpeg";
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    )
      return "image/png";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
      return "image/gif";
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
    if (
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46
    ) {
      return "application/pdf";
    }
  }
  const ext = path.extname(relativePath).toLowerCase();
  const types = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
  };
  return types[ext] || "application/octet-stream";
}

app.use(`/${config.photo.urlPrefix}`, async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  try {
    const relativePath = `/${config.photo.urlPrefix}${req.path}`;
    const storage = getStorage();
    const bytes = await storage.readByRelativePath(relativePath);
    res.setHeader("Content-Type", contentTypeForPhoto(relativePath, bytes));
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.send(bytes);
  } catch {
    return res.status(404).send("Not found");
  }
});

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
