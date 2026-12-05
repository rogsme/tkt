import assert from "node:assert/strict";
import { test } from "node:test";
import type { Attention } from "../attention.ts";
import type { Board } from "../mirror.ts";
import { apply, brief, completions, initial, type State, ticketOf, title } from "../web/state.ts";

const note = (id: string, text: string) => ({ kind: "note" as const, id, text });

test("the page draws the chat from hello, then applies each change", () => {
	let s = apply(initial, { t: "hello", repo: "app", theme: "dark", busy: false, items: [note("1", "one"), note("2", "two")], live: [], dialogs: [], commands: [] });
	assert.equal(s.link, "open");
	s = apply(s, { t: "items", from: 1, items: [note("2", "two, done"), note("3", "three")] });
	assert.deepEqual(s.items, [note("1", "one"), note("2", "two, done"), note("3", "three")]);
	s = apply(s, { t: "items", from: 0, items: [] });
	assert.deepEqual(s.items, []);
	s = apply(s, { t: "busy", busy: true });
	s = apply(s, { t: "live", items: [note("live", "Thin")] });
	assert.equal(s.busy, true);
	assert.deepEqual(s.live, [note("live", "Thin")]);
});

test("questions queue in order, each once, and leave when closed", () => {
	const a = { id: "d1", kind: "confirm" as const, title: "Remove ACM-12?" };
	const b = { id: "d2", kind: "input" as const, title: "What did you see?" };
	let s = apply(initial, { t: "dialog", dialog: a });
	s = apply(s, { t: "dialog", dialog: b });
	s = apply(s, { t: "dialog", dialog: a });
	assert.deepEqual(s.dialogs, [a, b]);
	assert.equal(title({ ...s, repo: "app" }), "(2) tkt app");
	s = apply(s, { t: "closed", id: "d1" });
	assert.deepEqual(s.dialogs, [b]);
});

test("losing the chat drops its questions and its work; the title says it is closed", () => {
	let s = apply(initial, { t: "hello", repo: "app", theme: "", busy: true, items: [], live: [], dialogs: [{ id: "d1", kind: "confirm", title: "Quit now?" }], commands: [] });
	s = apply(s, { t: "link", link: "closed" });
	assert.equal(s.busy, false);
	assert.deepEqual(s.dialogs, []);
	assert.equal(title(s), "tkt app (closed)");
});

test("notices keep the last five, and a click dismisses one", () => {
	let s = initial;
	for (let i = 1; i <= 6; i++) s = apply(s, { t: "notify", text: `n${i}`, level: "info" });
	assert.deepEqual(
		s.toasts.map((t) => t.text),
		["n2", "n3", "n4", "n5", "n6"],
	);
	s = apply(s, { t: "dismiss", id: s.toasts[0].id });
	assert.equal(s.toasts.length, 4);
});

test("completions offer the commands a line starts to name", () => {
	const cmds = [
		{ name: "approve", description: "" },
		{ name: "auto", description: "" },
		{ name: "check", description: "" },
	];
	assert.deepEqual(
		completions("/a", cmds).map((c) => c.name),
		["approve", "auto"],
	);
	assert.equal(completions("/", cmds).length, 3);
	assert.deepEqual(completions("/approve ACM-12", cmds), []);
	assert.deepEqual(completions("start", cmds), []);
});

test("a new item on the board gets a toast once, and the title counts what needs you", () => {
	const item = (ticket: string, key: string): Attention => ({ key, ticket, kind: "plan", title: "plan ready", text: `${ticket}: the plan is ready.`, web: "The plan is ready.", byAuto: false });
	const board = (items: Attention[]): Board => ({ rows: [], items, jobs: {}, incidents: [] });
	let s = apply(initial, { t: "hello", repo: "app", theme: "", busy: false, items: [], live: [], dialogs: [], commands: [], board: board([item("ACM-12", "a")]) });
	assert.deepEqual(s.toasts, []);
	assert.equal(title(s), "(1) tkt app");
	s = apply(s, { t: "board", board: board([item("ACM-12", "a"), item("ACM-13", "b"), item("ACM-13", "c")]) });
	assert.deepEqual(
		s.toasts.map((t) => t.text),
		["ACM-13: plan ready"],
	);
	assert.equal(title(s), "(2) tkt app");
	s = apply(s, { t: "board", board: board([item("ACM-13", "b")]) });
	s = apply(s, { t: "board", board: board([item("ACM-13", "b"), item("ACM-12", "a")]) });
	assert.equal(s.toasts.length, 1);
	s = apply(s, { t: "dialog", dialog: { id: "d1", kind: "confirm", title: "Remove ACM-12?" } });
	assert.equal(title(s), "(3) tkt app");
});

