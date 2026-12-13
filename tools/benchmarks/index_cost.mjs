// What the 384-dim index costs in Rocus at 1k / 10k / 50k docs, measured in V8 (Chrome's engine).
// Mirrors Rocus: embeddings = ref({}) (deep reactive), records from wrapEmbedding(Array.from(Float32Array)),
// search = findSimilarWebsites() with the repo's reduce-based cosineSimilarity, save = saveToIndexedDB()'s
// per-record JSON round-trip. IndexedDB itself isn't available in Node; v8.serialize is the serializer
// Chrome uses for IndexedDB values, so its byte count is the on-disk value size before compression.
import fs from "node:fs";
import v8 from "node:v8";
import { ref, toRaw } from "vue";
import { cosineSimilarity } from "./rocus_utils.mjs";
const HERE = new URL(".", import.meta.url).pathname;
const base = JSON.parse(fs.readFileSync(HERE + "out/reuters_emb.json", "utf8")).map((d) => d.emb);
let a = 9; const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function vec(i) { // real MiniLM vector + small jitter, renormalised, rounded to float32 like ORT output
  const b = base[i % base.length]; const v = new Float32Array(384); let n = 0;
  for (let k = 0; k < 384; k++) { v[k] = b[k] + (rand() - 0.5) * 0.02; n += v[k] * v[k]; }
  n = Math.sqrt(n); for (let k = 0; k < 384; k++) v[k] /= n; return v;
}
const wrap = (arr) => ({ model: "Xenova/all-MiniLM-L6-v2", dim: 384, normalized: true, created_at: new Date().toISOString(), v: arr });
const gc = () => { global.gc(); global.gc(); };
const heap = () => { gc(); return process.memoryUsage().heapUsed; };
const MB = (b) => (b / 1048576).toFixed(1);
const time = (fn, reps) => { fn(); const t = performance.now(); for (let r = 0; r < reps; r++) fn(); return (performance.now() - t) / reps; };
const dot32 = (x, y) => { let s = 0; for (let i = 0; i < 384; i++) s += x[i] * y[i]; return s; };

const rows = [];
for (const N of [1000, 10000, 50000]) {
  const vecs = Array.from({ length: N }, (_, i) => vec(i));
  // memory: flat Float32Array baseline
  let h0 = heap(); const flat = new Float32Array(N * 384); vecs.forEach((v, i) => flat.set(v, i * 384)); const flatBytes = flat.byteLength;
  // memory: Rocus records (plain JS arrays of doubles inside wrapper objects)
  h0 = heap(); const recs = {}; for (let i = 0; i < N; i++) recs["w" + i] = wrap(Array.from(vecs[i])); const rocusBytes = heap() - h0;
  const emb = ref(recs); // deep reactive, as in useGraphEngine.js:99
  const q = vec(N + 7);
  const qArr = Array.from(q);
  // search exactly as findSimilarWebsites (incl. sort), through the reactive proxy
  const reps = N >= 50000 ? 2 : N >= 10000 ? 5 : 30;
  const searchReactive = time(() => { const out = []; for (const [id, e] of Object.entries(emb.value)) out.push({ id, s: cosineSimilarity(qArr, e.v) }); out.sort((x, y) => y.s - x.s); }, reps);
  const searchRaw = time(() => { const out = []; for (const [id, e] of Object.entries(recs)) out.push({ id, s: cosineSimilarity(qArr, e.v) }); out.sort((x, y) => y.s - x.s); }, reps);
  const searchFlat = time(() => { const out = new Float32Array(N); for (let i = 0; i < N; i++) out[i] = dot32(q, flat.subarray(i * 384, i * 384 + 384)); }, reps * 4);
  // save: saveToIndexedDB's per-record JSON round-trip (excluding the IndexedDB puts themselves)
  const saveJson = time(() => { for (const [id, e] of Object.entries(emb.value)) { const p = { id, embedding: JSON.parse(JSON.stringify(e)) }; } }, N >= 50000 ? 1 : 3);
  // on-disk size per record (V8 serializer = what Chrome hands IndexedDB) and export JSON
  const oneRec = { id: "w0", embedding: JSON.parse(JSON.stringify(recs.w0)) };
  const idbPerRec = v8.serialize(oneRec).length;
  const jsonPerRec = JSON.stringify(oneRec).length;
  rows.push({
    N,
    "Float32 floor MB": MB(flatBytes),
    "Rocus in-heap MB": MB(rocusBytes),
    "x floor": (rocusBytes / flatBytes).toFixed(1),
    "search ms (Rocus, reactive)": searchReactive.toFixed(1),
    "search ms (same code, no proxy)": searchRaw.toFixed(1),
    "search ms (Float32 dot)": searchFlat.toFixed(2),
    "save JSON round-trip ms": saveJson.toFixed(0),
    "IndexedDB value MB": MB(idbPerRec * N),
    "export JSON MB (embeddings only)": MB(jsonPerRec * N),
  });
  console.error("done", N);
}
console.table(rows);
fs.writeFileSync(HERE + "out/index_cost.json", JSON.stringify(rows, null, 1));
