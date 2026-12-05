import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionOf, unblockedOf } from "../attention.ts";
import { anyModel, cardActs, hashOf, keyCmd, moreActs, navOf, paletteMatch, paletteRows, queueActs, sendLine, startLine, suggestLine, tabBadge, ticketActs, ticketOrder, ticketSwitches } from "../web/acts.ts";
import { row } from "./fixtures.ts";

test("each answer /inbox offers is a button that sends the slash command you could type", () => {
	const plan = row({ phase: "awaiting_approval", last_status: "AWAITING_APPROVAL" });
	const acts = cardActs(attentionOf(plan, false)!, plan);
	assert.deepEqual(
		acts.map((a) => [a.label, a.cmd ?? a.tab ?? (a.reply ? "reply" : "")]),
		[
			["Approve", "/approve ACM-12"],
			["Approve and go auto", "/approve ACM-12 auto"],
			["Show the plan", "message"],
			["Ask for changes", "reply"],
		],
	);
	assert.equal(acts[0].main, true);
	assert.equal(acts[1].main, false);

	const stalled = row({ phase: "building", auto: { wanted: true, approve_plan: true, running: false, rounds: 0, stop: "", waiting: "", paused: "", why: "" } });
	assert.deepEqual(
		cardActs(attentionOf(stalled, false)!, stalled).map((a) => a.cmd),
		["/auto ACM-12 auto-plan", "/auto ACM-12 off", "/dismiss ACM-12"],
	);

	const gone = row({ phase: "no_agent", agent: null });
	assert.equal(cardActs(attentionOf(gone, false)!, gone)[0].cmd, "/relaunch ACM-12");

	const u = unblockedOf({ ticket: "ACM-13", by: "ACM-12", at: "2026-01-01T00:00:00Z" });
	assert.deepEqual(
		cardActs(u, undefined).map((a) => a.cmd),
		["/start ACM-13", "/start ACM-13 auto-plan", "/start ACM-13 manual", "/dismiss ACM-13"],
	);

	const fix = row({ phase: "needs_fix", auto: { wanted: true, approve_plan: false, running: true, rounds: 3, stop: "", waiting: "", paused: "round_limit", why: "" }, next: { kind: "command", reason: "findings", argv: ["tkt", "run", "ACM-12", "address"], text: "tkt run ACM-12 address" } });
	assert.equal(cardActs(attentionOf(fix, false)!, fix)[0].cmd, "/run ACM-12 address");
	// Accepting the review is a button too; /accept asks for the reason.
	assert.equal(cardActs(attentionOf(fix, false)!, fix)[1].cmd, "/accept ACM-12");
});

test("a card opens the findings of the review at the head", () => {
	const read = (over: Parameters<typeof row>[0]) => {
		const r = row({ phase: "needs_fix", next: { kind: "command", reason: "findings", argv: ["tkt", "run", "ACM-12", "address"], text: "tkt run ACM-12 address" }, ...over });
		return cardActs(attentionOf(r, false)!, r).find((a) => a.tab === "pr");
	};
	const at = (verdict: string, at_head = true) => ({ review: { verdict, head: "abc1234", at_head } });
	assert.equal(read(at("FINDINGS"))?.label, "Read the findings");
	assert.equal(read(at("CHANGES_REQUESTED"))?.label, "Read the findings");
	assert.equal(read(at("FINDINGS"))?.main, undefined);
	assert.equal(read(at("FINDINGS", false)), undefined);
	assert.equal(read(at("CLEAR")), undefined);
	assert.equal(read({ ...at("FINDINGS"), accepted: { head: "abc1234", reason: "not worth it", url: "", at_head: true, carried: false } }), undefined);
});

