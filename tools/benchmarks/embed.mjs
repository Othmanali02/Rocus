// Embed a Reuters-21578 sample with the same MiniLM export and pooling Rocus uses.
import fs from "node:fs";
import { pipeline, env } from "@huggingface/transformers";
const HERE = new URL(".", import.meta.url).pathname;
env.allowRemoteModels = false; env.localModelPath = HERE + "models/";
const root = process.argv[2] || HERE + "data/reuters";
const cats = fs.readFileSync(root + "/cats.txt", "utf8").trim().split("\n").map(l => l.trim().split(/\s+/));
const single = cats.filter(c => c.length === 2);
const byCat = {};
for (const [f, c] of single) (byCat[c] ||= []).push(f);
// mulberry32
let a = 42; const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const shuffle = (x) => { for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const CAP = 120, MIN = 40;
const docs = [];
for (const [c, fs_] of Object.entries(byCat)) {
  if (fs_.length < MIN) continue;
  for (const f of shuffle([...fs_]).slice(0, CAP)) {
    const raw = fs.readFileSync(`${root}/${f}`, "latin1").replace(/&lt;/g, "<").trim();
    const [title, ...rest] = raw.split("\n");
    const body = rest.join(" ").replace(/\s+/g, " ").trim();
    if (body.length < 200) continue;
    // Rocus embeds a 2-3 sentence summary; title + opening ~300 chars is the closest stand-in without Qwen.
    docs.push({ id: f, label: c, title: title.trim(), text: (title.trim() + ". " + body.slice(0, 300)) });
  }
}
shuffle(docs);
const ext = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32" });
const t0 = performance.now();
for (let i = 0; i < docs.length; i += 32) {
  const batch = docs.slice(i, i + 32);
  const o = (await ext(batch.map(d => d.text), { pooling: "mean", normalize: true })).tolist();
  batch.forEach((d, k) => (d.emb = o[k]));
}
const counts = {}; for (const d of docs) counts[d.label] = (counts[d.label] || 0) + 1;
console.log(docs.length, "docs,", Object.keys(counts).length, "topics, embed", ((performance.now() - t0) / docs.length).toFixed(1), "ms/doc");
console.log(Object.entries(counts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}:${v}`).join(" "));
fs.mkdirSync(HERE + "out", { recursive: true });
fs.writeFileSync(HERE + "out/reuters_emb.json", JSON.stringify(docs));
