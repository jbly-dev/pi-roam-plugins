// Standalone diagnostic only. No credential writes, history, retries or fallback.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadProvider } from "@earendil-works/pi-roam/v1/worker";
import { catalogRows, codexProvider, Failure, isCodex, login, offers, readCodex, record, usage } from "../codex.ts";
import { Meter, type Source } from "../meter.ts";
import { offered, tiers, type Usage } from "../own.ts";
import { accountedSpeed, newThread, query } from "./accounting.ts";
import { compare } from "./timing.ts";
import { type Probe, sendOne, slug, tier } from "./wire.ts";

async function current(key?: string) {
	const saved = JSON.parse(await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"))[codexProvider];
	if (saved?.type !== "oauth" || !Number.isSafeInteger(saved.expires) || saved.expires <= Date.now())
		throw new Failure("auth");
	const auth = login(saved.access);
	if (auth.account !== saved.accountId || (key && key !== auth.key)) throw new Failure("auth");
	return auth;
}

function checkBudget(data?: Usage) {
	const windows = data?.windows.filter((w) => w.group === "Codex");
	if (
		!data ||
		data.blocked ||
		!["free", "go", "plus", "pro", "prolite", "promax", "pro_lite"].includes(data.plan) ||
		!windows?.length ||
		windows.some((w) => w.used >= 90 || !w.reset || w.reset <= Date.now())
	)
		throw new Error();
}

const limit = 16;
function options([flag, ...args]: string[]) {
	if (flag !== "--live") throw new Error();
	const measure = args[0] === "--measure";
	const names = measure ? [] : [...new Set(args)];
	if (names.length > limit) throw new Error();
	for (const name of names) {
		const [id, speed, ...extra] = name.split(":");
		if (extra.length || slug(id) === "unknown" || !["normal", ...tiers].includes(speed)) throw new Error();
	}
	let extend = false,
		minutes = 0;
	if (measure)
		for (const arg of args.slice(1)) {
			if (arg === "--extend" && !extend) extend = true;
			else if (!minutes && /^--recheck=[1-9]\d{0,2}$/.test(arg)) minutes = Number(arg.split("=")[1]);
			else throw new Error();
		}
	if (minutes > 360) throw new Error();
	return { measure, names, extend, minutes };
}

async function inspect(available: string[]) {
	const auth = await current();
	const source = { auth: () => current(auth.key), models: async () => available };
	const usageData = await readCodex(auth, "usage");
	const data = usage(usageData);
	const raw = await readCodex(await source.auth(), "catalog");
	const menu = offers(raw, available, usageData);

	console.log(
		"Usage (window seconds, remaining %, reset present):",
		data.plan,
		{ blocked: data.blocked },
		data.windows.map((w) => [w.seconds, 100 - w.used, !!w.reset]),
	);
	console.table(
		catalogRows(raw).map((m) => ({
			model: slug(m.slug),
			listed: m.visibility === "list",
			plan: Array.isArray(m.available_in_plans) ? m.available_in_plans.includes(usageData.plan_type) : undefined,
			raw: Array.isArray(m.service_tiers) ? m.service_tiers.map((t) => tier(record(t).id)).join() : undefined,
			legacy: Array.isArray(m.additional_speed_tiers) ? m.additional_speed_tiers.map(tier).join() : undefined,
			preset: m.default_service_tier == null ? "absent" : tier(m.default_service_tier),
			eligible: available.includes(slug(m.slug)) ? offered(menu, slug(m.slug)).join() : "not in Pi",
		})),
	);
	return { raw, menu, data, source, key: auth.key };
}
async function readingsFor(source: Source, probes: Probe[]) {
	const rows = await query(
		await source.auth(),
		probes.map((p) => p.thread),
	);
	await source.auth();
	return rows;
}
async function accounting(source: Source, completed: Probe[]) {
	const rows = await readingsFor(source, completed);
	const readings = completed.map(({ name, model, choice }, i) => {
		const row = rows[i];
		const speed = accountedSpeed(row, model.id);
		const expected = choice?.tier === "priority" ? "fast" : (choice?.tier ?? "standard");
		return {
			name,
			speed,
			groups: Array.isArray(row.groups) ? row.groups.length : null,
			asOf: row.freshness,
			accountingMatches: speed === expected,
		};
	});
	console.table(readings);
	const failed = readings.filter((r) => !r.accountingMatches);
	if (failed.some((r) => r.speed !== "unavailable" && r.speed !== "partial")) throw new Error();
	return !failed.length;
}

async function prepare({ measure, names }: ReturnType<typeof options>) {
	const loaded = await loadProvider(codexProvider);
	if (!loaded) throw new Error();
	const provider = loaded;
	const models = provider.getModels();
	const { raw, menu, data, source, key } = await inspect(models.map((m) => m.id));
	if (!measure && !names.length) return;
	checkBudget(data);
	function probe(name: string): Probe {
		const [id, speed] = name.split(":");
		const model = models.find((m) => m.id === id);
		const eligible = offered(menu, id);
		const tier = eligible.find((t) => t === speed);
		if (!model || !isCodex(model) || !eligible.length || (!tier && speed !== "normal")) throw new Error();
		const choice = tier ? { model: id, tier, id: provider.id, key } : undefined;
		return { name, model, choice, thread: newThread() };
	}
	const completed: Probe[] = [];
	async function batch(names: string[]) {
		if (completed.length + names.length > limit) throw new Error();
		const probes = names.map(probe);
		// Both the initial catalog and each fresh batch must permit a Normal control.
		function checkPreset(data: unknown) {
			if (!measure) return;
			for (const { slug, default_service_tier: preset } of catalogRows(data)) {
				if (probes.some((p) => p.model.id === slug) && preset != null && preset !== "default")
					throw new Failure("invalid");
			}
		}
		checkPreset(raw);
		const meter = new Meter(async (login, resource, signal) => {
			const data = await readCodex(login, resource, signal);
			if (resource === "catalog") checkPreset(data);
			return data;
		});
		const { report } = await meter.refresh(provider.id, source);
		checkBudget(report.usage);
		if (
			report.problem ||
			report.catalogProblem ||
			probes.some((p) =>
				p.choice ? !meter.eligible(provider.id, key, p.choice) : !offered(report.offers, p.model.id).length,
			)
		)
			throw new Error();
		const rows = await readingsFor(source, probes);
		if (rows.some((row) => row.data_status !== "unavailable" || !Array.isArray(row.groups) || row.groups.length))
			throw new Error();
		const samples = [];
		for (const p of probes) {
			const sample = await sendOne(provider, source, meter, p, measure);
			completed.push(p);
			if (sample) samples.push(sample);
		}
		return samples;
	}
	return { batch, checkAccounting: () => accounting(source, completed) };
}
async function run() {
	const args = options(process.argv.slice(2));
	const ready = await prepare(args);
	if (!ready) return;
	const { batch, checkAccounting } = ready;
	const { measure, names, extend, minutes } = args;
	if (!measure) {
		await batch(names);
		// Bounded reads, not a consumer settlement SLA.
		for (const delay of [15, 60, 120]) {
			await wait(delay * 1000);
			if (await checkAccounting()) return;
		}
		process.exitCode = 1;
		return;
	}
	const controls = [
		["gpt-6.2-sol", "ultrafast"],
		["gpt-6.3-astra", "priority"],
		["gpt-6.2-astra", "priority"],
		["gpt-6-luna", "priority"],
	] as const;
	let matched = false;
	for (const [index, [model, speed]] of controls.entries()) {
		const a = `${model}:normal`;
		const b = `${model}:${speed}`;
		const result = compare(await batch([a, b, b, a]));
		console.log(model, "Two pairs only; timing is not tier or billing evidence.", result);
		matched = await checkAccounting();
		if (!extend || (index === 0 && !result.separated && !matched)) break;
	}
	// No IDs on disk, no query-by-ID interface. One optional delayed read of
	// this process's fresh roots only; no path from here back into inference.
	if (!matched && minutes) {
		console.log("Accounting-only recheck in minutes:", minutes);
		const before = performance.now();
		await wait(minutes * 60000);
		console.log("Elapsed seconds:", Math.round((performance.now() - before) / 1000));
		matched = await checkAccounting();
	}
	if (!matched) process.exitCode = 1;
}
if (import.meta.main)
	await run().catch((e: unknown) => {
		console.error(
			"Probe stopped:",
			e instanceof Failure ? e.problem : "check flags, login, budget, offered pairs, sample validity and accounting",
		);
		process.exitCode = 1;
	});
