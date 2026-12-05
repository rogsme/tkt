// The tkt agent's web page: the board on the left, a ticket or another
// view in the middle, and the chat, mirrored, on the right. On a narrower
// screen, such as a folding phone open, the board slides in as a drawer;
// on a phone's width, one of the three fills the screen at a time, with
// tabs at the bottom. It draws what
// the chat sends over the WebSocket and sends back what you type, the
// answers to the chat's questions, a stop, your light or dark choice, and
// queries for the views it reads. Every button sends a slash command
// through the chat, as if you typed it in the terminal.

import type { Dialog, Theme, ToPage } from "../mirror.ts";
import { type Incident, incidentText, typedMatches } from "../model.ts";
import { type Mark, tally } from "../report.ts";
import { hashOf, keyCmd, type Nav, navOf, type Tab, tabs, ticketOrder, type View } from "./acts.ts";
import { copiedMs, copyText, type Go, icons, More, RunButton, useStored } from "./bits.ts";
import { Left } from "./left.ts";
import { md, mdStep } from "./md.ts";
import { Keys, Palette } from "./palette.ts";
import { dropAll, type Send, settle } from "./query.ts";
import { apply, type Event, initial, needs, type State, title } from "./state.ts";
import { Composer, Transcript } from "./talk.ts";
import { Ticket } from "./ticket.ts";
import { BoardView, ChoresView, StartView, StatsView, SuggestView, VersionView } from "./views.ts";
import { html, render, useEffect, useMemo, useReducer, useRef, useState } from "./vendor/preact.js";

function App() {
	const [s, dispatch] = useReducer(apply, initial) as [State, (e: Event) => void];
	const [nav, setNav] = useState<Nav>(() => navOf(location.hash));
	const now = useNow();
	const layout = useLayout();
	// pane is the one that fills a phone's screen; drawer whether the
	// board's drawer is open on a mid-sized one. Going anywhere shows
	// where you went.
	const [pane, setPane] = useState<Pane>("main");
	const [drawer, setDrawer] = useState(false);
	const go = (n: Nav) => {
		setPane("main");
		setDrawer(false);
		setNav(n);
		const h = hashOf(n);
		if (location.hash !== h) history.pushState(null, "", h === "#" ? location.pathname : h);
	};
	useEffect(() => {
		const back = () => setNav(navOf(location.hash));
		addEventListener("popstate", back);
		return () => removeEventListener("popstate", back);
	}, []);
	const send = useLink(dispatch, (o) => go(o.ticket ? { ticket: o.ticket, tab: o.tab as Tab } : { board: true }));
	const g: Go = useMemo(
		() => ({
			send,
			link: s.link,
			run: (cmd: string) => {
				if (send({ t: "send", text: cmd, images: [] })) dispatch({ t: "press", cmd });
			},
			go,
			pressed: s.pressed.map((p) => p.cmd),
		}),
		[send, s.link, s.pressed],
	);
	// A command that answers with nothing the page sees, such as one that
	// opens a view, lets its button go after a while. One whose job runs
	// keeps it until the job ends.
	const waiting = s.pressed.filter((p) => !p.job).map((p) => p.cmd);
	useEffect(() => {
		const timers = waiting.map((cmd) => setTimeout(() => dispatch({ t: "unpress", cmd }), 10_000));
		return () => timers.forEach(clearTimeout);
	}, [waiting.join("\n")]);
	// asked counts the questions that closed, so a view that a question
	// changes, such as the checklist's marks, reads again.
	const asked = useClosed(s.dialogs);
	useEffect(() => {
		document.title = title(s);
	}, [s.repo, s.link, s.dialogs.length, s.board]);
	useEffect(() => {
		if (s.theme) document.documentElement.dataset.theme = s.theme;
	}, [s.theme]);
	const [chat, setChat] = useChatShown();
	// On a phone the chat is a pane of its own, whatever the wider
	// screen's choice is.
	const chatShown = layout === "one" ? pane === "chat" : chat;
	const showChat = (on: boolean) => (layout === "one" ? setPane(on ? "chat" : "main") : setChat(on));
	const [over, setOver] = useState<"" | "palette" | "keys">("");
	useKeys({ s, nav, g, chat: chatShown, setChat: showChat, over, setOver });
	useEffect(() => {
		if (layout !== "two") setDrawer(false);
	}, [layout]);
	useEffect(() => {
		if (!drawer) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setDrawer(false);
		};
		addEventListener("keydown", onKey);
		return () => removeEventListener("keydown", onKey);
	}, [drawer]);
	const dialog = s.dialogs[0];
	return html`<div class=${`app layout-${layout} pane-${pane}${drawer ? " drawer-open" : ""}`}>
		<${Top} s=${s} g=${g} nav=${nav} dispatch=${dispatch} chat=${chat} setChat=${setChat} find=${() => setOver("palette")} keys=${() => setOver("keys")} layout=${layout} drawer=${drawer} setDrawer=${setDrawer} />
		<${Banner} link=${s.link} />
		<${Incidents} list=${s.board?.incidents ?? []} g=${g} />
		<div class=${`cols${chat ? "" : " no-chat"}`}>
			<aside class="left" aria-label="Board" inert=${layout === "two" && !drawer ? true : undefined}><${Left} board=${s.board} nav=${nav} g=${g} now=${now} /></aside>
			${layout === "two" && drawer && html`<div class="scrim" onClick=${() => setDrawer(false)}></div>`}
			<main class="center"><${Center} s=${s} nav=${nav} g=${g} now=${now} asked=${asked} /></main>
			<section class="right" aria-label="Chat" hidden=${!chatShown}>
				<${Transcript} items=${s.items} live=${s.live} link=${s.link} shown=${chatShown} />
				<${Composer} s=${s} send=${send} shown=${chatShown} />
			</section>
		</div>
		${layout === "one" && html`<${BottomTabs} s=${s} nav=${nav} pane=${pane} setPane=${setPane} />`}
		${dialog && html`<${Ask} key=${dialog.id} d=${dialog} send=${send} />`}
		${!dialog && over === "palette" && html`<${Palette} board=${s.board} commands=${s.commands} nav=${nav} g=${g} close=${() => setOver("")} />`}
		${!dialog && over === "keys" && html`<${Keys} close=${() => setOver("")} />`}
		<${Toasts} s=${s} dispatch=${dispatch} />
	</div>`;
}