test("a ticket's own buttons follow what its state allows", () => {
	const labels = (r: ReturnType<typeof row>) => ticketActs(r).map((a) => a.cmd);
	assert.deepEqual(labels(row({ phase: "awaiting_approval" })), ["/approve ACM-12", "/approve ACM-12 auto"]);
	assert.deepEqual(labels(row({ phase: "ready_for_human", behind: 2, hold: true })), ["/check ACM-12"]);
	assert.deepEqual(labels(row({ phase: "merged" })), ["/done ACM-12"]);
	const merge = ticketActs(row({ phase: "ready_to_merge", next: { kind: "human", reason: "steps_passed", argv: null, text: "" } }))[0];
	assert.deepEqual([merge.label, merge.cmd, merge.main], ["Merge", "/check ACM-12", true]);
	assert.deepEqual(labels(row({ phase: "needs_fix", agent: null, next: { kind: "command", reason: "findings", argv: [], text: "tkt run ACM-12 address" } })), ["/next ACM-12", "/accept ACM-12"]);
	// A chore's run has no plan to approve and no review to accept.
	assert.deepEqual(labels(row({ ticket: "chore-deps-1", chore: "deps", phase: "ready_for_human" })), []);
});

test("the More menu keeps each act in its place, with why it does nothing now", () => {
	const more = (over: Parameters<typeof row>[0]) => moreActs(row(over)).map((a) => [a.cmd, a.why ?? ""]);
	assert.deepEqual(more({ behind: 0 }), [
		["/relaunch ACM-12", "it runs"],
		["/sync ACM-12", "up to date"],
		["/drop ACM-12", ""],
	]);
	assert.deepEqual(more({ agent: null, behind: 3 }), [
		["/relaunch ACM-12", ""],
		["/sync ACM-12", ""],
		["/drop ACM-12", ""],
	]);
	assert.equal(moreActs(row({ behind: null }))[1].why, "base unknown");
	assert.equal(moreActs(row({ phase: "queued", agent: null }))[0].why, "waits for a slot");
	// Only Drop throws work away, and it is never offered once the ticket
	// merged or closed: Remove it, which is tkt done, takes those.
	assert.deepEqual(moreActs(row({ phase: "awaiting_approval" })).filter((a) => a.risky).map((a) => a.cmd), ["/drop ACM-12"]);
	assert.deepEqual(moreActs(row({ phase: "closed" })), []);
});

test("Auto and Hold are switches that show the board's state and why", () => {
	const auto = (a: Partial<NonNullable<ReturnType<typeof row>["auto"]>> | null, over: Parameters<typeof row>[0] = {}) => {
		const r = row({ ...over, auto: a ? { wanted: true, approve_plan: false, running: true, rounds: 0, stop: "", waiting: "", paused: "", why: "", ...a } : null });
		const s = ticketSwitches(r).find((x) => x.key === "auto");
		return s && [s.on, s.cmd, s.note, s.tone ?? ""];
	};
	assert.deepEqual(auto(null), [false, "/auto ACM-12 on", "off", ""]);
	assert.deepEqual(auto({}), [true, "/auto ACM-12 off", "drives it", ""]);
	// A paused loop is still on: the switch says so, and why it waits.
	assert.deepEqual(auto({ paused: "round_limit" }), [true, "/auto ACM-12 off", "paused at the round limit", "warn"]);
	assert.deepEqual(auto({ running: false }), [true, "/auto ACM-12 off", "stalled: no loop drives it", "warn"]);
	assert.deepEqual(auto({ approve_plan: true, waiting: "slot" }), [true, "/auto ACM-12 off", "auto-plan, queued for a slot", ""]);
	assert.deepEqual(auto({ approve_plan: true, yolo: true }), [true, "/auto ACM-12 off", "yolo: merges with no person", "bad"]);
	assert.deepEqual(auto({ wanted: false, running: false }), [false, "/auto ACM-12 on", "off", ""]);
	// tkt auto drives tickets only, and a merged ticket has no switches.
	assert.equal(auto({}, { ticket: "chore-deps-1", chore: "deps" }), undefined);
	assert.deepEqual(ticketSwitches(row({ phase: "merged" })), []);

	const hold = (on: boolean) => ticketSwitches(row({ hold: on })).find((x) => x.key === "hold")!;
	assert.deepEqual([hold(false).on, hold(false).cmd], [false, "/hold ACM-12"]);
	assert.deepEqual([hold(true).on, hold(true).cmd, hold(true).note], [true, "/hold ACM-12 off", "watch and auto leave it"]);
});

