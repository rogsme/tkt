// The left column: what needs you, as an inbox whose rows open to their
// answers, then the merge queue, then every ticket. It draws the board the
// chat sends; the buttons send the slash commands /inbox would run. The
// repository's views are in the header.

import type { Attention } from "../attention.ts";
import { pushWaitText, queueOf, queueState, queueStopped, watchStage } from "../board.ts";
import { autoMode, type Row, since } from "../model.ts";
import type { Board } from "../mirror.ts";
import { cardActs, type Nav, queueActs } from "./acts.ts";
import { ActButtons, type Go, icons, Phase, RunButton, Skeleton, useStored } from "./bits.ts";
import { html, useState } from "./vendor/preact.js";

/** shown is how many items the inbox lists before "Show all". */
const shown = 5;

export function Left({ board, nav, g, now }: { board?: Board; nav: Nav; g: Go; now: number }) {
	const [inbox, setInbox] = useStored("tkt.inbox", true);
	const [all, setAll] = useState(false);
	if (!board) return html`<div class="left-in"><${Skeleton} label="Reading the board" /></div>`;
	const needs = new Set(board.items.map((a) => a.ticket));
	const rows = [...board.rows].sort((a, b) => Number(needs.has(b.ticket)) - Number(needs.has(a.ticket)) || a.ticket.localeCompare(b.ticket, undefined, { numeric: true }));
	const selected = "ticket" in nav ? nav.ticket : "";
	const items = all ? board.items : board.items.slice(0, shown);
	return html`<div class="left-in">
		<section>
			<h2 class="label">
				<button class="fold" aria-expanded=${inbox} onClick=${() => setInbox(!inbox)}>${icons.chevron}Needs you</button>
				${board.items.length > 0 && html`<span class="count warn">${board.items.length}</span>`}
			</h2>
			${inbox && board.items.length === 0 && html`<p class="muted small">Nothing needs you now.</p>`}
			${inbox &&
			html`<ul class="inbox">
				${items.map((a) => html`<${Item} key=${a.key} a=${a} row=${board.rows.find((r) => r.ticket === a.ticket)} on=${a.ticket === selected} g=${g} />`)}
			</ul>`}
			${inbox && board.items.length > shown && html`<button class="more-link" onClick=${() => setAll(!all)}>${all ? "Show fewer" : `Show all ${board.items.length}`}</button>`}
		</section>
		<${Queue} rows=${board.rows} g=${g} />
		<section>
			<h2 class="label">
				<span>Tickets</span>
				<span class="count">${rows.length}</span>
				<span class="spacer"></span>
				<button class="btn small" onClick=${() => g.go({ view: "start" })}>${icons.plus}Start</button>
			</h2>
			${rows.length === 0 && html`<p class="muted small">No tickets yet. Start one, or say "start ACM-123" in the chat.</p>`}
			<ul class="tickets">
				${rows.map((r) => html`<${TicketRow} key=${r.ticket} r=${r} on=${r.ticket === selected} need=${needs.has(r.ticket)} job=${board.jobs[r.ticket]} g=${g} now=${now} />`)}
			</ul>
		</section>
	</div>`;
}

/** Item is one thing that needs you, as an inbox row: its ticket, what
 * it needs, and the answer that moves it on. Open, it shows the line and
 * every answer /inbox offers. */
