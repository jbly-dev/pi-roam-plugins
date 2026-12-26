import assert from "node:assert/strict";
import { it } from "node:test";
import { backend, Failure, login, offers, type Request, readCodex, route, usage } from "../codex.ts";
import { Meter } from "../meter.ts";
import { freshFor, multiplier } from "../own.ts";
import { watchUsage } from "../refresh.ts";
import { managed } from "../server.ts";

const slug = "gpt-6.2-sol";
const fast = { model: slug, tier: "priority" } as const;
const ultra = { model: slug, tier: "ultrafast" } as const;
const request = (id: string): Request => ({
	model: { id: slug, provider: id, baseUrl: backend, api: "openai-codex-responses" },
	payload: { model: slug, store: false, reasoning: { effort: "high" } },
});
function token(account: string, sub = "person", exp = Math.floor(Date.now() / 1000) + 3600) {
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

const saved = (id: string, tier: "priority" | "ultrafast" = "priority") => ({
	id,
	key: login(token(id)).key,
	model: slug,
	tier,
});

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
it("pauses saved speeds on account-wide limits even when windows have room, then resumes", async (t) => {
	const meter = new Meter();
	const a = source("a");
	const defaults = () => [saved("a", "ultrafast")];
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const data = limits(10);
	const account = { ...data, rate_limit: { ...data.rate_limit, allowed: true, limit_reached: false } };
	let response: unknown = account;
	t.mock.method(globalThis, "fetch", async (url: string) =>
		Response.json(url.endsWith("usage") ? response : catalog("ultrafast")),
	);
	for (const restriction of [
		{ spend_control: { reached: true } },
		{ rate_limit_reached_type: { type: "workspace_member_usage_limit_reached" } },
		{ rate_limit_reached_type: { type: "workspace_owner_credits_depleted" } },
	]) {
		response = { ...account, ...restriction };
		now += 120000;
		assert.equal(await meter.request(request("a"), a, defaults), undefined);
		assert.equal(meter.eligible("a", saved("a").key, ultra), false);
	}
	assert.equal(usage({ spend_control: { reached: true } }).blocked, true);
	response = { ...account, spend_control: { reached: false }, rate_limit_reached_type: null };
	now += 120000;
	assert.equal((await meter.request(request("a"), a, defaults))?.payload.service_tier, "ultrafast");
});
it("rejects invalid/expired auth and unverified account claims", () => {
	for (const val of [undefined, "sk-api", token("bad\nvalue"), token("a", ""), token("a", "s", 0), "a.b.c"])
		assert.throws(() => login(val), Failure);
});
it("separates prices from account eligibility and ignores aliases, hidden and restricted tiers", () => {
	const astra = "gpt-6.3-astra";
	const models = [
		{ slug: astra, service_tiers: [{ id: "ultrafast" }, { id: "priority", available_in_plans: ["enterprise"] }] },
		{
			slug,
			service_tiers: [{ id: "fast" }, { id: "ultrafast", available: false }],
			additional_speed_tiers: ["fast", "ultrafast"],
		},
		{ slug: "hidden", visibility: "hide", service_tiers: [{ id: "priority" }] },
		{ slug: "restricted", available_in_plans: ["plus"], service_tiers: [{ id: "priority" }] },
		{ slug: "new", service_tiers: [{ id: "priority" }, { id: "turbo" }] },
	];
	assert.equal(multiplier(astra, "ultrafast"), undefined);
	assert.deepEqual(offers({ models }, [astra, slug, "hidden", "restricted", "new", "absent"], limits(10)), [
		{ model: astra, tiers: ["ultrafast"] },
		{ model: slug, tiers: [] },
		{ model: "hidden", tiers: [], reason: "restricted" },
		{ model: "restricted", tiers: [], reason: "restricted" },
		{ model: "new", tiers: ["priority"] },
		{ model: "absent", tiers: [], reason: "missing" },
	]);
	assert.deepEqual(offers({ models }, [], limits(10)), []);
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
	const normal = t.mock.fn(source("a").auth);
	assert.equal(await meter.request(request("a"), { ...source("a"), auth: normal }, () => []), undefined);
	assert.equal(normal.mock.callCount(), 0);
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
	const defaults = () => [saved("a"), saved("b", "ultrafast")];
	assert.equal(meter.eligible("a", saved("a").key, ultra, a.checked), false);
	assert.ok(meter.eligible("b", saved("b").key, ultra, b.checked));
	assert.equal((await meter.request(request("a"), source("a"), defaults))?.payload.service_tier, "priority");
	assert.equal((await meter.request(request("b"), source("b"), defaults))?.payload.service_tier, "ultrafast");
	assert.equal(await meter.request(request("a"), source("a", "other person"), defaults), undefined);
	assert.equal(await meter.request(request("a"), source("b"), defaults), undefined);
	assert.equal(await meter.request(request("a"), { ...source("a"), models: async () => [] }, defaults), undefined);
	let current = defaults();
	const reset = async () => {
		current = [];
		return [slug];
	};
	assert.equal(await meter.request(request("a"), { ...source("a"), models: reset }, () => current), undefined);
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
	assert.ok(meter.eligible("a", saved("a").key, fast, first.checked));
	now += 20000;
	status = 429;
	const stale = await meter.refresh("a", a);
	assert.equal(stale.checked, first.checked);
	assert.equal(stale.problem, "limited");
	assert.equal(stale.retryAt, now + 90000);
	assert.equal(stale.usage?.windows[0].used, 80);
	assert.equal(meter.eligible("a", saved("a").key, fast, stale.checked), false);
	assert.equal(await meter.request(request("a"), a, () => [saved("a")]), undefined);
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
it("without a pane: revalidates after 30 minutes, stops on withdrawal and never reuses a replaced login", async (t) => {
	const meter = new Meter();
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const read = t.mock.method(globalThis, "fetch", async (url: string) =>
		Response.json(url.endsWith("usage") ? limits(8) : catalog("priority")),
	);
	const a = source("a");
	const first = await meter.refresh("a", a);
	assert.ok(meter.eligible("a", saved("a").key, fast, first.checked));
	now += freshFor;
	assert.equal(meter.eligible("a", saved("a").key, fast, first.checked), false);
	now += 1800000;
	assert.equal((await meter.request(request("a"), a, () => [saved("a")]))?.payload.service_tier, "priority");
	assert.equal(read.mock.callCount(), 4);
	now += 120000;
	read.mock.mockImplementation(async (url: string) =>
		Response.json(url.endsWith("usage") ? limits(10) : catalog("ultrafast")),
	);
	assert.equal(await meter.request(request("a"), a, () => [saved("a")]), undefined);
	read.mock.mockImplementation(async () => {
		throw new Error("secret");
	});
	const second = await meter.refresh("a", source("b"));
	assert.equal(second.problem, "offline");
	assert.equal(second.usage, undefined);
	await assert.rejects(readCodex(await a.auth(), "usage"), { message: "offline" });
});
it("rejects cross-login in-flight reads, account mismatches and auth changes mid-refresh", async (t) => {
	const meter = new Meter();
	const read = t.mock.method(globalThis, "fetch", async (url: string) =>
		Response.json(url.endsWith("usage") ? limits(10) : catalog("priority")),
	);
	const [one, two] = await Promise.all([meter.refresh("id", source("a")), meter.refresh("id", source("b"))]);
	assert.ok(one.usage);
	assert.equal(two.usage, undefined);
	assert.equal(two.problem, "auth");
	let calls = 0;
	const switched = await meter.refresh("other", {
		...source("a"),
		auth: async () => login(token(++calls === 1 ? "a" : "b")),
	});
	assert.equal(switched.problem, "auth");
	assert.equal(switched.usage, undefined);
	read.mock.mockImplementation(async () => Response.json({ ...limits(50), account_id: "b" }));
	assert.equal((await meter.refresh("third", source("a"))).problem, "denied");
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

it("shares a visible clock but respects each login's retry date and stops on unmount", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const page = Object.assign(new EventTarget(), { hidden: false });
	const calls: string[] = [];
	const clock = t.mock.fn();
	const stop = watchUsage(
		["a", "b"],
		async (id) => {
			calls.push(id);
			return id === "a" ? 181000 : 0;
		},
		clock,
		page,
	);
	await Promise.resolve();
	t.mock.timers.tick(120000);
	assert.deepEqual(calls, ["a", "b", "b"]);
	await Promise.resolve();
	t.mock.timers.tick(60000);
	await Promise.resolve();
	assert.deepEqual(calls, ["a", "b", "b", "a"]);
	page.hidden = true;
	page.dispatchEvent(new Event("visibilitychange"));
	const ticks = clock.mock.callCount();
	t.mock.timers.tick(360000);
	assert.equal(clock.mock.callCount(), ticks);
	page.hidden = false;
	page.dispatchEvent(new Event("visibilitychange"));
	await Promise.resolve();
	stop();
	t.mock.timers.tick(300000);
	page.dispatchEvent(new Event("visibilitychange"));
	assert.deepEqual(calls, ["a", "b", "b", "a", "a", "b"]);
});
