import assert from "node:assert/strict";
import test from "node:test";

import { applyPlan, buildPlan, fetchLinearIssues, markdownToHtml, planeClient } from "../scripts/linear-to-plane.mjs";

const issue = (n, extra = {}) => ({
  id: `lin-${n}`, identifier: `SOF-${n}`, number: n, title: `Item ${n}`, description: "", priority: 2, estimate: null,
  dueDate: null, createdAt: "2026-11-20T10:00:00Z", state: { name: "Todo", type: "unstarted", color: "#aaa" },
  parent: null, cycle: null, project: null, labels: { nodes: [] }, relations: { nodes: [] },
  comments: { pageInfo: { hasNextPage: false }, nodes: [] }, attachments: { nodes: [] }, ...extra,
});

const LINEAR = [
  issue(2, {
    estimate: 3, parent: { id: "lin-1" }, labels: { nodes: [{ name: "bug", color: "#f00" }] },
    relations: { nodes: [{ type: "blocks", relatedIssue: { id: "lin-3" } }, { type: "similar", relatedIssue: { id: "lin-1" } }] },
    comments: { pageInfo: { hasNextPage: false }, nodes: [{ id: "c1", body: "looks *good*", createdAt: "2026-11-21T00:00:00Z", user: { name: "Ada" } }] },
    attachments: { nodes: [{ title: "PR #26", url: "https://github.com/x/y/pull/26" }] },
    cycle: { id: "cy1", number: 1, name: null, startsAt: "2026-11-17T00:00:00Z", endsAt: "2026-12-01T00:00:00Z" },
    project: { id: "pr1", name: "Packaging" },
  }),
  issue(1, { estimate: 5, state: { name: "Shipped", type: "completed", color: "#0f0" } }),
  issue(3, { estimate: 3, priority: 1, state: { name: "Triage", type: "triage" } }),
];

// In-memory stand-in for the Plane Community Edition API routes the importer uses.
function fakePlane() {
  const db = { states: [{ id: "st-todo", name: "Todo", group: "unstarted" }], labels: [], estimate: null, points: [], cycles: [], modules: [],
    items: [], relations: [], comments: [], links: [], cycleIssues: [], moduleIssues: [], projectPatch: null };
  let seq = 0;
  const uid = (p) => `${p}-${++seq}`;
  const json = (status, data) => ({ ok: status < 400, status, headers: new Headers(), text: async () => JSON.stringify(data) });
  const fetchImpl = async (url, { method, body }) => {
    const path = new URL(url).pathname.replace(/^.*\/projects\/proj/, "");
    const b = body ? JSON.parse(body) : null;
    let m;
    const collection = (name) => (method === "GET" ? json(200, { results: db[name], next_page_results: false }) : null);
    if ((m = path.match(/^\/(states|labels|cycles|modules)\/$/))) {
      if (method === "GET") return collection(m[1]);
      const dup = b.external_id && db[m[1]].find((x) => x.external_id === b.external_id);
      if (dup) return json(409, { error: "exists", id: dup.id });
      const row = { id: uid(m[1]), ...b };
      db[m[1]].push(row);
      return json(201, row);
    }
    if (path === "/estimates/") {
      if (method === "GET") return db.estimate ? json(200, db.estimate) : json(404, { error: "Estimate not found" });
      db.estimate = { id: "est-1", ...b };
      return json(201, db.estimate);
    }
    if (path === "/" && method === "PATCH") { db.projectPatch = b; return json(200, {}); }
    if (path === "/estimates/est-1/estimate-points/") {
      if (method === "GET") return json(200, db.points);
      const rows = b.map((p) => ({ id: uid("pt"), ...p }));
      db.points.push(...rows);
      return json(201, rows);
    }
    if (path === "/work-items/" && method === "POST") {
      const dup = db.items.find((x) => x.external_id === b.external_id);
      if (dup) return json(409, { error: "exists", id: dup.id });
      const row = { id: uid("wi"), sequence_id: db.items.length + 1, ...b };
      db.items.push(row);
      return json(201, row);
    }
    if ((m = path.match(/^\/work-items\/([^/]+)\/$/)) && method === "PATCH") {
      Object.assign(db.items.find((x) => x.id === m[1]), b);
      return json(200, {});
    }
    if ((m = path.match(/^\/work-items\/([^/]+)\/relations\/$/))) {
      for (const to of b.issues) {
        if (!db.relations.some((r) => r.from === m[1] && r.to === to && r.type === b.relation_type)) db.relations.push({ from: m[1], to, type: b.relation_type });
      }
      return json(201, {});
    }
    if ((m = path.match(/^\/work-items\/([^/]+)\/(comments|links)\/$/))) {
      const rows = db[m[2]].filter((x) => x.item === m[1]);
      if (method === "GET") return json(200, { results: rows, next_page_results: false });
      db[m[2]].push({ item: m[1], ...b });
      return json(201, {});
    }
    if ((m = path.match(/^\/(cycles|modules)\/([^/]+)\/(cycle|module)-issues\/$/))) {
      const key = m[1] === "cycles" ? "cycleIssues" : "moduleIssues";
      for (const i of b.issues) if (!db[key].some((x) => x.group === m[2] && x.item === i)) db[key].push({ group: m[2], item: i });
      return json(201, {});
    }
    throw new Error(`fake Plane: unhandled ${method} ${path}`);
  };
  return { db, plane: planeClient({ baseUrl: "http://plane.test", apiKey: "k", workspace: "ws", project: "proj", fetchImpl, sleep: async () => {} }) };
}

