/**
 * Bluelearn data model, shared by the backend and the frontend. Pure: no I/O.
 *
 * Bluelearn (https://bluelearn.org) is a graph of concepts. A *guide* teaches one
 * concept and lists its prerequisites; an *objective* is a curated course made of
 * guides; a *subject* is a flat tag. Content is CC BY-SA 4.0, credited per guide.
 * Everything arrives as JSON from the public API (api.bluelearn.org); this module
 * turns those responses into the plugin's own shapes and never trusts their types.
 */

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SITE = "https://app.bluelearn.org";
export const LICENSE_NAME = "CC BY-SA 4.0";
export const LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/";
/** Tag a learner message uses to name a guide; the agents' instructions look for it. */
export const guideTag = (slug: string) => `[bluelearn:${slug}]`;

export const isSlug = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 200 && SLUG_PATTERN.test(value);

export interface Tag {
  slug: string;
  name: string;
}
export interface GuideRef {
  slug: string;
  title: string;
}
export type KnowledgeType = "theoretical" | "practical";
export interface GuideItem {
  slug: string;
  title: string;
  summary: string;
  author: string;
  knowledgeType: KnowledgeType;
  minutes: number;
  tags: Tag[];
  official: boolean;
  createdAt: string;
}
export interface Guide extends GuideItem {
  variantSlug: string;
  /** Markdown, or null when Bluelearn withholds it (content_access other than allowed). */
  body: string | null;
  access: string;
  prerequisites: GuideRef[];
  followUps: GuideRef[];
  /** Prerequisites that nobody has written yet. */
  requests: { title: string; summary: string }[];
  disclaimers: string[];
}
export interface Subject {
  slug: string;
  name: string;
  summary: string;
  guides: number;
  objectives: number;
}
export interface ObjectiveItem {
  slug: string;
  title: string;
  summary: string;
  curator: string;
  guides: number;
  minutes: number;
  createdAt: string;
}
export interface Catalog {
  guides: GuideItem[];
  subjects: Subject[];
  objectives: ObjectiveItem[];
  fetchedAt: string;
}
export interface CourseStep {
  /** Null for a step Bluelearn lists but nobody has written yet. */
  slug: string | null;
  title: string;
  summary: string;
  minutes: number | null;
  /** The milestone guide that closes its section. */
  target: boolean;
}
export interface CourseSection {
  title: string;
  steps: CourseStep[];
}
export type CourseKind = "objective" | "path";
export interface Course {
  kind: CourseKind;
  /** Objective slug, or for a path the slug of the guide it leads to. */
  slug: string;
  title: string;
  summary: string;
  curator: string;
  sections: CourseSection[];
  /** Every written guide once, in learning order. */
  order: string[];
  minutes: number;
}

// ── Defensive readers ────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

function tags(v: unknown): Tag[] {
  return arr(v)
    .map(obj)
    .filter((t) => isSlug(t.slug))
    .map((t) => ({ slug: t.slug as string, name: str(t.name, t.slug as string) }));
}
function refs(v: unknown): GuideRef[] {
  return arr(v)
    .map(obj)
    .filter((r) => isSlug(r.slug))
    .map((r) => ({ slug: r.slug as string, title: str(r.title, r.slug as string) }));
}

export function toGuideItem(value: unknown): GuideItem | null {
  const g = obj(value);
  if (!isSlug(g.slug)) return null;
  return {
    slug: g.slug,
    title: str(g.title, g.slug).trim() || g.slug,
    summary: str(g.summary).trim(),
    author: str(g.author).trim(),
    knowledgeType: g.knowledge_type === "practical" ? "practical" : "theoretical",
    minutes: Math.max(1, Math.round(num(g.duration_minutes, 1))),
    tags: tags(g.tags),
    official: g.is_official === true,
    createdAt: str(g.created_at),
  };
}

