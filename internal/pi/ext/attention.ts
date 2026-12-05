// Which tickets need you right now. tkt ls says where each ticket stands, and
// this turns that into a short item for the board, or nothing, with the
// answers /inbox offers for it. Items are worked out again on every read, so
// an item goes away as soon as its ticket moves on.

import { resumeAuto, type Row, type Unblocked, verifiedAt } from "./model.ts";
import { stepsText } from "./report.ts";

export type AttentionKind = "plan" | "question" | "blocked" | "check" | "ready" | "merge" | "merged" | "next" | "paused" | "stalled" | "failed" | "unblocked" | "chore";

export interface Attention {
	/** key is the same while the ticket stays in the same situation, so a
	 * notification goes out once. */
	key: string;
	ticket: string;
	kind: AttentionKind;
	/** title is a few words for the board. */
	title: string;
	/** text is the full line, with the commands that act on it. */
	text: string;
	/** web is the line the web page shows beside the item's buttons: no id,
	 * since the card names the ticket, and no commands, since the buttons
	 * are the commands. */
	web: string;
	/** byAuto marks an item of a ticket that tkt auto drives, or that tkt
	 * watch paused on; both notify by themselves. */
	byAuto: boolean;
	/** offers are the answers the item's situation calls for, such as one
	 * more fix run; /inbox puts them before its kind's usual answers. */
	offers?: Choice[];
	/** chore marks an item of a chore's run, which tkt auto does not drive
	 * and which has no plan to approve. */
	chore?: boolean;
	/** parked marks a blocked ticket's item: it notifies once, then waits in
	 * the board's Blocked column, out of what needs you. */
	parked?: boolean;
	/** later are answers that come after the usual ones, such as accepting
	 * a review's findings instead of fixing them. */
	later?: Choice[];
}

/** Choice is one answer /inbox offers for an item. do names the action, and
 * stage is the stage a run starts. */
export interface Choice {
	label: string;
	description?: string;
	do: "approve" | "approve_auto" | "show" | "reply" | "peek" | "dismiss" | "check" | "next" | "done" | "auto_on" | "auto_off" | "run" | "resume" | "start" | "start_auto_plan" | "start_manual" | "accept";
	stage?: string;
}

const look: Choice[] = [
	{ label: "Peek at the agent's screen", do: "peek" },
	{ label: "Show its last message", do: "show" },
];
const dismiss: Choice = { label: "Dismiss", do: "dismiss" };

/** usual holds each kind's answers, whatever the situation. */
const usual: Record<AttentionKind, Choice[]> = {
	plan: [
		{ label: "Approve", do: "approve" },
		{ label: "Approve and go auto", description: "tkt auto then drives it until it is reviewed clean.", do: "approve_auto" },
		{ label: "Show the plan", do: "show" },
		{ label: "Ask for changes", do: "reply" },
	],
	question: [...look, dismiss],
	check: [...look, dismiss],
	blocked: [...look, dismiss],
	paused: [...look, dismiss],
	ready: [{ label: "Open the checklist", do: "check" }, dismiss],
	merge: [{ label: "Merge it", description: "/check asks once more, then tkt merge hands it to finish-ticket.", do: "check" }, dismiss],
	chore: [{ label: "Show its last message", do: "show" }, dismiss],
	next: [
		{ label: "Continue", do: "next" },
		{ label: "Show its last message", do: "show" },
		{ label: "Hand it to tkt auto", description: "tkt auto takes this step and drives it until it is reviewed clean.", do: "auto_on" },
	],
	merged: [{ label: "Remove it (tkt done)", do: "done" }],
	stalled: [
		{ label: "Resume tkt auto", do: "auto_on" },
		{ label: "Turn auto off", description: "Clears its auto mark, so you drive it yourself.", do: "auto_off" },
		dismiss,
	],
	failed: [dismiss],
	unblocked: [
		{ label: "Start it", description: "start-ticket plans it; once you approve the plan, tkt auto drives it to human verification.", do: "start" },
		{ label: "Start it in auto-plan", description: "tkt auto approves the plan too, and drives it until it is reviewed clean.", do: "start_auto_plan" },
		{ label: "Start it manually", description: "start-ticket plans it, and you drive each step.", do: "start_manual" },
		dismiss,
	],
};

