// What the tools and the slash commands do. Slow work goes to the hub's
// jobs, so an action returns at once and says the work is queued; quick
// steps, such as typing into a session, wait for tkt and say what happened.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Attention, choicesOf } from "./attention.ts";
import { type Hub, reasonOf } from "./hub.ts";
import { autoArgs, type StartMode, startReply } from "./jobs.ts";
import { type ChoresResult, choresText, type Envelope, type MergeResult, mergeText, confirmedAt, type IncidentsResult, incidentText, presetOptions, presetQuestion, type PresetsResult, stepText, type SuggestResult, type UpdateResult, verifiedAt, type Verification, versionText } from "./model.ts";
import { fixPrompt, type HistoryResult, historyText, marked, statsText, stepsText, tally, type Mark, type StatsResult, type Waiver, withEvidence } from "./report.ts";
import { ask, checklist, confirm, editor, input, typed } from "./dialog.ts";
import { peek, type Step } from "./ui.ts";

/** Mode is how a ticket starts: manual drives nothing; auto, the default,
 * has tkt auto take over once you approve the plan; auto-plan also
 * approves the plan; yolo also merges, with nobody watching. */
export type Mode = StartMode;

/** start starts tickets in the background: manual ones with tkt start,
 * the others with a tkt auto loop that starts the ticket itself. For auto
 * modes it runs a dry run first, so a refusal such as a loop already
 * driving the ticket or an unknown preset fails here instead of inside a
 * detached process. as picks a preset from config.toml or the .tkt files,
 * such as one that runs another model. */
export async function start(hub: Hub, ids: string[], mode: Mode, as = ""): Promise<string> {
	if (mode === "manual") {
		for (const id of ids) hub.add({ ticket: id, label: "start", args: ["start", id, "--manual", ...(as ? ["--as", as] : [])] });
		return startReply(ids, [], mode, as);
	}
	const approvePlan = mode === "auto-plan";
	const yolo = mode === "yolo";
	const checks = await Promise.all(
		ids.map(async (id) => {
			if (hub.isStarting(id)) return { id, refused: `${id} is already starting.` };
			const env = await hub.tkt(autoArgs(id, approvePlan, as, yolo, ["--once", "--dry-run"]));
			return env.ok ? { id } : { id, refused: failure(id, env) };
		}),
	);
	const ok = checks.filter((c) => !c.refused).map((c) => c.id);
	const refused = checks.filter((c) => c.refused).map((c) => c.refused!);
	for (const id of ok) hub.startAuto(id, approvePlan, as, yolo);
	return startReply(ok, refused, mode, as);
}

/** PresetPick is the preset a start runs on, "" for the default. stop says
 * why nothing should start; asked says the chat put the question. */
export interface PresetPick {
	as: string;
	asked: boolean;
	stop?: string;
}

/** pickPreset asks which preset runs tickets that have not started, unless
 * as already names one. A ticket with a row keeps the preset it started on,
 * and a single preset leaves nothing to choose. Without a UI, the default
 * stands. A failed read stops the start rather than take the default: the
 * same settings would fail the start too. */
export async function pickPreset(hub: Hub, ctx: ExtensionContext, ids: string[], as = ""): Promise<PresetPick> {
	if (as || !ctx.hasUI || ids.every((id) => hub.row(id))) return { as, asked: false };
	const env = await hub.tkt<PresetsResult>(["presets"]);
	if (!env.ok || !env.result) return { as: "", asked: false, stop: `Nothing started: ${failure("presets", env)}` };
	if (env.result.presets.length < 2) return { as: "", asked: false };
	const a = await ask(ctx, presetQuestion(ids), presetOptions(env.result), false);
	return a ? { as: a.answer, asked: true } : { as: "", asked: true, stop: "No preset chosen; nothing started." };
}

/** suggest opens a suggest tab where suggest-tickets picks the tickets to
 * start: the ones request asks for, or a count, 3 by default. The chat
 * reads none of the answer: you read it in the tab or the web page's
 * Suggest view, talk it over with the agent, and start the tickets you
 * want. */
export async function suggest(hub: Hub, request: string, as = ""): Promise<string> {
	const ask = request.trim();
	const count = /^\d+$/.test(ask) ? Number(ask) : ask ? 0 : 3;
	const args = ["suggest", ...(ask ? [ask] : []), ...(as ? ["--as", as] : [])];
	// A dry run fails at once on what the real run would fail on, such as an
	// unknown preset or a run still at work, before the chat says queued.
	const dry = await hub.tkt([...args, "--dry-run"]);
	if (!dry.ok) return `Nothing queued: ${failure("suggest", dry)}`;
	hub.add({
		ticket: "suggest",
		label: "suggest",
		args,
		then: (env) => {
			if (!env.ok || !env.result) return;
			const r = env.result as SuggestResult;
			if (count === 0) return hub.post(`suggest-tickets has your request in the suggest tab (pane ${r.pane}). Read its picks there or in the web page's Suggest view, and /start the ones you want.`);
			hub.post(`suggest-tickets is picking in the suggest tab (pane ${r.pane}). Read its picks there or in the web page's Suggest view, and /start the ones you want.`);
		},
	});
	if (count === 0) return "Queued: suggest-tickets gets your request in a suggest tab, reading only. Its picks show in that tab and in the web page's Suggest view, not in this chat.";
	const n = `${count} ticket${count === 1 ? "" : "s"}`;
	return `Queued: suggest-tickets picks ${n} in a suggest tab, reading only. Its picks show in that tab and in the web page's Suggest view, not in this chat.`;
}

