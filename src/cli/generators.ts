import * as fs from "node:fs/promises";
import * as path from "node:path";
import { generateDockerfile } from "./deployment";
import { DEFAULT_BUN_VERSION } from "./bun-version";

export { generateDockerfile } from "./deployment";
export { generateCommand } from "./legacy-generators";
export type { DockerfileOptions } from "./deployment";

function names(name: string) {
  if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(name)) {
    throw new Error("Use a name beginning with a letter, followed by letters, numbers or hyphens.");
  }
  const pascal = name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return { pascal, camel: pascal.charAt(0).toLowerCase() + pascal.slice(1) };
}

async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${content.trimEnd()}\n`, { flag: "wx" });
  console.log(`CREATE ${path.relative(process.cwd(), file)}`);
}

async function json(file: string, value: unknown) {
  await write(file, JSON.stringify(value, null, 2));
}

export async function generateFeature(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.feature.ts`),
    `import { createApp } from "@kaonashi-dev/techne";

// Add dependencies as typed arguments; return the chain to retain route types.
export function ${camel}Feature() {
  return createApp({ prefix: "/${name}" }).get("/", () => ({ feature: "${name}" }));
}
`,
  );
}

export async function generateRoutes(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.routes.ts`),
    `import { createApp, t } from "@kaonashi-dev/techne";

export function ${camel}Routes() {
  return createApp({ prefix: "/${name}" })
    .get("/", () => [])
    .get(
      "/:id",
      {
        params: t.Object({ id: t.String({ minLength: 1 }) }),
      },
      ({ params }) => ({ id: params.id }),
    );
}
`,
  );
}

export async function generateService(name: string, dir = ".") {
  const { pascal } = names(name);
  await write(
    path.join(dir, `${name}.service.ts`),
    `// Keep business logic independent of the HTTP framework.
export function create${pascal}Service() {
  return {
    findAll() {
      return [];
    },
  };
}

export type ${pascal}Service = ReturnType<typeof create${pascal}Service>;
`,
  );
}

export async function generateMiddleware(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.middleware.ts`),
    `import type { Context } from "@kaonashi-dev/techne";

// Register explicitly: app.beforeHandle(${camel}Middleware).
export function ${camel}Middleware({ request }: Context) {
  // Add request policy here. Return a response to stop the request.
}
`,
  );
}

export async function generateGuard(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.guard.ts`),
    `import { problem, type Context } from "@kaonashi-dev/techne";

// Supply the real authorization policy at the composition root.
export function ${camel}Guard(authorize: (request: Request) => boolean | Promise<boolean>) {
  return async ({ request }: Context) => {
    if (!(await authorize(request))) return problem(403, { detail: "Access denied" });
  };
}
`,
  );
}

export async function generateFilter(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.filter.ts`),
    `import { createApp } from "@kaonashi-dev/techne";

// Register before the routes it observes with app.use(${camel}Errors()).
export function ${camel}Errors() {
  return createApp({ name: "${name}-errors", as: "global" }).error(({ error }) => {
    console.error(error);
    // Return a response to map a domain error; otherwise the default problem response is sent.
  });
}
`,
  );
}

export async function generateHook(name: string, dir = ".") {
  const { camel } = names(name);
  await write(
    path.join(dir, `${name}.hook.ts`),
    `import { createApp } from "@kaonashi-dev/techne";

export function ${camel}Hook() {
  return createApp({ name: "${name}-hook", as: "global" }).afterHandle(({ set }) => {
    set.headers["x-${name}"] = "true";
  });
}
`,
  );
}

export async function generateSchema(name: string, dir = ".") {
  const { pascal } = names(name);
  await write(
    path.join(dir, `${name}.schema.ts`),
    `import { t } from "@kaonashi-dev/techne";

export const ${pascal}Schema = t.Object({
  name: t.String({ minLength: 1 }),
});
`,
  );
}