/** ticketOnly are the answers that need a ticket: tkt auto drives tickets
 * only, and a chore's run has no plan. */
const ticketOnly = new Set<Choice["do"]>(["approve", "approve_auto", "auto_on", "auto_off"]);

/** choicesOf lists the answers /inbox offers for an item: its situation's
 * first, so Enter takes the step that moves the ticket on, then its kind's. */
export function choicesOf(a: Attention): Choice[] {
	return [...(a.offers ?? []), ...usual[a.kind], ...(a.later ?? [])].filter((c) => !(a.chore && ticketOnly.has(c.do)));
}

const reply: Choice = { label: "Reply to the agent", description: "Type what to tell it; it reads the text as a new prompt.", do: "reply" };
const resume: Choice = { label: "Bring the agent back", description: "tkt resume relaunches its newest session.", do: "resume" };
const review: Choice = { label: "Run review-pr instead", description: "review-pr reviews the head in a fresh session.", do: "run", stage: "review" };
const accept: Choice = { label: "Accept the review as it is", description: "Its findings stay as they are, for the reason you give; the head goes on to human verification.", do: "accept" };

/** acceptable offers accepting the review when the next step addresses
 * its findings. */
const acceptable = (row: Row): Choice[] => (row.next?.reason === "findings" && !row.chore ? [accept] : []);

/** rerun offers the stage tkt ls's next step runs, or nothing when the step
 * runs none. */
function rerun(row: Row, label: (stage: string) => string, description: string): Choice[] {
	const v = row.next?.argv;
	const stage = v?.length === 4 && v[1] === "run" ? v[3] : "";
	return stage ? [{ label: label(stage), description, do: "run", stage }] : [];
}

/** The next steps tkt watch takes by itself while it runs. It reviews too,
 * but only the head a sync made for a merge order. */
const watchTakes = new Set(["base_moved", "checks_fail", "merge_due", "sync_failed_fix"]);
const watchTakesFor = (row: Row, reason: string) => watchTakes.has(reason) || (reason === "needs_review" && !!row.merge);

/** The next steps of a manual ticket that wait for your go. */
const nextSteps: Record<string, string> = {
	needs_review: "the pull request waits for review-pr",
	findings: "the review has findings to address",
	base_moved: "the base moved; tkt sync merges it",
	checks_fail: "the checks fail",
	qa_failed: "human verification failed",
	verify_failed: "verify-pr found a step that fails",
	merge_due: "the checks passed, and its merge order is due",
	sync_failed_fix: "the sync failed; tkt sync hands it to a fresh session",
};

/** attentionOf says whether a ticket needs you now. It says nothing while a
 * job for the ticket runs, and nothing while a tkt auto loop drives it,
 * unless the loop paused for you. A ticket on hold still shows what its
 * agent needs, such as a plan or a question, but no step to take: you put
 * it there to wait. */
