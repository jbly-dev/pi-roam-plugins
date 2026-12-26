// Standalone diagnostic only. No credential writes, history, retries or fallback.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadProvider, normalizeContext, uuidv7 } from "@earendil-works/pi-roam/v1/worker";
import { backend, Failure, login, offers, readCodex, usage } from "../codex.ts";
import { Meter } from "../meter.ts";
import type { Usage } from "../own.ts";
import { accountedSpeed, newThread, query } from "./accounting.ts";
import { cap, compare, TimingTrace, target } from "./timing.ts";

// Print only catalog IDs and known protocol values, never response bodies or headers.
function tier(value: unknown) {
	return typeof value === "string" && ["default", "auto", "priority", "fast", "ultrafast", "flex"].includes(value)
		? value
		: "unknown";
}
const slug = (id: unknown) => (typeof id === "string" && /^(gpt-|codex-)[a-z0-9.-]{1,60}$/.test(id) ? id : "unknown");
async function current(key?: string) {
	const saved = JSON.parse(await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"))["openai-codex"];
	if (saved?.type !== "oauth" || !(saved.expires > Date.now())) throw new Failure("auth");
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

async function run() {
	const [flag, ...requests] = process.argv.slice(2);
	if (flag !== "--live") throw new Error();
	const measure = requests[0] === "--measure";
	const extend = requests.includes("--extend");
	const recheck = requests.find((s) => s.startsWith("--recheck="));
	const minutes = Number(recheck?.slice("--recheck=".length));
	if (
		measure &&
		(new Set(requests).size !== requests.length ||
			requests.slice(1).some((s) => s !== "--extend" && s !== recheck) ||
			(recheck && (!/^--recheck=[1-9]\d{0,2}$/.test(recheck) || minutes > 360)))
	)
		throw new Error();
	const loaded = await loadProvider("openai-codex");
	if (!loaded) throw new Error();
	const provider = loaded;
	const auth = await current();
	const models = provider.getModels();
	const source = { auth: () => current(auth.key), models: async () => models.map((m) => m.id) };
	const usageData = (await readCodex(auth, "usage")) as { plan_type: string };
	const data = usage(usageData);
	const raw = (await readCodex(auth, "catalog")) as {
		models: {
			slug: string;
			visibility: string;
			service_tiers?: { id: string }[];
			additional_speed_tiers?: string[];
			available_in_plans?: string[];
			default_service_tier?: string;
		}[];
	};
	const menu = offers(raw, await source.models(), usageData);
	console.log(
		"Usage (window seconds, remaining %, reset present):",
		data.plan,
		{ blocked: data.blocked },
		data.windows.map((w) => [w.seconds, 100 - w.used, !!w.reset]),
	);
	console.table(
		raw.models.map((m) => ({
			model: slug(m.slug),
			listed: m.visibility === "list",
			plan: m.available_in_plans?.includes(usageData.plan_type),
			raw: m.service_tiers?.map((t) => tier(t.id)).join(),
			legacy: m.additional_speed_tiers?.map(tier).join(),
			preset: m.default_service_tier == null ? "absent" : tier(m.default_service_tier),
			eligible: menu.find((o) => o.model === m.slug)?.tiers.join() ?? "not in Pi",
		})),
	);
	if (!requests.length) return;
	checkBudget(data);
	const pairs = menu.flatMap((o) => o.tiers.map((tier) => ({ model: o.model, tier, id: provider.id, key: auth.key })));
	function probe(name: string) {
		const choice = pairs.find((c) => name === `${c.model}:${c.tier}`);
		const model = models.find((m) => (choice ? m.id === choice.model : name === `${m.id}:normal`));
		if (
			!model ||
			model.baseUrl !== backend ||
			model.api !== "openai-codex-responses" ||
			!menu.some((o) => o.model === model.id && o.tiers.length)
		)
			throw new Error();
		return { name, choice, model, thread: newThread() };
	}
	type Probe = ReturnType<typeof probe>;
	const completed: Probe[] = [];
	async function accounting(probes: Probe[], preflight = false) {
		const rows = await query(
			await source.auth(),
			probes.map((p) => p.thread),
		);
		await source.auth();
		if (preflight) {
			if (rows.some((row) => row.data_status !== "unavailable" || !Array.isArray(row.groups) || row.groups.length))
				throw new Error();
			return;
		}
		const readings = probes.map(({ name, model, choice }, i) => {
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

	async function sendOne({ name, choice, model, thread }: Probe, meter: Meter) {
		const login = await source.auth();
		const ids = { thread_id: thread.thread_id, session_id: thread.thread_id, turn_id: uuidv7() };
		const client_metadata = { ...ids, "x-codex-turn-metadata": JSON.stringify(ids) };
		const content = measure
			? `Copy this single line exactly, without any extra text, whitespace or formatting:\n${target}`
			: "Reply only OK.";
		const trace = measure ? new TimingTrace() : undefined;
		let socket: WebSocket | undefined,
			sent = 0,
			wireTier: string | undefined,
			returnedModel = "unknown",
			rawTier = "unknown";
		const observed = new Set<string>();
		const serverModels = new Set<string>();
		const started = performance.now();
		// Check this standalone client's constructor and serialized response.create.
		// pi-ai can retry some WS errors even at maxRetries: 0. Deny a second socket AND send.
		const WS = globalThis.WebSocket;
		globalThis.WebSocket = class extends WS {
			constructor(...args: ConstructorParameters<typeof WS>) {
				if (socket || String(args[0]) !== "wss://chatgpt.com/backend-api/codex/responses") throw new Error();
				super(...args);
				socket = this;
			}
			override send(frame: Parameters<WebSocket["send"]>[0]) {
				if (wireTier || typeof frame !== "string") throw new Error();
				const body = JSON.parse(frame);
				if (
					body.client_metadata?.thread_id !== ids.thread_id ||
					body.type !== "response.create" ||
					body.model !== model.id ||
					body.service_tier !== choice?.tier ||
					body.reasoning?.effort !== "low" ||
					body.tools ||
					body.previous_response_id ||
					body.stream !== true ||
					body.max_output_tokens !== cap ||
					body.prompt_cache_key !== ids.session_id
				)
					throw new Error();
				wireTier = body.service_tier === undefined ? "absent" : tier(body.service_tier);
				sent = performance.now();
				super.send(frame);
			}
		};
		try {
			const result = await provider
				.streamSimple(model, normalizeContext({ messages: [{ role: "user", content, timestamp: Date.now() }] }), {
					apiKey: login.token,
					sessionId: ids.session_id,
					headers: { "thread-id": ids.thread_id },
					transport: "websocket",
					maxRetries: 0,
					maxTokens: cap,
					signal: AbortSignal.timeout(30000),
					reasoning: "low",
					fetch: async () => {
						throw new Error("No fallback");
					},
					onPayload: async (payload) => {
						const routed = await meter.request({ model, payload }, source, () => (choice ? [choice] : []));
						return { ...((routed?.payload ?? payload) as object), client_metadata };
					},
					onProviderStreamEvent: (event) => {
						trace?.record(event, performance.now() - sent);
						const { type, response, headers, metadata } = event as {
							type: string;
							response?: {
								model?: unknown;
								service_tier?: unknown;
								status?: string;
								metadata?: object;
								headers?: object;
								usage?: object;
								usage_metadata?: { metadata?: object };
							};
							headers?: object;
							metadata?: object;
						};
						for (const fields of [headers, response?.headers])
							for (const [key, value] of Object.entries(fields ?? {}))
								if (/^(x-)?openai-model$/i.test(key))
									serverModels.add(slug(Array.isArray(value) ? value[0] : value));
						for (const fields of [
							headers,
							metadata,
							response?.headers,
							response?.metadata,
							response?.usage,
							response?.usage_metadata,
							response?.usage_metadata?.metadata,
						])
							for (const [key, value] of Object.entries(fields ?? {}))
								if (/tier|speed|priority/i.test(key)) observed.add(`metadata:${tier(value)}`);
						if (response?.service_tier) observed.add(tier(response.service_tier));
						if (type !== "response.completed" && type !== "response.done") return;
						if (response?.status !== "completed") throw new Error();
						socket?.close();
						returnedModel = slug(response.model);
						rawTier = tier(response.service_tier);
					},
				})
				.result();
			console.log(name, { wireTier, returnedModel, serverModels, rawTier, observed });
			const reported = rawTier === "fast" ? "priority" : rawTier;
			if (
				!wireTier ||
				returnedModel !== model.id ||
				[...serverModels].some((id) => id !== model.id) ||
				result.stopReason !== "stop" ||
				(["priority", "ultrafast", "flex"].includes(reported) && reported !== choice?.tier)
			)
				throw new Error();
			const sample = trace?.finish(sent - started);
			if (sample) console.log(sample);
			return sample;
		} finally {
			globalThis.WebSocket = WS;
			socket?.close();
		}
	}

	async function batch(names: string[]) {
		if (completed.length + names.length > 16) throw new Error();
		const probes = names.map(probe);
		const meter = new Meter();
		const report = await meter.refresh(provider.id, source);
		checkBudget(report.usage);
		if (
			report.problem ||
			report.catalogProblem ||
			probes.some((p) => p.choice && !meter.eligible(provider.id, auth.key, p.choice))
		)
			throw new Error();
		await accounting(probes, true);
		const samples = [];
		for (const p of probes) {
			const sample = await sendOne(p, meter);
			completed.push(p);
			if (sample) samples.push(sample);
		}
		return samples;
	}
	if (!measure) {
		await batch([...new Set(requests)]);
		// Legacy bounded reads, not a consumer settlement SLA.
		for (const delay of [15, 60, 120]) {
			await wait(delay * 1000);
			if (await accounting(completed)) return;
		}
		process.exitCode = 1;
		return;
	}
	const controls = ["gpt-6.2-sol", ...(extend ? ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-luna"] : [])];
	let matched = false;
	for (const model of controls) {
		const preset = raw.models.find((m) => m.slug === model)?.default_service_tier;
		if (preset != null && preset !== "default") throw new Error();
		const a = `${model}:normal`;
		const b = `${model}:${model === "gpt-6.2-sol" ? "ultrafast" : "priority"}`;
		const result = compare(await batch([a, b, b, a]));
		console.log(model, "Two pairs only; timing is not tier or billing evidence.", result);
		matched = !!(await accounting(completed));
		if (model === controls[0] && !result.separated && !matched) break;
	}
	// No IDs on disk, no query-by-ID interface. One optional delayed read of
	// this process's fresh roots only; no path from here back into inference.
	if (!matched && recheck) {
		console.log("Accounting-only recheck in minutes:", minutes);
		const before = performance.now();
		await wait(minutes * 60000);
		console.log("Elapsed seconds:", Math.round((performance.now() - before) / 1000));
		matched = !!(await accounting(completed));
	}
	if (!matched) process.exitCode = 1;
}
run().catch((e: unknown) => {
	console.error(
		"Probe stopped:",
		e instanceof Failure ? e.problem : "check flags, login, budget, offered pairs, sample validity and accounting",
	);
	process.exitCode = 1;
});
