import { createHash } from "node:crypto";
import { backend, record } from "./speed.ts";

export type Window = { group: string; used: number; seconds?: number; reset?: number };
export type Usage = { plan: string; windows: Window[]; blocked: boolean };
export const problems = ["auth", "denied", "limited", "offline", "invalid", "unavailable"] as const;
export type Problem = (typeof problems)[number];
export class Failure extends Error {
	readonly problem: Problem;
	readonly retry: number;
	constructor(problem: Problem, retry = 0) {
		super(problem);
		this.problem = problem;
		this.retry = retry;
	}
}
export function login(token: unknown) {
	if (typeof token === "string" && token.split(".").length === 3) {
		try {
			const jwt = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
			const account = jwt["https://api.openai.com/auth"]?.chatgpt_account_id;
			if (typeof account === "string" && /^[a-z0-9_-]{1,128}$/i.test(account) && jwt.exp * 1000 > Date.now()) {
				const key = createHash("sha256")
					.update(JSON.stringify([account, jwt.sub]))
					.digest("hex");
				return { token, account, key };
			}
		} catch {
			/* Never expose a parse error containing JWT text. */
		}
	}
	throw new Failure("auth");
}
export type Login = ReturnType<typeof login>;
const endpoints = { usage: "/wham/usage", catalog: "/codex/models?client_version=0.180.0" };
export async function readCodex(
	{ account, token }: Login,
	resource: keyof typeof endpoints,
	signal?: AbortSignal,
): Promise<unknown> {
	const timeout = AbortSignal.timeout(12000);
	let response: Response;
	try {
		response = await fetch(backend + endpoints[resource], {
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			headers: { Authorization: `Bearer ${token}`, "ChatGPT-Account-Id": account, Accept: "application/json" },
		});
	} catch {
		throw new Failure("offline");
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		if (response.status === 401) throw new Failure("auth");
		if (response.status === 403) throw new Failure("denied");
		if (response.status === 429) {
			const hint = response.headers.get("retry-after") ?? "";
			const delay = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now();
			throw new Failure("limited", Math.min(86400000, Math.max(10000, delay || 60000)));
		}
		throw new Failure("unavailable");
	}
	let data: unknown;
	try {
		data = await response.json();
	} catch {
		throw new Failure("invalid");
	}
	const returned = record(data).account_id;
	if (returned != null && returned !== account) throw new Failure("denied");
	return data;
}
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export function usage(data: unknown, now = Date.now()): Usage {
	const raw = record(data);
	const plan =
		["plus", "pro", "business", "enterprise", "edu", "team", "go", "free", "prolite", "pro_lite"].find(
			(p) => p === raw.plan_type,
		) ?? "ChatGPT";
	const windows: Window[] = [];
	function add(group: string, limits: unknown) {
		const obj = record(limits);
		for (const entry of [obj.primary_window, obj.secondary_window]) {
			const {
				used_percent: used,
				limit_window_seconds: seconds,
				reset_at: at,
				reset_after_seconds: after,
			} = record(entry);
			if (typeof used !== "number" || !Number.isFinite(used) || used < 0) continue;
			const reset = positive(at) ? at * 1000 : positive(after) ? now + after * 1000 : 0;
			windows.push({
				group,
				used,
				...(positive(seconds) ? { seconds } : {}),
				...(reset && reset < 8640000000000000 ? { reset } : {}),
			});
		}
	}
	add("Codex", raw.rate_limit);
	add("Code review", raw.code_review_rate_limit);
	if (Array.isArray(raw.additional_rate_limits))
		raw.additional_rate_limits.slice(0, 20).forEach((row, i) => {
			add(`Additional ${i + 1}`, record(row).rate_limit);
		});
	const limits = record(raw.rate_limit);
	if (!windows.length && typeof limits.allowed !== "boolean") throw new Failure("invalid");
	return { plan, windows, blocked: limits.limit_reached === true || limits.allowed === false };
}
