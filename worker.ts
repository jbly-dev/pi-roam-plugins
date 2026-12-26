import { type Context, defineFacet, forbidden, isChordError, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitBySessionAccess, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { type InterfaceHeld, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Failure, login } from "./codex.ts";
import { Meter } from "./meter.ts";
import { Access, Dashboard, kind } from "./own.ts";
import { backend } from "./speed.ts";

export default defineFacet((host, self) => {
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
	thingHarness(self, ModelProvider, (held) => {
		providers = held.filter((p) => p.kind === kind && p.granted.has("use"));
		meter.keep(new Set(providers.map((p) => p.thing)));
		return {
			hooks: [
				hook(GenerationTask, {
					beforeProviderRequest: (request, _api, ctx) =>
						meter.request(request, () => auth(request.model.provider, ctx)),
				}),
			],
		};
	});
	host.serve(
		Dashboard,
		({ session }, principal, _admitted, object) => {
			if (principal.kind !== "person") throw forbidden("Person required");
			const allowed = object.get(Access, { session, person: principal.person }).providers;
			const settings = object.registry(SessionSettings);
			const revision = object.writable(0);
			// A dashboard can be released before its asynchronous close runs.
			// A stale subscriber must not break construction of the generation part.
			const update = () => {
				try {
					revision.set(revision.value + 1);
				} catch (error) {
					if (!isChordError(error) || error.code !== "released") throw error;
					meter.listeners.delete(update);
				}
			};
			object.open(
				async () => {
					meter.listeners.add(update);
					return update;
				},
				async () => {
					meter.listeners.delete(update);
				},
			);
			function check(id: string) {
				if (!allowed.value.some((row) => row.id === id)) throw forbidden("Provider management required");
			}
			return {
				accounts: () =>
					object.derive([allowed, settings, revision], ([rows, state]) =>
						rows.map(({ id, name }) => {
							const current = state?.known ? state.model : null;
							return {
								...meter.describe(id, name),
								...(current?.provider === id ? { current: current.model } : {}),
							};
						}),
					),
				refresh: async ({ id }, ctx) => {
					check(id);
					const report = await meter.refresh(
						id,
						{
							auth: () => auth(id, ctx),
							models: async () => {
								const models = await until(
									provider(id).models,
									() => true,
									withAbortSignal(AbortSignal.timeout(5000), ctx),
								);
								return models.rows.map((row) => row.model);
							},
						},
						ctx.abortSignal,
					);
					check(id);
					return report;
				},
				choose: async ({ id, checked, choice }) => {
					check(id);
					return meter.choose(id, checked, choice);
				},
			};
		},
		{ admit: admitBySessionAccess(Dashboard) },
	);
});
