import { createHash } from "node:crypto";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { type Choice, type Problem, type Report, tiers, type Usage } from "./own.ts";
export const codexProvider = "openai-codex";
export const kind = builtInKindOf(codexProvider)!.name;
export const backend = "https://chatgpt.com/backend-api";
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
	if (typeof token !== "string") throw new Failure("auth");
	const parts = token.split(".");
	if (parts.length === 3) {
		try {
			const jwt = JSON.parse(Buffer.from(parts[1], "base64url").toString());
			const account = jwt["https://api.openai.com/auth"]?.chatgpt_account_id;
			if (
				typeof jwt.sub === "string" &&
				jwt.sub &&
				typeof account === "string" &&
				/^[a-z0-9_-]{1,128}$/i.test(account) &&
				Number.isSafeInteger(jwt.exp) &&
				jwt.exp * 1000 > Date.now()
			) {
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
const endpoints = { usage: "/wham/usage", catalog: "/codex/models?client_version=0.180.0" } as const;
export function readCodex(auth: Login, resource: keyof typeof endpoints, signal?: AbortSignal) {
	return codexJSON(auth, endpoints[resource], { signal });
}
// Keep credentials bound to the fixed origin even for diagnostic reads.
export async function codexJSON(
	{ account, token }: Login,
	path: `/${string}`,
	{ signal, body }: { signal?: AbortSignal; body?: string },
) {
	const timeout = AbortSignal.timeout(12000);
	let response: Response;
	try {
		response = await fetch(backend + path, {
			...(body === undefined ? {} : { method: "POST", body }),
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			headers: {
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
				Authorization: `Bearer ${token}`,
				"ChatGPT-Account-Id": account,
				Accept: "application/json",
			},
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
	const result = record(data);
	const returned = result.account_id;
	if (returned != null && returned !== account) throw new Failure("denied");
	return result;
}
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
// Codex reports account restrictions separately from the rolling windows.
const reached = new Set<unknown>([
	"rate_limit_reached",
	"workspace_owner_credits_depleted",
	"workspace_member_credits_depleted",
	"workspace_owner_usage_limit_reached",
	"workspace_member_usage_limit_reached",
]);
export function usage(data: unknown, now = Date.now()): Usage {
	const raw = record(data);
	const plan =
		"plus pro business enterprise edu team go free prolite pro_lite promax education edu_plus edu_pro"
			.split(" ")
			.find((p) => p === raw.plan_type) ?? "ChatGPT";
	const windows: Usage["windows"] = [];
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
	const blocked =
		limits.limit_reached === true ||
		limits.allowed === false ||
		record(raw.spend_control).reached === true ||
		reached.has(record(raw.rate_limit_reached_type).type);
	if (!blocked && !windows.length && limits.allowed !== true) throw new Failure("invalid");
	return { plan, windows, blocked };
}

export function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
export function catalogRows(data: unknown) {
	const models = record(data).models;
	if (!Array.isArray(models)) throw new Failure("invalid");
	return models.map(record);
}
// Like Codex, only service_tiers[].id authorizes a tier. The deprecated
// additional_speed_tiers, reasoning levels and price table cannot grant it.
export function offers(data: unknown, available: readonly string[], usageData: unknown): Report["offers"] {
	// Match the actual plan code, not the sanitized label shown on the page.
	const plan = record(usageData).plan_type;
	function allowed(entry: Record<string, unknown>) {
		const plans = entry.available_in_plans;
		return (
			(entry.visibility == null || entry.visibility === "list") &&
			entry.available !== false &&
			entry.allowed !== false &&
			entry.enabled !== false &&
			entry.allow_only_codex_cloud_agent_orchestrator !== true &&
			entry.allow_only_chatgpt_workspace_executor !== true &&
			(plans == null || (typeof plan === "string" && Array.isArray(plans) && plans.includes(plan)))
		);
	}
	const catalog = catalogRows(data);
	const menu: Report["offers"] = [];
	for (const model of available) {
		const row = catalog.find((m) => m.slug === model);
		if (!row || !allowed(row) || !Array.isArray(row.service_tiers)) continue;
		const entries = row.service_tiers.map(record).filter(allowed);
		const eligible = tiers.filter((tier) => entries.some((e) => e.id === tier));
		if (eligible.length) menu.push({ model, tiers: eligible });
	}
	return menu;
}

export type Request = { model: { id: string; api: string; provider: string; baseUrl: string }; payload: unknown };
export function isCodex(model: Request["model"]) {
	return model.api === "openai-codex-responses" && model.baseUrl === backend;
}
// Durable passes the original model (provider = thing ID), even when pi-ai
// dispatches through the built-in provider. Preserve unrelated payload fields.
export function route({ model, payload }: Request, provider: string, choice: Choice) {
	const body = record(payload);
	if (
		model.provider !== provider ||
		!isCodex(model) ||
		model.id !== choice.model ||
		body.model !== choice.model ||
		Object.hasOwn(body, "service_tier") ||
		!tiers.includes(choice.tier)
	)
		return undefined;
	return { payload: { service_tier: choice.tier, ...body } };
}
