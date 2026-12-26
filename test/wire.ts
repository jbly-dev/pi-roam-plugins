// One serialized Pi turn in the standalone CLI, never imported by the plugin.
import { type Api, type Model, normalizeContext, type Provider, uuidv7 } from "@earendil-works/pi-roam/v1/worker";
import { backend, type Login, record } from "../codex.ts";
import type { Meter, Source } from "../meter.ts";
import { type Saved, tiers } from "../own.ts";
import type { newThread } from "./accounting.ts";
import { cap, TimingTrace, target } from "./timing.ts";

export type Probe = { name: string; model: Model<Api>; choice?: Saved; thread: ReturnType<typeof newThread> };

// Only catalog IDs and known protocol values may reach the console.
export function tier(value: unknown) {
	return typeof value === "string" && ["default", "auto", ...tiers, "fast", "flex"].includes(value)
		? value
		: "unknown";
}
export const slug = (id: unknown) =>
	typeof id === "string" && /^(gpt-|codex-)[a-z0-9.-]{1,60}$/.test(id) ? id : "unknown";

// Pi 1.12 has an HTTP fetch override but no WebSocket factory. Even with
// maxRetries: 0 it can retry WS errors. Limit the override to one `using` scope.
function guard(login: Login, { model, choice, thread }: Probe) {
	const ids = { thread_id: thread.thread_id, session_id: thread.thread_id, turn_id: uuidv7() };
	const metadata = { ...ids, "x-codex-turn-metadata": JSON.stringify(ids) };
	let socket: WebSocket | undefined;
	let sent: number | undefined;
	let wireTier: string | undefined;
	const WS = globalThis.WebSocket;
	globalThis.WebSocket = class extends WS {
		constructor(...args: ConstructorParameters<typeof WS>) {
			const headers = record(record(args[1]).headers);
			if (
				socket ||
				String(args[0]) !== `${backend.replace("https:", "wss:")}/codex/responses` ||
				headers.authorization !== `Bearer ${login.token}` ||
				headers["chatgpt-account-id"] !== login.account ||
				headers["thread-id"] !== ids.thread_id ||
				headers["session-id"] !== ids.session_id
			)
				throw new Error();
			super(...args);
			socket = this;
		}
		override send(frame: Parameters<WebSocket["send"]>[0]) {
			if (sent !== undefined || typeof frame !== "string") throw new Error();
			const body = JSON.parse(frame);
			if (
				Object.entries(metadata).some(([key, value]) => body.client_metadata?.[key] !== value) ||
				body.store !== false ||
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
	return {
		metadata,
		close: () => socket?.close(),
		get sent() {
			if (sent === undefined) throw new Error();
			return sent;
		},
		get wireTier() {
			return wireTier;
		},
		[Symbol.dispose]() {
			globalThis.WebSocket = WS;
			socket?.close();
		},
	};
}

// Observe the raw stream independently of the request and Pi's cost estimate.
class Observations {
	readonly observed = new Set<string>();
	readonly serverModels = new Set<string>();
	returnedModel = "unknown";
	rawTier = "unknown";

	record(event: unknown) {
		const { type, headers, metadata, response: raw } = record(event);
		const response = record(raw);
		for (const fields of [headers, response.headers])
			for (const [key, value] of Object.entries(record(fields)))
				if (/^(x-)?openai-model$/i.test(key)) this.serverModels.add(slug(Array.isArray(value) ? value[0] : value));
		for (const fields of [
			headers,
			metadata,
			response.headers,
			response.metadata,
			response.usage,
			response.usage_metadata,
			record(response.usage_metadata).metadata,
		])
			for (const [key, value] of Object.entries(record(fields)))
				if (/tier|speed|priority/i.test(key)) this.observed.add(`metadata:${tier(value)}`);
		if (response.service_tier) this.observed.add(tier(response.service_tier));
		if (type !== "response.completed" && type !== "response.done") return;
		if (response.status !== "completed") throw new Error();
		this.returnedModel = slug(response.model);
		this.rawTier = tier(response.service_tier);
		return true;
	}

	check({ name, model, choice }: Probe, wireTier: string | undefined) {
		console.log(name, { wireTier, ...this });
		const reported = this.rawTier === "fast" ? "priority" : this.rawTier;
		if (
			!wireTier ||
			this.returnedModel !== model.id ||
			[...this.serverModels].some((id) => id !== model.id) ||
			([...tiers, "flex"].includes(reported) && reported !== choice?.tier)
		)
			throw new Error();
	}
}

export async function sendOne(provider: Provider, source: Source, meter: Meter, probe: Probe, measure: boolean) {
	const { model, choice } = probe;
	const login = await source.auth();
	const content = measure
		? `Copy this single line exactly, without any extra text, whitespace or formatting:\n${target}`
		: "Reply only OK.";
	const trace = measure ? new TimingTrace() : undefined;
	const raw = new Observations();
	const started = performance.now();
	using wire = guard(login, probe);
	const signal = AbortSignal.timeout(30000);
	const context = normalizeContext({ messages: [{ role: "user", content, timestamp: Date.now() }] });
	const result = await provider
		.streamSimple(model, context, {
			apiKey: login.token,
			sessionId: wire.metadata.session_id,
			headers: { "thread-id": wire.metadata.thread_id },
			transport: "websocket",
			maxRetries: 0,
			maxTokens: cap,
			signal,
			reasoning: "low",
			fetch: async () => {
				throw new Error("No fallback");
			},
			onPayload: async (payload) => {
				const routed = await meter.request({ model, payload }, source, () => (choice ? [choice] : []), signal);
				if (choice && !routed) throw new Error();
				return { ...record(routed?.payload ?? payload), client_metadata: wire.metadata };
			},
			onProviderStreamEvent: (event) => {
				trace?.record(event, performance.now() - wire.sent);
				// Close before Pi pools the socket for a subsequent turn.
				if (raw.record(event)) wire.close();
			},
		})
		.result();
	raw.check(probe, wire.wireTier);
	if (result.stopReason !== "stop") throw new Error();
	const sample = trace?.finish(wire.sent - started);
	if (sample) console.log(sample);
	return sample;
}
