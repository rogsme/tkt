// What tkt prints with --json, and small helpers shared by the extension and
// its tests. Nothing here imports pi, so `node --test` can load it.

export interface Envelope<T = unknown> {
	ok: boolean;
	command: string;
	result?: T;
	error?: { code: string; exit: number; message: string; hint: string; details: Record<string, unknown> };
	warnings: string[];
}

export interface Next {
	kind: "command" | "wait" | "human" | "unknown";
	reason: string;
	argv: string[] | null;
	text: string;
}

export interface Row {
	ticket: string;
	/** chore names the chore whose run this row is; the ticket is then the
	 * run's branch. */
	chore?: string;
	/** title is the open pull request's, without the ticket id. */
	title?: string;
	path: string;
	/** diff is what the branch changes against its base. */
	diff?: { files: number; added: number; removed: number } | null;
	/** background counts the tasks an idle agent waits on, such as a CI
	 * watcher; it goes on by itself when they finish. */
	agent: { pane_id: string; name: string; harness: string; status: string; background?: number } | null;
	last_status: string;
	/** blocked_reason is the Reason: line of the agent's Status: BLOCKED. */
	blocked_reason?: string;
	/** url is the open pull request's page on the forge. */
	pr: { number: number; state: string; mergeable?: string; head?: string; url?: string } | null;
	checks: { state: string; total: number; failing: string[]; pending: number } | null;
	review: { verdict: string; head: string; at_head: boolean } | null;
	/** verification is verify-pr's newest report: PASSED, FAILED or
	 * INCOMPLETE, with each step's result. It counts for the head when
	 * at_head, or carried over clean merges of the base. */
	verification?: Verification | null;
	/** accepted is the newest review you accepted as it is (tkt accept),
	 * with your reason. It counts for the head when at_head, or carried
	 * over clean merges of the base, and stands in for a clean review. */
	accepted?: { head: string; reason: string; url: string; at_head: boolean; carried: boolean } | null;
	/** confirmed is tkt verified's comment: every human verification step
	 * passed on head, from verify-pr's evidence when evidence. It counts for
	 * the head when at_head, or carried over clean merges of the base. */
	confirmed?: Confirmation | null;
	/** behind counts the base's commits the branch lacks, or null; 0 when
	 * they change only forge.md's generated paths, which base_generated
	 * counts then. */
	behind?: number | null;
	base_generated?: number;
	next: Next;
	stage: string;
	launch: string;
	/** preset is the preset the ticket's agent runs on, "" while queued. */
	preset?: string;
	/** paused says why a running tkt auto loop waits for you, why names
	 * the rule behind it, and note what failed, such as a sync's error; all
	 * are empty while the loop drives the ticket. */
	auto: { wanted: boolean; approve_plan: boolean; yolo?: boolean; running: boolean; rounds: number; stop: string; waiting: string; paused?: string; why?: string; note?: string } | null;
	/** hold says tkt watch and tkt auto leave the ticket alone (tkt hold). */
	hold?: boolean;
	/** watch is what tkt watch did: last is its last step, such as
	 * run:ci@HEAD; paused says why it waits for you, round_limit or
	 * no_progress. */
	watch?: { last: string; paused: string } | null;
	/** sync is the last tkt sync that failed on the head: why, when, and the
	 * log with everything git and its hooks printed. */
	sync?: { reason: string; kind: string; at: string; log: string } | null;
	/** push_wait is what keeps the sync the ticket needs from pushing now:
	 * slots, while the syncs in pushes hold every [sync] pushes slot on the
	 * machine, or memory, while less than [sync] min_free is free. */
	push_wait?: { on: "slots" | "memory"; pushes: string[]; free: number; need: number } | null;
	/** ci_review says workflow.md turns CI review on: the review bot's
	 * CLEAR counts as review-pr's, and tkt never starts review-pr. */
	ci_review?: boolean;
	/** fix is the session fixing the ticket in a split beside its agent:
	 * its pane, its agent's status, the stage it runs, and the status line
	 * it ended with. */
	fix?: { pane: string; status: string; stage: string; last_status: string } | null;
	/** merge is the merge order tkt merge left once the steps passed on
	 * head: tkt watch hands them to finish-ticket once the head is synced,
	 * reviewed and green. It holds across clean merges of the base, and sent
	 * says when finish-ticket last got the line. place is its place in the
	 * merge queue, from 1, and after the ticket right ahead of it: only the
	 * front syncs and merges. */
	merge?: { head: string; steps: number[]; waived?: number[]; reason?: string; at: string; sent?: string; by?: string; place?: number; after?: string } | null;
	phase: string;
	phase_since: string;
	started: string;
	idle_since: string;
	stale: boolean;
}

