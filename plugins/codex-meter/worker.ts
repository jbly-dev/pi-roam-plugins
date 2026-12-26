import { type Context, contribute, defineFacet, forbidden, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { type InterfaceHeld, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { backend, Failure, kind, login } from "./codex.ts";
import { type Entry, Meter, signedOut } from "./meter.ts";
import { Access, Dashboard, Routing } from "./own.ts";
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
				const ref = provider(id);
				if (ref.info.value.catalog.kind !== "listed") throw new Failure("unavailable");
				const models = await until(ref.models, () => true, withAbortSignal(AbortSignal.timeout(5000), ctx));
				if (ref !== provider(id) || ref.info.value.catalog.kind !== "listed") throw new Failure("unavailable");
				return models.rows.map((row) => row.model);
			},
		};
	}
	contribute(host, meterPlugin.id("routing"), (self) => {
		const rules = self.get(Routing, {});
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
			const logins = object.writable(new Map<string, Entry>());
			function show(id: string, entry: Entry) {
				if (logins.value.get(id) === entry) return;
				// A rejected login may have a cooldown in the meter, not a verified identity here.
				const { problem } = entry.report;
				const reading = problem === "auth" || problem === "denied" ? { ...entry, key: undefined } : entry;
				logins.set(new Map(logins.value).set(id, reading));
			}
			// Follow checks made by generation or other viewers, but never start
			// showing a new identity until this dashboard verifies it itself.
			object.open(
				async () =>
					meter.listen((id, entry) => {
						const prior = logins.value.get(id);
						if (prior?.key) show(id, prior.key === entry.key ? entry : signedOut());
					}),
				(stop) => stop(),
			);
			object.on(access.providers, ({ value }) => {
				const keys = new Map(logins.value);
				for (const id of keys.keys()) if (!value.some((row) => row.id === id)) keys.delete(id);
				if (keys.size !== logins.value.size) logins.set(keys);
			});
			function check(id: string) {
				if (access.state.value.kind !== "live" || !access.providers.value.some((row) => row.id === id))
					throw forbidden("Provider management required");
			}
			return {
				accounts: () =>
					object.derive(
						[access.providers, access.owner, access.defaults, settings, logins, access.state],
						([rows, owner, defaults, state, readings, link]) => {
							if (link.kind !== "live") return [];
							const current = state?.known ? state.model : null;
							return rows.map(({ id, name }) => {
								const reading = readings.get(id);
								const choices = defaults
									.filter((row) => row.id === id && row.key === reading?.key)
									.map(({ model, tier }) => ({ model, tier }));
								return {
									id,
									name,
									owner,
									choices,
									...(reading ? { report: reading.report } : {}),
									...(current?.provider === id ? { current: current.model } : {}),
								};
							});
						},
					),
				refresh: async ({ id }, ctx) => {
					check(id);
					const entry = await meter.refresh(id, source(id, ctx), ctx.abortSignal);
					check(id);
					show(id, entry === meter.entries.get(id) ? entry : signedOut());
					return null;
				},
				choose: async ({ id, checked, model, tier }, ctx) => {
					check(id);
					if (!access.owner.value) throw forbidden("Pi owner required");
					const { key } = await meter.authorize(id, source(id, ctx));
					check(id);
					const verified = logins.value.get(id);
					if (verified?.key !== key || verified.report.checked !== checked) return false;
					if (tier && !meter.eligible(id, key, { model, tier }, checked)) return false;
					await access.save({ id, key, model, tier }, ctx);
					return true;
				},
			};
		},
		{ admit: admitBySessionAccess(Dashboard) },
	);
});
