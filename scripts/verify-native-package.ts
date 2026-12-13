import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "techne-package-"));
async function run(cwd: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    stdout: "ignore",
    stderr: "inherit",
    env: { ...Bun.env, PATH: dir, BUN_INSTALL_CACHE_DIR: join(dir, "cache") },
  });
  if (await child.exited) throw new Error(`Failed: bun ${args.join(" ")}`);
}
try {
  await run(process.cwd(), "pm", "pack", "--ignore-scripts", "--filename", join(dir, "techne.tgz"));
  await Bun.write(
    join(dir, "package.json"),
    JSON.stringify({
      name: "native-package-test",
      dependencies: { "@kaonashi-dev/techne": "file:./techne.tgz" },
    }),
  );
  await run(dir, "install", "--production", "--ignore-scripts", "--registry=http://127.0.0.1:1");
  await run(
    dir,
    "--no-install",
    "-e",
    `import {createApp} from "@kaonashi-dev/techne";
    import {health} from "@kaonashi-dev/techne/ops";
    import {Queue} from "@kaonashi-dev/techne/jobs";
    import {Http} from "@kaonashi-dev/techne/http";
    const app=createApp().use(health(()=>true));
    if(!Http || !Queue || !(await app.handle(new Request("http://local/readyz"))).ok) throw Error("Package smoke failed");`,
  );
  await run(
    dir,
    "--no-install",
    "node_modules/@kaonashi-dev/techne/src/cli/index.ts",
    "new",
    "sample",
  );
  const project = join(dir, "sample");
  await run(
    project,
    "--no-install",
    "../node_modules/@kaonashi-dev/techne/src/cli/index.ts",
    "routes",
  );
  await run(project, "build", "--compile", "src/main.ts", "--outfile", "app");
  console.log(
    `Production install and CLI passed, binary ${(await Bun.file(join(project, "app")).stat()).size} bytes`,
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
