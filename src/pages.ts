/**
 * The library view's pages: catalog home (courses, subjects, guides, my learning),
 * a subject, a course (objective or prerequisite path) and a guide reader.
 */
import {
  bodySegments,
  guideUrl,
  LICENSE_NAME,
  LICENSE_URL,
  objectiveUrl,
  searchGuides,
  SITE,
  type Course,
  type CourseKind,
  type Guide,
  type GuideItem,
  type ObjectiveItem,
} from "./bluelearn.ts";
import { el, errorText, externalLink, formatDate, plainButton, progressBar } from "./dom.ts";
import type { CourseResult, GuideResult, Loaded } from "./protocol.ts";
import type { CourseContext, Shell } from "./shell.ts";
import type { GuideStatus } from "./store.ts";

export type Tab = "courses" | "subjects" | "guides" | "mine";
export interface CourseRef {
  kind: CourseKind;
  slug: string;
}
export type Route =
  | { page: "home"; tab: Tab }
  | { page: "subject"; slug: string }
  | { page: "guide"; slug: string; course?: CourseRef }
  | { page: "course"; kind: CourseKind; slug: string };

/** What a page renderer gets: its lifetime, navigation and live regions. */
export interface Page {
  shell: Shell;
  signal: AbortSignal;
  go(route: Route): void;
  /** Re-render `build` whenever progress changes; its signal ends at each rebuild. */
  live(parent: HTMLElement, build: (signal: AbortSignal) => Node | null): void;
  /** Library view state that survives navigation. */
  ui: { query: string; type: "all" | "theoretical" | "practical"; sort: "title" | "newest" | "shortest" };
}

// ── Pieces ───────────────────────────────────────────────────────────────────

const statusOf = (page: Page, slug: string | null): GuideStatus | undefined =>
  slug ? page.shell.state?.progress.guides[slug]?.status : undefined;

function statusDot(status: GuideStatus | undefined): HTMLElement {
  const text = status === "learned" ? "Learned" : status === "started" ? "Started" : "Not started";
  return el("span", { className: `lh-bl-dot lh-bl-dot-${status ?? "none"}`, attrs: { title: text, "aria-label": text, role: "img" } });
}

function staleNotice(loaded: Loaded<unknown>): HTMLElement | null {
  if (!loaded.stale) return null;
  return el("p", {
    className: "lh-bl-notice",
    text: `Bluelearn could not be reached (${loaded.error ?? "network error"}). Showing the copy saved on ${formatDate(loaded.fetchedAt)}.`,
  });
}

function minutes(n: number | null | undefined) {
  return n ? `${n} min` : "";
}

function guideRow(page: Page, guide: GuideItem, route?: Route): HTMLElement {
  const meta = [minutes(guide.minutes), guide.author && `by ${guide.author}`, guide.knowledgeType === "practical" ? "Practical" : ""]
    .filter(Boolean)
    .join(" · ");
  const li = el("li");
  page.live(li, (signal) =>
    plainButton(
      "lh-bl-row",
      () => page.go(route ?? { page: "guide", slug: guide.slug }),
      signal,
      statusDot(statusOf(page, guide.slug)),
      el(
        "span",
        { className: "lh-bl-row-main" },
        el("span", { className: "lh-bl-row-title", text: guide.title }),
        guide.summary && el("span", { className: "lh-bl-row-summary", text: guide.summary }),
        el("span", { className: "lh-bl-row-meta", text: meta }),
      ),
    ),
  );
  return li;
}

function guideList(page: Page, guides: readonly GuideItem[], empty = "No guides."): HTMLElement {
  if (!guides.length) return el("p", { className: "lh-bl-muted", text: empty });
  return el("ul", { className: "lh-bl-rows" }, ...guides.map((g) => guideRow(page, g)));
}

function loading(text = "Loading…") {
  return el("p", { className: "lh-bl-muted lh-bl-loading", text, attrs: { role: "status" } });
}

