#!/usr/bin/env node
// One-time import of a Linear team (optionally one Linear project) into a Plane Community Edition project.
// Safe to re-run: work items, comments, cycles and modules carry external ids, and existing ones are skipped.
//
//   LINEAR_API_KEY=... node scripts/linear-to-plane.mjs --linear-team SOF --dry-run
//   LINEAR_API_KEY=... PLANE_API_KEY=... node scripts/linear-to-plane.mjs --linear-team SOF \
//     --plane-url https://plane.example.com --workspace my-ws --project <plane project uuid> --map ./sof-map.json
import fs from "node:fs";
import { parseArgs } from "node:util";
import { assertNodeVersion, isDirectRun } from "../lib/cli-utils.mjs";
import { LINEAR_GRAPHQL_ENDPOINT, runLinearGraphQL } from "../skills/sf-tree/scripts/linear-adapter.mjs";

const SOURCE = "linear";
const PRIORITY = { 0: "none", 1: "urgent", 2: "high", 3: "medium", 4: "low" };
const STATE_GROUP = { triage: "backlog", backlog: "backlog", unstarted: "unstarted", started: "started", completed: "completed", canceled: "cancelled" };
// Linear `similar` relations are machine-suggested, so they are not carried over.
const RELATION = { blocks: "blocking", duplicate: "duplicate", related: "relates_to" };

// ---------- markdown → HTML (Plane stores HTML and sanitizes it server side) ----------

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}

export function markdownToHtml(md = "") {
  const out = [];
  let list = null; // "ul" | "ol"
  let para = [];
  const flushPara = () => para.length && (out.push(`<p>${para.map(inline).join("<br>")}</p>`), (para = []));
  const closeList = () => list && (out.push(`</${list}>`), (list = null));
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      flushPara(); closeList();
      const code = [];
      while (++i < lines.length && !lines[i].startsWith("```")) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const ul = line.match(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) { flushPara(); closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else if (!line.trim()) { flushPara(); closeList(); }
    else { closeList(); para.push(line); }
  }
  flushPara(); closeList();
  return out.join("");
}

// ---------- Linear ----------

const ISSUES_QUERY = `
  query ImportIssues($filter: IssueFilter, $after: String) {
    issues(filter: $filter, first: 25, after: $after, includeArchived: true) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id identifier number title description priority estimate dueDate createdAt trashed
        state { name type color }
        parent { id }
        cycle { id number name startsAt endsAt }
        project { id name }
        labels(first: 25) { nodes { name color } }
        relations(first: 50) { nodes { type relatedIssue { id } } }
        comments(first: 100) { pageInfo { hasNextPage } nodes { id body createdAt user { name } } }
        attachments(first: 25) { nodes { title url } }
      }
    }
  }`;

export async function fetchLinearIssues({ apiKey, team, project, fetchImpl = fetch }) {
  const filter = { team: { key: { eq: team } } };
  if (project) filter.project = { name: { eqIgnoreCase: project } };
  const issues = [];
  let after = null;
  do {
    const data = await runLinearGraphQL({
      query: ISSUES_QUERY, variables: { filter, after }, apiKey, endpoint: LINEAR_GRAPHQL_ENDPOINT, fetchImpl,
    });
    // includeArchived also returns deleted issues still in Linear's trash (30 days); skip them.
    issues.push(...data.issues.nodes.filter((i) => !i.trashed));
    after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
  } while (after);
  return issues;
}

// ---------- plan: pure mapping from Linear issues to what Plane needs ----------

