import { relative, resolve } from "node:path";
import { inspectRoutes, responseSchemas } from "../server/app";
import type { AnyApp } from "../server/types";
import { isSchemaNode, type SchemaNode } from "../schema/core/schema-node";

type Entity = {
  id: string;
  kind: "service" | "port" | "test" | "job" | "adapter" | "event" | "file";
  file?: string;
};
type Relation = {
  from: string;
  to: string;
  kind: "calls" | "uses" | "tests" | "implements" | "publishes" | "consumes" | "imports";
};
type Edge = Relation & { source: "declared" | "convention" | "build" };
type Contract = {
  params?: SchemaNode;
  query?: SchemaNode;
  headers?: SchemaNode;
  body?: SchemaNode;
  response?: Record<number, SchemaNode>;
};
type Operation = {
  kind: "route";
  id: string;
  method: string;
  path: string;
  file?: string;
  hooks: { phase: string; scope: string }[];
  schema: Contract;
};
type Node = Entity | Operation;
export type Inspection = { app: AnyApp; profile?: string; nodes?: Entity[]; edges?: Relation[] };
export type Graph = {
  version: 1;
  profile: string;
  nodes: Node[];
  edges: Edge[];
  diagnostics: string[];
};

function publicSchema(value: unknown): SchemaNode {
  if (!isSchemaNode(value)) return {};
  const schema: SchemaNode = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "properties" || key === "patternProperties") {
      schema[key] = Object.fromEntries(
        Object.entries(child).map(([name, item]) => [
          name,
          typeof item === "boolean" ? item : publicSchema(item),
        ]),
      );
    } else if (
      [
        "items",
        "additionalProperties",
        "additionalItems",
        "not",
        "prefixItems",
        "anyOf",
        "oneOf",
        "allOf",
      ].includes(key)
    ) {
      Object.assign(schema, {
        [key]: Array.isArray(child)
          ? child.map(publicSchema)
          : typeof child === "boolean"
            ? child
            : publicSchema(child),
      });
    } else if (
      [
        "type",
        "const",
        "enum",
        "required",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "multipleOf",
        "minLength",
        "maxLength",
        "pattern",
        "format",
        "minItems",
        "maxItems",
        "uniqueItems",
        "minProperties",
        "maxProperties",
      ].includes(key)
    ) {
      Object.assign(schema, { [key]: child });
    }
  }
  return schema;
}

function projectFile(file: string) {
  const name = relative(process.cwd(), resolve(file)).replaceAll("\\", "/");
  if (name.startsWith("../") || name === "..")
    throw new Error(`Expected project-relative file: ${file}`);
  return name;
}

export function graphOf(input: Inspection): Graph {
  const { routes, diagnostics } = inspectRoutes(input.app);
  const nodes: Node[] = routes.map(({ schema, ...route }) => {
    const contract: Contract = {};
    for (const key of ["params", "query", "headers", "body"] as const)
      if (schema[key]) contract[key] = publicSchema(schema[key]);
    if (schema.response)
      contract.response = Object.fromEntries(
        Object.entries(responseSchemas(schema.response)).map(([code, value]) => [
          code,
          publicSchema(value),
        ]),
      );
    return { ...route, kind: "route", schema: contract };
  });
  for (const { id, kind, file } of input.nodes ?? [])
    nodes.push({ id, kind, ...(file ? { file: projectFile(file) } : {}) });
  const edges: Edge[] = (input.edges ?? []).map(({ from, to, kind }) => ({
    from,
    to,
    kind,
    source: "declared",
  }));
  return { version: 1, profile: input.profile ?? "default", nodes, edges, diagnostics };
}

function order(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function finalize(graph: Graph) {
  const ids = new Set<string>();
  for (const { id } of graph.nodes) {
    if (ids.has(id)) throw new Error(`Duplicate graph id: ${id}`);
    ids.add(id);
  }
  for (const { from, to } of graph.edges)
    if (!ids.has(from) || !ids.has(to)) graph.diagnostics.push(`Broken link: ${from} -> ${to}`);
  graph.nodes.sort((a, b) => order(a.id, b.id));
  graph.edges.sort((a, b) => order(a.from, b.from) || order(a.to, b.to) || order(a.kind, b.kind));
  graph.diagnostics.sort();
  return graph;
}

async function addImports(graph: Graph, entry: string) {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    packages: "external",
    metafile: true,
  });
  if (!result.success || !result.metafile)
    throw new AggregateError(result.logs, "Cannot inspect project imports");
  const files = Object.entries(result.metafile.inputs).filter(([file]) => file.startsWith("src/"));
  const ids = new Set(files.map(([file]) => file));
  for (const [file, info] of files) {
    graph.nodes.push({ kind: "file", id: `file:${file}`, file });
    for (const dep of info.imports)
      if (ids.has(dep.path))
        graph.edges.push({
          kind: "imports",
          from: `file:${file}`,
          to: `file:${dep.path}`,
          source: "build",
        });
  }
}

