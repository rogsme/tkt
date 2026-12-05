// What the page's buttons do. Each one sends the slash command you could
// type in the chat, or opens one of the page's own views; none acts any
// other way, so the page and the terminal never drift. It imports nothing
// at run time but the extension's pure modules, so node --test covers it.

import { type Attention, choicesOf } from "../attention.ts";
import { queueStopped } from "../board.ts";
import { accepted, autoMode, findings, resumeAuto, type Row } from "../model.ts";

/** Act is one button: cmd is the slash command it sends, tab the ticket's
 * tab it opens, and reply opens a box for what to tell the ticket's agent,
 * which /send sends. */
export interface Act {
	label: string;
	description?: string;
	cmd?: string;
	tab?: Tab;
	reply?: boolean;
	/** main marks the button that moves the ticket on. */
	main?: boolean;
	/** risky marks a button that throws work away. It sits apart, at the
	 * end of the row, and its command asks you to type the ticket's id. */
	risky?: boolean;
	/** ghost marks a button that only puts an item away, such as Dismiss. */
	ghost?: boolean;
	/** why says why the act does nothing now, such as "up to date" for a
	 * sync; the More menu shows such an act greyed, with the reason. */
	why?: string;
}

export type Tab = "message" | "pr" | "steps" | "diff" | "screen" | "history";

export const tabs: { tab: Tab; label: string }[] = [
	{ tab: "message", label: "Last message" },
	{ tab: "pr", label: "Pull request" },
	{ tab: "steps", label: "Verification" },
	{ tab: "diff", label: "Diff" },
	{ tab: "screen", label: "Screen" },
	{ tab: "history", label: "History" },
];

/** cardActs are an item's answers, as /inbox offers them, each as a
 * button. While the review at the head has findings, one more opens them,
 * since you answer them better once you have read them. */
export function cardActs(a: Attention, row: Row | undefined): Act[] {
	const id = a.ticket;
	const acts = choicesOf(a).map((c, i): Act => {
		const act: Act = { label: c.label, description: c.description, main: i === 0 };
		switch (c.do) {
			case "approve":
				return { ...act, cmd: `/approve ${id}` };
			case "approve_auto":
				return { ...act, cmd: `/approve ${id} auto` };
			case "show":
				return { ...act, tab: "message" };
			case "peek":
				return { ...act, tab: "screen" };
			case "reply":
				return { ...act, reply: true };
			case "dismiss":
				return { ...act, cmd: `/dismiss ${id}`, ghost: !act.main };
			case "check":
				return { ...act, cmd: `/check ${id}` };
			case "accept":
				return { ...act, cmd: `/accept ${id}` };
			case "next":
				return { ...act, cmd: `/next ${id}` };
			case "done":
				return { ...act, cmd: `/done ${id}` };
			case "auto_on":
				return { ...act, cmd: resumeAuto(row, id) };
			case "auto_off":
				return { ...act, cmd: `/auto ${id} off` };
			case "run":
				return { ...act, cmd: `/run ${id} ${c.stage}` };
			case "resume":
				return { ...act, cmd: `/relaunch ${id}` };
			case "start":
				return { ...act, cmd: `/start ${id}` };
			case "start_auto_plan":
				return { ...act, cmd: `/start ${id} auto-plan` };
			case "start_manual":
				return { ...act, cmd: `/start ${id} manual` };
		}
		return act;
	});
	if (row?.review?.at_head && findings(row.review.verdict) && !accepted(row)) acts.push({ label: "Read the findings", description: "What the review found, in the Pull request tab.", tab: "pr" });
	return acts;
}

/** ticketActs are the buttons a ticket's view always has, for what its
 * state allows: the steps the board's keys take. Auto and Hold are
 * switches (ticketSwitches), and the rarer acts sit in the More menu
 * (moreActs). */
export function ticketActs(r: Row): Act[] {
	const id = r.ticket;
	const out: Act[] = [];
	const merged = r.phase === "merged" || r.phase === "closed";
	if (r.phase === "awaiting_approval" && !r.chore) out.push({ label: "Approve", cmd: `/approve ${id}`, main: true }, { label: "Approve and go auto", cmd: `/approve ${id} auto` });
	if (r.phase === "ready_for_human" && !r.chore) out.push({ label: "Verify", description: "Walk the human verification steps, and merge once they pass.", cmd: `/check ${id}`, main: true });
	if (r.phase === "ready_to_merge") out.push({ label: "Merge", description: "Human verification passed; tkt merge hands it to finish-ticket.", cmd: `/check ${id}`, main: true });
	if (merged) out.push({ label: "Remove it", description: "Close its tabs and remove its worktree, once tkt done confirms the merge.", cmd: `/done ${id}`, main: true });
	if (!merged && r.next?.kind === "command") out.push({ label: "Next step", description: r.next.text, cmd: `/next ${id}` });
	if (!merged && !r.chore && r.next?.reason === "findings") out.push({ label: "Accept review", description: "Take the review's findings as they are, for the reason you give, and go on to human verification.", cmd: `/accept ${id}` });
	return out;
}

