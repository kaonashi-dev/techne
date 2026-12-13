import { createApp, t } from "../src";
import { runScenario, isQuick, type ScenarioResult } from "./scenarios";

const quick = isQuick();
const total = quick ? 500 : 5000;
const results: ScenarioResult[] = [];
const timings = [];
for (const count of [10, 100, 1000]) {
  const start = performance.now();
  const app = createApp();
  for (let i = 0; i < count; i++) app.get(`/item/${i}`, { ok: true });
  const make = () => new Request(`http://localhost/item/${count - 1}`);
  const first = app.fetch(make());
  const composeAndFirstMs = performance.now() - start;
  if (!(first instanceof Response) || (await first.text()) !== '{"ok":true}')
    throw new Error("Sync route parity");
  const samples: number[] = [];
  for (let i = 0; i < total + 100; i++) {
    const before = Bun.nanoseconds();
    const response = app.fetch(make());
    if (!(response instanceof Response) || response.status !== 200)
      throw new Error("Expected a sync response");
    if (i >= 100) samples.push((Bun.nanoseconds() - before) / 1000);
  }
  samples.sort((a, b) => a - b);
  timings.push({
    count,
    composeAndFirstMs,
    fetchUs: [0.5, 0.95, 0.99].map((q) => samples[Math.floor(total * q)]),
  });
}
const body = t.Object({ name: t.String() });
for (const validateResponse of [false, true]) {
  const app = createApp({ validateResponse })
    .post("/", { body, response: body }, async ({ body }) => body)
    .get("/private", { beforeHandle: ({ status }) => status(403) }, () => "unexpected")
    .listen({ hostname: "127.0.0.1", port: 0 });
  try {
    for (const [label, path, init, expected] of [
      [
        "async",
        "/",
        { method: "POST", body: '{"name":"Ada"}', headers: { "content-type": "application/json" } },
        200,
      ],
      [
        "invalid",
        "/",
        { method: "POST", body: "{}", headers: { "content-type": "application/json" } },
        422,
      ],
      ["denied", "/private", {}, 403],
    ] as const) {
      const request = { label, make: () => new Request(new URL(path, app.server!.url), init) };
      const a = await app.handle(request.make());
      const b = await fetch(request.make());
      if (
        a.status !== expected ||
        b.status !== expected ||
        (await a.text()) !== (await b.text()) ||
        a.headers.get("content-type") !== b.headers.get("content-type")
      )
        throw new Error(`Socket parity: ${label}`);
      for (const [name, send] of [
        ["handle", app.handle],
        ["socket", fetch],
      ] as const) {
        results.push(
          await runScenario(
            `${name} validate=${validateResponse}`,
            async (req) => {
              const res = await send(req);
              await res.arrayBuffer();
              return res;
            },
            request,
            { total, batch: 20, warmup: 100, iterations: quick ? 1 : 5 },
          ),
        );
      }
    }
  } finally {
    await app.stop(true);
  }
}
console.log(
  JSON.stringify(
    {
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      quick,
      rss: process.memoryUsage.rss(),
      timings,
      results,
    },
    null,
    2,
  ),
);
