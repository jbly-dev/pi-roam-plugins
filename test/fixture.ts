// Synthetic OAuth and wire data shared by the disposable workers and CLI tests.
import { zstdDecompressSync } from "node:zlib";

export function credential(account: string, sub = "person", exp = Math.floor(Date.now() / 1000) + 3600) {
	const claims = { exp, sub, "https://api.openai.com/auth": { chatgpt_account_id: account } };
	const access = `fake.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`;
	return { type: "oauth" as const, expires: exp * 1000, access, refresh: "not-used", accountId: account };
}

export function bodyOf(body: RequestInit["body"]) {
	if (typeof body === "string") return JSON.parse(body);
	if (body instanceof Uint8Array) return JSON.parse(zstdDecompressSync(body).toString());
	throw new Error("Unexpected request encoding");
}

export function events(model: string, text: string, extra: object = {}, id = "fixture") {
	const item = { type: "message", id: `msg_${id}`, role: "assistant", content: [{ type: "output_text", text }] };
	const response = { id, model, status: "completed", output: [item], ...extra };
	return [
		{ type: "response.created", response: { id, service_tier: "auto" } },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response },
	];
}
export function sse(...args: Parameters<typeof events>) {
	return new Response(
		events(...args)
			.map((e) => `data: ${JSON.stringify(e)}\n\n`)
			.join(""),
		{
			headers: { "content-type": "text/event-stream" },
		},
	);
}
