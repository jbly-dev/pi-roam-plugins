// --live alone reads the catalog and limits. Explicit pairs spend quota once
// each, then wait up to 195s for isolated task accounting. No credential writes,
// inference retries, SSE fallback or lookups of existing sessions.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { loadProvider, normalizeContext, uuidv7 } from "@earendil-works/pi-roam/v1/worker";
import { backend, Failure, login, offers, readCodex, usage } from "../codex.ts";
import { Meter } from "../meter.ts";
import { accountedSpeed, newThread, query } from "./accounting.ts";

// Print only catalog IDs and known protocol values, never response bodies or headers.
function tier(value: unknown) {
	return typeof value === "string" && ["default", "auto", "priority", "fast", "ultrafast", "flex"].includes(value)
		? value
		: "unknown";
}
const slug = (id: unknown) => (typeof id === "string" && /^(gpt-|codex-)[a-z0-9.-]{1,60}$/.test(id) ? id : "unknown");
async function run() {
	const [flag, ...requests] = process.argv.slice(2);
	if (flag !== "--live") throw new Error();
	const provider = await loadProvider("openai-codex");
	if (!provider) throw new Error();
	const saved = JSON.parse(await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"))["openai-codex"];
	if (saved?.type !== "oauth" || !(saved.expires > Date.now())) throw new Failure("auth");
	const auth = login(saved.access);
	if (auth.account !== saved.accountId) throw new Failure("auth");
	const meter = new Meter();
	const models = provider.getModels();
	const source = { auth: async () => auth, models: async () => models.map((m) => m.id) };
	const usageData = (await readCodex(auth, "usage")) as { plan_type: string };
	const data = usage(usageData);
	const raw = (await readCodex(auth, "catalog")) as {
		models: {
			slug: string;
			visibility: string;
			service_tiers?: { id: string }[];
			additional_speed_tiers?: string[];
			available_in_plans?: string[];
		}[];
	};
	const menu = offers(raw, await source.models(), usageData);
	console.log(
		"Usage (window seconds, reset present):",
		data.windows.map((w) => [w.seconds, !!w.reset]),
	);
	console.table(
		raw.models.map((m) => ({
			model: slug(m.slug),
			listed: m.visibility === "list",
			plan: m.available_in_plans?.includes(usageData.plan_type),
			raw: m.service_tiers?.map((t) => tier(t.id)).join(),
			legacy: m.additional_speed_tiers?.map(tier).join(),
			eligible: menu.find((o) => o.model === m.slug)?.tiers.join() ?? "not in Pi",
		})),
	);
	const pairs = menu.flatMap((o) => o.tiers.map((tier) => ({ model: o.model, tier, id: provider.id, key: auth.key })));
	if (!requests.length) return;
	const probes = Array.from(new Set(requests), (name) => {
		const choice = pairs.find((c) => name === `${c.model}:${c.tier}`);
		const model = models.find((m) => (choice ? m.id === choice.model : name === `${m.id}:normal`));
		if (
			!model ||
			model.baseUrl !== backend ||
			data.blocked ||
			!menu.some((o) => o.model === model.id && o.tiers.length)
		)
			throw new Error();
		return { name, choice, model, thread: newThread() };
	});
	const threads = probes.map((probe) => probe.thread);
	console.log("Checking isolated task accounting. A speed group is not proof of execution speed.");
	const initial = await query(auth, threads);
	if (initial.some((row) => row.data_status !== "unavailable" || row.groups.length)) throw new Error();
	for (const { name, choice, model, thread } of probes) {
		const ids = { thread_id: thread.thread_id, session_id: thread.thread_id, turn_id: uuidv7() };
		const client_metadata = { ...ids, "x-codex-turn-metadata": JSON.stringify(ids) };
		let socket: WebSocket | undefined,
			wireTier: string | undefined,
			completed = false,
			returnedModel = "unknown",
			rawTier = "unknown";
		const observed = new Set<string>();
		// Check the actual serialized response.create frame in this CLI process only.
		const send = WebSocket.prototype.send;
		WebSocket.prototype.send = function (frame) {
			if (socket || this.url !== "wss://chatgpt.com/backend-api/codex/responses" || typeof frame !== "string")
				throw new Error();
			const body = JSON.parse(frame);
			if (
				body.client_metadata?.thread_id !== ids.thread_id ||
				body.type !== "response.create" ||
				body.model !== model.id ||
				body.service_tier !== choice?.tier
			)
				throw new Error();
			socket = this;
			wireTier = body.service_tier === undefined ? "absent" : tier(body.service_tier);
			return send.call(this, frame);
		};
		try {
			const result = await provider
				.streamSimple(
					model,
					normalizeContext({ messages: [{ role: "user", content: "Reply only OK.", timestamp: Date.now() }] }),
					{
						apiKey: auth.token,
						sessionId: ids.session_id,
						headers: { "thread-id": ids.thread_id },
						transport: "websocket",
						maxRetries: 0,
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
							const { type, response, headers } = event as {
								type: string;
								response?: {
									model?: unknown;
									service_tier?: unknown;
									metadata?: object;
									headers?: object;
									usage?: object;
									usage_metadata?: object;
								};
								headers?: object;
							};
							for (const fields of [
								headers,
								response?.headers,
								response?.metadata,
								response?.usage,
								response?.usage_metadata,
							])
								for (const [key, value] of Object.entries(fields ?? {}))
									if (/tier|speed|priority/i.test(key)) observed.add(`metadata:${tier(value)}`);
							if (response?.service_tier) observed.add(tier(response.service_tier));
							if (type !== "response.completed" && type !== "response.done") return;
							// Do not retain a five-minute pi-ai pool entry for a one-shot thread.
							socket?.close();
							completed = true;
							returnedModel = slug(response?.model);
							rawTier = tier(response?.service_tier);
						},
					},
				)
				.result();
			// No serviceTier option reaches pi-ai's pricing resolver on this path.
			// Neither that estimate nor a matching raw field verifies the delivered tier.
			console.log(name, { wireTier, completed, returnedModel, rawTier, observed });
			if (!wireTier || !completed || returnedModel !== model.id || result.stopReason !== "stop") throw new Error();
			const reported = rawTier === "fast" ? "priority" : rawTier;
			if (["priority", "ultrafast", "flex"].includes(reported) && reported !== choice?.tier) process.exitCode = 1;
		} finally {
			WebSocket.prototype.send = send;
		}
	}
	// Borrow the TUI's enterprise estimate polling budget, not a consumer settlement SLA.
	// Unavailable at the deadline is still unknown. No fallback to client pricing.
	for (const delay of [15, 60, 120]) {
		await wait(delay * 1000);
		const rows = await query(auth, threads);
		const readings = probes.map(({ name, model, choice }, index) => {
			const speed = accountedSpeed(rows[index], model.id);
			const expected = choice?.tier === "priority" ? "fast" : (choice?.tier ?? "standard");
			return { name, speed, accountingMatches: speed === expected };
		});
		console.table(readings);
		const failed = readings.filter((row) => !row.accountingMatches);
		if (!failed.length) return;
		if (failed.some(({ speed }) => speed !== "unavailable" && speed !== "partial")) break;
	}
	process.exitCode = 1;
}
run().catch((e: unknown) => {
	console.error(
		"Probe stopped:",
		e instanceof Failure ? e.problem : "check --live, login, offered pairs, accounting and connectivity",
	);
	process.exitCode = 1;
});