export function buildPlan(issues) {
  const warnings = [];
  const sorted = [...issues].sort((a, b) => a.number - b.number);
  const ids = new Set(sorted.map((i) => i.id));
  const uniq = (arr, key) => [...new Map(arr.map((x) => [key(x), x])).values()];

  const states = uniq(sorted.map((i) => i.state).filter(Boolean), (s) => s.name)
    .map((s) => ({ name: s.name, color: s.color, group: STATE_GROUP[s.type] || "backlog" }));
  const labels = uniq(sorted.flatMap((i) => i.labels?.nodes || []), (l) => l.name);
  const estimates = [...new Set(sorted.map((i) => i.estimate).filter((e) => e != null))].sort((a, b) => a - b).map(String);
  const cycles = uniq(sorted.map((i) => i.cycle).filter(Boolean), (c) => c.id).map((c) => ({
    externalId: c.id, name: c.name || `Cycle ${c.number}`, start: c.startsAt?.slice(0, 10), end: c.endsAt?.slice(0, 10),
  }));
  const modules = uniq(sorted.map((i) => i.project).filter(Boolean), (p) => p.id).map((p) => ({ externalId: p.id, name: p.name }));

  const items = sorted.map((i) => {
    if (i.comments?.pageInfo?.hasNextPage) warnings.push(`${i.identifier}: more than 100 comments; only the first 100 are imported`);
    if (/uploads\.linear\.app/.test(i.description || "")) warnings.push(`${i.identifier}: description embeds files hosted by Linear; they stop loading once Linear access ends`);
    const footer = `\n\n---\nImported from Linear ${i.identifier}, created ${i.createdAt.slice(0, 10)}.`;
    return {
      externalId: i.id,
      identifier: i.identifier,
      body: {
        name: i.title,
        description_html: markdownToHtml((i.description || "") + footer),
        priority: PRIORITY[i.priority] || "none",
        target_date: i.dueDate || null,
        external_source: SOURCE,
        external_id: i.id,
      },
      state: i.state?.name,
      labels: (i.labels?.nodes || []).map((l) => l.name),
      estimate: i.estimate == null ? null : String(i.estimate),
      parent: i.parent && ids.has(i.parent.id) ? i.parent.id : null,
      cycle: i.cycle?.id || null,
      module: i.project?.id || null,
      relations: (i.relations?.nodes || [])
        .filter((r) => RELATION[r.type] && ids.has(r.relatedIssue.id))
        .map((r) => ({ type: RELATION[r.type], to: r.relatedIssue.id })),
      comments: (i.comments?.nodes || []).map((c) => ({
        externalId: c.id,
        html: markdownToHtml(`**${c.user?.name || "Unknown"}** (Linear, ${c.createdAt.slice(0, 10)}):\n\n${c.body}`),
      })),
      links: (i.attachments?.nodes || []).filter((a) => /^https?:/.test(a.url)).map((a) => ({ url: a.url, title: a.title || a.url })),
    };
  });
  return { states, labels, estimates, cycles, modules, items, warnings };
}

// ---------- Plane ----------