async function addResources(graph: Graph) {
  for await (const file of new Bun.Glob("src/features/*/*.routes.ts").scan(".")) {
    const name = file.split("/")[2];
    const testFile = `tests/${name}.test.ts`;
    if (
      !(await Bun.file(testFile).exists()) &&
      !graph.nodes.some((n) => n.id === `${name}.service`)
    )
      continue;
    const service = `${name}.service`;
    const test = `${name}.test`;
    const routes = operations(graph).filter(
      (route) => route.id === `${name}.create` || route.id === `${name}.show`,
    );
    if (!routes.length && !graph.nodes.some((n) => n.file === file)) {
      graph.diagnostics.push(
        `${file} is not mounted; import and mount it with .use() in src/app.ts`,
      );
      continue;
    }
    if (!routes.length) continue;
    for (const route of routes) route.file = file;
    for (const node of [
      { kind: "service", id: service, file: `src/features/${name}/${name}.service.ts` },
      { kind: "test", id: test, file: testFile },
    ] as const) {
      if (!(await Bun.file(node.file).exists()) || graph.nodes.some((n) => n.id === node.id))
        continue;
      graph.nodes.push(node);
      for (const route of routes) {
        graph.edges.push(
          node.kind === "service"
            ? { kind: "calls", from: route.id, to: service, source: "convention" }
            : { kind: "tests", from: test, to: route.id, source: "convention" },
        );
      }
    }
  }
}

export async function loadGraph(entry = "src/inspect.ts") {
  if (!(await Bun.file(entry).exists()))
    throw new Error(
      `Missing ${entry}: export default { app: buildApp() } from an inspection entry`,
    );
  const input: Inspection = (await import(resolve(entry))).default;
  if (!input?.app) throw new Error(`${entry} must export default { app: buildApp() }`);
  const graph = graphOf(input);
  await addImports(graph, entry);
  await addResources(graph);
  return finalize(graph);
}

export function focus(graph: Graph, id: string, reverse = false): Graph {
  if (!graph.nodes.some((n) => n.id === id)) throw new Error(`Unknown node: ${id}`);
  const selected = new Set([id]);
  for (const current of selected) {
    for (const { from, to } of graph.edges) {
      if (!reverse && from === current) selected.add(to);
      if ((reverse || current === id) && to === current) selected.add(from);
    }
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => selected.has(n.id)),
    edges: graph.edges.filter((e) => selected.has(e.from) && selected.has(e.to)),
  };
}

export function operations(graph: Graph) {
  return graph.nodes.filter((node): node is Operation => node.kind === "route");
}

export function diff(before: Graph, after: Graph) {
  if (before.version !== after.version || before.profile !== after.profile)
    throw new Error("Graph versions and profiles must match");
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const current = new Map(after.nodes.map((n) => [n.id, n]));
  const changes = (left: Graph, right: Graph) =>
    left.edges.filter(
      (edge) => !right.edges.some((other) => JSON.stringify(edge) === JSON.stringify(other)),
    );
  return {
    removed: [...old.keys()].filter((id) => !current.has(id)),
    added: [...current.keys()].filter((id) => !old.has(id)),
    changed: [...old.keys()].filter(
      (id) => current.has(id) && JSON.stringify(old.get(id)) !== JSON.stringify(current.get(id)),
    ),
    addedEdges: changes(after, before),
    removedEdges: changes(before, after),
  };
}

export function openapi(graph: Graph) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { path, method, id, schema } of operations(graph)) {
    if (
      !["POST", "GET", "PUT", "PATCH", "HEAD", "DELETE", "OPTIONS", "TRACE"].includes(method) ||
      path.includes("*") ||
      path.endsWith("?")
    )
      throw new Error(`OpenAPI needs an explicit method and path for ${id}`);
    const template = path.replace(/:([^/]+)/g, "{$1}");
    const parameters = [];
    for (const match of template.matchAll(/\{([^}]+)\}/g))
      parameters.push({
        name: match[1],
        in: "path",
        required: true,
        schema: schema.params?.properties?.[match[1]] ?? { type: "string" },
      });
    for (const source of ["query", "headers"] as const) {
      for (const [name, value] of Object.entries(schema[source]?.properties ?? {}))
        parameters.push({
          name,
          in: source === "headers" ? "header" : "query",
          required: schema[source]?.required?.includes(name) ?? false,
          schema: value,
        });
    }
    const json = (schema: SchemaNode) => ({ "application/json": { schema } });
    const responses = schema.response
      ? Object.fromEntries(
          Object.entries(schema.response).map(([code, body]) => [
            code,
            { description: `HTTP ${code}`, content: json(body) },
          ]),
        )
      : { default: { description: "Undeclared response" } };
    (paths[template] ??= {})[method.toLowerCase()] = {
      operationId: id,
      parameters,
      ...(schema.body ? { requestBody: { required: true, content: json(schema.body) } } : {}),
      responses,
    };
  }
  return { openapi: "3.1.0", info: { title: "Techne", version: "1.0.0" }, paths };
}
