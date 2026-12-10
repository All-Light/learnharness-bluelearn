/**
 * Bluelearn plugin backend: fetches and caches Bluelearn's catalog and guides,
 * keeps the learner's per-guide progress, and gives LearnHarness's prober,
 * teacher and practice agents tools to read guides and record progress.
 */
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { Type } from "typebox";
import { BluelearnApi, validApiBase } from "./api.ts";
import {
  guideForModel,
  isSlug,
  searchGuides,
  type Catalog,
  type Course,
  type CourseKind,
  type Guide,
} from "./bluelearn.ts";
import { PRACTICE, PROBER, TEACHER } from "./instructions.ts";
import { PROGRESS_TOPIC, type CourseRequest, type Loaded, type SessionInfo, type State } from "./protocol.ts";
import { Store, type GuideStatus, type Progress, type Settings } from "./store.ts";

const HOUR = 60 * 60 * 1000;
const TTL = { catalog: 6 * HOUR, guides: 24 * HOUR, objectives: 6 * HOUR, paths: 24 * HOUR } as const;
type CacheKind = keyof typeof TTL;

const input = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const slugOf = (value: unknown): string => {
  if (!isSlug(value)) throw new Error("Not a Bluelearn name.");
  return value;
};
const kindOf = (value: unknown): CourseKind => {
  if (value !== "objective" && value !== "path") throw new Error("Unknown course kind.");
  return value;
};
const text = (value: string, details: unknown = {}) => ({ content: [{ type: "text" as const, text: value }], details });

