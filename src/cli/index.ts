#!/usr/bin/env bun
import * as path from "path";
import {
  generateRoutes,
  generateFeature,
  generateService,
  generateResource,
  generateMiddleware,
  generateGuard,
  generateFilter,
  generateSchema,
  generateHook,
  generateDockerfile,
  generateCommand,
  createProject,
} from "./generators";
import { runLint } from "./lint";
import { detectAotSupport, runBuild } from "./build";
import { AOT_PREVIEW_DOCKER_TAG, DEFAULT_BUN_VERSION } from "./bun-version";

const args = process.argv.slice(2);
const command = args[0];

// ─── ANSI helpers ────────────────────────────────────────────────────────────
const ANSI = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
};

function ok(msg: string) {
  console.log(`${ANSI.green}✓${ANSI.reset} ${msg}`);
}
function warn(msg: string) {
  console.log(`${ANSI.yellow}⚠${ANSI.reset} ${msg}`);
}
function fail(msg: string) {
  console.log(`${ANSI.red}✗${ANSI.reset} ${msg}`);
}

function flag(name: string): boolean {
  return args.includes(name);
}

function flagValue(name: string): string | undefined {
  const i = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (i !== -1 && args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  if (i === -1 || i === args.length - 1) return undefined;
  return args[i + 1];
}

/** Report names accepted by `--explain`. A bare `--explain` means the default report. */
const EXPLAIN_REPORTS = new Set(["json", "guards", "guards-json", "trim", "allocations"]);

/** Reads an optional value: `--explain`, `--explain=json`, or absent. */
function optionalFlagValue(name: string): string | undefined {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const next = args[i + 1];
  return next && EXPLAIN_REPORTS.has(next) ? next : "";
}

/** Reads every `--name value` and `--name=value` occurrence. */
function flagValues(name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === name) {
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        values.push(next);
        i++;
      }
    } else if (arg.startsWith(`${name}=`)) {
      values.push(arg.slice(name.length + 1));
    }
  }
  return values;
}

function positionalArgAfterCommand(defaultValue: string): string {
  const valueFlags = new Set([
    "--out",
    "--target",
    "--port",
    "--bun-version",
    "--manifest",
    "--aot-harden",
    "--asset",
    "--define",
    "--mode",
  ]);
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--explain") {
      const next = args[i + 1];
      if (next && EXPLAIN_REPORTS.has(next)) i++;
      continue;
    }
    if (valueFlags.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("--")) continue;
    return arg;
  }
  return defaultValue;
}

async function runEntry(opts: { hot: boolean; inspect: boolean; port?: string; entry?: string }) {
  const entry = opts.entry ?? "src/main.ts";
  const bunArgs: string[] = ["bun"];
  if (opts.hot) bunArgs.push("--hot");
  if (opts.inspect) bunArgs.push("--inspect");
  bunArgs.push("run", entry);

  const env: Record<string, string> = { ...Bun.env } as Record<string, string>;
  if (opts.port) env.PORT = opts.port;

  const proc = Bun.spawn(bunArgs, {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
    env,
  });
  const exitCode = await proc.exited;
  process.exit(exitCode ?? 0);
}