test("a pressed button waits for tkt's answer, which gets a toast", () => {
	const cmds = (s: State) => s.pressed.map((p) => p.cmd);
	let s = apply(initial, { t: "hello", repo: "app", theme: "", busy: false, items: [note("1", "earlier")], live: [], dialogs: [], commands: [] });
	s = apply(s, { t: "items", from: 1, items: [note("2", "not asked for")] });
	assert.deepEqual(s.toasts, []);
	s = apply(s, { t: "press", cmd: "/hold ACM-12" });
	s = apply(s, { t: "press", cmd: "/hold ACM-12" });
	assert.deepEqual(cmds(s), ["/hold ACM-12"]);
	s = apply(s, { t: "items", from: 1, items: [note("2", "not asked for"), note("3", "ACM-12 is on hold.")] });
	assert.deepEqual(cmds(s), []);
	assert.deepEqual(
		s.toasts.map((t) => t.text),
		["ACM-12 is on hold."],
	);
	s = apply(s, { t: "press", cmd: "/accept ACM-12" });
	s = apply(s, { t: "dialog", dialog: { id: "d1", kind: "input", title: "Why accept it?" } });
	assert.deepEqual(cmds(s), []);
	s = apply(s, { t: "press", cmd: "/done ACM-12" });
	s = apply(s, { t: "unpress", cmd: "/sync ACM-12" });
	assert.deepEqual(cmds(s), ["/done ACM-12"]);
	s = apply(s, { t: "unpress", cmd: "/done ACM-12" });
	assert.deepEqual(cmds(s), []);
	s = apply(s, { t: "press", cmd: "/next ACM-12" });
	s = apply(s, { t: "items", from: 3, items: [note("4", "x".repeat(400))] });
	assert.ok(s.toasts.at(-1)!.text.endsWith("..."));
	assert.equal(s.toasts.at(-1)!.full, "x".repeat(400));
	s = apply(s, { t: "press", cmd: "/hold ACM-12" });
	s = apply(s, { t: "link", link: "closed" });
	assert.deepEqual(cmds(s), []);
});

test("a press that started a job stays until the job ends", () => {
	const board = (jobs: Record<string, string>): Board => ({ rows: [], items: [], jobs, incidents: [] });
	const cmds = (s: State) => s.pressed.map((p) => p.cmd);
	let s = apply(initial, { t: "hello", repo: "app", theme: "", busy: false, items: [], live: [], dialogs: [], commands: [], board: board({}) });
	s = apply(s, { t: "press", cmd: "/sync ACM-12" });
	s = apply(s, { t: "press", cmd: "/chores run deps" });
	s = apply(s, { t: "board", board: board({ "ACM-12": "sync", "chore deps": "chore" }) });
	s = apply(s, { t: "items", from: 0, items: [note("1", "Queued: tkt sync for ACM-12.")] });
	s = apply(s, { t: "unpress", cmd: "/sync ACM-12" });
	assert.deepEqual(cmds(s), ["/sync ACM-12", "/chores run deps"]);
	s = apply(s, { t: "notify", text: "ACM-12: merged its base and pushed abc1234.", level: "info" });
	assert.deepEqual(cmds(s), ["/sync ACM-12", "/chores run deps"]);
	s = apply(s, { t: "board", board: board({ "chore deps": "chore" }) });
	assert.deepEqual(cmds(s), ["/chores run deps"]);
	s = apply(s, { t: "board", board: board({}) });
	assert.deepEqual(cmds(s), []);
	assert.equal(ticketOf("/run ACM-12 review"), "ACM-12");
	assert.equal(ticketOf("/version"), "");
});

test("an info notice shows its first sentence; a warning shows whole", () => {
	assert.equal(brief("Queued: tkt sync for ACM-12. It merges the base itself when the merge is clean."), "Queued: tkt sync for ACM-12.");
	assert.equal(brief("ACM-12: merged its base and pushed abc1234."), "ACM-12: merged its base and pushed abc1234.");
	assert.equal(brief("Open the web page at http://127.0.0.1:4000/?token=ab.cd"), "Open the web page at http://127.0.0.1:4000/?token=ab.cd");
	assert.equal(brief(`${"word ".repeat(40)}end.`), `${"word ".repeat(24).trimEnd()}...`);
	let s = apply(initial, { t: "notify", text: "Queued: tkt merge for ACM-12. finish-ticket merges it now.", level: "info" });
	assert.deepEqual([s.toasts[0].text, s.toasts[0].full], ["Queued: tkt merge for ACM-12.", "Queued: tkt merge for ACM-12. finish-ticket merges it now."]);
	s = apply(s, { t: "notify", text: "tkt sync failed. Next: tkt sync ACM-12.", level: "warning" });
	assert.deepEqual([s.toasts[1].text, s.toasts[1].full], ["tkt sync failed. Next: tkt sync ACM-12.", undefined]);
});