/** Verification is a verify-pr report: what it saw on each human
 * verification step of one head. */
export interface Verification {
	verification: "PASSED" | "FAILED" | "INCOMPLETE";
	head: string;
	at_head: boolean;
	carried: boolean;
	steps: { n: number; result: "PASSED" | "FAILED" | "NOT RUN"; text: string }[];
}

/** Confirmation is tkt verified's comment on a pull request. */
export interface Confirmation {
	head: string;
	evidence: boolean;
	/** waived names the steps you skipped, and reason why. */
	waived?: number[];
	reason?: string;
	url: string;
	at_head: boolean;
	carried: boolean;
}

/** confirmedAt returns your confirmation of the steps when the next step
 * is the merge it allows. */
export function confirmedAt(row: Row | undefined): Confirmation | undefined {
	const c = row?.confirmed;
	return c && row?.next?.reason === "steps_passed" ? c : undefined;
}

/** accepted says you accepted the review as it is, for the row's head or
 * one only clean merges of the base separate from it. */
export function accepted(row: Row | undefined): boolean {
	const a = row?.accepted;
	return !!a && (a.at_head || a.carried);
}

/** autoMode names the mode tkt auto drives a ticket in, as /start and
 * /auto name it. A yolo ticket also approves its plans. */
export function autoMode(a: NonNullable<Row["auto"]>): "auto" | "auto-plan" | "yolo" {
	return a.yolo ? "yolo" : a.approve_plan ? "auto-plan" : "auto";
}

/** resumeAuto is the /auto line that starts a ticket's loop again in the
 * mode it had: on would drop auto-plan, and the yolo mark keeps a yolo
 * ticket one whatever the line says. */
export function resumeAuto(r: Row | undefined, id: string): string {
	return `/auto ${id} ${r?.auto?.approve_plan ? "auto-plan" : "on"}`;
}

/** findings says a verdict asks for changes, from the review bot or from
 * review-pr. */
export const findings = (verdict: string | undefined): boolean => verdict === "FINDINGS" || verdict === "CHANGES_REQUESTED";

/** verifiedAt returns the report when it counts for the row's head. */
export function verifiedAt(row: Row | undefined): Verification | undefined {
	const v = row?.verification;
	return v && (v.at_head || v.carried) ? v : undefined;
}

/** Unblocked is a ticket a merge unblocked that has no worktree yet: by is
 * the merged ticket whose finish-ticket named it. */
export interface Unblocked {
	ticket: string;
	by: string;
	at: string;
}

/** Incident is a status page that reports a problem with its service, as
 * tkt watch last read it: while one does, tkt watch and tkt auto start no
 * agent. */
export interface Incident {
	page: string;
	service: string;
	problem: string;
	url: string;
	since: string;
	/** ignored says tkt incidents --ignore lets agents start through it
	 * until it ends. */
	ignored?: boolean;
}

/** IncidentsResult is what tkt incidents prints. */
export interface IncidentsResult {
	incidents: Incident[];
	changed: boolean;
}

/** incidentText says what an incident holds back: nothing once ignored. */
export function incidentText(i: Incident): string {
	if (i.ignored) return `${i.service}: ${i.problem}. Ignored until it ends: tkt watch and tkt auto start agents anyway.`;
	return `${i.service}: ${i.problem}. tkt watch and tkt auto start no agent until it ends, or until /incidents ignore.`;
}

export interface LsResult {
	sources: { herdr: string; forge: string; fetch: string };
	/** watch says whether tkt watch keeps the repository's tickets moving. */
	watch?: { running: boolean; last_pass: string; error: string };
	rows: Row[];
	unblocked?: Unblocked[];
	incidents?: Incident[];
}

/** ChoresResult is what tkt chores prints: the repository's chores, each
 * with its prompt, its next and last slot, in UTC, whether its runs open a
 * pull request, and the run still open. */
