// Diagnostic only. Fixed-width output gives the same progress markers even if
// the service coalesces tokens into different numbers of text events.
export const target = Array.from({ length: 100 }, (_, i) => 100 + i).join(" ");
export const cap = 512;

type Point = { end: number; at: number };
type Usage = {
	input_tokens: number;
	input_tokens_details?: { cached_tokens: number };
	output_tokens: number;
	output_tokens_details?: { reasoning_tokens: number };
	total_tokens: number;
};
type Timing = {
	response_id: string;
	critical_path?: {
		scope: string;
		num_engine_calls: number;
		engine_iapi_total_ms: number;
		sampling_and_stream_total_ms: number;
	};
};

// Codex codex-api/src/engine_timing.rs: never attach a shadow call or a
// pre-visible interval to the whole response. This isn't a tier field.
function engine(events: Timing[], id: string, output: number, elapsed: number) {
	if (events.length === 0) return;
	const [event] = events;
	const path = event?.critical_path;
	if (events.length !== 1 || event?.response_id !== id || path?.scope !== "response" || path.num_engine_calls !== 1)
		return;
	const { engine_iapi_total_ms: total, sampling_and_stream_total_ms: generation } = path;
	if (
		!Number.isFinite(total) ||
		!Number.isFinite(generation) ||
		generation < 1 ||
		total < generation ||
		total > elapsed
	)
		return;
	return {
		engineTTFT: total - generation,
		engineGeneration: generation,
		engineOutputPerS: (1000 * output) / generation,
	};
}

export class TimingTrace {
	private points: Point[] = [];
	private text = "";
	private timings: Timing[] = [];
	private id?: string;
	private usage?: Usage;
	private done?: number;
	private last = 0;

	// All times are monotonic milliseconds relative to the serialized send.
	record(raw: unknown, at: number) {
		const event = raw as {
			type: string;
			delta: string;
			response_id?: string;
			timing_metrics: Timing;
			response?: { id: string; status: string; usage: Usage; error?: unknown; incomplete_details?: unknown };
		};
		if (this.done !== undefined || !Number.isFinite(at) || at < this.last) throw new Error();
		this.last = at;
		const response = event.response;
		if (event.type === "response.created") {
			if (this.id || typeof response?.id !== "string" || !response.id) throw new Error();
			this.id = response.id;
		} else if (event.type === "responsesapi.websocket_timing") {
			this.timings.push(event.timing_metrics);
		} else if (event.type === "response.output_text.delta") {
			if (
				!this.id ||
				(event.response_id != null && event.response_id !== this.id) ||
				typeof event.delta !== "string"
			)
				throw new Error();
			if (!event.delta) return;
			this.text += event.delta;
			if (!target.startsWith(this.text)) throw new Error();
			this.points.push({ end: this.text.length, at });
		} else if (event.type === "response.completed" || event.type === "response.done") {
			if (
				!this.id ||
				response?.id !== this.id ||
				response.status !== "completed" ||
				response.error ||
				response.incomplete_details
			)
				throw new Error();
			this.usage = response.usage;
			this.done = at;
		} else if (["response.incomplete", "response.failed", "error"].includes(event.type)) throw new Error();
	}

	finish(setup: number) {
		const { usage, points, done, id } = this;
		if (!id || !usage || !done || this.text !== target || !Number.isFinite(setup) || setup < 0) throw new Error();
		const { input_tokens: input, output_tokens: output, total_tokens: total } = usage;
		const hidden = usage.output_tokens_details?.reasoning_tokens;
		const cached = usage.input_tokens_details?.cached_tokens;
		if (
			hidden === undefined ||
			cached === undefined ||
			![input, output, hidden, cached].every(Number.isSafeInteger) ||
			input <= 0 ||
			cached < 0 ||
			cached > input ||
			hidden < 0 ||
			output > cap ||
			total !== input + output ||
			output - hidden < 150 ||
			output - hidden > 250
		)
			throw new Error();
		const first = points[0].at;
		const span = points[points.length - 1].at - first;
		const maxChunk = Math.max(...points.map((p, i) => p.end - (points[i - 1]?.end ?? 0)));
		const gaps = points.slice(1).map((p, i) => p.at - points[i].at);
		const maxGap = Math.max(...gaps);
		// Pi may drain many tiny events from a single queued burst. Require
		// at least four distinct deliveries separated at millisecond scale.
		if (gaps.filter((gap) => gap >= 1).length < 3) throw new Error();
		// Bracket when bytes 40 and 360 arrived by their preceding and
		// crossing callbacks. Exclude effectively buffered streams.
		const a = points.findIndex((p) => p.end >= 40);
		const b = points.findIndex((p) => p.end >= 360);
		if (a < 1 || b <= a + 1 || first <= 0 || points.length < 10 || maxChunk > target.length / 4 || maxGap >= span / 2)
			throw new Error();
		const lower = points[b - 1].at - points[a].at;
		const upper = points[b].at - points[a - 1].at;
		if (lower < 1) throw new Error();
		const metrics = engine(this.timings, id, output, done);
		return {
			setup,
			first,
			done,
			span,
			lower,
			upper,
			maxChunk,
			maxGap,
			chunks: points.length,
			input,
			cached,
			output,
			hidden,
			// Approximation only: non-reasoning tokens may include framing.
			approxTextPerS: (1000 * (output - hidden)) / span,
			engine: metrics ? "matched" : this.timings.length ? "ambiguous" : "missing",
			...metrics,
		};
	}
}

type Sample = ReturnType<TimingTrace["finish"]>;
// ABBA only. Require separation in both orders, not a threshold on a mean.
// This small descriptive screen is for limiting further spend, not inference.
export function compare(samples: Sample[]) {
	if (samples.length !== 4) throw new Error();
	const [a, b, c, d] = samples;
	const mixed = samples.some((s) => s.input !== a.input || s.cached !== a.cached || s.engine !== a.engine);
	const consistentEngine =
		a.engine === "missing" ||
		(a.engine === "matched" &&
			Math.min(b.engineOutputPerS ?? 0, c.engineOutputPerS ?? 0) >
				Math.max(a.engineOutputPerS ?? Infinity, d.engineOutputPerS ?? Infinity));
	return {
		pairedSpanRatios: [a.span / b.span, d.span / c.span],
		separated:
			!mixed &&
			consistentEngine &&
			Math.max(b.upper, c.upper) < Math.min(a.lower, d.lower) &&
			Math.max(b.span, c.span) < Math.min(a.span, d.span) &&
			Math.min(b.approxTextPerS, c.approxTextPerS) > Math.max(a.approxTextPerS, d.approxTextPerS),
	};
}
