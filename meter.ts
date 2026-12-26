import { Failure, type Login, readCodex, usage } from "./codex.ts";
import type { Account, Report } from "./own.ts";
import { type Choice, freshFor, offers, type Request, route, supports } from "./speed.ts";

const duration = 30 * 60000;
export type Source = { auth: () => Promise<Login>; models: () => Promise<string[]> };
type Entry = {
	key: string;
	report: Report;
	active?: { choice: Choice; expires: number; last?: number };
	paused?: boolean;
};
const failure = (error: unknown) => (error instanceof Failure ? error : new Failure("unavailable"));
const empty = (): Report => ({ checked: 0, retryAt: 0, offers: [] });

// One instance per session worker. Never cache a bearer or raw response.
export class Meter {
	readonly entries = new Map<string, Entry>();
	readonly pending = new Map<string, Promise<Report>>();
	readonly listeners = new Set<() => void>();
	notify() {
		for (const f of this.listeners) f();
	}
	keep(ids: Set<string>) {
		for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id);
		this.notify();
	}
	describe(id: string, name: string): Account {
		const entry = this.entries.get(id);
		const active = entry?.active && entry.active.expires > Date.now() ? entry.active : undefined;
		return { id, name, ...(active ?? {}), ...(entry?.paused ? { paused: true } : {}) };
	}
	async refresh(id: string, source: Source, signal?: AbortSignal): Promise<Report> {
		const busy = this.pending.get(id);
		if (busy) return busy;
		const task = this.load(id, source, signal);
		this.pending.set(id, task);
		try {
			return await task;
		} finally {
			this.pending.delete(id);
			this.notify();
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
			const data = usage(await readCodex(auth, "usage", signal));
			const report: Report = { checked: Date.now(), retryAt: Date.now() + 15000, usage: data, offers: [] };
			try {
				const models = await source.models();
				report.offers = offers(await readCodex(auth, "catalog", signal), models);
			} catch (error) {
				const reason = failure(error);
				if (reason.problem === "auth" || reason.problem === "denied") throw reason;
				report.catalogProblem = reason.problem;
				report.retryAt = Math.max(report.retryAt, Date.now() + reason.retry);
			}
			if ((await source.auth()).key !== key) throw new Failure("auth");
			const active = this.entries.get(id)?.active;
			const valid = active && active.expires > Date.now() && supports(report.offers, active.choice) && !data.blocked;
			this.entries.set(id, { key, report, ...(valid ? { active } : active ? { paused: true } : {}) });
			return report;
		} catch (error) {
			const reason = failure(error);
			const prior = this.entries.get(id);
			// Do not return old windows if a provider was signed in again during the failed request.
			const stale =
				prior?.key === key &&
				key !== "" &&
				!["auth", "denied"].includes(reason.problem) &&
				(await source.auth().catch(() => null))?.key === key
					? prior.report
					: undefined;
			const report: Report = {
				...(stale ?? empty()),
				offers: [],
				problem: reason.problem,
				retryAt: Date.now() + Math.max(15000, reason.retry),
			};
			this.entries.set(id, { key, report, paused: !!prior?.active });
			return report;
		}
	}
	choose(id: string, checked: number, choice: Choice | null) {
		const row = this.entries.get(id);
		if (!row) return false;
		const { report } = row;
		if (
			choice &&
			(report.checked !== checked ||
				report.checked + freshFor <= Date.now() ||
				report.usage?.blocked ||
				!supports(report.offers, choice))
		)
			return false;
		row.active = choice ? { choice, expires: Date.now() + duration } : undefined;
		row.paused = false;
		this.notify();
		return true;
	}
	async request(request: Request, auth: () => Promise<Login>) {
		const id = request.model.provider;
		const row = this.entries.get(id);
		const active = row?.active;
		if (!row || !active || active.expires <= Date.now() || active.choice.model !== request.model.id) return undefined;
		const replacement = route(request, id, active.choice);
		const key = replacement
			? await auth().then(
					(a) => a.key,
					() => null,
				)
			: null;
		if (this.entries.get(id) !== row || row.active !== active) return undefined;
		if (!replacement || key !== row.key || active.expires <= Date.now()) {
			this.entries.set(id, { key: "", report: empty(), paused: true });
			this.notify();
			return undefined;
		}
		active.last = Date.now();
		this.notify();
		return replacement;
	}
}