function Center({ s, nav, g, now, asked }: { s: State; nav: Nav; g: Go; now: number; asked: number }) {
	if ("ticket" in nav) return html`<${Ticket} key=${nav.ticket} id=${nav.ticket} tab=${nav.tab} board=${s.board} g=${g} now=${now} asked=${asked} />`;
	if ("view" in nav) {
		switch (nav.view) {
			case "start":
				return html`<${StartView} g=${g} />`;
			case "suggest":
				return html`<${SuggestView} g=${g} now=${now} />`;
			case "chores":
				return html`<${ChoresView} g=${g} now=${now} />`;
			case "stats":
				return html`<${StatsView} g=${g} />`;
			case "version":
				return html`<${VersionView} g=${g} />`;
		}
	}
	return html`<${BoardView} board=${s.board} g=${g} now=${now} />`;
}

/** Layout is how the page lays out: three columns on a wide screen, two
 * panes with the board in a drawer on a mid-sized one, such as a folding
 * phone open, and one pane at a time on a phone's width. */
type Layout = "three" | "two" | "one";
type Pane = "list" | "main" | "chat";

/** oneUnder and twoUnder are the widths in CSS pixels under which the page
 * shows one pane, or two. A Galaxy Z Fold's cover screen is about 344
 * wide and its inner screen about 690 to 830. */
const oneUnder = 600;
const twoUnder = 1100;

/** useLayout follows the window's width, so folding or unfolding a phone
 * changes the layout at once. The panes stay mounted across a change, so
 * a half-typed message and the open ticket survive it. */
function useLayout(): Layout {
	const read = (): Layout => (innerWidth < oneUnder ? "one" : innerWidth < twoUnder ? "two" : "three");
	const [layout, setLayout] = useState<Layout>(read);
	useEffect(() => {
		const queries = [matchMedia(`(max-width: ${oneUnder - 0.02}px)`), matchMedia(`(max-width: ${twoUnder - 0.02}px)`)];
		const change = () => setLayout(read());
		for (const q of queries) q.addEventListener("change", change);
		return () => {
			for (const q of queries) q.removeEventListener("change", change);
		};
	}, []);
	return layout;
}

/** BottomTabs switches a phone's one pane: the board's list, the ticket
 * or view you went to last, and the chat. */