/** incidents lists what the status pages report. ignore lets tkt watch
 * and tkt auto start agents through the incidents reported now, until each
 * ends; off holds them back again. */
export async function incidents(hub: Hub, how: "" | "ignore" | "off" = ""): Promise<string> {
	const env = await hub.tkt<IncidentsResult>(["incidents", ...(how ? [`--${how}`] : [])]);
	if (!env.ok || !env.result) return failure("incidents", env);
	const r = env.result;
	if (how) void hub.refresh();
	if (r.incidents.length === 0) return "No status page reports an incident, so nothing holds agents back.";
	const lines = r.incidents.map((i) => incidentText(i));
	if (how === "ignore") lines.unshift(r.changed ? "Agents start through these incidents until each ends:" : "Already ignored:");
	if (how === "off") lines.unshift(r.changed ? "Agents wait for these incidents again:" : "Nothing was ignored:");
	return lines.join("\n");
}

/** chores lists the repository's chores with their next run. */
export async function chores(hub: Hub): Promise<string> {
	const env = await hub.tkt<ChoresResult>(["chores"]);
	if (!env.ok || !env.result) return failure("chores", env);
	return choresText(env.result);
}

/** choreRun starts a run of a chore now, in the background: a branch, a
 * tab and an agent with the chore's prompt. */
export function choreRun(hub: Hub, name: string): string {
	hub.add({ ticket: `chore ${name}`, label: "chore", args: ["chore", "run", name] });
	return `Queued: a run of chore ${name} in its own tab. The board shows it once it starts.`;
}

/** approve sends the approval and waits for tkt's answer. With then auto,
 * a tkt auto loop drives the ticket from there; a loop that already waits
 * on the plan goes on by itself. */
export async function approve(hub: Hub, id: string, then: "manual" | "auto"): Promise<string> {
	if (hub.row(id)?.chore) return `${id} is a run of a chore, with no ticket and no plan to approve. /send ${id} TEXT tells its agent what to do.`;
	const env = await hub.run({ ticket: id, label: "approve", args: ["approve", id], quiet: true });
	if (!env.ok) return failure(id, env);
	const row = hub.row(id);
	if (then === "auto" && !row?.auto?.running) hub.startAuto(id, false);
	if (then === "auto" || row?.auto?.running) return `Approved ${id}'s plan; work-ticket builds it in the same session, and tkt auto drives it from there.`;
	return `Approved ${id}'s plan; work-ticket builds it in the same session.`;
}

/** send types text into the ticket's session. A free agent takes it as a
 * new turn, and a working one reads it at its next step. An agent that asks
 * a question in its own dialog gets it once the question is answered, so
 * the text waits in a queue; with hold, it waits until the agent stops. */
export async function send(hub: Hub, id: string, text: string, hold = false): Promise<string> {
	const r = hub.row(id);
	const busy = r?.agent && (r.agent.status === "working" || r.agent.status === "blocked" || (r.agent.background ?? 0) > 0);
	if (hold && busy) {
		hub.add({ ticket: id, label: "send queued", args: ["send", id, "--wait", "--prompt", text] });
		return `Queued, not sent yet: ${id}'s agent is busy, and the text goes in when it stops. The board shows if that fails.`;
	}
	const queue = () => {
		hub.add({ ticket: id, label: "send queued", args: ["send", id, "--steer", "--wait", "--prompt", text] });
		return `Queued, not sent yet: ${id}'s agent asks a question in its tab, and the text goes in once it is answered. The board shows if that fails.`;
	};
	if (r?.agent?.status === "blocked") return queue();
	const env = await hub.run({ ticket: id, label: "send", args: ["send", id, "--steer", "--prompt", text], quiet: true });
	// The board can be a poll behind an agent that just opened a question.
	if (!env.ok && env.error?.code === "agent_busy" && env.error.details?.status === "blocked") return queue();
	if (!env.ok) return failure(id, env);
	if ((env.result as { steered?: boolean } | undefined)?.steered) return `Sent to ${id}'s session while its agent works; it reads the text at its next step.`;
	return `Sent to ${id}'s session.`;
}

export function stage(hub: Hub, id: string, name: string, as = ""): string {
	hub.add({ ticket: id, label: name, args: ["run", id, name, ...(as ? ["--as", as] : [])] });
	return `Queued: ${name} for ${id} in a fresh session${as ? ` on ${as}` : ""}. The board shows when it needs you.`;
}

/** sync merges the base into the ticket's branch in the background: tkt
 * itself when the merge is clean, a fresh session in a split on any
 * failure. */
export function sync(hub: Hub, id: string): string {
	hub.add({ ticket: id, label: "sync", args: ["sync", id] });
	return `Queued: tkt sync for ${id}. It merges the base itself when the merge is clean, and hands a conflict or any other failure to a fresh session in a split beside the agent.`;
}

