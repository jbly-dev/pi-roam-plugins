import assert from "node:assert/strict";
import { it } from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { loadProvider, normalizeContext } from "@earendil-works/pi-roam/v1/worker";
import { route } from "../codex.ts";
import { accountedSpeed, newThread, query } from "./accounting.ts";

const sol = "gpt-6.2-sol";
it("uses Codex-shaped roots and rejects overlapping accounting queries before sending", async (t) => {
	const auth = { token: "fake", account: "fixture", key: "fixture" };
	const root = newThread();
	assert.equal(root.thread_id[14], "7");
	assert.equal(Date.parse(root.created_at) % 1000, 0);
	assert.deepEqual(root.descendant_thread_ids, []);
	const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ threads: [root, newThread()] }));
	for (const invalid of [
		[],
		[root, root],
		[{ ...root, thread_id: "" }],
		[{ ...root, thread_id: "é".repeat(257) }],
		Array.from({ length: 101 }, newThread),
	])
		await assert.rejects(query(auth, invalid));
	assert.equal(fetch.mock.callCount(), 0);
});

it("matches isolated task usage by thread, not request order, and rejects ambiguous rows", async (t) => {
	const auth = { token: "fake", account: "fixture", key: "fixture" };
	const threads = [newThread(), newThread()];
	const group = { model: sol, speed: "standard", product_experience: "codex", reasoning_effort: "low" };
	const one = {
		thread_id: threads[0].thread_id,
		data_status: "available",
		usage_source: "included_plan",
		groups: [group],
	};
	const two = { ...one, thread_id: threads[1].thread_id, groups: [{ ...group, speed: "ultrafast" }] };
	let rows = [two, one];
	let data_as_of: string | null = null;
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		assert.equal(url, "https://chatgpt.com/backend-api/wham/usage/thread_usage/query_v2");
		assert.equal(init.method, "POST");
		assert.equal(init.redirect, "error");
		assert.deepEqual(JSON.parse(String(init.body)), { threads });
		return Response.json({ threads: rows, data_as_of });
	});
	const result = await query(auth, threads);
	assert.deepEqual(
		result.map((row) => accountedSpeed(row, sol)),
		["standard", "ultrafast"],
	);
	for (const invalid of [[one, one], [two], [one, { ...two, thread_id: crypto.randomUUID() }]]) {
		rows = invalid;
		await assert.rejects(query(auth, threads));
	}
	rows = [one, two];
	data_as_of = "invalid";
	await assert.rejects(query(auth, threads));
	data_as_of = "2000-01-01T00:00:00Z";
	assert.equal(accountedSpeed((await query(auth, threads))[0], sol), "ambiguous");
	assert.equal(accountedSpeed({ ...one, usage_source: undefined }, sol), "unknown");
	for (const fields of [
		{ speed: undefined },
		{ speed: "priority" },
		{ reasoning_effort: null },
		{ product_experience: "" },
	])
		assert.equal(accountedSpeed({ ...one, groups: [{ ...group, ...fields }] }, sol), "unknown");
	assert.equal(accountedSpeed({ ...one, groups: [{ ...group, reasoning_effort: "high" }] }, sol), "different effort");
	for (const status of ["partial", "unavailable"])
		assert.equal(accountedSpeed({ ...two, data_status: status }, sol), status);
	assert.equal(accountedSpeed(two, "gpt-6-luna"), "different model");
	assert.equal(accountedSpeed({ ...one, groups: [group, ...two.groups] }, sol), "ambiguous");
	assert.equal(accountedSpeed({ ...one, groups: [{ model: sol }] }, sol), "unknown");
});

it("pi-ai 1.12: the same raw default can have different price estimates; neither proves speed", async () => {
	const provider = await loadProvider("openai-codex");
	assert.ok(provider);
	const model = provider.getModels().find((m) => m.id === sol);
	assert.ok(model);
	const context = normalizeContext({ messages: [{ role: "user", content: "fixture", timestamp: 0 }] });
	const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
	const apiKey = `fake.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test`;
	const item = { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "OK" }] };
	const usage = { input_tokens: 1000, output_tokens: 1, total_tokens: 1001 };
	for (const [path, raw, expectedWire, multiplier] of [
		["simple", "default", undefined, 1],
		["direct", "default", "priority", 2],
		["hook", "default", "priority", 1],
		["hook", "priority", "priority", 2],
		["hook", "ultrafast", "priority", 1],
	] as const) {
		// The synthetic server never reads the requested tier to produce its answer.
		const response = { id: "r", model: sol, status: "completed", output: [item], usage, service_tier: raw };
		const events = [
			{ type: "response.created", response: { id: "r", service_tier: "auto" } },
			{ type: "response.output_item.done", output_index: 0, item },
			{ type: "response.completed", response },
		];
		const received: unknown[] = [];
		const sent: unknown[] = [];
		const options = {
			apiKey,
			transport: "sse" as const,
			maxRetries: 0,
			serviceTier: path === "hook" ? undefined : ("priority" as const),
			onPayload: (payload: unknown) =>
				path === "hook"
					? route({ model, payload }, model.provider, { model: sol, tier: "priority" })?.payload
					: undefined,
			onProviderStreamEvent(event: unknown) {
				const { response } = event as { response?: { service_tier?: unknown } };
				if (response) received.push(response.service_tier);
			},
			fetch: async (_url: unknown, init?: RequestInit) => {
				const body = init?.body;
				sent.push(
					JSON.parse(typeof body === "string" ? body : zstdDecompressSync(body as Uint8Array).toString())
						.service_tier,
				);
				return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
					headers: { "content-type": "text/event-stream" },
				});
			},
		};
		const stream: ReturnType<typeof provider.streamSimple> =
			path === "direct" ? provider.stream(model, context, options) : provider.streamSimple(model, context, options);
		const message = await stream.result();
		assert.equal(message.stopReason, "stop");
		assert.deepEqual(sent, [expectedWire]);
		assert.deepEqual(received, ["auto", raw]);
		assert.equal(message.usage.cost.input, (model.cost.input / 1000) * multiplier);
	}
});
