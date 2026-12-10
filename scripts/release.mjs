/**
 * Package dist/ as the release ZIP the LearnHarness plugin catalog installs, and
 * optionally publish it as a GitHub Release. Run through npm, which typechecks,
 * tests and builds first:
 *
 *   npm run release                 writes release/bluelearn-<version>.zip
 *   npm run release -- --publish    also creates the GitHub Release v<version>
 *
 * The ZIP holds the built files under bluelearn/dist/ (the catalog's <id>/dist/
 * layout), as ordinary deflated entries dated by the HEAD commit, so the same
 * commit always packs to the same bytes. Publishing refuses unless HEAD is pushed,
 * the files that go into dist/ are unchanged from HEAD, and the tag is new. Release
 * notes come from the `## <version>` section of CHANGELOG.md. Node built-ins only.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = path.join(root, "dist");
const publish = process.argv.includes("--publish");
/** Everything the build reads; publishing requires these to match HEAD. */
const SHIPPED = ["src", "manifest.json", "README.md", "LICENSE", "scripts/build.mjs", "package-lock.json"];

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fail = (message) => {
  console.error(`[release] ${message}`);
  process.exit(1);
};

const manifest = JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
if (manifest.version !== source.version || manifest.id !== source.id) fail("dist/ is stale; run npm run release (it rebuilds).");
if (pkg.version !== manifest.version) fail(`package.json is ${pkg.version} but manifest.json is ${manifest.version}.`);
if (fs.existsSync(path.join(dist, "data"))) fail("Refusing to package dist/data.");

// ── Checks before publishing ──────────────────────────────────────────────────
const tag = `v${manifest.version}`;
let head = null;
let repo = null;
if (publish) {
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  head = run("git", ["rev-parse", "HEAD"]);
  run("git", ["fetch", "--quiet", "origin"]);
  const remote = run("git", ["rev-parse", `origin/${branch}`]);
  if (remote !== head) fail(`HEAD is not what origin/${branch} has; push first.`);
  const dirty = run("git", ["status", "--porcelain", "--", ...SHIPPED]);
  if (dirty) fail(`These build inputs differ from HEAD, so the ZIP would not match the tagged commit:\n${dirty}`);
  const committed = JSON.parse(run("git", ["show", "HEAD:package.json"]));
  if (JSON.stringify(committed.dependencies ?? {}) !== JSON.stringify(pkg.dependencies ?? {}))
    fail("package.json dependencies differ from HEAD.");
  if (run("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`])) fail(`The tag ${tag} already exists on origin; bump the version.`);
  const url = run("git", ["remote", "get-url", "origin"]);
  repo = /github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/.exec(url)?.[1];
  if (!repo) fail(`origin is not a GitHub repository: ${url}`);
}

// ── ZIP ───────────────────────────────────────────────────────────────────────
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) fail(`Refusing symlink in dist: ${full}`);
    if (entry.isDirectory()) walk(full);
    else files.push({ name: `${manifest.id}/dist/${path.relative(dist, full).split(path.sep).join("/")}`, data: fs.readFileSync(full) });
  }
};
walk(dist);

/** Date the entries by the HEAD commit, in DOS format, so a commit always packs
 * to the same bytes and anyone can rebuild a release to check its checksum. */
const commitTime = (() => {
  try {
    return Number(run("git", ["show", "-s", "--format=%ct", "HEAD"]));
  } catch {
    return Math.floor(Date.now() / 1000);
  }
})();
const when = new Date(commitTime * 1000);
const dosTime = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
const dosDate = ((when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();

const UTF8 = 0x0800;
const locals = [];
const centrals = [];
let offset = 0;
for (const file of files) {
  const name = Buffer.from(file.name, "utf8");
  const deflated = zlib.deflateRawSync(file.data, { level: 9 });
  const stored = deflated.length >= file.data.length;
  const body = stored ? file.data : deflated;
  const crc = zlib.crc32(file.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(UTF8, 6);
  local.writeUInt16LE(stored ? 0 : 8, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(file.data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, ZIP 2.0
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(UTF8, 8);
  central.writeUInt16LE(stored ? 0 : 8, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(file.data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file, rw-r--r--
  central.writeUInt32LE(offset, 42);
  locals.push(local, name, body);
  centrals.push(central, name);
  offset += local.length + name.length + body.length;
}
const directory = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...locals, directory, end]);
if (zip.length > 16 * 1024 * 1024) fail("The ZIP is over the catalog's 16 MiB download limit.");

const outDir = path.join(root, "release");
fs.mkdirSync(outDir, { recursive: true });
const zipName = `${manifest.id}-${manifest.version}.zip`;
const zipPath = path.join(outDir, zipName);
fs.writeFileSync(zipPath, zip);
const sha256 = crypto.createHash("sha256").update(zip).digest("hex");
console.log(`[release] release/${zipName}: ${files.length} files, ${(zip.length / 1024).toFixed(0)} KB, sha256 ${sha256}`);
if (!publish) process.exit(0);

// ── GitHub Release ────────────────────────────────────────────────────────────
const changelog = fs.existsSync(path.join(root, "CHANGELOG.md")) ? fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8") : "";
const section = new RegExp(`^## ${manifest.version.replace(/\./g, "\\.")}\\b.*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(changelog)?.[1]?.trim();
if (!section) fail(`CHANGELOG.md has no "## ${manifest.version}" section for the release notes.`);
const notes = `${section}\n\nInstall: extract \`${zipName}\` into your LearnHarness plugins folder (it contains \`${manifest.id}/dist/\`), or use the plugin catalog. Requires LearnHarness ${manifest.minAppVersion} or later.\n\nSHA-256 of \`${zipName}\`: \`${sha256}\`\n`;
const notesFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bluelearn-release-")), "notes.md");
fs.writeFileSync(notesFile, notes);
try {
  const url = run("gh", ["release", "create", tag, zipPath, "--repo", repo, "--target", head, "--title", tag, "--notes-file", notesFile]);
  console.log(`[release] Published ${tag} at ${head.slice(0, 7)}: ${url}`);
} finally {
  fs.rmSync(path.dirname(notesFile), { recursive: true, force: true });
}
