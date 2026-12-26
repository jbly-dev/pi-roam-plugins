import assert from "node:assert/strict";
import { it } from "node:test";
import { compare, TimingTrace, target } from "./timing.ts";

const created = { type: "response.created", response: { id: "fixture" } };
const tokens = {
	input_tokens: 240,
	input_tokens_details: { cached_tokens: 0 },
	output_tokens: 210,
	output_tokens_details: { reasoning_tokens: 10 },
	total_tokens: 450,
};
const timing = {
	response_id: "fixture",
	critical_path: {
		scope: "response",
		num_engine_calls: 1,
		engine_iapi_total_ms: 1000,
		sampling_and_stream_total_ms: 900,
	},
};
function sample(step = 20, timings: unknown[] = [], usage: unknown = tokens, chunk = 4, text = target) {
	const trace = new TimingTrace();
	trace.record(created, 5);
	let at = 300;
	for (let i = 0; i < text.length; i += chunk) {
		trace.record({ type: "response.output_text.delta", delta: text.slice(i, i + chunk) }, at);
		at += step;
	}
	for (const timing_metrics of timings) trace.record({ type: "responsesapi.websocket_timing", timing_metrics }, at);
	trace.record(
		{ type: "response.completed", response: { id: "fixture", status: "completed", service_tier: "default", usage } },
		at,
	);
	return trace.finish(70);
}
it("separates setup, first text, equal work, reasoning and response-scoped engine time", () => {
	const s = sample(20, [timing]);
	assert.deepEqual([s.setup, s.first, s.span, s.done, s.lower, s.upper], [70, 300, 1980, 2300, 1580, 1620]);
	assert.equal(s.approxTextPerS, 200000 / 1980);
	assert.equal(s.engineTTFT, 100);
	assert.equal(s.engineOutputPerS, 210000 / 900);
	assert.equal(sample().engine, "missing");
	for (const events of [
		[timing, timing],
		[{ ...timing, response_id: "other" }],
		[{}],
		...[
			{ scope: "other" },
			{ num_engine_calls: 2 },
			{ engine_iapi_total_ms: 400 },
			{ sampling_and_stream_total_ms: NaN },
		].map((fields) => [{ ...timing, critical_path: { ...timing.critical_path, ...fields } }]),
	]) {
		const invalid = sample(20, events);
		assert.equal(invalid.engine, "ambiguous");
		assert.equal(invalid.engineOutputPerS, undefined);
	}
});
it("rejects incomplete, mismatched, buffered and implausible streams instead of substituting zero", () => {
	for (const usage of [
		null,
		{},
		...[
			{ input_tokens_details: null },
			{ output_tokens_details: {} },
			{ total_tokens: 1 },
			{ output_tokens_details: { reasoning_tokens: 210 } },
			{ input_tokens_details: { cached_tokens: 300 } },
		].map((fields) => ({ ...tokens, ...fields })),
	])
		assert.throws(() => sample(20, [], usage));
	assert.throws(() => sample(20, [], tokens, 100));
	assert.throws(() => sample(20, [], tokens, 4, target.slice(0, -1)));
	assert.throws(() => sample(20, [], tokens, 4, "other"));
	assert.throws(() => sample(0));
	assert.throws(() => sample(0.004)); // many callbacks, one queued burst
	assert.throws(() => sample(-5));
	const trace = new TimingTrace();
	trace.record(created, 0);
	assert.throws(() => trace.record(created, 0));
	assert.throws(() =>
		trace.record({ type: "response.output_text.delta", response_id: "other", delta: target.slice(0, 1) }, 1),
	);
	assert.throws(() => trace.record({ type: "response.incomplete" }, 1));
	assert.throws(() => trace.record({ type: "response.done", response: { id: "other", status: "completed" } }, 2));
	assert.throws(() => trace.finish(1));
});
it("only screens in separated ABBA results; rejects overlap, opposite order, mixed cache and contrary engine timing", () => {
	const a = sample(20),
		b = sample(10);
	assert.deepEqual(compare([a, b, b, a]), { pairedSpanRatios: [2, 2], separated: true });
	assert.throws(() => compare([a, b]));
	for (const rows of [
		[b, a, a, b],
		[a, b, a, b],
		[a, b, b, b],
		[a, b, sample(19.9), a],
		[a, b, { ...b, cached: 5 }, a],
		[a, b, sample(10, [timing]), a],
		[20, 10, 10, 20].map((step) => sample(step, [timing])),
	])
		assert.equal(compare(rows).separated, false);
});
