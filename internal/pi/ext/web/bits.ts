// Small pieces the page's views share: a button for an act, a ticket's
// phase, the box that tells an agent something, markdown, and tkt's
// errors.

import { columnOf, phaseLabel } from "../board.ts";
import type { Envelope, Row } from "../model.ts";
import { type Act, type Nav, sendLine, type Switch as SwitchDef, type Tab } from "./acts.ts";
import { md } from "./md.ts";
import type { Send } from "./query.ts";
import type { Link } from "./state.ts";
import { html, useEffect, useRef, useState } from "./vendor/preact.js";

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
 * the others, so a quick click on the row never lands on it. Past max
 * buttons, the rest go in a More menu. */
export function ActButtons({ acts, ticket, g, small = false, max = 0 }: { acts: Act[]; ticket: string; g: Go; small?: boolean; max?: number }) {
	const [replying, setReplying] = useState(false);
	const pick = (a: Act) => {
		if (a.cmd) g.run(a.cmd);
		else if (a.tab) g.go({ ticket, tab: a.tab });
		else if (a.reply) setReplying((r) => !r);
	};
	const ordered = [...acts.filter((a) => !a.risky), ...acts.filter((a) => a.risky)];
	const shown = max > 0 && ordered.length > max ? ordered.slice(0, max - 1) : ordered;
	const rest = ordered.slice(shown.length);
	return html`<div class=${`acts${small ? " small" : ""}`}>
			${shown.map((a) => {
				const cls = a.risky ? "btn quiet risky" : a.main ? "btn" : a.ghost ? "btn ghost" : "btn quiet";
				if (a.cmd) return html`<${RunButton} g=${g} cmd=${a.cmd} cls=${cls} title=${a.description}>${a.label}<//>`;
				return html`<button class=${cls} title=${a.description ?? ""} data-reply=${a.reply ? "" : undefined} onClick=${() => pick(a)}>${a.label}</button>`;
			})}
			${rest.length > 0 && html`<${More} acts=${rest} onPick=${pick} small=${small} />`}
		</div>
		${replying && html`<${Reply} ticket=${ticket} g=${g} done=${() => setReplying(false)} />`}`;
}

/** More is the menu behind a "..." button. An act with a why stays in it,
 * greyed, with the reason, and does nothing; a risky act goes last, under
 * a line. Arrows move, Escape closes, and a click outside closes it. */
export function More({ acts, onPick, small = false, label = "More actions", icon }: { acts: Act[]; onPick: (a: Act) => void; small?: boolean; label?: string; icon?: unknown }) {
	const [open, setOpen] = useState(false);
	const wrap = useRef<HTMLDivElement | null>(null);
	const button = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		if (!open) return;
		wrap.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
		const away = (e: MouseEvent) => {
			if (!wrap.current?.contains(e.target as Node)) setOpen(false);
		};
		// pointerdown, not mousedown: a tap on a phone sends both, but a
		// browser may send the mouse event late or not at all.
		addEventListener("pointerdown", away);
		return () => removeEventListener("pointerdown", away);
	}, [open]);
	const close = () => {
		setOpen(false);
		button.current?.focus();
	};
	const onKey = (e: KeyboardEvent) => {
		const items = [...(wrap.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
		const at = items.indexOf(document.activeElement as HTMLElement);
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			close();
		} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
		}
	};
	const plain = acts.filter((a) => !a.risky);
	const risky = acts.filter((a) => a.risky);
	const item = (a: Act) =>
		html`<button role="menuitem" class=${`mi${a.risky ? " risky" : ""}`} aria-disabled=${a.why ? "true" : undefined} title=${a.description ?? ""} onClick=${() => {
			if (a.why) return;
			setOpen(false);
			onPick(a);
		}}>${a.risky && icons.trash}<span>${a.label}</span>${a.why && html`<span class="why">${a.why}</span>`}</button>`;
	return html`<div class="menu-wrap" ref=${wrap} onKeyDown=${onKey}>
		<button ref=${button} class=${`btn quiet square${small ? " small" : ""}`} aria-haspopup="menu" aria-expanded=${open} aria-label=${label} title=${label} onClick=${() => setOpen(!open)}>${icon ?? icons.more}</button>
		${open &&
		html`<div class="menu" role="menu" aria-label=${label}>
			${plain.map(item)}
			${risky.length > 0 && plain.length > 0 && html`<div class="sep" role="separator"></div>`}
			${risky.map(item)}
		</div>`}
	</div>`;
}

/** Switch shows a state you can flip, such as tkt auto for a ticket. It
 * shows what the board says, and while its command runs it spins and
 * takes no second press, so it never claims a state tkt did not reach. */
export function Switch({ s, g }: { s: SwitchDef; g: Go }) {
	const busy = g.pressed.includes(s.cmd);
	return html`<div class=${`switch-box${s.tone && !busy ? ` ${s.tone}` : ""}`}>
		<button role="switch" class="switch" aria-checked=${s.on} aria-busy=${busy} disabled=${busy || g.link !== "open"} title=${s.cmd} onClick=${() => g.run(s.cmd)}>
			<span class="sw-label">${s.label}</span>
			<span class=${`track${s.on ? " on" : ""}${busy ? " busy" : ""}`} aria-hidden="true"><span class="thumb"></span></span>
		</button>
		<span class="note" aria-live="polite">${busy ? s.pending : s.note}</span>
	</div>`;
}

/** useStored is a choice this browser keeps, such as whether the chat
 * shows. It is this browser's alone, since a phone and a desktop want
 * different ones; where storage is refused, as in a private window, the
 * choice lasts the visit. */
export function useStored(key: string, first: boolean): [boolean, (on: boolean) => void] {
	const [on, setOn] = useState(() => {
		try {
			const v = localStorage.getItem(key);
			return v === null ? first : v === "on" || v === "shown";
		} catch {
			return first;
		}
	});
	const set = (v: boolean) => {
		setOn(v);
		try {
			localStorage.setItem(key, v ? "on" : "off");
		} catch {
			// Storage refused: the choice lasts this visit.
		}
	};
	return [on, set];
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
	skip: svg(html`<path d="m6 6 6 6-6 6M13 6l6 6-6 6" />`),
	plus: svg(html`<path d="M12 5v14M5 12h14" />`),
	copy: svg(html`<rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />`),
	search: svg(html`<circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />`),
	external: svg(html`<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />`),
	auto: svg(html`<path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" />`),
	pause: svg(html`<path d="M9 6v12M15 6v12" />`),
	yolo: svg(html`<path d="M13 2 4 14h7l-1 8 9-12h-7z" />`),
	hold: svg(html`<rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />`),
	list: svg(html`<path d="M4 6h16M4 12h16M4 18h16" />`),
	board: svg(html`<rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" />`),
	ticket: svg(html`<path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h6" />`),
	chat: svg(html`<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />`),
	alert: svg(html`<circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" />`),
	trash: svg(html`<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />`),
	send: svg(html`<path d="M12 19V5M5 12l7-7 7 7" />`),
	panel: svg(html`<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" />`),
	sun: svg(html`<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />`),
	moon: svg(html`<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />`),
	keys: svg(html`<rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />`),
};

