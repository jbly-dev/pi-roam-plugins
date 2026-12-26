import assert from "node:assert/strict";
import { it } from "node:test";
import { Failure, login, readCodex, usage } from "../codex.ts";
import { Meter } from "../meter.ts";
import { managed } from "../server.ts";
import { backend, freshFor, offers, type Request, route } from "../speed.ts";

const slug = "gpt-6.2-sol";
const fast = { model: slug, tier: "priority" } as const;
const ultra = { model: slug, tier: "ultrafast" } as const;
const request = (id: string): Request => ({
	model: { id: slug, provider: id, baseUrl: backend, api: "openai-codex-responses" },
	payload: { model: slug, store: false, reasoning: { effort: "high" } },
});
function token(account: string, sub = "person", exp = Date.now() / 1000 + 3600) {
	return `test.${Buffer.from(JSON.stringify({ exp, sub, "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url")}.fixture`;
}
const source = (id: string, sub?: string) => ({ auth: async () => login(token(id, sub)), models: async () => [slug] });
function limits(percent: number) {
	return {
		plan_type: "pro",
		email: "private",
		rate_limit: { primary_window: { used_percent: percent, limit_window_seconds: 18000, reset_after_seconds: 600 } },
	};
}
function catalog(...ids: string[]) {
	return { models: [{ slug, service_tiers: ids.map((id) => ({ id })) }] };
}