/** merge hands a ticket whose steps passed on head, or that you waived, to
 * finish-ticket: tkt merge sends it the merge line now, or leaves an order
 * that tkt watch carries out once the checks pass. */
export function merge(hub: Hub, id: string, steps: number[] | "all", head: string, evidence = false, waived?: Waiver): string {
	const args = ["merge", id, "--passed", steps === "all" ? steps : steps.join(","), ...(head ? ["--head", head] : []), ...(evidence ? ["--evidence"] : []), ...waiverArgs(waived)];
	hub.add({ ticket: id, label: "merge", args, then: (env) => (env.ok && env.result ? hub.post(mergeText(env.result as MergeResult)) : undefined) });
	return `Queued: tkt merge for ${id}. finish-ticket merges it now when the checks passed at its head; otherwise tkt watch hands it over once they do.`;
}

/** queueSkip sends a ticket's merge order to the back of the merge queue,
 * with tkt merge --skip, so the ones behind it go first. */
export async function queueSkip(hub: Hub, id: string): Promise<string> {
	const env = await hub.run({ ticket: id, label: "skip", args: ["merge", id, "--skip"], quiet: true });
	if (!env.ok || !env.result) return failure(id, env);
	return mergeText(env.result as MergeResult);
}

/** queueCancel drops a ticket's merge order, with tkt merge --cancel, which
 * takes it out of the merge queue. */
export async function queueCancel(hub: Hub, id: string): Promise<string> {
	const env = await hub.run({ ticket: id, label: "cancel merge", args: ["merge", id, "--cancel"], quiet: true });
	if (!env.ok || !env.result) return failure(id, env);
	return mergeText(env.result as MergeResult);
}

/** accept takes the review at a ticket's head as it is, with tkt accept.
 * Its comment on the pull request stands in for a clean review, so the
 * head goes on to its human verification steps; the reason is yours, and
 * the comment and finish-ticket's completion record it. */
export async function accept(hub: Hub, id: string, reason: string): Promise<string> {
	if (hub.row(id)?.chore) return `${id} is a run of a chore: no skill merges it, so there is no review to accept. Merge its pull request yourself.`;
	const env = await hub.tkt<{ action: string; pr: number; review: string }>(["accept", id, "--reason", reason]);
	if (!env.ok || !env.result) return `tkt accept did not accept ${id}'s review: ${env.error?.message ?? "no answer"}.${env.error?.hint ? ` ${env.error.hint}` : ""}`;
	void hub.refresh();
	if (env.result.action === "none") return `${id}: pull request #${env.result.pr} has an acceptance for its head already.`;
	return `${id}: accepted the ${env.result.review} review on pull request #${env.result.pr} as it is. The head goes on to human verification; /check ${id} walks the steps once it is ready.`;
}

/** resume relaunches the ticket's newest session when no agent runs for it. */
export function resume(hub: Hub, id: string): string {
	hub.add({ ticket: id, label: "resume", args: ["resume", id] });
	return `Queued: tkt resume for ${id}, which relaunches its newest session. The board shows when it needs you.`;
}

export async function auto(hub: Hub, id: string, on: boolean, approvePlan: boolean, as = "", yolo = false): Promise<string> {
	// tkt auto refuses a run's id, and its loop runs detached, so the chat
	// checks with a dry run first rather than lose a refusal.
	if (hub.row(id)?.chore) return `${id} is a run of a chore: tkt auto drives tickets only. tkt watch syncs its base and fixes its checks, and you merge its pull request.`;
	if (on) {
		if (hub.isStarting(id)) return `${id} is already starting in tkt auto.`;
		const dry = await hub.tkt(autoArgs(id, approvePlan, as, yolo, ["--once", "--dry-run"]));
		if (!dry.ok) return failure(id, dry);
		hub.startAuto(id, yolo || approvePlan, as, yolo);
		if (yolo) return `tkt auto now carries ${id} to the merge with nobody watching (yolo). The board shows when it needs you.`;
		return `tkt auto now drives ${id}${approvePlan ? ", approving its plan too" : ""}. The board shows when it needs you.`;
	}
	const env = await hub.run({ ticket: id, label: "auto off", args: ["auto", id, "--stop"], quiet: true });
	if (!env.ok) return failure(id, env);
	return `Stopped tkt auto for ${id}; its loop ends at its next look.`;
}

/** yoloRefusal says why tkt auto --yolo would refuse the first of ids, such
 * as a repository whose workflow.md does not turn on autonomous runs, or
 * nothing. Its loop runs detached, so the chat asks for one step's dry run
 * first rather than lose the refusal. */
export async function yoloRefusal(hub: Hub, ids: string[]): Promise<string | undefined> {
	const id = ids[0];
	if (!id) return undefined;
	const env = await hub.run({ ticket: id, label: "yolo check", args: ["auto", id, "--yolo", "--once", "--dry-run"], quiet: true });
	return env.ok || env.error?.code !== "autonomous_off" ? undefined : failure(id, env);
}

