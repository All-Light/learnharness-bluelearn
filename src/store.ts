/**
 * Plugin-owned files under the plugin's data directory:
 *   settings.json          API address and whether lessons get the Bluelearn tools
 *   progress.json          per-guide learning status and the sessions that taught it
 *   cache/catalog.json     guide/subject/objective lists
 *   cache/<kind>/<slug>.json   guides, objectives and prerequisite paths
 * The cache lets the catalog open instantly and keeps working offline; it is
 * refreshed in the background once it is older than its time-to-live.
 */
import fs from "node:fs";
import path from "node:path";
import { isSlug, type CourseKind } from "./bluelearn.ts";
import { DEFAULT_API, validApiBase } from "./api.ts";

const FORMAT = 1;

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(temp, file);
}
/** Refuse to rewrite a file written by a newer version of this plugin. */
function checkFormat(value: unknown, file: string) {
  const format = (value as { format?: unknown } | undefined)?.format;
  if (typeof format === "number" && format > FORMAT)
    throw new Error(`${path.basename(file)} was written by a newer version of the Bluelearn plugin; update the plugin.`);
}

// ── Settings ─────────────────────────────────────────────────────────────────

export interface Settings {
  apiBase: string;
  /** Give lessons, practice and the prober the Bluelearn tools and instructions. */
  agentTools: boolean;
}
export const DEFAULT_SETTINGS: Settings = { apiBase: DEFAULT_API, agentTools: true };

// ── Progress ─────────────────────────────────────────────────────────────────

export type GuideStatus = "started" | "learned";
export interface GuideProgress {
  title: string;
  status: GuideStatus;
  updatedAt: string;
  /** LearnHarness session IDs that worked on this guide, oldest first. */
  sessions: string[];
}
export interface CourseProgress {
  kind: CourseKind;
  slug: string;
  title: string;
  startedAt: string;
  updatedAt: string;
}
export interface Progress {
  guides: Record<string, GuideProgress>;
  /** Courses (objectives and prerequisite paths) the learner has started, by `kind:slug`. */
  courses: Record<string, CourseProgress>;
}

export interface Cached<T> {
  value: T;
  fetchedAt: string;
}

const MAX_SESSIONS_PER_GUIDE = 50;

export class Store {
  constructor(readonly directory: string) {}

  private file(name: string) {
    return path.join(this.directory, name);
  }

  // Settings
  settings(): Settings {
    const raw = readJson(this.file("settings.json")) as Partial<Settings> | undefined;
    checkFormat(raw, "settings.json");
    return {
      apiBase: (typeof raw?.apiBase === "string" && validApiBase(raw.apiBase)) || DEFAULT_SETTINGS.apiBase,
      agentTools: typeof raw?.agentTools === "boolean" ? raw.agentTools : DEFAULT_SETTINGS.agentTools,
    };
  }
  saveSettings(next: Settings) {
    writeJson(this.file("settings.json"), { format: FORMAT, ...next });
  }

  // Progress
  progress(): Progress {
    const raw = readJson(this.file("progress.json")) as Partial<Progress> | undefined;
    checkFormat(raw, "progress.json");
    const guides: Record<string, GuideProgress> = {};
    for (const [slug, g] of Object.entries(raw?.guides ?? {})) {
      if (!isSlug(slug) || !g || (g.status !== "started" && g.status !== "learned")) continue;
      guides[slug] = {
        title: typeof g.title === "string" ? g.title : slug,
        status: g.status,
        updatedAt: typeof g.updatedAt === "string" ? g.updatedAt : new Date(0).toISOString(),
        sessions: Array.isArray(g.sessions) ? g.sessions.filter((s): s is string => typeof s === "string") : [],
      };
    }
    const courses: Record<string, CourseProgress> = {};
    for (const [key, c] of Object.entries(raw?.courses ?? {})) {
      if (!c || (c.kind !== "objective" && c.kind !== "path") || !isSlug(c.slug) || key !== `${c.kind}:${c.slug}`) continue;
      courses[key] = {
        kind: c.kind,
        slug: c.slug,
        title: typeof c.title === "string" ? c.title : c.slug,
        startedAt: typeof c.startedAt === "string" ? c.startedAt : new Date(0).toISOString(),
        updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : new Date(0).toISOString(),
      };
    }
    return { guides, courses };
  }
  private saveProgress(progress: Progress) {
    writeJson(this.file("progress.json"), { format: FORMAT, ...progress });
  }

