// The board: the panel pinned to the top of the chat, and the /board
// columns. It returns plain text with a tone per line; the extension colors
// it and draws the frame.

import type { Attention, AttentionKind } from "./attention.ts";
import { autoMode, type Incident, incidentText, resumeAuto, since, type Row } from "./model.ts";

export type Tone = "text" | "accent" | "warning" | "muted" | "success" | "error";

export interface Line {
	text: string;
	tone: Tone;
}

/** The /board columns and the phases each one holds. */
export const columns: { title: string; phases: string[] }[] = [
	{ title: "Queued", phases: ["queued"] },
	{ title: "Planning", phases: ["starting", "planning"] },
	{ title: "Needs you", phases: ["awaiting_approval", "needs_you", "no_agent", "unknown"] },
	{ title: "Blocked", phases: ["blocked"] },
	{ title: "Building", phases: ["building", "ci", "working"] },
	{ title: "Review", phases: ["waiting_review", "reviewing", "needs_fix", "fixing", "verifying"] },
	{ title: "Ready", phases: ["ready_for_human", "ready_to_merge", "merging"] },
	{ title: "Merged", phases: ["merged", "closed", "finished"] },
];

/** columnOf names the column a ticket sits in. */
export function columnOf(row: Row): string {
	for (const c of columns) if (c.phases.includes(row.phase)) return c.title;
	return "Needs you";
}

const spinner = ["|", "/", "-", "\\"];

export interface BoardState {
	rows: Row[];
	/** jobs maps a ticket to the label of its running job. */
	jobs: Map<string, string>;
	/** items is what needs you now, one per ticket at most. */
	items: Attention[];
	now: number;
	tick: number;
	repo: string;
	/** update is a newer tkt release that /update installs. */
	update?: string;
	/** watch says whether tkt watch runs, and whether its passes fail;
	 * undefined until tkt ls says. */
	watch?: "on" | "off" | "failing";
	/** incidents is what the status pages report, which holds tkt watch's
	 * agent runs back until it ends. */
	incidents?: Incident[];
}

/** The command that acts on an item, shown beside it on the board. */
const hints: Record<AttentionKind, (id: string, r?: Row) => string> = {
	plan: (id) => `/show ${id}, /approve ${id}`,
	question: (id) => `/peek ${id}`,
	blocked: (id) => `/show ${id}`,
	check: (id) => `/peek ${id}`,
	ready: (id) => `/check ${id}`,
	merge: (id) => `/check ${id}`,
	merged: (id) => `/done ${id}`,
	next: (id) => `/next ${id}`,
	paused: (id) => `/show ${id}`,
	stalled: (id, r) => resumeAuto(r, id),
	failed: () => "/inbox",
	unblocked: (id) => `/start ${id}`,
	chore: (id) => `/show ${id}`,
};

/** footer is the line under the board: the commands for it, and first,
 * where a narrow terminal cuts the least, a newer tkt to install. */
export function footer(s: BoardState): string {
	const base = "/board  /inbox  /board hide";
	return s.update ? `/update to ${s.update}  ${base}` : base;
}

/** title is the board's heading: the repository, the tickets, and how many
 * need you. */
export function title(s: BoardState): string {
	const n = s.rows.length;
	const k = new Set(s.items.map((a) => a.ticket)).size;
	const watch = s.watch ? `  watch ${s.watch}` : "";
	return `tkt  ${s.repo}  ${n} ticket${n === 1 ? "" : "s"}${k ? `  ${k} need${k === 1 ? "s" : ""} you` : ""}${watch}`;
}

/** watchStage names the stage tkt watch set the ticket's working agent to,
 * or "" when the agent works on something else. */
export function watchStage(r: Row): string {
	const last = r.watch?.last ?? "";
	if (r.agent?.status !== "working" || !last.startsWith("run:")) return "";
	const stage = last.slice(4, last.indexOf("@"));
	return stage === r.stage ? stage : "";
}