/** hold puts a ticket on hold, or takes it off, and waits for tkt's answer. */
export async function hold(hub: Hub, id: string, on: boolean): Promise<string> {
	const env = await hub.run({ ticket: id, label: on ? "hold" : "hold off", args: ["hold", id, ...(on ? [] : ["--off"])], quiet: true });
	if (!env.ok) return failure(id, env);
	if (!on) return `${id} is off hold; tkt watch and tkt auto can drive it again.`;
	return `${id} is on hold: tkt watch and tkt auto leave it alone, and the board shows no step to take for it. /hold ${id} off lifts it.`;
}

export async function done(hub: Hub, id: string): Promise<string> {
	const env = await hub.run({ ticket: id, label: "done", args: ["done", id], quiet: true });
	if (!env.ok) return failure(id, env);
	const t = (env.result as { tickets?: { outcome: string; elapsed_s: number; unblocked?: string[] }[] } | undefined)?.tickets?.[0];
	if (t?.outcome !== "removed") return `${id}: tkt done did not remove it (${t?.outcome ?? "no result"}).`;
	const took = t.elapsed_s > 0 ? ` It took ${duration(t.elapsed_s)} from start to merge.` : "";
	const freed = t.unblocked?.length ? ` The merge unblocked ${t.unblocked.join(", ")}: /inbox offers to start ${t.unblocked.length === 1 ? "it" : "them"}.` : "";
	return `${id} is done: its tabs are closed and its worktree is removed.${took}${freed}`;
}

/** DropResult is the part of tkt drop's result the chat shows. */
interface DropResult {
	chore: string;
	head: string;
	pr: number;
	remote_branch: boolean;
	kept: string;
	lines: string[];
}

/** drop throws away a ticket started by mistake. tkt drop's dry run lists
 * what goes, and you type the ticket's id, in the terminal or on a page,
 * before anything is removed. */
export async function drop(hub: Hub, ctx: ExtensionContext, id: string): Promise<string> {
	const plan = await hub.run({ ticket: id, label: "drop check", args: ["drop", id, "--dry-run"], quiet: true });
	if (!plan.ok) return failure(id, plan);
	const lines = (plan.result as DropResult | undefined)?.lines ?? [];
	if (!(await typed(ctx, `Drop ${id}? This removes for good:`, lines, id))) return `${id} is not dropped; nothing changed.`;
	const env = await hub.run({ ticket: id, label: "drop", args: ["drop", id, "--yes"], quiet: true });
	if (!env.ok) return failure(id, env);
	return dropText(id, env.result as DropResult, env.warnings);
}

function dropText(id: string, r: DropResult, warnings: string[] = []): string {
	let forge = "";
	if (r.pr > 0 && r.remote_branch) forge = `, pull request #${r.pr} is closed, and its branch is gone from the remote`;
	else if (r.remote_branch) forge = ", and its branch is gone from the remote";
	const kept = r.kept ? ` It kept ${r.kept}.` : "";
	const head = r.head ? ` git branch ${id} ${r.head.slice(0, 7)} brings the branch back until git gc prunes it.` : "";
	const tracker = r.chore ? "" : ` tkt never writes the tracker, so move ${id} back there yourself.`;
	const warn = warnings.length ? ` Warning: ${warnings.join(" ")}` : "";
	return `${id} is dropped: its tabs are closed, and its worktree and branch are gone${forge}.${kept}${head}${tracker}${warn}`;
}

function duration(s: number): string {
	if (s < 3600) return `${Math.max(1, Math.round(s / 60))} minutes`;
	if (s < 48 * 3600) return `${Math.round(s / 3600)} hours`;
	return `${Math.round(s / 86400)} days`;
}

interface AutoOnce {
	stop: string;
	did: { action: string; stage?: string } | null;
	wait: string;
	/** hold is what the status pages report while the step waits for
	 * their incident to end. */
	hold?: string;
	next: { text: string; reason: string };
}

/** next takes the ticket's next step, as tkt auto would: it asks tkt for
 * the step first, without taking it, so it can say what happens. */
