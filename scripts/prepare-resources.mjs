// pnpm prepare-resources
// Builds llm-desktop/build/ with everything the installer ships besides Electron itself:
//   build/python    Python 3.11.9 "embeddable" (python.org) + the backend's core packages + pip
//   build/backend   llm-backend app code, migrations, alembic.ini, the training and voice_lab scripts (no tests, no venv)
//   build/frontend  the built llm-frontend (dist/)
// Torch and the voice packages are NOT included (PROMPT.md: no torch or voice models in the core
// install); the app shows the pip command to add them to this Python later. The tiny `agent`
// extra (send2trash, for Agent mode's delete to the Recycle Bin) is included.
const BUNDLED_EXTRAS = ["agent"];
//
// Needs: Windows, the llm-backend venv (Python 3.11, used only to run pip), pnpm, internet for
// the Python download and the packages.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = join(HERE, "..");
const ROOT = join(DESKTOP, "..");
const BACKEND = join(ROOT, "llm-backend");
const FRONTEND = join(ROOT, "llm-frontend");
const BUILD = join(DESKTOP, "build");
const CACHE = join(DESKTOP, "build-cache");

// 3.11.9 is the last 3.11 release with Windows binaries (checked 2026-10-08).
const PY_VERSION = "3.11.9";
const PY_URL = `https://www.python.org/ftp/python/${PY_VERSION}/python-${PY_VERSION}-embed-amd64.zip`;
const HOST_PYTHON = join(BACKEND, ".venv", "Scripts", "python.exe");

function step(msg) {
  console.log(`\n== ${msg}`);
}

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

/** Core dependencies from llm-backend/pyproject.toml ([project] dependencies, not extras). */
function coreDependencies() {
  const toml = readFileSync(join(BACKEND, "pyproject.toml"), "utf8");
  const block = toml.match(/^dependencies = \[([\s\S]*?)^\]/m);
  if (!block) throw new Error("dependencies not found in pyproject.toml");
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** Packages of an optional extra ([project.optional-dependencies] <name> = [...]). */
function extraDependencies(name) {
  const toml = readFileSync(join(BACKEND, "pyproject.toml"), "utf8");
  const block = toml.match(new RegExp(`^${name} = \\[([\\s\\S]*?)^\\]`, "m"));
  if (!block) throw new Error(`extra "${name}" not found in pyproject.toml`);
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const bundledDependencies = () => [...coreDependencies(), ...BUNDLED_EXTRAS.flatMap(extraDependencies)];

async function downloadPython() {
  mkdirSync(CACHE, { recursive: true });
  const zip = join(CACHE, `python-${PY_VERSION}-embed-amd64.zip`);
  if (!existsSync(zip)) {
    console.log(`Downloading ${PY_URL}`);
    const res = await fetch(PY_URL);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  }
  const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
  console.log(`${zip}\nsha256 ${sha} (compare with python.org if in doubt)`);
  return zip;
}

async function main() {
  if (process.platform !== "win32") throw new Error("Build the Windows installer on Windows.");
  if (!existsSync(HOST_PYTHON)) throw new Error(`Missing ${HOST_PYTHON}: create the llm-backend venv first (README).`);

  step("Clean build/");
  rmSync(BUILD, { recursive: true, force: true });
  mkdirSync(BUILD, { recursive: true });

  step(`Python ${PY_VERSION} embeddable`);
  const zip = await downloadPython();
  const py = join(BUILD, "python");
  run("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${py}' -Force`]);
  // The ._pth file fixes sys.path: the stdlib zip, site-packages, and the backend code.
  writeFileSync(join(py, "python311._pth"), ["python311.zip", ".", "Lib\\site-packages", "..\\backend", "import site", ""].join("\r\n"));
  // The ._pth file makes Python ignore PYTHONPATH. Extras installed later (voice, translate, ...)
  // live in the data folder so a new install or an update keeps them: the shell names that folder
  // in EXTRAS_DIR, and helpers (the video worker) name theirs in LLS_SITE_DIRS. "import site" runs
  // this file, which adds those folders (and their .pth files) after the bundled packages.
  writeFileSync(
    join(py, "sitecustomize.py"),
    [
      "import os, site",
      "for _d in [*os.environ.get('LLS_SITE_DIRS', '').split(os.pathsep), os.environ.get('EXTRAS_DIR', '')]:",
      "    if _d:",
      "        site.addsitedir(_d)",
      "",
    ].join("\r\n"),
  );

  step("Backend packages (binary wheels for Windows, Python 3.11)");
  const site = join(py, "Lib", "site-packages");
  // prettier-ignore
  run(HOST_PYTHON, [
    "-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location",
    "--target", site, "--only-binary=:all:", "--platform", "win_amd64",
    "--python-version", "3.11", "--implementation", "cp", "--abi", "cp311",
    ...bundledDependencies(), "pip",
  ]);

  step("Backend code");
  const be = join(BUILD, "backend");
  const skip = (src) => !/[\\/](__pycache__|\.pytest_cache)([\\/]|$)/.test(src);
  cpSync(join(BACKEND, "app"), join(be, "app"), { recursive: true, filter: skip });
  cpSync(join(BACKEND, "migrations"), join(be, "migrations"), { recursive: true, filter: skip });
  cpSync(join(BACKEND, "alembic.ini"), join(be, "alembic.ini"));
  // the training scripts (My AI > Train runs them with the training environment's Python)
  const trainingFiles = (src) => skip(src) && !/installed-versions\.txt$/.test(src);
  cpSync(join(BACKEND, "training"), join(be, "training"), { recursive: true, filter: trainingFiles });
  // the voice engine worker and the V1 experiment scripts (Voices runs the worker with an engine's Python)
  cpSync(join(BACKEND, "voice_lab"), join(be, "voice_lab"), { recursive: true, filter: skip });

  step("Frontend build");
  run("pnpm", ["build"], { cwd: FRONTEND, shell: true });
  cpSync(join(FRONTEND, "dist"), join(BUILD, "frontend"), { recursive: true });

  step("Smoke test: the bundled Python imports the backend");
  run(join(py, "python.exe"), ["-c", "import app.main, sqlmodel, fastapi, uvicorn, send2trash; print('backend imports OK')"], {
    cwd: be,
    env: { ...process.env, PYTHONNOUSERSITE: "1" },
  });

  writeFileSync(
    join(BUILD, "manifest.json"),
    JSON.stringify({ python: PY_VERSION, builtAt: new Date().toISOString(), dependencies: bundledDependencies() }, null, 2),
  );
  console.log("\nResources ready in llm-desktop/build/. Next: pnpm dist");
}

main().catch((e) => {
  console.error(`\nprepare-resources failed: ${e.message}`);
  process.exit(1);
});
