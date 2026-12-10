import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bodySegments,
  guideForModel,
  normalizeMarkdown,
  openingMessage,
  searchGuides,
  toGuide,
  toGuideItem,
  toObjectiveCourse,
  toPathCourse,
} from "../src/bluelearn.ts";
import { guideJson, objectiveJson, walkthroughJson } from "./fixtures.ts";

test("guide list items are read defensively", () => {
  const item = toGuideItem({ ...guideJson("ip-addresses"), duration_minutes: 2.4, knowledge_type: "weird", tags: [{ slug: "Bad Slug" }, { slug: "networking", name: "Networking" }] });
  assert.equal(item?.minutes, 2);
  assert.equal(item?.knowledgeType, "theoretical");
  assert.deepEqual(item?.tags, [{ slug: "networking", name: "Networking" }]);
  assert.equal(toGuideItem({ slug: "../etc/passwd" }), null);
  assert.equal(toGuideItem(null), null);
});

test("a withheld guide has no body, and deprecated request names are read", () => {
  const guide = toGuide({ ...guideJson("adult"), content_access: "sign_in_required", body: null, requests: undefined, todo_prerequisites: [{ title: "Missing topic", summary: "" }] });
  assert.equal(guide?.body, null);
  assert.deepEqual(guide?.requests, [{ title: "Missing topic", summary: "" }]);
});

test("an objective becomes sections per milestone, each ending at its target", () => {
  const course = toObjectiveCourse(objectiveJson(), (slug) => (slug === "what-is-a-gpu" ? 3 : null))!;
  assert.deepEqual(
    course.sections.map((s) => [s.title, s.steps.map((x) => x.slug)]),
    [
      ["What is a visual novel?", ["what-is-a-visual-novel"]],
      ["Godot scatter", ["what-is-a-gpu", "what-is-godot", "godot-scatter"]],
      ["p5 intro", ["what-is-a-gpu", "p5-intro"]],
      ["Also in this objective", [null]],
    ],
  );
  // A guide listed under two milestones is learned once.
  assert.deepEqual(course.order, ["what-is-a-visual-novel", "what-is-a-gpu", "what-is-godot", "godot-scatter", "p5-intro"]);
  assert.equal(course.sections[1]!.steps[0]!.minutes, 3);
  assert.equal(course.sections[1]!.steps[2]!.target, true);
  assert.equal(course.sections[3]!.steps[0]!.title, "Requested guide");
});

test("a walkthrough becomes a path in topological order that ends at the guide", () => {
  const course = toPathCourse(walkthroughJson(), "ip-addresses")!;
  assert.deepEqual(course.order, ["what-is-networking", "what-is-a-network", "packets", "ip-addresses"]);
  assert.equal(course.kind, "path");
  assert.equal(course.minutes, 1 + 2 + 3 + 2);
  assert.match(course.summary, /3 guides it builds on/);
  assert.equal(toPathCourse(walkthroughJson(), "not-in-it"), null);
});

test("a cyclic walkthrough still yields every guide, by level", () => {
  const w = walkthroughJson();
  w.edges.push({ from_id: "n4", to_id: "n1" });
  const course = toPathCourse(w, "ip-addresses")!;
  assert.deepEqual(course.order, ["what-is-networking", "what-is-a-network", "packets", "ip-addresses"]);
});

test("callout directives become GitHub alerts, outside code only", () => {
  const md = [":::info", "Scales are named for their first note.", "", "Second line.", ":::", "", "```", ":::tip", "```", ":::danger Careful", "Hot!", ":::"].join("\n");
  assert.equal(
    normalizeMarkdown(md),
    ["> [!NOTE]", "> Scales are named for their first note.", ">", "> Second line.", "", "", "```", ":::tip", "```", "> [!WARNING]", "> **Careful**", "> Hot!", ""].join("\n"),
  );
  assert.equal(normalizeMarkdown("an <u>underlined</u> word"), "an <ins>underlined</ins> word");
});