export interface ChoresResult {
	repo: string;
	watch: { running: boolean };
	chores: { name: string; schedule: string; as: string; prompt: string; last: string; due: boolean; next: string; pr: boolean; runs: string[]; open: string }[];
}

/** PresetsResult is what tkt presets prints: the presets --as takes, the
 * default first, and the one tkt suggest runs on without --as, empty for
 * the default. */
export interface PresetsResult {
	presets: { name: string; harness: string; model?: string }[];
	suggest: string;
}

/** presetQuestion and presetOptions are what the chat asks when a start
 * names no preset. A label is the preset's name, since ask returns only the
 * label, and the first preset is the one a start without the answer gets. */
export function presetQuestion(ids: string[]): string {
	return `Which preset runs ${ids.join(", ")}?`;
}

export function presetOptions(r: PresetsResult): { label: string; description: string }[] {
	return r.presets.map((p, i) => ({ label: p.name, description: `${p.harness}, ${p.model || "its default model"}${i === 0 ? ", the default preset" : ""}` }));
}

/** choresText lists the chores for the chat, with times in local time. */
export function choresText(r: ChoresResult): string {
	if (r.chores.length === 0) return "No chore runs in this repository: a [chores.NAME] table in its .tkt/tkt.local.toml adds one.";
	const when = (at: string) => {
		const t = Date.parse(at);
		return Number.isNaN(t) ? "-" : new Date(t).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
	};
	const lines = r.chores.map((c) => `- ${c.name} (${c.schedule}): next ${when(c.next)}${c.open ? `; ${c.open} is still open, so that slot is skipped unless it merges first` : ""}${c.due ? "; a slot is due" : ""}`);
	if (!r.watch.running) lines.push("tkt watch does not run for this repository, so no chore runs on schedule.");
	return lines.join("\n");
}

/** rowsOf takes tkt ls's rows from a result, or from the partial result an
 * error carries when the forge failed. */
export function rowsOf(env: Envelope<LsResult>): Row[] | undefined {
	if (env.ok && env.result) return env.result.rows;
	const rows = env.error?.details?.rows;
	return Array.isArray(rows) ? (rows as Row[]) : undefined;
}

/** incidentsOf takes what the status pages report from tkt ls's result,
 * or from the error a failed forge read gives, which may be the incident. */
export function incidentsOf(env: Envelope<LsResult>): Incident[] {
	if (env.ok && env.result) return env.result.incidents ?? [];
	const incs = env.error?.details?.incidents;
	return Array.isArray(incs) ? (incs as Incident[]) : [];
}

/** UpdateResult is what tkt update prints. dev says tkt is a development
 * build, which only --force replaces. */
export interface UpdateResult {
	from: string;
	to: string;
	path: string;
	available: boolean;
	dev: boolean;
	updated: boolean;
	next?: string;
}

/** updateNotice returns the release /update would install, or undefined
 * when there is none to suggest. A development build gets no suggestion:
 * /update does not replace it. */
export function updateNotice(r: UpdateResult): string | undefined {
	return r.available && !r.dev && !r.updated ? r.to : undefined;
}

/** versionText says which tkt and pi a chat runs, from what tkt agent set
 * when it started the chat, and whether the tkt at bin is another one now,
 * as after tkt update or a new build. installed is "" when that tkt did not
 * answer. */
export function versionText(running: string, pi: string, installed: string, bin: string): string {
	const runs = running ? `This chat runs tkt ${running}${pi ? `, with pi ${pi}` : ""}.` : "This chat does not know its tkt version.";
	if (!installed) return `${runs} The tkt at ${bin} did not say its version.`;
	if (installed === running) return `${runs} It is the tkt at ${bin}.`;
	return `${runs} The tkt at ${bin} is ${installed} now: quit, then run tkt agent --continue to move this chat to it.`;
}

/** stepText says what a step of tkt auto does, as tkt auto --once reports
 * it; a sync step has no stage. */
export function stepText(did: { action: string; stage?: string }): string {
	switch (did.action) {
		case "approve":
			return "approving the plan";
		case "start":
			return "starting";
		case "sync":
			return "merging the base";
	}
	return `running ${did.stage ?? did.action}`;
}