/** Render async content into `parent`, with a retry button on failure. */
function load<T>(page: Page, parent: HTMLElement, fetch: (refresh: boolean) => Promise<T>, render: (value: T) => void, refresh = false) {
  const spinner = loading();
  parent.replaceChildren(spinner);
  fetch(refresh).then(
    (value) => {
      if (page.signal.aborted) return;
      parent.replaceChildren();
      render(value);
    },
    (error) => {
      if (page.signal.aborted) return;
      const retry = el("div", { className: "lh-bl-actions" });
      parent.replaceChildren(el("p", { className: "lh-bl-error", text: errorText(error), attrs: { role: "alert" } }), retry);
      page.shell.ctx.ui.mountButton(retry, { label: "Try again", variant: "outline", size: "sm", onClick: () => load(page, parent, fetch, render, true) }, { signal: page.signal });
    },
  );
}

function backButton(page: Page, onBack: () => void): HTMLElement {
  return plainButton("lh-bl-back", onBack, page.signal, "← Back");
}

function courseProgress(page: Page, course: Course) {
  const learned = course.order.filter((s) => statusOf(page, s) === "learned").length;
  return { learned, total: course.order.length, next: course.order.find((s) => statusOf(page, s) !== "learned") ?? null };
}

const fetchCourse = (page: Page, kind: CourseKind, slug: string) => (refresh: boolean) =>
  page.shell.call<CourseResult>("course", { kind, slug, refresh });

// ── Home ─────────────────────────────────────────────────────────────────────

const TABS: { id: Tab; label: string }[] = [
  { id: "courses", label: "Courses" },
  { id: "subjects", label: "Subjects" },
  { id: "guides", label: "All guides" },
  { id: "mine", label: "My learning" },
];

export function renderHome(page: Page, tab: Tab, container: HTMLElement, back: (() => void) | null) {
  const { shell } = page;
  const search = el("input", {
    className: "lh-bl-search",
    attrs: { type: "search", placeholder: "Search guides, courses and subjects", "aria-label": "Search Bluelearn" },
  });
  search.value = page.ui.query;
  const head = el(
    "header",
    { className: "lh-bl-head" },
    // The host top bar already shows the view's name.
    el(
      "div",
      { className: "lh-bl-brand" },
      el("p", { className: "lh-bl-muted" }, "Open guides written by the ", externalLink(SITE, "Bluelearn"), ` community (${LICENSE_NAME}). Pick a course or a guide and learn it in a lesson that teaches from the guide itself.`),
    ),
    search,
  );
  const tabs = el("div", { className: "lh-bl-tabs", attrs: { role: "tablist", "aria-label": "Catalog" } });
  for (const t of TABS) {
    const button = plainButton("lh-bl-tab", () => page.go({ page: "home", tab: t.id }), page.signal, t.label);
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(t.id === tab));
    tabs.append(button);
  }
  const body = el("div", { className: "lh-bl-body" });
  container.append(back ? backButton(page, back) : "", head, tabs, body);

  load(page, body, (refresh) => shell.loadCatalog(refresh), (catalog) => {
    const notice = staleNotice(catalog);
    const content = el("div");
    body.append(notice ?? "", content);
    const show = () => {
      const query = page.ui.query.trim();
      tabs.hidden = !!query;
      content.replaceChildren();
      if (query) renderSearch(page, query, content);
      else if (tab === "courses") renderCourses(page, catalog.value.objectives, content);
      else if (tab === "subjects") renderSubjects(page, content);
      else if (tab === "guides") renderAllGuides(page, content);
      else renderMine(page, content);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    search.addEventListener(
      "input",
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          page.ui.query = search.value;
          show();
        }, 120);
      },
      { signal: page.signal },
    );
    page.signal.addEventListener("abort", () => clearTimeout(timer));
    show();
  });
}

