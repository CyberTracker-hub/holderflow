#!/usr/bin/env node
/**
 * The local DAM.FUN demo, in one command:
 *
 *   pnpm demo
 *
 * Starts the simulation API (port 4000) and the site (port 3000) and prints the address to open.
 * Needs nothing but `pnpm install`: no database, no Redis, no RPC endpoint, no .env, no wallet.
 * Nothing in it can sign or send a transaction.
 *
 *   pnpm demo -- --fresh     start from the fixed test data again (forgets simulated launches)
 *   pnpm demo -- --build     serve a production build of the site instead of the dev server
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const apiPort = process.env.API_PORT ?? "4000";
const webPort = process.env.WEB_PORT ?? "3000";
const stateFile = resolve(root, "apps/api/data/dam-demo.json");
if (args.has("--fresh")) rmSync(stateFile, { force: true });

// The demo never reads a real deployment's settings: these values are fixed here and nothing else is passed on.
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA,
  SystemRoot: process.env.SystemRoot,
  NODE_ENV: undefined,
  API_PORT: apiPort,
  DAM_DEMO_FILE: stateFile,
  NEXT_PUBLIC_API_URL: `http://localhost:${apiPort}`,
  NEXT_PUBLIC_APP_URL: `http://localhost:${webPort}`,
  NEXT_PUBLIC_SOLANA_NETWORK: "localnet",
  NEXT_PUBLIC_RECIPIENT_MODE: "burn",
  NEXT_PUBLIC_DAM_SIMULATION: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};
for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];

const windows = process.platform === "win32";
const children = [];
function end(child) {
  try {
    if (windows) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}
function run(name, command, commandArgs, cwd, { once = false } = {}) {
  // Each child leads its own process group, so stopping it also stops what it started (pnpm starts node).
  const child = spawn(command, commandArgs, { cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: windows, detached: !windows });
  const tag = `[${name}] `;
  const pipe = (stream, target) => stream.on("data", (chunk) => target.write(String(chunk).replace(/^(?=.)/gm, tag)));
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  children.push(child);
  child.on("exit", (code) => {
    children.splice(children.indexOf(child), 1);
    // A one-off step (the build) is expected to end; a server that ends takes the demo down with it.
    if (stopping || once) return;
    console.error(`${tag}stopped (exit ${code}). Stopping the demo.`);
    stop(code ?? 1);
  });
  return child;
}

let stopping = false;
function stop(code = 0) {
  stopping = true;
  for (const child of [...children]) end(child);
  setTimeout(() => process.exit(code), 500);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

const pnpm = windows ? "pnpm.cmd" : "pnpm";
run("api", pnpm, ["exec", "tsx", "src/demo.ts"], resolve(root, "apps/api"));

async function waitFor(url, label) {
  for (let i = 0; i < 240; i++) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not start within two minutes.`);
}

try {
  await waitFor(`http://localhost:${apiPort}/v1/dam/status`, "The demo API");
  const web = resolve(root, "apps/web");
  if (args.has("--build")) {
    await new Promise((done, fail) => run("build", pnpm, ["exec", "next", "build"], web, { once: true }).on("exit", (code) => (code === 0 ? done() : fail(new Error("The site did not build.")))));
    run("web", pnpm, ["exec", "next", "start", "--port", webPort], web);
  } else {
    run("web", pnpm, ["exec", "next", "dev", "--port", webPort], web);
  }
  await waitFor(`http://localhost:${webPort}/`, "The site");
  console.log(`\n  DAM.FUN demo is running (simulation: fixed test data, nothing real).\n\n    Open  http://localhost:${webPort}\n    API   http://localhost:${apiPort}/v1/dam/status\n\n  Ctrl+C stops it. "pnpm demo -- --fresh" starts from the fixed test data again.\n`);
} catch (error) {
  console.error(error.message);
  stop(1);
}