export function toGuide(value: unknown): Guide | null {
  const item = toGuideItem(value);
  if (!item) return null;
  const g = obj(value);
  const access = str(g.content_access, "allowed");
  return {
    ...item,
    variantSlug: str(g.variant_slug, item.slug),
    body: access === "allowed" && typeof g.body === "string" ? g.body : null,
    access,
    prerequisites: refs(g.prerequisites),
    followUps: refs(g.follow_ups),
    // `todo_prerequisites` is the deprecated name of `requests`.
    requests: arr(g.requests ?? g.todo_prerequisites)
      .map(obj)
      .map((r) => ({ title: str(r.title).trim(), summary: str(r.summary).trim() }))
      .filter((r) => r.title),
    disclaimers: arr(g.disclaimers).filter((d): d is string => typeof d === "string"),
  };
}

export function toSubject(value: unknown): Subject | null {
  const s = obj(value);
  if (!isSlug(s.slug)) return null;
  return {
    slug: s.slug,
    name: str(s.name, s.slug).trim() || s.slug,
    summary: str(s.summary).trim(),
    guides: num(s.guides_total),
    objectives: num(s.objectives_total),
  };
}

export function toObjectiveItem(value: unknown): ObjectiveItem | null {
  const o = obj(value);
  if (!isSlug(o.slug)) return null;
  return {
    slug: o.slug,
    title: str(o.title, o.slug).trim() || o.slug,
    summary: str(o.summary).trim(),
    curator: str(o.curator).trim(),
    guides: num(o.guides_total),
    minutes: num(o.duration_minutes),
    createdAt: str(o.created_at),
  };
}

/** Every unique written guide, in section order. */
function orderOf(sections: CourseSection[]): string[] {
  const seen = new Set<string>();
  for (const section of sections) for (const step of section.steps) if (step.slug) seen.add(step.slug);
  return [...seen];
}

/**
 * An objective's published snapshot as an ordered course. Targets (milestones) are
 * sorted by `target_position`; each target's lesson order is `orders` filtered by
 * `target_node_id` and sorted by `position`, followed by the target itself. A guide
 * can appear under several targets; `order` lists it once, at its first place.
 * Included nodes that no target reaches go into a final section.
 */
export function toObjectiveCourse(value: unknown, minutesOf: (slug: string) => number | null = () => null): Course | null {
  const root = obj(value);
  const objective = toObjectiveItem(root.objective);
  if (!objective) return null;
  const snapshot = obj(root.snapshot);
  const nodes = new Map<string, Raw>();
  for (const node of arr(snapshot.nodes).map(obj)) {
    if (typeof node.id === "string" && node.is_included !== false) nodes.set(node.id, node);
  }
  const step = (node: Raw): CourseStep => {
    const slug = isSlug(node.slug) ? node.slug : null;
    return {
      slug,
      title: str(node.title).trim() || slug || "Untitled guide",
      summary: str(node.summary).trim(),
      minutes: slug ? minutesOf(slug) : null,
      target: node.is_target === true,
    };
  };
  const orders = arr(snapshot.orders).map(obj);
  const targets = [...nodes.values()]
    .filter((n) => n.is_target === true)
    .sort((a, b) => num(a.target_position, 1e9) - num(b.target_position, 1e9));
  const reached = new Set<string>();
  const sections: CourseSection[] = targets.map((target) => {
    const before = orders
      .filter((o) => o.target_node_id === target.id && typeof o.node_id === "string" && nodes.has(o.node_id))
      .sort((a, b) => num(a.position) - num(b.position))
      .map((o) => nodes.get(o.node_id as string)!);
    const members = [...before.filter((n) => n.id !== target.id), target];
    for (const n of members) reached.add(n.id as string);
    return { title: step(target).title, steps: members.map(step) };
  });
  const rest = [...nodes.values()].filter((n) => !reached.has(n.id as string));
  if (rest.length) sections.push({ title: sections.length ? "Also in this objective" : objective.title, steps: rest.map(step) });
  const order = orderOf(sections);
  return {
    kind: "objective",
    slug: objective.slug,
    title: objective.title,
    summary: objective.summary,
    curator: objective.curator,
    sections,
    order,
    minutes: objective.minutes,
  };
}

