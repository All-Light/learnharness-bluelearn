import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ApiError, BluelearnApi, validApiBase } from "../src/api.ts";
import { Store } from "../src/store.ts";
import { fakeFetch, guideJson, objectiveJson, walkthroughJson } from "./fixtures.ts";

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lh-bluelearn-"));

test("the catalog pages through every list until its total", async () => {
  const log: string[] = [];
  const page1 = Array.from({ length: 100 }, (_, i) => ({ ...guideJson(`guide-${String(i).padStart(3, "0")}`) }));
  const page2 = [guideJson("zz-last"), guideJson("guide-000")]; // a duplicate is dropped
  const api = new BluelearnApi("https://api.test", fakeFetch({
    "/guides?page=1&limit=100": { guides: page1, total: 102 },
    "/guides?page=2&limit=100": { guides: page2, total: 102 },
    "/subjects?page=1&limit=100": { subjects: [{ slug: "music", name: "Music", guides_total: 6 }, { slug: "Bad" }], total: 2 },
    "/objectives?page=1&limit=100": { objectives: [objectiveJson().objective], total: 1 },
  }, log) as typeof fetch);
  const catalog = await api.catalog();
  assert.equal(catalog.guides.length, 101);
  assert.equal(catalog.guides.at(-1)?.slug, "zz-last");
  assert.deepEqual(catalog.subjects.map((s) => s.slug), ["music"]);
  assert.equal(catalog.objectives[0]?.guides, 5);
  // Never asks for page 3, which the API would answer with an error.
  assert.ok(!log.some((l) => l.includes("page=3")));
});

test("API errors carry Bluelearn's message and status", async () => {
  const api = new BluelearnApi("https://api.test", fakeFetch({
    "/guides/limited": new Response("{}", { status: 429 }),
    "/guides/broken": new Response("<html>", { status: 200 }),
  }) as typeof fetch);
  await assert.rejects(api.guide("missing"), (e: ApiError) => e.status === 404 && /Guide not found/.test(e.message));
  await assert.rejects(api.guide("limited"), /rate limiting/);
  await assert.rejects(api.guide("broken"), /not JSON/);
  await assert.rejects(api.guide("../secrets"), /Not a Bluelearn guide/);
});

test("objectives and paths are fetched from their endpoints", async () => {
  const api = new BluelearnApi("https://api.test", fakeFetch({
    "/objectives/become-a-game-dev": objectiveJson(),
    "/guides/ip-addresses/walkthrough?followUpDepth=0": walkthroughJson(),
  }) as typeof fetch);
  assert.equal((await api.objective("become-a-game-dev")).order.length, 5);
  assert.equal((await api.path("ip-addresses")).order.at(-1), "ip-addresses");
});

test("API addresses must be https, or http on this machine", () => {
  assert.equal(validApiBase("https://api.bluelearn.org/"), "https://api.bluelearn.org");
  assert.equal(validApiBase("http://localhost:8787"), "http://localhost:8787");
  assert.equal(validApiBase("http://api.bluelearn.org"), null);
  assert.equal(validApiBase("https://user:pw@api.bluelearn.org"), null);
  assert.equal(validApiBase("not a url"), null);
});

test("progress: linking sessions starts a guide, learned stays learned, clearing forgets", () => {
  const store = new Store(tempDir());
  const t = new Date("2026-12-09T10:00:00Z");
  assert.equal(store.linkSession("ip-addresses", "IP Addresses", "s1", t).changed, true);
  assert.equal(store.linkSession("ip-addresses", "IP Addresses", "s1", t).changed, false);
  assert.equal(store.progress().guides["ip-addresses"]?.status, "started");
  store.setStatus("ip-addresses", "", "learned", t);
  store.linkSession("ip-addresses", "", "s2", t);
  const g = store.progress().guides["ip-addresses"]!;
  assert.equal(g.status, "learned");
  assert.equal(g.title, "IP Addresses");
  assert.deepEqual(g.sessions, ["s1", "s2"]);
  store.setStatus("ip-addresses", "", null);
  assert.equal(store.progress().guides["ip-addresses"], undefined);
  assert.throws(() => store.setStatus("../x", "", "learned"), /Not a Bluelearn guide/);
});

test("progress: courses are tracked by kind and slug", () => {
  const store = new Store(tempDir());
  store.touchCourse("objective", "become-a-game-dev", "Become a game developer", new Date("2026-12-01T00:00:00Z"));
  store.touchCourse("objective", "become-a-game-dev", "Become a game developer", new Date("2026-12-09T00:00:00Z"));
  const c = store.progress().courses["objective:become-a-game-dev"]!;
  assert.equal(c.startedAt, "2026-12-01T00:00:00.000Z");
  assert.equal(c.updatedAt, "2026-12-09T00:00:00.000Z");
  store.forgetCourse("objective", "become-a-game-dev");
  assert.deepEqual(store.progress().courses, {});
});

test("a newer progress format is refused, not overwritten", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "progress.json"), JSON.stringify({ format: 99, guides: {} }));
  const store = new Store(dir);
  assert.throws(() => store.setStatus("a", "A", "learned"), /newer version/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "progress.json"), "utf8")).format, 99);
});

test("cache entries round-trip, and damaged ones read as missing", () => {
  const dir = tempDir();
  const store = new Store(dir);
  store.cache("guides", "ip-addresses", { title: "IP" }, new Date("2026-12-09T00:00:00Z"));
  assert.deepEqual(store.cached("guides", "ip-addresses"), { value: { title: "IP" }, fetchedAt: "2026-12-09T00:00:00.000Z" });
  fs.writeFileSync(path.join(dir, "cache/guides/ip-addresses.json"), "{not json");
  assert.equal(store.cached("guides", "ip-addresses"), undefined);
  assert.throws(() => store.cache("guides", "../../escape", {}), /Not a Bluelearn name/);
  store.clearCache();
  assert.equal(fs.existsSync(path.join(dir, "cache")), false);
});

test("settings fall back to defaults for invalid values", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ apiBase: "ftp://nope", agentTools: "yes" }));
  assert.deepEqual(new Store(dir).settings(), { apiBase: "https://api.bluelearn.org", agentTools: true });
});