function renderSearch(page: Page, query: string, out: HTMLElement) {
  const catalog = page.shell.catalog!.value;
  const q = query.toLowerCase();
  const courses = catalog.objectives.filter((o) => `${o.title} ${o.summary} ${o.curator}`.toLowerCase().includes(q));
  const subjects = catalog.subjects.filter((s) => s.name.toLowerCase().includes(q) && subjectGuides(page, s.slug).length);
  const guides = searchGuides(catalog.guides, query);
  if (courses.length) out.append(el("h3", { className: "lh-bl-h3", text: "Courses" }), objectiveCards(page, courses));
  if (subjects.length) out.append(el("h3", { className: "lh-bl-h3", text: "Subjects" }), subjectGrid(page, subjects.map((s) => s.slug)));
  out.append(el("h3", { className: "lh-bl-h3", text: `Guides (${guides.length})` }), guideList(page, guides, `No guide matches “${query}”.`));
}

function objectiveCards(page: Page, objectives: readonly ObjectiveItem[]): HTMLElement {
  const grid = el("div", { className: "lh-bl-cards" });
  for (const o of objectives) {
    const card = plainButton(
      "lh-bl-card",
      () => page.go({ page: "course", kind: "objective", slug: o.slug }),
      page.signal,
      el("span", { className: "lh-bl-card-title", text: o.title }),
      el("span", { className: "lh-bl-row-meta", text: [o.curator && `Curated by ${o.curator}`, `${o.guides} guides`, o.minutes ? `about ${o.minutes} min` : ""].filter(Boolean).join(" · ") }),
      o.summary && el("span", { className: "lh-bl-card-summary", text: o.summary }),
    );
    // Progress needs the course outline; it is cached after the first visit.
    const progressSlot = el("span", { className: "lh-bl-card-progress" });
    card.append(progressSlot);
    page.shell.call<CourseResult>("course", { kind: "objective", slug: o.slug }).then(
      (result) => page.live(progressSlot, () => {
        const p = courseProgress(page, result.value);
        return el("span", { className: "lh-bl-card-progress-inner" }, progressBar(p.learned, p.total, `${o.title} progress`), el("span", { className: "lh-bl-row-meta", text: `${p.learned} of ${p.total} learned` }));
      }),
      () => {},
    );
    grid.append(card);
  }
  return grid;
}

function renderCourses(page: Page, objectives: readonly ObjectiveItem[], out: HTMLElement) {
  out.append(
    el("h3", { className: "lh-bl-h3", text: "Curated courses" }),
    el("p", { className: "lh-bl-muted", text: "Bluelearn calls these objectives: a curator's sequence of guides towards a goal." }),
    objectives.length ? objectiveCards(page, objectives) : el("p", { className: "lh-bl-muted", text: "Bluelearn has no published objectives yet." }),
    el("h3", { className: "lh-bl-h3", text: "Learning paths" }),
    el("p", {
      className: "lh-bl-muted",
      text: "Every guide is also a course. Open any guide and choose “Learn the path” to learn it together with every guide it builds on, in order.",
    }),
  );
  const paths = el("div");
  out.append(paths);
  page.live(paths, (signal) => {
    const started = Object.values(page.shell.state?.progress.courses ?? {}).filter((c) => c.kind === "path");
    if (!started.length) return null;
    return el(
      "ul",
      { className: "lh-bl-rows" },
      ...started
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((c) => el("li", {}, plainButton("lh-bl-row", () => page.go({ page: "course", kind: "path", slug: c.slug }), signal, el("span", { className: "lh-bl-row-main" }, el("span", { className: "lh-bl-row-title", text: c.title }), el("span", { className: "lh-bl-row-meta", text: `Started ${formatDate(c.startedAt)}` }))))),
    );
  });
}

function subjectGuides(page: Page, slug: string): GuideItem[] {
  return page.shell.catalog?.value.guides.filter((g) => g.tags.some((t) => t.slug === slug)) ?? [];
}

