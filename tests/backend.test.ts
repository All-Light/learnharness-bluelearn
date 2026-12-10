import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import type { CatalogResult, State } from "../src/protocol.ts";
import { fakeFetch, guideJson, objectiveJson, walkthroughJson } from "./fixtures.ts";

type Tool = { name: string; execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<{ content: { text: string }[] }> };

function harness(routes: Record<string, unknown>) {
  const log: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch(routes, log) as typeof fetch;
  const handlers = new Map<string, (input: unknown) => unknown>();
  const emitted: string[] = [];
  const contributions = { instructions: 0, tools: [] as { create: (c: { chatId: string; agent: string }) => Tool[] }[] };
  const cleanups: (() => void)[] = [];
  const controller = new AbortController();
  const ctx = {
    dataDirectory: fs.mkdtempSync(path.join(os.tmpdir(), "lh-bluelearn-backend-")),
    signal: controller.signal,
    handle: (name: string, fn: (input: unknown) => unknown) => (handlers.set(name, fn), () => handlers.delete(name)),
    events: { emit: (topic: string) => emitted.push(topic), on: () => () => {} },
    learning: { listSessions: () => [{ id: "chat-1", title: "Learning IP addresses", kind: "teach", updatedAt: "2026-12-09T10:00:00Z" }] },
    registerInstructions: () => (contributions.instructions++, () => contributions.instructions--),
    registerTools: (t: { create: (c: { chatId: string; agent: string }) => Tool[] }) => {
      contributions.tools.push(t);
      return () => contributions.tools.splice(contributions.tools.indexOf(t), 1);
    },
    cleanup: (fn: () => void) => cleanups.push(fn),
  } as unknown as PluginBackendContext;
  activate(ctx);
  globalThis.fetch = realFetch;
  const call = <T>(name: string, input?: unknown) => Promise.resolve(handlers.get(name)!(input) as T);
  const tools = (agent = "teacher", chatId = "chat-1") =>
    Object.fromEntries(contributions.tools.flatMap((t) => t.create({ chatId, agent })).map((t) => [t.name, t]));
  return { ctx, log, call, emitted, contributions, tools, routes };
}

const catalogRoutes = () => ({
  "/guides?page=1&limit=100": { guides: [guideJson("ip-addresses"), guideJson("what-is-a-network")], total: 2 },
  "/subjects?page=1&limit=100": { subjects: [{ slug: "computer-networking", name: "Computer Networking", guides_total: 2 }], total: 1 },
  "/objectives?page=1&limit=100": { objectives: [objectiveJson().objective], total: 1 },
  "/guides/ip-addresses": guideJson("ip-addresses"),
  "/objectives/become-a-game-dev": objectiveJson(),
  "/guides/ip-addresses/walkthrough?followUpDepth=0": walkthroughJson(),
});

test("the catalog is cached, and an unreachable Bluelearn serves the saved copy", async () => {
  const h = harness(catalogRoutes());
  const first = await h.call<CatalogResult>("catalog", {});
  assert.equal(first.stale, false);
  assert.equal(first.value.guides.length, 2);
  const fetches = h.log.length;
  await h.call<CatalogResult>("catalog", {});
  assert.equal(h.log.length, fetches, "a fresh cache is not refetched");
  for (const key of Object.keys(h.routes)) h.routes[key] = new Error("offline");
  const offline = await h.call<CatalogResult>("catalog", { refresh: true });
  assert.equal(offline.stale, true);
  assert.match(offline.error ?? "", /offline/);
  assert.equal(offline.value.guides.length, 2);
});

test("reading a guide in a lesson links the session and notifies the view", async () => {
  const h = harness(catalogRoutes());
  const { bluelearn_read_guide } = h.tools("teacher", "chat-1");
  const result = await bluelearn_read_guide!.execute("call-1", { slug: "ip-addresses" });
  assert.match(result.content[0]!.text, /# IP Addresses/);
  assert.deepEqual(h.emitted, ["progress"]);
  const state = await h.call<State>("state");
  assert.deepEqual(state.progress.guides["ip-addresses"]?.sessions, ["chat-1"]);
  assert.equal(state.progress.guides["ip-addresses"]?.status, "started");
  assert.deepEqual(state.sessions["chat-1"], { title: "Learning IP addresses", kind: "teaching", updatedAt: "2026-12-09T10:00:00Z" });
  // Reading again in the same session changes nothing.
  await bluelearn_read_guide!.execute("call-2", { slug: "ip-addresses" });
  assert.deepEqual(h.emitted, ["progress"]);
  await assert.rejects(bluelearn_read_guide!.execute("call-3", { slug: "../../etc" }), /Not a Bluelearn name/);
});

test("a guide in a started course tells the teacher its position", async () => {
  const h = harness(catalogRoutes());
  await h.call("course", { kind: "path", slug: "ip-addresses" });
  await h.call("touchCourse", { kind: "path", slug: "ip-addresses", title: "Path to IP" });
  const text = (await h.tools().bluelearn_read_guide!.execute("c", { slug: "ip-addresses" })).content[0]!.text;
  assert.match(text, /guide 4 of 4/);
});

test("the teacher records a guide as learned; the outline shows it", async () => {
  const h = harness(catalogRoutes());
  const t = h.tools("teacher", "chat-9");
  await t.bluelearn_record_progress!.execute("c", { slug: "ip-addresses", status: "learned" });
  const state = await h.call<State>("state");
  assert.equal(state.progress.guides["ip-addresses"]?.status, "learned");
  assert.equal(state.progress.guides["ip-addresses"]?.title, "IP Addresses");
  const outline = (await t.bluelearn_course_outline!.execute("c", { kind: "path", slug: "ip-addresses" })).content[0]!.text;
  assert.match(outline, /ip-addresses\] \[learned\]/);
  assert.match(outline, /Next unlearned guide: \[bluelearn:what-is-networking\]/);
});

test("the prober only gets the reading tools", () => {
  const h = harness(catalogRoutes());
  assert.deepEqual(Object.keys(h.tools("prober")).sort(), ["bluelearn_find_guides", "bluelearn_read_guide"]);
  assert.equal(Object.keys(h.tools("teacher")).length, 4);
});

test("search finds guides from the cached catalog", async () => {
  const h = harness(catalogRoutes());
  const text = (await h.tools().bluelearn_find_guides!.execute("c", { query: "network" })).content[0]!.text;
  assert.match(text, /\[bluelearn:what-is-a-network\] \[not started\]/);
});

test("turning the agent tools off removes instructions and tools", async () => {
  const h = harness(catalogRoutes());
  assert.equal(h.contributions.instructions, 3);
  assert.equal(h.contributions.tools.length, 1);
  await h.call("saveSettings", { agentTools: false });
  assert.equal(h.contributions.instructions, 0);
  assert.equal(h.contributions.tools.length, 0);
  await h.call("saveSettings", { agentTools: true });
  assert.equal(h.contributions.instructions, 3);
  assert.throws(() => h.call("saveSettings", { apiBase: "http://evil.example" }), /https/);
});

test("operations validate their input", () => {
  const h = harness(catalogRoutes());
  assert.throws(() => h.call("guide", { slug: "Not A Slug" }), /Not a Bluelearn name/);
  assert.throws(() => h.call("course", { kind: "playlist", slug: "x" }), /Unknown course kind/);
  assert.throws(() => h.call("setStatus", { slug: "x", status: "mastered" }), /Unknown status/);
});
