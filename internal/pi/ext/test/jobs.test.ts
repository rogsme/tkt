import assert from "node:assert/strict";
import { test } from "node:test";
import { autoArgs, autoEnv, autoFailure, doneText, Jobs, reasonOf, startReply } from "../jobs.ts";
import type { Envelope } from "../model.ts";

const ok: Envelope = { ok: true, command: "x", warnings: [] };

test("jobs for one ticket run in order; tickets run side by side", async () => {
	const log: string[] = [];
	const gates = new Map<string, () => void>();
	const run = (args: string[]) =>
		new Promise<Envelope>((resolve) => {
			log.push(`start ${args.join(" ")}`);
			gates.set(args.join(" "), () => {
				log.push(`end ${args.join(" ")}`);
				resolve(ok);
			});
		});
	const done: string[] = [];
	const jobs = new Jobs(run, (job) => done.push(job.label));
	jobs.add({ ticket: "ACM-1", label: "start", args: ["start", "ACM-1"] });
	jobs.add({ ticket: "ACM-1", label: "approve", args: ["approve", "ACM-1"] });
	jobs.add({ ticket: "ACM-2", label: "start", args: ["start", "ACM-2"] });
	await Promise.resolve();
	assert.deepEqual(log, ["start start ACM-1", "start start ACM-2"]);
	assert.ok(jobs.inFlight("ACM-1") && jobs.inFlight("ACM-2") && !jobs.inFlight("ACM-3"));
	gates.get("start ACM-1")!();
	await new Promise((r) => setTimeout(r, 0));
	assert.deepEqual(log.slice(2), ["end start ACM-1", "start approve ACM-1"]);
	gates.get("approve ACM-1")!();
	gates.get("start ACM-2")!();
	await new Promise((r) => setTimeout(r, 0));
	assert.equal(jobs.inFlight("ACM-1"), false);
	assert.deepEqual(done.sort(), ["approve", "start", "start"]);
});

test("a job that throws ends as an internal error, and the next one runs", async () => {
	const seen: Envelope[] = [];
	let n = 0;
	const jobs = new Jobs(async () => {
		if (n++ === 0) throw new Error("boom");
		return ok;
	}, (_job, env) => seen.push(env));
	let after: Envelope | undefined;
	jobs.add({ ticket: "ACM-1", label: "a", args: ["a"] });
	jobs.add({ ticket: "ACM-1", label: "b", args: ["b"], then: (env) => void (after = env) });
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(seen[0].ok, false);
	assert.equal(seen[0].error?.code, "internal");
	assert.equal(after?.ok, true);
});

test("stop cancels what runs and drops what waits", async () => {
	let aborted = false;
	const jobs = new Jobs((_args, signal) => new Promise<Envelope>((resolve) => signal.addEventListener("abort", () => {
		aborted = true;
		resolve(ok);
	})), () => assert.fail("a stopped job must not report"));
	jobs.add({ ticket: "ACM-1", label: "a", args: ["a"] });
	jobs.add({ ticket: "ACM-1", label: "b", args: ["b"] });
	jobs.stop();
	await new Promise((r) => setTimeout(r, 0));
	assert.ok(aborted);
	assert.equal(jobs.inFlight("ACM-1"), false);
});

