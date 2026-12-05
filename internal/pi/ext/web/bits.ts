// Small pieces the page's views share: a button for an act, a ticket's
// phase, the box that tells an agent something, markdown, and tkt's
// errors.

import { columnOf, phaseLabel } from "../board.ts";
import type { Envelope, Row } from "../model.ts";
import { type Act, type Nav, sendLine, type Tab } from "./acts.ts";
import { md } from "./md.ts";
import type { Send } from "./query.ts";
import type { Link } from "./state.ts";
import { html, useState } from "./vendor/preact.js";

/** Go is what the page's views get to act with: run sends a slash command
 * through the chat, as if you typed it; go moves the center column.
 * pressed holds the commands run sent that tkt is still on, and link says
 * whether send can reach the chat. */
export interface Go {
	send: Send;
	link: Link;
	run(cmd: string): void;
	go(nav: Nav): void;
	pressed: string[];
}

/** ActButtons draws acts as buttons. A reply act opens a box under them
 * for what to tell the ticket's agent. A risky act goes last, apart from
 * the others, so a quick click on the row never lands on it. */
export function ActButtons({ acts, ticket, g, small = false }: { acts: Act[]; ticket: string; g: Go; small?: boolean }) {
	const [replying, setReplying] = useState(false);
	const click = (a: Act) => {
		if (a.tab) g.go({ ticket, tab: a.tab });
		else if (a.reply) setReplying((r) => !r);
	};
	return html`<div class=${`acts${small ? " small" : ""}`}>
			${[...acts.filter((a) => !a.risky), ...acts.filter((a) => a.risky)].map((a) => {
				const cls = a.risky ? "btn quiet risky" : a.main ? "btn" : "btn quiet";
				if (a.cmd) return html`<${RunButton} g=${g} cmd=${a.cmd} cls=${cls} title=${a.description}>${a.label}<//>`;
				return html`<button class=${cls} title=${a.description ?? ""} onClick=${() => click(a)}>${a.label}</button>`;
			})}
		</div>
		${replying && html`<${Reply} ticket=${ticket} g=${g} done=${() => setReplying(false)} />`}`;
}

/** RunButton sends a slash command. Until tkt answers it, or until the
 * job it started ends, it spins and takes no second press. */
export function RunButton({ g, cmd, cls = "btn", title, disabled = false, onSent, children }: { g: Go; cmd: string; cls?: string; title?: string; disabled?: boolean; onSent?: () => void; children: unknown }) {
	const busy = !!cmd && g.pressed.includes(cmd);
	return html`<button class=${busy ? `${cls} busy` : cls} title=${busy ? `${cmd}: tkt is on it` : (title ?? cmd)} disabled=${busy || disabled || !cmd} aria-busy=${busy} onClick=${() => {
		g.run(cmd);
		onSent?.();
	}}>${children}</button>`;
}

/** Reply is the box that tells a ticket's agent something, with /send. */
export function Reply({ ticket, g, done }: { ticket: string; g: Go; done?: () => void }) {
	const [text, setText] = useState("");
	const submit = () => {
		const line = sendLine(ticket, text);
		if (!line) return;
		g.run(line);
		setText("");
		done?.();
	};
	return html`<div class="reply">
		<textarea
			rows="3"
			value=${text}
			placeholder=${`What to tell ${ticket}'s agent`}
			onInput=${(e: InputEvent) => setText((e.target as HTMLTextAreaElement).value)}
			onKeyDown=${(e: KeyboardEvent) => {
				if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
					e.preventDefault();
					submit();
				}
				if (e.key === "Escape") done?.();
			}}
		></textarea>
		<div class="acts small">
			${done && html`<button class="btn quiet" onClick=${done}>Cancel</button>`}
			<button class="btn" disabled=${!text.trim()} onClick=${submit} title="Ctrl+Enter">Send to the agent</button>
		</div>
	</div>`;
}

/** svg draws a 24-unit stroke icon in the text's color. Icons stand for
 * glyphs, since the page's text stays ASCII; each sits beside a word or
 * carries a label, so none speaks for itself to a screen reader. */
const svg = (body: unknown, fill = false) =>
	html`<svg viewBox="0 0 24 24" fill=${fill ? "currentColor" : "none"} stroke=${fill ? "none" : "currentColor"} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
	more: svg(html`<circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />`, true),
	check: svg(html`<path d="m5 12 5 5 9-10" />`),
	x: svg(html`<path d="M6 6l12 12M18 6 6 18" />`),
	chevron: svg(html`<path d="m9 6 6 6-6 6" />`),
	plus: svg(html`<path d="M12 5v14M5 12h14" />`),
	copy: svg(html`<rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />`),
	search: svg(html`<circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />`),
	external: svg(html`<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />`),
	auto: svg(html`<path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" />`),
	pause: svg(html`<path d="M9 6v12M15 6v12" />`),
	yolo: svg(html`<path d="M13 2 4 14h7l-1 8 9-12h-7z" />`),
	hold: svg(html`<rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />`),
	chat: svg(html`<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />`),
	alert: svg(html`<circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />`),
	trash: svg(html`<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />`),
	send: svg(html`<path d="M12 19V5M5 12l7-7 7 7" />`),
	panel: svg(html`<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" />`),
	sun: svg(html`<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />`),
	moon: svg(html`<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />`),
	keys: svg(html`<rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />`),
};

/** Phase is a ticket's phase, colored by its board column. */
export function Phase({ row }: { row: Row }) {
	return html`<span class=${`phase ${columnOf(row).toLowerCase().replace(/\s+/g, "-")}`}>${phaseLabel(row.phase, row.chore)}</span>`;
}

export function Md({ text }: { text: string }) {
	return html`<div class="md" dangerouslySetInnerHTML=${{ __html: md(text) }}></div>`;
}

/** Failure shows why tkt refused, and what to run next. */
export function Failure({ env }: { env: Envelope }) {
	const e = env.error;
	return html`<div class="failure">
		<div>${e?.message ?? "tkt failed."}</div>
		${e?.hint && html`<div class="hint">Next: <code>${e.hint}</code></div>`}
	</div>`;
}

/** Loading says a view is on its way. */
export function Loading() {
	return html`<p class="muted">Reading...</p>`;
}

export function TabLink({ ticket, tab, g, children }: { ticket: string; tab: Tab; g: Go; children: unknown }) {
	return html`<a href="#" onClick=${(e: MouseEvent) => {
		e.preventDefault();
		g.go({ ticket, tab });
	}}>${children}</a>`;
}
