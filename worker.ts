import {
	type Context,
	contribute,
	defineFacet,
	forbidden,
	type PersonId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { type InterfaceHeld, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { backend, Failure, login } from "./codex.ts";
import { Meter } from "./meter.ts";
import { Access, Dashboard, kind } from "./own.ts";
import { meterPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	const meter = new Meter();
	let providers: readonly InterfaceHeld<typeof ModelProvider>[] = [];
	function provider(id: string) {
		const value = providers.find((p) => p.thing === id);
		if (!value || value.ref.state.value.kind !== "live") throw new Failure("auth");
		return value.ref;
	}
	async function auth(id: string, context: Context) {
		const ref = provider(id);
		const info = ref.info.value;
		if (info.method !== "oauth" || info.status !== "signedIn" || !ref.authorize) throw new Failure("auth");
		const ctx = withAbortSignal(AbortSignal.timeout(6000), context);
		const { auth } = await ref.authorize({}, ctx).catch(() => {
			throw new Failure("auth");
		});
		if (ref !== provider(id) || (auth.baseUrl && auth.baseUrl !== backend)) throw new Failure("auth");
		return login(auth.apiKey);
	}
	function source(id: string, ctx: Context) {
		return {
			auth: () => auth(id, ctx),
			models: async () => {
				if (provider(id).info.value.catalog.kind !== "listed") throw new Failure("unavailable");
				const models = await until(
					provider(id).models,
					() => true,
					withAbortSignal(AbortSignal.timeout(5000), ctx),
				);
				return models.rows.map((row) => row.model);
			},
		};
	}
	contribute(host, meterPlugin.id("routing"), (self) => {
		const rules = self.get(Access, { person: "" as PersonId });
		const defaults = () => (rules.state.value.kind === "live" ? rules.defaults.value : []);
		thingHarness(self, ModelProvider, (held) => {
			providers = held.filter((p) => p.kind === kind && p.granted.has("use"));
			meter.keep(new Set(providers.map((p) => p.thing)));
			return {
				hooks: [
					hook(GenerationTask, {
						beforeProviderRequest: (request, _api, ctx) =>
							meter.request(request, source(request.model.provider, ctx), defaults, ctx.abortSignal),
					}),
				],
			};
		});
	});
	host.serve(
		Dashboard,
		(_params, principal, _admitted, object) => {
			if (principal.kind !== "person") throw forbidden("Person required");
			const access = object.get(Access, { person: principal.person });
			const settings = object.registry(SessionSettings);
			// Only show defaults for identities verified by this person's own dashboard.
			const logins = object.writable(new Map<string, string>());
			function check(id: string) {
				if (access.state.value.kind !== "live" || !access.providers.value.some((row) => row.id === id))
					throw forbidden("Provider management required");
			}
			return {
				accounts: () =>
					object.derive(
						[access.providers, access.owner, access.defaults, settings, logins],
						([rows, owner, defaults, state, keys]) =>
							rows.map(({ id, name }) => {
								const current = state?.known ? state.model : null;
								const key = keys.get(id);
								const choices = defaults
									.filter((row) => row.id === id && row.key === key)
									.map(({ model, tier }) => ({ model, tier }));
								return {
									id,
									name,
									owner,
									choices,
									...(current?.provider === id ? { current: current.model } : {}),
								};
							}),
					),
				refresh: async ({ id }, ctx) => {
					check(id);
					const report = await meter.refresh(id, source(id, ctx), ctx.abortSignal);
					check(id);
					const entry = meter.entries.get(id);
					const key = entry?.report === report ? entry.key : "";
					if (logins.value.get(id) !== key) logins.set(new Map(logins.value).set(id, key));
					return report;
				},
				choose: async ({ id, checked, model, tier }, ctx) => {
					check(id);
					if (!access.owner.value) throw forbidden("Pi owner required");
					const { key } = await auth(id, ctx);
					check(id);
					if (logins.value.get(id) !== key) return false;
					if (tier && !meter.eligible(id, key, { model, tier }, checked)) return false;
					await access.save({ id, key, model, tier }, ctx);
					return true;
				},
			};
		},
		{ admit: admitBySessionAccess(Dashboard) },
	);
});