/** moreActs are the acts in a ticket's More menu. One that does nothing
 * now stays in its place with the reason, so the menu does not shift
 * and says why; Drop goes last, apart. A merged ticket has none. */
export function moreActs(r: Row): Act[] {
	const id = r.ticket;
	if (r.phase === "merged" || r.phase === "closed") return [];
	const behind = r.behind ?? null;
	return [
		{ label: "Relaunch the agent", description: "tkt resume relaunches its newest session.", cmd: `/relaunch ${id}`, why: r.agent ? "it runs" : r.phase === "queued" ? "waits for a slot" : undefined },
		{ label: "Sync the base", description: behind ? `${behind} commit${behind === 1 ? "" : "s"} behind.` : undefined, cmd: `/sync ${id}`, why: behind === null ? "base unknown" : behind === 0 ? "up to date" : undefined },
		{ label: `Drop ${id}...`, description: "Throw the ticket away, as when you started it by mistake: its tabs, worktree and branch, and your pull request. You type its id to confirm.", cmd: `/drop ${id}`, risky: true },
	];
}

/** Switch is a state you turn on or off, such as tkt auto for a ticket:
 * on says how it is now, cmd is the slash command that flips it, note says
 * more of the state, and pending is what the switch says while cmd runs.
 * tone colors the note: warn for a pause, bad for yolo. */
export interface Switch {
	key: "auto" | "hold";
	label: string;
	on: boolean;
	cmd: string;
	note: string;
	pending: string;
	tone?: "warn" | "bad";
}

/** pauseWords says why a tkt auto loop waits for you. */
const pauseWords: Record<string, string> = {
	round_limit: "paused at the round limit",
	needs_you: "paused for you",
	plan_awaits_approval: "waits for you to approve the plan",
	bot_silent: "paused: the review bot is silent",
	no_progress: "paused: no progress",
	agent_missing: "paused: no agent",
	sync_failed: "paused: the sync failed",
};

/** ticketSwitches are a ticket's Auto and Hold. Each shows the state the
 * board says, so a switch flips only once tkt did it. A chore's run has
 * no Auto, since tkt auto drives tickets only, and a merged ticket has
 * neither. */
export function ticketSwitches(r: Row): Switch[] {
	const id = r.ticket;
	if (r.phase === "merged" || r.phase === "closed") return [];
	const out: Switch[] = [];
	if (!r.chore) {
		const a = r.auto;
		const on = !!(a?.running || a?.wanted);
		let note = "off";
		let tone: Switch["tone"];
		if (a && on) {
			const mode = autoMode(a);
			if (!a.running) [note, tone] = ["stalled: no loop drives it", "warn"];
			else if (a.paused) [note, tone] = [pauseWords[a.paused] ?? `paused (${a.paused})`, "warn"];
			else if (a.waiting === "slot") note = `${mode}, queued for a slot`;
			else note = mode === "auto" ? "drives it" : mode === "auto-plan" ? "auto-plan: approves the plan too" : "yolo: merges with no person";
			if (mode === "yolo" && !tone) tone = "bad";
		}
		out.push({ key: "auto", label: "Auto", on, cmd: on ? `/auto ${id} off` : `/auto ${id} on`, note, pending: on ? "turning off..." : "turning on...", tone });
	}
	const hold = !!r.hold;
	out.push({ key: "hold", label: "Hold", on: hold, cmd: hold ? `/hold ${id} off` : `/hold ${id}`, note: hold ? "watch and auto leave it" : "off", pending: hold ? "releasing..." : "holding..." });
	return out;
}

/** Badge is what a ticket's tab shows beside its name: a state, such as
 * the checks passing, or what the diff adds and removes. */
export interface Badge {
	text?: string;
	tone?: "ok" | "warn" | "bad" | "live";
	dot?: boolean;
	added?: number;
	removed?: number;
}

/** tabBadge reads a tab's badge from the board's row, so a tab says what
 * it holds before you open it. */