function BottomTabs({ s, nav, pane, setPane }: { s: State; nav: Nav; pane: Pane; setPane: (p: Pane) => void }) {
	const n = needs(s.board);
	const main = "ticket" in nav ? nav.ticket : "view" in nav ? (views.find((v) => v.view === nav.view)?.label ?? "Board") : "Board";
	const tab = (p: Pane, icon: unknown, label: string, extra: unknown) =>
		html`<button role="tab" aria-selected=${pane === p} class=${pane === p ? "on" : ""} onClick=${() => {
			setPane(p);
			if (p === "main") scrollTo(0, 0);
		}}>${icon}<span class="bt-label">${label}</span>${extra}</button>`;
	return html`<nav class="bottom-tabs" role="tablist" aria-label="Panes">
		${tab("list", icons.list, "Tickets", n > 0 && html`<span class="count warn">${n}</span>`)}
		${tab("main", "ticket" in nav ? icons.ticket : icons.board, main, null)}
		${tab("chat", icons.chat, "Chat", s.busy ? html`<span class="dot busy" title="the model works"></span>` : null)}
	</nav>`;
}

/** useNow is the time, a tick every ten seconds, for the ages the board
 * shows. */
function useNow(): number {
	const [now, setNow] = useState(Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 10_000);
		return () => clearInterval(t);
	}, []);
	return now;
}

/** useKeys gives the page its keys, as webKeys in acts.ts lists them.
 * One listener serves them all. It leaves a key alone while you type in a
 * box, while a question, the palette or a menu is open, and while Ctrl,
 * Alt or Meta is held, except Ctrl+K, which opens the palette from
 * anywhere. A ticket key sends what the ticket's button sends, so a risky
 * one asks the question it asks in the terminal. */
function useKeys(p: { s: State; nav: Nav; g: Go; chat: boolean; setChat: (on: boolean) => void; over: string; setOver: (o: "" | "palette" | "keys") => void }) {
	const latest = useRef(p);
	latest.current = p;
	const prefix = useRef(0);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const { s, nav, g, chat, setChat, over, setOver } = latest.current;
			if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setOver(over === "palette" ? "" : "palette");
				return;
			}
			if (over || s.dialogs.length > 0 || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
			const t = e.target as HTMLElement | null;
			if (t?.closest?.("input, textarea, select, [contenteditable], [role=menu]")) return;
			const row = "ticket" in nav ? s.board?.rows.find((r) => r.ticket === nav.ticket) : undefined;
			const tab = "ticket" in nav ? nav.tab : undefined;
			// g starts a two-key move: g b to the board, g s to Start.
			const g2 = Date.now() - prefix.current < 1200;
			prefix.current = 0;
			if (g2 && (e.key === "b" || e.key === "s")) {
				e.preventDefault();
				g.go(e.key === "b" ? { board: true } : { view: "start" });
				return;
			}
			const tabAt = (i: number) => row && g.go({ ticket: row.ticket, tab: tabs[(i + tabs.length) % tabs.length].tab });
			const at = tabs.findIndex((x) => x.tab === tab);
			switch (e.key) {
				case "g":
					prefix.current = Date.now();
					break;
				case "?":
					setOver("keys");
					break;
				case "j":
				case "k": {
					const list = ticketOrder(s.board?.rows ?? [], s.board?.items ?? []);
					if (list.length === 0) return;
					const i = row ? list.findIndex((r) => r.ticket === row.ticket) : -1;
					const next = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === "j" ? 1 : -1)));
					g.go({ ticket: list[next].ticket, tab: tab ?? "message" });
					break;
				}
				case "[":
				case "]":
					if (!row) return;
					tabAt(at + (e.key === "]" ? 1 : -1));
					break;
				case "/":
					if (!chat) setChat(true);
					requestAnimationFrame(() => {
						const box = document.querySelector<HTMLTextAreaElement>(".composer textarea");
						if (!box || box.disabled) return;
						box.focus();
						box.value = "/";
						box.dispatchEvent(new Event("input", { bubbles: true }));
					});
					break;
				case "t": {
					const tell = document.querySelector<HTMLButtonElement>(".t-head [data-reply]");
					if (!tell) return;
					tell.click();
					requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".t-head .reply textarea")?.focus());
					break;
				}
				case "i": {
					const first = document.querySelector<HTMLElement>(".inbox .item-main");
					if (!first) return;
					first.focus();
					break;
				}
				default: {
					if (/^[1-9]$/.test(e.key)) {
						if (!row || Number(e.key) > tabs.length) return;
						tabAt(Number(e.key) - 1);
						break;
					}
					const cmd = keyCmd(e.key, row);
					if (!cmd || g.link !== "open") return;
					g.run(cmd);
				}
			}
			e.preventDefault();
		};
		addEventListener("keydown", onKey);
		return () => removeEventListener("keydown", onKey);
	}, []);
}

