// Markdown for the model's answers. What the model writes can quote a pull
// request or a web page, so raw HTML shows as text, links go only to web
// and mail addresses, and images show as links: nothing in an answer runs
// in the page or loads from elsewhere. A code block gets a copy button,
// which one listener on the page handles (app.ts), since this HTML goes in
// through innerHTML and carries no handlers of its own.

import { Marked } from "./vendor/marked.js";

const marked = new Marked({ gfm: true, breaks: false, async: false });

// A human verification step keeps its lines as written: "Expected:" goes on
// a line of its own.
const stepMarked = new Marked({ gfm: true, breaks: true, async: false });

const safety = {
	renderer: {
		html({ text }: { text: string }): string {
			return escape(text);
		},
		link(this: { parser: { parseInline(t: unknown[]): string } }, { href, title, tokens }: { href: string; title?: string | null; tokens: unknown[] }): string {
			const text = this.parser.parseInline(tokens);
			if (!safe(href)) return text;
			const t = title ? ` title="${escape(title)}"` : "";
			return `<a href="${escape(href)}"${t} target="_blank" rel="noopener noreferrer">${text}</a>`;
		},
		code({ text, lang, escaped }: { text: string; lang?: string; escaped?: boolean }): string {
			const body = (escaped ? text : escape(text)).replace(/\n$/, "");
			const name = lang?.match(/^\S+/)?.[0];
			const cls = name ? ` class="language-${escape(name)}"` : "";
			return `<div class="code-block">${copyButton}<pre><code${cls}>${body}</code></pre></div>\n`;
		},
		image({ href, text }: { href: string; text: string }): string {
			const label = escape(text || href);
			return safe(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
		},
	},
};
marked.use(safety);
stepMarked.use(safety);

/** md renders markdown as HTML that is safe to put in the page. */
export function md(text: string): string {
	return marked.parse(text) as string;
}

/** mdStep renders a human verification step's text, or a review's
 * summary, keeping its lines: "Expected:" and "Reviewed head:" go on lines
 * of their own. */
export function mdStep(text: string): string {
	return stepMarked.parse(text) as string;
}

/** copyButton is the button each code block carries. Its icon is the
 * page's copy icon (bits.ts), written out, since this module draws HTML
 * as text and imports nothing from Preact. */
const copyButton = `<button type="button" class="copy" aria-label="Copy" title="Copy"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg><span class="copied" aria-live="polite"></span></button>`;

function safe(href: string): boolean {
	return /^(https?:|mailto:)/i.test(href.trim());
}

function escape(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
