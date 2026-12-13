import { expect, test } from "bun:test";
import { createApp, t } from "../src";
import { diff, finalize, focus, graphOf, openapi, operations } from "../src/cli/graph";

test("the graph reflects the mounted HTTP contract without serializing runtime state", async () => {
  const child = createApp({ name: "child", prefix: "/items", seed: "private" })
    .beforeHandle(() => undefined)
    .get(
      "/:id",
      { id: "items.show", response: t.String({ examples: ["private"] }) },
      ({ params }) => params.id,
    );
  const app = createApp({ prefix: "/v1" }).use(child).use(child);
  const inspect = () =>
    finalize(
      graphOf({
        app,
        nodes: [{ id: "service", kind: "service" }],
        edges: [{ from: "items.show", to: "service", kind: "calls" }],
      }),
    );
  const data = inspect();
  expect(JSON.stringify(data)).toBe(JSON.stringify(inspect()));
  expect(JSON.stringify(data)).not.toContain("private");
  expect(operations(data)).toHaveLength(1);
  const [op] = operations(data);
  expect(op.hooks).toEqual([{ phase: "beforeHandle", scope: "local" }]);
  const res = await app.handle(new Request(`http://localhost${op.path.replace(":id", "42")}`));
  expect(await res.text()).toBe("42");
  expect(openapi(data).paths["/v1/items/{id}"].get).toMatchObject({ operationId: "items.show" });
  expect(operations(focus(data, "service", true))).toEqual([op]);
  const next = finalize(
    graphOf({
      app: createApp().get(
        "/v1/items/:id",
        { id: "items.show", query: t.Object({ field: t.String() }) },
        () => "ok",
      ),
    }),
  );
  expect(diff(data, next).changed).toEqual(["items.show"]);
  expect(() => finalize(graphOf({ app, nodes: [{ id: "items.show", kind: "port" }] }))).toThrow(
    "Duplicate",
  );
});
