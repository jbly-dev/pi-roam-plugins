// Standalone probe only. No credential writes, retries or fallback to SSE.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadProvider, normalizeContext } from "@earendil-works/pi-roam/v1/worker";
import { backend, Failure, login, offers, readCodex, usage } from "../codex.ts";
import { Meter } from "../meter.ts";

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
	for (const name of new Set(requests)) {
		const choice = pairs.find((c) => name === `${c.model}:${c.tier}`);
		const model = models.find((m) => (choice ? m.id === choice.model : name === `${m.id}:normal`));
		if (
			!model ||
			model.baseUrl !== backend ||
			data.blocked ||
			!menu.some((o) => o.model === model.id && o.tiers.length)
		)
			throw new Error();
		let sent = false,
			completed = false,
			actualModel = "unknown",
			actualTier = "unknown";
		const observed = new Set<string>();
		// Check the actual serialized response.create frame in this CLI process only.
		const send = WebSocket.prototype.send;
		WebSocket.prototype.send = function (frame) {
			if (sent || this.url !== "wss://chatgpt.com/backend-api/codex/responses" || typeof frame !== "string")
				throw new Error();
			const body = JSON.parse(frame);
			if (body.type !== "response.create" || body.model !== model.id || body.service_tier !== choice?.tier)
				throw new Error();
			sent = true;
			return send.call(this, frame);
		};
		try {
			const result = await provider
				.streamSimple(
					model,
					normalizeContext({ messages: [{ role: "user", content: "Reply only OK.", timestamp: Date.now() }] }),
					{
						apiKey: auth.token,
						transport: "websocket",
						maxRetries: 0,
						signal: AbortSignal.timeout(30000),
						reasoning: "low",
						fetch: async () => {
							throw new Error("No fallback");
						},
						onPayload: async (payload) =>
							(await meter.request({ model, payload }, source, () => (choice ? [choice] : [])))?.payload,
						onProviderStreamEvent: (event) => {
							const { type, response, headers } = event as {
								type: string;
								response?: { model?: unknown; service_tier?: unknown; metadata?: object; headers?: object };
								headers?: object;
							};
							for (const fields of [headers, response?.headers, response?.metadata])
								for (const [key, value] of Object.entries(fields ?? {}))
									if (/tier|speed|priority/i.test(key)) observed.add(`metadata:${tier(value)}`);
							if (response?.service_tier) observed.add(tier(response.service_tier));
							if (type !== "response.completed" && type !== "response.done") return;
							completed = true;
							actualModel = slug(response?.model);
							actualTier = tier(response?.service_tier);
						},
					},
				)
				.result();
			const verified =
				sent &&
				completed &&
				actualModel === model.id &&
				actualTier === (choice?.tier ?? "default") &&
				result.stopReason === "stop";
			console.log(name, { sent, completed, actualModel, actualTier, observed, verified });
			if (!verified) process.exitCode = 1;
			if (!completed) break;
		} finally {
			WebSocket.prototype.send = send;
		}
	}
}
run().catch((e: unknown) => {
	console.error(
		"Probe stopped:",
		e instanceof Failure ? e.problem : "check --live, login, offered pairs and connectivity",
	);
	process.exitCode = 1;
});
