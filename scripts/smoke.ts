/**
 * Live check against Bluelearn's real API (network; not part of `npm test`):
 *   npm run smoke [-- <guide-slug> ...]
 * Reads the catalog, every objective, one prerequisite path and a few guides, and
 * runs them through the same parsing the plugin uses. About 10 requests.
 */
import { BluelearnApi } from "../src/api.ts";
import { bodySegments, guideForModel } from "../src/bluelearn.ts";

const api = new BluelearnApi(process.env.BLUELEARN_API ?? undefined);
const catalog = await api.catalog();
console.log(`catalog: ${catalog.guides.length} guides, ${catalog.subjects.length} subjects, ${catalog.objectives.length} objectives`);
const minutes = new Map(catalog.guides.map((g) => [g.slug, g.minutes]));
for (const o of catalog.objectives) {
  const course = await api.objective(o.slug, (s) => minutes.get(s) ?? null);
  console.log(`objective ${o.slug}: ${course.sections.length} parts, ${course.order.length} guides`);
  for (const [i, s] of course.sections.entries()) console.log(`  ${i + 1}. ${s.title}: ${s.steps.map((x) => x.slug ?? "(unwritten)").join(" → ")}`);
}
const slugs = process.argv.slice(2).length ? process.argv.slice(2) : ["ip-addresses", "basic-musical-scales", "addition"];
for (const slug of slugs) {
  if (!catalog.guides.some((g) => g.slug === slug)) {
    console.log(`guide ${slug}: not in the catalog, skipped`);
    continue;
  }
  const guide = await api.guide(slug);
  const segments = bodySegments(guide.body ?? "");
  const images = segments.filter((s) => s.kind === "image").length;
  console.log(`guide ${slug}: ${guide.body?.length ?? 0} chars → ${segments.length} blocks (${images} images); model copy ${guideForModel(guide).length} chars`);
}
const path = await api.path(slugs[0]!);
console.log(`path to ${slugs[0]}: ${path.order.join(" → ")}`);
