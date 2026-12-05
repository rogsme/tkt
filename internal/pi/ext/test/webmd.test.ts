import assert from "node:assert/strict";
import { test } from "node:test";
import { md, mdStep } from "../web/md.ts";

test("a code block carries a copy button, and its text stays escaped", () => {
	const html = md("Run this:\n\n```sh\necho '<script>alert(1)</script>' && just test\n```\n");
	assert.match(html, /<div class="code-block"><button type="button" class="copy" aria-label="Copy"/);
	assert.match(html, /<pre><code class="language-sh">echo &#39;&lt;script&gt;alert\(1\)&lt;\/script&gt;&#39; &amp;&amp; just test<\/code><\/pre><\/div>/);
	assert.doesNotMatch(html, /<script>/);
	// The block's last newline goes, so a copy does not end in one.
	assert.doesNotMatch(html, /just test\n<\/code>/);
});

test("an indented block gets the button too, and inline code none", () => {
	assert.match(md("Text\n\n    tkt ls --json\n"), /class="copy"[\s\S]*<pre><code>tkt ls --json<\/code><\/pre>/);
	const inline = md("Run `tkt ls` first.");
	assert.match(inline, /<code>tkt ls<\/code>/);
	assert.doesNotMatch(inline, /class="copy"/);
});

test("a language name cannot break out of its class", () => {
	assert.doesNotMatch(md('```x"onmouseover="alert(1)\nhi\n```'), /class="language-x"onmouseover/);
});

test("a verification step's block gets the button as well", () => {
	assert.match(mdStep("Run:\n\n```\njust dev\n```"), /class="copy"/);
});