export async function generateResource(name: string, dryRun = false) {
  const { camel, pascal } = names(name);
  const dir = `src/features/${name}`;
  const files = {
    [`${dir}/${name}.service.ts`]: `type Item = { id: string; name: string };

export function create${pascal}Service() {
  const items = new Map<string, Item>();
  return {
    find: (id: string) => items.get(id),
    create(name: string): Item {
      if (!name.trim()) throw new Error("A name is required");
      const item = { id: crypto.randomUUID(), name: name.trim() };
      items.set(item.id, item);
      return item;
    },
  };
}
`,
    [`${dir}/${name}.routes.ts`]: `import { createApp, problem, status, t } from "@kaonashi-dev/techne";
import { create${pascal}Service } from "./${name}.service";

const item = t.Object({ id: t.String(), name: t.String() });

export function ${camel}Routes(service = create${pascal}Service()) {
  return createApp({ prefix: "/${name}" })
    .get(
      "/:id",
      { id: "${name}.show" },
      ({ params }) => service.find(params.id) ?? problem(404, { detail: "Item not found" }),
    )
    .post(
      "/",
      {
        id: "${name}.create",
        body: t.Object({ name: t.String({ minLength: 1, pattern: "\\\\S" }) }),
        response: { 201: item },
      },
      ({ body }) => status(201, service.create(body.name)),
    );
}
`,
    [`tests/${name}.test.ts`]: `import { expect, test } from "bun:test";
import { createApp } from "@kaonashi-dev/techne";
import { ${camel}Routes } from "../src/features/${name}/${name}.routes";

test("${name}: create, read and validate", async () => {
  const app = createApp({ validateResponse: true }).use(${camel}Routes());
  const url = "http://localhost/${name}";
  const post = (name: string) =>
    app.handle(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      }),
    );
  const result = await post("Ada");
  expect(result.status).toBe(201);
  const item = (await result.json()) as { id: string; name: string };
  expect(await (await app.handle(new Request(url + "/" + item.id))).json()).toEqual(item);
  expect((await app.handle(new Request(url + "/missing"))).status).toBe(404);
  expect((await post(" ")).status).toBe(422);
});
`,
  };
  for (const file of Object.keys(files))
    if (await Bun.file(file).exists()) throw new Error(`Already exists: ${file}`);
  for (const [file, content] of Object.entries(files)) {
    if (dryRun) console.log(`WOULD CREATE ${file}`);
    else await write(file, content);
  }
  console.log(
    `Mount in src/app.ts:\nimport { ${camel}Routes } from "./features/${name}/${name}.routes";\n.use(${camel}Routes())`,
  );
}