function subjectGrid(page: Page, slugs: readonly string[]): HTMLElement {
  const subjects = page.shell.catalog!.value.subjects;
  const grid = el("div", { className: "lh-bl-chips" });
  for (const slug of slugs) {
    const subject = subjects.find((s) => s.slug === slug);
    if (!subject) continue;
    const count = subjectGuides(page, slug).length;
    grid.append(
      plainButton("lh-bl-chip", () => page.go({ page: "subject", slug }), page.signal, subject.name, el("span", { className: "lh-bl-chip-count", text: String(count) })),
    );
  }
  return grid;
}

function renderSubjects(page: Page, out: HTMLElement) {
  const subjects = page.shell.catalog!.value.subjects
    .map((s) => ({ slug: s.slug, name: s.name, count: subjectGuides(page, s.slug).length }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  out.append(
    el("p", { className: "lh-bl-muted", text: `${subjects.length} subjects with published guides, largest first.` }),
    subjectGrid(page, subjects.map((s) => s.slug)),
  );
}

function renderAllGuides(page: Page, out: HTMLElement) {
  const all = page.shell.catalog!.value.guides;
  const controls = el("div", { className: "lh-bl-controls" });
  const type = el("select", { className: "lh-bl-select", attrs: { "aria-label": "Kind of guide" } });
  for (const [value, label] of [["all", "All kinds"], ["theoretical", "Theoretical"], ["practical", "Practical"]] as const)
    type.append(el("option", { text: label, attrs: { value } }));
  const sort = el("select", { className: "lh-bl-select", attrs: { "aria-label": "Sort guides" } });
  for (const [value, label] of [["title", "A–Z"], ["newest", "Newest first"], ["shortest", "Shortest first"]] as const)
    sort.append(el("option", { text: label, attrs: { value } }));
  type.value = page.ui.type;
  sort.value = page.ui.sort;
  const count = el("span", { className: "lh-bl-muted" });
  controls.append(type, sort, count);
  const list = el("div");
  const show = () => {
    page.ui.type = type.value as Page["ui"]["type"];
    page.ui.sort = sort.value as Page["ui"]["sort"];
    const guides = all
      .filter((g) => page.ui.type === "all" || g.knowledgeType === page.ui.type)
      .sort((a, b) =>
        page.ui.sort === "newest"
          ? b.createdAt.localeCompare(a.createdAt)
          : page.ui.sort === "shortest"
            ? a.minutes - b.minutes || a.title.localeCompare(b.title)
            : a.title.localeCompare(b.title),
      );
    count.textContent = `${guides.length} guides`;
    list.replaceChildren(guideList(page, guides));
  };
  type.addEventListener("change", show, { signal: page.signal });
  sort.addEventListener("change", show, { signal: page.signal });
  out.append(controls, list);
  show();
}

function renderMine(page: Page, out: HTMLElement) {
  page.live(out, (signal) => {
    const state = page.shell.state;
    const wrap = el("div");
    if (!state) return loading();
    const entries = Object.entries(state.progress.guides).sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt));
    const courses = Object.values(state.progress.courses).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (!entries.length && !courses.length) {
      wrap.append(el("p", { className: "lh-bl-empty", text: "Nothing here yet. Open a course or a guide and choose Learn: the lesson is linked here, and the teacher marks the guide learned once you have shown you understand it." }));
      return wrap;
    }
    const item = (slug: string, title: string): GuideItem =>
      page.shell.guideItem(slug) ?? { slug, title, summary: "", author: "", knowledgeType: "theoretical", minutes: 0, tags: [], official: false, createdAt: "" };
    if (courses.length) {
      wrap.append(el("h3", { className: "lh-bl-h3", text: "Courses" }));
      wrap.append(
        el(
          "ul",
          { className: "lh-bl-rows" },
          ...courses.map((c) =>
            el(
              "li",
              {},
              plainButton(
                "lh-bl-row",
                () => page.go({ page: "course", kind: c.kind, slug: c.slug }),
                signal,
                el("span", { className: "lh-bl-row-main" }, el("span", { className: "lh-bl-row-title", text: c.title }), el("span", { className: "lh-bl-row-meta", text: `${c.kind === "path" ? "Learning path" : "Course"} · last worked on ${formatDate(c.updatedAt)}` })),
              ),
            ),
          ),
        ),
      );
    }
    const started = entries.filter(([, g]) => g.status === "started");
    const learned = entries.filter(([, g]) => g.status === "learned");
    if (started.length) wrap.append(el("h3", { className: "lh-bl-h3", text: "In progress" }), guideList(page, started.map(([slug, g]) => item(slug, g.title))));
    if (learned.length) wrap.append(el("h3", { className: "lh-bl-h3", text: `Learned (${learned.length})` }), guideList(page, learned.map(([slug, g]) => item(slug, g.title))));
    return wrap;
  });
}

