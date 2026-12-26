// Diagnostic only. One fresh thread per completion, no lookups of existing sessions.
import { backend, type Login } from "../codex.ts";

export function newThread() {
	return { thread_id: crypto.randomUUID(), created_at: new Date().toISOString(), descendant_thread_ids: [] };
}
type Thread = ReturnType<typeof newThread>;

// Consumer task accounting, not enterprise thread estimates or API-key turn costs:
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/backend-client/src/client/task_usage.rs
export async function query(auth: Login, threads: Thread[]) {
	const response = await fetch(`${backend}/wham/usage/thread_usage/query_v2`, {
		method: "POST",
		redirect: "error",
		headers: {
			Authorization: `Bearer ${auth.token}`,
			"ChatGPT-Account-Id": auth.account,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify({ threads }),
		signal: AbortSignal.timeout(12000),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error();
	}
	const data = (await response.json()) as { threads: Row[] };
	if (!Array.isArray(data.threads) || data.threads.length !== threads.length) throw new Error();
	return threads.map(({ thread_id }) => {
		const matches = data.threads.filter((row) => row.thread_id === thread_id);
		if (matches.length !== 1) throw new Error();
		return matches[0];
	});
}

type Row = {
	thread_id: string;
	data_status: string;
	groups: { model?: string; speed?: string; product_experience?: string }[];
};

// Never fill a missing/contradictory speed from the request or the stream.
export function accountedSpeed(row: Row, model: string) {
	if (row.data_status === "unavailable" || row.data_status === "partial") return row.data_status;
	if (row.data_status !== "available" || !Array.isArray(row.groups) || row.groups.length !== 1) return "ambiguous";
	const [group] = row.groups;
	if (group.model !== model) return "different model";
	if (group.product_experience && group.product_experience !== "codex") return "different product";
	const { speed } = group;
	return speed === "fast" || speed === "standard" || speed === "ultrafast" ? speed : "unknown";
}
