// Replays saves through Rocus's live clustering code and measures how it degrades as N grows.
// Clustering + edge logic: exact port of src/composables/graphNode/useGraphEngine.js (main @ 7738d1a).
// cosineSimilarity / topicsMatch / averageEmbeddings imported from the repo's own utils.js.
import fs from "node:fs";
import { cosineSimilarity, topicsMatch, averageEmbeddings, toTitleCase } from "./rocus_utils.mjs";
const HERE = new URL(".", import.meta.url).pathname;

const docs = JSON.parse(fs.readFileSync(HERE + "out/reuters_emb.json", "utf8"));
const SIMILARITY_THRESHOLD = 0.65, LOOSE_SIMILARITY_THRESHOLD = 0.45, EDGE_THRESHOLD = 0.5;

// Rocus's own fallback topic (what it uses when Qwen fails): first two non-stopword title words.
const STOP = new Set("the a an of in on at to for and or is are was were be been being do does did can could will would should shall may might must you your yours we our ours they their it its what why how when where which who whom this that these those good bad best worst top new vs guide tips ways things need know make get all some more most much many no not yes if so than then but with without about into from by as".split(" "));
const titleTopic = (t) => toTitleCase(t.toLowerCase().split(/\W+/).filter((w) => !STOP.has(w) && w.length > 2).slice(0, 2).join(" "));

function run(mode) {
	const websites = {}, embeddings = {}, clusters = {};
	let nid = 0;
	const findSimilarWebsites = (target, excludeId) => {
		const out = [];
		for (const [id, e] of Object.entries(embeddings)) if (id !== excludeId) out.push({ websiteId: id, similarity: cosineSimilarity(target, e.v) });
		return out.sort((a, b) => b.similarity - a.similarity);
	};
	const assign = (websiteId, topic, embedding) => {
		for (const { websiteId: similarId, similarity } of findSimilarWebsites(embedding, websiteId)) {
			for (const [cid, c] of Object.entries(clusters)) {
				if (c.websites.includes(similarId)) {
					if (similarity >= SIMILARITY_THRESHOLD) { c.websites.push(websiteId); return { cid, how: "strict" }; }
					if (mode !== "strict-only" && similarity >= LOOSE_SIMILARITY_THRESHOLD && topicsMatch(topic, c.topic)) { c.websites.push(websiteId); return { cid, how: "loose" }; }
				}
			}
		}
		const cid = "c" + nid++;
		clusters[cid] = { id: cid, topic, websites: [websiteId] };
		return { cid, how: "new" };
	};

	const checkpoints = [100, 250, 500, 750, 1000, docs.length];
	const rows = [];
	let win = { n: 0, wrongJoin: 0, nnOther: 0, nnOtherAbove: 0, ms: 0, loose: 0, looseWrong: 0 };
	docs.forEach((d, i) => {
		const id = d.id;
		const topic = mode === "oracle-topics" ? toTitleCase(d.label) : titleTopic(d.title);
		// nearest-neighbour diagnostics before insert
		let best = -2, bestLabel = null;
		for (const [oid, e] of Object.entries(embeddings)) { const s = cosineSimilarity(d.emb, e.v); if (s > best) { best = s; bestLabel = websites[oid].label; } }
		const t0 = performance.now();
		const { cid, how } = assign(id, topic, d.emb);
		win.ms += performance.now() - t0;
		websites[id] = { id, label: d.label, cluster_id: cid };
		embeddings[id] = { v: d.emb };
		if (i > 0) {
			win.n++;
			if (bestLabel !== d.label) { win.nnOther++; if (best >= SIMILARITY_THRESHOLD) win.nnOtherAbove++; }
			if (how !== "new") {
				const maj = majority(clusters[cid].websites.filter((w) => w !== id).map((w) => websites[w].label));
				if (maj !== d.label) win.wrongJoin++;
				if (how === "loose") { win.loose++; if (maj !== d.label) win.looseWrong++; }
			}
		}
		if (checkpoints.includes(i + 1)) {
			rows.push({ mode, N: i + 1, ...snapshot(websites, clusters, embeddings), "wrong joins (window)": pct(win.wrongJoin, win.n), "NN is other topic & >=0.65": pct(win.nnOtherAbove, win.n), "loose joins wrong": win.loose ? pct(win.looseWrong, win.loose) : "-", "ms/save": (win.ms / Math.max(1, win.n)).toFixed(1) });
			win = { n: 0, wrongJoin: 0, nnOther: 0, nnOtherAbove: 0, ms: 0, loose: 0, looseWrong: 0 };
		}
	});
	return rows;
}

