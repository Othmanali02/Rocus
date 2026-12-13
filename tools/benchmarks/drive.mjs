// Drives bench.html end to end in a real (headful) Chromium on the local GPU.
// Fresh profile per run, so the cold load is truly cold. DevTools "Disable cache"
// is done with page.setCacheEnabled(false), which is the same switch.
// Memory: read from /proc for this Chromium instance (tab renderer + GPU process),
// standing in for the Task Manager readings. Values typed into the page are
// private memory (Private_Clean + Private_Dirty + Swap) in MB; PSS is logged too.
//
//   node drive.mjs            (bench dev server must be on :5173; Linux, for the /proc memory readings)
//   RESUME_PROFILE=out/browser-profile-<stamp> node drive.mjs   (resume the corpus step after an interruption)
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

const HERE = new URL(".", import.meta.url).pathname;
const STAMP = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const OUT = path.resolve(HERE, "out/browser");
const PROFILE = process.env.RESUME_PROFILE || path.resolve(HERE, `out/browser-profile-${STAMP}`); // fresh profile = true cold start
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, `drive-${STAMP}.log`);
const log = (m) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${m}`; console.log(line); fs.appendFileSync(LOG, line + "\n"); };
const SKIP = new Set((process.env.SKIP || "").split(",").filter(Boolean));

const browser = await puppeteer.launch({
	executablePath: process.env.CHROME || "/usr/bin/chromium",
	headless: false,
	userDataDir: PROFILE,
	protocolTimeout: 6 * 3600 * 1000,
	defaultViewport: null,
	args: [
		"--enable-unsafe-webgpu", "--enable-features=Vulkan", "--ozone-platform=x11",
		"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
		"--no-first-run", "--no-default-browser-check", "--enable-precise-memory-info",
	],
});
const cdp = await browser.target().createCDPSession();
await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: OUT });
const [page] = await browser.pages();
page.on("console", (m) => { const t = m.text(); if (t.startsWith("[bench]")) fs.appendFileSync(LOG, "  " + t.slice(0, 400) + "\n"); });
page.on("pageerror", (e) => log("PAGEERROR " + e.message));

// ---------- memory from /proc ----------
function procsOfThisInstance() {
	const out = [];
	for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
		try {
			const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
			if (!cmd.includes(PROFILE) && !cmd.includes(path.basename(PROFILE))) continue;
			const type = (cmd.match(/--type=([a-z-]+)/) || [, "browser"])[1];
			const r = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
			const kb = (k) => +(r.match(new RegExp(`^${k}:\\s+(\\d+)`, "m")) || [, 0])[1];
			out.push({ pid: +pid, type, pssMB: kb("Pss") / 1024, privMB: (kb("Private_Clean") + kb("Private_Dirty") + kb("Swap")) / 1024 });
		} catch {}
	}
	return out;
}
function mem(label) {
	const ps = procsOfThisInstance();
	const renderers = ps.filter((p) => p.type === "renderer").sort((a, b) => b.privMB - a.privMB);
	const gpu = ps.find((p) => p.type === "gpu-process");
	const m = {
		label,
		tabPrivMB: Math.round(renderers[0]?.privMB ?? 0), tabPssMB: Math.round(renderers[0]?.pssMB ?? 0),
		gpuPrivMB: Math.round(gpu?.privMB ?? 0), gpuPssMB: Math.round(gpu?.pssMB ?? 0),
		allPssMB: Math.round(ps.reduce((s, p) => s + p.pssMB, 0)),
	};
	log("MEM " + JSON.stringify(m));
	return m;
}

// ---------- page helpers ----------
const status = () => page.$eval("#status", (e) => e.textContent).catch(() => "");
async function click(id, { maxMs = 6 * 3600 * 1000 } = {}) {
	const t = Date.now();
	log(`>> ${id}`);
	await page.click("#" + id);
	let last = "";
	while (Date.now() - t < maxMs) {
		await new Promise((r) => setTimeout(r, 2000));
		const busy = await page.$eval("#env", (b) => b.disabled).catch(() => true);
		const s = await status();
		if (s !== last && (Date.now() - t > 60000 || !busy)) { log(`   status: ${s}`); last = s; }
		if (!busy) break;
	}
	const s = await status();
	log(`<< ${id} (${Math.round((Date.now() - t) / 1000)} s): ${s}`);
	if (/error/i.test(s)) throw new Error(`${id} failed: ${s}`);
	return s;
}
async function open() {
	await page.goto("http://localhost:5173/bench.html", { waitUntil: "networkidle0", timeout: 120000 });
}

const memSnaps = {};
try {
	if (process.env.RESUME_PROFILE) {
		// Resume after sleep/crash: earlier results live in this profile's localStorage.
		await open();
		await click("load", { maxMs: 3600 * 1000 });
		await click("corpus");
		await click("download", { maxMs: 3600 * 1000 });
		await new Promise((r) => setTimeout(r, 5000));
		log("DONE (resumed)");
		throw "__resumed__";
	}
	await open();
	await click("env");

	// Cold: fresh profile, clear anyway, disable HTTP cache, reload, load.
	await click("clear");
	await page.setCacheEnabled(false);
	await open();
	memSnaps.coldBefore = mem("cold before load");
	await click("load", { maxMs: 3600 * 1000 });
	memSnaps.coldAfter = mem("cold after load");

	// Warm x2: cache back on, reload, load.
	await page.setCacheEnabled(true);
	for (const n of [1, 2]) {
		await open();
		memSnaps[`warm${n}Before`] = mem(`warm${n} before load`);
		await click("load", { maxMs: 3600 * 1000 });
		memSnaps[`warm${n}After`] = mem(`warm${n} after load`);
	}

	// Step 2 in the same page load as warm2.
	await click("infer", { maxMs: 3600 * 1000 });
	memSnaps.afterInferIndex = mem("after inference + 10k index");
	const fill = async (id, v) => { await page.$eval("#" + id, (e, val) => { e.value = String(val); }, v); };
	await fill("tm_before_tab", memSnaps.warm2Before.tabPrivMB); await fill("tm_before_gpu", memSnaps.warm2Before.gpuPrivMB);
	await fill("tm_loaded_tab", memSnaps.warm2After.tabPrivMB); await fill("tm_loaded_gpu", memSnaps.warm2After.gpuPrivMB);
	await fill("tm_peak_tab", memSnaps.afterInferIndex.tabPrivMB); await fill("tm_peak_gpu", memSnaps.afterInferIndex.gpuPrivMB);
	await click("tm_save");

	if (!SKIP.has("minilm")) await click("minilm", { maxMs: 3600 * 1000 });
	if (!SKIP.has("corpus")) await click("corpus");
	await click("download", { maxMs: 3600 * 1000 });
	await new Promise((r) => setTimeout(r, 5000));
	log("DONE");
} catch (e) {
	if (e === "__resumed__") { await browser.close(); process.exit(0); }
	log("FAILED: " + (e?.stack || e));
	try { await click("download", { maxMs: 1800 * 1000 }); await new Promise((r) => setTimeout(r, 5000)); log("partial results downloaded"); } catch {}
	process.exitCode = 1;
} finally {
	fs.writeFileSync(path.join(OUT, `memory-${STAMP}.json`), JSON.stringify({ method: "/proc smaps_rollup; tab = largest renderer; priv = Private_Clean+Private_Dirty+Swap; iGPU buffers may be partly outside process memory", snaps: memSnaps }, null, 1));
	log("files in " + OUT + ": " + fs.readdirSync(OUT).join(", "));
	await browser.close();
}