test("markdownToHtml: escapes HTML and renders the common blocks", () => {
  assert.equal(
    markdownToHtml("# Title\n\nSome **bold** `x<y` [link](https://a.b)\n\n- one\n- [x] two\n\n```\n<b>\n```"),
    '<h1>Title</h1><p>Some <strong>bold</strong> <code>x&lt;y</code> <a href="https://a.b">link</a></p><ul><li>one</li><li>two</li></ul><pre><code>&lt;b&gt;</code></pre>'
  );
  assert.equal(markdownToHtml("<script>alert(1)</script>"), "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
});

test("buildPlan: maps states, priorities, estimates and relations; drops 'similar'", () => {
  const plan = buildPlan(LINEAR);
  assert.deepEqual(plan.items.map((i) => i.identifier), ["SOF-1", "SOF-2", "SOF-3"]);
  assert.deepEqual(plan.estimates, ["3", "5"]);
  assert.deepEqual(plan.states.map((s) => s.group), ["completed", "unstarted", "backlog"]);
  const two = plan.items[1];
  assert.equal(two.body.priority, "high");
  assert.equal(plan.items[2].body.priority, "urgent");
  assert.deepEqual(two.relations, [{ type: "blocking", to: "lin-3" }]);
  assert.equal(two.parent, "lin-1");
  assert.match(two.body.description_html, /Imported from Linear SOF-2, created 2026-11-20/);
  assert.match(two.comments[0].html, /<strong>Ada<\/strong> \(Linear, 2026-11-21\)/);
});

test("applyPlan: imports everything, and a second run creates no duplicates", async () => {
  const { db, plane } = fakePlane();
  const plan = buildPlan(LINEAR);
  const map = await applyPlan(plan, plane);
  const snapshot = () => JSON.stringify(db);

  assert.equal(db.items.length, 3);
  assert.deepEqual(db.points.map((p) => p.value).sort(), ["3", "5"]);
  assert.equal(db.projectPatch.estimate, "est-1");
  const id = (lin) => map[lin].plane_id;
  const two = db.items.find((i) => i.id === id("lin-2"));
  assert.equal(two.parent, id("lin-1"));
  assert.equal(two.estimate_point, db.points.find((p) => p.value === "3").id);
  assert.equal(two.labels.length, 1);
  assert.equal(db.items.find((i) => i.id === id("lin-3")).state, db.states.find((s) => s.name === "Triage").id);
  assert.deepEqual(db.relations, [{ from: id("lin-2"), to: id("lin-3"), type: "blocking" }]);
  assert.equal(db.comments.length, 1);
  assert.equal(db.links.length, 1);
  assert.deepEqual(db.cycleIssues.map((x) => x.item), [id("lin-2")]);
  assert.deepEqual(db.moduleIssues.map((x) => x.item), [id("lin-2")]);

  const before = snapshot();
  const again = await applyPlan(plan, plane);
  assert.equal(snapshot(), before);
  assert.ok(Object.values(again).every((m) => m.created === false));
});

test("fetchLinearIssues: skips issues in Linear's trash", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ data: { issues: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [issue(1, { trashed: true }), issue(5, { trashed: false })],
  } } }), { status: 200, headers: { "content-type": "application/json" } });
  const issues = await fetchLinearIssues({ apiKey: "k", team: "SOF", fetchImpl });
  assert.deepEqual(issues.map((i) => i.identifier), ["SOF-5"]);
});
