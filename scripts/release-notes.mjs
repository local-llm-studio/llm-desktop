// The text of a GitHub release: what changed since the previous version tag (the commit titles)
// and the installer's SHA-256. `log(args)` runs git and returns its output ("" when it fails).
export function releaseNotes(version, hash, log) {
  const previous = log(["describe", "--tags", "--abbrev=0", "--match", "v*"]);
  const range = previous ? `${previous}..HEAD` : "HEAD~30..HEAD";
  const titles = log(["log", "--no-merges", "--format=%s", range])
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !/^Version \d/.test(s));
  const changes = titles.length ? titles.map((s) => `- ${s}`).join("\n") : "- Small fixes";
  return [
    `Local LLM Studio ${version} for Windows.`,
    "",
    previous ? `## What's new since ${previous}` : "## What's new",
    "",
    changes,
    "",
    "## Check the download",
    "",
    `SHA-256 of LocalLLMStudio-Setup.exe: \`${hash}\` (also in SHA256SUMS).`,
    "",
  ].join("\n");
}