/** pushWaitText says what the sync a ticket needs waits for before it
 * pushes, or "": the syncs that push first, or free memory. */
export function pushWaitText(r: Row): string {
	const w = r.push_wait;
	if (!w) return "";
	if (w.on === "memory") return "sync waits for memory";
	return w.pushes.length > 0 ? `sync waits for ${w.pushes.join(", ")}` : "sync waits for a push slot";
}

/** queueOf lists the merge queue: the tickets with a merge order, front
 * first. */
export function queueOf(rows: Row[]): Row[] {
	return rows.filter((r) => (r.merge?.place ?? 0) > 0).sort((a, b) => (a.merge?.place ?? 0) - (b.merge?.place ?? 0));
}

/** queueStopped says why the front of the merge queue waits on you, or "":
 * the whole queue waits with it, until /queue skip sends it to the back. */
export function queueStopped(r: Row): string {
	if (r.hold) return "on hold";
	if (r.phase === "blocked") return "blocked";
	if (["needs_you", "no_agent", "unknown", "awaiting_approval"].includes(r.phase)) return "needs you";
	return "";
}

/** queueState says where the front of the merge queue stands. */
export function queueState(r: Row): string {
	const stop = queueStopped(r);
	if (stop) return `stopped: ${stop}`;
	if (r.agent?.status === "working") return r.phase === "merging" ? "merging" : phaseLabel(r.phase);
	switch (r.next?.reason) {
		case "base_moved":
			return pushWaitText(r) || "syncs next";
		case "needs_review":
		case "awaiting_bot":
			return "waits for its review";
		case "ci_pending":
			return "waits for CI";
		case "merge_due":
			return "merges next";
	}
	return phaseLabel(r.phase);
}

/** queueLines is the merge queue under the tickets: each order in its
 * place, with where the front stands, or nothing without one. */
function queueLines(rows: Row[], width: number): Line[] {
	const q = queueOf(rows);
	if (q.length === 0) return [];
	const lines: Line[] = [{ text: "", tone: "text" }, { text: "MERGE QUEUE", tone: "muted" }];
	q.forEach((r, i) => {
		const pr = r.pr ? `#${r.pr.number}` : "-";
		const stop = i === 0 && q.length > 1 && queueStopped(r) ? `   /queue skip ${r.ticket}` : "";
		const what = i === 0 ? queueState(r) + stop : r.title ?? "";
		const tone: Tone = i === 0 ? (queueStopped(r) ? "warning" : "accent") : "muted";
		lines.push({ text: fit(`${r.merge?.place ?? i + 1} ${r.ticket} ${pr}  ${what}`.trimEnd(), width), tone });
	});
	return lines;
}

/** queueText is the merge queue as text, for the chat. */
export function queueText(rows: Row[]): string {
	const q = queueOf(rows);
	if (q.length === 0) return "The merge queue is empty. /check on a verified ticket leaves a merge order, which joins it.";
	const lines = q.map((r, i) => {
		const pr = r.pr ? ` (#${r.pr.number})` : "";
		return `${r.merge?.place ?? i + 1}. ${r.ticket}${pr}${i === 0 ? `: ${queueState(r)}` : ""}`;
	});
	const front = q[0];
	const stop = queueStopped(front);
	const tail = stop && q.length > 1 ? `\n\n${front.ticket} waits on you, and so does the rest of the queue. /queue skip ${front.ticket} sends it to the back.` : "";
	return `The merge queue, in the order you gave the orders. Only the front syncs and merges.\n\n${lines.join("\n")}${tail}`;
}

/** The board's columns and their widths. AGE is the time since tkt start,
 * TIME the time in the phase, as in tkt ls; DIFF what the branch changes
 * against its base; NOTES takes the rest, with the pull request's title
 * last. TICKET widens for a chore's run, whose id is its branch. */
const heads: [string, number][] = [
	["TICKET", 9],
	["AGE", 4],
	["PHASE", 17],
	["TIME", 4],
	["AGENT", 8],
	["PR", 6],
	["DIFF", 11],
];

