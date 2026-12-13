import type { ScenarioResult } from "../benchmarks/scenarios";

async function sample(cwd: string) {
  const proc = Bun.spawn(
    [
      process.execPath,
      "run",
      "benchmarks/native.ts",
      ...(process.argv.includes("--full") ? [] : ["--quick"]),
      "--json",
    ],
    { cwd, stdout: "pipe", stderr: "inherit" },
  );
  const json = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error(`Benchmark failed in ${cwd}`);
  return JSON.parse(json) as ScenarioResult[];
}

const base = process.argv[2];
if (!base || !(await Bun.file(`${base}/benchmarks/native.ts`).exists())) {
  console.log("Native benchmark unreviewed: no comparable base checkout");
  process.exit(0);
}
const before: ScenarioResult[][] = [];
const after: ScenarioResult[][] = [];
for (let i = 0; i < 5; i++) {
  for (const cwd of i % 2 ? [base, "."] : [".", base])
    (cwd === base ? before : after).push(await sample(cwd));
}
console.log({
  bun: Bun.version,
  platform: process.platform,
  arch: process.arch,
  mode: process.argv.includes("--full") ? "full" : "quick",
  runs: 5,
});
for (const { name, request } of before[0].filter((row) => row.name === "Techne native")) {
  for (const metric of ["rps", "p95Us"] as const) {
    function median(runs: ScenarioResult[][]) {
      return runs
        .map((rows) => rows.find((r) => r.name === name && r.request === request)?.[metric] ?? NaN)
        .sort((a, b) => a - b)[2];
    }
    const previous = median(before),
      current = median(after);
    if (!Number.isFinite(current)) throw new Error(`Missing native benchmark ${request}`);
    const delta = current / previous - 1;
    const warning = (metric === "rps" ? -delta : delta) > 0.1;
    console.log(
      `${warning ? "::warning::" : ""}${request} ${metric}: ${previous.toFixed(1)} -> ${current.toFixed(1)} (${(100 * delta).toFixed(1)}%)`,
    );
  }
}