export function planeClient({ baseUrl, apiKey, workspace, project, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const root = `${baseUrl.replace(/\/$/, "")}/api/v1/workspaces/${workspace}/projects/${project}`;
  async function call(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const resp = await fetchImpl(`${root}${path}`, {
        method,
        headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // Plane rate-limits API keys (60/min by default); wait for the reset rather than failing the import.
      if ((resp.status === 429 || resp.status >= 502) && attempt < 8) {
        const reset = Number(resp.headers.get("x-ratelimit-reset"));
        const retryAfter = Number(resp.headers.get("retry-after"));
        await sleep(retryAfter > 0 ? retryAfter * 1000 : reset > 0 ? Math.max(1000, reset * 1000 - Date.now()) : 2000 * 2 ** attempt);
        continue;
      }
      const text = await resp.text();
      const data = text ? JSON.parse(text) : null;
      if (resp.status === 409 || resp.status === 404) return { status: resp.status, data };
      if (!resp.ok) throw new Error(`Plane ${method} ${path} → HTTP ${resp.status}: ${text.slice(0, 300)}`);
      return { status: resp.status, data };
    }
  }
  async function list(path) {
    const out = [];
    let cursor = "";
    for (;;) {
      const sep = path.includes("?") ? "&" : "?";
      const { data } = await call("GET", `${path}${sep}per_page=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (Array.isArray(data)) return data;
      out.push(...(data?.results || []));
      if (!data?.next_page_results || !data.next_cursor) return out;
      cursor = data.next_cursor;
    }
  }
  return { call, list, project };
}

// A 409 means it already exists; Plane returns its id in the error body.
function createdId({ status, data }, what) {
  if (data?.id) return data.id;
  throw new Error(`Plane POST ${what} returned HTTP ${status} without an id: ${JSON.stringify(data)}`);
}

async function ensureByName(plane, path, wanted, toBody) {
  const existing = new Map((await plane.list(path)).map((x) => [x.name.toLowerCase(), x.id]));
  for (const w of wanted) {
    if (existing.has(w.name.toLowerCase())) continue;
    existing.set(w.name.toLowerCase(), createdId(await plane.call("POST", path, toBody(w)), `${path} "${w.name}"`));
  }
  return existing;
}

async function ensureByExternalId(plane, path, wanted, toBody) {
  const existing = new Map((await plane.list(path)).filter((x) => x.external_source === SOURCE).map((x) => [x.external_id, x.id]));
  for (const w of wanted) {
    if (existing.has(w.externalId)) continue;
    const res = await plane.call("POST", path, { ...toBody(w), external_source: SOURCE, external_id: w.externalId });
    existing.set(w.externalId, createdId(res, `${path} "${w.name}"`));
  }
  return existing;
}

async function ensureEstimatePoints(plane, values) {
  if (!values.length) return new Map();
  let { status, data: estimate } = await plane.call("GET", "/estimates/");
  if (status === 404) {
    ({ data: estimate } = await plane.call("POST", "/estimates/", { name: "Fibonacci", type: "points" }));
    await plane.call("PATCH", "/", { estimate: estimate.id });
  }
  if (estimate.type !== "points") throw new Error(`Plane project already uses a "${estimate.type}" estimate; switch it to points or remove it first`);
  const pointsPath = `/estimates/${estimate.id}/estimate-points/`;
  const points = await plane.list(pointsPath);
  const byValue = new Map(points.map((p) => [String(Number(p.value)), p.id]));
  const missing = values.filter((v) => !byValue.has(v));
  if (missing.length) {
    const nextKey = Math.max(0, ...points.map((p) => p.key)) + 1;
    const { data } = await plane.call("POST", pointsPath, missing.map((value, i) => ({ key: nextKey + i, value })));
    for (const p of data) byValue.set(String(Number(p.value)), p.id);
  }
  return byValue;
}

export async function applyPlan(plan, plane, log = () => {}) {
  const states = await ensureByName(plane, "/states/", plan.states, (s) => ({ name: s.name, color: s.color || "#858585", group: s.group }));
  const labels = await ensureByName(plane, "/labels/", plan.labels, (l) => ({ name: l.name, color: l.color || "#858585" }));
  const points = await ensureEstimatePoints(plane, plan.estimates);
  const cycles = await ensureByExternalId(plane, "/cycles/", plan.cycles, (c) => ({ name: c.name, start_date: c.start, end_date: c.end, project_id: plane.project }));
  const modules = await ensureByExternalId(plane, "/modules/", plan.modules, (m) => ({ name: m.name }));

  const map = {};
  for (const item of plan.items) {
    const body = {
      ...item.body,
      state: states.get(item.state?.toLowerCase()) || undefined,
      labels: item.labels.map((n) => labels.get(n.toLowerCase())),
      estimate_point: item.estimate ? points.get(String(Number(item.estimate))) : undefined,
    };
    const res = await plane.call("POST", "/work-items/", body);
    const { status, data } = res;
    map[item.externalId] = { linear: item.identifier, plane_id: createdId(res, item.identifier), plane_sequence: data.sequence_id ?? null, created: status !== 409 };
    log(`${status === 409 ? "exists " : "created"} ${item.identifier}`);
  }
  const planeId = (linearId) => map[linearId]?.plane_id;

  const byCycle = new Map();
  const byModule = new Map();
  for (const item of plan.items) {
    const id = planeId(item.externalId);
    if (item.parent) await plane.call("PATCH", `/work-items/${id}/`, { parent: planeId(item.parent) });
    if (item.cycle) byCycle.set(item.cycle, [...(byCycle.get(item.cycle) || []), id]);
    if (item.module) byModule.set(item.module, [...(byModule.get(item.module) || []), id]);
    for (const type of new Set(item.relations.map((r) => r.type))) {
      const issues = item.relations.filter((r) => r.type === type).map((r) => planeId(r.to));
      await plane.call("POST", `/work-items/${id}/relations/`, { relation_type: type, issues }); // Plane ignores duplicates
    }
    if (item.comments.length) {
      const have = new Set((await plane.list(`/work-items/${id}/comments/`)).map((c) => c.external_id));
      for (const c of item.comments.filter((c) => !have.has(c.externalId))) {
        await plane.call("POST", `/work-items/${id}/comments/`, { comment_html: c.html, external_source: SOURCE, external_id: c.externalId });
      }
    }
    if (item.links.length) {
      const have = new Set((await plane.list(`/work-items/${id}/links/`)).map((l) => l.url));
      for (const l of item.links.filter((l) => !have.has(l.url))) await plane.call("POST", `/work-items/${id}/links/`, l);
    }
  }
  for (const [cycle, issues] of byCycle) await plane.call("POST", `/cycles/${cycles.get(cycle)}/cycle-issues/`, { issues });
  for (const [mod, issues] of byModule) await plane.call("POST", `/modules/${modules.get(mod)}/module-issues/`, { issues });
  return map;
}

// ---------- CLI ----------

function summarize(plan) {
  const n = (f) => plan.items.reduce((s, i) => s + f(i), 0);
  return [
    `work items: ${plan.items.length}`,
    `states: ${plan.states.map((s) => `${s.name}→${s.group}`).join(", ") || "none"}`,
    `labels: ${plan.labels.length}, estimate values: ${plan.estimates.join(", ") || "none"}`,
    `cycles: ${plan.cycles.length}, modules (Linear projects): ${plan.modules.length}`,
    `sub-items: ${n((i) => (i.parent ? 1 : 0))}, relations: ${n((i) => i.relations.length)}, comments: ${n((i) => i.comments.length)}, links: ${n((i) => i.links.length)}`,
    ...plan.warnings.map((w) => `warning: ${w}`),
  ].join("\n");
}

async function main() {
  assertNodeVersion(22);
  const { values: a } = parseArgs({
    options: {
      "linear-team": { type: "string" }, "linear-project": { type: "string" },
      "plane-url": { type: "string" }, workspace: { type: "string" }, project: { type: "string" },
      map: { type: "string", default: "linear-plane-map.json" }, "dry-run": { type: "boolean" },
    },
  });
  if (!a["linear-team"] || !process.env.LINEAR_API_KEY) throw new Error("need --linear-team and LINEAR_API_KEY");
  const issues = await fetchLinearIssues({ apiKey: process.env.LINEAR_API_KEY, team: a["linear-team"], project: a["linear-project"] });
  const plan = buildPlan(issues);
  console.log(summarize(plan));
  if (a["dry-run"]) return;
  if (!a["plane-url"] || !a.workspace || !a.project || !process.env.PLANE_API_KEY) {
    throw new Error("need --plane-url, --workspace, --project and PLANE_API_KEY (or pass --dry-run)");
  }
  const plane = planeClient({ baseUrl: a["plane-url"], apiKey: process.env.PLANE_API_KEY, workspace: a.workspace, project: a.project });
  const map = await applyPlan(plan, plane, console.log);
  fs.writeFileSync(a.map, JSON.stringify(map, null, 2));
  console.log(`done; Linear → Plane id map written to ${a.map}`);
}

if (isDirectRun(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
