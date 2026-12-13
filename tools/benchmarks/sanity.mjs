import { pipeline, env } from "@huggingface/transformers";
const HERE = new URL(".", import.meta.url).pathname;
env.allowRemoteModels = false; env.localModelPath = HERE + "models/";
const ext = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32" });
const s = ["A man is eating food.", "A man is eating a piece of bread.", "The girl is carrying a baby.", "A man is riding a horse."];
const o = await ext(s, { pooling: "mean", normalize: true });
const v = o.tolist(); const d=(a,b)=>a.reduce((x,y,i)=>x+y*b[i],0);
console.log("eat/bread", d(v[0],v[1]).toFixed(3), "eat/baby", d(v[0],v[2]).toFixed(3), "eat/horse", d(v[0],v[3]).toFixed(3));
