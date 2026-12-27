/**
 * SHA256SUMS of a folder of beta files, and its signature that the apps check before they install anything.
 *   node scripts/beta-sums.mjs <folder> [--check]
 * The private key stays out of the repository: DRIFT_UPDATE_SIGNING_KEY, or ~/Dev/drift-releases/keys/update-signing.pem.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("Which folder?");
const sums = path.join(dir, "SHA256SUMS");
const { updateKey } = createRequire(import.meta.url)("../apps/desktop/electron-builder.beta.cjs").extraMetadata.drift;
const pub = createPublicKey({ key: Buffer.from(updateKey, "base64"), format: "der", type: "spki" });
const hash = (f) => createHash("sha256").update(readFileSync(path.join(dir, f))).digest("hex");

if (!process.argv.includes("--check")) {
  const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith("SHA256SUMS") && !e.name.startsWith(".")).map((e) => e.name).sort();
  const list = files.map((f) => `${hash(f)}  ${f}\n`).join("");
  const key = createPrivateKey(readFileSync(process.env.DRIFT_UPDATE_SIGNING_KEY || path.join(os.homedir(), "Dev/drift-releases/keys/update-signing.pem")));
  writeFileSync(sums, list);
  writeFileSync(`${sums}.sig`, `${sign("sha256", Buffer.from(list), key).toString("base64")}\n`);
}
const list = readFileSync(sums, "utf8");
if (!verify("sha256", Buffer.from(list), pub, Buffer.from(readFileSync(`${sums}.sig`, "utf8").trim(), "base64"))) throw new Error("The signature does not fit the key the apps know");
for (const l of list.trim().split("\n")) {
  const [want, name] = l.split("  ");
  if (hash(name) !== want) throw new Error(`${name}: wrong checksum`);
  console.log(`ok  ${name}`);
}