/** useChatShown is whether the chat column shows. It stays mounted while
 * hidden, so a half-typed message survives. */
function useChatShown(): [boolean, (on: boolean) => void] {
	return useStored("tkt.chat", true);
}

function useClosed(dialogs: Dialog[]): number {
	const [n, setN] = useState(0);
	const had = useRef(0);
	useEffect(() => {
		if (dialogs.length < had.current) setN((x) => x + 1);
		had.current = dialogs.length;
	}, [dialogs.length]);
	return n;
}

/** useLink keeps the WebSocket to the chat open, and opens it again when
 * the chat goes away and comes back. Answers to queries go to whoever
 * asked; a view a command opens goes to open. */
function useLink(dispatch: (e: Event) => void, open: (o: { ticket: string; tab: string }) => void): Send {
	const ws = useRef<WebSocket | null>(null);
	const opener = useRef(open);
	opener.current = open;
	useEffect(() => {
		let wait = 1000;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const connect = () => {
			const sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
			ws.current = sock;
			let opened = false;
			sock.onopen = () => {
				opened = true;
				wait = 1000;
			};
			sock.onmessage = (ev) => {
				let msg: ToPage;
				try {
					msg = JSON.parse(String(ev.data)) as ToPage;
				} catch {
					// A message the page cannot read; the next hello sets it right.
					return;
				}
				if (msg.t === "result") settle(msg.id, msg.value);
				else if (msg.t === "open") opener.current(msg);
				else dispatch(msg);
			};
			sock.onclose = async () => {
				ws.current = null;
				dropAll();
				if (stopped) return;
				dispatch({ t: "link", link: opened ? "closed" : await why() });
				timer = setTimeout(connect, wait);
				wait = Math.min(wait * 2, 5000);
			};
		};
		connect();
		return () => {
			stopped = true;
			clearTimeout(timer);
			ws.current?.close();
		};
	}, []);
	return useMemo(
		() => (msg: unknown) => {
			if (ws.current?.readyState !== WebSocket.OPEN) return false;
			ws.current.send(JSON.stringify(msg));
			return true;
		},
		[],
	);
}

/** why tells a chat that is gone from one that shuts this page out, as
 * after a new chat took another token. */
async function why(): Promise<"closed" | "denied"> {
	try {
		const r = await fetch("/app/style.css", { cache: "no-store" });
		return r.status === 401 ? "denied" : "closed";
	} catch {
		return "closed";
	}
}

/** views are the header's links: the board, then the repository's views. */
const views: { label: string; view?: View }[] = [{ label: "Board" }, { label: "Start", view: "start" }, { label: "Suggest", view: "suggest" }, { label: "Chores", view: "chores" }, { label: "Stats", view: "stats" }, { label: "Version", view: "version" }];

