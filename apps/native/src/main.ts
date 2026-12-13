import { buildApp } from "./app";
import { Database } from "bun:sqlite";
import { createResources, t } from "../../../src";
import { env } from "../../../src/ops";
import { sqliteUsers } from "./infrastructure/sqlite-users";
import { createMemoryUsers } from "./infrastructure/memory-users";

const {
  PORT: port,
  HOST: hostname,
  USERS_DB,
} = env(
  t.Object({
    PORT: t.Integer({ minimum: 1, maximum: 65535 }),
    HOST: t.String({ minLength: 1 }),
    USERS_DB: t.Optional(t.String({ minLength: 1 })),
  }),
  { PORT: "3000", HOST: "0.0.0.0", ...Bun.env },
);

if (process.argv.includes("--healthcheck")) {
  const healthy = await fetch(`http://127.0.0.1:${port}/healthz`)
    .then((response) => response.ok)
    .catch(() => false);
  process.exit(healthy ? 0 : 1);
}

const resources = await createResources((onClose) => {
  if (!USERS_DB) return { users: createMemoryUsers() };
  const db = new Database(USERS_DB, { create: true });
  onClose(() => db.close());
  return { users: sqliteUsers(db), ready: () => !!db.query("SELECT 1").get() };
});

const app = buildApp({ ...resources.value, nextId: () => crypto.randomUUID() }).cleanup(
  resources.close,
);
try {
  app.listen({ port, hostname });
} catch (error) {
  await app.stop();
  throw error;
}
const stop = () => app.stop();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
