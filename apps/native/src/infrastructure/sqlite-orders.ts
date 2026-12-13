import { Database } from "bun:sqlite";
import type { Order, OrderStore } from "../features/orders/orders.service";

const migrations = [
  `CREATE TABLE orders (id TEXT PRIMARY KEY, amount INTEGER NOT NULL);
   CREATE TABLE order_outbox (id TEXT PRIMARY KEY REFERENCES orders(id));`,
  `CREATE TABLE receipts (id TEXT PRIMARY KEY REFERENCES orders(id), amount INTEGER NOT NULL);`,
];

export function sqliteOrders(db: Database): OrderStore {
  db.run("PRAGMA busy_timeout = 5000");
  db.transaction(() => {
    db.run("CREATE TABLE IF NOT EXISTS order_migrations (version INTEGER PRIMARY KEY)");
    for (const [version, sql] of migrations.entries()) {
      if (db.query("SELECT 1 FROM order_migrations WHERE version=?").get(version)) continue;
      db.exec(sql);
      db.run("INSERT INTO order_migrations VALUES (?)", [version]);
    }
  }).immediate();
  const find = db.query<Order, [string]>("SELECT * FROM orders WHERE id=?");
  const next = db.query<Order, []>(
    "SELECT orders.* FROM order_outbox JOIN orders USING(id) ORDER BY order_outbox.rowid LIMIT 1",
  );
  return {
    save: db.transaction((order: Order) => {
      const existing = find.get(order.id);
      if (existing) return existing;
      db.run("INSERT INTO orders VALUES (?,?)", [order.id, order.amount]);
      db.run("INSERT INTO order_outbox VALUES (?)", [order.id]);
      return order;
    }).immediate,
    list: (after, limit) =>
      db
        .query<Order, [string, number]>("SELECT * FROM orders WHERE id>? ORDER BY id LIMIT ?")
        .all(after, limit),
    consume: db.transaction((deliver: (order: Order) => void) => {
      const order = next.get();
      if (!order) return false;
      deliver(order);
      db.run("DELETE FROM order_outbox WHERE id=?", [order.id]);
      return true;
    }).immediate,
    receipt: ({ id, amount }) => {
      db.run("INSERT INTO receipts VALUES (?,?) ON CONFLICT(id) DO NOTHING", [id, amount]);
    },
  };
}
