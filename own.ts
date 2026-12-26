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
import { tiers } from "./speed.ts";

export const kind = "pi.providers.openai-codex";
const Provider = obj({ id: str(), name: str() });
// Only the matching worker may ask which accounts the caller manages.
export const Access = meterPlugin.remote("access", {
	version: 1,
	params: { person: PersonId, session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { providers: arr(Provider) },
});
const Tier = oneOf(...tiers);
const Choice = obj({ model: str(), tier: Tier });
const Problem = oneOf("auth", "denied", "limited", "offline", "invalid", "unavailable");
const Window = obj({ group: str(), used: num(), seconds: opt(int()), reset: opt(int()) });
const Report = obj({
	checked: int(),
	retryAt: int(),
	problem: opt(Problem),
	catalogProblem: opt(Problem),
	usage: opt(obj({ windows: arr(Window), plan: str(), blocked: bool() })),
	offers: arr(obj({ model: str(), tiers: arr(Tier) })),
});
export type Report = Static<typeof Report>;
const Account = obj({
	id: str(),
	name: str(),
	current: opt(str()),
	choice: opt(Choice),
	expires: opt(int()),
	last: opt(int()),
	paused: opt(bool()),
});
export type Account = Static<typeof Account>;
export const Dashboard = meterPlugin.remote("dashboard", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { accounts: arr(Account) },
	methods: {
		refresh: method(obj({ id: str() }), Report),
		choose: method(obj({ id: str(), checked: int(), choice: union([Choice, nul()]) }), bool()),
	},
	ticks: { configure: { gives: ["accounts", "choose", "refresh"] } },
});