  /** Set a guide's status, or clear it (forgetting the guide's linked sessions too). */
  setStatus(slug: string, title: string, status: GuideStatus | null, now = new Date()): Progress {
    if (!isSlug(slug)) throw new Error("Not a Bluelearn guide name.");
    const progress = this.progress();
    if (status === null) delete progress.guides[slug];
    else {
      const current = progress.guides[slug];
      progress.guides[slug] = { title: title || current?.title || slug, status, updatedAt: now.toISOString(), sessions: current?.sessions ?? [] };
    }
    this.saveProgress(progress);
    return progress;
  }

  /** Record that a session worked on a guide. A learned guide stays learned. */
  linkSession(slug: string, title: string, sessionId: string, now = new Date()): { progress: Progress; changed: boolean } {
    if (!isSlug(slug)) throw new Error("Not a Bluelearn guide name.");
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 200) throw new Error("Invalid session ID.");
    const progress = this.progress();
    const current = progress.guides[slug];
    if (current?.sessions.includes(sessionId)) return { progress, changed: false };
    progress.guides[slug] = {
      title: title || current?.title || slug,
      status: current?.status ?? "started",
      updatedAt: now.toISOString(),
      sessions: [...(current?.sessions ?? []), sessionId].slice(-MAX_SESSIONS_PER_GUIDE),
    };
    this.saveProgress(progress);
    return { progress, changed: true };
  }

  touchCourse(kind: CourseKind, slug: string, title: string, now = new Date()): Progress {
    if (!isSlug(slug) || (kind !== "objective" && kind !== "path")) throw new Error("Not a Bluelearn course.");
    const progress = this.progress();
    const key = `${kind}:${slug}`;
    const iso = now.toISOString();
    progress.courses[key] = { kind, slug, title: title || slug, startedAt: progress.courses[key]?.startedAt ?? iso, updatedAt: iso };
    this.saveProgress(progress);
    return progress;
  }

  forgetCourse(kind: CourseKind, slug: string): Progress {
    const progress = this.progress();
    delete progress.courses[`${kind}:${slug}`];
    this.saveProgress(progress);
    return progress;
  }

  // Cache
  private cacheFile(kind: "catalog" | "guides" | "objectives" | "paths", slug?: string) {
    if (kind === "catalog") return this.file("cache/catalog.json");
    if (!isSlug(slug)) throw new Error("Not a Bluelearn name.");
    return this.file(`cache/${kind}/${slug}.json`);
  }
  cached<T>(kind: "catalog" | "guides" | "objectives" | "paths", slug?: string): Cached<T> | undefined {
    try {
      const raw = readJson(this.cacheFile(kind, slug)) as (Cached<T> & { format?: number }) | undefined;
      if (!raw || raw.format !== FORMAT || typeof raw.fetchedAt !== "string" || raw.value === undefined) return undefined;
      return { value: raw.value, fetchedAt: raw.fetchedAt };
    } catch {
      return undefined; // a damaged cache file is simply refetched
    }
  }
  cache<T>(kind: "catalog" | "guides" | "objectives" | "paths", slug: string | undefined, value: T, now = new Date()): Cached<T> {
    const entry = { value, fetchedAt: now.toISOString() };
    writeJson(this.cacheFile(kind, slug), { format: FORMAT, ...entry });
    return entry;
  }
  clearCache() {
    fs.rmSync(this.file("cache"), { recursive: true, force: true });
  }
}