export async function next(hub: Hub, id: string): Promise<string> {
	// A merge order is yours, so tkt auto never takes it; tkt merge does.
	const n = hub.row(id)?.next;
	// tkt auto drives tickets only, so a chore's run takes its step as tkt
	// ls names it, such as tkt sync or tkt run ci.
	if (hub.row(id)?.chore) {
		if (n?.kind !== "command" || !n.argv) return `${id} has no step to take now: ${n?.text ?? "tkt ls shows it"}.`;
		hub.add({ ticket: id, label: n.argv[1] === "run" ? n.argv[3] : n.argv[1], args: n.argv.slice(1) });
		return `Queued: ${n.text}.`;
	}
	if (n?.reason === "merge_due" && n.argv) {
		hub.add({ ticket: id, label: "merge", args: n.argv.slice(1), then: (env) => (env.ok && env.result ? hub.post(mergeText(env.result as MergeResult)) : undefined) });
		return `Queued: ${id}'s merge order. finish-ticket gets the merge line in a fresh session.`;
	}
	const dry = await hub.tkt<AutoOnce>(["auto", id, "--once", "--dry-run"]);
	if (!dry.ok) {
		if (dry.error?.code === "auto_running") return `tkt auto already drives ${id}; it goes on by itself.`;
		return failure(id, dry);
	}
	const r = dry.result as AutoOnce;
	if (r.did) {
		hub.add({ ticket: id, label: r.did.stage || r.did.action, args: ["auto", id, "--once"] });
		return `Queued: ${id} ${stepText(r.did)}.`;
	}
	if (r.wait === "incident") return `${id} waits: ${r.hold || "a status page reports an incident"}, and tkt auto sets no agent to work until it ends. /incidents ignore lets every loop go on; tkt run ${id} STAGE starts one stage anyway.`;
	if (r.wait === "awaiting_bot") return `${id} waits for the review bot in CI; ${hub.row(id)?.next.text ?? "tkt ls shows it"}.`;
	if (r.wait) return `${id} has nothing to do yet: ${r.next.text}.`;
	switch (r.stop) {
		case "plan_awaits_approval":
			return `${id}'s plan waits for your approval: /show ${id}, then /approve ${id}.`;
		case "ready_for_human":
			if (r.next.reason === "steps_passed") return `${id}'s human verification passed, and it waits for your word to merge: /check ${id}.`;
			return `${id} is ready for human verification: /check ${id}.`;
		case "merge_ordered":
			return `${id}'s merge order is due: tkt watch sends finish-ticket the merge line.`;
		case "merged":
			return `${id} is merged: /done ${id} removes it.`;
		case "needs_you":
			return `${id}'s agent needs you: /peek ${id}, then answer in its tab.`;
		case "bot_silent":
			return `${id}: the review bot has not reviewed the head. Check its job in CI.`;
	}
	return `${id} stops here (${r.stop}): ${r.next.text}.`;
}

/** show returns a view of the ticket as text, or the failure. */
export async function show(hub: Hub, id: string, view: "message" | "screen" | "steps"): Promise<string> {
	const args = ["show", id];
	if (view === "screen") args.push("--screen");
	if (view === "steps") args.push("--steps");
	const env = await hub.tkt<{ message: string; screen: string; procedure: string; last_status: string; source: string }>(args);
	if (!env.ok || !env.result) return failure(id, env);
	const r = env.result;
	if (view === "screen") return r.screen.trimEnd();
	if (view === "steps") return r.procedure;
	return r.message || `${id}'s agent has said nothing since the last prompt.`;
}

export async function stats(hub: Hub, ids: string[], sinceDays?: number): Promise<string> {
	const args = ["stats", ...ids];
	if (sinceDays && sinceDays > 0) args.push("--since", `${Math.round(sinceDays * 24)}h`);
	const env = await hub.tkt<StatsResult>(args);
	if (!env.ok || !env.result) return failure("stats", env);
	return statsText(env.result);
}

/** history reads what happened to tickets. bodies adds each review's
 * findings, for the model. */
export async function history(hub: Hub, ids: string[], bodies: boolean): Promise<string> {
	const env = await hub.tkt<HistoryResult>(["history", ...ids]);
	if (!env.ok || !env.result) return failure(ids.join(", "), env);
	return historyText(env.result, bodies);
}

/** failure says why tkt refused, with its reasons, once: tkt's messages
 * often name the ticket and the command to run already. */
export function failure(id: string, env: Envelope): string {
	const text = reasonOf(env);
	return text.includes(id) ? text : `${id}: ${text}`;
}

/** watchPeek opens the live screen. */
export function watchPeek(hub: Hub, ctx: ExtensionContext, id: string): Promise<void> {
	return peek(ctx, id, () => show(hub, id, "screen"));
}

/** marks keeps each ticket's checklist marks for its head, in this chat. */
const marks = new Map<string, Mark[]>();

/** marksAt returns the checklist marks for a ticket's head, as /check left
 * them. */
export function marksAt(id: string, head: string): Mark[] {
	return marks.get(`${id}@${head}`) ?? [];
}

export function restoreMarks(entries: { type: string; customType?: string; data?: unknown }[]): void {
	for (const e of entries) {
		if (e.type !== "custom" || e.customType !== "tkt-check") continue;
		const d = e.data as { key: string; marks: Mark[] } | undefined;
		if (d?.key) marks.set(d.key, d.marks);
	}
}

/** check walks the human verification steps: verify first if you want,
 * then the checklist, then a fix session for a failed step. */