/** MergeResult is what tkt merge prints: merging (finish-ticket got the
 * merge line), ordered (tkt watch sends it once nothing waits: waits says
 * on what), cancelled, skipped (it went to the back of the merge queue), or
 * none, with sent saying when finish-ticket last got the line, and place
 * the order's place in the merge queue. */
export interface MergeResult {
	ticket: string;
	pr: number;
	head: string;
	verified?: string;
	steps: number[];
	waived?: number[];
	action: "merging" | "ordered" | "cancelled" | "skipped" | "none";
	waits?: "sync" | "review" | "bot" | "checks" | "turn" | "queue" | "";
	after?: string;
	place?: number;
	sent?: string;
}

/** SuggestResult is what tkt suggest prints: the tab and pane where the
 * agent runs, and the prompt it got; count is 0 for a request. tkt suggest
 * --show adds what the agent said since that prompt. */
export interface SuggestResult {
	count: number;
	prompt: string;
	tab: string;
	pane: string;
	preset: string;
	started?: string;
	agent_status?: string;
	source?: string;
	message?: string;
	at?: string;
}

/** mergeText says what tkt merge did, for the chat. */
export function mergeText(r: MergeResult): string {
	if (r.action === "ordered") {
		// A head the steps did not run on came from a clean sync; on the
		// head they ran on, only the review bot cleared it.
		const once = {
			sync: "tkt watch merged its base and a review cleared the new head; your steps carry over the clean merge",
			review: r.verified && r.verified !== r.head ? "a review clears the head a sync made; your steps carry over the clean merge" : "review-pr, which tkt watch starts, clears its head, since finish-ticket merges on review-pr's verdict",
			bot: "the review bot clears the head a sync made; your steps carry over the clean merge",
			turn: `${r.after || "the other ticket"} merged first, since one merge goes at a time`,
			queue: `${r.after} merged, as it is ${ordinal(r.place ?? 0)} in the merge queue; it syncs once it reaches the front`,
			checks: "its checks pass",
			"": "its checks pass",
		}[r.waits ?? ""];
		return `${r.ticket} merges once ${once}: tkt watch sends finish-ticket the merge line then. The board shows it in the merge queue.`;
	}
	if (r.action === "skipped") return `${r.ticket} went to the back of the merge queue, ${ordinal(r.place ?? 0)}, so the ones behind it go first. Its merge order stands; /queue cancel ${r.ticket} drops it.`;
	if (r.action === "cancelled") return r.sent ? `${r.ticket} has no merge order now. finish-ticket got the merge line at ${r.sent}; to stop it, tell its agent in the ticket's tab.` : `${r.ticket} has no merge order now.`;
	if (r.action === "none") return r.sent ? `${r.ticket} has no merge order: finish-ticket got the merge line at ${r.sent}. To stop it, tell its agent in the ticket's tab.` : `${r.ticket} has no merge order.`;
	return `${r.ticket}: finish-ticket merges pull request #${r.pr} in a fresh session in its tab. Once it ends with Status: DONE, /done ${r.ticket} removes the ticket when you finish with it.`;
}

/** ordinal writes a place for people: 1st, 2nd, 3rd, 4th, 11th. */
export function ordinal(n: number): string {
	const t = n % 100;
	const suffix = t >= 11 && t <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
	return `${n}${suffix}`;
}

/** ago renders milliseconds for people: 45s, 12m, 3h, 2d. */
export function ago(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
	return `${Math.floor(s / 86400)}d`;
}

/** Stamp is a time in the chat: when a prompt reached the model, or, with
 * took, when the answer was done and how long the run took. */
export interface Stamp {
	at: number;
	took?: number;
}

/** stampText renders a stamp in local time, with the date when it falls on
 * another day than now, as in a chat resumed later. */
export function stampText(s: Stamp, now: number): string {
	const d = new Date(s.at);
	let at = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
	if (d.toDateString() !== new Date(now).toDateString()) at = `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${at}`;
	return s.took === undefined ? at : `${at}  ${ago(s.took)}`;
}

/** since returns how long ago an RFC 3339 time was, or "" when unknown. */
export function since(at: string, now: number): string {
	const t = Date.parse(at);
	return Number.isNaN(t) ? "" : ago(now - t);
}

/** normalizeId turns "acm-12", "ACM 12" or "12" into "ACM-12", given the
 * tracker's key; anything else comes back as it is, upper-cased. */
