import { createApplication } from "./app.js";
import { loadConfig } from "./core/config.js";
const config = loadConfig();
const app = await createApplication(config);
app.enableShutdownHooks();
await app.listen(config.port, config.host);
console.log(
  `Island API ready at http://${config.host}:${config.port}/api/health (PostgreSQL; development login ${config.devAuth ? "enabled" : "disabled"})`,
);
