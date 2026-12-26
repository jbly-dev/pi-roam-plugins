import {
	allow,
	arr,
	callerKeyOf,
	constant,
	defineFacet,
	deny,
	forbidden,
	method,
	obj,
	PersonId,
	type PiRoamPrincipal,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { Gives, givesTo, OwnerAccess } from "@earendil-works/pi-roam/v1/server";
import { kind } from "./codex.ts";
import { Access, Change, Routing, Saved, type Tier } from "./own.ts";
import { meterPlugin } from "./plugin.ts";

const limit = 10000;
const Rows = meterPlugin.table("defaults", {
	version: 1,
	columns: { id: str(), key: str(), model: str(), tier: str<Tier>() },
	key: ["id", "key", "model"],
});
const Store = meterPlugin.local("store", {
	version: 2,
	params: {},
	members: { defaults: arr(Saved), save: method(obj({ person: PersonId, session: SessionId, change: Change })) },
});
type Grants = Record<string, { kind: string; name: string; ticks: string[] }>;
function granted(grants: Grants, id: string, tick: "manage" | "use") {
	const row = grants[id];
	return row?.kind === kind && row.ticks.includes(tick);
}
function canManage(person: Grants, agent: Grants, id: string) {
	return granted(person, id, "manage") && granted(agent, id, "use");
}
function workerOnly(_: unknown, principal: PiRoamPrincipal) {
	return constant(principal.kind === "worker" ? allow({}) : deny("Session worker required"));
}
export function managed(person: Grants, agent: Grants) {
	return Object.entries(person).flatMap(([id, row]) => (canManage(person, agent, id) ? [{ id, name: row.name }] : []));
}
export default defineFacet((host) => {
	host.serve(Store, (_params, self) => {
		const rows = self.table(Rows);
		const defaults = self.query(rows, query(Rows), limit);
		return {
			defaults,
			save: async ({ person, session, change }, ctx) => {
				const callerKey = callerKeyOf({ kind: "person", person });
				const [owner, caller, agent] = await Promise.all([
					ctx.get(OwnerAccess, { callerKey }),
					ctx.get(Gives, { workspace: session, callerKey }),
					ctx.get(Gives, { workspace: session, callerKey: callerKeyOf({ kind: "agent", session }) }),
				]);
				return self.tx(async (tx) => {
					tx.check(() => {
						if (!owner.owner.value || !canManage(caller.answers.value, agent.answers.value, change.id))
							throw forbidden("Pi owner and login management required");
					});
					const { tier, ...key } = change;
					if (tier === null) tx.delete(rows, key);
					else {
						if (defaults.value.length >= limit && !(await tx.get(rows, key)))
							throw forbidden("Too many defaults");
						tx.put(rows, { ...key, tier });
					}
					return null;
				}, ctx);
			},
		};
	});
	host.serve(
		Routing,
		(_, principal, _grant, self) => {
			if (principal.kind !== "worker") throw forbidden("Worker required");
			const { session } = principal;
			const agent = givesTo(self, session, { kind: "agent", session });
			return {
				defaults: self.derive([self.get(Store, {}).defaults, agent], ([rows, grants]) =>
					rows.filter(({ id }) => granted(grants, id, "use")),
				),
			};
		},
		{ admit: workerOnly },
	);
	host.serve(
		Access,
		({ person }, principal, _grant, self) => {
			if (principal.kind !== "worker") throw forbidden("Worker required");
			const { session } = principal;
			const store = self.get(Store, {});
			const caller = { kind: "person" as const, person };
			const agent = givesTo(self, session, { kind: "agent", session });
			const providers = self.derive([givesTo(self, session, caller), agent], ([a, b]) => managed(a, b));
			return {
				providers,
				owner: self.get(OwnerAccess, { callerKey: callerKeyOf(caller) }).owner,
				defaults: self.derive([store.defaults, providers], ([rows, allowed]) =>
					rows.filter(({ id }) => allowed.some((row) => row.id === id)),
				),
				save: (change, ctx) => store.save({ person, session, change }, ctx),
			};
		},
		{ admit: workerOnly },
	);
});