test("a ticket's tabs say what they hold", () => {
	const pr = { number: 7, state: "OPEN" };
	assert.deepEqual(tabBadge(row({ pr, checks: { state: "success", total: 6, failing: [], pending: 0 } }), "pr"), { dot: true, tone: "ok" });
	assert.deepEqual(tabBadge(row({ pr, checks: { state: "failure", total: 6, failing: ["test"], pending: 0 } }), "pr"), { dot: true, tone: "bad" });
	assert.deepEqual(tabBadge(row({ pr, checks: { state: "pending", total: 6, failing: [], pending: 2 } }), "pr"), { dot: true, tone: "warn" });
	assert.equal(tabBadge(row({ pr: null }), "pr"), undefined);
	assert.deepEqual(tabBadge(row({ diff: { files: 2, added: 9, removed: 1 } }), "diff"), { added: 9, removed: 1 });
	assert.equal(tabBadge(row({ diff: { files: 0, added: 0, removed: 0 } }), "diff"), undefined);
	assert.equal(tabBadge(row({}), "history"), undefined);
});

test("the forms build the line you could type", () => {
	assert.equal(startLine(" ACM-12, ACM-13 ", "auto", ""), "/start ACM-12 ACM-13");
	assert.equal(startLine("ACM-12", "manual", ""), "/start ACM-12 manual");
	assert.equal(startLine("ACM-12 to ACM-15", "auto-plan", " opencode "), "/start ACM-12 to ACM-15 auto-plan as opencode");
	assert.equal(startLine("ACM-12", "yolo", ""), "/start ACM-12 yolo");
	assert.equal(startLine("", "auto", "x"), "");
	assert.equal(suggestLine("", ""), "/suggest 3");
	assert.equal(suggestLine("  ", "opencode"), "/suggest 3 as opencode");
	assert.equal(suggestLine(" five  tickets\ttagged feedback ", "sol"), "/suggest five tickets tagged feedback as sol");
	assert.equal(suggestLine("", anyModel), "/suggest 3 tickets for any model, with no cap on heavy tickets");
	assert.equal(suggestLine(" 5 ", anyModel), "/suggest 5 tickets for any model, with no cap on heavy tickets");
	assert.equal(suggestLine("five tickets tagged feedback", anyModel), "/suggest five tickets tagged feedback, for any model, with no cap on heavy tickets");
	assert.equal(sendLine("ACM-12", "  keep the old endpoint\nfor now "), "/send ACM-12 keep the old endpoint\nfor now");
	assert.equal(sendLine("ACM-12", "  "), "");
});

test("the address keeps what the center column shows", () => {
	assert.deepEqual(navOf(""), { board: true });
	assert.deepEqual(navOf("#stats"), { view: "stats" });
	assert.deepEqual(navOf("#ACM-12/diff"), { ticket: "ACM-12", tab: "diff" });
	assert.deepEqual(navOf("#ACM-12/nope"), { ticket: "ACM-12", tab: "message" });
	assert.deepEqual(navOf("#chore/deps-1/screen"), { ticket: "chore/deps-1", tab: "screen" });
	assert.deepEqual(navOf("#-rf/diff"), { board: true });
	for (const n of [{ ticket: "ACM-12", tab: "history" as const }, { ticket: "chore/deps-1", tab: "pr" as const }, { view: "chores" as const }]) {
		assert.deepEqual(navOf(hashOf(n)), n);
	}
	assert.equal(hashOf({ board: true }), "#");
});

test("the merge queue offers Skip only on a front that waits on you with others behind it, and Cancel on each", () => {
	const merge = { head: "abc", steps: [1], at: "2026-01-01T00:00:00Z", place: 1 };
	const held = row({ ticket: "ACM-9", phase: "blocked", hold: true, merge });
	assert.deepEqual(queueActs(held, true, 2).map((a) => a.cmd), ["/queue skip ACM-9", "/queue cancel ACM-9"]);
	assert.deepEqual(queueActs(held, true, 0).map((a) => a.cmd), ["/queue cancel ACM-9"]);
	assert.deepEqual(queueActs(row({ ticket: "ACM-9", phase: "needs_fix", merge }), true, 2).map((a) => a.cmd), ["/queue cancel ACM-9"]);
	assert.deepEqual(queueActs(row({ ticket: "ACM-3", phase: "merging", merge: { ...merge, place: 2 } }), false, 1).map((a) => a.cmd), ["/queue cancel ACM-3"]);
});

