import { Database } from "bun:sqlite";
import { createOrders } from "./features/orders/orders.service";
import { sqliteOrders } from "./infrastructure/sqlite-orders";

const path = Bun.env.ORDERS_DB;
if (!path) throw new Error("Set ORDERS_DB to the same SQLite file as the HTTP process");
using db = new Database(path, { create: true });
const orders = createOrders(sqliteOrders(db));
let running = true;
process.once("SIGINT", () => {
  running = false;
});
process.once("SIGTERM", () => {
  running = false;
});
while (running) {
  if (!orders.processNext()) {
    if (process.argv.includes("--once")) break;
    await Bun.sleep(250);
  } else await Bun.sleep(0);
}