export function attentionOf(row: Row, inFlight: boolean, watching = false): Attention | undefined {
	if (inFlight) return undefined;
	const id = row.ticket;
	const a = row.auto;
	const reason = row.next?.reason ?? "";
	const base = [id, row.phase, row.pr?.head ?? "", row.last_status, reason].join("|");
	// A pause's own reason is part of its situation. A plan or a question
	// is the same item whoever waits on it, so a loop that pauses on the
	// hold you set does not announce the plan again.
	const keyOf = (kind: AttentionKind) => (kind === "paused" ? `${kind}|${base}|${a?.paused ?? ""}|${a?.why ?? ""}` : `${kind}|${base}`);
	const item = (kind: AttentionKind, title: string, text: string, web: string, byAuto = false, offers?: Choice[]): Attention => ({ key: keyOf(kind), ticket: id, kind, title, text, web, byAuto, offers, chore: !!row.chore });
	if (row.phase === "merged" && a?.stop === "post_merge_failed") return item("failed", "post-merge CI failed", `${id} merged in yolo, but the checks on the base failed after it. /show ${id} for finish-ticket's report; tkt leaves the ticket as it is.`, "Merged in yolo, but the checks on the base failed after it. finish-ticket's report is its last message; tkt leaves the ticket as it is.");
	// finish-ticket goes on after the merge, with the tracker and the checks
	// on the base, so the ticket waits until its agent is done.
	if (row.phase === "merged" && (row.agent?.status === "working" || (row.agent?.background ?? 0) > 0)) return undefined;
	if (row.phase === "merged") return item("merged", "merged", `${id} is merged. Say "remove it", or /done ${id}.`, "Merged. Remove it to close its tabs and its worktree.");
	// A pull request closed without merging rejected the work; tkt watch
	// removes the ticket, and the tracker is yours to move.
	if (row.phase === "closed" && !row.chore) {
		const pr = row.pr ? `pull request #${row.pr.number}` : "its pull request";
		return watching ? undefined : item("merged", "closed", `${id}: ${pr} was closed without merging. /done ${id} removes the ticket; move it in the tracker yourself.`, `${cap(pr)} was closed without merging. Remove the ticket, and move it in the tracker yourself.`);
	}
	// A ticket that waits on something outside it sits in the Blocked
	// column: one you put on hold says nothing, and one whose agent stopped
	// with Status: BLOCKED tells you once why.
	if (row.phase === "blocked") {
		if (row.hold) return undefined;
		const why = row.blocked_reason ? `: ${row.blocked_reason}` : "";
		return { ...item("blocked", "blocked", `${id} is blocked${why}. Reply to its agent once that clears.`, `Blocked${why}. Reply to its agent once that clears.`, !!a?.running, [reply]), parked: true };
	}
	if (a?.running && !row.hold) {
		// A pause stays in the loop's state until its next look. Once the
		// agent works again, you acted, such as approving the plan.
		if (a.paused && row.agent?.status === "working") return undefined;
		if (a.paused) return paused(row, item);
		// The loop runs verify-pr itself; it stops when the steps need you.
		if (row.phase === "ready_for_human" && reason !== "needs_verify") return item("ready", "ready to verify", readyText(row), true);
		if (row.phase === "ready_to_merge") return item("merge", "ready to merge", readyToMergeText(row), true);
		return undefined;
	}
	// A running tkt watch starts such a loop again by itself.
	if (a?.wanted && !row.hold && !watching) return item("stalled", "auto stalled", `${id} is marked for auto, but no tkt auto loop drives it. ${resumeAuto(row, id)} resumes it.`, "Marked for auto, but no tkt auto loop drives it. Resume tkt auto, or turn auto off.");
	if (row.watch?.paused) return watchPaused(row, item);
	if (row.chore) {
		// No skill reviews, fixes or merges a pull request without a ticket,
		// so a chore's run comes to you where a ticket's goes on.
		const pr = row.pr ? `pull request #${row.pr.number}` : "pull request";
		switch (reason) {
			case "chore_ready":
				return item("chore", "ready to merge", `${id}: chore ${row.chore}'s ${pr} is ready. Review it and merge it yourself; /done ${id} removes the run after the merge.`, `Chore ${row.chore}'s ${pr} is ready. Review it and merge it yourself, then remove the run.`);
			case "chore_findings":
				return item("chore", "review found something", `${id}: the review found something on chore ${row.chore}'s ${pr}. Read it, then tell its agent what to fix, or merge it as it is.`, `The review found something on chore ${row.chore}'s ${pr}. Read it, then tell its agent what to fix, or merge it as it is.`, false, [reply]);
			case "no_changes":
				return watching ? undefined : item("merged", "nothing to merge", `${id}: chore ${row.chore} ended with nothing to merge. /done ${id} removes the run.`, `Chore ${row.chore} ended with nothing to merge. Remove the run.`);
			case "closed":
				return watching ? undefined : item("merged", "closed", `${id}: you closed chore ${row.chore}'s ${pr}. /done ${id} removes the run.`, `You closed chore ${row.chore}'s ${pr}. Remove the run.`);
			case "no_agent":
				if (row.next?.argv?.[1] === "chore") return item("check", "did not start", `${id}: the run of chore ${row.chore} stopped before its agent got the prompt. /chores run ${row.chore} goes on with it, or /done ${id} drops it.`, `The run of chore ${row.chore} stopped before its agent got the prompt. Run the chore again from Chores, or remove the run.`);
		}
	}
	switch (row.phase) {
		case "awaiting_approval":
			return item("plan", "plan ready", planText(id), planWeb);
		case "ready_for_human":
			return item("ready", "ready to verify", readyText(row), readyWeb(row));
		case "ready_to_merge":
			return item("merge", "ready to merge", readyToMergeText(row), readyToMergeWeb(row));
		case "no_agent":
			return item("check", "no agent", `${id}: no agent runs in its worktree. tkt resume ${id} brings it back.`, "No agent runs in its worktree. Relaunch brings it back.", false, [resume]);
		case "needs_you":
			return byReason(row, reason, item);
	}
	const step = nextSteps[reason];
	if (step && row.agent?.status !== "working" && !row.hold && !(watching && watchTakesFor(row, reason))) {
		return { ...item("next", step, `${id}: ${step}. /next ${id}, or say "continue ${id}".`, `${cap(step)}. Continue takes the step.`), later: acceptable(row) };
	}
	return undefined;
}

