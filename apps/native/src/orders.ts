import { Database } from "bun:sqlite";
import { t } from "../../../src";
import { env } from "../../../src/ops";
import { buildOrdersApp } from "./orders.app";
import { createOrders } from "./features/orders/orders.service";
import { sqliteOrders } from "./infrastructure/sqlite-orders";

const { ORDERS_DB, ORDERS_TOKEN } = env(
  t.Object({ ORDERS_DB: t.String({ minLength: 1 }), ORDERS_TOKEN: t.String({ minLength: 1 }) }),
);
const db = new Database(ORDERS_DB, { create: true });
const orders = createOrders(sqliteOrders(db));
const app = buildOrdersApp(
  orders,
  (token) => (token === `Bearer ${ORDERS_TOKEN}` ? { canOrder: true } : undefined),
  () => !!db.query("SELECT 1").get(),
).cleanup(() => db.close());
if (!process.argv.includes("--external-worker")) {
  const timer = setInterval(orders.processNext, 250);
  app.cleanup(() => clearInterval(timer));
}
try {
  app.listen({ port: 3000, maxRequestBodySize: 16384 });
} catch (error) {
  await app.stop();
  throw error;
}
process.once("SIGINT", () => app.stop());
process.once("SIGTERM", () => app.stop());
