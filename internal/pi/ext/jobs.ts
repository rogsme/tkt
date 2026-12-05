// Background jobs: every slow tkt command runs here, so a tool returns at
// once. Jobs for one ticket run in order, because tkt's ticket lock would
// refuse a second one; different tickets run side by side.

import type { Envelope } from "./model.ts";

export interface Job {
	ticket: string;
	/** label says what the job does, for messages: "start", "review". */
	label: string;
	args: string[];
	/** then runs after the job, with its envelope. */
	then?: (env: Envelope) => void | Promise<void>;
	/** quiet keeps a failure off the board, for a job whose caller shows
	 * the result itself. */
	quiet?: boolean;
}

export type Runner = (args: string[], signal: AbortSignal) => Promise<Envelope>;

/** StartMode is how a ticket starts: manual drives nothing; auto, the default,
 * has tkt auto take over once you approve the plan; auto-plan also approves the
 * plan; yolo also merges, with nobody watching. */
export type StartMode = "manual" | "auto" | "auto-plan" | "yolo";

/** reasonOf says why tkt refused, with its hint when the message omits it. */
export function reasonOf(env: Envelope): string {
	const e = env.error;
	if (!e) return "tkt failed.";
	const hint = e.hint && !e.message.includes(e.hint) ? ` Next: ${e.hint}.` : "";
	return `${e.message.replace(/[.\s]+$/, "")}.${hint}`;
}

/** autoArgs builds the tkt auto command line for a mode and optional preset. */
export function autoArgs(ticket: string, approvePlan: boolean, as = "", yolo = false, extra: string[] = []): string[] {
	const args = ["auto", ticket];
	if (yolo) args.push("--yolo");
	else if (approvePlan) args.push("--auto-plan");
	if (as) args.push("--as", as);
	args.push(...extra);
	return args;
}

/** autoEnv strips the chat pane and tab from a detached tkt auto loop's
 * environment, matching Go's autoEnv, while keeping HERDR_ENV and
 * HERDR_WORKSPACE_ID so the loop opens tabs in the same workspace. */
export function autoEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(env)) {
		if (k === "HERDR_PANE_ID" || k === "HERDR_TAB_ID") continue;
		if (v !== undefined) out[k] = v;
	}
	return out;
}

/** autoFailure explains why a detached tkt auto --json process exited with an
 * error, or undefined when it ended normally, was interrupted (as by tkt drop
 * or tkt auto --stop), or reached a normal auto stop. */
export function autoFailure(code: number | null, signal: string | null, stdout: string, stderr: string): string | undefined {
	if (signal || code === 0) return undefined;
	const trimmed = stdout.trim();
	if (trimmed) {
		try {
			const env = JSON.parse(trimmed) as Envelope;
			if (env.ok) return undefined;
			if (env.error) {
				if (env.error.code === "interrupted" || env.error.code === "auto_stopped") return undefined;
				return reasonOf(env);
			}
		} catch {
			// Fall through to plain text output.
		}
	}
	const lines = (stderr || stdout)
		.trim()
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean)
		.slice(-3)
		.join(" ");
	if (lines) return `${lines.replace(/[.\s]+$/, "")}.`;
	return `tkt auto exited ${code ?? "unexpectedly"}.`;
}

/** startReply formats the answer to a start request from the tickets that
 * queued and any that failed preflight. */
export function startReply(ok: string[], refused: string[], mode: StartMode, as = ""): string {
	if (ok.length === 0) return `Nothing started: ${refused.join(" ")}`;
	const list = ok.join(", ");
	const on = as ? ` on ${as}` : "";
	let queued: string;
	switch (mode) {
		case "auto-plan":
			queued = `Queued: ${list} starting${on} in auto-plan. tkt approves the plan and drives each ticket until it is reviewed clean; the board shows when one needs you.`;
			break;
		case "auto":
			queued = `Queued: ${list} starting${on} in auto. The board shows each plan when it is ready; after you approve it, tkt drives the ticket until it is ready for human verification.`;
			break;
		case "yolo":
			queued = `Queued: ${list} starting${on} in yolo. tkt carries each ticket to the merge with nobody watching; the board shows when one needs you, and the plan and pull request list the assumptions its agents made.`;
			break;
		default:
			queued = `Queued: ${list} starting${on}, manual. The board shows each plan when it is ready, and you drive each step.`;
			break;
	}
	if (refused.length === 0) return queued;
	return `${queued}\nNot started: ${refused.join(" ")}`;
}