async function runTests(pattern: string | undefined, watch: boolean, coverage: boolean) {
  const testArgs: string[] = ["bun", "test"];
  if (pattern) testArgs.push(pattern);
  if (watch) testArgs.push("--watch");
  if (coverage) testArgs.push("--coverage");

  const proc = Bun.spawn(testArgs, {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  const exitCode = await proc.exited;
  process.exit(exitCode ?? 0);
}

async function readJsonIfExists(filePath: string): Promise<unknown | undefined> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return undefined;
  try {
    const text = await file.text();
    // strip trailing commas and // comments for tolerant parsing
    const cleaned = text
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(cleaned);
  } catch {
    return undefined;
  }
}

async function exists(filePath: string): Promise<boolean> {
  return Bun.file(filePath).exists();
}

async function doctor() {
  let hasError = false;

  console.log(`${ANSI.dim}Techne doctor${ANSI.reset}\n`);

  // Bun version
  if (Bun.semver.order(Bun.version, DEFAULT_BUN_VERSION) < 0) {
    fail(`Bun ${Bun.version}: upgrade to ${DEFAULT_BUN_VERSION} or later`);
    hasError = true;
  } else ok(`Bun ${Bun.version}`);

  // tsconfig.json
  const tsconfigPath = path.join(process.cwd(), "tsconfig.json");
  if (await exists(tsconfigPath)) {
    const tsconfig = (await readJsonIfExists(tsconfigPath)) as
      { compilerOptions?: { strict?: boolean } } | undefined;
    if (!tsconfig) {
      warn(`tsconfig.json present but could not be parsed`);
    } else {
      ok(`tsconfig.json present`);
      const opts = tsconfig.compilerOptions ?? {};
      if (opts.strict === true) {
        ok(`tsconfig: strict type checking enabled`);
      } else {
        warn(`Enable tsconfig strict mode for reliable route inference`);
      }
    }
  } else {
    fail(`tsconfig.json missing`);
    hasError = true;
  }

  // src/main.ts
  if (await exists(path.join(process.cwd(), "src/main.ts"))) {
    ok(`src/main.ts present`);
  } else {
    fail(`src/main.ts missing`);
    hasError = true;
  }

  // Explicit composition root
  if (await exists(path.join(process.cwd(), "src/app.ts"))) {
    ok(`src/app.ts composition root present`);
  } else {
    warn(`src/app.ts not found; compose the app explicitly before listening`);
  }

  // .env
  if (await exists(path.join(process.cwd(), ".env"))) {
    ok(`.env present`);
  } else {
    warn(`.env not found`);
  }

  // .env.example
  if (await exists(path.join(process.cwd(), ".env.example"))) {
    ok(`.env.example present`);
  } else {
    warn(`.env.example not found`);
  }

  if (await exists("src/inspect.ts")) {
    const { loadGraph, operations } = await import("./graph");
    const graph = await loadGraph();
    for (const issue of graph.diagnostics) warn(issue);
    if (flag("--strict") && graph.diagnostics.length) hasError = true;
    ok(`src/inspect.ts exports an app with ${operations(graph).length} routes`);
  }
  process.exit(hasError ? 1 : 0);
}

function printHelp() {
  console.log(`
Techne CLI

Usage:
  techne new <project-name>
  techne dev [--port N] [--inspect]
  techne start [--port N]
  techne test [pattern] [--watch] [--coverage]
  techne build|b [entry] [--out <file>] [--minify] [--precompile]          (standalone binary, default)
  techne build|b [entry] --target <bun|node|browser> [--out <file>] [--minify]  (JS bundle)
  techne build|b [entry] --aot [--trim] [--explain[=json]] [--out <file>]  (AOT binary; Bun 1.5/canary)
  techne deploy --target docker [--mode binary|bundle|aot] [--out Dockerfile] [--port N] [--bun-version V] [--dry-run] [--force]
  techne doctor [--strict]
  techne routes [--json] [--entry src/inspect.ts]
  techne graph [--json] [--focus <id> | --impact <id> | --diff <graph.json>] [--entry <file>]
  techne openapi [--entry src/inspect.ts]
  techne lint [bun lint flags]                                                (native bun lint; needs Bun canary)
  techne run <command> [args...]
  techne list
  techne generate|g <type> <name>

Available generators:
  feature         (native app plugin factory)
  routes          (typed HTTP boundary)
  service
  resource [--dry-run]
  middleware
  guard
  filter
  hook
  schema
  command         (legacy decorator-based console command)
  docker          (writes Dockerfile + .dockerignore; supports --mode, --port, --bun-version, --out, --force, --dry-run)
  client          (legacy RPC codegen; native apps export their inferred App type)

Build modes:
  (default)        Standalone binary via bun build --compile. Output: dist/app. No runtime needed on server.
  --target=bun     JS bundle that runs with Bun. Output: dist/app.bun.
  --target=node    JS bundle (ESM) for Node.js.
  --target=browser JS bundle for the browser.
  --aot            Machine-code binary via bun compile. Experimental; requires Bun 1.5+/canary.
                   Cannot cross-compile: build on each target platform.

Build flags:
  --minify / --no-minify       Minify output (default: on for binaries).
  --sourcemap / --no-sourcemap Source map (default: on for JIT binaries; AOT reports sources already).
  --compile                    Force a standalone binary; add --target to cross-compile.
  --no-aot                     Build a JIT binary (the default).
  --bytecode                   Embed bytecode (JIT binaries only; implies --format=esm).
  --trim                       Remove unused Bun/Node APIs (requires --aot).
  --explain[=json]             AOT slow-path report (requires --aot).
  --aot-allow-code-from-disk   Allow dynamic code loading (requires --aot).
  --aot-harden <checks>        AOT runtime hardening, e.g. proof-checks (requires --aot).
  --asset <path>               Embed a file/directory (repeatable).
  --define <key=value>         Build-time constant (repeatable).
  --manifest <file>            Write a JSON build manifest/BOM.
  --precompile                 Legacy decorator route manifest. Native apps compile their routes at startup.

Deploy targets:
  docker   Multi-stage Bun Dockerfile (binary by default; bundle or AOT optional)
           Planned: fly, railway, cloudflare, bun-vm
  `);
}

async function loadUserConfig(): Promise<any> {
  const cwd = process.cwd();
  const CANDIDATES = ["techne.config.ts", "techne.config.js", "techne.config.mjs"];
  let configPath: string | undefined;
  for (const name of CANDIDATES) {
    const candidate = path.join(cwd, name);
    if (await exists(candidate)) {
      configPath = candidate;
      break;
    }
  }
  if (!configPath) {
    fail(
      `techne.config.ts not found in ${cwd}. Create one with \`export default defineTechneConfig({ controllers: [...] })\` and re-run.`,
    );
    process.exit(1);
  }
  const cfgMod = await import(configPath!);
  const config = cfgMod?.default;
  if (!config) {
    fail(`techne.config.ts must export a default flat app config.`);
    process.exit(1);
  }
  return config;
}

async function runGenerateClient() {
  const out = flagValue("--out") ?? "src/routes.generated.ts";
  const cwd = process.cwd();

  try {
    const config = await loadUserConfig();

    // Lazy-import to keep CLI startup fast for unrelated commands.
    const { TechneFactory } = await import("../factory/techne-factory");
    const { generateRoutesType } = await import("../contract/codegen");

    const app = await TechneFactory.create({ ...config, logger: false });
    const source = generateRoutesType(app);

    const outPath = path.isAbsolute(out) ? out : path.join(cwd, out);
    await Bun.write(outPath, source);
    ok(`Wrote ${path.relative(cwd, outPath)}`);

    // Make sure we don't keep the event loop alive after the CLI returns.
    await app.close();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fail(`generate client failed: ${message}`);
    process.exit(1);
  }
}

async function runDeploy() {
  const target = flagValue("--target");
  if (!target || target !== "docker") {
    console.error(
      `techne deploy: only --target docker is supported for now (planned: fly, railway, cloudflare, bun-vm)`,
    );
    process.exit(1);
  }
  await runDockerGenerate({ requireTarget: false });
}

async function runDockerGenerate(_opts: { requireTarget: boolean }) {
  const out = flagValue("--out") ?? "Dockerfile";
  const portRaw = flagValue("--port");
  const port = portRaw ? Number(portRaw) : 3000;
  if (!Number.isFinite(port) || port <= 0) {
    console.error(`techne: invalid --port value "${portRaw}"`);
    process.exit(1);
  }
  const bunVersion =
    flagValue("--bun-version") ??
    (flag("--aot") || flagValue("--mode") === "aot" ? AOT_PREVIEW_DOCKER_TAG : DEFAULT_BUN_VERSION);
  const modeRaw = flag("--aot") ? "aot" : (flagValue("--mode") ?? "binary");
  if (modeRaw !== "binary" && modeRaw !== "bundle" && modeRaw !== "aot") {
    fail(`techne deploy: invalid --mode "${modeRaw}" (use binary, bundle or aot)`);
    process.exit(1);
  }
  const mode = modeRaw;
  const dryRun = flag("--dry-run");
  const force = flag("--force");

  try {
    const result = await generateDockerfile({
      outDir: process.cwd(),
      port,
      bunVersion,
      mode,
      outName: out,
      force,
      dryRun,
      writeDockerignore: true,
    });

    if (dryRun) {
      console.log(result.dockerfile);
      if (result.dockerignore) {
        console.log(`# --- .dockerignore ---`);
        console.log(result.dockerignore);
      }
      return;
    }

    console.log(`\nNext steps:`);
    console.log(`  docker build -t app .`);
    console.log(`  docker run -p ${port}:${port} app`);
    console.log(`  docker compose up\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`techne: ${message}`);
    process.exit(1);
  }
}

async function main() {
  if (command === "new") {
    const projectName = args[1];
    if (!projectName) {
      console.error("Please specify a project name: techne new <project-name>");
      process.exit(1);
    }
    await createProject(projectName);
  } else if (command === "dev") {
    await runEntry({
      hot: true,
      inspect: flag("--inspect"),
      port: flagValue("--port"),
    });
  } else if (command === "start") {
    await runEntry({
      hot: false,
      inspect: false,
      port: flagValue("--port"),
    });
  } else if (command === "test") {
    const watch = flag("--watch");
    const coverage = flag("--coverage");
    // first positional arg after "test" that isn't a flag
    let pattern: string | undefined;
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--watch" || a === "--coverage") continue;
      pattern = a;
      break;
    }
    if (!pattern) pattern = "tests/";
    await runTests(pattern, watch, coverage);
  } else if (command === "doctor") {
    await doctor();
  } else if (command === "routes" || command === "graph" || command === "openapi") {
    const { loadGraph, operations, focus, diff, openapi } = await import("./graph");
    const graph = await loadGraph(flagValue("--entry"));
    const id = flagValue("--focus") ?? flagValue("--impact");
    const view = id ? focus(graph, id, flagValue("--impact") !== undefined) : graph;
    const baseline = flagValue("--diff");
    for (const issue of graph.diagnostics) console.error(issue);
    if (command === "routes" && !flag("--json")) {
      for (const route of operations(view))
        console.log(`${route.method.padEnd(8)} ${route.path}  ${route.id}`);
    } else {
      const result =
        command === "routes"
          ? operations(view)
          : command === "openapi"
            ? openapi(view)
            : baseline
              ? diff(await Bun.file(baseline).json(), view)
              : view;
      console.log(JSON.stringify(result, null, 2));
    }
  } else if (command === "lint") {
    process.exit(await runLint(args.slice(1)));
  } else if (command === "deploy") {
    await runDeploy();
  } else if (command === "run") {
    const name = args[1];
    if (!name) {
      console.error("Usage: techne run <command> [args...]");
      process.exit(1);
    }
    const config = await loadUserConfig();
    const { TechneFactory } = await import("../factory/techne-factory");
    const app = await TechneFactory.createConsoleApplication({ ...config, logger: false });
    const code = await app.run(name, args.slice(2));
    await app.close();
    process.exit(code);
  } else if (command === "list") {
    const config = await loadUserConfig();
    const { TechneFactory } = await import("../factory/techne-factory");
    const app = await TechneFactory.createConsoleApplication({ ...config, logger: false });
    app.list();
    await app.close();
    process.exit(0);
  } else if (command === "generate" || command === "g") {
    const type = args[1];

    if (!type) {
      console.error("Usage: techne generate <type> <name>");
      process.exit(1);
    }

    if (type === "docker") {
      await runDockerGenerate({ requireTarget: false });
      return;
    }

    if (type === "client") {
      await runGenerateClient();
      return;
    }

    const name = args[2];
    if (!name) {
      console.error("Usage: techne generate <type> <name>");
      process.exit(1);
    }

    switch (type) {
      case "feature":
      case "module":
        await generateFeature(name);
        break;
      case "routes":
      case "controller":
        await generateRoutes(name);
        break;
      case "service":
        await generateService(name);
        break;
      case "resource":
        await generateResource(name, flag("--dry-run"));
        break;
      case "middleware":
        await generateMiddleware(name);
        break;
      case "guard":
        await generateGuard(name);
        break;
      case "filter":
        await generateFilter(name);
        break;
      case "hook":
        await generateHook(name);
        break;
      case "schema":
      case "dto":
        await generateSchema(name);
        break;
      case "command":
        await generateCommand(name);
        break;
      default:
        console.error(`Unknown generator type: ${type}`);
        process.exit(1);
    }
  } else if (command === "build" || command === "b") {
    if (flag("--precompile")) {
      const { precompileRoutes } = await import("./precompile");
      const result = await precompileRoutes(process.cwd());
      ok(`Precompiled ${result.routes} route(s) to ${path.relative(process.cwd(), result.path)}`);
    }

    const entry = positionalArgAfterCommand("src/main.ts");
    const out = flagValue("--out");
    const target = flagValue("--target");
    const aot = flag("--aot");
    const noAot = flag("--no-aot");
    const explainRaw = optionalFlagValue("--explain");
    const minify = flag("--minify") ? true : flag("--no-minify") ? false : undefined;
    const sourcemap = flag("--sourcemap") ? true : flag("--no-sourcemap") ? false : undefined;

    if (aot && noAot) {
      fail("--aot and --no-aot cannot be used together.");
      process.exit(1);
    }
    if (aot && target) {
      fail(
        "AOT cannot cross-compile. Build on the target platform, or omit --aot to cross-compile a JIT binary.",
      );
      process.exit(1);
    }
    if (aot && !detectAotSupport()) {
      fail(
        `Bun ${Bun.version} does not support AOT (no \`bun compile\`). Use Bun 1.5+ or a canary build; stable builds may accept --aot but silently ignore it.`,
      );
      process.exit(1);
    }
    if (aot && (await exists(path.join(process.cwd(), "techne.config.ts")))) {
      warn(
        "AOT cannot load techne.config.ts at runtime. Use the native path (environment in main.ts) or build with --aot-allow-code-from-disk.",
      );
    }
    if (aot && flag("--precompile")) {
      warn(
        "--precompile writes .techne/routes.json at runtime; AOT binaries do not embed it. Build with --no-aot or embed it with --asset .techne.",
      );
    }

    // Binary is the default. A --target selects a JS bundle unless --compile
    // is also passed, matching the previous CLI behavior.
    const compile = aot || flag("--compile") || !target;
    const ext = path.extname(entry);
    const outDefault = compile
      ? "dist/app"
      : ext === ".ts"
        ? "dist/app.bun"
        : entry.replace(ext, ".bun");

    try {
      await runBuild({
        entry,
        out: out ?? outDefault,
        target,
        compile,
        aot,
        trim: flag("--trim"),
        explain: explainRaw === undefined ? undefined : explainRaw || true,
        allowCodeFromDisk: flag("--aot-allow-code-from-disk"),
        aotHarden: flagValue("--aot-harden"),
        bytecode: flag("--bytecode"),
        minify,
        sourcemap,
        assets: flagValues("--asset"),
        defines: flagValues("--define"),
        manifest: flagValue("--manifest"),
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  } else {
    printHelp();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