// ── Subject ──────────────────────────────────────────────────────────────────

export function renderSubject(page: Page, slug: string, container: HTMLElement, back: () => void) {
  const body = el("div");
  container.append(backButton(page, back), body);
  load(page, body, () => page.shell.loadCatalog(), (catalog) => {
    const subject = catalog.value.subjects.find((s) => s.slug === slug);
    const guides = subjectGuides(page, slug);
    body.append(
      el("h2", { className: "lh-bl-h1", text: subject?.name ?? slug }),
      subject?.summary ? el("p", { className: "lh-bl-lede", text: subject.summary }) : "",
      el("p", { className: "lh-bl-muted" }, `${guides.length} guide${guides.length === 1 ? "" : "s"} · `, externalLink(`${SITE}/subjects/${slug}`, "Open on Bluelearn ↗")),
      guideList(page, guides, "No published guides in this subject yet."),
    );
  });
}

// ── Course ───────────────────────────────────────────────────────────────────

export function renderCourse(page: Page, kind: CourseKind, slug: string, container: HTMLElement, back: () => void) {
  const body = el("div");
  container.append(backButton(page, back), body);
  load(page, body, fetchCourse(page, kind, slug), (result) => {
    const course = result.value;
    const { shell } = page;
    const meta =
      kind === "objective"
        ? [course.curator && `Curated by ${course.curator}`, `${course.order.length} guides`, course.minutes ? `about ${course.minutes} min of reading` : ""]
        : ["Learning path", `${course.order.length} guide${course.order.length === 1 ? "" : "s"}`, course.minutes ? `about ${course.minutes} min of reading` : ""];
    body.append(
      staleNotice(result) ?? "",
      el("h2", { className: "lh-bl-h1", text: course.title }),
      el("p", { className: "lh-bl-muted" }, meta.filter(Boolean).join(" · "), kind === "objective" ? " · " : "", kind === "objective" ? externalLink(objectiveUrl(slug), "Open on Bluelearn ↗") : ""),
      course.summary ? el("p", { className: "lh-bl-lede", text: course.summary }) : "",
    );
    const top = el("div", { className: "lh-bl-course-top" });
    body.append(top);
    page.live(top, (signal) => {
      const p = courseProgress(page, course);
      const box = el("div", { className: "lh-bl-course-progress" });
      box.append(progressBar(p.learned, p.total, "Course progress"), el("span", { className: "lh-bl-muted", text: `${p.learned} of ${p.total} learned` }));
      const actions = el("div", { className: "lh-bl-actions" });
      if (p.next) {
        const next = p.next;
        const item = shell.guideItem(next);
        const title = item?.title ?? course.sections.flatMap((s) => s.steps).find((s) => s.slug === next)?.title ?? next;
        const position = course.order.indexOf(next) + 1;
        const context: CourseContext = { kind, slug, title: course.title, position, total: course.order.length };
        shell.ctx.ui.mountButton(actions, {
          label: p.learned || statusOf(page, next) ? `Continue: ${title}` : `Start with: ${title}`,
          variant: "default",
          onClick: () => shell.startLearning({ slug: next, title, summary: item?.summary ?? "" }, "teaching", context, page.signal),
        }, { signal });
        shell.ctx.ui.mountButton(actions, { label: "Read it first", variant: "outline", onClick: () => page.go({ page: "guide", slug: next, course: { kind, slug } }) }, { signal });
      } else {
        actions.append(el("span", { className: "lh-bl-done", text: "You have learned every guide in this course." }));
      }
      const tracked = !!shell.state?.progress.courses[`${kind}:${slug}`];
      if (tracked)
        shell.ctx.ui.mountButton(actions, {
          label: "Remove from My learning",
          variant: "ghost",
          onClick: async () => void (await shell.update("forgetCourse", { kind, slug })),
        }, { signal });
      return el("div", {}, box, actions);
    });
    let n = 0;
    const numbers = new Map<string, number>();
    for (const s of course.order) numbers.set(s, ++n);
    for (const [index, section] of course.sections.entries()) {
      if (course.sections.length > 1)
        body.append(el("h3", { className: "lh-bl-h3", text: `Part ${index + 1} · ${section.title}` }));
      const list = el("ol", { className: "lh-bl-rows lh-bl-steps" });
      const seen = new Set<string>();
      for (const step of section.steps) {
        const li = el("li");
        list.append(li);
        if (!step.slug) {
          li.append(el("div", { className: "lh-bl-row lh-bl-row-disabled" }, statusDot(undefined), el("span", { className: "lh-bl-row-main" }, el("span", { className: "lh-bl-row-title", text: step.title }), el("span", { className: "lh-bl-row-meta", text: "Not written yet on Bluelearn" }))));
          continue;
        }
        const stepSlug = step.slug;
        const repeat = seen.has(stepSlug) || [...course.sections.slice(0, index)].some((s) => s.steps.some((x) => x.slug === stepSlug));
        seen.add(stepSlug);
        const item = shell.guideItem(stepSlug);
        const summary = step.summary || item?.summary || "";
        const meta = [step.target ? "Milestone" : "", minutes(step.minutes ?? item?.minutes), repeat ? `also step ${numbers.get(stepSlug)}` : ""].filter(Boolean).join(" · ");
        page.live(li, (signal) =>
          el(
            "div",
            { className: "lh-bl-step" },
            plainButton(
              "lh-bl-row",
              () => page.go({ page: "guide", slug: stepSlug, course: { kind, slug } }),
              signal,
              el("span", { className: "lh-bl-step-num", text: String(numbers.get(stepSlug)) }),
              statusDot(statusOf(page, stepSlug)),
              el("span", { className: "lh-bl-row-main" }, el("span", { className: "lh-bl-row-title", text: step.title }), summary && el("span", { className: "lh-bl-row-summary", text: summary }), meta && el("span", { className: "lh-bl-row-meta", text: meta })),
            ),
            plainButton(
              "lh-bl-learn",
              () => shell.startLearning({ slug: stepSlug, title: step.title, summary }, "teaching", { kind, slug, title: course.title, position: numbers.get(stepSlug)!, total: course.order.length }, page.signal),
              signal,
              statusOf(page, stepSlug) === "learned" ? "Review" : "Learn",
            ),
          ),
        );
      }
      body.append(list);
    }
  });
}