export function normalizeId(raw: string, key: string): string {
	const s = raw.trim().toUpperCase();
	const m = s.match(/^([A-Z][A-Z0-9]*)?[-_ ]?(\d+)$/);
	if (m && key && (!m[1] || m[1] === key)) return `${key}-${Number(m[2])}`;
	return s;
}

/** idOf turns what a person typed into an id: one on the board, matched
 * without case, since a chore run's id is its branch and keeps its case; a
 * ticket id, given the tracker's key; or else the text as typed, as for a
 * run that is gone from the board but not from the history. */
export function idOf(raw: string, rows: Row[], key: string): string {
	const r = rows.find((x) => x.ticket.toLowerCase() === raw.trim().toLowerCase());
	if (r) return r.ticket;
	const id = normalizeId(raw, key);
	const m = id.match(/^([A-Z][A-Z0-9]*)-\d+$/);
	return m && (!key || m[1] === key) ? id : raw.trim();
}

/** idsIn reads the ids in a person's text: tickets and their ranges, such
 * as ACM-12 to ACM-15, and chore runs by their branch. */
export function idsIn(text: string, rows: Row[], key: string): string[] {
	const out = expandIds(text, key);
	for (const w of text.split(/[\s,]+/)) {
		if (!w || /^\d+$/.test(w) || /^(to|through|and)$/i.test(w)) continue;
		const id = idOf(w, rows, key);
		if (!/^[A-Z][A-Z0-9]*-\d+$/.test(id) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) && !out.includes(id)) out.push(id);
	}
	return out;
}

/** keyOf finds the tracker key that ticket ids share, such as ACM. */
export function keyOf(ids: string[]): string {
	for (const id of ids) {
		const m = id.match(/^([A-Z][A-Z0-9]*)-\d+$/);
		if (m) return m[1];
	}
	return "";
}

/** keyFromTracker reads the tracker key from the "- Ticket ids:" line of
 * docs/agents/issue-tracker.md, the way tkt does, so ids work before any
 * ticket has a worktree. */
export function keyFromTracker(text: string): string {
	const line = text.split("\n").find((l) => l.startsWith("- Ticket ids:"));
	const m = line?.match(/`\^([A-Za-z][A-Za-z0-9]*)-/);
	return m ? m[1].toUpperCase() : "";
}

/** expandIds reads ticket ids from text: single ids and ranges such as
 * "ACM-12 to ACM-15" or "ACM-12..15". */
export function expandIds(text: string, key: string): string[] {
	const out: string[] = [];
	const add = (id: string) => {
		if (!out.includes(id)) out.push(id);
	};
	const k = key || "[A-Z][A-Z0-9]*";
	const range = new RegExp(`\\b(${k})[- ]?(\\d+)\\s*(?:to|through|-|\\.\\.)\\s*(?:\\1[- ]?)?(\\d+)\\b`, "gi");
	let rest = text;
	for (const m of text.matchAll(range)) {
		const lo = Number(m[2]);
		const hi = Number(m[3]);
		if (hi >= lo && hi - lo < 50) {
			for (let n = lo; n <= hi; n++) add(`${m[1].toUpperCase()}-${n}`);
			rest = rest.replace(m[0], " ");
		}
	}
	for (const m of rest.matchAll(new RegExp(`\\b(${k})[- ]?(\\d+)\\b`, "gi"))) add(`${m[1].toUpperCase()}-${Number(m[2])}`);
	return out;
}

/** mentions reports whether a person's message names the ticket, as an id
 * or, with the tracker key known, as its bare number. */
export function mentions(text: string, ticket: string): boolean {
	const m = ticket.match(/^([A-Z][A-Z0-9]*)-(\d+)$/);
	if (!m) return text.toUpperCase().includes(ticket.toUpperCase());
	return new RegExp(`(^|[^A-Za-z0-9])(${m[1]}[- ]?)?0*${m[2]}([^0-9]|$)`, "i").test(text);
}

/** typedMatches says whether what you typed is the text a typed question
 * asks for, ignoring case and the spaces around it. */
export function typedMatches(typed: string, expect: string): boolean {
	return expect.trim() !== "" && typed.trim().toLowerCase() === expect.trim().toLowerCase();
}