test("images are split out of the Markdown; code keeps its text", () => {
  const md = [
    "Intro text:  <img height=\"203\" width=\"171\" src=\"https://x.supabase.co/storage/v1/object/public/media/uploads/80dad79a-eaa1-42c4-b084-1a27c9969bc4_Partial-sums.png\" />",
    "",
    "&#x20;<img src='https://example.org/a.png' alt=\"A diagram\">",
    "Next paragraph with ![chart](https://example.org/chart.png \"Title\") inline.",
    "`<img src=\"https://example.org/code.png\">` stays code.",
    "```html",
    "<img src=\"https://example.org/fenced.png\">",
    "```",
    "![tracker](http://insecure.example/x.png) dropped",
  ].join("\n");
  const segments = bodySegments(md);
  assert.deepEqual(segments.map((s) => (s.kind === "image" ? `img:${s.src}` : `md:${s.text}`)), [
    "md:Intro text:",
    "img:https://x.supabase.co/storage/v1/object/public/media/uploads/80dad79a-eaa1-42c4-b084-1a27c9969bc4_Partial-sums.png",
    "img:https://example.org/a.png",
    "md:Next paragraph with",
    "img:https://example.org/chart.png",
    "md:inline.\n`<img src=\"https://example.org/code.png\">` stays code.\n```html\n<img src=\"https://example.org/fenced.png\">\n```\n dropped",
  ]);
  const first = segments[1];
  assert.ok(first?.kind === "image");
  assert.equal(first.alt, "Partial sums");
  assert.equal(first.width, 171);
  assert.equal(first.height, 203);
  assert.equal((segments[2] as { alt: string }).alt, "A diagram");
});

test("the teacher's copy names the guide, credits it and describes images", () => {
  const guide = toGuide({ ...guideJson("ip-addresses"), body: "## IP\n\nText ![net](https://example.org/n.png)\n\n:::tip\nRemember it.\n:::" })!;
  const text = guideForModel(guide, { title: "Networking", position: 2, total: 5 });
  assert.match(text, /^# IP Addresses/);
  assert.match(text, /\[bluelearn:ip-addresses\] by Rein/);
  assert.match(text, /CC BY-SA 4\.0/);
  assert.match(text, /guide 2 of 5/);
  assert.match(text, /- What is a Network\? \[bluelearn:what-is-a-network\]/);
  assert.match(text, /\[Image: net — the learner can see it/);
  assert.match(text, /> \[!TIP\]\n> Remember it\./);
});

test("opening messages carry the guide tag and course position", () => {
  const msg = openingMessage({ slug: "ip-addresses", title: "IP Addresses", summary: "What an IP address is." }, "teaching", { title: "Networking", position: 2, total: 5 });
  assert.match(msg, /“IP Addresses” \[bluelearn:ip-addresses\]/);
  assert.match(msg, /guide 2 of 5 in the course “Networking”/);
  assert.match(msg, /What it covers: What an IP address is\./);
  assert.match(openingMessage({ slug: "a", title: "A", summary: "" }, "practice"), /practise/);
});

test("search needs every word and ranks title matches first", () => {
  const guides = [
    toGuideItem({ ...guideJson("ip-addresses"), title: "IP Addresses", summary: "network numbers" })!,
    toGuideItem({ ...guideJson("packets"), title: "Packets", summary: "how IP addresses route packets", tags: [] })!,
    toGuideItem({ ...guideJson("music"), title: "Musical notes", summary: "", tags: [{ slug: "music", name: "Music" }] })!,
  ];
  assert.deepEqual(searchGuides(guides, "ip").map((g) => g.slug), ["ip-addresses", "packets"]);
  assert.deepEqual(searchGuides(guides, "ip music").map((g) => g.slug), []);
  assert.deepEqual(searchGuides(guides, "MUSIC").map((g) => g.slug), ["music"]);
  assert.deepEqual(searchGuides(guides, "  "), []);
});
