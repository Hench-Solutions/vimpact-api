import { createApp } from "./app.js";
import { config } from "./config/index.js";

const app = await createApp();

app.listen(config.port, () => {
  console.log(
    `Vimpact Care API (Node) listening on http://localhost:${config.port}`,
  );
  console.log(`Swagger UI: http://localhost:${config.port}/`);
});