/**
 * A guide's prerequisite walkthrough (`/guides/{slug}/walkthrough?followUpDepth=0`)
 * as a one-section course ending at that guide. Edges run prerequisite → dependent
 * between node ids; the order is a topological sort that breaks ties by the API's
 * `level`, then title, and falls back to level order if the graph has a cycle.
 */
export function toPathCourse(value: unknown, slug: string): Course | null {
  const root = obj(value);
  type Node = { id: string; slug: string; title: string; summary: string; minutes: number; level: number };
  const nodes: Node[] = arr(root.nodes)
    .map(obj)
    .filter((n) => typeof n.id === "string" && isSlug(n.slug))
    .map((n) => ({
      id: n.id as string,
      slug: n.slug as string,
      title: str(n.title).trim() || (n.slug as string),
      summary: str(n.summary).trim(),
      minutes: Math.max(1, Math.round(num(n.duration_minutes, 1))),
      level: num(n.level),
    }));
  const goal = nodes.find((n) => n.slug === slug);
  if (!goal) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map(nodes.map((n) => [n.id, 0]));
  const next = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of arr(root.edges).map(obj)) {
    const from = e.from_id, to = e.to_id;
    if (typeof from !== "string" || typeof to !== "string" || !byId.has(from) || !byId.has(to) || from === to) continue;
    next.get(from)!.push(to);
    incoming.set(to, incoming.get(to)! + 1);
  }
  const rank = (a: Node, b: Node) => a.level - b.level || a.title.localeCompare(b.title);
  const ready = nodes.filter((n) => incoming.get(n.id) === 0).sort(rank);
  const sorted: Node[] = [];
  while (ready.length) {
    const n = ready.shift()!;
    sorted.push(n);
    for (const id of next.get(n.id)!) {
      incoming.set(id, incoming.get(id)! - 1);
      if (incoming.get(id) === 0) {
        ready.push(byId.get(id)!);
        ready.sort(rank);
      }
    }
  }
  const ordered = sorted.length === nodes.length ? sorted : [...nodes].sort(rank);
  // The goal closes the path even if the API reports follow-ups after it.
  const steps = [...ordered.filter((n) => n !== goal), goal].map((n) => ({
    slug: n.slug,
    title: n.title,
    summary: n.summary,
    minutes: n.minutes,
    target: n === goal,
  }));
  return {
    kind: "path",
    slug,
    title: `Path to “${goal.title}”`,
    summary: steps.length > 1
      ? `“${goal.title}” and the ${steps.length - 1} guide${steps.length === 2 ? "" : "s"} it builds on, in learning order.`
      : `“${goal.title}” has no prerequisites on Bluelearn.`,
    curator: "",
    sections: [{ title: goal.title, steps }],
    order: steps.map((s) => s.slug),
    minutes: steps.reduce((sum, s) => sum + s.minutes, 0),
  };
}

export const guideUrl = (slug: string) => `${SITE}/guides/${slug}`;
export const objectiveUrl = (slug: string) => `${SITE}/objectives/${slug}`;
export const courseKey = (kind: CourseKind, slug: string) => `${kind}:${slug}`;

// ── Guide bodies ─────────────────────────────────────────────────────────────

export type Segment =
  | { kind: "markdown"; text: string }
  | { kind: "image"; src: string; alt: string; width?: number; height?: number };

const CALLOUTS: Record<string, string> = {
  info: "NOTE",
  note: "NOTE",
  tip: "TIP",
  important: "IMPORTANT",
  caution: "CAUTION",
  warning: "WARNING",
  danger: "WARNING",
};
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const CALLOUT_OPEN = /^ {0,3}:::\s*([A-Za-z]+)\b[ \t]*(.*)$/;
const CALLOUT_CLOSE = /^ {0,3}:::\s*$/;

/**
 * Rewrite Bluelearn's dialect into the host's: `:::info … :::` directives become
 * GitHub alerts (`> [!NOTE]`), and `<u>` becomes `<ins>` (the host sanitizer keeps
 * `ins`, not `u`). Code fences are left untouched.
 */
