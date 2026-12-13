# Rocus benchmarks

What it actually costs to run Rocus's Local mode in a browser tab, and how well its clustering works. Everything below was measured, not estimated, and the limits section says where these numbers stop applying.

Measured 19 Nov to 13 Dec 2026. So far there is **one machine**: a 2017 laptop with integrated graphics. That makes these numbers a floor, not a typical case. A second machine (NVIDIA GTX 1650, Windows) is pending, and this file will be updated with it.

## Hardware and software

| | |
|---|---|
| CPU | Intel Core i5-8250U (4 cores, 8 threads) |
| GPU | Intel UHD Graphics 620 (Kaby Lake GT2, 2017), integrated, shares system RAM |
| RAM | 16 GB |
| OS | Arch Linux, Wayland session |
| Browser | Chromium 157 with `--enable-unsafe-webgpu --enable-features=Vulkan --ozone-platform=x11` |
| WebGPU | Dawn, Vulkan backend, Mesa 26.2.7 (ANV). `chrome://gpu` reported "Hardware accelerated" and shader-f16 support. |
| Summarisation model | Qwen2.5-0.5B-Instruct, q4f32, via WebLLM 0.2.80 on WebGPU |
| Embedding model | all-MiniLM-L6-v2 (384-d, int8), via Transformers.js 2.17 (ONNX Runtime Web, WASM) |

## Method

The numbers come from `bench.html`, a dev-only page in this repo. It uses the app's own packages, model files and prompts, with the prompts copied verbatim from `useAIModels.js`. A Puppeteer script (`tools/benchmarks/drive.mjs`) drove it in a fresh browser profile, so the cold run started with nothing cached. HTTP caching was off for the cold run and on for the warm runs. Run it with `npm run dev`, then open `/bench.html`.

Memory was read from Linux `/proc/<pid>/smaps_rollup`, as private memory (Private_Clean + Private_Dirty + Swap) of the tab's renderer process and of the GPU process. Integrated-GPU buffers can partly sit outside process memory, so treat the memory figures as approximate.

The offline scripts in `tools/benchmarks/` replay the app's real clustering code (imported from `src/composables/graphNode/utils.js`) on labelled data. See "Reproduce" below.

## Results

### Model load

| | Total until usable | MiniLM load | Qwen load | First reply |
|---|---|---|---|---|
| Cold (first visit) | **52.9 s** | 8.4 s | 40.0 s | 4.5 s |
| Warm (cached), run 1 | **6.7 s** | 0.4 s | 5.0 s | 1.3 s |
| Warm (cached), run 2 | **6.4 s** | 0.3 s | 4.7 s | 1.3 s |

The cold run downloaded and stored about 292 MB, so its time depends on the connection. The warm runs don't touch the network.

### Memory

| Point | Tab | GPU process |
|---|---|---|
| Before loading models | 103 MB | 19 MB |
| Models loaded | 466 MB | 95 MB |
| After 5 saves plus a 10,000-document index held as the app holds it | **659 MB** | **202 MB** |

That's about **0.86 GB** for the model, the embedding model and a 10,000-document index. **Memory is not the bottleneck** on this machine. Speed is. The 10,000-document index used synthetic vectors, which is representative for memory and timing but not for search quality.

### One saved page (the full pipeline)

Five news pages went through the app's exact three-call prompt chain (summary, then topic and search query in parallel), followed by the embedding.

| | |
|---|---|
| Per page, median | **28.4 s** (range 20.1 to 34.3 s) |
| Summary call alone | 12.9 to 24.4 s |
| Prefill | about 52 tokens/s |
| Decode | about 8 tokens/s |
| Time to first token | 4.2 to 9.6 s |
| MiniLM embedding | 0.08 to 0.18 s |

Qwen is over 99% of the time per page. Moving the embedding model to the GPU would barely matter (next table).

### MiniLM: WASM vs WebGPU (100 docs)

| Backend | ms per doc, one at a time | ms per doc, batch of 100 | Load | Cosine vs shipped |
|---|---|---|---|---|
| Transformers.js 2.17, WASM (shipped) | 77.7 | | | 1 |
| Transformers.js 3.8, WASM q8 | 75.2 | 135.2 | 2.6 s | 1.000 |
| Transformers.js 3.8, WebGPU fp32 | 36.9 | 88.0 | 11.9 s | 0.995 |
| Transformers.js 3.8, WebGPU fp16 | **27.5** | 37.7 | 5.4 s | 0.995 |

WebGPU is 2.8 times faster for embeddings, but that saves about 0.05 s on a 28 s save.

### The index at scale: per-save overhead

Every save scans every stored vector to find similar pages, then writes the stores back to IndexedDB.

| Documents | Scan through Vue's reactive proxy (as shipped until Dec 2026) | Same scan, raw | Flat Float32Array | Full IndexedDB rewrite (as shipped) |
|---|---|---|---|---|
| 1,000 | 183 ms | 15 ms | 0.8 ms | 0.6 s |
| 10,000 | **2.0 s** (2.1 s in the browser) | 0.15 s | 0.01 s | **6.1 s** |
| 50,000 | 9.7 s | 0.73 s | 0.08 s | not measured |

In-heap size of the index is 3.3 MB at 1k, 33 MB at 10k and 143 MB at 50k, about 2 to 2.3 times a Float32 floor. The 1k and 50k rows come from Node (`index_cost.mjs`, same V8 engine). The 10k row was confirmed in the browser.

