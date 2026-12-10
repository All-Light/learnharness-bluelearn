/**
 * Bluelearn plugin frontend: a library view to browse and read Bluelearn's
 * courses and guides, a button over lessons that shows the lesson's guide, and
 * the plugin's settings.
 */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { el, errorText, icon, ICON_PATHS } from "./dom.ts";
import { renderCourse, renderGuide, renderHome, renderSubject, type Page, type Route } from "./pages.ts";
import { Shell } from "./shell.ts";
import { DEFAULT_API } from "./api.ts";

const VIEW = "library";
const BOOK = icon(ICON_PATHS.book);
const REFRESH = icon(ICON_PATHS.refresh);

export function activate(ctx: PluginFrontendContext) {
  const shell = new Shell(ctx);
  void shell.refreshState().catch(() => {});

  // Navigation survives leaving and re-entering the view in this window.
  let route: Route = { page: "home", tab: "courses" };
  const history: Route[] = [];
  const ui: Page["ui"] = { query: "", type: "all", sort: "title" };
  let rerender: (() => void) | null = null;
  const scrollTops = new WeakMap<Route, number>();

  /** Build a page context bound to `signal`, with live regions re-run on progress changes. */
  function pageContext(signal: AbortSignal, go: (route: Route) => void): Page {
    const lives: (() => void)[] = [];
    shell.onChange(() => {
      for (const run of lives) run();
    }, signal);
    return {
      shell,
      signal,
      go,
      ui,
      live(parent, build) {
        if (signal.aborted) return;
        let current: Node = document.createComment("");
        let scope: AbortController | null = null;
        parent.append(current);
        const run = () => {
          scope?.abort();
          scope = new AbortController();
          const next = build(AbortSignal.any([signal, scope.signal])) ?? document.createComment("");
          current.parentNode?.replaceChild(next, current);
          current = next;
        };
        run();
        lives.push(run);
      },
    };
  }

  function renderRoute(page: Page, target: Route, container: HTMLElement, back: (() => void) | null) {
    switch (target.page) {
      case "home":
        return renderHome(page, target.tab, container, back);
      case "subject":
        return renderSubject(page, target.slug, container, back ?? (() => page.go({ page: "home", tab: "subjects" })));
      case "course":
        return renderCourse(page, target.kind, target.slug, container, back ?? (() => page.go({ page: "home", tab: "courses" })));
      case "guide":
        return renderGuide(page, target.slug, target.course, container, back);
    }
  }

  ctx.registerView({
    id: VIEW,
    name: "Bluelearn",
    mount(container, viewSignal) {
      const root = el("div", { className: "lh-bl" });
      container.append(root);
      let pageScope: AbortController | null = null;
      const scroller = () => root.closest("[data-plugin-view-scroll]") ?? container.parentElement;
      const show = () => {
        pageScope?.abort();
        pageScope = new AbortController();
        const signal = AbortSignal.any([viewSignal, pageScope.signal]);
        root.replaceChildren();
        const page = pageContext(signal, navigate);
        const back = history.length ? goBack : null;
        renderRoute(page, route, root, back);
      };
      const navigate = (next: Route) => {
        const s = scroller();
        if (s) scrollTops.set(route, s.scrollTop);
        if (next.page === "home" && route.page === "home") {
          // Switching tabs is not a step to go back through.
          route = next;
        } else {
          history.push(route);
          if (history.length > 50) history.shift();
          route = next;
        }
        show();
        scroller()?.scrollTo?.({ top: 0 });
      };
      const goBack = () => {
        const previous = history.pop();
        if (!previous) return;
        route = previous;
        show();
        const top = scrollTops.get(previous);
        // Restore after the page's async content has had a moment to render.
        if (top) setTimeout(() => scroller()?.scrollTo?.({ top }), 150);
      };
      rerender = show;
      show();
      return () => {
        pageScope?.abort();
        if (rerender === show) rerender = null;
      };
    },
  });

  /** Open the library at a route (from another page, e.g. a lesson). */
  function openAt(next: Route) {
    if (route.page !== next.page || JSON.stringify(route) !== JSON.stringify(next)) {
      history.push(route);
      route = next;
    }
    if (rerender) rerender();
    ctx.app.openView(VIEW);
  }

  ctx.registerAction({ id: "open-library", name: "Bluelearn", icon: BOOK, run: () => ctx.app.openView(VIEW) });
  ctx.placeAction({ id: "library-sidebar", actionId: "open-library", location: "sidebar" });

  ctx.registerAction({
    id: "refresh-catalog",
    name: "Refresh from Bluelearn",
    icon: REFRESH,
    run: async () => {
      await shell.loadCatalog(true);
      rerender?.();
    },
  });
  ctx.placeAction({ id: "library-refresh", actionId: "refresh-catalog", location: "top-bar", views: [VIEW] });

  // Over a lesson: show the Bluelearn guide it is about, images included.
  ctx.registerAction({
    id: "lesson-guide",
    name: "Bluelearn guide",
    icon: BOOK,
    disabled: (context) => context.surface === "session" && !shell.guideForSession(context.sessionId),
    run(context) {
      if (context.surface !== "session") return ctx.app.openView(VIEW);
      const linked = shell.guideForSession(context.sessionId);
      if (!linked) return;
      const scope = new AbortController();
      const content = (container: HTMLElement, signal: AbortSignal) => {
        const both = AbortSignal.any([signal, scope.signal]);
        const root = el("div", { className: "lh-bl lh-bl-surface" });
        container.append(root);
        const page = pageContext(both, (next) => {
          surface.dispose();
          openAt(next);
        });
        renderGuide(page, linked.slug, undefined, root, null);
      };
      const surface = ctx.ui.openSurface({ title: linked.title, content, onClose: () => scope.abort() }, { signal: ctx.signal });
    },
  });
  ctx.placeAction({ id: "lesson-guide-top-bar", actionId: "lesson-guide", location: "top-bar", sessions: ["teaching", "practice"] });

  // Settings: API address and whether lessons get the Bluelearn tools.
  ctx.registerSettings((container, signal) => {
    const status = el("p", { className: "lh-bl-muted", text: "Loading…" });
    const rowsHost = el("div");
    container.append(el("div", { className: "lh-bl-settings" }, rowsHost, status));
    shell.refreshState().then((state) => {
      if (signal.aborted) return;
      status.textContent = shell.startSession
        ? "Learn opens a new lesson directly."
        : "This LearnHarness version cannot start a lesson from a plugin, so Learn copies an opening message for you to paste on the home page.";
      let settings = state.settings;
      const rows = () => ({
        rows: [
          {
            key: "agentTools",
            type: "toggle" as const,
            label: "Teach from Bluelearn guides",
            description:
              "Give lessons and practice sessions tools to read Bluelearn guides, search the library and mark guides learned. Turn off to keep Bluelearn out of your sessions entirely.",
            value: settings.agentTools,
            onChange: async (agentTools: boolean) => {
              settings = (await shell.update("saveSettings", { agentTools })).settings;
              handle.update(rows());
            },
          },
          {
            key: "apiBase",
            type: "text" as const,
            label: "Bluelearn API address",
            description: `Where guides come from. Default: ${DEFAULT_API}. Changing it clears the saved copies.`,
            value: settings.apiBase,
            validate: (value: string) => (/^https:\/\/\S+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/.test(value.trim()) ? undefined : "Use an https:// address."),
            onChange: async (apiBase: string) => {
              settings = (await shell.update("saveSettings", { apiBase })).settings;
              await shell.loadCatalog(true).catch(() => {});
              handle.update(rows());
            },
          },
        ],
      });
      const handle = ctx.ui.mountSettingsRows(rowsHost, rows(), { signal });
    }, (error) => {
      if (!signal.aborted) status.textContent = `Could not load settings: ${errorText(error)}`;
    });
  });
}
