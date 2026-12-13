import { expect, test } from "bun:test";
import { createApp, problem, status, t } from "../src";
import { inspectRoutes } from "../src/server/app";
import { getJson, postJson } from "./_helpers/http";

test("query and form names are data, including inherited and repeated keys", async () => {
  const app = createApp()
    .get("/", ({ query }) => query)
    .post("/", ({ body }) => body);
  const data = "constructor=a&constructor=b&__proto__=c&toString=d";
  const expected = { constructor: ["a", "b"], ["__proto__"]: "c", toString: "d" };
  expect((await getJson(app, `/?${data}`)).body).toEqual(expected);
  for (const body of [new URLSearchParams(data), new FormData()]) {
    if (body instanceof FormData)
      for (const [key, value] of new URLSearchParams(data)) body.append(key, value);
    const response = await app.handle(new Request("http://localhost/", { method: "POST", body }));
    expect(await response.json()).toEqual(expected);
  }
});

test("bad input never reaches the service", async () => {
  let calls = 0;
  const app = createApp().post("/", { body: t.Object({ id: t.String() }) }, () => ++calls);
  const response = await app.handle(
    new Request("http://localhost/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    }),
  );
  expect(response.status).toBe(400);
  expect((await postJson(app, "/", {})).status).toBe(422);
  expect(calls).toBe(0);
});

test("output checks see final mapped bodies, respect status and skip opaque responses", async () => {
  const output = { response: { 201: t.String() } };
  const routes = createApp()
    .post("/ok", output, async () => status(201, "ok"))
    .post("/bad", { ...output, mapResponse: async () => status(201, 42) }, () => status(201, "ok"))
    .get("/before", { response: t.String(), beforeHandle: () => problem(403) }, () => "text")
    .get("/opaque", { response: t.Number() }, () => new Response("raw"));
  const app = createApp({ validateResponse: true }).use(routes);
  expect((await postJson(app, "/ok", {})).status).toBe(201);
  expect((await postJson(app, "/bad", {})).status).toBe(500);
  expect((await postJson(routes, "/bad", {})).status).toBe(201);
  expect((await getJson(app, "/before")).status).toBe(403);
  expect((await getJson(app, "/opaque")).body).toBe("raw");
  expect(app.fetch(new Request("http://localhost/opaque"))).toBeInstanceOf(Response);
});

test("strict routes and inspection use the router's conflict rules", () => {
  const child = createApp({ prefix: "/x", name: "child" }).get("/:id?", { id: "show" }, () => "ok");
  const app = createApp({ strictRoutes: true })
    .use(child)
    .get("/x/", { id: "index" }, () => "index");
  expect(inspectRoutes(app).diagnostics[0]).toContain("Duplicate GET /x: index and show");
  expect(() => app.fetch(new Request("http://localhost/x"))).toThrow("Duplicate GET /x");
  const strict = createApp({ strictPath: true })
    .get("/x/", "index")
    .use(child)
    .use(child)
    .get("/x/static", "static");
  expect(inspectRoutes(strict).diagnostics).toEqual([]);
  expect(inspectRoutes(strict).routes).toHaveLength(3);
});

test("stop shares failures, closes all resources once and resets after listen", async () => {
  const calls: string[] = [];
  const app = createApp()
    .cleanup(() => calls.push("first"))
    .use(
      createApp().cleanup(() => {
        calls.push("second");
        throw new Error("failure");
      }),
    );
  const closing = app.stop();
  expect(app.stop()).toBe(closing);
  await expect(closing).rejects.toBeInstanceOf(AggregateError);
  expect(app.stop()).toBe(closing);
  expect(calls).toEqual(["second", "first"]);
  app.listen(0);
  await expect(app.stop()).rejects.toBeInstanceOf(AggregateError);
  expect(calls).toEqual(["second", "first", "second", "first"]);
});