test("a board key sends what the ticket's button sends, and nothing its state refuses", () => {
	const cmd = (key: string, over: Parameters<typeof row>[0]) => keyCmd(key, row(over));
	assert.equal(cmd("a", { phase: "awaiting_approval" }), "/approve ACM-12");
	assert.equal(cmd("a", { phase: "building" }), undefined);
	assert.equal(cmd("c", { phase: "ready_for_human" }), "/check ACM-12");
	assert.equal(cmd("c", { phase: "ready_to_merge" }), "/check ACM-12");
	assert.equal(cmd("c", { phase: "reviewing" }), undefined);
	assert.equal(cmd("p", {}), "/peek ACM-12");
	assert.equal(cmd("p", { agent: null }), undefined);
	assert.equal(cmd("n", { next: { kind: "command", reason: "findings", argv: [], text: "tkt run ACM-12 address" } }), "/next ACM-12");
	assert.equal(cmd("n", {}), undefined);
	assert.equal(cmd("o", {}), "/auto ACM-12 on");
	assert.equal(cmd("o", { auto: { wanted: true, approve_plan: false, running: true, rounds: 0, stop: "", waiting: "", paused: "round_limit", why: "" } }), "/auto ACM-12 off");
	assert.equal(cmd("o", { ticket: "chore-deps-1", chore: "deps" }), undefined);
	// done removes only what merged or closed; on a live ticket d does nothing.
	assert.equal(cmd("d", { phase: "merged" }), "/done ACM-12");
	assert.equal(cmd("d", { phase: "needs_fix" }), undefined);
	assert.equal(cmd("i", {}), undefined);
	assert.equal(cmd("x", {}), undefined);
	assert.equal(keyCmd("a", undefined), undefined);
});

test("the list puts what needs you first, then goes by id", () => {
	const rows = [row({ ticket: "ACM-10" }), row({ ticket: "ACM-9" }), row({ ticket: "ACM-12" })];
	const items = [{ key: "k", ticket: "ACM-12", kind: "plan" as const, title: "plan ready", text: "", web: "", byAuto: false }];
	assert.deepEqual(ticketOrder(rows, items).map((r) => r.ticket), ["ACM-12", "ACM-9", "ACM-10"]);
});

test("the palette offers the ticket's acts as its buttons send them, then the rest", () => {
	const r = row({ phase: "awaiting_approval", title: "Export reports", behind: 0 });
	const items = [{ key: "k", ticket: "ACM-12", kind: "plan" as const, title: "plan ready", text: "", web: "", byAuto: false }];
	const rows = paletteRows({ row: r, items, rows: [r, row({ ticket: "ACM-13", title: "Rename teams" })], commands: [{ name: "sync", description: "Merge the base into a ticket's branch" }] });
	const mine = rows.filter((x) => x.group === "This ticket");
	// Each command shows once, though the card and the header both offer it.
	assert.equal(mine.filter((x) => x.cmd === "/approve ACM-12").length, 1);
	assert.ok(mine.some((x) => x.cmd === "/auto ACM-12 on" && x.label === "Auto: turn on"));
	assert.ok(mine.some((x) => x.cmd === "/drop ACM-12"));
	// An act that does nothing now, such as a sync when up to date, is left out.
	assert.ok(!mine.some((x) => x.cmd === "/sync ACM-12"));
	assert.deepEqual(rows.filter((x) => x.group === "Tickets").map((x) => x.label), ["ACM-12 Export reports", "ACM-13 Rename teams"]);
	assert.deepEqual(rows.find((x) => x.group === "Commands"), { group: "Commands", label: "/sync", detail: "Merge the base into a ticket's branch", fill: "/sync " });
	assert.ok(!paletteRows({ items: [], rows: [r], commands: [] }).some((x) => x.group === "This ticket"));

	const labels = (q: string) => paletteMatch(rows, q).map((x) => x.label);
	assert.deepEqual(labels("rename"), ["ACM-13 Rename teams"]);
	assert.equal(labels("acm-13 ren")[0], "ACM-13 Rename teams");
	assert.equal(labels("sync")[0], "/sync");
	assert.equal(labels("stats")[0], "Stats");
	assert.deepEqual(labels("nothing like it"), []);
	assert.equal(paletteMatch(rows, "  ").length, rows.length);
});
