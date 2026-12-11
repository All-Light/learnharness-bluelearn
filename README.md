# Bluelearn for LearnHarness

Browse [Bluelearn](https://bluelearn.org)'s open library of guides and courses inside
LearnHarness, read them with their images and math, and learn any guide or course in a
LearnHarness lesson that teaches from the guide itself. Progress is tracked per guide.

This is an unofficial plugin. It is not made or endorsed by Bluelearn.

![The Bluelearn page: Bluelearn's curated courses, each with your progress](docs/screenshots/library.png)

## What it does

- **Catalog.** A **Bluelearn** page in the sidebar with four tabs:
  - **Courses**: Bluelearn's curated *objectives*, each with your progress.
  - **Subjects**: every subject that has published guides.
  - **All guides**: filterable by kind (theoretical or practical) and sortable.
  - **My learning**: courses you started, guides in progress and guides learned.

  One search box covers guides, courses and subjects.
- **Courses in order.** An objective is shown in parts, one per milestone, in the order
  its curator set. Any guide is also a course: **Learn the path** lists the guide together
  with everything it builds on, in learning order, using Bluelearn's prerequisite graph.
- **Reader.** Guides render with the app's own Markdown, math and callouts. Images, which
  the app's Markdown blocks, are shown by the plugin. Each guide lists what it builds on
  and where to go next, and credits its author under CC BY-SA 4.0.
- **Learn in a lesson.** **Learn** opens a lesson whose first message names the guide
  (`[bluelearn:<slug>]`). The plugin gives LearnHarness's agents tools and short instructions:
  - The **prober** reads the guide, then probes its prerequisites.
  - The **teacher** teaches from the guide and its order, and records the guide as
    **learned** once you have shown you understand it.
  - **Practise** does the same for a practice session, with problems based on the guide.
- **During a lesson.** The **Bluelearn guide** button in the lesson's top bar opens the
  guide over the lesson, images included.

### Screenshots

The progress shown is example data.

**A course in order.** A curated course in its parts, with the guides you have learned and
the one to continue with.

![A curated Bluelearn course in parts, with learned guides and a Continue button](docs/screenshots/course.png)

**The reader.** A guide with its images, what it builds on, and buttons to learn or practise it.

![A Bluelearn guide in the reader, with what it builds on and its images](docs/screenshots/guide.png)

**Learn the path.** The guide and every guide it builds on, in learning order.

![The learning path to a guide: its prerequisites in learning order](docs/screenshots/path.png)

**My learning.** Courses you started, guides in progress and guides learned.

![The My learning tab with a course, guides in progress and learned guides](docs/screenshots/my-learning.png)

**During a lesson.** The Bluelearn guide button in the top bar opens the guide over the lesson.

![A lesson with its Bluelearn guide open over it](docs/screenshots/lesson.png)

### Starting a lesson

LearnHarness builds that offer `app.startSession` (the plugin-APIs branch) create the
lesson directly. LearnHarness 0.8.0 does not let a plugin start a lesson. There, **Learn**
copies the opening message and opens the home page; paste it into *What do you want to
learn?*. The teacher finds the guide from its tag either way, and the session is then
linked to the guide.

## Where the data comes from

The [bluelearn-org/bluelearn](https://github.com/bluelearn-org/bluelearn) repository holds
the platform's code, not its content: guides live in Bluelearn's database. The plugin reads
them from Bluelearn's public, read-only API (`https://api.bluelearn.org`, no account).
The plugin's backend makes these requests, because that API only allows browser requests
from Bluelearn's own site.

- Saved copies live in the plugin's `data/cache/`. The catalog refreshes after 6 hours,
  guides after 24 hours, or on demand with **Refresh from Bluelearn**. If Bluelearn cannot
  be reached, the last saved copy is shown with a notice.
- Your progress lives in `data/progress.json`, and nothing is sent to Bluelearn.
- Images load straight from Bluelearn's storage (https only, no referrer).
- Guide content is © its authors, licensed
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The reader and the
  teacher's copy keep the attribution.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Teach from Bluelearn guides | on | Adds the Bluelearn tools and instructions to lessons and practice. Off keeps Bluelearn out of your sessions. |
| Bluelearn API address | `https://api.bluelearn.org` | For a self-hosted or local Bluelearn API. Changing it clears saved copies. |

Agent tools: `bluelearn_read_guide`, `bluelearn_find_guides` (prober and teacher),
`bluelearn_course_outline` and `bluelearn_record_progress` (teacher and practice).

## Build and install

Requires Node 22+ and LearnHarness 0.8.0 or later.

```sh
npm ci
npm run sdk -- ../../learnharness   # type SDK from a LearnHarness checkout (or the authoring skill zip)
npm run typecheck && npm test
npm run build                       # writes dist/
npm run install:local -- <LearnHarness data folder>/plugins
```

Then enable **Bluelearn** in Settings → Community plugins and restart LearnHarness.
`npm run smoke` checks the parser against the live Bluelearn API, using about ten requests.

Prebuilt packages are on the [Releases](https://github.com/All-Light/learnharness-bluelearn/releases)
page. Extract the ZIP into your LearnHarness plugins folder; it contains `bluelearn/dist/`.

## Releasing

1. Bump `version` in `manifest.json` and `package.json`, and add a `## <version>`
   section to `CHANGELOG.md`.
2. Commit and push.
3. Run `npm run release -- --publish`.

The script typechecks, tests and builds. It packs `dist/` into
`release/bluelearn-<version>.zip` in the catalog's `<id>/dist/` layout and creates the GitHub
Release `v<version>` on the pushed commit, with that changelog section as notes. It refuses
if the commit isn't pushed, if the files that go into `dist/` differ from it, or if the tag
exists. Files are dated by the commit, so anyone can rebuild a release and compare its
SHA-256. Without `--publish` it only writes the ZIP. The repository has the
`learnharness-plugin` topic for LearnHarness's plugin discovery.

## License

AGPL-3.0-only (see `LICENSE`). Bundled TypeBox: MIT (`dist/licenses/`).