// ── Guide ────────────────────────────────────────────────────────────────────

export function renderGuide(page: Page, slug: string, course: CourseRef | undefined, container: HTMLElement, back: (() => void) | null) {
  const body = el("div", { className: "lh-bl-guide" });
  container.append(back ? backButton(page, back) : "", body);
  load(page, body, (refresh) => page.shell.call<GuideResult>("guide", { slug, refresh }), (result) => {
    renderGuideBody(page, result, course, body);
  });
}

function renderGuideBody(page: Page, result: GuideResult, courseRef: CourseRef | undefined, out: HTMLElement) {
  const { shell } = page;
  const guide: Guide = result.value;
  const notice = staleNotice(result);
  if (notice) out.append(notice);

  // Course context: position, previous and next.
  const courseBar = el("div");
  out.append(courseBar);
  let courseContext: CourseContext | null = null;
  if (courseRef)
    shell.call<CourseResult>("course", courseRef).then((r) => {
      if (page.signal.aborted) return;
      const c = r.value;
      const index = c.order.indexOf(guide.slug);
      if (index < 0) return;
      courseContext = { kind: courseRef.kind, slug: courseRef.slug, title: c.title, position: index + 1, total: c.order.length };
      const prev = c.order[index - 1], next = c.order[index + 1];
      const nav = el("nav", { className: "lh-bl-coursebar", attrs: { "aria-label": "Course" } });
      nav.append(
        plainButton("lh-bl-link", () => page.go({ page: "course", ...courseRef }), page.signal, c.title),
        el("span", { className: "lh-bl-muted", text: ` · guide ${index + 1} of ${c.order.length}` }),
        el("span", { className: "lh-bl-spacer" }),
        prev ? plainButton("lh-bl-link", () => page.go({ page: "guide", slug: prev, course: courseRef }), page.signal, "← Previous") : "",
        next ? plainButton("lh-bl-link", () => page.go({ page: "guide", slug: next, course: courseRef }), page.signal, "Next →") : "",
      );
      courseBar.append(nav);
    }, () => {});

  const meta = [guide.author && `by ${guide.author}`, `${guide.minutes} min read`, guide.knowledgeType === "practical" ? "Practical" : "Theoretical"].filter(Boolean).join(" · ");
  out.append(
    el("h2", { className: "lh-bl-h1", text: guide.title }),
    el("p", { className: "lh-bl-muted" }, meta, guide.official ? el("span", { className: "lh-bl-badge", text: "Official" }) : ""),
  );
  if (guide.tags.length) {
    const tags = el("div", { className: "lh-bl-chips lh-bl-chips-small" });
    for (const t of guide.tags) tags.append(plainButton("lh-bl-chip", () => page.go({ page: "subject", slug: t.slug }), page.signal, t.name));
    out.append(tags);
  }
  if (guide.summary) out.append(el("p", { className: "lh-bl-lede", text: guide.summary }));
  if (guide.disclaimers.length)
    out.append(el("p", { className: "lh-bl-notice", text: `Content notice: ${guide.disclaimers.join(", ")}.` }));

  // Actions and status: these follow progress changes.
  const actionsSlot = el("div", { className: "lh-bl-guide-actions" });
  out.append(actionsSlot);
  page.live(actionsSlot, (signal) => {
    const state = shell.state;
    const entry = state?.progress.guides[guide.slug];
    const actions = el("div", { className: "lh-bl-actions" });
    const ref = { slug: guide.slug, title: guide.title, summary: guide.summary };
    shell.ctx.ui.mountButton(actions, { label: entry?.status === "learned" ? "Review in a lesson" : "Learn in a lesson", variant: "default", onClick: () => shell.startLearning(ref, "teaching", courseContext, page.signal) }, { signal });
    shell.ctx.ui.mountButton(actions, { label: "Practise", variant: "outline", onClick: () => shell.startLearning(ref, "practice", courseContext, page.signal) }, { signal });
    shell.ctx.ui.mountButton(actions, entry?.status === "learned"
      ? { label: "Learned ✓ (undo)", variant: "ghost", onClick: async () => void (await shell.update("setStatus", { slug: guide.slug, title: guide.title, status: entry.sessions.length ? "started" : null })) }
      : { label: "Mark as learned", variant: "ghost", onClick: async () => void (await shell.update("setStatus", { slug: guide.slug, title: guide.title, status: "learned" })) }, { signal });
    actions.append(externalLink(guideUrl(guide.slug), "Open on Bluelearn ↗"));
    const wrap = el("div", {}, actions);
    const sessions = (entry?.sessions ?? []).filter((id) => state?.sessions[id]).reverse();
    if (sessions.length) {
      const list = el("div", { className: "lh-bl-sessions" }, el("span", { className: "lh-bl-muted", text: "Your sessions on this guide:" }));
      for (const id of sessions.slice(0, 5)) {
        const s = state!.sessions[id]!;
        list.append(plainButton("lh-bl-link", () => shell.ctx.app.openSession(id), signal, `${s.title || (s.kind === "practice" ? "Practice" : "Lesson")} (${formatDate(s.updatedAt)})`));
      }
      wrap.append(list);
    }
    return wrap;
  });

  // What it builds on.
  if (guide.prerequisites.length || guide.requests.length) {
    const box = el("section", { className: "lh-bl-box", attrs: { "aria-label": "Builds on" } });
    box.append(el("h3", { className: "lh-bl-h4", text: "Builds on" }));
    if (guide.prerequisites.length) {
      const list = el("ul", { className: "lh-bl-inline-list" });
      for (const p of guide.prerequisites) {
        const li = el("li");
        page.live(li, (signal) => plainButton("lh-bl-inline", () => page.go({ page: "guide", slug: p.slug }), signal, statusDot(statusOf(page, p.slug)), p.title));
        list.append(li);
      }
      box.append(list);
    }
    if (guide.requests.length)
      box.append(el("p", { className: "lh-bl-muted", text: `Not yet written on Bluelearn: ${guide.requests.map((r) => r.title).join(", ")}.` }));
    const actions = el("div", { className: "lh-bl-actions" });
    if (guide.prerequisites.length)
      shell.ctx.ui.mountButton(actions, { label: "Learn the path", variant: "outline", size: "sm", onClick: () => page.go({ page: "course", kind: "path", slug: guide.slug }) }, { signal: page.signal });
    box.append(actions);
    out.append(box);
  }

  // The guide itself.
  const article = el("article", { className: "lh-bl-article" });
  out.append(article);
  if (guide.body === null)
    article.append(el("p", { className: "lh-bl-notice" }, "Bluelearn only shows this guide to signed-in readers. ", externalLink(guideUrl(guide.slug), "Read it on Bluelearn ↗")));
  else
    for (const segment of bodySegments(guide.body)) {
      if (segment.kind === "markdown") {
        const block = el("div", { className: "lh-bl-md" });
        article.append(block);
        shell.ctx.ui.mountMarkdown(block, { text: segment.text }, { signal: page.signal });
      } else {
        const img = el("img", { className: "lh-bl-img", attrs: { src: segment.src, alt: segment.alt, loading: "lazy", referrerpolicy: "no-referrer", decoding: "async" } });
        if (segment.width) img.width = segment.width;
        if (segment.height) img.height = segment.height;
        const figure = el("figure", { className: "lh-bl-figure" }, img);
        img.addEventListener("error", () => figure.replaceChildren(externalLink(segment.src, `Image unavailable${segment.alt ? `: ${segment.alt}` : ""} ↗`)), { once: true, signal: page.signal });
        article.append(figure);
      }
    }

  if (guide.followUps.length) {
    const box = el("section", { className: "lh-bl-box", attrs: { "aria-label": "Where to go next" } });
    box.append(el("h3", { className: "lh-bl-h4", text: "Where to go next" }));
    const list = el("ul", { className: "lh-bl-inline-list" });
    for (const f of guide.followUps) {
      const li = el("li");
      page.live(li, (signal) => plainButton("lh-bl-inline", () => page.go({ page: "guide", slug: f.slug }), signal, statusDot(statusOf(page, f.slug)), f.title));
      list.append(li);
    }
    box.append(list);
    out.append(box);
  }

  out.append(
    el(
      "footer",
      { className: "lh-bl-credit" },
      "“", externalLink(guideUrl(guide.slug), guide.title), "”",
      guide.author ? ` by ${guide.author}` : "",
      ", from Bluelearn, is licensed under ",
      externalLink(LICENSE_URL, LICENSE_NAME),
      ". Shown here unchanged apart from formatting.",
    ),
  );
}