/** widths sizes the columns for the rows: TICKET takes the longest id, up
 * to 32 characters on a screen, and whole for the model's text (width 0). */
function widths(rows: Row[], width: number): number[] {
	const w = heads.map(([, n]) => n);
	w[0] = Math.max(w[0], ...rows.map((r) => r.ticket.length));
	if (width > 0) w[0] = Math.min(32, w[0]);
	return w;
}

/** boardLines renders the board's body for a width: what the status pages
 * report, a header, one line per ticket, the ones that need you first,
 * the merge queue, then what each ticket that needs you needs. */
export function boardLines(s: BoardState, width: number): Line[] {
	const lines: Line[] = [];
	for (const i of s.incidents ?? []) lines.push({ text: fit(`! ${incidentText(i)}`, width), tone: i.ignored ? "warning" : "error" });
	const needs = new Set(s.items.map((a) => a.ticket));
	const rows = [...s.rows].sort((a, b) => Number(needs.has(b.ticket)) - Number(needs.has(a.ticket)) || a.ticket.localeCompare(b.ticket, undefined, { numeric: true }));
	const w = widths(rows, width);
	if (rows.length === 0) lines.push({ text: fit('No tickets yet. Say "start ACM-123".', width), tone: "muted" });
	else lines.push({ text: fit([...heads.map(([h], i) => pad(h, w[i])), "NOTES"].join(" "), width), tone: "muted" });
	for (const r of rows) {
		let tone: Tone = "text";
		if (needs.has(r.ticket)) tone = "warning";
		else if (r.stale) tone = "error";
		else if (r.phase === "ready_for_human" || r.phase === "ready_to_merge") tone = "success";
		else if (r.phase === "merged" || r.phase === "closed" || r.phase === "queued" || r.phase === "finished") tone = "muted";
		lines.push({ text: fit(rowText(r, s, w), width), tone });
	}
	lines.push(...queueLines(s.rows, width));
	if (s.items.length > 0) {
		lines.push({ text: "", tone: "text" });
		for (const a of s.items) {
			lines.push({ text: fit(`! ${a.ticket} ${a.title}   ${hints[a.kind](a.ticket, s.rows.find((r) => r.ticket === a.ticket))}`, width), tone: "warning" });
		}
	}
	return lines;
}

/** phaseLabel names a phase for people. A chore's pull request is ready
 * for you to merge, as no skill merges one without a ticket. */
export function phaseLabel(phase: string, chore = ""): string {
	if (phase === "ready_for_human") return chore ? "ready to merge" : "ready to verify";
	if (phase === "ready_to_merge") return "ready to merge";
	return phase.replaceAll("_", " ");
}

/** autoFlag says what tkt auto does with a ticket, for the board and the
 * web page: its mode, such as auto-plan, then queued, paused or stalled
 * while its loop waits for a slot, waits for you, or is gone; "" when no
 * loop drives it. */
export function autoFlag(r: Row): string {
	const a = r.auto;
	if (!a) return "";
	const mode = autoMode(a);
	if (a.running) return a.waiting === "slot" ? `${mode} queued` : a.paused ? `${mode} paused` : mode;
	return a.wanted ? `${mode} stalled` : "";
}

/** diffText sizes what a branch changes, such as +293 -8, or "-" before it
 * changes anything. */
export function diffText(r: Row): string {
	const d = r.diff;
	if (!d || (d.added === 0 && d.removed === 0 && d.files === 0)) return "-";
	const n = (v: number) => (v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v));
	return `+${n(d.added)} -${n(d.removed)}`;
}