export function normalizeMarkdown(markdown: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let callout = false;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
      out.push(callout ? `> ${line}` : line);
      continue;
    }
    if (f) {
      fence = f[1]!;
      out.push(callout ? `> ${line}` : line);
      continue;
    }
    if (callout && CALLOUT_CLOSE.test(line)) {
      callout = false;
      out.push("");
      continue;
    }
    const open = callout ? null : CALLOUT_OPEN.exec(line);
    if (open && CALLOUTS[open[1]!.toLowerCase()]) {
      callout = true;
      out.push(`> [!${CALLOUTS[open[1]!.toLowerCase()]}]`);
      if (open[2]!.trim()) out.push(`> **${open[2]!.trim().replace(/^\[|\]$/g, "")}**`);
      continue;
    }
    const text = line.replace(/<(\/?)u>/gi, "<$1ins>");
    out.push(callout ? (text.trim() ? `> ${text}` : ">") : text);
  }
  return out.join("\n");
}

const IMG_TAG = /<img\b[^>]*>/gi;
const MD_IMAGE = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const attr = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
const httpsUrl = (src: string | undefined): string | null => {
  if (!src) return null;
  try {
    const url = new URL(src.replace(/&amp;/g, "&"));
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};
const dimension = (v: string | undefined) => {
  const n = v ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) && n > 0 && n < 10_000 ? n : undefined;
};
const altFromUrl = (src: string) => {
  const file = decodeURIComponent(src.split("/").pop() ?? "").replace(/\.[a-z0-9]+$/i, "");
  // Bluelearn uploads are named "<uuid>_<original name>".
  return file.replace(/^[0-9a-f-]{36}_/i, "").replace(/[-_]+/g, " ").trim();
};
/** Blank or `&#x20;`-only leftovers between images are not worth a Markdown block. */
const meaningful = (text: string) => text.replace(/&#x20;|&nbsp;|&#160;/gi, "").trim() !== "";

/**
 * Split a guide body into Markdown blocks and images. The host Markdown renderer
 * deliberately blocks remote images, so the plugin shows Bluelearn's images itself
 * (only https sources). Images inside code fences or inline code stay as code.
 */
export function bodySegments(markdown: string): Segment[] {
  const segments: Segment[] = [];
  let buffer = "";
  const flush = () => {
    if (meaningful(buffer)) segments.push({ kind: "markdown", text: buffer.trim() });
    buffer = "";
  };
  let fence: string | null = null;
  for (const line of normalizeMarkdown(markdown).split("\n")) {
    const f = FENCE.exec(line);
    if (fence || f) {
      if (fence && f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
      else if (!fence && f) fence = f[1]!;
      buffer += line + "\n";
      continue;
    }
    // Find images outside inline code spans.
    const found: { start: number; end: number; image: Segment | null }[] = [];
    const code: [number, number][] = [];
    for (const m of line.matchAll(/(`+)[\s\S]*?\1/g)) code.push([m.index!, m.index! + m[0].length]);
    const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
    for (const m of line.matchAll(IMG_TAG)) {
      if (inCode(m.index!)) continue;
      const src = httpsUrl(attr(m[0], "src"));
      found.push({
        start: m.index!,
        end: m.index! + m[0].length,
        image: src
          ? { kind: "image", src, alt: attr(m[0], "alt")?.trim() || altFromUrl(src), width: dimension(attr(m[0], "width")), height: dimension(attr(m[0], "height")) }
          : null,
      });
    }
    for (const m of line.matchAll(MD_IMAGE)) {
      if (inCode(m.index!)) continue;
      const src = httpsUrl(m[2]);
      found.push({ start: m.index!, end: m.index! + m[0].length, image: src ? { kind: "image", src, alt: m[1]!.trim() || altFromUrl(src) } : null });
    }
    if (!found.length) {
      buffer += line + "\n";
      continue;
    }
    found.sort((a, b) => a.start - b.start);
    let at = 0;
    for (const hit of found) {
      if (hit.start < at) continue;
      buffer += line.slice(at, hit.start);
      at = hit.end;
      if (!hit.image) continue; // a non-https image is dropped
      flush();
      segments.push(hit.image);
    }
    buffer += line.slice(at) + "\n";
  }
  flush();
  return segments;
}

/** The guide as plain context for a teaching agent: images become short notes. */
export function guideForModel(guide: Guide, course?: { title: string; position: number; total: number } | null): string {
  const lines = [
    `# ${guide.title}`,
    `Bluelearn guide [bluelearn:${guide.slug}] by ${guide.author || "an anonymous author"} · ${guide.minutes} min read · ${guide.knowledgeType}` +
      (guide.tags.length ? ` · subjects: ${guide.tags.map((t) => t.name).join(", ")}` : ""),
    `Source: ${guideUrl(guide.slug)} (${LICENSE_NAME}; credit the author if you quote it).`,
  ];
  if (course) lines.push(`Part of “${course.title}”: guide ${course.position} of ${course.total}.`);
  if (guide.summary) lines.push("", `Summary: ${guide.summary}`);
  if (guide.disclaimers.length) lines.push(`Content disclaimers: ${guide.disclaimers.join(", ")}.`);
  if (guide.prerequisites.length)
    lines.push("", "Prerequisites (other Bluelearn guides):", ...guide.prerequisites.map((p) => `- ${p.title} [bluelearn:${p.slug}]`));
  if (guide.requests.length) lines.push("Prerequisites not yet written on Bluelearn:", ...guide.requests.map((r) => `- ${r.title}`));
  if (guide.followUps.length)
    lines.push("", "Follow-up guides:", ...guide.followUps.map((p) => `- ${p.title} [bluelearn:${p.slug}]`));
  lines.push("", "## Guide content", "");
  if (guide.body === null) lines.push("(Bluelearn does not serve this guide's text without signing in.)");
  else
    for (const s of bodySegments(guide.body))
      lines.push(s.kind === "markdown" ? s.text : `[Image${s.alt ? `: ${s.alt}` : ""} — the learner can see it in the Bluelearn view]`, "");
  return lines.join("\n").trim();
}

// ── Opening messages ─────────────────────────────────────────────────────────

export type SessionKind = "teaching" | "practice";

/** The learner's first message for a lesson or practice session on one guide. */
export function openingMessage(
  guide: Pick<GuideItem, "slug" | "title" | "summary">,
  kind: SessionKind,
  course?: { title: string; position: number; total: number } | null,
): string {
  const where = course ? ` It is guide ${course.position} of ${course.total} in the course “${course.title}”.` : "";
  const about = guide.summary ? `\n\nWhat it covers: ${guide.summary}` : "";
  return kind === "teaching"
    ? `I'd like to learn the Bluelearn guide “${guide.title}” ${guideTag(guide.slug)}.${where} Please teach me from the guide itself.${about}`
    : `I'd like to practise what the Bluelearn guide “${guide.title}” ${guideTag(guide.slug)} covers.${where} Please base the problems on the guide itself.${about}`;
}

// ── Search ───────────────────────────────────────────────────────────────────

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Rank guides for a free-text query: every word must match somewhere. */
export function searchGuides(guides: readonly GuideItem[], query: string, limit = Infinity): GuideItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { guide: GuideItem; score: number }[] = [];
  for (const guide of guides) {
    const title = fold(guide.title);
    const tagText = fold(guide.tags.map((t) => `${t.name} ${t.slug}`).join(" "));
    const rest = fold(`${guide.summary} ${guide.author}`);
    let score = 0;
    for (const word of words) {
      if (title.includes(word)) score += title.startsWith(word) ? 6 : 4;
      else if (tagText.includes(word)) score += 3;
      else if (rest.includes(word)) score += 1;
      else {
        score = 0;
        break;
      }
    }
    if (score) scored.push({ guide, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title))
    .slice(0, limit)
    .map((s) => s.guide);
}