it("filters by exact built-in kind, person Manage and agent Use", () => {
	const p = { name: "work", kind: "pi.providers.openai-codex", ticks: ["manage"] };
	const other = { ...p, kind: "pi.providers.openai" };
	const a = { ...p, ticks: ["use"] };
	assert.deepEqual(
		managed(
			{ one: p, two: { ...p, ticks: ["read"] }, three: p, four: other },
			{ one: a, two: a, three: p, four: { ...other, ticks: ["use"] } },
		),
		[{ id: "one", name: "work" }],
	);
});
it("sanitizes windows, keeps real lengths, reset units and blocks; no fabricated windows", () => {
	const data = usage(
		{
			...limits(33),
			account_id: "private",
			code_review_rate_limit: { secondary_window: { used_percent: 0, reset_at: 123456 } },
			additional_rate_limits: [limits(99)],
			plan_type: "private",
		},
		1000,
	);
	assert.equal(data.windows.length, 3);
	assert.deepEqual(data.windows[0], { group: "Codex", seconds: 18000, used: 33, reset: 601000 });
	assert.equal(data.windows[1].reset, 123456000);
	assert.doesNotMatch(JSON.stringify(data), /private/);
	assert.deepEqual(usage({ rate_limit: { allowed: false } }).windows, []);
	assert.equal(usage({ rate_limit: { allowed: false } }).blocked, true);
	assert.throws(() => usage({ rate_limit: { primary_window: { used_percent: "wrong" } } }), Failure);
});
it("rejects invalid/expired auth and unverified account claims", () => {
	for (const val of [undefined, "sk-api", token("bad\nvalue"), token("a", "s", 0), "a.b.c"])
		assert.throws(() => login(val), Failure);
});
it("requires exact catalog tier IDs, documented pair and provider model", () => {
	assert.deepEqual(offers(catalog("fast", "turbo", "ultrafast"), [slug]), [{ model: slug, tiers: ["ultrafast"] }]);
	assert.deepEqual(offers(catalog("priority"), []), []);
	const models = [
		{ slug: "gpt-6.3-astra", service_tiers: [{ id: "ultrafast" }] },
		{ slug, additional_speed_tiers: ["fast"] },
	];
	assert.deepEqual(offers({ models }, [slug, "gpt-6.3-astra"]), []);
});
it("only edits the matching Codex payload and never overwrites a tier or changes effort", () => {
	const req = request("a");
	assert.deepEqual(route(req, "a", fast), { payload: { ...(req.payload as object), service_tier: "priority" } });
	assert.equal(route(req, "b", fast), undefined);
	for (const replace of [{ api: "openai-responses" }, { baseUrl: `${backend}.example` }, { id: "other" }])
		assert.equal(route({ ...req, model: { ...req.model, ...replace } }, "a", fast), undefined);
	for (const payload of [null, { model: "other" }, { model: slug, service_tier: "default" }])
		assert.equal(route({ ...req, payload }, "a", fast), undefined);
	assert.deepEqual(req, request("a"));
});
it("isolates two logins, caches no token, coalesces refresh and rechecks identity before acceleration", async (t) => {
	const meter = new Meter();
	const normal = () => {
		throw new Error("Normal must not request auth");
	};
	assert.equal(await meter.request(request("a"), normal), undefined);
	const read = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		const headers = new Headers(init.headers);
		const id = headers.get("ChatGPT-Account-Id");
		assert.ok(id === "a" || id === "b");
		assert.equal(login(headers.get("Authorization")?.slice(7)).account, id);
		assert.equal(init.redirect, "error");
		assert.equal(new URL(url).origin, "https://chatgpt.com");
		if (url.endsWith("/usage")) return Response.json(limits(id === "a" ? 42 : 73));
		return Response.json(id === "a" ? catalog("priority") : catalog("priority", "ultrafast"));
	});
	const [a, b] = await Promise.all([
		meter.refresh("a", source("a")),
		meter.refresh("b", source("b")),
		meter.refresh("a", source("a")),
	]);
	assert.equal(read.mock.callCount(), 4);
	assert.equal(a.usage?.windows[0].used, 42);
	assert.equal(b.usage?.windows[0].used, 73);
	assert.doesNotMatch(JSON.stringify([...meter.entries]), /fixture|private/);
	assert.equal(meter.choose("a", a.checked, ultra), false);
	assert.ok(meter.choose("a", a.checked, fast));
	assert.ok(meter.choose("b", b.checked, ultra));
	assert.equal((await meter.request(request("a"), source("a").auth))?.payload.service_tier, "priority");
	assert.equal((await meter.request(request("b"), source("b").auth))?.payload.service_tier, "ultrafast");
	assert.ok(meter.describe("a", "A").last);
	assert.equal(await meter.request(request("a"), source("a", "other person").auth), undefined);
	assert.equal(meter.describe("a", "A").choice, undefined);
	assert.deepEqual(meter.describe("b", "B").choice, ultra);
	assert.ok(meter.choose("b", 0, null));
	assert.equal(await meter.request(request("b"), normal), undefined);
});
it("honors Retry-After, drops speed, retains only same-login stale data and evicts on denied auth", async (t) => {
	const meter = new Meter();
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	let status = 200;
	const read = t.mock.method(globalThis, "fetch", async (url: string) =>
		status === 200
			? Response.json(url.endsWith("usage") ? limits(80) : catalog("priority"))
			: new Response("secret", { status, headers: { "retry-after": "90" } }),
	);
	const a = source("a");
	const first = await meter.refresh("a", a);
	assert.ok(meter.choose("a", first.checked, fast));
	now += 20000;
	status = 429;
	const stale = await meter.refresh("a", a);
	assert.equal(stale.checked, first.checked);
	assert.equal(stale.problem, "limited");
	assert.equal(stale.retryAt, now + 90000);
	assert.equal(stale.usage?.windows[0].used, 80);
	assert.equal(meter.choose("a", stale.checked, fast), false);
	assert.equal(await meter.request(request("a"), a.auth), undefined);
	now += 30000;
	status = 401;
	await meter.refresh("a", a);
	assert.equal(read.mock.callCount(), 3);
	now += 61000;
	const unauthorized = await meter.refresh("a", a);
	assert.equal(unauthorized.problem, "auth");
	assert.equal(unauthorized.usage, undefined);
	assert.doesNotMatch(JSON.stringify(unauthorized), /secret/);
});
it("never reuses stale reports for replacement logins or stale choices, expires active requests", async (t) => {
	const meter = new Meter();
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const read = t.mock.method(globalThis, "fetch", async (url: string) =>
		Response.json(url.endsWith("usage") ? limits(8) : catalog("priority")),
	);
	const a = source("a");
	const first = await meter.refresh("a", a);
	assert.ok(meter.choose("a", first.checked, fast));
	now += freshFor;
	assert.equal(meter.choose("a", first.checked, fast), false);
	now += 1800000;
	assert.equal(await meter.request(request("a"), a.auth), undefined);
	read.mock.mockImplementation(async () => {
		throw new Error("secret");
	});
	const second = await meter.refresh("a", source("b"));
	assert.equal(second.problem, "offline");
	assert.equal(second.usage, undefined);
	await assert.rejects(readCodex(await a.auth(), "usage"), { message: "offline" });
});
it("keeps usage on a catalog outage, with no speed offers", async (t) => {
	t.mock.method(globalThis, "fetch", async (url: string) =>
		url.endsWith("usage") ? Response.json(limits(12)) : new Response(null, { status: 503 }),
	);
	const r = await new Meter().refresh("a", source("a"));
	assert.equal(r.usage?.windows[0].used, 12);
	assert.equal(r.catalogProblem, "unavailable");
	assert.deepEqual(r.offers, []);
});