function rowText(r: Row, s: BoardState, w: number[]): string {
	const agent = !r.agent ? "-" : (r.agent.background ?? 0) > 0 ? "waiting" : r.agent.status;
	const cells = [r.ticket, since(r.started, s.now) || "-", phaseLabel(r.phase, r.chore), since(r.phase_since, s.now) || "-", agent, r.pr ? `#${r.pr.number}` : "-", diffText(r)];
	const parts = cells.map((c, i) => pad(c, w[i]));
	const flags: string[] = [];
	if (r.chore) flags.push("chore");
	if (r.phase === "blocked" && r.blocked_reason) flags.push(`blocked: ${r.blocked_reason}`);
	const af = autoFlag(r);
	if (r.hold) flags.push("hold");
	else if (af) flags.push(af);
	const ws = watchStage(r);
	if (ws) flags.push(`watch: ${ws}`);
	if (r.merge?.place) flags.push(`merge queue ${r.merge.place}`);
	const pw = pushWaitText(r);
	if (pw) flags.push(pw);
	const job = s.jobs.get(r.ticket);
	if (job) flags.push(`${job} ${spinner[s.tick % spinner.length]}`);
	if (r.stale) flags.push("stale");
	parts.push([flags.join(", "), r.title ?? ""].filter(Boolean).join("  "));
	return parts.join(" ").trimEnd();
}

/** statusText is the board as plain text, for the model. */
export function statusText(s: BoardState): string {
	const lines = [title(s), ...boardLines(s, 0).map((l) => l.text)];
	if (s.items.length > 0) {
		lines.push("", "Needs the user:", ...s.items.map((a) => `- ${a.text}`));
	} else {
		lines.push("", "Nothing needs the user.");
	}
	return lines.join("\n");
}

/** boardColumns lays the tickets out in the /board columns. Each cell is a
 * ticket id with its time in the phase; rows of cells line up. */
export function boardColumns(rows: Row[], now: number): { title: string; cells: { ticket: string; text: string }[] }[] {
	return columns.map((c) => ({
		title: c.title,
		cells: rows
			.filter((r) => columnOf(r) === c.title)
			.sort((a, b) => a.ticket.localeCompare(b.ticket, undefined, { numeric: true }))
			.map((r) => ({ ticket: r.ticket, text: `${r.ticket} ${since(r.phase_since, now) || ""}`.trim() })),
	}));
}

/** grid renders board columns as fixed-width text, marking the selected
 * ticket with a ">" . */
export function grid(cols: ReturnType<typeof boardColumns>, width: number, selected: string): string[] {
	const shown = cols.filter((c) => c.cells.length > 0 || ["Needs you", "Building", "Review", "Ready"].includes(c.title));
	const w = Math.max(10, Math.floor((width - shown.length + 1) / Math.max(1, shown.length)));
	const out = [shown.map((c) => pad(`${c.title} (${c.cells.length})`, w)).join("|")];
	out.push(shown.map(() => "-".repeat(w)).join("+"));
	const depth = Math.max(0, ...shown.map((c) => c.cells.length));
	for (let i = 0; i < depth; i++) {
		out.push(
			shown
				.map((c) => {
					const cell = c.cells[i];
					if (!cell) return " ".repeat(w);
					return pad((cell.ticket === selected ? ">" : " ") + cell.text, w);
				})
				.join("|"),
		);
	}
	return out.map((l) => l.trimEnd());
}

/** BoardKey is what a board key does to the selected ticket. */
export type BoardKey = "peek" | "check" | "approve" | "next" | "auto" | "done" | "inbox";

/** boardKeys are the board's keys, the same in the terminal's /board and
 * on the web page. */
export const boardKeys: Record<string, BoardKey> = { p: "peek", c: "check", a: "approve", n: "next", o: "auto", d: "done", i: "inbox" };

/** order lists the tickets in board order, for moving the selection. */
export function order(cols: ReturnType<typeof boardColumns>): string[] {
	return cols.flatMap((c) => c.cells.map((x) => x.ticket));
}

function pad(s: string, n: number): string {
	return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length);
}

function fit(s: string, width: number): string {
	return width > 0 && s.length > width ? s.slice(0, Math.max(0, width - 3)) + "..." : s;
}
