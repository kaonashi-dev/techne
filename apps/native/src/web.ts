import { createApp, problem, status, t } from "../../../src";

export function webApp(origin: string, secret: string, download: () => Blob, limit = 60) {
  const sessions = new Map<string, { expires: number; csrf: string; remaining: number }>();
  const ttl = 60_000;
  const cleanup = setInterval(() => {
    for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
  }, ttl);
  cleanup.unref();

  return createApp({ cookie: { secrets: secret, sign: ["sid"] } })
    .cleanup(() => {
      clearInterval(cleanup);
      sessions.clear();
    })
    .request(({ headers, set, request }) => {
      set.headers["x-content-type-options"] = "nosniff";
      set.headers.vary = "Origin";
      if (headers.origin === origin) {
        set.headers["access-control-allow-origin"] = origin;
        set.headers["access-control-allow-credentials"] = "true";
        if (request.method === "OPTIONS") {
          set.headers["access-control-allow-methods"] = "GET, POST";
          set.headers["access-control-allow-headers"] = "content-type, x-csrf-token";
          return status(204);
        }
      } else if (request.method !== "GET") return problem(403);
    })
    .get("/session", ({ cookie, set }) => {
      const sid = crypto.randomUUID();
      const csrf = crypto.randomUUID();
      sessions.set(sid, { expires: Date.now() + ttl, csrf, remaining: limit });
      cookie.sid.set({
        value: sid,
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        path: "/",
        maxAge: ttl / 1000,
      });
      set.headers["cache-control"] = "no-store";
      return { csrf };
    })
    .post(
      "/form",
      {
        body: t.Object({ name: t.String({ minLength: 1, maxLength: 100 }) }),
        beforeHandle: ({ cookie, headers }) => {
          const session = sessions.get(cookie.sid.value ?? "");
          if (!session || session.expires <= Date.now()) return problem(401);
          if (session.csrf !== headers["x-csrf-token"]) return problem(403);
          if (session.remaining-- <= 0) return problem(429);
        },
      },
      ({ body }) => ({ name: body.name }),
    )
    .get("/download", () => new Response(download().stream()));
}