export async function check(hub: Hub, ctx: ExtensionContext, id: string): Promise<string> {
	// Steps you confirmed already wait only for your word to merge.
	const cf = confirmedAt(hub.row(id));
	if (cf) {
		const waived = cf.waived?.length ? { steps: cf.waived, reason: cf.reason ?? "" } : undefined;
		const state = waived ? `${stepsText(waived.steps)} skipped, and the others passed` : "every step passed";
		const go = await askMerge(hub, ctx, id, `${id}: ${state} on ${cf.head.slice(0, 7)}${cf.evidence ? ", confirmed from verify-pr's evidence" : ""}. Merge it?`);
		if (!go) return `${id}: ${state}. /check ${id} merges it when you are ready.`;
		return merge(hub, id, "all", cf.head, cf.evidence, waived);
	}
	// Your steps can run on the code that will merge, or carry over the
	// clean sync a merge order gets.
	const behind = hub.row(id)?.behind ?? 0;
	if (behind > 0) {
		const n = `${behind} commit${behind === 1 ? "" : "s"}`;
		const a = await ask(ctx, `${id} is ${n} behind its base. Sync it first?`, [
			{ label: "Sync first", description: "tkt sync merges the base; the new head gets a review, then /check again." },
			{ label: "Verify this head", description: "Your steps carry over a clean sync: tkt watch syncs it after you merge, and has the new head reviewed." },
		], false);
		if (!a) return "Closed.";
		if (a.answer.startsWith("Sync")) return `${sync(hub, id)} /check ${id} again once the new head is reviewed.`;
	}
	// verify-pr's report, when it holds for the head, is evidence: you may
	// confirm the steps from it, and the checklist shows what it saw on
	// each step. Only you mark them: it starts blank, or as you left it.
	const v = verifiedAt(hub.row(id));
	const first = await ask(ctx, `${id}: how do you want to verify?`, howOptions(v), false);
	if (!first) return "Closed.";
	if (first.answer.startsWith("Run verify-pr")) return stage(hub, id, "verify");
	const env = await hub.tkt<{ steps: Step[]; procedure: string; before?: string; after?: string; pr: number; source: string }>(["show", id, "--steps"]);
	if (!env.ok || !env.result) return failure(id, env);
	const steps = env.result.steps;
	if (first.answer.startsWith("Confirm") && v) return confirmEvidence(hub, ctx, id, steps, v, behind);
	const from = env.result.source === "pull_request" ? `The review bot cleared the head; these steps come from pull request #${env.result.pr}.` : "";
	const head = hub.row(id)?.pr?.head ?? "";
	const key = `${id}@${head}`;
	const got = await checklist(ctx, id, withEvidence(steps, v), marks.get(key) ?? [], from, { before: env.result.before, after: env.result.after });
	marks.set(key, got);
	hub.pi.appendEntry("tkt-check", { key, marks: got });
	const t = tally(got, steps.length);
	if (t.fail > 0) {
		const i = got.indexOf("fail");
		const a = await ask(ctx, `Step ${steps[i].n} failed. What now?`, [{ label: "Start a fix session with what I saw" }, { label: "I will handle it" }], false);
		if (a?.answer.startsWith("Start") && ctx.hasUI) {
			const saw = await input(ctx, `What did you see in step ${steps[i].n}?`, "the error, the page, the value");
			if (saw?.trim()) {
				hub.add({ ticket: id, label: "fix", args: ["run", id, "--prompt", fixPrompt(steps[i].n, steps[i].text, saw)] });
				return `Queued: a fix session for ${id}'s step ${steps[i].n}.`;
			}
		}
		return `${id}: ${t.fail} step${t.fail === 1 ? "" : "s"} failed.`;
	}
	if (t.open > 0) return `${id}: ${t.pass} passed, ${t.skip} skipped, ${t.open} not run yet. /check ${id} goes on.`;
	// A comment that says human verification passed needs a step that did.
	if (t.pass === 0) return `${id}: no step passed, since you skipped them all, so tkt posts nothing. To waive every step, tell its agent in the tab why.`;
	// tkt merge refuses a head that moved since the steps ran, which it can
	// check only against the head they ran on.
	if (!head) return `${id}: the steps are marked, but the board has no head for its pull request yet. /check ${id} again in a moment.`;
	const passed = marked(steps, got, "pass");
	const waived = t.skip > 0 ? await askWaiver(ctx, id, passed, marked(steps, got, "skip")) : undefined;
	if (t.skip > 0 && !waived) return `${id}: ${stepsText(passed)} passed and ${t.skip} skipped; nothing posted. /check ${id} goes on.`;
	const state = waived ? `${stepsText(passed)} passed and ${stepsText(waived.steps)} skipped` : "every step passed";
	const said = await verified(hub, id, passed, head, false, waived);
	if (!(await askMerge(hub, ctx, id, `${id}: ${state}. Merge it?`))) return `${id}: ${state}. ${said} /check ${id} merges it when you are ready.`;
	return `${said} ${merge(hub, id, passed, head, false, waived)}`;
}

/** askWaiver offers to post the steps you skipped along with the ones that
 * passed, and asks why you skipped them, which finish-ticket needs before it
 * takes a step as waived. Only you can give the reason. */
async function askWaiver(ctx: ExtensionContext, id: string, passed: number[], skipped: number[]): Promise<Waiver | undefined> {
	const a = await ask(ctx, `${id}: ${stepsText(passed)} passed and ${stepsText(skipped)} skipped. Post that human verification passed, with the skipped steps?`, [
		{ label: "Post it", description: "tkt verified comments on the pull request, naming the skipped steps and your reason; finish-ticket then takes them as waived." },
		{ label: "Not yet" },
	], false);
	if (!a?.answer.startsWith("Post") || !ctx.hasUI) return undefined;
	const reason = (await input(ctx, `Why can ${stepsText(skipped)} stay unrun?`, "it needs production credentials"))?.trim();
	return reason ? { steps: skipped, reason } : undefined;
}