type Make = (kind: AttentionKind, title: string, text: string, web: string, byAuto?: boolean, offers?: Choice[]) => Attention;

/** paused words a tkt auto pause. The loop goes on by itself once the
 * ticket moves, so each line says what moves it. */
function paused(row: Row, item: Make): Attention {
	const id = row.ticket;
	const a = row.auto!;
	switch (a.paused) {
		case "needs_you":
			return byReason(row, a.why || row.next?.reason || "", item, true);
		case "plan_awaits_approval":
			return item("plan", "plan ready", `${planText(id)} tkt auto goes on after it.`, `${planWeb} tkt auto goes on after it.`, true);
		case "bot_silent":
			return item("paused", "review bot silent", `${id}: the review bot has not reviewed the head. Check its job in CI; tkt auto goes on when it posts.`, "The review bot has not reviewed the head. Check its job in CI; tkt auto goes on when it posts.", true, row.ci_review ? [] : [review]);
		case "round_limit": {
			// tkt run leaves the loop's round count alone, so the loop takes
			// the run's outcome and pauses here again if the ticket still
			// needs a fix.
			const more = rerun(row, (s) => `Run ${s} once more`, "One more fix run in a fresh session. tkt auto goes on after it, and pauses again if it still needs a fix.");
			return item("paused", "max rounds reached", `${id}: tkt auto paused after [auto] max_rounds fix runs. Read the review, then say what to do.`, `tkt auto paused after ${a.rounds} fix run${a.rounds === 1 ? "" : "s"}, the [auto] max_rounds limit. Read the review, then say what to do.`, true, [...more, ...acceptable(row)]);
		}
		case "no_progress": {
			const again = rerun(row, (s) => `Run ${s} again`, "The same step in a fresh session. tkt auto goes on if it changes something.");
			return item("paused", "no progress", `${id}: the last step changed nothing on the same head. /show ${id} for what the agent said.`, "The last step changed nothing on the same head. Its last message says what the agent saw.", true, [...again, ...acceptable(row)]);
		}
		case "agent_missing":
			return item("paused", "no agent", `${id}: no agent runs in its worktree. tkt resume ${id} brings it back, and tkt auto goes on.`, "No agent runs in its worktree. Relaunch brings it back, and tkt auto goes on.", true, [resume]);
		case "sync_failed":
			return item("paused", "sync failed", `${id}: tkt sync cannot merge the base${a.note ? `: ${a.note}` : ""}. tkt auto tries again at each look, and goes on once it can.`, `tkt sync cannot merge the base${a.note ? `: ${a.note}` : ""}. tkt auto tries again at each look, and goes on once it can.`, true);
	}
	return item("paused", "auto paused", `${id}: tkt auto paused (${a.paused}). /peek ${id} shows its screen.`, `tkt auto paused (${a.paused}). Peek at its screen for why.`, true);
}

/** watchPaused words a tkt watch pause. watch notified already, and goes on
 * once the ticket moves, such as after a run you start here. */