test("a job that went through gives a notice, and one that reports itself gives none", () => {
	const sync = { ticket: "ACM-12", label: "sync", args: ["sync", "ACM-12"] };
	const synced = (result: unknown): Envelope => ({ ...ok, result });
	assert.equal(doneText(sync, synced({ outcome: "merged", new_head: "abc1234def", conflicts: [], failed: "" })), "ACM-12: merged its base and pushed abc1234.");
	assert.equal(doneText(sync, synced({ outcome: "up_to_date", new_head: "", conflicts: null, failed: "" })), "ACM-12: already up to date with its base.");
	assert.equal(
		doneText(sync, synced({ outcome: "resolving", new_head: "", conflicts: ["go.mod", "main.go"], failed: "" })),
		"ACM-12: merging its base hit conflicts in go.mod, main.go; a fresh session resolves it in a split.",
	);
	assert.equal(doneText({ ticket: "ACM-12", label: "review", args: ["run", "ACM-12", "review"] }, ok), "ACM-12: review runs in a fresh session.");
	// The next step names the step tkt auto took, which a failed sync hands
	// over to sync-fix.
	const step = { ticket: "ACM-12", label: "sync", args: ["auto", "ACM-12", "--once"] };
	assert.equal(doneText(step, synced({ did: { action: "run", stage: "sync-fix", reason: "sync_failed_fix" } })), "ACM-12: the sync failed, so a fresh session runs sync-fix in a split.");
	assert.equal(doneText(step, synced({ did: { action: "sync", reason: "base_moved" } })), "ACM-12: merged its base and pushed the merge.");
	assert.equal(doneText(step, synced({ did: { action: "run", stage: "address", reason: "findings" } })), "ACM-12: address runs in a fresh session.");
	assert.equal(doneText(step, synced({ did: null })), "ACM-12: tkt auto went through.");
	assert.equal(doneText(sync, { ...ok, ok: false }), "");
	assert.equal(doneText({ ...sync, quiet: true }, ok), "");
	assert.equal(doneText({ ...sync, then: () => {} }, ok), "");
});

test("autoArgs and autoEnv match Go's tkt auto launch", () => {
	assert.deepEqual(autoArgs("ACM-12", false), ["auto", "ACM-12"]);
	assert.deepEqual(autoArgs("ACM-12", true, "fast", false, ["--once", "--dry-run"]), ["auto", "ACM-12", "--auto-plan", "--as", "fast", "--once", "--dry-run"]);
	assert.deepEqual(autoArgs("ACM-12", true, "fast", true, ["--notify", "--json"]), ["auto", "ACM-12", "--yolo", "--as", "fast", "--notify", "--json"]);
	assert.deepEqual(
		autoEnv({ PATH: "/bin", HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w1", HERDR_PANE_ID: "w1:p1", HERDR_TAB_ID: "w1:t1", EMPTY: undefined }),
		{ PATH: "/bin", HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w1" },
	);
});

test("autoFailure reports real errors and stays quiet on clean or stopped exits", () => {
	const errEnv = (code: string, message: string, hint = "") => JSON.stringify({ ok: false, command: "auto", warnings: [], error: { code, exit: 4, message, hint, details: {} } });
	assert.equal(autoFailure(0, null, JSON.stringify(ok), ""), undefined);
	assert.equal(autoFailure(null, "SIGTERM", "", ""), undefined);
	assert.equal(autoFailure(5, null, errEnv("interrupted", "tkt was interrupted"), ""), undefined);
	assert.equal(autoFailure(4, null, errEnv("auto_stopped", "tkt auto stopped ACM-12: needs_you"), ""), undefined);
	assert.equal(
		autoFailure(4, null, errEnv("auto_running", "a tkt auto loop already drives ACM-12", "tkt auto ACM-12 --stop stops it"), ""),
		"a tkt auto loop already drives ACM-12. Next: tkt auto ACM-12 --stop stops it.",
	);
	assert.equal(autoFailure(1, null, "", "line 1\nline 2\nline 3\nline 4\n"), "line 2 line 3 line 4.");
	assert.equal(autoFailure(2, null, "", ""), "tkt auto exited 2.");
	assert.equal(reasonOf({ ok: false, command: "auto", warnings: [], error: { code: "unknown_preset", exit: 2, message: "no preset 'bad'", hint: "tkt presets", details: {} } }), "no preset 'bad'. Next: tkt presets.");
});

test("startReply distinguishes queued, refused and mixed batches", () => {
	assert.match(startReply(["ACM-12"], [], "auto", "fast"), /^Queued: ACM-12 starting on fast in auto\./);
	assert.equal(startReply([], ["ACM-12: a tkt auto loop already drives ACM-12."], "auto", "fast"), "Nothing started: ACM-12: a tkt auto loop already drives ACM-12.");
	assert.match(
		startReply(["ACM-12"], ["ACM-13: branch exists."], "auto-plan"),
		/^Queued: ACM-12 starting in auto-plan\.[\s\S]*\nNot started: ACM-13: branch exists\.$/,
	);
});