function Item({ a, row, on, g }: { a: Attention; row?: Row; on: boolean; g: Go }) {
	const [open, setOpen] = useState(false);
	const acts = cardActs(a, row);
	const main = acts.find((x) => x.main && x.cmd);
	const go = () => row && g.go({ ticket: a.ticket, tab: "message" });
	return html`<li class=${`item ${a.kind}${on ? " on" : ""}${open ? " open" : ""}`}>
		<div class="item-row">
			<button class="item-main" onClick=${go} disabled=${!row} title=${a.web}>
				<span class="id">${a.ticket}</span>
				<span class="what">${a.title}</span>
				${a.byAuto && html`<span class="flag" title="tkt auto or tkt watch waits on this">${icons.auto}</span>`}
			</button>
			${!open && main && html`<${RunButton} g=${g} cmd=${main.cmd!} cls="btn small" title=${main.description}>${main.label}<//>`}
			<button class="btn ghost small square chev" aria-expanded=${open} aria-label=${open ? "Fold" : "Open"} title=${open ? "Fold" : "Show the line and every answer"} onClick=${() => setOpen(!open)}>${icons.chevron}</button>
		</div>
		${open &&
		html`<div class="item-body">
			<p>${a.web}</p>
			<${ActButtons} acts=${acts} ticket=${a.ticket} g=${g} small=${true} max=${4} />
		</div>`}
	</li>`;
}

/** Queue is the merge queue, front first: only the front syncs and
 * merges, and when it waits on you, so does the rest. It shows only while
 * an order waits. */
function Queue({ rows, g }: { rows: Row[]; g: Go }) {
	const q = queueOf(rows);
	if (q.length === 0) return null;
	const open = (id: string) => (e: MouseEvent) => {
		e.preventDefault();
		g.go({ ticket: id, tab: "message" });
	};
	return html`<section>
		<h2 class="label">Merge queue <span class="count">${q.length}</span></h2>
		<ol class="queue">
			${q.map((r, i) => {
				const stop = i === 0 && queueStopped(r);
				return html`<li key=${r.ticket} class=${i === 0 ? (stop ? "front stopped" : "front") : ""}>
					<div class="line1">
						<span class="place">${r.merge?.place ?? i + 1}</span>
						<a href="#" class="id plain" onClick=${open(r.ticket)}>${r.ticket}</a>
						${r.pr && html`<span class="muted small">#${r.pr.number}</span>`}
						<span class="spacer"></span>
						<span class="small ${i === 0 ? "" : "muted"}">${i === 0 ? queueState(r) : `after ${r.merge?.after ?? ""}`}</span>
					</div>
					${r.title && html`<div class="line2"><span class="title">${r.title}</span></div>`}
					${stop && q.length > 1 && html`<p class="small muted">The queue waits on ${r.ticket}. Skip it to let ${q[1].ticket} go.</p>`}
					<${ActButtons} acts=${queueActs(r, i === 0, q.length - 1)} ticket=${r.ticket} g=${g} small=${true} />
				</li>`;
			})}
		</ol>
	</section>`;
}

function TicketRow({ r, on, need, job, g, now }: { r: Row; on: boolean; need: boolean; job?: string; g: Go; now: number }) {
	const flags: string[] = [];
	if (r.chore) flags.push("chore");
	const ws = watchStage(r);
	if (ws) flags.push(`watch: ${ws}`);
	if (r.merge?.place) flags.push(`merge queue ${r.merge.place}`);
	const pw = pushWaitText(r);
	if (pw) flags.push(pw);
	if (r.stale) flags.push("stale");
	const agent = !r.agent ? "none" : (r.agent.background ?? 0) > 0 ? "waiting" : r.agent.status;
	return html`<li class=${`${on ? "on" : ""}${need ? " need" : ""}`}>
		<button class="t-row" aria-current=${on ? "true" : undefined} onClick=${() => g.go({ ticket: r.ticket, tab: "message" })}>
			<span class="line1">
				<span class=${`agent ${agent}`} title=${`agent: ${agent}`}></span>
				<span class="id">${r.ticket}</span>
				<${Phase} row=${r} />
				<${Marks} r=${r} />
				<span class="spacer"></span>
				${r.pr && html`<span class="dim small">#${r.pr.number}</span>`}
				<span class="dim small" title="time in this phase">${since(r.phase_since, now)}</span>
			</span>
			${r.title && html`<span class="line2 title">${r.title}</span>`}
			${(flags.length > 0 || job || r.preset) &&
			html`<span class="line3">
				${r.preset && html`<span class="tag preset" title="the preset its agent runs on">${r.preset}</span>`}
				${flags.map((f) => html`<span class="tag">${f}</span>`)}
				${job && html`<span class="tag job">${job}...</span>`}
			</span>`}
		</button>
	</li>`;
}

/** Marks are a ticket's auto and hold as icons, each named in its title:
 * the switches in the ticket's view say the rest. */
export function Marks({ r }: { r: Row }) {
	const a = r.auto;
	const auto = !!(a && (a.running || a.wanted));
	if (!auto && !r.hold) return null;
	const mode = a && auto ? autoMode(a) : "";
	const paused = auto && (!a!.running || !!a!.paused);
	return html`<span class="t-marks">
		${r.hold && html`<span class="mark hold" title="on hold: tkt watch and tkt auto leave it">${icons.hold}</span>`}
		${auto && !r.hold && html`<span class=${`mark ${mode === "yolo" ? "yolo" : paused ? "paused" : "auto"}`} title=${`tkt auto: ${mode}${paused ? (a!.running ? ", paused" : ", stalled") : ""}`}>${mode === "yolo" ? icons.yolo : paused ? icons.pause : icons.auto}</span>`}
	</span>`;
}
