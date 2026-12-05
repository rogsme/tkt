// The center column's views with no ticket: the board in its columns, and
// the forms and tables for starting tickets, suggest-tickets, the chores,
// the stats and the version. Each form builds the slash command you could
// type, and shows it before you send it.

import { boardColumns } from "../board.ts";
import type { Board } from "../mirror.ts";
import { ago, type ChoresResult, type PresetsResult, since, type SuggestResult } from "../model.ts";
import { local, type StatsResult } from "../report.ts";
import { anyModel, type Mode, startLine, suggestLine } from "./acts.ts";
import { CopyButton, Failure, type Go, Loading, Md, RunButton } from "./bits.ts";
import { Marks } from "./left.ts";
import { useQuery } from "./query.ts";
import { html, useEffect, useRef, useState } from "./vendor/preact.js";

/** BoardView lays the tickets out in the /board columns. Each column is
 * as tall as its cards, and the row scrolls sideways when the columns do
 * not fit, with a fade at the edge that says more lies past it. */
export function BoardView({ board, g, now }: { board?: Board; g: Go; now: number }) {
	// more says columns lie past the right edge, so the fade shows only then.
	const wrap = useRef<HTMLDivElement | null>(null);
	const [more, setMore] = useState(false);
	const measure = () => {
		const el = wrap.current;
		if (el) setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
	};
	useEffect(() => {
		const el = wrap.current;
		if (!el) return;
		measure();
		const seen = new ResizeObserver(measure);
		seen.observe(el);
		return () => seen.disconnect();
	}, [!!board]);
	if (!board) return html`<${Loading} />`;
	const needs = new Set(board.items.map((a) => a.ticket));
	const cols = boardColumns(board.rows, now).filter((c) => c.cells.length > 0 || ["Needs you", "Building", "Review", "Ready"].includes(c.title));
	return html`<div class="view">
		<h2>Board</h2>
		${board.rows.length === 0 ? html`<p class="muted">No tickets yet. <a href="#start">Start one</a>, or say "start ACM-123" in the chat.</p>` : html`<p class="muted">Pick a ticket for its plan, pull request, diff and screen.</p>`}
		<div class=${`columns-wrap${more ? " more" : ""}`}>
			<div class="columns" ref=${wrap} onScroll=${measure}>
				${cols.map(
					(c) => html`<section class=${`column ${c.title.toLowerCase().replace(/\s+/g, "-")}`} aria-label=${c.title}>
						<h3>${c.title} <span class=${c.title === "Needs you" && c.cells.length > 0 ? "count warn" : "count"}>${c.cells.length}</span></h3>
						${c.cells.length === 0 && html`<p class="empty">None</p>`}
						${c.cells.map((cell) => {
							const r = board.rows.find((x) => x.ticket === cell.ticket);
							const agent = !r?.agent ? "none" : (r.agent.background ?? 0) > 0 ? "waiting" : r.agent.status;
							return html`<button class=${`cell${needs.has(cell.ticket) ? " need" : ""}`} onClick=${() => g.go({ ticket: cell.ticket, tab: "message" })}>
								<span class="cell-top">
									<span class=${`agent ${agent}`} title=${`agent: ${agent}`}></span>
									<span class="id">${cell.ticket}</span>
									${r && html`<${Marks} r=${r} />`}
								</span>
								${r?.title && html`<span class="title">${r.title}</span>`}
								${r?.phase === "blocked" && html`<span class="why small">${r.hold ? "on hold" : r.blocked_reason || "Status: BLOCKED"}</span>`}
								<span class="cell-foot dim small">
									${r?.pr && html`#${r.pr.number}${r.checks && html`<span class=${`dot ${r.checks.failing.length > 0 || r.checks.state === "failure" ? "bad" : r.checks.pending > 0 || r.checks.state === "pending" ? "warn" : "ok"}`}></span>`}`}
									<span class="spacer"></span>
									<span title="time in this phase">${since(r?.phase_since ?? "", now)}</span>
								</span>
							</button>`;
						})}
					</section>`,
				)}
			</div>
		</div>
	</div>`;
}

/** Line shows the command a form sends, and sends it. danger draws the
 * button red, for a line nobody checks the result of. */
function Line({ line, g, label, onSent, danger }: { line: string; g: Go; label: string; onSent?: () => void; danger?: boolean }) {
	return html`<div class="line-out">
		<code>${line || " "}</code>
		<${CopyButton} text=${line} label="Copy the line" />
		<${RunButton} g=${g} cmd=${line} cls=${danger ? "btn danger" : "btn"} title="" onSent=${onSent}>${label}<//>
	</div>`;
}

/** PresetSelect picks one of the repository's presets. The first choice,
 * None, sends no preset; none(r) says what then runs. extra is a choice
 * between None and the presets, such as the Suggest form's any model. A
 * form works without the list, so a failed read leaves None and says why. A
 * page opened on a form reads before its link opens, so the link is a key:
 * it reads again. */
function PresetSelect({ g, value, onChange, none, extra }: { g: Go; value: string; onChange: (name: string) => void; none: (r: PresetsResult) => string; extra?: { value: string; label: (r?: PresetsResult) => string } }) {
	const q = useQuery<PresetsResult>(g.send, "presets", "", [g.link]);
	const r = q.env?.ok ? q.env.result : undefined;
	return html`<select value=${value} onChange=${(e: Event) => onChange((e.target as HTMLSelectElement).value)}>
			<option value="">${r ? `None (${none(r)})` : "None"}</option>
			${extra && html`<option value=${extra.value}>${extra.label(r)}</option>`}
			${r?.presets.map((p) => html`<option key=${p.name} value=${p.name}>${p.name} (${p.model || p.harness})</option>`)}
		</select>
		${g.link === "open" && q.env && !q.env.ok && html`<span class="muted small">Could not read the presets: ${q.env.error?.message}</span>`}`;
}

export function StartView({ g }: { g: Go }) {
	const [ids, setIds] = useState("");
	const [mode, setMode] = useState<Mode>("auto");
	const [as, setAs] = useState("");
	const modes: { mode: Mode; label: string; text: string }[] = [
		{ mode: "auto", label: "Auto after I approve the plan", text: "You approve the plan; tkt auto drives it to human verification." },
		{ mode: "manual", label: "Manual", text: "start-ticket plans it; you approve the plan, and drive each step." },
		{ mode: "auto-plan", label: "Auto-plan", text: "tkt auto approves the plan too, and drives it until it is reviewed clean." },
		{ mode: "yolo", label: "Yolo", text: "Agents plan, build, review, verify and merge it. No person checks anything before it merges." },
	];
	const yolo = mode === "yolo";
	return html`<div class="view form">
		<h2>Start tickets</h2>
		<label>Tickets <input value=${ids} placeholder="ACM-12 ACM-13, or ACM-12 to ACM-15" onInput=${(e: InputEvent) => setIds((e.target as HTMLInputElement).value)} /></label>
		<fieldset>
			<legend>How</legend>
			<div class="modes">
			${modes.map(
				(m) => html`<label class=${m.mode === "yolo" ? "radio yolo" : "radio"}><input type="radio" name="mode" checked=${mode === m.mode} onChange=${() => setMode(m.mode)} /> <span><b>${m.label}</b><span class="muted small">${m.text}</span></span></label>`,
			)}
			</div>
		</fieldset>
		${yolo && html`<p class="danger-box"><b>Nobody watches a yolo run.</b> Agents approve the plan, review, verify and merge, and no person checks anything before it merges. It runs only where workflow.md turns on Autonomous runs, Agent verification and Plan review, and the chat asks once more before it starts.</p>`}
		<label>Preset <${PresetSelect} g=${g} value=${as} onChange=${setAs} none=${(r: PresetsResult) => (r.presets.length > 1 ? "the chat asks" : `the default, ${r.presets[0]?.name}`)} /></label>
		<${Line} line=${startLine(ids, mode, as)} g=${g} label=${yolo ? "Start in yolo" : "Start"} danger=${yolo} onSent=${() => setIds("")} />
	</div>`;
}

export function SuggestView({ g, now }: { g: Go; now: number }) {
	const [request, setRequest] = useState("");
	const [as, setAs] = useState("");
	const q = useQuery<SuggestResult>(g.send, "suggest", "", [], suggestPollMs);
	const runner = (r: PresetsResult) => (r.suggest ? `the [suggest] preset, ${r.suggest}` : `the default, ${r.presets[0]?.name}`);
	return html`<div class="view form">
		<h2>Suggest tickets</h2>
		<p class="muted">suggest-tickets reads the tracker in a suggest tab, and picks tickets that can run side by side. It changes nothing: read its picks below, then start the ones you want.</p>
		<label>What to look for <input value=${request} placeholder="empty for 3 tickets of any kind; or a number, or what you want, such as five tickets tagged feedback" onInput=${(e: InputEvent) => setRequest((e.target as HTMLInputElement).value)} /></label>
		<label>Run it on <${PresetSelect} g=${g} value=${as} onChange=${setAs} none=${runner} extra=${{ value: anyModel, label: (r?: PresetsResult) => (r ? `Any model (on ${runner(r)}, no cap on heavy tickets)` : "Any model") }} /><span class="muted small">The preset whose agent and model run suggest-tickets. It does not filter the tickets: say that in what to look for. Any model runs on the same preset as None, and lets the batch take tickets for any model, with no cap on heavy ones, so suggest-tickets does not ask.</span></label>
		<${Line} line=${suggestLine(request, as)} g=${g} label="Suggest" onSent=${() => setRequest("")} />
		<h3>Last run</h3>
		${!q.env ? html`<${Loading} />` : !q.env.ok || !q.env.result ? q.env.error?.code === "agent_missing" ? html`<p class="muted">${q.env.error.message}.</p>` : html`<${Failure} env=${q.env} />` : html`<${SuggestAnswer} r=${q.env.result} now=${now} loading=${q.loading} reload=${q.reload} />`}
	</div>`;
}

/** suggestPollMs is how often the Suggest view reads the run again, so
 * the picks show soon after the agent writes them. */
const suggestPollMs = 4000;

function SuggestAnswer({ r, now, loading, reload }: { r: SuggestResult; now: number; loading: boolean; reload: () => void }) {
	const status = r.agent_status === "working" ? "picking" : r.agent_status === "blocked" ? `asks a question in its tab (pane ${r.pane})` : r.agent_status ? "done" : "no longer runs";
	return html`<div>
		<p class="meta">
			${r.prompt ? html`Asked <q>${r.prompt}</q>` : "Asked"}${r.started ? ` ${since(r.started, now)} ago` : ""} on ${r.preset}; suggest-tickets ${status}${r.at ? `, last wrote ${since(r.at, now)} ago` : ""}.
			<button class="link" onClick=${reload}>${loading ? "reading..." : "read again"}</button>
		</p>
		${r.message?.trim() ? html`<${Md} text=${r.message} />` : html`<p class="muted">suggest-tickets has said nothing since it got the request.</p>`}
	</div>`;
}

export function ChoresView({ g, now }: { g: Go; now: number }) {
	const q = useQuery<ChoresResult>(g.send, "chores", "", []);
	if (!q.env) return html`<${Loading} />`;
	if (!q.env.ok || !q.env.result) return html`<div class="view"><h2>Chores</h2><${Failure} env=${q.env} /></div>`;
	const r = q.env.result;
	return html`<div class="view">
		<h2>Chores</h2>
		${!r.watch.running && html`<p class="warn">tkt watch does not run, so no chore runs on its schedule.</p>`}
		${r.chores.length === 0 ? html`<p class="muted">This repository has no chores. They live in .tkt files; see tkt chores --help.</p>` : html`<ul class="chores">${r.chores.map((c) => html`<${ChoreCard} key=${c.name} c=${c} g=${g} now=${now} />`)}</ul>`}
		<button class="link" onClick=${q.reload}>${q.loading ? "reading..." : "read again"}</button>
	</div>`;
}

/** ChoreCard is one chore, with its prompt folded under it. A card and not a
 * table row: the facts already wrapped inside their columns at 1280 pixels,
 * and a prompt needs the whole width. A closed prompt shows its start, so
 * the list says what each chore does without a click. details takes no open
 * prop, so a chore you opened stays open when the view reads the chores again. */
function ChoreCard({ c, g, now }: { c: ChoresResult["chores"][number]; g: Go; now: number }) {
	return html`<li class="chore-card">
		<div class="card-head">
			<b class="what">${c.name}</b>
			<span class="tag" title=${c.pr ? "Its runs open a pull request." : "Its runs open no pull request."}>${c.pr ? "PR" : "no PR"}</span>
			${c.due && html`<span class="tag due">due</span>`}
			<span class="spacer"></span>
			<${RunButton} g=${g} cmd=${`/chores run ${c.name}`} cls="btn small quiet">Run now<//>
		</div>
		<dl class="chore-facts">
			<div><dt>Schedule</dt><dd><code>${c.schedule}</code></dd></div>
			<div><dt>Preset</dt><dd>${c.as || "default"}</dd></div>
			<div><dt>Last run</dt><dd>${c.last ? `${since(c.last, now)} ago` : "never"}</dd></div>
			<div><dt>Next run</dt><dd>${c.next ? local(c.next) : "-"}</dd></div>
			${c.runs.length > 0 && html`<div class="runs"><dt>Open runs</dt><dd>${c.runs.map((id) => html`<a href="#" onClick=${(e: MouseEvent) => {
				e.preventDefault();
				g.go({ ticket: id, tab: "message" });
			}}>${id}</a> `)}</dd></div>`}
		</dl>
		<details class="chore-prompt">
			<summary><b>Prompt</b><span class="preview">${c.prompt}</span></summary>
			<div class="text">${c.prompt}</div>
		</details>
	</li>`;
}

export function StatsView({ g }: { g: Go }) {
	const q = useQuery<StatsResult>(g.send, "stats", "", []);
	if (!q.env) return html`<${Loading} />`;
	if (!q.env.ok || !q.env.result) return html`<div class="view"><h2>Stats</h2><${Failure} env=${q.env} /></div>`;
	const r = q.env.result;
	const s = r.summary;
	const secs = (n: number) => ago(n * 1000);
	return html`<div class="view">
		<h2>Stats</h2>
		${r.tickets.length === 0 ? html`<p class="muted">No tickets in the history yet. tkt records a ticket from its first tkt start.</p>` : html`
		<div class="tiles">
			<div class="tile"><span class="big">${s.merged}</span> merged</div>
			<div class="tile"><span class="big">${secs(s.median_total_s)}</span> start to merge, median<span class="muted small">p90 ${secs(s.p90_total_s)}</span></div>
			<div class="tile"><span class="big">${secs(s.median_waiting_on_you_s)}</span> waiting on you, median<span class="muted small">p90 ${secs(s.p90_waiting_on_you_s)}</span></div>
			<div class="tile"><span class="big">${s.in_progress}</span> in progress</div>
		</div>
		<table class="grid">
			<thead><tr><th>Ticket</th><th>Started</th><th>Start to merge</th><th>Waiting on you</th><th>Rounds</th><th>Auto</th></tr></thead>
			<tbody>
				${r.tickets.map(
					(t) => html`<tr>
						<td><a href="#" onClick=${(e: MouseEvent) => {
							e.preventDefault();
							g.go({ ticket: t.ticket, tab: "history" });
						}}>${t.ticket}</a></td>
						<td>${local(t.started)}</td>
						<td>${secs(t.total_s)}${t.in_progress ? " so far" : ""}</td>
						<td>${secs(t.waiting_on_you_s)}</td>
						<td>${t.rounds}</td>
						<td>${t.auto ? "yes" : "-"}</td>
					</tr>`,
				)}
			</tbody>
		</table>
		${s.without_start > 0 && html`<p class="muted small">${s.without_start} tickets have no recorded start and are left out.</p>`}`}
	</div>`;
}

interface Version {
	tkt: string;
	pi: string;
	bin: string;
	update: string;
}

export function VersionView({ g }: { g: Go }) {
	const q = useQuery<Version>(g.send, "version", "", []);
	if (!q.env) return html`<${Loading} />`;
	if (!q.env.ok || !q.env.result) return html`<div class="view"><h2>Version</h2><${Failure} env=${q.env} /></div>`;
	const v = q.env.result;
	return html`<div class="view">
		<h2>Version</h2>
		<dl class="facts-list">
			<dt>tkt</dt><dd><code>${v.tkt || "unknown"}</code>, at <code>${v.bin}</code></dd>
			<dt>pi</dt><dd><code>${v.pi || "unknown"}</code></dd>
		</dl>
		${v.update ? html`<p>tkt ${v.update} is available. /update installs it, after you confirm, and offers to quit the chat so you reopen it on the new tkt.</p>
			<${RunButton} g=${g} cmd="/update">Update to ${v.update}<//>` : html`<p class="muted">The chat checks for a newer tkt every six hours.</p>`}
		<p><${RunButton} g=${g} cmd="/version" cls="btn quiet">Ask whether the installed tkt changed<//></p>
	</div>`;
}
