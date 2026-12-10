/**
 * Read-only client for Bluelearn's public REST API (no account, no key). Runs in
 * the plugin backend: the API only sends CORS headers for app.bluelearn.org, so a
 * browser page cannot call it directly. Reads are rate limited to 600/min per IP.
 */
import {
  isSlug,
  toGuide,
  toGuideItem,
  toObjectiveCourse,
  toObjectiveItem,
  toPathCourse,
  toSubject,
  type Catalog,
  type Course,
  type Guide,
} from "./bluelearn.ts";

export const DEFAULT_API = "https://api.bluelearn.org";
const PAGE = 100; // the API's maximum page size
const MAX_PAGES = 50;
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** https only, except plain http to this machine for a local Bluelearn API. */
export function validApiBase(value: string): string | null {
  try {
    const url = new URL(value.trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export class BluelearnApi {
  constructor(
    readonly base: string = DEFAULT_API,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private async json(path: string, signal?: AbortSignal): Promise<unknown> {
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    const response = await this.fetchImpl(`${this.base}${path}`, {
      method: "GET",
      headers: { accept: "application/json", "user-agent": "learnharness-bluelearn-plugin" },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new ApiError("Bluelearn sent an unexpectedly large response.", 502);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const message = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `HTTP ${response.status}`;
      if (response.status === 429) throw new ApiError("Bluelearn is rate limiting requests; try again in a minute.", 429);
      throw new ApiError(`Bluelearn: ${message}`, response.status);
    }
    if (body === undefined) throw new ApiError("Bluelearn sent a response that is not JSON.", 502);
    return body;
  }

  /** Read every page of a list endpoint. Past the end the API answers with an
   * error, not an empty page, so paging stops at the reported `total`. */
  private async all(path: string, key: string, signal?: AbortSignal): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = (await this.json(`${path}?page=${page}&limit=${PAGE}`, signal)) as Record<string, unknown>;
      const batch = Array.isArray(body?.[key]) ? (body[key] as unknown[]) : [];
      items.push(...batch);
      const total = typeof body?.total === "number" ? body.total : items.length;
      if (batch.length < PAGE || items.length >= total) break;
    }
    return items;
  }

  async catalog(signal?: AbortSignal): Promise<Catalog> {
    const [guides, subjects, objectives] = await Promise.all([
      this.all("/guides", "guides", signal),
      this.all("/subjects", "subjects", signal),
      this.all("/objectives", "objectives", signal),
    ]);
    const unique = <T extends { slug: string }>(list: (T | null)[]) => [...new Map(list.filter((x): x is T => !!x).map((x) => [x.slug, x])).values()];
    return {
      guides: unique(guides.map(toGuideItem)).sort((a, b) => a.title.localeCompare(b.title)),
      subjects: unique(subjects.map(toSubject)).sort((a, b) => a.name.localeCompare(b.name)),
      objectives: unique(objectives.map(toObjectiveItem)),
      fetchedAt: new Date().toISOString(),
    };
  }

  async guide(slug: string, signal?: AbortSignal): Promise<Guide> {
    if (!isSlug(slug)) throw new ApiError("Not a Bluelearn guide name.", 400);
    const guide = toGuide(await this.json(`/guides/${slug}`, signal));
    if (!guide) throw new ApiError("Bluelearn sent a guide in an unexpected format.", 502);
    return guide;
  }

  async objective(slug: string, minutesOf?: (slug: string) => number | null, signal?: AbortSignal): Promise<Course> {
    if (!isSlug(slug)) throw new ApiError("Not a Bluelearn objective name.", 400);
    const course = toObjectiveCourse(await this.json(`/objectives/${slug}`, signal), minutesOf);
    if (!course) throw new ApiError("Bluelearn sent an objective in an unexpected format.", 502);
    return course;
  }

  /** The guide together with everything it builds on, in learning order. */
  async path(slug: string, signal?: AbortSignal): Promise<Course> {
    if (!isSlug(slug)) throw new ApiError("Not a Bluelearn guide name.", 400);
    const course = toPathCourse(await this.json(`/guides/${slug}/walkthrough?followUpDepth=0`, signal), slug);
    if (!course) throw new ApiError("Bluelearn sent a walkthrough in an unexpected format.", 502);
    return course;
  }
}