export function activate(ctx: PluginBackendContext) {
  const store = new Store(ctx.dataDirectory);
  let settings = store.settings();
  let api = new BluelearnApi(settings.apiBase);
  const inflight = new Map<string, Promise<Loaded<unknown>>>();

  /** Cached when fresh; otherwise fetched, falling back to a stale copy offline. */
  function load<T>(kind: CacheKind, slug: string | undefined, fetcher: () => Promise<T>, refresh = false): Promise<Loaded<T>> {
    const cached = store.cached<T>(kind, slug);
    if (cached && !refresh && Date.now() - Date.parse(cached.fetchedAt) < TTL[kind]) return Promise.resolve({ ...cached, stale: false });
    const key = `${kind}:${slug ?? ""}`;
    const running = inflight.get(key);
    if (running) return running as Promise<Loaded<T>>;
    const base = api.base;
    const task = (async (): Promise<Loaded<T>> => {
      try {
        const value = await fetcher();
        if (ctx.signal.aborted) throw new Error("The Bluelearn plugin was disabled.");
        // Never cache an answer from an API address the learner has since changed.
        if (api.base !== base) return { value, fetchedAt: new Date().toISOString(), stale: false };
        return { ...store.cache(kind, slug, value), stale: false };
      } catch (error) {
        if (cached && !ctx.signal.aborted) return { ...cached, stale: true, error: (error as Error).message };
        throw error;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, task);
    return task;
  }

  const catalog = (refresh = false) => load<Catalog>("catalog", undefined, () => api.catalog(ctx.signal), refresh);
  const guide = (slug: string, refresh = false) => load<Guide>("guides", slug, () => api.guide(slug, ctx.signal), refresh);
  async function course(kind: CourseKind, slug: string, refresh = false): Promise<Loaded<Course>> {
    if (kind === "path") return load<Course>("paths", slug, () => api.path(slug, ctx.signal), refresh);
    // Objective snapshots carry no reading times; take them from the catalog.
    const minutes = new Map((await catalog().catch(() => null))?.value.guides.map((g) => [g.slug, g.minutes]) ?? []);
    return load<Course>("objectives", slug, () => api.objective(slug, (s) => minutes.get(s) ?? null, ctx.signal), refresh);
  }

  const notify = () => ctx.events.emit(PROGRESS_TOPIC, {});

  function state(): State {
    const progress = store.progress();
    const linked = new Set(Object.values(progress.guides).flatMap((g) => g.sessions));
    const sessions: Record<string, SessionInfo> = {};
    if (linked.size)
      for (const s of ctx.learning.listSessions())
        if (linked.has(s.id)) sessions[s.id] = { title: s.title, kind: s.kind === "practice" ? "practice" : "teaching", updatedAt: s.updatedAt };
    return { settings, progress, sessions };
  }

  // ── Frontend operations ──────────────────────────────────────────────────
  ctx.handle("state", () => state());
  ctx.handle("catalog", (raw) => catalog(input(raw).refresh === true));
  ctx.handle("guide", (raw) => {
    const i = input(raw);
    return guide(slugOf(i.slug), i.refresh === true);
  });
  ctx.handle("course", (raw) => {
    const i = input(raw) as Partial<CourseRequest>;
    return course(kindOf(i.kind), slugOf(i.slug), i.refresh === true);
  });
  ctx.handle("setStatus", (raw) => {
    const i = input(raw);
    const status = i.status === null ? null : (i.status as GuideStatus);
    if (status !== null && status !== "started" && status !== "learned") throw new Error("Unknown status.");
    store.setStatus(slugOf(i.slug), typeof i.title === "string" ? i.title : "", status);
    notify();
    return state();
  });
  ctx.handle("linkSession", (raw) => {
    const i = input(raw);
    const slug = slugOf(i.slug);
    store.linkSession(slug, typeof i.title === "string" ? i.title : "", String(i.sessionId ?? ""));
    if (i.course && typeof i.course === "object") {
      const c = input(i.course);
      store.touchCourse(kindOf(c.kind), slugOf(c.slug), typeof c.title === "string" ? c.title : "");
    }
    notify();
    return state();
  });
  ctx.handle("touchCourse", (raw) => {
    const i = input(raw);
    store.touchCourse(kindOf(i.kind), slugOf(i.slug), typeof i.title === "string" ? i.title : "");
    notify();
    return state();
  });
  ctx.handle("forgetCourse", (raw) => {
    const i = input(raw);
    store.forgetCourse(kindOf(i.kind), slugOf(i.slug));
    notify();
    return state();
  });
  ctx.handle("saveSettings", (raw) => {
    const i = input(raw);
    const apiBase = typeof i.apiBase === "string" ? validApiBase(i.apiBase) : settings.apiBase;
    if (!apiBase) throw new Error("Use an https:// address (or http://localhost for a local Bluelearn API).");
    const next: Settings = { apiBase, agentTools: typeof i.agentTools === "boolean" ? i.agentTools : settings.agentTools };
    store.saveSettings(next);
    if (next.apiBase !== settings.apiBase) {
      store.clearCache();
      api = new BluelearnApi(next.apiBase);
    }
    if (next.agentTools !== settings.agentTools) setAgentContributions(next.agentTools);
    settings = next;
    return state();
  });

  // ── Agent tools ──────────────────────────────────────────────────────────
  const statusLine = (progress: Progress, slug: string | null) => {
    const s = slug ? progress.guides[slug]?.status : undefined;
    return s === "learned" ? "[learned]" : s === "started" ? "[started]" : "[not started]";
  };

  function tools(context: PluginToolContext) {
    const readGuide = {
      name: "bluelearn_read_guide",
      label: "Read Bluelearn guide",
      description:
        "Read a Bluelearn guide: author, prerequisites, follow-ups and its full Markdown content. Use the slug from a [bluelearn:<slug>] tag or from bluelearn_find_guides.",
      parameters: Type.Object({ slug: Type.String({ description: "Guide slug, e.g. ip-addresses" }) }, { additionalProperties: false }),
      execute: async (_id: string, params: { slug: string }, signal?: AbortSignal) => {
        const slug = slugOf(params.slug);
        const loaded = await guide(slug);
        if (signal?.aborted || ctx.signal.aborted) throw new Error("Cancelled");
        const progress = store.progress();
        const active = Object.values(progress.courses).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const { changed } = store.linkSession(slug, loaded.value.title, context.chatId);
        if (changed) notify();
        let where: { title: string; position: number; total: number } | null = null;
        for (const c of active) {
          const outline = store.cached<Course>(c.kind === "path" ? "paths" : "objectives", c.slug)?.value;
          const index = outline?.order.indexOf(slug) ?? -1;
          if (outline && index >= 0) {
            where = { title: outline.title, position: index + 1, total: outline.order.length };
            break;
          }
        }
        const note = loaded.stale ? "\n\n(Bluelearn was unreachable; this is a cached copy.)" : "";
        return text(guideForModel(loaded.value, where) + note, { slug, title: loaded.value.title });
      },
    };
    const findGuides = {
      name: "bluelearn_find_guides",
      label: "Search Bluelearn",
      description: "Search Bluelearn's guide library by topic words. Returns up to 10 guides with slug, summary and the learner's status.",
      parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false }),
      execute: async (_id: string, params: { query: string }) => {
        const { value } = await catalog();
        const progress = store.progress();
        const hits = searchGuides(value.guides, params.query, 10);
        if (!hits.length) return text(`No Bluelearn guide matches “${params.query}”.`, { count: 0 });
        return text(
          hits
            .map((g) => `- ${g.title} [bluelearn:${g.slug}] ${statusLine(progress, g.slug)} · ${g.minutes} min · ${g.tags.map((t) => t.name).join(", ")}\n  ${g.summary}`)
            .join("\n"),
          { count: hits.length },
        );
      },
    };
    const outline = {
      name: "bluelearn_course_outline",
      label: "Bluelearn course outline",
      description:
        "Show a Bluelearn course in learning order with the learner's status per guide. kind 'objective' is a curated course (slug of the objective); kind 'path' is a guide plus all guides it builds on (slug of that guide).",
      parameters: Type.Object(
        { kind: Type.Union([Type.Literal("objective"), Type.Literal("path")]), slug: Type.String() },
        { additionalProperties: false },
      ),
      execute: async (_id: string, params: { kind: CourseKind; slug: string }) => {
        const loaded = await course(kindOf(params.kind), slugOf(params.slug));
        const c = loaded.value;
        const progress = store.progress();
        const lines = [`# ${c.title}`, c.summary, ""];
        for (const section of c.sections) {
          if (c.sections.length > 1) lines.push(`## ${section.title}`);
          for (const step of section.steps)
            lines.push(step.slug ? `- ${step.title} [bluelearn:${step.slug}] ${statusLine(progress, step.slug)}` : `- ${step.title} (not written yet)`);
        }
        const next = c.order.find((slug) => progress.guides[slug]?.status !== "learned");
        lines.push("", next ? `Next unlearned guide: [bluelearn:${next}]` : "The learner has learned every guide in this course.");
        return text(lines.join("\n"), { kind: c.kind, slug: c.slug });
      },
    };
    const record = {
      name: "bluelearn_record_progress",
      label: "Record Bluelearn progress",
      description:
        "Mark a Bluelearn guide as learned once the learner has shown, by answering questions or solving problems, that they understand its main ideas. Shown to the learner in the Bluelearn view.",
      parameters: Type.Object(
        { slug: Type.String(), status: Type.Literal("learned") },
        { additionalProperties: false },
      ),
      execute: async (_id: string, params: { slug: string; status: "learned" }) => {
        const slug = slugOf(params.slug);
        const title = store.progress().guides[slug]?.title ?? (await guide(slug).catch(() => null))?.value.title ?? slug;
        store.linkSession(slug, title, context.chatId);
        store.setStatus(slug, title, "learned");
        notify();
        return text(`Recorded: the learner has learned “${title}”.`, { slug, status: "learned" });
      },
    };
    if (context.agent === "prober") return [readGuide, findGuides];
    return [readGuide, findGuides, outline, record];
  }

  let contributions: (() => void)[] = [];
  function setAgentContributions(on: boolean) {
    for (const off of contributions) off();
    contributions = [];
    if (!on) return;
    contributions = [
      ctx.registerInstructions({ agents: ["prober"], text: PROBER }),
      ctx.registerInstructions({ agents: ["teacher"], text: TEACHER }),
      ctx.registerInstructions({ agents: ["practice"], text: PRACTICE }),
      ctx.registerTools({ agents: ["prober", "teacher", "practice"], create: tools }),
    ];
  }
  setAgentContributions(settings.agentTools);
  ctx.cleanup(() => setAgentContributions(false));
}
