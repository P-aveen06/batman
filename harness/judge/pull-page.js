const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text) => String(text ?? "").replace(/[&<>"']/gu, (char) => ENTITIES[char]);

function stateOf({ merged, draft }) {
    if (merged) return "Merged";
    return draft ? "Draft" : "Open";
}

export function pullHtml(pull) {
    const { number, title, body, base, head, diff } = pull;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simulated pull request ${escape(number)}</title>
<style>
body { max-width: 900px; margin: 0 auto; padding: 24px; font: 16px/1.5 system-ui, sans-serif; color: #161614; background: #fff; }
.note { padding: 12px 16px; border: 2px solid #ff5a1f; border-radius: 6px; }
pre { padding: 16px; overflow-x: auto; background: #f4f3ef; border-radius: 6px; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
</head>
<body>
<p class="note"><strong>SIMULATED pull request.</strong> It is not on GitHub, and nobody analysed it. The branch, the commits and the merge below are real Git work in the demo repo of this judge run.</p>
<h1>${escape(title)} #${escape(number)}</h1>
<p><strong>${stateOf(pull)}</strong>: ${escape(head.ref)} into ${escape(base.ref)}</p>
<h2>Description</h2>
<pre>${escape(body)}</pre>
<h2>Changed files</h2>
<pre>${escape(diff)}</pre>
</body>
</html>
`;
}