function Top({ s, g, nav, dispatch, chat, setChat, find, keys, layout, drawer, setDrawer }: { s: State; g: Go; nav: Nav; dispatch: (e: Event) => void; chat: boolean; setChat: (on: boolean) => void; find: () => void; keys: () => void; layout: Layout; drawer: boolean; setDrawer: (on: boolean) => void }) {
	const dark = s.theme ? s.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
	const flip = () => {
		const theme: Theme = dark ? "light" : "dark";
		dispatch({ t: "theme-local", theme });
		g.send({ t: "theme", theme });
	};
	const state = s.link !== "open" ? "" : s.busy ? "working" : "ready";
	const w = s.board?.watch;
	const n = needs(s.board);
	return html`<header class="top">
		${layout === "two" &&
		html`<button class="btn quiet square drawer-btn" onClick=${() => setDrawer(!drawer)} aria-expanded=${drawer} title=${drawer ? "Hide the tickets" : "Show the tickets"} aria-label=${drawer ? "Hide the tickets" : "Show the tickets"}>
			${icons.list}${n > 0 && html`<span class="count warn">${n}</span>`}
		</button>`}
		<h1><a href="#" class="plain" onClick=${(e: MouseEvent) => {
			e.preventDefault();
			g.go({ board: true });
		}}>${s.repo ? `tkt ${s.repo}` : "tkt"}</a></h1>
		<nav class="views" aria-label="Views">
			${views.map((v) => {
				const on = v.view ? "view" in nav && nav.view === v.view : "board" in nav;
				return html`<a href=${`#${v.view ?? ""}`} class=${on ? "on" : ""} aria-current=${on ? "page" : undefined} onClick=${(e: MouseEvent) => {
					e.preventDefault();
					g.go(v.view ? { view: v.view } : { board: true });
				}}>${v.label}${v.view === "version" && s.board?.update && html`<span class="badge ok" title=${`tkt ${s.board.update} is out`}>${s.board.update}</span>`}</a>`;
			})}
		</nav>
		${layout !== "three" &&
		html`<${More}
			label="Views"
			icon=${icons.board}
			acts=${views.map((v) => ({ label: v.label, description: v.view ? `Open ${v.label}` : "Open the board" }))}
			onPick=${(a: { label: string }) => {
				const v = views.find((x) => a.label === x.label);
				if (v) g.go(v.view ? { view: v.view } : { board: true });
			}}
		/>`}
		<span class="spacer"></span>
		<button class="find" onClick=${find} aria-label="Find" title="Find a ticket, an action, a command or a view (Ctrl+K)">${icons.search}<span>Find</span><kbd>Ctrl K</kbd></button>
		${w && html`<span class=${`chip watch-${w}`} title="tkt watch keeps tickets moving: it syncs bases, fixes checks and carries out merge orders"><span class="dot"></span>watch ${w}</span>`}
		${state && html`<span class="status" title="the model in the chat"><span class=${`dot ${s.busy ? "busy" : "on"}`}></span>model ${state}</span>`}
		${layout !== "one" &&
		html`<button class="btn quiet square" onClick=${() => setChat(!chat)} aria-pressed=${chat} title=${chat ? "Hide the chat" : "Show the chat"} aria-label=${chat ? "Hide the chat" : "Show the chat"}>
			${icons.panel}
		</button>`}
		<button class="btn quiet square keys-btn" onClick=${keys} title="Keys (?)" aria-label="Keys">${icons.keys}</button>
		<button class="btn quiet square" onClick=${flip} title=${dark ? "Switch to light" : "Switch to dark"} aria-label=${dark ? "Switch to light" : "Switch to dark"}>
			${dark ? icons.sun : icons.moon}
		</button>
	</header>`;
}


function Banner({ link }: { link: State["link"] }) {
	if (link === "open") return null;
	if (link === "connecting") return html`<div class="banner">Reaching the chat...</div>`;
	if (link === "denied") return html`<div class="banner bad">This page's token is no longer the chat's. Run tkt web, or /web in the chat, for a fresh address.</div>`;
	return html`<div class="banner bad">The chat is closed. This page comes back by itself once a tkt agent chat serves it again.</div>`;
}

/** Incidents is what the status pages report, which holds tkt watch's
 * agent runs back until it ends, or until you ignore it. Ignoring covers
 * every incident reported now, as tkt incidents --ignore does, so the
 * banner has one button for all of them. */
