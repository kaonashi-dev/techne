import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, t } from "../src";
import { Queue, Worker } from "../src/jobs";
import { health, env, accessLog, type AccessLog } from "../src/ops";
import { ordersRoutes } from "../apps/native/src/features/orders/orders.routes";
import { createOrders } from "../apps/native/src/features/orders/orders.service";
import { sqliteOrders } from "../apps/native/src/infrastructure/sqlite-orders";
import { getJson, postJson } from "./_helpers/http";
import { webApp } from "../apps/native/src/web";

test("web sessions check origin and CSRF, cap submissions and stream files", async () => {
  const origin = "https://example.com";
  const app = webApp(origin, crypto.randomUUID(), () => Bun.file(import.meta.path), 1);
  try {
    const session = await getJson<{ csrf: string }>(app, "/session", { headers: { origin } });
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const send = (token: string) =>
      app.handle(
        new Request(`${origin}/form`, {
          method: "POST",
          headers: { origin, cookie, "x-csrf-token": token },
          body: new URLSearchParams({ name: "Ada" }),
        }),
      );
    expect((await send("bad")).status).toBe(403);
    expect((await send(session.body.csrf)).status).toBe(200);
    expect((await send(session.body.csrf)).status).toBe(429);
    const stream = await app.handle(new Request(`${origin}/download`));
    expect(stream.status).toBe(200);
    await stream.body!.cancel();
  } finally {
    await app.stop();
  }
});

test("production helpers do not leak credentials or turn an outage into a liveness failure", async () => {
  const config = t.Object({ PORT: t.Integer({ minimum: 1 }) });
  expect(env(config, { PORT: "42", OTHER: "secret" })).toEqual({ PORT: 42 });
  expect(() => env(config, { PORT: "wrong" })).toThrow("Invalid configuration");
  const records: AccessLog[] = [];
  const app = createApp()
    .use(
      health(() => {
        throw new Error("private");
      }),
    )
    .use(accessLog((record) => records.push(record)));
  expect((await getJson(app, "/healthz")).status).toBe(200);
  const result = await getJson(app, "/readyz?token=private", {
    headers: { authorization: "private" },
  });
  expect(result.status).toBe(503);
  expect(records.at(-1)).toMatchObject({
    route: "/readyz",
    status: 503,
    requestId: result.headers.get("x-request-id"),
  });
  expect(JSON.stringify(records)).not.toContain("private");
});

test("orders survive a failed delivery and restart, with one receipt across two worker processes", async () => {
  const file = join(tmpdir(), `orders-${crypto.randomUUID()}.db`);
  try {
    const db = new Database(file, { create: true });
    const store = sqliteOrders(db);
    const app = createApp({ validateResponse: true }).use(
      ordersRoutes(createOrders(store), (token) =>
        token ? { canOrder: token === "allow" } : undefined,
      ),
    );
    const order = (amount: number, authorization = "allow") =>
      postJson(
        app,
        "/orders",
        { amount },
        { headers: { authorization, "idempotency-key": "a", "content-type": "application/json" } },
      );
    const results = await Promise.all([order(20, ""), order(20, "deny"), order(20), order(20)]);
    expect(results.map((r) => r.status)).toEqual([401, 403, 201, 201]);
    expect((await order(30)).status).toBe(409);
    expect(
      (await getJson(app, "/orders?limit=1", { headers: { authorization: "allow" } })).body,
    ).toEqual([{ id: "a", amount: 20 }]);
    expect(() =>
      store.consume((item) => {
        store.receipt(item);
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    expect(db.query("SELECT * FROM receipts").all()).toEqual([]);
    db.close();
    const run = () =>
      Bun.spawn([process.execPath, "apps/native/src/worker.ts", "--once"], {
        env: { ...Bun.env, ORDERS_DB: file },
      }).exited;
    expect(await Promise.all([run(), run()])).toEqual([0, 0]);
    using check = new Database(file);
    expect(check.query("SELECT * FROM receipts").all()).toEqual([{ id: "a", amount: 20 }]);
    expect(check.query("SELECT * FROM order_outbox").all()).toEqual([]);
  } finally {
    await Bun.file(file).delete();
  }
});

test("native workers retry transient errors and retain terminal failures", async () => {
  const queue = new Queue<number>(crypto.randomUUID());
  const first = await queue.add("transient", 1, { attempts: 2, backoff: 5, jobId: "a" });
  const last = await queue.add("terminal", 2);
  const done = Promise.withResolvers<void>();
  let attempts = 0;
  const worker = new Worker(
    queue,
    (job) => {
      if (job.id === last.id || ++attempts === 1) throw new Error("retry");
      return job.data;
    },
    { blockTimeout: 10 },
  );
  worker.once("completed", () => done.resolve());
  try {
    await done.promise;
    expect(attempts).toBe(2);
    expect((await queue.getJob(first.id))?.returnValue).toBe(1);
    expect((await queue.getJob(last.id))?.failedReason).toBe("retry");
  } finally {
    await worker.close();
    await queue.close();
  }
});

test("Bun bundles all native entry points without third-party code", async () => {
  for (const entry of [
    "src/index.ts",
    "src/ops/index.ts",
    "src/jobs/index.ts",
    "src/http/index.ts",
    "src/cli/index.ts",
  ]) {
    const result = await Bun.build({ entrypoints: [entry], target: "bun", metafile: true });
    expect(result.success).toBeTrue();
    const inputs = Object.keys(result.metafile!.inputs);
    expect(inputs.filter((file) => file.includes("node_modules/"))).toEqual([]);
    if (entry !== "src/cli/index.ts")
      expect(
        inputs.filter((file) =>
          /src\/(core|decorators|factory|mq\/dispatch-validation)/.test(file),
        ),
      ).toEqual([]);
  }
});
