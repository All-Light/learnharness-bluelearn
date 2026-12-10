/** Synthetic API responses in the shapes api.bluelearn.org returns (checked
 * against the live API, 2026-12-09). Bodies are made up for the tests. */

export function guideJson(slug: string): Record<string, unknown> {
  return {
    slug,
    variant_id: "f8ae4c8e-c8ed-4d49-ab8e-d1e07d8fea10",
    variant_slug: slug,
    id: `id-${slug}`,
    title: slug === "ip-addresses" ? "IP Addresses" : slug,
    author: "Rein",
    knowledge_type: "theoretical",
    summary: "The article explains what an IP address is.",
    body: "## Heading\n\nSome text.",
    content_access: "allowed",
    duration_minutes: 2,
    created_at: "2026-09-09T12:40:50.52289+00:00",
    status: "published",
    tags: [{ slug: "computer-networking", name: "Computer Networking" }],
    prerequisites: [{ slug: "what-is-a-network", title: "What is a Network?" }],
    requests: [],
    follow_ups: [{ slug: "nat", title: "How NAT works" }],
    todo_prerequisites: [],
    is_official: false,
    disclaimers: [],
  };
}

const node = (id: string, slug: string | null, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  guide_base_id: `base-${id}`,
  guide_id: `guide-${id}`,
  slug,
  title,
  summary: null,
  request_id: null,
  is_target: false,
  is_included: true,
  is_featured: false,
  target_position: null,
  note: null,
  ...extra,
});

export function objectiveJson() {
  return {
    objective: {
      id: "2b0f1955",
      slug: "become-a-game-dev",
      status: "published",
      title: "Become a game developer",
      summary: "Basics for indie game developers.",
      curator: "SebastianRey",
      guides_total: 5,
      duration_minutes: 18,
      tags: [{ slug: "game-development", name: "Game Development" }],
    },
    snapshot: {
      nodes: [
        node("gpu", "what-is-a-gpu", "What is a GPU?"),
        node("godot", "what-is-godot", "What is Godot?"),
        node("scatter", "godot-scatter", "Godot scatter", { is_target: true, target_position: 2, is_featured: true }),
        node("vn", "what-is-a-visual-novel", "What is a visual novel?", { is_target: true, target_position: 0 }),
        node("p5", "p5-intro", "p5 intro", { is_target: true, target_position: 3 }),
        node("req", null, "Requested guide", { request_id: "r1" }),
        node("excluded", "not-included", "Excluded", { is_included: false }),
      ],
      orders: [
        { target_node_id: "scatter", node_id: "godot", position: 1 },
        { target_node_id: "scatter", node_id: "gpu", position: 0 },
        { target_node_id: "p5", node_id: "gpu", position: 0 },
        { target_node_id: "p5", node_id: "excluded", position: 1 },
      ],
      projected_edges: [],
      raw_edges: [],
      drawn_edges: [],
    },
  };
}

export function walkthroughJson() {
  const n = (id: string, slug: string, level: number, minutes: number) => ({
    id,
    slug,
    title: slug,
    summary: "",
    level,
    duration_minutes: minutes,
    tags: [],
  });
  return {
    nodes: [
      n("n4", "ip-addresses", 4, 2),
      n("n2", "what-is-a-network", 2, 2),
      n("n1", "what-is-networking", 1, 1),
      n("n3", "packets", 3, 3),
    ],
    edges: [
      { from_id: "n1", to_id: "n2" },
      { from_id: "n2", to_id: "n3" },
      { from_id: "n1", to_id: "n3" },
      { from_id: "n3", to_id: "n4" },
      { from_id: "n1", to_id: "n4" },
      { from_id: "n2", to_id: "n4" },
    ],
  };
}

/** A fake fetch serving canned JSON by path (query string included). */
export function fakeFetch(routes: Record<string, unknown>, log: string[] = []) {
  return async (url: string): Promise<Response> => {
    const { pathname, search } = new URL(url);
    log.push(pathname + search);
    const key = pathname + search in routes ? pathname + search : pathname;
    if (!(key in routes)) return new Response(JSON.stringify({ error: "Guide not found" }), { status: 404 });
    const value = routes[key];
    if (value instanceof Response) return value;
    if (value instanceof Error) throw value;
    return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  };
}
