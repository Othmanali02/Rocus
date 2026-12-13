import fs from "node:fs";
const HERE = new URL(".", import.meta.url).pathname;
const root = HERE + "data/reuters";
const REPO = process.env.ROCUS_REPO || new URL("../..", import.meta.url).pathname;
const cats = fs.readFileSync(root + "/cats.txt", "utf8").trim().split("\n").map(l => l.trim().split(/\s+/)).filter(c => c.length === 2);
let a = 1234; const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const shuffle = (x) => { for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };
const by = {}; for (const [f, c] of cats) (by[c] ||= []).push(f);
const out = [];
const topics = Object.entries(by).filter(([, v]) => v.length >= 33).map(([k]) => k).sort();
for (const c of topics) {
  let n = 0;
  for (const f of shuffle([...by[c]])) {
    const raw = fs.readFileSync(`${root}/${f}`, "latin1").replace(/&lt;/g, "<").trim();
    const [title, ...rest] = raw.split("\n");
    const body = rest.join("\n").replace(/[ \t]+/g, " ").trim();
    if (body.length < 300) continue;
    out.push({ id: f, label: c, title: title.trim(), content: body.slice(0, 2500) });
    if (++n === 15) break;
  }
}
shuffle(out);
fs.writeFileSync(REPO + "/public/bench/reuters-labelled.json", JSON.stringify(out));
console.log(out.length, "docs,", topics.length, "topics:", topics.join(" "));