The clustering scan now reads raw data instead of going through the proxy (December 2026). The full rewrite on every save is still open, and it is the biggest per-save cost at scale.

### Browser support

On this machine, Firefox 160 on Linux doesn't expose `navigator.gpu` at all, so Local mode can't run in Firefox on Linux. Chromium needed the three flags listed above.

## Clustering quality

### Data

- **Dataset A** (what the app actually does): 345 Reuters-21578 news articles, 15 from each of 23 topics. Each one went through the real Qwen prompts on the machine above. Embeddings are MiniLM over Qwen's summary, which is what the app embeds, and topic labels are Qwen's.
- **Dataset B** (scale check): 1,492 articles across 21 topics, embedded from title plus the first 300 characters, with title-word labels. No LLM is involved.

Rocus clusters online, as pages arrive, so the result depends on order. Each variant ran on 6 orders (file order plus 5 seeded shuffles), and the tables report the mean.

ARI (adjusted Rand index) measures agreement with the true topics: 1 is perfect, 0 is chance. A "wrong join" means a page joined a cluster whose majority topic isn't its own.

### What the failure actually was

- **Fragmentation, more than merging.** Qwen summaries put same-topic pairs at a mean cosine of 0.38 and cross-topic pairs at 0.17. The old rule joined a page to its single nearest neighbour only at 0.65 or above, far above most same-topic pairs. A third of pages ended up alone.
- **The loose path.** A second rule joined at 0.45 or above when any topic word matched, and it scanned the whole collection. It did most of the useful grouping and also most of the wrong merges.
- **Qwen's topic labels are too specific to match on.** The prompt asks for one or two words, but there were 306 distinct labels for 345 articles, averaging 3 words ("dutch cocoa bean imports"). One label even came back in mixed script: "Sugar贸易".
- **Summaries are not the cause.** They raise all similarities by about 0.03, but the same-topic vs cross-topic gap stays the same (0.21), and summaries cluster better than raw text.
- **As collections grow**, wrong joins among recent saves rise steadily rather than at a sudden knee: 3%, 14% and 21% around 100, 500 and 1,492 documents on dataset B under the old rule.

### The fix that shipped (December 2026)

A page now joins the cluster whose **centroid** (mean embedding) it is most similar to, at 0.55 or above. Failing that, it can join one of the **3 closest** clusters at 0.40 or above if the **first two words** of both topic labels match.

| Dataset A, 345 docs, 23 topics | ARI | Clusters | Pages alone | Wrong joins |
|---|---|---|---|---|
| Old rule (nearest page 0.65, unbounded loose path) | 0.35 ± 0.03 | 165 | 33% | 19% |
| **New rule** (centroid 0.55, loose top-3, 2-word labels) | **0.42 ± 0.02** | 132 | 25% | **19%** |
| Centroid 0.50, loose top-3, full labels (best ARI, more wrong merges) | 0.45 ± 0.04 | 104 | 19% | 26% |
| Centroid 0.50, no loose path | 0.37 ± 0.03 | 138 | 26% | 26% |
| Nearest page 0.50, no loose path | 0.30 ± 0.01 | 143 | 28% | 33% |

The new rule groups noticeably better **without more wrong merges**. On dataset B, centroid 0.55 with a loose top-3 scores ARI 0.25 against 0.14 for the old rule, with wrong joins at 19% against 24%. The 2-word label cut wasn't tested on B, because B's labels come from titles, not Qwen.

Label rule vs how well `topicsMatch` separates topics (dataset A, all 59,340 pairs):

| Label rule | Same-topic pairs matched | Cross-topic pairs matched | Precision |
|---|---|---|---|
| As Qwen wrote it | 42.6% | 3.5% | 34% |
| First 2 words | 35.9% | **1.8%** | **46%** |
| Last 2 words | 27.4% | 2.6% | 31% |

About 1 in 5 joins still goes to the wrong cluster. This is an improvement, not a solution.

## Limits

- **One machine,** and a low-end one. Expect most other machines to be faster. The second machine is pending.
- **News articles, not bookmarks.** Reuters is a labelled proxy. A real personal collection may behave differently.
- **Thresholds were chosen on the same 345 articles they were scored on,** so some overfitting is possible. Treat ARI differences under 0.03 as noise.
- **Memory figures are approximate,** for the reason given in Method.
- **One summary per article.** Qwen samples at temperature 0.3, so a second run would produce slightly different summaries and labels.

## Reproduce

```bash
# Offline: clustering replay and index cost (Node 22+)
cd tools/benchmarks
./setup.sh                 # deps, MiniLM (sha256-checked), Reuters-21578, the repo's utils.js
node embed.mjs             # dataset B
node cluster_growth.mjs    # growth under the old rule
node --expose-gc --max-old-space-size=6000 index_cost.mjs

# In the browser (load, memory, per save, MiniLM backends, dataset A)
node make_subset.mjs       # writes public/bench/reuters-labelled.json (gitignored)
cd ../.. && npm run dev    # then open http://localhost:5173/bench.html and run steps 0-4
cd tools/benchmarks
node replay_results.mjs path/to/rocus-bench-*.json
node variants.mjs path/to/rocus-bench-*.json
node labels.mjs path/to/rocus-bench-*.json
```

Reuters-21578 is licensed for research use only. The article text is never committed: `public/bench/` and `tools/benchmarks/data/` are gitignored, and only aggregate numbers are published here.
