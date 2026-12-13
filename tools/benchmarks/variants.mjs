// Tests candidate clustering changes against the app as shipped, on real data.
//   node variants.mjs ../bench-results/rocus-bench-*.json
// Dataset A: the bench corpus (345 Reuters docs, 23 topics), MiniLM over REAL Qwen summaries
//            (embSummary, what the app embeds) and Qwen's own topic labels.
// Dataset B: results/reuters_emb.json (1,492 docs, 21 topics), MiniLM over title + 300 chars,
//            title-word topics. Used only to check that a winner on A still holds at larger N.
// Online clustering depends on insert order, so every variant runs on 6 orders (file order
// + 5 seeded shuffles) and reports the mean. cosineSimilarity / topicsMatch / averageEmbeddings
// are the repo's own (rocus_utils.mjs).
import fs from "node:fs";
import { cosineSimilarity, topicsMatch, toTitleCase } from "./rocus_utils.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const STOP = new Set("the a an of in on at to for and or is are was were be been being do does did can could will would should shall may might must you your yours we our ours they their it its what why how when where which who whom this that these those good bad best worst top new vs guide tips ways things need know make get all some more most much many no not yes if so than then but with without about into from by as".split(" "));
const titleTopic = (t) => toTitleCase((t || "").toLowerCase().split(/\W+/).filter((w) => !STOP.has(w) && w.length > 2).slice(0, 2).join(" "));

const R = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const A = R.corpusDocs.map((d) => ({ id: d.id, label: d.label, topic: d.topic || titleTopic(d.title) || "General", emb: d.embSummary }));
const Bfile = HERE + "out/reuters_emb.json"; // written by embed.mjs
const B = fs.existsSync(Bfile) ? JSON.parse(fs.readFileSync(Bfile, "utf8")).map((d) => ({ id: d.id, label: d.label, topic: titleTopic(d.title) || "General", emb: d.emb })) : null;

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (v) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };

// cfg: { join: "member" | "centroid", T, loose: null | { T, k } }
//   member   = the app's rule: walk neighbours by similarity, join the first one's cluster at >= T
//   centroid = compare to each cluster's mean vector, join the best one at >= T
//   loose    = also join at >= loose.T if topicsMatch; k limits it to the k nearest (member)
//              or k best clusters (centroid). k = Infinity is the app as shipped.
function cluster(docs, cfg) {
	const clusters = []; // { topic, members: [idx], sum: Float64Array }
	const of = new Array(docs.length);
	let joins = 0, wrong = 0, looseJoins = 0, looseWrong = 0;
	const majority = (c) => { const m = new Map(); for (const i of c.members) m.set(docs[i].label, (m.get(docs[i].label) || 0) + 1); let b = null, n = -1; for (const [l, v] of m) if (v > n) { b = l; n = v; } return b; };
	docs.forEach((d, i) => {
		let target = null, how = null;
		if (cfg.join === "member") {
			const sims = [];
			for (let j = 0; j < i; j++) sims.push([j, dot(d.emb, docs[j].emb)]) // vectors are L2-normalised, so dot == the repo cosineSimilarity (checked to <1e-4);
			sims.sort((a, b) => b[1] - a[1]);
			for (let r = 0; r < sims.length; r++) {
				const [j, s] = sims[r];
				const c = of[j];
				if (s >= cfg.T) { target = c; how = "strict"; break; }
				if (cfg.loose && r < cfg.loose.k && s >= cfg.loose.T && topicsMatch(d.topic, clusters[c].topic)) { target = c; how = "loose"; break; }
				if (s < Math.min(cfg.T, cfg.loose ? cfg.loose.T : cfg.T)) break;
			}
		} else {
			const scored = clusters.map((c, ci) => [ci, dot(d.emb, norm(Array.from(c.sum)))]).sort((a, b) => b[1] - a[1]);
			if (scored.length && scored[0][1] >= cfg.T) { target = scored[0][0]; how = "strict"; }
			else if (cfg.loose) for (const [ci, s] of scored.slice(0, cfg.loose.k)) { if (s >= cfg.loose.T && topicsMatch(d.topic, clusters[ci].topic)) { target = ci; how = "loose"; break; } }
		}
		if (target === null) { clusters.push({ topic: d.topic, members: [i], sum: Float64Array.from(d.emb) }); of[i] = clusters.length - 1; return; }
		const c = clusters[target];
		const bad = majority(c) !== d.label;
		joins++; if (bad) wrong++;
		if (how === "loose") { looseJoins++; if (bad) looseWrong++; }
		c.members.push(i); for (let k = 0; k < d.emb.length; k++) c.sum[k] += d.emb[k];
		of[i] = target;
	});
	const sizes = clusters.map((c) => c.members.length);
	return {
		ari: ari(docs.map((d) => d.label), of), clusters: clusters.length,
		singletonShare: docs.length ? sizes.filter((s) => s === 1).length / docs.length : 0,
		wrongJoins: joins ? wrong / joins : 0, looseShare: joins ? looseJoins / joins : 0, looseWrong: looseJoins ? looseWrong / looseJoins : 0,
	};
}

