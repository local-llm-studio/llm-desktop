// pnpm release <version> [--build] [--publish]
// One command for a new release of the Windows installer, in three steps that each run only when
// asked (a build takes about 10 minutes, and publishing is visible to everyone):
//   (always)   set <version> in the four places the app reads it: llm-backend/app/__init__.py
//              (the update check compares it with the latest release), llm-backend/pyproject.toml,
//              llm-frontend/package.json and llm-desktop/package.json
//   --build    pnpm prepare-resources, pnpm dist, pnpm checksums (dist/SHA256SUMS)
//   --publish  a GitHub release v<version> in Tompmk/local-llm-studio-download with the installer
//              and SHA256SUMS (the app's update check refuses an installer without it). Uses the
//              GitHub CLI (`gh auth login` first); no token is read or stored here.
// Commands run with argument lists (no shell), and <version> must be plain X.Y.Z.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseNotes } from "./release-notes.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(DESKTOP, "..");
const REPO = "Tompmk/local-llm-studio-download";
const SETUP = join(DESKTOP, "dist", "LocalLLMStudio-Setup.exe");
const SUMS = join(DESKTOP, "dist", "SHA256SUMS");
// the GitHub CLI: GH_PATH, else the per-user install (a terminal opened before it was added to PATH
// does not find it by name), else "gh" on PATH
const LOCAL_GH = join(process.env.LOCALAPPDATA ?? "", "Programs", "gh", "bin", "gh.exe");
const GH = process.env.GH_PATH || (existsSync(LOCAL_GH) ? LOCAL_GH : "gh");

const [version, ...flags] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) fail("usage: pnpm release <X.Y.Z> [--build] [--publish]");
const unknown = flags.filter((f) => f !== "--build" && f !== "--publish");
if (unknown.length) fail(`unknown option: ${unknown.join(" ")}`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(cmd, args, cwd = DESKTOP) {
  console.log(`> ${cmd} ${args.join(" ")}`);
  // pnpm is a .cmd on Windows: it needs a shell there; the arguments are fixed strings here
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: cmd === "pnpm" });
  if (r.status !== 0) fail(`${cmd} failed (${r.status ?? r.error?.message})`);
}

/** git's output, or "" when it fails (e.g. no tag yet). */
function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

const parts = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/** Replace the one version string a file holds; the file must hold exactly one. */
function setVersion(file, pattern, make) {
  const path = join(ROOT, file);
  const text = readFileSync(path, "utf8");
  const found = text.match(new RegExp(pattern.source, "gm")) ?? [];
  if (found.length !== 1) fail(`${file}: expected one version line, found ${found.length}`);
  writeFileSync(path, text.replace(pattern, make(version)));
  return found[0];
}

// 1. the version, everywhere it is read
const current = readFileSync(join(ROOT, "llm-backend", "app", "__init__.py"), "utf8").match(/"(\d+\.\d+\.\d+)"/)?.[1];
if (current !== version) {
  if (current && !newer(version, current)) fail(`${version} is not newer than ${current}`);
  setVersion("llm-backend/app/__init__.py", /^__version__ = ".*"$/m, (v) => `__version__ = "${v}"`);
  setVersion("llm-backend/pyproject.toml", /^version = ".*"$/m, (v) => `version = "${v}"`);
  setVersion("llm-frontend/package.json", /^ {2}"version": ".*",$/m, (v) => `  "version": "${v}",`);
  setVersion("llm-desktop/package.json", /^ {2}"version": ".*",$/m, (v) => `  "version": "${v}",`);
  console.log(`version ${current} -> ${version} (commit these four files)`);
} else {
  console.log(`version is already ${version}`);
}

// 2. the installer and its checksum
if (flags.includes("--build")) {
  run("pnpm", ["prepare-resources"]);
  run("pnpm", ["dist"]);
  run("pnpm", ["checksums"]);
}

// 3. the release
if (flags.includes("--publish")) {
  // the installer must be this version's build, and SHA256SUMS must match it
  const built = readFileSync(join(DESKTOP, "dist", "win-unpacked", "resources", "backend", "app", "__init__.py"), "utf8");
  if (!built.includes(`"${version}"`)) fail(`dist/ is not a build of ${version}: run with --build first`);
  const hash = createHash("sha256").update(readFileSync(SETUP)).digest("hex");
  if (!readFileSync(SUMS, "utf8").startsWith(hash)) fail("SHA256SUMS does not match the installer: run pnpm checksums");
  run(GH, ["auth", "status"]);
  const notesFile = join(DESKTOP, "dist", "release-notes.md");
  writeFileSync(notesFile, releaseNotes(version, hash, git));
  run(GH, ["release", "create", `v${version}`, SETUP, SUMS, "--repo", REPO, "--title", `v${version}`, "--notes-file", notesFile]);
  // the next release lists what changed after this one
  run("git", ["tag", `v${version}`], ROOT);
  console.log(`published v${version}: https://github.com/${REPO}/releases/tag/v${version}`);
}