export async function createProject(name: string) {
  names(name);
  const dir = path.join(process.cwd(), name);
  try {
    if ((await fs.readdir(dir)).length > 0) {
      throw new Error(`Target directory "${name}" already exists and is not empty.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await json(path.join(dir, "package.json"), {
    name,
    version: "0.1.0",
    private: true,
    type: "module",
    engines: { bun: `>=${DEFAULT_BUN_VERSION}` },
    packageManager: `bun@${DEFAULT_BUN_VERSION}`,
    scripts: {
      dev: "techne dev",
      start: "techne start",
      build: "techne build",
      "build:aot": "techne build --aot --trim",
      "build:bundle": "techne build --target=bun --minify",
      "build:linux": "techne build --compile --target=bun-linux-x64",
      "build:linux:arm64": "techne build --compile --target=bun-linux-arm64",
      "deploy:docker": "techne deploy --target docker",
      "deploy:docker:aot": "techne deploy --target docker --mode aot",
      test: "bun test",
      typecheck: "tsc --noEmit",
      lint: "techne lint",
      format: "bun fmt",
      "format:check": "bun fmt --check",
      check: "bun run typecheck && bun run format:check && techne doctor --strict",
    },
    dependencies: { "@kaonashi-dev/techne": "github:kaonashi-dev/techne" },
    devDependencies: {
      "@types/bun": "^1.4.4",
      typescript: "^7.0.2",
    },
  });
  await write(path.join(dir, ".bun-version"), `${DEFAULT_BUN_VERSION}\n`);
  await json(path.join(dir, "tsconfig.json"), {
    compilerOptions: {
      target: "ESNext",
      module: "Preserve",
      moduleResolution: "Bundler",
      strict: true,
      verbatimModuleSyntax: true,
      skipLibCheck: true,
      noEmit: true,
      types: ["bun"],
    },
    include: ["src/**/*.ts", "tests/**/*.ts"],
  });
  await write(
    path.join(dir, "bunfig.toml"),
    `[fmt]
printWidth = 100
ignorePatterns = ["*.md", "*.json", ".*.json"]

# Keeps \`bun lint\` from inheriting a parent directory's [lint] settings.
[lint]
ignorePatterns = ["dist/"]
`,
  );
  await write(path.join(dir, ".gitignore"), "node_modules\ndist\ncoverage\n.env\n.DS_Store");
  await write(path.join(dir, ".env.example"), "PORT=3000\nHOST=0.0.0.0");
  await write(
    path.join(dir, "AGENTS.md"),
    `# Application guide

Start at src/app.ts. Run bunx techne routes, then bunx techne graph --focus <id>.
Treat convention links as hints. Keep domain code independent of HTTP and pass dependencies explicitly.
Use src/inspect.ts for offline composition and src/main.ts for resources and signals.
Verify with bun test and bun run check. Run bun run lint on Bun canary.`,
  );
  await write(
    path.join(dir, "src/inspect.ts"),
    `import { buildApp } from "./app";

export default { app: buildApp(), profile: "memory" };`,
  );
  await write(
    path.join(dir, "src", "features", "greeting", "greeting.service.ts"),
    `export function createGreetingService(message: string) {
  return { greet: () => ({ message }) };
}

export type GreetingService = ReturnType<typeof createGreetingService>;
`,
  );
  await write(
    path.join(dir, "src", "features", "greeting", "greeting.routes.ts"),
    `import { createApp } from "@kaonashi-dev/techne";
import type { GreetingService } from "./greeting.service";

export function greetingRoutes(service: GreetingService) {
  return createApp().get("/", () => service.greet());
}
`,
  );
  await write(
    path.join(dir, "src", "app.ts"),
    `import { createApp } from "@kaonashi-dev/techne";
import { createGreetingService } from "./features/greeting/greeting.service";
import { greetingRoutes } from "./features/greeting/greeting.routes";

export function buildApp(message = "Hello from Techne!") {
  const greeting = createGreetingService(message);
  return createApp()
    .get("/healthz", () => ({ healthy: true }))
    .use(greetingRoutes(greeting));
}

export type App = ReturnType<typeof buildApp>;
`,
  );
  await write(
    path.join(dir, "src", "main.ts"),
    `import { buildApp } from "./app";

if (process.argv.includes("--healthcheck")) {
  const port = Number(Bun.env.PORT ?? 3000);
  const healthy = await fetch(\`http://127.0.0.1:\${port}/healthz\`)
    .then((response) => response.ok)
    .catch(() => false);
  process.exit(healthy ? 0 : 1);
}

const app = buildApp().listen({
  port: Number(Bun.env.PORT ?? 3000),
  hostname: Bun.env.HOST ?? "0.0.0.0",
});

let stopping: Promise<unknown> | undefined;
const stop = () => (stopping ??= Promise.resolve(app.stop()));
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
`,
  );
  await write(
    path.join(dir, "tests", "app.test.ts"),
    `import { expect, test } from "bun:test";
import { buildApp } from "../src/app";

test("greets through the HTTP boundary", async () => {
  const app = buildApp("Hello test");
  const response = await app.handle(new Request("http://localhost/"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ message: "Hello test" });
});
`,
  );
  await write(
    path.join(dir, "README.md"),
    `# ${name}

Run \`bun install\`, then \`bun run dev\`. Verify with \`bun test\` and \`bun run check\`.

- \`src/app.ts\` composes services and native feature plugins.
- \`src/main.ts\` owns environment configuration and the HTTP server.
- \`src/features/<name>/\` keeps routes and business logic together.
- Dependencies are ordinary function arguments. Tests pass fakes directly.
- Return the app chain from route factories to preserve inferred API types.

Generate a feature with \`bunx techne g resource users\`, then import and mount it
explicitly in \`src/app.ts\`.
Inspect with \`bunx techne routes\`, \`bunx techne graph --focus users.create\`,
and \`bunx techne openapi\`. Run \`bun run lint\` separately on canary.

- \`bun run build\` produces a standalone binary at \`dist/app\` (no Bun required on the server).
- \`bun run build:linux\` cross-compiles a Linux x64 binary.
- \`bun run build:aot\` is the experimental machine-code build (Bun 1.5+/canary; no cross-compile).
  Run it with the pinned canary Bun on PATH.
- \`bun run build:bundle\` produces \`dist/app.bun\`, a JS bundle that runs with Bun.
`,
  );
  await generateDockerfile({ outDir: dir });
  console.log(`\nProject ${name} created. Run bun install and bun run dev inside ${name}.`);
}