/** waiverArgs are the flags tkt verified and tkt merge take for skipped
 * steps. */
function waiverArgs(w: Waiver | undefined): string[] {
	return w ? ["--waived", w.steps.join(","), "--reason", w.reason] : [];
}

/** askMerge asks whether to merge a ticket whose steps passed, naming how
 * tkt merge goes on from where the ticket stands. */
async function askMerge(hub: Hub, ctx: ExtensionContext, id: string, question: string): Promise<boolean> {
	const row = hub.row(id);
	const behind = row?.behind ?? 0;
	const pending = row?.checks?.state === "pending";
	const go = await ask(ctx, question, [
		behind > 0
			? { label: "Merge once synced", description: "tkt merge leaves an order: tkt watch merges the base, has the new head reviewed, and sends finish-ticket the merge line once the checks pass." }
			: pending
				? { label: "Merge once CI is green", description: "tkt merge leaves an order, and tkt watch sends finish-ticket the merge line once the checks pass." }
				: { label: "Merge now", description: "tkt merge sends finish-ticket the merge line in a fresh session in its tab, or joins the merge queue behind the orders ahead of it." },
		{ label: "Not yet" },
	], false);
	return !!go?.answer.startsWith("Merge");
}

/** verified comments on the pull request that the steps passed, or that
 * you skipped them, with tkt verified, before the merge question: the pull
 * request says so even when you merge later. It returns a sentence that
 * says how that went. */
async function verified(hub: Hub, id: string, steps: number[], head: string, evidence = false, waived?: Waiver): Promise<string> {
	const env = await hub.tkt<{ action: string; pr: number; url: string }>(["verified", id, "--passed", steps.join(","), "--head", head, ...(evidence ? ["--evidence"] : []), ...waiverArgs(waived)]);
	if (!env.ok || !env.result) return `tkt verified could not comment on the pull request: ${env.error?.message ?? "no answer"}.`;
	if (env.result.action === "none") return `Pull request #${env.result.pr} says so already.`;
	return `Commented on pull request #${env.result.pr} that human verification passed${waived ? `, with ${stepsText(waived.steps)} skipped` : ""}.`;
}

/** howOptions are /check's first answers: confirm from verify-pr's
 * evidence when its report passed every step, the checklist, and a run of
 * verify-pr. */
function howOptions(v: Verification | undefined): { label: string; description?: string }[] {
	const list = { label: "Open the checklist", description: v ? "verify-pr's result shows beside each step; mark each one as you run it." : "Mark each human verification step as you run it." };
	const run = { label: "Run verify-pr first", description: "verify-pr runs the steps in a fresh session and posts what it saw; it changes no code. /check again when it is done." };
	if (v?.verification === "PASSED") return [{ label: "Confirm from verify-pr's evidence", description: "Read what it saw on each step, then merge on it." }, list, { ...run, label: "Run verify-pr again" }];
	return v ? [list, { ...run, label: "Run verify-pr again" }] : [list, run];
}

/** confirmEvidence shows what verify-pr saw on each step, and merges with
 * tkt merge --evidence once you confirm: finish-ticket records that you
 * confirmed the steps from it. */
async function confirmEvidence(hub: Hub, ctx: ExtensionContext, id: string, steps: Step[], v: Verification, behind: number): Promise<string> {
	const seen = steps.map((s) => {
		const r = v.steps.find((x) => x.n === s.n);
		return `${s.n}. ${r ? `${r.result}: ${r.text}` : "not in the report"}`;
	});
	const pending = hub.row(id)?.checks?.state === "pending";
	const go = await ask(ctx, `${id}: verify-pr on ${v.head.slice(0, 7)}${v.at_head ? "" : ", carried over clean merges of the base"}:\n${seen.join("\n")}\nConfirm the steps from this and merge?`, [
		behind > 0 || pending
			? { label: "Confirm and merge once ready", description: "tkt merge --evidence leaves an order, which tkt watch carries out once the base is synced and the checks pass." }
			: { label: "Confirm and merge now", description: "tkt merge --evidence sends finish-ticket the merge line, which says you confirmed the steps from verify-pr's evidence." },
		{ label: "Not yet" },
	], false);
	if (!go?.answer.startsWith("Confirm")) return `${id}: nothing confirmed. /check ${id} goes on when you are ready.`;
	const said = await verified(hub, id, steps.map((s) => s.n), v.head, true);
	return `${said} ${merge(hub, id, steps.map((s) => s.n), v.head, true)}`;
}

/** inbox walks what needs you, each with fixed answers. It asks about each
 * ticket's kind of item once: right after you answer, the board can still
 * show the item under a new key, such as a plan you just approved. */
