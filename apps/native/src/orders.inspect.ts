import { Database } from "bun:sqlite";
import { buildOrdersApp } from "./orders.app";
import { createOrders } from "./features/orders/orders.service";
import { sqliteOrders } from "./infrastructure/sqlite-orders";

const external = process.argv.includes("--external-worker");
const store = sqliteOrders(new Database(":memory:"));
export default {
  app: buildOrdersApp(
    createOrders(store),
    () => undefined,
    () => true,
  ),
  profile: external ? "worker" : "monolith",
  nodes: [
    { kind: "service", id: "orders.service", file: "src/features/orders/orders.service.ts" },
    { kind: "event", id: "order.placed" },
    { kind: "job", id: "orders.receipt", file: external ? "src/worker.ts" : "src/orders.ts" },
  ],
  edges: [
    { from: "orders.place", to: "orders.service", kind: "calls" },
    { from: "orders.list", to: "orders.service", kind: "calls" },
    { from: "orders.service", to: "order.placed", kind: "publishes" },
    { from: "orders.receipt", to: "order.placed", kind: "consumes" },
  ],
};
