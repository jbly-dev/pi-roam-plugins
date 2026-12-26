// Diagnostic only. One fresh thread per completion, no lookups of existing sessions.
import { uuidv7 } from "@earendil-works/pi-roam/v1/worker";
import { codexJSON, type Login, record } from "../codex.ts";

// Match Codex thread IDs and the whole-second root timestamp in tui/src/analytics/tasks.rs.
// This does not register a native thread or guarantee consumer accounting is available.
export function newThread() {
	const thread_id = uuidv7();
	const created_at = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
	return { thread_id, created_at, descendant_thread_ids: [] };
}
type Thread = ReturnType<typeof newThread>;

// Consumer task accounting, not enterprise thread estimates or API-key turn costs:
// https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/backend-client/src/client/task_usage.rs
export async function query(auth: Login, threads: Thread[]) {
	// Only disjoint, single-turn roots. Never let two probes claim the same row.
	if (!threads.length || threads.length > 100 || new Set(threads.map((t) => t.thread_id)).size !== threads.length)
		throw new Error();
	if (
		threads.some((t) => !t.thread_id.trim() || Buffer.byteLength(t.thread_id) > 512 || t.descendant_thread_ids.length)
	)
		throw new Error();
	const data = await codexJSON(auth, "/wham/usage/thread_usage/query_v2", { body: JSON.stringify({ threads }) });
	const stamp = data.data_as_of;
	if (
		stamp != null &&
		(typeof stamp !== "string" ||
			!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(stamp) ||
			!Number.isFinite(Date.parse(stamp)))
	)
		throw new Error();
	// The TUI allows missing rows. For isolated probes require the complete batch,
	// including a negative preflight for each exact root before spending quota.
	if (!Array.isArray(data.threads) || data.threads.length !== threads.length) throw new Error();
	const rows = data.threads.map(record);
	return threads.map(({ thread_id, created_at }) => {
		const matches = rows.filter((row) => row.thread_id === thread_id);
		if (matches.length !== 1) throw new Error();
		const freshness =
			stamp == null ? "missing" : Date.parse(stamp) < Date.parse(created_at) ? "predates root" : "reported";
		const { data_status, groups, usage_source } = matches[0];
		return { data_status, groups, usage_source, freshness };
	});
}

// Never fill a missing/contradictory speed from the request or the stream.
export function accountedSpeed(row: Record<string, unknown>, model: string) {
	if (row.data_status === "unavailable" || row.data_status === "partial") return row.data_status;
	if (row.data_status !== "available" || !Array.isArray(row.groups) || row.groups.length !== 1) return "ambiguous";
	const group = record(row.groups[0]);
	if (!group.model || row.freshness === "predates root") return "ambiguous";
	if (group.model !== model) return "different model";
	// Optional dimensions can be absent on valid rows, but those aren't
	// unambiguous confirmations of this specific low-effort Codex probe.
	if (
		!group.product_experience ||
		!group.reasoning_effort ||
		typeof row.usage_source !== "string" ||
		!row.usage_source.trim() ||
		row.usage_source === "unknown"
	)
		return "unknown";
	if (group.product_experience !== "codex") return "different product";
	if (group.reasoning_effort !== "low") return "different effort";
	const { speed } = group;
	return speed === "fast" || speed === "standard" || speed === "ultrafast" ? speed : "unknown";
}