/** copyText puts text on the clipboard. The page may be served on the
 * network over plain http, which is not a secure context, so
 * navigator.clipboard is missing there: a hidden textarea and execCommand
 * do it instead. */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard && isSecureContext) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Refused: try the old way.
	}
	const area = document.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	area.style.position = "fixed";
	area.style.opacity = "0";
	document.body.appendChild(area);
	area.select();
	try {
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		area.remove();
	}
}

/** copiedMs is how long a copy button says Copied. */
export const copiedMs = 1500;

/** CopyButton copies text, and says so for a moment. A copy changes
 * nothing in tkt, so it sends no command. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
	const [state, setState] = useState<"" | "copied" | "failed">("");
	const copy = async () => {
		setState((await copyText(text)) ? "copied" : "failed");
		setTimeout(() => setState(""), copiedMs);
	};
	return html`<button type="button" class=${`copy${state ? ` ${state}` : ""}`} aria-label=${label} title=${label} onClick=${copy} disabled=${!text}>
		${state === "copied" ? icons.check : icons.copy}<span class="copied" aria-live="polite">${state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : ""}</span>
	</button>`;
}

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
		${e?.hint && html`<div class="hint">Next: <code>${e.hint}</code> <${CopyButton} text=${e.hint} label="Copy the command" /></div>`}
	</div>`;
}

/** Loading says a view is on its way, as grey lines where its text
 * will be. */
export function Loading() {
	return html`<${Skeleton} />`;
}

/** Skeleton is grey lines that stand in for text on its way. */
export function Skeleton({ lines = 6, label = "Reading" }: { lines?: number; label?: string }) {
	return html`<div class="skeleton" role="status" aria-label=${label}>${Array.from({ length: lines }, (_, i) => html`<span style=${`width: ${88 - ((i * 23) % 40)}%`}></span>`)}</div>`;
}

export function TabLink({ ticket, tab, g, children }: { ticket: string; tab: Tab; g: Go; children: unknown }) {
	return html`<a href="#" onClick=${(e: MouseEvent) => {
		e.preventDefault();
		g.go({ ticket, tab });
	}}>${children}</a>`;
}