function watchPaused(row: Row, item: Make): Attention {
	const id = row.ticket;
	const w = row.watch!;
	if (w.paused === "round_limit") {
		const more = rerun(row, (s) => `Run ${s} once more`, "One more fix run in a fresh session.");
		return item("paused", "max rounds reached", `${id}: tkt watch reached [auto] max_rounds fix runs since the plan's approval. Read the review, then say what to do.`, "tkt watch reached the [auto] max_rounds fix runs since the plan's approval. Read the review, then say what to do.", true, [...more, ...acceptable(row)]);
	}
	const again = rerun(row, (s) => `Run ${s} again`, "The same step in a fresh session.");
	const kind = w.last.slice(0, Math.max(0, w.last.indexOf("@")));
	const step = kind.startsWith("run:") ? `ran ${kind.slice(4)}` : (watchSteps[kind] ?? "took a step");
	return item("paused", "no progress", `${id}: tkt watch ${step} on this head, and nothing changed. /show ${id} for what the agent said.`, `tkt watch ${step} on this head, and nothing changed. Its last message says what the agent saw.`, true, again);
}

/** watchSteps words the steps tkt watch takes with no agent. */
const watchSteps: Record<string, string> = { "sync:": "tried to merge the base", "done:": "tried to remove it" };

function byReason(row: Row, reason: string, item: Make, byAuto = false): Attention {
	const id = row.ticket;
	const after = byAuto ? " tkt auto goes on after it." : "";
	if (row.launch === "not_ready" || row.launch === "prompt_uncertain") {
		return item("check", "did not start", `${id}: the agent did not start cleanly. /peek ${id}, then fix it in its tab.`, "The agent did not start cleanly. Peek at its screen, then fix it in its tab.", byAuto);
	}
	switch (reason) {
		case "agent_blocked":
			return item("question", "asks a question", `${id}: the agent asks a question. /peek ${id} shows it; answer in its tab.${after}`, `The agent asks a question. Peek at its screen, and answer it in its tab.${after}`, byAuto);
		case "status_blocked":
			return item("blocked", "Status: BLOCKED", `${id}: the agent stopped with Status: ${row.last_status || "BLOCKED"}. /show ${id} for its reason.${after}`, `The agent stopped with Status: ${row.last_status || "BLOCKED"}. Its last message says why.${after}`, byAuto, [reply]);
		case "review_awaits_approval":
			return item("check", "review draft waits", `${id}: review-pr waits for you to post or drop its draft, in its tab.${after}`, `review-pr waits for you to post or drop its draft, in its tab.${after}`, byAuto, [reply]);
		case "bot_silent":
			return item("paused", "review bot silent", `${id}: the review bot has not reviewed the head. Check its job in CI.`, "The review bot has not reviewed the head. Check its job in CI.", byAuto, row.ci_review ? [] : [review]);
		case "fix_blocked":
			return item("question", "the fix asks", `${id}: the session fixing it in a split asks a question. Answer it in pane ${row.fix?.pane ?? "its split"}.${after}`, `The session fixing it in a split asks a question. Answer it in pane ${row.fix?.pane ?? "its split"}.${after}`, byAuto);
		case "fix_stopped":
			return item("blocked", `fix: ${row.fix?.last_status || "stopped"}`, `${id}: the session fixing ${row.fix?.stage || "it"} in a split stopped with Status: ${row.fix?.last_status || "BLOCKED"}. Read why in pane ${row.fix?.pane ?? "its split"}.${after}`, `The session fixing ${row.fix?.stage || "it"} in a split stopped with Status: ${row.fix?.last_status || "BLOCKED"}. Read why in pane ${row.fix?.pane ?? "its split"}.${after}`, byAuto);
		case "ready_no_pr": {
			const gone = row.chore ? `If it needed no change, /done ${id}` : `If the ticket needed no code, move it in the tracker and /drop ${id}`;
			const goneWeb = row.chore ? "If it needed no change, remove the run" : "If the ticket needed no code, move it in the tracker and drop it";
			return item("check", "no pull request", `${id}: the agent ended with Status: READY_FOR_REVIEW, but the branch has no pull request, so nothing waits for a review. /show ${id} for its report. ${gone}; if not, ask the agent to open the pull request.${after}`, `The agent ended with Status: READY_FOR_REVIEW, but the branch has no pull request, so nothing waits for a review. Its last message has its report. ${goneWeb}; if not, ask the agent to open the pull request.${after}`, byAuto, [reply]);
		}
		case "verify_incomplete":
			return item("paused", "verification incomplete", `${id}: verify-pr could not run every step, so the yolo run cannot merge it. /check ${id} shows the rest; run them, and merge it yourself.`, "verify-pr could not run every step, so the yolo run cannot merge it. The checklist shows the rest; run them, and merge it yourself.", byAuto);
	}
	if (row.last_status) {
		return item("check", `stopped: ${row.last_status}`, `${id}: the agent stopped with Status: ${row.last_status}, which tkt does not act on here. /show ${id} for what it said.${after}`, `The agent stopped with Status: ${row.last_status}, which tkt does not act on here. Its last message says why.${after}`, byAuto, [reply]);
	}
	return item("check", "stopped, no status", `${id}: the agent stopped without a status line. /show ${id} for what it said.${after}`, `The agent stopped without a status line. Its last message says what it did.${after}`, byAuto, [reply]);
}

