import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { meterPlugin } from "./plugin.ts";

const Provider = obj({ id: str(), name: str() });
export const tiers = ["priority", "ultrafast"] as const;
const Tier = oneOf(...tiers);
export type Tier = Static<typeof Tier>;
const Choice = obj({ model: str(), tier: Tier });
export type Choice = Static<typeof Choice>;
const key = { id: str(), key: str(), model: str() };
export const Saved = obj({ ...key, tier: Tier });
export type Saved = Static<typeof Saved>;
export const Change = obj({ ...key, tier: union([Tier, nul()]) });
// Server → session worker only. Generation gets no write method or person identity.
export const Routing = meterPlugin.remote("routing-defaults", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { defaults: arr(Saved) },
});
export const Access = meterPlugin.remote("access", {
	version: 2,
	params: { person: PersonId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { providers: arr(Provider), owner: bool(), defaults: arr(Saved) },
	methods: { save: method(Change) },
});
const Problem = oneOf("auth", "denied", "limited", "offline", "invalid", "unavailable");
export type Problem = Static<typeof Problem>;
const Window = obj({ group: str(), used: num(), seconds: opt(int()), reset: opt(int()) });
const Usage = obj({ windows: arr(Window), plan: str(), blocked: bool() });
export type Usage = Static<typeof Usage>;
const Report = obj({
	checked: int(),
	problem: opt(Problem),
	catalogProblem: opt(Problem),
	usage: opt(Usage),
	offers: arr(obj({ model: str(), tiers: arr(Tier) })),
});
export type Report = Static<typeof Report>;
const Account = obj({
	id: str(),
	name: str(),
	current: opt(str()),
	owner: bool(),
	choices: arr(Choice),
	report: opt(Report),
});
export type Account = Static<typeof Account>;
export const Dashboard = meterPlugin.remote("dashboard", {
	version: 3,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { accounts: arr(Account) },
	methods: {
		refresh: method(obj({ id: str() })),
		choose: method(obj({ id: str(), checked: int(), model: str(), tier: union([Tier, nul()]) }), bool()),
	},
	ticks: { configure: { gives: ["accounts", "choose", "refresh"] } },
});

export const refreshEvery = 120000;
export const freshFor = 300000;
export function stale(report: Report, now: number) {
	return !!report.problem || report.checked + freshFor <= now;
}
export function paused(report: Report, now: number) {
	return stale(report, now) || !!report.catalogProblem || !report.usage || report.usage.blocked;
}
export function offered(offers: Report["offers"], model: string) {
	return offers.find((o) => o.model === model)?.tiers ?? [];
}

// Included usage relative to Normal, not a speed estimate.
const prices = new Map<string, Partial<Record<Tier, number>>>([
	["gpt-6.3-astra", { priority: 2 }],
	["gpt-6.2-astra", { priority: 2, ultrafast: 6 }],
	["gpt-6.2-sol", { priority: 2, ultrafast: 6 }],
	["gpt-6.1-sol", { priority: 2.5, ultrafast: 8 }],
	["gpt-6.1-terra", { priority: 2.5 }],
	["gpt-6-astra", { priority: 2.5, ultrafast: 8 }],
	["gpt-6-sol", { priority: 2.5 }],
	["gpt-6-luna", { priority: 2.5 }],
]);
export const multiplier = (model: string, tier: Tier) => prices.get(model)?.[tier];
