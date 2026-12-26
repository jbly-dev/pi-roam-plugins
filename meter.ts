import { Failure, type Login, offers, type Request, readCodex, route, usage } from "./codex.ts";
import { type Choice, offered, paused, type Report, refreshEvery, type Saved } from "./own.ts";

export type Source = { auth: () => Promise<Login>; models: () => Promise<string[]> };
export type Entry = { key?: string; report: Report; retryAt: number };
const failure = (error: unknown) => (error instanceof Failure ? error : new Failure("unavailable"));
export const signedOut = (): Entry => ({ report: { checked: 0, offers: [], problem: "auth" }, retryAt: 0 });

// One instance per session worker. Never cache a bearer or raw response.
export class Meter {
	private readonly read: typeof readCodex;
	constructor(read = readCodex) {
		this.read = read;
	}
	readonly entries = new Map<string, Entry>();
	private readonly listeners = new Set<(id: string, entry: Entry) => void>();
	listen(update: (id: string, entry: Entry) => void) {
		this.listeners.add(update);
		return () => {
			this.listeners.delete(update);
		};
	}
	private publish(id: string, entry: Entry) {
		if (this.entries.get(id) === entry) return;
		this.entries.set(id, entry);
		for (const update of this.listeners) update(id, entry);
	}
	// An observed replacement or loss invalidates the old report even when
	// there is no saved choice for the new login and no refresh follows.
	async authorize(id: string, source: Source) {
		const prior = this.entries.get(id);
		const auth = await source.auth().catch(() => null);
		if (prior?.key && prior.key !== auth?.key && this.entries.get(id) === prior) this.publish(id, signedOut());
		if (!auth) throw new Failure("auth");
		return auth;
	}
	private readonly pending = new Map<string, Promise<Entry>>();
	keep(ids: Set<string>) {
		for (const id of this.entries.keys())
			if (!ids.has(id)) {
				this.publish(id, signedOut());
				this.entries.delete(id);
			}
		for (const id of this.pending.keys()) if (!ids.has(id)) this.pending.delete(id);
	}
	async refresh(id: string, source: Source, signal?: AbortSignal): Promise<Entry> {
		const busy = this.pending.get(id);
		if (busy) {
			const entry = await busy;
			if (this.entries.get(id) !== entry) return signedOut();
			const current = (await this.authorize(id, source).catch(() => null))?.key;
			return current && entry.key === current && this.entries.get(id) === entry ? entry : signedOut();
		}
		const task = this.load(id, source, signal).catch(signedOut);
		this.pending.set(id, task);
		const entry = await task;
		// Use was revoked while reading. Don't repopulate the cache or displace a newer check.
		if (this.pending.get(id) !== task) return signedOut();
		this.pending.delete(id);
		this.publish(id, entry);
		return entry;
	}
	private async load(id: string, source: Source, signal?: AbortSignal): Promise<Entry> {
		const auth = await this.authorize(id, source);
		const { key } = auth;
		const prior = this.entries.get(id);
		if (prior?.key === key && prior.retryAt > Date.now()) return prior;
		let report: Report = { checked: 0, offers: [] };
		let retry = 0;
		try {
			const raw = await this.read(auth, "usage", signal);
			const checked = Date.now();
			report = { checked, usage: usage(raw, checked), offers: [] };
			const models = await source.models();
			report.offers = offers(await this.read(auth, "catalog", signal), models, raw);
		} catch (error) {
			const reason = failure(error);
			retry = reason.retry;
			if (reason.problem === "auth" || reason.problem === "denied") {
				report = { checked: 0, offers: [], problem: reason.problem };
			} else if (report.usage) {
				report.catalogProblem = reason.problem;
			} else {
				report.problem = reason.problem;
				if (prior?.key === key && prior.report.usage) {
					report.checked = prior.report.checked;
					report.usage = prior.report.usage;
				}
			}
		}
		// Only refresh may publish this result, after checking the task is still current.
		if ((await source.auth()).key !== key) return signedOut();
		return { key, report, retryAt: Date.now() + Math.max(15000, retry) };
	}
	eligible(id: string, key: string, choice: Choice, checked?: number) {
		const row = this.entries.get(id);
		if (row?.key !== key || this.pending.has(id)) return false;
		const { report } = row;
		return (
			(checked === undefined || checked === report.checked) &&
			!paused(report, Date.now()) &&
			offered(report.offers, choice.model).includes(choice.tier)
		);
	}
	// No pane needed. Look up the live default again after async work so a
	// reset or permission change racing a refresh wins over the old choice.
	async request(request: Request, source: Source, defaults: () => readonly Saved[], signal?: AbortSignal) {
		const { provider: id, id: model } = request.model;
		const matches = (row: Saved) => row.id === id && row.model === model;
		try {
			if (!defaults().some(matches)) return;
			const { key } = await this.authorize(id, source);
			const choice = defaults().find((row) => matches(row) && row.key === key);
			if (!choice) return;
			const replacement = route(request, id, choice);
			if (!replacement) return;
			const entry = this.entries.get(id);
			if (
				entry?.key !== key ||
				entry.report.checked + refreshEvery <= Date.now() ||
				entry.report.problem ||
				entry.report.catalogProblem ||
				this.pending.has(id)
			) {
				if ((await this.refresh(id, source, signal)).key !== key) return;
			}
			if (!this.eligible(id, key, choice) || !(await source.models()).includes(model)) return;
			if ((await this.authorize(id, source)).key !== key || signal?.aborted || !this.eligible(id, key, choice))
				return;
			if (defaults().some((row) => matches(row) && row.key === key && row.tier === choice.tier)) return replacement;
		} catch {
			// Missing access, sign-out or unavailable state always leaves Normal untouched.
			return;
		}
	}
}