export async function inbox(hub: Hub, ctx: ExtensionContext): Promise<string> {
	await hub.refresh();
	const seen = new Set<string>();
	for (;;) {
		const a = hub.items.find((x) => !seen.has(`${x.ticket}|${x.kind}`));
		if (!a) break;
		seen.add(`${a.ticket}|${a.kind}`);
		const reply = await answer(hub, ctx, a);
		if (reply === undefined) break;
		if (reply) hub.post(reply);
	}
	const n = hub.items.length;
	return n === 0 ? "Nothing needs you." : `${n} item${n === 1 ? "" : "s"} still ${n === 1 ? "needs" : "need"} you; the board lists ${n === 1 ? "it" : "them"}.`;
}

/** acceptReason asks why a ticket's review findings can stay as they are,
 * or returns undefined when you give no reason. */
export async function acceptReason(ctx: ExtensionContext, id: string): Promise<string | undefined> {
	if (!ctx.hasUI) return undefined;
	return (await input(ctx, `Why can ${id}'s review findings stay as they are?`, "the finding is about the pull request's description"))?.trim() || undefined;
}

/** answer asks about one item. It returns the line to post, "" when the
 * item is done with nothing to say, or undefined to stop the walk. */
async function answer(hub: Hub, ctx: ExtensionContext, a: Attention): Promise<string | undefined> {
	const id = a.ticket;
	const choices = choicesOf(a);
	const got = (await ask(ctx, a.text, [...choices, { label: "Later" }], false))?.answer;
	if (got === "Later") return "";
	const c = choices.find((x) => x.label === got);
	switch (c?.do) {
		case "approve":
		case "approve_auto":
			return approve(hub, id, c.do === "approve" ? "manual" : "auto");
		case "show":
			hub.post(await show(hub, id, "message"));
			return undefined;
		case "peek":
			await watchPeek(hub, ctx, id);
			return undefined;
		case "reply": {
			if (!ctx.hasUI) return undefined;
			const text = await editor(ctx, a.kind === "plan" ? `What should change in ${id}'s plan?` : `What do you tell ${id}'s agent?`, "");
			if (!text?.trim()) return undefined;
			return send(hub, id, text.trim());
		}
		case "dismiss":
			hub.dismiss(a);
			return "";
		case "check":
			return check(hub, ctx, id);
		case "accept": {
			const why = await acceptReason(ctx, id);
			return why ? accept(hub, id, why) : undefined;
		}
		case "next":
			return next(hub, id);
		case "done":
			return done(hub, id);
		case "auto_on":
			return auto(hub, id, true, hub.row(id)?.auto?.approve_plan ?? false);
		case "auto_off":
			return auto(hub, id, false, false);
		case "run":
			return stage(hub, id, c.stage!);
		case "resume":
			return resume(hub, id);
		case "start":
		case "start_auto_plan":
		case "start_manual": {
			const pick = await pickPreset(hub, ctx, [id]);
			if (pick.stop) {
				hub.post(pick.stop);
				return undefined;
			}
			return start(hub, [id], c.do === "start" ? "auto" : c.do === "start_manual" ? "manual" : "auto-plan", pick.as);
		}
	}
	return undefined;
}

/** version says which tkt and pi this chat runs, and whether the tkt it
 * calls is another one now. The chat runs the tkt that started it, so only
 * what tkt agent set then says which; the binary may have changed since. */
export async function version(hub: Hub): Promise<string> {
	const r = await hub.pi.exec(hub.bin, ["--version"], { cwd: hub.cwd });
	const installed = /^tkt version (\S+)/m.exec(r.stdout)?.[1] ?? "";
	return versionText(process.env.TKT_VERSION ?? "", process.env.TKT_PI_VERSION ?? "", installed, hub.bin);
}

/** update installs a newer tkt with tkt update, after you confirm. The
 * chat keeps running the old tkt's extension and pi, so it offers to quit;
 * pi then prints the command that reopens the chat on the new tkt. */
export async function update(hub: Hub, ctx: ExtensionContext): Promise<void> {
	const check = await hub.tkt<UpdateResult>(["update", "--check"]);
	if (!check.ok || !check.result) return hub.post(`Cannot check for a newer tkt: ${reasonOf(check)}`);
	const r = check.result;
	if (r.dev) return hub.post(`This tkt is a development build (${r.from}), so /update does not replace it. Rebuild it, or run ${r.next || "tkt update --force"} in a shell.`);
	if (!r.available) {
		hub.newer = undefined;
		hub.redraw();
		return hub.post(`tkt ${r.from} is up to date.`);
	}
	if (!(await confirm(ctx, `Update tkt from ${r.from} to ${r.to}?`, "This chat runs the old tkt until you reopen it. tkt auto loops and tkt watch move to the new tkt by themselves."))) return;
	ctx.ui.setStatus("tkt-update", `tkt: downloading ${r.to}`);
	const env = await hub.tkt<UpdateResult>(["update", r.to]).finally(() => ctx.ui.setStatus("tkt-update", undefined));
	if (!env.ok) return hub.post(`tkt update failed: ${reasonOf(env)}`);
	hub.newer = undefined;
	hub.redraw();
	hub.post(`Updated tkt from ${r.from} to ${r.to}. This chat still runs ${r.from}: quit and reopen it to run ${r.to}.`);
	if (await confirm(ctx, "Quit now?", "pi prints the command that reopens this chat: tkt agent --session ID.")) ctx.shutdown();
}
