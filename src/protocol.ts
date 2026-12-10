/** Shapes exchanged between the frontend and the backend through ctx.call. */
import type { Catalog, Course, CourseKind, Guide } from "./bluelearn.ts";
import type { Progress, Settings } from "./store.ts";

export interface Loaded<T> {
  value: T;
  fetchedAt: string;
  /** True when Bluelearn could not be reached and this is an older cached copy. */
  stale: boolean;
  /** Why the refresh failed, when stale. */
  error?: string;
}

export interface SessionInfo {
  title: string;
  kind: "teaching" | "practice";
  updatedAt: string;
}

export interface State {
  settings: Settings;
  progress: Progress;
  /** Saved LearnHarness sessions linked to a guide, by session ID; deleted ones are absent. */
  sessions: Record<string, SessionInfo>;
}

export type CatalogResult = Loaded<Catalog>;
export type GuideResult = Loaded<Guide>;
export type CourseResult = Loaded<Course>;
export interface CourseRequest {
  kind: CourseKind;
  slug: string;
  refresh?: boolean;
}

/** Backend → frontend notification topics. */
export const PROGRESS_TOPIC = "progress";
