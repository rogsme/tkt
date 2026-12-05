// The Ctrl+K palette and the keys panel. The palette finds a ticket, an
// act on the open one, a view or a chat command, and does what its button
// does: it sends the same slash command, or goes to the same view. A
// command that takes words fills the box, and Enter sends the line as you
// typed it, as the chat's composer would.

import type { Board, Command } from "../mirror.ts";
import { type Nav, type PaletteRow, paletteMatch, paletteRows, webKeys } from "./acts.ts";
import { type Go, icons } from "./bits.ts";
import { html, useEffect, useRef, useState } from "./vendor/preact.js";

/** shownRows bounds the palette's list, so a long board stays quick. */
const shownRows = 60;

export function Palette({ board, commands, nav, g, close }: { board?: Board; commands: Command[]; nav: Nav; g: Go; close: () => void }) {
	const [query, setQuery] = useState("");
	const [at, setAt] = useState(0);
	const input = useRef<HTMLInputElement | null>(null);
	const list = useRef<HTMLUListElement | null>(null);
	useEffect(() => input.current?.focus(), []);
	const row = "ticket" in nav ? board?.rows.find((r) => r.ticket === nav.ticket) : undefined;
	// A line that starts a command and goes on past its name is sent as it
	// stands; until then the palette finds.
	const line = /^\/\S+\s/.test(query) ? query.trim() : "";
	const rows = line ? [] : paletteMatch(paletteRows({ row, items: board?.items ?? [], rows: board?.rows ?? [], commands }), query).slice(0, shownRows);
	const pick = (r: PaletteRow) => {
		if (r.fill) {
			setQuery(r.fill);
			setAt(0);
			input.current?.focus();
			return;
		}
		close();
		if (r.cmd) g.run(r.cmd);
		else if (r.nav) g.go(r.nav);
	};
	useEffect(() => {
		list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" });
	}, [at]);
	const onKey = (e: KeyboardEvent) => {
		if (e.key === "Escape") {
			e.preventDefault();
			close();
		} else if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
			e.preventDefault();
			setAt((i) => Math.min(rows.length - 1, i + 1));
		} else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
			e.preventDefault();
			setAt((i) => Math.max(0, i - 1));
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (line) {
				close();
				g.run(line);
			} else if (rows[at]) pick(rows[at]);
		}
	};
	let group = "";
	return html`<div class="veil top-veil" onMouseDown=${(e: MouseEvent) => e.target === e.currentTarget && close()}>
		<div class="palette" role="dialog" aria-modal="true" aria-label="Find">
			<div class="palette-in">
				${icons.search}
				<input
					ref=${input}
					value=${query}
					placeholder=${row ? `Act on ${row.ticket}, or find a ticket, a view or a command` : "Find a ticket, a view or a command"}
					role="combobox"
					aria-expanded="true"
					aria-controls="palette-list"
					aria-activedescendant=${rows[at] ? `palette-${at}` : undefined}
					onInput=${(e: InputEvent) => {
						setQuery((e.target as HTMLInputElement).value);
						setAt(0);
					}}
					onKeyDown=${onKey}
				/>
				<kbd>Esc</kbd>
			</div>
			<ul class="palette-list" id="palette-list" role="listbox" ref=${list}>
				${line && html`<li class="hint-row">Enter sends <code>${line}</code></li>`}
				${!line && rows.length === 0 && html`<li class="hint-row">Nothing matches.</li>`}
				${rows.map((r, i) => {
					const head = r.group !== group ? r.group : "";
					group = r.group;
					return html`${head && html`<li class="group" role="presentation">${head}</li>`}
						<li id=${`palette-${i}`} role="option" aria-selected=${i === at} class=${i === at ? "on" : ""} onMouseMove=${() => i !== at && setAt(i)} onClick=${() => pick(r)}>
							<span class="p-label">${r.label}</span>
							${r.detail && html`<span class="p-detail">${r.detail}</span>`}
							${r.cmd && html`<code class="p-cmd">${r.cmd}</code>`}
						</li>`;
				})}
			</ul>
			<div class="palette-foot"><kbd>Up</kbd> <kbd>Down</kbd> move <kbd>Enter</kbd> runs <kbd>?</kbd> shows every key</div>
		</div>
	</div>`;
}

/** Keys lists the page's keys. */
export function Keys({ close }: { close: () => void }) {
	const box = useRef<HTMLDivElement | null>(null);
	useEffect(() => box.current?.focus(), []);
	return html`<div class="veil" onMouseDown=${(e: MouseEvent) => e.target === e.currentTarget && close()}>
		<div class="dialog keys" role="dialog" aria-modal="true" aria-label="Keys" tabindex="-1" ref=${box} onKeyDown=${(e: KeyboardEvent) => (e.key === "Escape" || e.key === "?") && (e.preventDefault(), close())}>
			<h2>Keys</h2>
			<p>They work anywhere but in a box you type in. The ticket keys act on the open ticket, as its buttons do, and the terminal's /board takes the same ones.</p>
			<dl>
				${webKeys.map((k) => html`<dt>${k.keys.split(/\s{2}/).map((x) => html`<kbd>${x}</kbd> `)}</dt><dd>${k.what}</dd>`)}
			</dl>
			<div class="actions"><button class="btn" onClick=${close}>Close</button></div>
		</div>
	</div>`;
}