function ari(t, p) {
	const c2 = (n) => (n * (n - 1)) / 2, T = new Map(), A_ = new Map(), B_ = new Map();
	for (let i = 0; i < t.length; i++) { const k = t[i] + "|" + p[i]; T.set(k, (T.get(k) || 0) + 1); A_.set(t[i], (A_.get(t[i]) || 0) + 1); B_.set(p[i], (B_.get(p[i]) || 0) + 1); }
	let x = 0; for (const v of T.values()) x += c2(v); let sa = 0; for (const v of A_.values()) sa += c2(v); let sb = 0; for (const v of B_.values()) sb += c2(v);
	const e = (sa * sb) / c2(t.length), m = (sa + sb) / 2; return (x - e) / (m - e);
}

function orders(docs, n = 5) {
	const out = [docs];
	for (let seed = 1; seed <= n; seed++) {
		let a = seed * 7919; const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const x = [...docs]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; }
		out.push(x);
	}
	return out;
}

function evaluate(docs, name, cfg, Ns) {
	const row = { variant: name };
	for (const N of Ns) {
		const runs = orders(docs).map((o) => cluster(o.slice(0, N), cfg));
		const mean = (k) => runs.reduce((s, r) => s + r[k], 0) / runs.length;
		const sd = Math.sqrt(runs.reduce((s, r) => s + (r.ari - mean("ari")) ** 2, 0) / runs.length);
		row[`ARI@${N}`] = `${mean("ari").toFixed(2)}±${sd.toFixed(2)}`;
		if (N === Ns.at(-1)) {
			row.clusters = Math.round(mean("clusters"));
			row["alone"] = (100 * mean("singletonShare")).toFixed(0) + "%";
			row["wrong joins"] = (100 * mean("wrongJoins")).toFixed(0) + "%";
			row["loose share"] = cfg.loose ? (100 * mean("looseShare")).toFixed(0) + "%" : "-";
			row["loose wrong"] = cfg.loose ? (100 * mean("looseWrong")).toFixed(0) + "%" : "-";
		}
	}
	return row;
}

export { A, B, cluster, evaluate, titleTopic };
export const SHIPPED = { join: "member", T: 0.65, loose: { T: 0.45, k: Infinity } };
if (import.meta.url !== `file://${process.argv[1]}`) { /* imported: skip the full run */ } else {
const variants = [["app as shipped (member 0.65, loose 0.45 unbounded)", SHIPPED]];
for (const T of [0.45, 0.5, 0.55, 0.6]) variants.push([`member ${T}, no loose`, { join: "member", T, loose: null }]);
for (const T of [0.5, 0.55, 0.6]) variants.push([`member ${T}, loose 0.45 top-5`, { join: "member", T, loose: { T: 0.45, k: 5 } }]);
variants.push(["member 0.65, loose 0.45 top-5", { join: "member", T: 0.65, loose: { T: 0.45, k: 5 } }]);
for (const T of [0.4, 0.45, 0.5, 0.55, 0.6]) variants.push([`centroid ${T}, no loose`, { join: "centroid", T, loose: null }]);
for (const T of [0.5, 0.55]) variants.push([`centroid ${T}, loose 0.4 top-3`, { join: "centroid", T, loose: { T: 0.4, k: 3 } }]);

console.log(`Dataset A: ${A.length} docs, ${new Set(A.map((d) => d.label)).size} topics, real Qwen summaries + labels. Mean of 6 insert orders.`);
const rowsA = variants.map(([n, c]) => evaluate(A, n, c, [100, 200, A.length]));
console.table(rowsA);
const out = { A: rowsA };
if (B) {
	console.log(`Dataset B: ${B.length} docs, ${new Set(B.map((d) => d.label)).size} topics, raw text + title topics (robustness check at larger N).`);
	const rowsB = variants.map(([n, c]) => evaluate(B, n, c, [500, B.length]));
	console.table(rowsB);
	out.B = rowsB;
}
fs.mkdirSync(HERE + "out", { recursive: true });
fs.writeFileSync(HERE + "out/variants.json", JSON.stringify(out, null, 1));
}
