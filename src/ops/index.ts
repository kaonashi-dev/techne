import { createApp, problem, type Static, type TSchema } from "../index";
import { Compile } from "../schema/core/compile";

export function env<S extends TSchema>(
  schema: S,
  values: Record<string, string | undefined> = Bun.env,
): Static<S> {
  const check = Compile(schema);
  const input = Object.fromEntries(
    Object.keys(schema.properties ?? {})
      .filter((k) => values[k] !== undefined)
      .map((k) => [k, values[k]]),
  );
  const parsed = check.Convert(input);
  if (!check.Check(parsed))
    throw new Error(
      `Invalid configuration: ${check
        .Errors(parsed)
        .map((e) => e.instancePath || e.message)
        .join(", ")}`,
    );
  return parsed;
}

export function health(ready: () => boolean | Promise<boolean>) {
  return createApp()
    .get("/healthz", { healthy: true })
    .get("/readyz", async () => {
      try {
        if (await ready()) return { ready: true };
      } catch {
        return problem(503);
      }
      return problem(503);
    });
}

export interface AccessLog {
  requestId: string;
  traceparent?: string;
  method: string;
  route: string;
  status: number;
  durationMs: number;
}

export function accessLog(
  write: (record: AccessLog) => void = (record) => console.log(JSON.stringify(record)),
) {
  const requests = new WeakMap<Request, { start: number; requestId: string }>();
  return createApp({ as: "global" })
    .request(({ request, set }) => {
      const requestId = crypto.randomUUID();
      set.headers["x-request-id"] = requestId;
      requests.set(request, { start: performance.now(), requestId });
    })
    .afterResponse(({ request, route, set }) => {
      const info = requests.get(request);
      if (!info) return;
      const trace = request.headers.get("traceparent");
      write({
        requestId: info.requestId,
        method: request.method,
        route: route || "unmatched",
        status: Number(set.status),
        durationMs: performance.now() - info.start,
        traceparent:
          trace && /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(trace) ? trace : undefined,
      });
    });
}
