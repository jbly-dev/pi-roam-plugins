import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { givesTo } from "@earendil-works/pi-roam/v1/server";
import { Access, kind } from "./own.ts";

type Grants = Record<string, { kind: string; name: string; ticks: string[] }>;
export function managed(person: Grants, agent: Grants) {
	return Object.entries(person).flatMap(([id, row]) =>
		row.kind === kind && row.ticks.includes("manage") && agent[id]?.kind === kind && agent[id]?.ticks.includes("use")
			? [{ id, name: row.name }]
			: [],
	);
}
export default defineFacet((host) => {
	host.serve(
		Access,
		({ session, person }, _principal, _grant, self) => {
			const manager = givesTo(self, session, { kind: "person", person });
			const worker = givesTo(self, session, { kind: "agent", session });
			return { providers: self.derive([manager, worker], ([a, b]) => managed(a, b)) };
		},
		{
			admit: ({ session }, p) =>
				constant(p.kind === "worker" && p.session === session ? allow({}) : deny("Session worker required")),
		},
	);
});
