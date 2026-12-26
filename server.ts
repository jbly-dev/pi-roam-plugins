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
	query,
	str,
} from "@earendil-works/pi-roam/v1";
import { givesTo, OwnerAccess } from "@earendil-works/pi-roam/v1/server";
import { Access, Change, kind, Saved, type Tier } from "./own.ts";
import { meterPlugin } from "./plugin.ts";

const Rows = meterPlugin.table("defaults", {
	version: 1,
	columns: { id: str(), key: str(), model: str(), tier: str<Tier>() },
	key: ["id", "key", "model"],
});
const Store = meterPlugin.local("store", {
	version: 1,
	params: {},
	members: { defaults: arr(Saved), save: method(obj({ person: PersonId, change: Change })) },
});
type Grants = Record<string, { kind: string; name: string; ticks: string[] }>;
export function managed(person: Grants, agent: Grants) {
	return Object.entries(person).flatMap(([id, row]) =>
		row.kind === kind && row.ticks.includes("manage") && agent[id]?.kind === kind && agent[id]?.ticks.includes("use")
			? [{ id, name: row.name }]
			: [],
	);
}
export default defineFacet((host) => {
	host.serve(Store, (_params, self) => {
		const rows = self.table(Rows);
		const defaults = self.query(rows, query(Rows), 10000);
		return {
			defaults,
			save: async ({ person, change }, ctx) => {
				const callerKey = callerKeyOf({ kind: "person", person });
				const owner = await ctx.get(OwnerAccess, { callerKey });
				return self.tx(async (tx) => {
					tx.check(() => {
						if (!owner.owner.value) throw forbidden("Pi owner required");
					});
					const { tier, ...key } = change;
					if (tier === null) tx.delete(rows, key);
					else {
						if (defaults.value.length >= 10000 && !(await tx.get(rows, key)))
							throw forbidden("Too many defaults");
						tx.put(rows, { ...key, tier });
					}
					return null;
				}, ctx);
			},
		};
	});
	host.serve(
		Access,
		({ person }, principal, _grant, self) => {
			if (principal.kind !== "worker") throw forbidden("Worker required");
			const session = principal.session;
			const store = self.get(Store, {});
			const agent = givesTo(self, session, { kind: "agent", session });
			const caller = person ? { kind: "person" as const, person } : null;
			const owner = caller ? self.get(OwnerAccess, { callerKey: callerKeyOf(caller) }).owner : constant(false);
			const providers = caller
				? self.derive([givesTo(self, session, caller), agent], ([a, b]) => managed(a, b))
				: constant([]);
			return {
				providers,
				owner,
				defaults: self.derive([store.defaults, agent, providers], ([rows, grants, managed]) =>
					rows.filter(({ id }) =>
						caller
							? managed.some((row) => row.id === id)
							: grants[id]?.kind === kind && grants[id]?.ticks.includes("use"),
					),
				),
				save: (change, ctx) => {
					if (!person || !owner.value || !providers.value.some((p) => p.id === change.id))
						throw forbidden("Pi owner and login management required");
					return store.save({ person, change }, ctx);
				},
			};
		},
		{ admit: (_, p) => constant(p.kind === "worker" ? allow({}) : deny("Session worker required")) },
	);
});