export function tabBadge(r: Row, tab: Tab): Badge | undefined {
	switch (tab) {
		case "pr": {
			const c = r.checks;
			if (!r.pr || !c) return undefined;
			const tone = c.failing.length > 0 || c.state === "failure" ? "bad" : c.pending > 0 || c.state === "pending" ? "warn" : "ok";
			return { dot: true, tone };
		}
		case "steps": {
			const v = r.verification?.verification;
			if (v === "PASSED") return { text: "passed", tone: "ok" };
			if (v === "FAILED") return { text: "failed", tone: "bad" };
			if (v === "INCOMPLETE") return { text: "incomplete", tone: "warn" };
			return undefined;
		}
		case "diff": {
			const d = r.diff;
			if (!d || (d.added === 0 && d.removed === 0)) return undefined;
			return { added: d.added, removed: d.removed };
		}
		case "screen":
			return r.agent?.status === "working" ? { dot: true, tone: "live" } : undefined;
	}
	return undefined;
}

/** queueActs are the buttons on an order in the merge queue: Skip on a
 * front that waits on you while others wait behind it, since the whole
 * queue waits with it, and Cancel on each, which asks first. */
export function queueActs(r: Row, front: boolean, behind: number): Act[] {
	const id = r.ticket;
	const out: Act[] = [];
	if (front && behind > 0 && queueStopped(r)) out.push({ label: "Skip", description: "Send it to the back of the merge queue, with its order kept, so the next one goes.", cmd: `/queue skip ${id}`, main: true });
	out.push({ label: "Cancel merge", description: "Drop its merge order, which takes it out of the queue.", cmd: `/queue cancel ${id}` });
	return out;
}

export type Mode = "auto" | "manual" | "auto-plan" | "yolo";

/** startLine is the /start line for the tickets you typed. */
export function startLine(ids: string, mode: Mode, as: string): string {
	const list = ids.split(/[\s,]+/).filter(Boolean).join(" ");
	if (!list) return "";
	return ["/start", list, mode === "auto" ? "" : mode, as.trim() ? `as ${as.trim()}` : ""].filter(Boolean).join(" ");
}

/** anyModel is the Suggest form's preset choice for a batch on any model.
 * The star keeps it apart from a preset named any. */
export const anyModel = "*any";

/** anyModelAsk is what anyModel adds to the request. With model routing on,
 * suggest-tickets takes one heavy ticket a batch and asks before it takes
 * more; the request lifts that, as a constraint in your words would. */
const anyModelAsk = "for any model, with no cap on heavy tickets";

/** suggestLine is the /suggest line for what you asked for. An empty
 * request asks for 3 tickets of any kind, since /suggest alone would have
 * the chat ask what to look for. anyModel runs on the [suggest] preset and
 * asks for tickets on any model. */
export function suggestLine(request: string, as: string): string {
	const r = request.replace(/\s+/g, " ").trim() || "3";
	if (as === anyModel) return `/suggest ${/^\d+$/.test(r) ? `${r} tickets` : `${r},`} ${anyModelAsk}`;
	return ["/suggest", r, as.trim() ? `as ${as.trim()}` : ""].filter(Boolean).join(" ");
}

/** sendLine is the /send line that tells a ticket's agent text. */
export function sendLine(id: string, text: string): string {
	return text.trim() ? `/send ${id} ${text.trim()}` : "";
}

/** Nav is what the center column shows: a ticket's tab, one of the
 * repository's views, or the board. It lives in the page's address, so a
 * reload keeps it. */
export type Nav = { ticket: string; tab: Tab } | { view: View } | { board: true };

export type View = "start" | "suggest" | "chores" | "stats" | "version";

const viewNames = new Set<View>(["start", "suggest", "chores", "stats", "version"]);
const tabNames = new Set<Tab>(tabs.map((t) => t.tab));

/** navOf reads the address's hash, such as #ACM-12/diff. */
export function navOf(hash: string): Nav {
	const h = decodeURIComponent(hash.replace(/^#/, ""));
	if (viewNames.has(h as View)) return { view: h as View };
	const m = /^(.+?)(?:\/(\w+))?$/.exec(h);
	if (!m || !/^[A-Za-z0-9][\w./-]*$/.test(m[1])) return { board: true };
	const tab = tabNames.has(m[2] as Tab) ? (m[2] as Tab) : "message";
	return { ticket: m[1], tab };
}

/** hashOf writes a nav into the address. */
export function hashOf(n: Nav): string {
	if ("view" in n) return `#${n.view}`;
	if ("ticket" in n) return `#${encodeURIComponent(n.ticket).replaceAll("%2F", "/")}/${n.tab}`;
	return "#";
}