function majority(labels) { const m = new Map(); for (const l of labels) m.set(l, (m.get(l) || 0) + 1); let b = null, bn = -1; for (const [l, n] of m) if (n > bn) { b = l; bn = n; } return b; }
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(0) + "%" : "-");

function snapshot(websites, clusters, embeddings) {
	const ids = Object.keys(websites);
	const truth = ids.map((i) => websites[i].label), pred = ids.map((i) => websites[i].cluster_id);
	const cl = Object.values(clusters);
	let pure = 0; for (const c of cl) { const labels = c.websites.map((w) => websites[w].label); const m = majority(labels); pure += labels.filter((l) => l === m).length; }
	const sizes = cl.map((c) => c.websites.length).sort((a, b) => b - a);
	// cluster-to-cluster edges, as fetchSimilarities builds them for the all-clusters view
	const multi = cl.filter((c) => c.websites.length > 0);
	const cents = multi.map((c) => averageEmbeddings(c.websites.map((w) => embeddings[w].v)));
	let edges = 0;
	for (let a = 0; a < cents.length; a++) for (let b = a + 1; b < cents.length; b++) if (cosineSimilarity(cents[a], cents[b]) >= EDGE_THRESHOLD) edges++;
	const topicsPresent = new Set(truth).size;
	return { topics: topicsPresent, clusters: cl.length, singletons: sizes.filter((s) => s === 1).length, "largest cluster": pct(sizes[0], ids.length), purity: pct(pure, ids.length), ARI: ari(truth, pred).toFixed(2), "edges (>=0.5)": edges, "edges/cluster": ((2 * edges) / cl.length).toFixed(1) };
}

function ari(truth, pred) {
	const c2 = (n) => (n * (n - 1)) / 2, t = new Map(), a = new Map(), b = new Map();
	for (let i = 0; i < truth.length; i++) { const k = truth[i] + "|" + pred[i]; t.set(k, (t.get(k) || 0) + 1); a.set(truth[i], (a.get(truth[i]) || 0) + 1); b.set(pred[i], (b.get(pred[i]) || 0) + 1); }
	let x = 0; for (const v of t.values()) x += c2(v); let sa = 0; for (const v of a.values()) sa += c2(v); let sb = 0; for (const v of b.values()) sb += c2(v);
	const e = (sa * sb) / c2(truth.length), m = (sa + sb) / 2; return (x - e) / (m - e);
}

// Cosine distribution of the corpus at N=100 vs full
function cosStats(n) {
	const s = docs.slice(0, n), same = [], diff = [];
	for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) (s[i].label === s[j].label ? same : diff).push(cosineSimilarity(s[i].emb, s[j].emb));
	const q = (arr, p) => { const x = [...arr].sort((a, b) => a - b); return x[Math.min(x.length - 1, Math.floor(p * x.length))].toFixed(2); };
	const mean = (arr) => (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2);
	const above = (arr, t) => arr.filter((v) => v >= t).length;
	return { N: n, "same-topic mean": mean(same), "same-topic p10": q(same, 0.1), "same-topic pairs >=0.65": pct(above(same, 0.65), same.length), "cross-topic mean": mean(diff), "cross-topic p99": q(diff, 0.99), "cross-topic pairs >=0.65": above(diff, 0.65), "cross-topic pairs >=0.45": above(diff, 0.45) };
}

const allRows = [...run("strict-only"), ...run("title-topics"), ...run("oracle-topics")];
console.log("Cosine distribution (MiniLM-L6, title + opening text):");
console.table([cosStats(100), cosStats(500), cosStats(docs.length)]);
console.table(allRows);
fs.writeFileSync(HERE + "out/cluster_growth.json", JSON.stringify({ rows: allRows, cos: [cosStats(100), cosStats(500), cosStats(docs.length)] }, null, 1));
