import { Failure, type Login, offers, type Request, readCodex, route, supports, usage } from "./codex.ts";
import { type Choice, freshFor, type Report, type Saved } from "./own.ts";

export type Source = { auth: () => Promise<Login>; models: () => Promise<string[]> };
type Entry = {
	key: string;
	report: Report;
};
const failure = (error: unknown) => (error instanceof Failure ? error : new Failure("unavailable"));
const empty = (): Report => ({ checked: 0, retryAt: 0, offers: [] });

// One instance per session worker. Never cache a bearer or raw response.
export class Meter {
	readonly entries = new Map<string, Entry>();
	readonly pending = new Map<string, Promise<Report>>();
	keep(ids: Set<string>) {
		for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id);
	}
	async refresh(id: string, source: Source, signal?: AbortSignal): Promise<Report> {
		const busy = this.pending.get(id);
		if (busy) {
			const report = await busy;
			const current = (await source.auth().catch(() => null))?.key;
			const entry = this.entries.get(id);
			return current && entry?.key === current && entry.report === report ? report : { ...empty(), problem: "auth" };
		}
		const task = this.load(id, source, signal);
		this.pending.set(id, task);
		try {
			return await task;
		} finally {
			this.pending.delete(id);
		}
	}
	private async load(id: string, source: Source, signal?: AbortSignal): Promise<Report> {
		let key = "";
		try {
			const auth = await source.auth();
			key = auth.key;
			const prior = this.entries.get(id);
			if (prior?.key !== key) this.entries.delete(id);
			else if (prior.report.retryAt > Date.now()) return prior.report;
			const raw = await readCodex(auth, "usage", signal);
			const data = usage(raw);
			const report: Report = { checked: Date.now(), retryAt: Date.now() + 15000, usage: data, offers: [] };
			try {
				const models = await source.models();
				report.offers = offers(await readCodex(auth, "catalog", signal), models, raw);
			} catch (error) {
				const reason = failure(error);
				if (reason.problem === "auth" || reason.problem === "denied") throw reason;
				report.catalogProblem = reason.problem;
				report.retryAt = Math.max(report.retryAt, Date.now() + reason.retry);
			}
			if ((await source.auth()).key !== key) throw new Failure("auth");
			this.entries.set(id, { key, report });
			return report;
		} catch (error) {
			const reason = failure(error);
			const prior = this.entries.get(id);
			// Do not return old windows if a provider was signed in again during the failed request.
			const same =
				key &&
				reason.problem !== "auth" &&
				reason.problem !== "denied" &&
				(await source.auth().catch(() => null))?.key === key;
			const stale = same && prior?.key === key ? prior.report : undefined;
			const report: Report = {
				...(stale ?? empty()),
				offers: [],
				problem: reason.problem,
				retryAt: Date.now() + Math.max(15000, reason.retry),
			};
			this.entries.set(id, { key: same ? key : "", report });
			return report;
		}
	}
	eligible(id: string, key: string, choice: Choice, checked?: number) {
		const row = this.entries.get(id);
		if (!row || row.key !== key) return false;
		const report = row.report;
		return (
			(checked === undefined || checked === report.checked) &&
			report.checked + freshFor > Date.now() &&
			!report.problem &&
			!report.catalogProblem &&
			!!report.usage &&
			!report.usage.blocked &&
			supports(report.offers, choice)
		);
	}
	// No pane needed. Look up the live default again after async work so a
	// reset or permission change racing a refresh wins over the old choice.
	async request(request: Request, source: Source, defaults: () => readonly Saved[], signal?: AbortSignal) {
		const { provider: id, id: model } = request.model;
		const matches = (row: Saved) => row.id === id && row.model === model;
		try {
			if (!defaults().some(matches)) return;
			const { key } = await source.auth();
			const choice = defaults().find((row) => matches(row) && row.key === key);
			if (!choice) return;
			const replacement = route(request, id, choice);
			if (!replacement) return;
			const entry = this.entries.get(id);
			if (entry?.key !== key || entry.report.checked + 120000 <= Date.now() || this.pending.has(id))
				await this.refresh(id, source, signal);
			if (!this.eligible(id, key, choice) || !(await source.models()).includes(model)) return;
			if ((await source.auth()).key !== key || signal?.aborted || !this.eligible(id, key, choice)) return;
			if (defaults().some((row) => matches(row) && row.key === key && row.tier === choice.tier)) return replacement;
		} catch {
			// Missing access, sign-out or unavailable state always leaves Normal untouched.
			return;
		}
	}
}
