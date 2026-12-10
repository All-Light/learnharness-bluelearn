/**
 * Frontend state shared by the library view, the in-lesson guide surface and the
 * settings page: the catalog, the learner's progress, and starting lessons.
 */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { openingMessage, type CourseKind, type GuideItem, type SessionKind } from "./bluelearn.ts";
import { el, errorText } from "./dom.ts";
import { PROGRESS_TOPIC, type CatalogResult, type State } from "./protocol.ts";

/** `app.startSession` exists in LearnHarness builds that let plugins open a lesson
 * (not in 0.8.0). Without it the learner pastes the opening message themselves. */
type StartSession = (request: { kind: SessionKind; message: string }) => Promise<{ sessionId: string }>;
const MODEL_ERRORS = new Set(["models_not_configured", "provider_key_missing", "model_unavailable"]);

export interface CourseContext {
  kind: CourseKind;
  slug: string;
  title: string;
  position: number;
  total: number;
}

export class Shell {
  private stateValue: State | null = null;
  private catalogValue: CatalogResult | null = null;
  private catalogLoad: Promise<CatalogResult> | null = null;
  private listeners = new Set<() => void>();
  readonly startSession: StartSession | null;

  constructor(readonly ctx: PluginFrontendContext) {
    const app = ctx.app as PluginFrontendContext["app"] & { startSession?: StartSession };
    this.startSession = typeof app.startSession === "function" ? app.startSession.bind(app) : null;
    ctx.onNotification((event) => {
      if (event.topic === PROGRESS_TOPIC) void this.refreshState();
    });
    ctx.onResync(() => void this.refreshState());
  }

  call<T>(operation: string, input?: unknown): Promise<T> {
    return this.ctx.call<T>(operation, input);
  }

  get state() {
    return this.stateValue;
  }
  get catalog() {
    return this.catalogValue;
  }

  /** Subscribe to progress/settings changes; returns unsubscribe. */
  onChange(listener: () => void, signal: AbortSignal): void {
    this.listeners.add(listener);
    signal.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
  }
  private publish(state: State) {
    this.stateValue = state;
    for (const listener of [...this.listeners]) listener();
    this.ctx.refreshActions();
  }

  async refreshState(): Promise<State> {
    const state = await this.call<State>("state");
    this.publish(state);
    return state;
  }
  /** Run a backend operation that answers with the new state. */
  async update(operation: string, input: unknown): Promise<State> {
    const state = await this.call<State>(operation, input);
    this.publish(state);
    return state;
  }

  loadCatalog(refresh = false): Promise<CatalogResult> {
    if (!refresh && this.catalogValue) return Promise.resolve(this.catalogValue);
    if (!refresh && this.catalogLoad) return this.catalogLoad;
    const load = this.call<CatalogResult>("catalog", { refresh }).then(
      (result) => {
        this.catalogValue = result;
        if (this.catalogLoad === load) this.catalogLoad = null;
        return result;
      },
      (error) => {
        if (this.catalogLoad === load) this.catalogLoad = null;
        throw error;
      },
    );
    this.catalogLoad = load;
    return load;
  }

  guideItem(slug: string): GuideItem | undefined {
    return this.catalogValue?.value.guides.find((g) => g.slug === slug);
  }

  /** The guide most recently linked to a LearnHarness session, if any. */
  guideForSession(sessionId: string): { slug: string; title: string } | null {
    let best: { slug: string; title: string; at: string } | null = null;
    for (const [slug, g] of Object.entries(this.stateValue?.progress.guides ?? {}))
      if (g.sessions.includes(sessionId) && (!best || g.updatedAt > best.at)) best = { slug, title: g.title, at: g.updatedAt };
    return best && { slug: best.slug, title: best.title };
  }

  /**
   * Open the dialog that starts a lesson (or practice session) on one guide. The
   * learner can edit the opening message. With `app.startSession` the session is
   * created and opened directly; otherwise the message is copied for pasting.
   */
  startLearning(guide: Pick<GuideItem, "slug" | "title" | "summary">, kind: SessionKind, course: CourseContext | null, signal: AbortSignal) {
    const { ctx } = this;
    const label = kind === "teaching" ? "lesson" : "practice session";
    const heading = el("h3", { className: "lh-bl-dialog-title", text: kind === "teaching" ? `Learn “${guide.title}”` : `Practise “${guide.title}”` });
    const hint = el("p", {
      className: "lh-bl-muted",
      text: this.startSession
        ? `This opens a new ${label}. The ${kind === "teaching" ? "teacher" : "tutor"} reads the guide and works from it. Edit your opening message as you like.`
        : `Copy this message, then paste it into “${kind === "teaching" ? "What do you want to learn?" : "What do you want to practice?"}” on the home page${kind === "practice" ? " (in practice mode)" : ""}. The ${kind === "teaching" ? "teacher" : "tutor"} will read the guide from Bluelearn.`,
    });
    const textarea = el("textarea", { className: "lh-bl-opening", attrs: { rows: "6", "aria-label": "Opening message" } });
    textarea.value = openingMessage(guide, kind, course);
    const failure = el("p", { className: "lh-bl-error", attrs: { role: "alert" } });
    const actions = el("div", { className: "lh-bl-dialog-actions" });
    const body = el("div", { className: "lh-bl-dialog" }, heading, hint, textarea, failure, actions);
    const dialog = ctx.ui.openDialog({ title: heading.textContent ?? "Start", content: body }, { signal });
    const close = () => dialog.dispose();
    ctx.ui.mountButton(actions, { label: "Cancel", variant: "ghost", onClick: close }, { signal });
    const courseRef = course && { kind: course.kind, slug: course.slug, title: course.title };
    const go = ctx.ui.mountButton(
      actions,
      {
        label: this.startSession ? `Start ${label}` : "Copy and go to home",
        variant: "default",
        onClick: async () => {
          failure.textContent = "";
          const message = textarea.value.trim();
          if (!message) {
            failure.textContent = "Write an opening message first.";
            return;
          }
          go.update({ disabled: true });
          try {
            if (this.startSession) {
              const { sessionId } = await this.startSession({ kind, message });
              close();
              await this.update("linkSession", { slug: guide.slug, title: guide.title, sessionId, course: courseRef });
            } else {
              await navigator.clipboard.writeText(message);
              await this.update("setStatus", { slug: guide.slug, title: guide.title, status: this.stateValue?.progress.guides[guide.slug]?.status ?? "started" });
              if (courseRef) await this.update("touchCourse", courseRef);
              close();
              ctx.app.openHome();
            }
          } catch (error) {
            const code = (error as { code?: string }).code;
            failure.textContent = errorText(error) + (code && MODEL_ERRORS.has(code) ? " Your message is kept here." : "");
            go.update({ disabled: false });
          }
        },
      },
      { signal },
    );
    textarea.setAttribute("data-plugin-initial-focus", "");
  }
}
