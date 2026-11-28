import express from "express";

/**
 * Vercel serverless entry. Catch boot/import failures so clients get a JSON
 * envelope instead of opaque FUNCTION_INVOCATION_FAILED when possible.
 */
async function boot() {
  const { createApp } = await import("../src/app.js");
  return createApp();
}

function bootFailureApp(err) {
  console.error("API boot failed:", err);
  const message =
    err?.message ||
    "API failed to start. Check server configuration (DB_CONNECT, JWT_SECRET, etc.).";
  const app = express();
  app.use((_req, res) => {
    res.status(500).json({
      errorObj: [{ errorCode: 500, errorMessage: message }],
      responseObj: null,
    });
  });
  return app;
}

let app;
try {
  app = await boot();
} catch (err) {
  app = bootFailureApp(err);
}

export default app;
