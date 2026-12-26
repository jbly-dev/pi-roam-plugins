// --import in a network-disabled subprocess with no real HOME or credential access.
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import timers from "node:timers/promises";
import { credential, events } from "./fixture.ts";
import { target } from "./timing.ts";

const scenario = process.env.SCENARIO;
if (process.permission?.has("net") !== false) throw new Error("Offline fixture only");
const file = join(homedir(), ".pi/agent/auth.json");
let sub = "first";
const read = fs.readFile;
Object.defineProperty(fs, "readFile", {
	value: (path: string, encoding: BufferEncoding) => {
		if (path !== file) return read(path, encoding);
		console.log("login");
		return JSON.stringify({ "openai-codex": credential("secret", sub) });
	},
});
Object.defineProperty(timers, "setTimeout", {
	value: async (ms: number) => {
		console.log("wait", ms);
		if (scenario === "switch") sub = "other";
	},
});
syncBuiltinESMExports();
let now = 0,
	catalogs = 0,
	step = 10;
Object.defineProperty(performance, "now", {
	value: () => {
		now += step;
		return now;
	},
});
const sent = new Set<string>();
const sol = "gpt-6.2-sol";
globalThis.fetch = async (url, init) => {
	console.log("read");
	if (init?.redirect !== "error" || new Headers(init.headers).get("chatgpt-account-id") !== "secret")
		throw new Error();
	if (String(url).endsWith("/usage"))
		return Response.json({
			plan_type: "pro",
			rate_limit: { primary_window: { used_percent: scenario === "budget" ? 90 : 1, reset_after_seconds: 3600 } },
		});
	if (String(url).includes("/models?")) {
		catalogs++;
		return Response.json({
			models: [sol, "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-luna"].map((slug) => ({
				slug,
				default_service_tier: scenario === "preset" && catalogs > 1 ? "priority" : "default",
				service_tiers:
					scenario === "withdraw" && catalogs > 1 ? [] : [{ id: slug === sol ? "ultrafast" : "priority" }],
			})),
		});
	}
	if (!String(url).endsWith("/thread_usage/query_v2")) throw new Error();
	console.log("query");
	const { threads } = JSON.parse(String(init.body));
	return Response.json({
		account_id: scenario === "wrong" ? "other" : "secret",
		threads: threads.map(({ thread_id }: { thread_id: string }) => {
			if (scenario === "occupied" || (sent.has(thread_id) && scenario === "match"))
				return {
					thread_id,
					data_status: "available",
					usage_source: "included_plan",
					groups: [{ model: sol, product_experience: "codex", reasoning_effort: "low", speed: "standard" }],
				};
			return { thread_id, data_status: "unavailable", groups: [] };
		}),
	});
};
class FakeSocket extends EventTarget {
	readyState = 1;
	constructor() {
		super();
		console.log("socket");
		queueMicrotask(() => this.dispatchEvent(new Event("open")));
	}
	close() {
		this.readyState = 3;
	}
	send(frame: string) {
		const body = JSON.parse(frame);
		console.log("sent", body.model, body.service_tier ?? "normal", body.max_output_tokens);
		sent.add(body.prompt_cache_key);
		if (scenario === "separate") step = body.service_tier ? 10 : 50;
		setImmediate(() => {
			const emit = (event: unknown) =>
				this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
			if (scenario === "retry")
				return emit({ type: "error", code: "websocket_connection_limit_reached", message: "secret" });
			const usage = {
				input_tokens: 220,
				input_tokens_details: { cached_tokens: 0 },
				output_tokens: 203,
				output_tokens_details: { reasoning_tokens: 0 },
				total_tokens: 423,
			};
			const [created, item, done] = events(body.model, target, {
				usage,
				service_tier: scenario === "conflict" ? "priority" : "default",
			});
			emit(created);
			for (let i = 0; i < target.length; i += 8)
				emit({ type: "response.output_text.delta", delta: target.slice(i, i + 8), output_index: 0 });
			emit(item);
			emit(done);
		});
	}
}
Object.defineProperty(globalThis, "WebSocket", { value: FakeSocket, writable: true });
// Catch leaked guards on both successful and failing CLI paths.
process.on("exit", () => {
	if (!Object.is(globalThis.WebSocket, FakeSocket)) process.exitCode = 2;
});
