// Test-only worker facet. Installed ONLY on the disposable testServer, never
// imported by Codex Meter. The session worker is a separate Node process.
import { zstdDecompressSync } from "node:zlib";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { HarnessSettings } from "@earendil-works/pi-roam/v1/worker/harness";

export default defineFacet((_host, self) => {
	self.contribute(HarnessSettings, {
		stream: { transport: "sse", maxRetries: 0 },
		retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
	});
	let calls = 0;
	// No pass-through: neither metadata nor inference can use the network.
	globalThis.fetch = async (url, init) => {
		const headers = new Headers(init?.headers);
		const account = headers.get("chatgpt-account-id");
		if ((account !== "example" && account !== "second") || !headers.get("authorization")?.startsWith("Bearer fake."))
			throw new Error("unexpected auth");
		if (url === "https://chatgpt.com/backend-api/wham/usage" && init?.redirect === "error")
			return Response.json(
				account === "second"
					? {
							plan_type: "enterprise",
							rate_limit: {
								primary_window: { used_percent: 92, limit_window_seconds: 604800, reset_after_seconds: 92100 },
							},
						}
					: {
							plan_type: "pro",
							rate_limit: {
								primary_window: { used_percent: 37, limit_window_seconds: 18000, reset_after_seconds: 8340 },
								secondary_window: {
									used_percent: 68,
									limit_window_seconds: 604800,
									reset_after_seconds: 280800,
								},
							},
						},
			);
		if (String(url).startsWith("https://chatgpt.com/backend-api/codex/models?") && init?.redirect === "error")
			return Response.json({
				models: [
					{ slug: "gpt-6.2-sol", service_tiers: [{ id: "priority" }, { id: "ultrafast" }] },
					{
						slug: "gpt-6.3-astra",
						service_tiers:
							account === "second" ? [{ id: "priority" }, { id: "ultrafast" }] : [{ id: "priority" }],
					},
				],
			});
		if (url !== "https://chatgpt.com/backend-api/codex/responses" || init?.method !== "POST" || !init.body)
			throw new Error("unexpected network");
		const body = JSON.parse(
			typeof init.body === "string" ? init.body : zstdDecompressSync(init.body as Uint8Array).toString(),
		);
		// Echo just the synthetic account, serialized model and tier back into the transcript.
		const n = ++calls;
		const text = `wire-${n}:${account}:${body.model}:${Object.hasOwn(body, "service_tier") ? String(body.service_tier) : "absent"}`;
		const item = { id: `msg_${n}`, type: "message", role: "assistant", content: [{ type: "output_text", text }] };
		const response = { id: `resp_${n}`, model: body.model, status: "completed", output: [item] };
		const events = [
			{ type: "response.created", response: { id: response.id } },
			{ type: "response.output_item.done", output_index: 0, item },
			{ type: "response.completed", response },
		];
		return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
			headers: { "content-type": "text/event-stream" },
		});
	};
});
