import { Logger } from "@nestjs/common";
import { createApp } from "./app.js";
import { readConfig, VERSION } from "./config.js";
import { Db } from "./db.js";
import { isOutage } from "./errors.js";

const log = new Logger("Drift");
const config = readConfig();
const app = await createApp(config);
const db = app.get(Db);
for (let n = 1; ; n++) {
  try {
    await db.migrate();
    break;
  } catch (err) {
    // The database container often starts a little later. A broken migration is not retried.
    if (!isOutage(err) || n >= 60) throw err;
    log.warn("waiting for the database");
    await new Promise((r) => setTimeout(r, 2000));
  }
}
await app.listen(config.port);
console.log(`Drift server ${VERSION} on port ${config.port}, reached at ${config.publicUrl}; sign-in: ${[config.passwordLogin ? "password" : "", config.oidc ? `OIDC (${config.oidc.label})` : ""].filter(Boolean).join(", ")}`);
