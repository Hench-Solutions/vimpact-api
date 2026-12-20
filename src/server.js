import { createApp } from "./app.js";
import { config } from "./config/index.js";
import { getPool } from "./db/index.js";

const app = await createApp();

// Connect now so the first login does not wait for it; a failure is retried on use.
getPool().catch((err) =>
  console.error("Database not reached yet:", err.message),
);

app.listen(config.port, () => {
  console.log(
    `Vimpact Care API (Node) listening on http://localhost:${config.port}`,
  );
  console.log(`Swagger UI: http://localhost:${config.port}/`);
});