/** SyncResult is the part of tkt sync's result a notice needs. */
interface SyncResult {
	outcome: string;
	new_head: string;
	conflicts: string[] | null;
	failed: string;
}

/** AutoOnceResult is the part of tkt auto --once's result a notice needs:
 * the step it took, which may differ from the one its dry run named, as
 * when the sync failed and went to sync-fix. */
interface AutoOnceResult {
	did: { action: string; stage?: string; reason: string } | null;
}

/** doneText is the notice a job gives when it went through, so a button
 * you pressed says how it ended, or "" for a job that failed, since the
 * board shows that, or that reports its own result, as a quiet one's
 * caller does and a then does. */
export function doneText(job: Job, env: Envelope): string {
	if (!env.ok || job.quiet || job.then) return "";
	const t = job.ticket;
	switch (job.args[0]) {
		case "sync": {
			const r = env.result as SyncResult | undefined;
			const conflicts = r?.conflicts?.length ? `conflicts in ${r.conflicts.join(", ")}` : "a stop";
			switch (r?.outcome) {
				case "up_to_date":
					return `${t}: already up to date with its base.`;
				case "merged":
					return `${t}: merged its base and pushed ${r.new_head ? r.new_head.slice(0, 7) : "the merge"}.`;
				case "resolving":
					return `${t}: merging its base hit ${conflicts}; a fresh session resolves it in a split.`;
				case "fixing":
					return `${t}: the sync failed${r.failed ? `: ${r.failed}` : ""}; a fresh session fixes it in a split.`;
			}
			return `${t}: merging its base hit ${conflicts}.`;
		}
		case "auto": {
			const did = (env.result as AutoOnceResult | undefined)?.did;
			if (did?.action === "sync") return `${t}: merged its base and pushed the merge.`;
			if (did?.action === "run" && did.reason === "sync_failed_fix") return `${t}: the sync failed, so a fresh session runs ${did.stage} in a split.`;
			if (did?.action === "run") return `${t}: ${did.stage} runs in a fresh session.`;
			break;
		}
		case "start":
			return `${t}: started.`;
		case "resume":
			return `${t}: its newest session runs again.`;
		case "run":
			return `${t}: ${job.label} runs in a fresh session.`;
		case "chore":
			return `${t}: its run started.`;
		case "send":
			return `${t}: the agent got your message.`;
	}
	return `${t}: tkt ${job.args[0]} went through.`;
}

export class Jobs {
	private queues = new Map<string, Job[]>();
	private running = new Map<string, AbortController>();
	private run: Runner;
	private done: (job: Job, env: Envelope) => void;

	constructor(run: Runner, done: (job: Job, env: Envelope) => void) {
		this.run = run;
		this.done = done;
	}

	/** add queues a job; it starts at once when its ticket has none running. */
	add(job: Job): void {
		const q = this.queues.get(job.ticket) ?? [];
		q.push(job);
		this.queues.set(job.ticket, q);
		if (!this.running.has(job.ticket)) void this.next(job.ticket);
	}

	/** inFlight reports whether a job for the ticket runs or waits. */
	inFlight(ticket: string): boolean {
		return this.running.has(ticket) || (this.queues.get(ticket)?.length ?? 0) > 0;
	}

	/** tickets lists the tickets with a job running. */
	tickets(): string[] {
		return [...this.running.keys()];
	}

	/** stop drops the queues and cancels the running jobs. */
	stop(): void {
		this.queues.clear();
		for (const ac of this.running.values()) ac.abort();
		this.running.clear();
	}

	private async next(ticket: string): Promise<void> {
		const q = this.queues.get(ticket);
		const job = q?.shift();
		if (!job) {
			this.queues.delete(ticket);
			return;
		}
		const ac = new AbortController();
		this.running.set(ticket, ac);
		let env: Envelope;
		try {
			env = await this.run(job.args, ac.signal);
		} catch (err) {
			env = { ok: false, command: job.label, warnings: [], error: { code: "internal", exit: 1, message: String(err), hint: "", details: {} } };
		}
		if (ac.signal.aborted) return;
		this.running.delete(ticket);
		try {
			if (job.then) await job.then(env);
		} finally {
			this.done(job, env);
			void this.next(ticket);
		}
	}
}
