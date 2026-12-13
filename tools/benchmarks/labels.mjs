// Does cleaning up Qwen's topic labels help clustering?
//   node labels.mjs ../bench-results/rocus-bench-*.json
// Labels only matter through the loose path (topicsMatch), so each rule is tested on the
// loose-path variants. Dataset A only: it's the one with real Qwen labels.
import { A, evaluate, SHIPPED } from "./variants.mjs";
import { topicsMatch, toTitleCase } from "./rocus_utils.mjs";

// Same list as STOPWORDS in src/composables/graphNode/utils.js
const STOP = new Set(["a", "an", "the", "and", "or", "of", "in", "on", "at", "to", "for", "with", "is", "are", "was", "were", "this", "that", "these", "those", "it", "its", "be", "by", "as", "from", "about", "into", "your", "my", "i", "you"]);
const latin = (s) => s.replace(/[^\p{Script=Latin}0-9 '&.-]/gu, "").replace(/\s+/g, " ").trim();
const words = (s) => latin(s).split(" ").filter((w) => w && !STOP.has(w.toLowerCase()));

const RULES = {
	"as is": (s) => s,
	"strip non-Latin": (s) => latin(s),
	"first 2 words": (s) => toTitleCase(words(s).slice(0, 2).join(" ")),
	"last 2 words": (s) => toTitleCase(words(s).slice(-2).join(" ")),
	"last word": (s) => toTitleCase(words(s).slice(-1).join(" ")),
};

const CONFIGS = [
	["shipped", SHIPPED],
	["member 0.6 + loose top-5", { join: "member", T: 0.6, loose: { T: 0.45, k: 5 } }],
	["centroid 0.5 + loose top-3", { join: "centroid", T: 0.5, loose: { T: 0.4, k: 3 } }],
	["centroid 0.55 + loose top-3", { join: "centroid", T: 0.55, loose: { T: 0.4, k: 3 } }],
];

// How good is topicsMatch as a same-topic detector under each rule?
const diag = [];
for (const [name, f] of Object.entries(RULES)) {
	const t = A.map((d) => f(d.topic) || "General");
	let sameM = 0, same = 0, crossM = 0, cross = 0;
	for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) {
		const m = topicsMatch(t[i], t[j]);
		if (A[i].label === A[j].label) { same++; if (m) sameM++; } else { cross++; if (m) crossM++; }
	}
	diag.push({
		rule: name, "distinct labels": new Set(t.map((x) => x.toLowerCase())).size,
		"avg words": (t.reduce((s, x) => s + x.split(" ").length, 0) / t.length).toFixed(1),
		"same-topic pairs matched": ((100 * sameM) / same).toFixed(1) + "%",
		"cross-topic pairs matched": ((100 * crossM) / cross).toFixed(1) + "%",
		"precision": ((100 * sameM) / Math.max(1, sameM + crossM)).toFixed(0) + "%",
	});
}
console.log(`topicsMatch on all ${A.length * (A.length - 1) / 2} doc pairs (23 true topics)`);
console.table(diag);

const rows = [];
for (const [cname, cfg] of CONFIGS) for (const [rname, f] of Object.entries(RULES)) {
	const docs = A.map((d) => ({ ...d, topic: f(d.topic) || "General" }));
	rows.push(evaluate(docs, `${cname} | ${rname}`, cfg, [100, A.length]));
}
rows.push(evaluate(A, "reference: centroid 0.5, no loose (labels unused)", { join: "centroid", T: 0.5, loose: null }, [100, A.length]));
console.table(rows);
