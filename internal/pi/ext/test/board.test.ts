import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionOf } from "../attention.ts";
import { autoFlag, boardColumns, boardLines, columnOf, diffText, footer, grid, order, phaseLabel, pushWaitText, queueOf, queueState, statusText, title } from "../board.ts";
import { row } from "./fixtures.ts";

const now = Date.parse("2026-01-01T02:00:00Z");

test("the board puts what needs you first, with what to do about it", () => {
	const rows = [
		row({ ticket: "ACM-3", phase: "building", phase_since: "2026-01-01T01:30:00Z", agent: { pane_id: "p", name: "a", harness: "claude", status: "working" } }),
		row({ ticket: "ACM-12", phase: "awaiting_approval" }),
		row({ ticket: "ACM-5", phase: "planning", stale: true }),
		row({ ticket: "ACM-7", phase: "ready_for_human" }),
	];
	const items = [attentionOf(rows[1], false)!];
	const s = { rows, jobs: new Map([["ACM-3", "review"]]), items, now, tick: 1, repo: "app" };
	assert.equal(title(s), "tkt  app  4 tickets  1 needs you");
	const [head, ...lines] = boardLines(s, 200);
	assert.equal(head.text, "TICKET    AGE  PHASE             TIME AGENT    PR     DIFF        NOTES");
	assert.equal(head.tone, "muted");
	assert.match(lines[0].text, /^ACM-12 +2h +awaiting approval +2h +idle/);
	assert.equal(lines[0].tone, "warning");
	assert.match(lines[1].text, /^ACM-3 +2h +building +30m +working .*review \//);
	assert.match(lines[2].text, /stale$/);
	assert.equal(lines[2].tone, "error");
	assert.match(lines[3].text, /^ACM-7 +2h +ready to verify/);
	assert.equal(lines[3].tone, "success");
	assert.equal(lines[5].text, "! ACM-12 plan ready   /show ACM-12, /approve ACM-12");
	assert.ok(boardLines(s, 20).every((l) => l.text.length <= 20));
	assert.match(statusText(s), /Needs the user:\n- ACM-12: the plan is ready/);
});

test("the board names each loop's mode, queued, paused or stalled", () => {
	const auto = { wanted: true, approve_plan: false, running: true, rounds: 0, stop: "", waiting: "", paused: "", why: "" };
	const plan = { ...auto, approve_plan: true };
	const rows = [
		row({ ticket: "ACM-1", phase: "building", auto }),
		row({ ticket: "ACM-2", phase: "queued", agent: null, auto: { ...plan, waiting: "slot" } }),
		row({ ticket: "ACM-3", phase: "needs_you", auto: { ...auto, paused: "needs_you" } }),
		row({ ticket: "ACM-4", phase: "building", agent: { pane_id: "p", name: "a", harness: "claude", status: "idle", background: 2 } }),
		row({ ticket: "ACM-5", phase: "building", auto: plan }),
		row({ ticket: "ACM-6", phase: "building", auto: { ...plan, running: false } }),
	];
	const [, ...lines] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(lines[0].text, / auto$/);
	assert.match(lines[1].text, / auto-plan queued$/);
	assert.equal(lines[1].tone, "muted");
	assert.match(lines[2].text, / auto paused$/);
	assert.match(lines[3].text, /^ACM-4 +2h +building +2h +waiting/);
	assert.match(lines[4].text, / auto-plan$/);
	assert.match(lines[5].text, / auto-plan stalled$/);
});

test("the board marks a yolo loop, paused or not", () => {
	const auto = { wanted: true, approve_plan: true, yolo: true, running: true, rounds: 0, stop: "", waiting: "", paused: "", why: "" };
	const rows = [row({ ticket: "ACM-1", phase: "building", auto }), row({ ticket: "ACM-2", phase: "ready_for_human", auto: { ...auto, paused: "needs_you" } })];
	const [, ...lines] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(lines[0].text, / yolo$/);
	assert.match(lines[1].text, / yolo paused$/);
});

test("autoFlag says nothing without a loop, and a stalled loop resumes in its mode", () => {
	const auto = { wanted: false, approve_plan: true, yolo: true, running: false, rounds: 0, stop: "merged", waiting: "", paused: "", why: "" };
	assert.equal(autoFlag(row({ auto: null })), "");
	assert.equal(autoFlag(row({ auto })), "");
	assert.equal(autoFlag(row({ auto: { ...auto, running: true, waiting: "slot" } })), "yolo queued");
	const stalled = row({ phase: "building", auto: { ...auto, yolo: false, wanted: true, stop: "" } });
	const item = boardLines({ rows: [stalled], jobs: new Map(), items: [attentionOf(stalled, false)!], now, tick: 0, repo: "app" }, 200).at(-1);
	assert.equal(item?.text, "! ACM-12 auto stalled   /auto ACM-12 auto-plan");
});

test("the age counts from tkt start, the time from the phase's start", () => {
	const r = row({ ticket: "ACM-9", phase: "planning", started: "2026-01-01T01:19:00Z", phase_since: "2026-01-01T01:59:11Z" });
	const [, line] = boardLines({ rows: [r], jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(line.text, /^ACM-9 +41m +planning +49s /);
	const [, queued] = boardLines({ rows: [row({ phase: "queued", started: "", agent: null })], jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(queued.text, /^ACM-12 +- +queued/);
});

test("an empty board says how to begin", () => {
	const lines = boardLines({ rows: [], jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 80);
	assert.equal(lines[0].text, 'No tickets yet. Say "start ACM-123".');
});

test("the columns hold each phase once", () => {
	assert.equal(columnOf(row({ phase: "fixing" })), "Review");
	assert.equal(columnOf(row({ phase: "no_agent" })), "Needs you");
	assert.equal(columnOf(row({ phase: "blocked" })), "Blocked");
	assert.equal(columnOf(row({ phase: "something new" })), "Needs you");
	const cols = boardColumns([row({ ticket: "ACM-2", phase: "ci" }), row({ ticket: "ACM-10", phase: "ci" }), row({ ticket: "ACM-1", phase: "merged" })], now);
	assert.deepEqual(order(cols), ["ACM-2", "ACM-10", "ACM-1"]);
	const g = grid(cols, 80, "ACM-10");
	assert.match(g[0], /^Needs you \(0\)/);
	assert.ok(g.some((l) => l.includes(">ACM-10")));
	assert.ok(g.every((l) => l.length <= 80));
});

test("the board's footer names a newer tkt first", () => {
	const s = { rows: [], jobs: new Map<string, string>(), items: [], now, tick: 0, repo: "app" };
	assert.equal(footer(s), "/board  /inbox  /board hide");
	assert.equal(footer({ ...s, update: "v0.4.0" }), "/update to v0.4.0  /board  /inbox  /board hide");
});

test("the board marks a ticket on hold", () => {
	const auto = { wanted: true, approve_plan: false, running: true, rounds: 0, stop: "", waiting: "", paused: "hold", why: "" };
	const rows = [row({ ticket: "ACM-1", phase: "waiting_review", hold: true }), row({ ticket: "ACM-2", phase: "ci", hold: true, auto })];
	const [, ...lines] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(lines[0].text, / hold$/);
	assert.match(lines[1].text, / hold$/);
});

test("the board says whether tkt watch runs, and what it runs", () => {
	const s = { rows: [], jobs: new Map<string, string>(), items: [], now, tick: 0, repo: "app" };
	assert.equal(title(s), "tkt  app  0 tickets");
	assert.equal(title({ ...s, watch: "on" }), "tkt  app  0 tickets  watch on");
	assert.equal(title({ ...s, watch: "off" }), "tkt  app  0 tickets  watch off");
	assert.equal(title({ ...s, watch: "failing" }), "tkt  app  0 tickets  watch failing");
	const working = { pane_id: "p", name: "a", harness: "claude", status: "working" };
	const rows = [
		row({ ticket: "ACM-1", phase: "fixing", stage: "ci", agent: working, watch: { last: "run:ci@abc", paused: "" } }),
		row({ ticket: "ACM-2", phase: "fixing", stage: "address", agent: working, watch: { last: "run:ci@abc", paused: "" } }),
	];
	const [, one, two] = boardLines({ ...s, rows }, 200);
	assert.match(one.text, / watch: ci$/);
	assert.doesNotMatch(two.text, /watch/);
});

test("the board marks each merge order with its place in the merge queue", () => {
	const merge = { head: "abc", steps: [1, 2], at: "2026-01-01T01:00:00Z" };
	const rows = [row({ ticket: "ACM-1", phase: "ci", merge: { ...merge, place: 2, after: "ACM-2" } }), row({ ticket: "ACM-2", phase: "merging", merge: { ...merge, place: 1 } })];
	const [, one, two] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(one.text, / merge queue 2$/);
	assert.match(two.text, / merging .* merge queue 1$/);
	assert.equal(columnOf(row({ phase: "merging" })), "Ready");
});

test("the board lists the merge queue under the tickets, front first, with where the front stands", () => {
	const merge = { head: "abc", steps: [1], at: "2026-01-01T01:00:00Z" };
	const pr = (n: number) => ({ number: n, state: "OPEN", head: "abc" });
	const rows = [
		row({ ticket: "ACM-3", phase: "merging", pr: pr(3), title: "Fix the footer", merge: { ...merge, place: 2, after: "ACM-9" }, next: { kind: "wait", reason: "merge_queued", argv: null, text: "" } }),
		row({ ticket: "ACM-9", phase: "needs_fix", pr: pr(9), merge: { ...merge, place: 1 }, next: { kind: "command", reason: "base_moved", argv: ["tkt", "sync", "ACM-9"], text: "" } }),
		row({ ticket: "ACM-4", phase: "building" }),
	];
	const lines = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	const at = lines.findIndex((l) => l.text === "MERGE QUEUE");
	assert.ok(at > 3);
	assert.deepEqual(
		lines.slice(at + 1).map((l) => [l.text, l.tone]),
		[
			["1 ACM-9 #9  syncs next", "accent"],
			["2 ACM-3 #3  Fix the footer", "muted"],
		],
	);
	assert.ok(!boardLines({ rows: [rows[2]], jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200).some((l) => l.text === "MERGE QUEUE"));
});

test("a front of the merge queue that waits on you stops it, and the board says how to skip it", () => {
	const merge = { head: "abc", steps: [1], at: "2026-01-01T01:00:00Z" };
	const rows = [row({ ticket: "ACM-9", phase: "blocked", hold: true, merge: { ...merge, place: 1 } }), row({ ticket: "ACM-3", phase: "merging", merge: { ...merge, place: 2, after: "ACM-9" } })];
	const lines = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	const front = lines[lines.findIndex((l) => l.text === "MERGE QUEUE") + 1];
	assert.equal(front.text, "1 ACM-9 -  stopped: on hold   /queue skip ACM-9");
	assert.equal(front.tone, "warning");
	assert.equal(queueState(row({ phase: "merging", agent: { pane_id: "p", name: "a", harness: "claude", status: "working" } })), "merging");
	assert.equal(queueState(row({ phase: "ci", next: { kind: "wait", reason: "ci_pending", argv: null, text: "" } })), "waits for CI");
	assert.deepEqual(queueOf(rows).map((r) => r.ticket), ["ACM-9", "ACM-3"]);
});

test("the board sizes each branch's change and names its pull request", () => {
	const rows = [
		row({ ticket: "ACM-1", phase: "ci", pr: { number: 41, state: "OPEN", head: "abc" }, diff: { files: 3, added: 293, removed: 8 }, title: "Provision the agent" }),
		row({ ticket: "ACM-2", phase: "planning", diff: { files: 0, added: 0, removed: 0 } }),
		row({ ticket: "ACM-3", phase: "ci", hold: true, diff: { files: 40, added: 12345, removed: 1500 }, title: "Rename the billing table" }),
	];
	const [, one, two, three] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(one.text, /^ACM-1 .* #41 +\+293 -8 +Provision the agent$/);
	assert.match(two.text, /^ACM-2 .* - +- *$/);
	assert.match(three.text, / \+12k -1\.5k +hold  Rename the billing table$/);
	assert.equal(diffText(row({ diff: null })), "-");
});

test("a chore's run shows as one, and its pull request is yours to merge", () => {
	const rows = [row({ ticket: "deps-2026-10-26", chore: "deps", phase: "ready_for_human", pr: { number: 44, state: "OPEN", head: "abc" }, title: "Upgrade the dependencies" })];
	const [head, line] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(head.text, /^TICKET {10}AGE/);
	assert.match(line.text, /^deps-2026-10-26 +2h +ready to merge .*#44 .*chore  Upgrade the dependencies$/);
	assert.equal(phaseLabel("ready_for_human"), "ready to verify");
	assert.equal(phaseLabel("ready_to_merge"), "ready to merge");
	assert.equal(columnOf(row({ phase: "ready_to_merge" })), "Ready");
	assert.equal(columnOf(row({ phase: "finished" })), "Merged");
});

test("an incident tops the board", () => {
	const incidents = [{ page: "github", service: "GitHub", problem: "Actions partial outage", url: "https://www.githubstatus.com", since: "" }];
	const lines = boardLines({ rows: [row()], jobs: new Map(), items: [], now, tick: 0, repo: "app", incidents }, 200);
	assert.equal(lines[0].text, "! GitHub: Actions partial outage. tkt watch and tkt auto start no agent until it ends, or until /incidents ignore.");
	assert.equal(lines[0].tone, "error");
	assert.match(lines[1].text, /^TICKET/);
	// An ignored incident stays on the board, but holds nothing back.
	const ignored = boardLines({ rows: [row()], jobs: new Map(), items: [], now, tick: 0, repo: "app", incidents: [{ ...incidents[0], ignored: true }] }, 200);
	assert.equal(ignored[0].text, "! GitHub: Actions partial outage. Ignored until it ends: tkt watch and tkt auto start agents anyway.");
	assert.equal(ignored[0].tone, "warning");
});

test("a long run id stays whole for the model", () => {
	const id = "update-the-dependencies-of-the-app-2026-10-26";
	const rows = [row({ ticket: id, chore: "update-the-dependencies-of-the-app" })];
	const s = { rows, jobs: new Map<string, string>(), items: [], now, tick: 0, repo: "app" };
	assert.ok(statusText(s).includes(id));
	assert.ok(boardLines(s, 200)[1].text.startsWith(id.slice(0, 32) + " "));
});

test("the board says what a due sync waits for before it pushes", () => {
	const rows = [
		row({ ticket: "ACM-1", phase: "ci", push_wait: { on: "slots", pushes: ["ACM-2", "acme/web ACM-9"], free: 0, need: 0 } }),
		row({ ticket: "ACM-3", phase: "ci", push_wait: { on: "memory", pushes: [], free: 1 << 30, need: 4 << 30 } }),
		row({ ticket: "ACM-4", phase: "ci" }),
	];
	const [, one, three, four] = boardLines({ rows, jobs: new Map(), items: [], now, tick: 0, repo: "app" }, 200);
	assert.match(one.text, / sync waits for ACM-2, acme\/web ACM-9$/);
	assert.match(three.text, / sync waits for memory$/);
	assert.doesNotMatch(four.text, /waits/);
	assert.equal(pushWaitText(row({ push_wait: { on: "slots", pushes: [], free: 0, need: 0 } })), "sync waits for a push slot");
});
