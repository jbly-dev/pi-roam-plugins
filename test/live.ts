// Standalone, explicit opt-in. Never imported by any facet. No refresh, writes,
// ambient API key resolution, redirects, retries, or model substitutions.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadProvider, normalizeContext } from "@earendil-works/pi-roam/v1/worker";
import { Failure, login } from "../codex.ts";
import { Meter } from "../meter.ts";
import { backend } from "../speed.ts";

// Never print raw metadata, response headers, events, or arbitrary tier values.
function tier(value: unknown) {
	return typeof value === "string" && ["default", "auto", "priority", "fast", "ultrafast", "flex"].includes(value)
		? value
		: "unknown";
}

async function run() {
	const [flag, ...requests] = process.argv.slice(2);
	if (flag !== "--live") throw new Error();
	const diagnostic = requests[0] === "--routing-hint";
	if (diagnostic) {
		requests.shift();
		if (requests.length !== 1) throw new Error();
	}
	const provider = await loadProvider("openai-codex");
	if (!provider) throw new Error();
	const saved = JSON.parse(await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"))["openai-codex"];
	if (saved?.type !== "oauth" || !(saved.expires > Date.now())) throw new Failure("auth");
	const auth = login(saved.access);
	if (auth.account !== saved.accountId) throw new Failure("auth");
	const meter = new Meter();
	const models = provider.getModels();
	const source = { auth: async () => auth, models: async () => models.map((m) => m.id) };
	const report = await meter.refresh(provider.id, source);
	if (report.problem || !report.usage) throw new Failure(report.problem ?? "invalid");
	console.log(
		"Usage OK. Windows (seconds, reset present):",
		report.usage.windows.map((w) => [w.seconds, !!w.reset]),
	);
	if (report.catalogProblem) throw new Failure(report.catalogProblem);
	const menu = report.offers;
	console.log("Offered:", menu);
	const pairs = menu.flatMap((o) => o.tiers.map((tier) => ({ model: o.model, tier })));
	for (const name of new Set(requests)) {
		const choice = pairs.find((c) => name === `${c.model}:${c.tier}`);
		const model = models.find((m) => m.id === choice?.model);
		if (!model || !choice || !meter.choose(provider.id, report.checked, choice)) throw new Error();
		// Isolated comparison only. Keep Pi's identity, OAuth and SSE body unchanged.
		const hint = `model=${choice.model};tier=${choice.tier}`;
		const otherTiers = new Set<string>();
		const eventTiers = new Set<string>();
		function inspect(fields: Record<string, unknown> | undefined) {
			for (const [key, value] of Object.entries(fields ?? {})) {
				if (/tier|speed|priority/i.test(key)) otherTiers.add(tier(value));
			}
		}
		let status = 0;
		let completed = false;
		let actualModel = "unknown",
			actualTier = "unknown";
		const stream = provider.streamSimple(
			model,
			normalizeContext({ messages: [{ role: "user", content: "Reply only OK.", timestamp: Date.now() }] }),
			{
				apiKey: auth.token,
				...(diagnostic ? { headers: { "x-codex-routing-hint": hint } } : {}),
				transport: "sse",
				maxRetries: 0,
				signal: AbortSignal.timeout(30000),
				reasoning: "low",
				onPayload: async (payload) => {
					const routed = await meter.request({ model, payload }, source.auth);
					console.log("routed", !!routed);
					return routed?.payload;
				},
				fetch: async (url, init) => {
					if (status || url !== `${backend}/codex/responses` || !init?.body) throw new Error();
					const body = JSON.parse(
						typeof init.body === "string"
							? init.body
							: (await import("node:zlib")).zstdDecompressSync(init.body as Uint8Array).toString(),
					);
					if (body.model !== choice.model || body.service_tier !== choice.tier) throw new Error();
					if (diagnostic && new Headers(init.headers).get("x-codex-routing-hint") !== hint) throw new Error();
					const response = await fetch(url, { ...init, redirect: "error" });
					status = response.status;
					inspect(Object.fromEntries(response.headers));
					if (response.ok) {
						// Inspect the completion itself, not pi-ai's local model or pricing defaults.
						for (const line of (await response.clone().text()).split("\n")) {
							if (!line.startsWith("data: {")) continue;
							const event = JSON.parse(line.slice(6));
							inspect(event.headers);
							inspect(event.response?.headers);
							inspect(event.response?.metadata);
							if (event.response?.service_tier != null) eventTiers.add(tier(event.response.service_tier));
							if (event.type !== "response.completed") continue;
							completed = true;
							const result = event.response;
							if (/^gpt-[a-z0-9.-]{1,60}$/.test(result.model)) actualModel = result.model;
							actualTier = tier(result.service_tier);
						}
					}
					return response;
				},
			},
		);
		const result = await stream.result();
		const verified =
			completed && actualModel === choice.model && actualTier === choice.tier && result.stopReason === "stop";
		console.log(name, { diagnostic, status, completed, actualModel, actualTier, eventTiers, otherTiers, verified });
		if (!verified) {
			process.exitCode = 1;
			if (!completed) break;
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