function planText(id: string): string {
	return `${id}: the plan is ready. /show ${id} to read it, /approve ${id} to go on, or say what to change.`;
}

/** planWeb is a plan's line on the web page. */
const planWeb = "The plan is ready. Read it, approve it, or tell the agent what to change.";

/** cap starts a line with a capital letter. */
function cap(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

function readyToMergeWeb(row: Row): string {
	const pr = row.pr ? `pull request #${row.pr.number}` : "its pull request";
	const head = row.confirmed?.head.slice(0, 7) ?? "its head";
	const waived = row.confirmed?.waived ?? [];
	const state = waived.length ? `${stepsText(waived)} skipped, the other human verification steps passed on ${head}` : `every human verification step passed on ${head}`;
	return `${cap(state)}, and ${pr} waits for your word to merge.`;
}

function readyWeb(row: Row): string {
	const pr = row.pr ? `Pull request #${row.pr.number}` : "The pull request";
	switch (verifiedAt(row)?.verification) {
		case "PASSED":
			return `${pr} passed every human verification step in verify-pr. The checklist shows its evidence, and merges once you confirm it.`;
		case "INCOMPLETE":
			return "verify-pr could not run every human verification step. The checklist starts with the ones it passed, and merges once the rest pass.";
	}
	if (row.next?.reason === "needs_verify") return `${pr} waits for verify-pr. The checklist starts it, or walks the steps yourself.`;
	return `${pr} is ready for human verification. The checklist walks the steps, and merges once they all pass.`;
}

function readyToMergeText(row: Row): string {
	const id = row.ticket;
	const pr = row.pr ? ` pull request #${row.pr.number}` : " its pull request";
	const head = row.confirmed?.head.slice(0, 7) ?? "its head";
	const waived = row.confirmed?.waived ?? [];
	const state = waived.length ? `${stepsText(waived)} skipped, the other human verification steps passed on ${head}` : `every human verification step passed on ${head}`;
	return `${id}: ${state}, and${pr} waits for your word to merge. /check ${id} merges it.`;
}

function readyText(row: Row): string {
	const id = row.ticket;
	const pr = row.pr ? ` Pull request #${row.pr.number}` : " The pull request";
	switch (verifiedAt(row)?.verification) {
		case "PASSED":
			return `${id}:${pr} passed every human verification step in verify-pr. /check ${id} shows its evidence, and merges once you confirm it.`;
		case "INCOMPLETE":
			return `${id}: verify-pr could not run every human verification step. /check ${id} starts with the ones it passed, and merges once the rest pass.`;
	}
	if (row.next?.reason === "needs_verify") return `${id}:${pr} waits for verify-pr. /check ${id} starts it, or walks the steps yourself.`;
	return `${id}:${pr} is ready for human verification. /check ${id} walks the steps, and merges once they all pass.`;
}

/** unblockedOf offers to start a ticket a merge unblocked: finish-ticket
 * said its blockers are all done, and it has no worktree yet. */
export function unblockedOf(u: Unblocked): Attention {
	const text = `${u.ticket} is unblocked: ${u.by} merged, and its blockers are all done. /start ${u.ticket} starts it.`;
	const web = `Unblocked: ${u.by} merged, and its blockers are all done.`;
	return { key: `unblocked|${u.ticket}|${u.by}`, ticket: u.ticket, kind: "unblocked", title: "unblocked", text, web, byAuto: false };
}

/** sound picks the herdr notification sound for an item. */
export function sound(a: Attention): "done" | "request" {
	return a.kind === "ready" || a.kind === "merge" || a.kind === "merged" || a.kind === "unblocked" || a.kind === "chore" ? "done" : "request";
}
