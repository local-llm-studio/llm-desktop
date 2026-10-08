// pnpm checksums — writes dist/SHA256SUMS for the release (the app's update check refuses an
// installer without it). Attach both LocalLLMStudio-Setup.exe and SHA256SUMS to the release.
import { createHash } from "node:crypto";
import { createReadStream, writeFileSync } from "node:fs";
import { join } from "node:path";

const dist = join(import.meta.dirname, "..", "dist");
const name = "LocalLLMStudio-Setup.exe";
const hash = createHash("sha256");
await new Promise((resolve, reject) => createReadStream(join(dist, name)).on("data", (d) => hash.update(d)).on("end", resolve).on("error", reject));
const line = `${hash.digest("hex")}  ${name}\n`;
writeFileSync(join(dist, "SHA256SUMS"), line);
process.stdout.write(line);