function Incidents({ list, g }: { list: Incident[]; g: Go }) {
	if (list.length === 0) return null;
	const held = list.some((i) => !i.ignored);
	return html`<div class=${held ? "banner bad incidents" : "banner warn incidents"}>
		<div class="lines">
			${list.map((i) => html`<div>${incidentText(i)} ${i.url && html`<a href=${i.url} target="_blank" rel="noopener noreferrer">${i.page}</a>`}</div>`)}
		</div>
		${held
			? html`<${RunButton} g=${g} cmd="/incidents ignore" cls="btn small" title="tkt watch and tkt auto start agents through these incidents until each ends">Start agents anyway<//>`
			: html`<${RunButton} g=${g} cmd="/incidents off" cls="btn small quiet" title="tkt watch and tkt auto hold agents back again until these incidents end">Hold again<//>`}
	</div>`;
}

/** Ask shows the chat's oldest open question. The terminal shows it too,
 * and whichever you answer first closes the other. */
function Ask({ d, send }: { d: Dialog; send: Send }) {
	const [text, setText] = useState(d.prefill ?? "");
	const [typing, setTyping] = useState(false);
	const [marks, setMarks] = useState<Mark[]>(d.marks ?? []);
	const box = useRef<HTMLElement | null>(null);
	const first = useRef<HTMLElement | null>(null);
	const answer = (value: unknown) => send({ t: "answer", id: d.id, value });
	// A field takes focus, so you can type at once. Buttons do not: a stray
	// Enter, such as the one that sent the command, must not answer a
	// question like "Remove ACM-12?".
	useEffect(() => {
		(first.current ?? box.current)?.focus();
	}, [typing]);
	const onKey = (e: KeyboardEvent) => {
		if (e.key === "Escape") {
			e.preventDefault();
			if (typing) setTyping(false);
			else answer(null);
			return;
		}
		if (d.kind === "ask" && !typing && /^[1-9]$/.test(e.key) && !(e.target instanceof HTMLInputElement)) {
			const o = d.options?.[Number(e.key) - 1];
			if (o) answer({ answer: o.label, typed: false });
		}
	};
	let body;
	switch (d.kind) {
		case "confirm":
			body = html`${d.message && html`<p>${d.message}</p>`}
				<div class="actions">
					<button class="btn quiet" onClick=${() => answer(false)}>No</button>
					<button class="btn" onClick=${() => answer(true)}>Yes</button>
				</div>`;
			break;
		case "input":
			body = html`<input ref=${first} value=${text} placeholder=${d.placeholder ?? ""} onInput=${(e: InputEvent) => setText((e.target as HTMLInputElement).value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && answer(text)} />
				<div class="actions">
					<button class="btn quiet" onClick=${() => answer(null)}>Cancel</button>
					<button class="btn" onClick=${() => answer(text)}>Send</button>
				</div>`;
			break;
		case "typed": {
			// Typing the id, not a click, confirms, so a stray click or Enter
			// throws nothing away.
			const ok = typedMatches(text, d.expect ?? "");
			body = html`<ul class="danger-box loses">
					${(d.lines ?? []).map((l) => html`<li>${l}</li>`)}
				</ul>
				<label class="typed-label" for=${`typed-${d.id}`}>Type <code>${d.expect}</code> to confirm</label>
				<input id=${`typed-${d.id}`} ref=${first} value=${text} autocomplete="off" spellcheck=${false} onInput=${(e: InputEvent) => setText((e.target as HTMLInputElement).value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && ok && answer(text)} />
				<div class="actions">
					<button class="btn quiet" onClick=${() => answer(null)}>Cancel</button>
					<button class="btn danger" disabled=${!ok} title=${ok ? "" : `Type ${d.expect} first`} onClick=${() => ok && answer(text)}>Confirm</button>
				</div>`;
			break;
		}
		case "editor":
			body = html`<textarea ref=${first} value=${text} onInput=${(e: InputEvent) => setText((e.target as HTMLTextAreaElement).value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && answer(text)}></textarea>
				<div class="actions">
					<button class="btn quiet" onClick=${() => answer(null)}>Cancel</button>
					<button class="btn" onClick=${() => answer(text)} title="Ctrl+Enter">Send</button>
				</div>`;
			break;
		case "ask":
			body = typing
				? html`<input ref=${first} value=${text} placeholder="Your answer" onInput=${(e: InputEvent) => setText((e.target as HTMLInputElement).value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && text.trim() && answer({ answer: text, typed: true })} />
						<div class="actions">
							<button class="btn quiet" onClick=${() => setTyping(false)}>Back</button>
							<button class="btn" onClick=${() => text.trim() && answer({ answer: text, typed: true })}>Send</button>
						</div>`
				: html`<div class="choices">
							${(d.options ?? []).map(
								(o, i) => html`<button class="choice" onClick=${() => answer({ answer: o.label, typed: false })}>
									<span class="n">${i + 1}</span>${o.label}${o.description && html`<span class="d">${o.description}</span>`}
								</button>`,
							)}
							${d.other && html`<button class="choice" onClick=${() => setTyping(true)}><span class="n">${(d.options?.length ?? 0) + 1}</span>Type something.</button>`}
						</div>
						<div class="actions"><button class="btn quiet" onClick=${() => answer(null)}>Cancel</button></div>`;
			break;
		case "checklist": {
			const set = (i: number, m: Mark) => setMarks((ms) => (d.steps ?? []).map((_, j) => (j === i ? m : (ms[j] ?? ""))));
			const steps = d.steps ?? [];
			const t = tally(marks, steps.length);
			body = html`${d.message && html`<p>${d.message}</p>`}
				${d.before && html`<div class="procedure-notes md" dangerouslySetInnerHTML=${{ __html: md(d.before) }}></div>`}
				<ol class="checklist">
					${steps.map((st, i) => {
						const m = marks[i] ?? "";
						return html`<li value=${st.n} class=${m || "open"}>
							<div class="step-text md" dangerouslySetInnerHTML=${{ __html: mdStep(st.text) }}></div>
							<div class="marks" role="group" aria-label=${`step ${st.n}`}>
								<span class="seg">
									${(["pass", "fail", "skip"] as Mark[]).map(
										(k) =>
											html`<button class=${`mark-btn ${k}${m === k ? " on" : ""}`} aria-pressed=${m === k} title=${m === k ? "Press again to clear" : ""} onClick=${() => set(i, m === k ? "" : k)}>${k === "pass" ? icons.check : k === "fail" ? icons.x : icons.skip}${k}</button>`,
									)}
								</span>
								${st.verified && html`<span class=${`state ${st.verified.toLowerCase().replace(" ", "-")}`}>verify-pr: ${st.verified.toLowerCase()}</span>`}
							</div>
						</li>`;
					})}
				</ol>
				${d.after && html`<div class="procedure-notes md" dangerouslySetInnerHTML=${{ __html: md(d.after) }}></div>`}
				<div class="actions">
					<span class="tally">${steps.length - t.open} of ${steps.length} marked${t.fail ? `, ${t.fail} failed` : ""}${t.skip ? `, ${t.skip} skipped` : ""}</span>
					<button class="btn quiet" onClick=${() => answer(null)} title="Close without keeping these marks">Cancel</button>
					<button class="btn" onClick=${() => answer(steps.map((_, i) => marks[i] ?? ""))}>Done</button>
				</div>`;
			break;
		}
	}
	return html`<div class="veil" onKeyDown=${onKey}>
		<div class=${`dialog${d.kind === "checklist" ? " wide" : ""}${d.kind === "typed" ? " danger" : ""}`} role=${d.kind === "typed" ? "alertdialog" : "dialog"} aria-modal="true" aria-label=${d.title} tabindex="-1" ref=${box}>
			<h2>${d.title}</h2>
			${body}
			<div class="where">The chat's pane asks this too; the first answer counts.</div>
		</div>
	</div>`;
}

function Toasts({ s, dispatch }: { s: State; dispatch: (e: Event) => void }) {
	return html`<div class="toasts" aria-live="polite">
		${s.toasts.map((t) => html`<${ToastView} key=${t.id} t=${t} dispatch=${dispatch} />`)}
	</div>`;
}

/** ToastView shows a notice for a few seconds, or until you click it. */
function ToastView({ t, dispatch }: { t: State["toasts"][number]; dispatch: (e: Event) => void }) {
	useEffect(() => {
		const timer = setTimeout(() => dispatch({ t: "dismiss", id: t.id }), 8000);
		return () => clearTimeout(timer);
	}, []);
	return html`<div class=${`toast ${t.level}`} title=${t.full ?? ""} onClick=${() => dispatch({ t: "dismiss", id: t.id })}>${t.text}</div>`;
}

// A code block's copy button comes in markdown's HTML, with no handler
// of its own (md.ts), so one listener serves them all.
document.addEventListener("click", async (e) => {
	const button = (e.target as Element | null)?.closest?.(".code-block > .copy");
	if (!(button instanceof HTMLButtonElement)) return;
	const code = button.parentElement?.querySelector("pre code");
	const ok = await copyText(code?.textContent ?? "");
	const said = button.querySelector(".copied");
	button.classList.toggle("copied", ok);
	button.classList.toggle("failed", !ok);
	if (said) said.textContent = ok ? "Copied" : "Copy failed";
	setTimeout(() => {
		button.classList.remove("copied", "failed");
		if (said) said.textContent = "";
	}, copiedMs);
});

render(html`<${App} />`, document.getElementById("app")!);
