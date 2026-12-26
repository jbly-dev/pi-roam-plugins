import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { type Access, KeyboardArrowDownIcon, Popover, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import {
	type Account,
	Dashboard,
	multiplier,
	offered,
	paused,
	type Report,
	stale,
	type Tier,
	tiers,
	type Usage,
} from "./own.ts";
import styles from "./panel.module.css";
import { meterPlugin } from "./plugin.ts";
import { watchUsage } from "./refresh.ts";

export default defineFacet((_host, self) => {
	composerPart(self, {
		slot: "footer",
		part: meterPlugin.id("meter"),
		component: ({ where }) => (where.session ? <Meter key={where.session} session={where.session} /> : null),
	});
});

type Api = Access<typeof Dashboard, "configure">;
function Meter({ session }: { session: SessionId }) {
	const hold = useHeld(Dashboard, { session }, ["accounts"]);
	if (hold.kind !== "ready" || !hold.held.can.configure) return null;
	const rows = hold.held.data.accounts;
	if (!rows.length) return null;
	return <Accounts key={JSON.stringify(rows.map((r) => r.id))} api={hold.held.can.configure} rows={rows} />;
}
function Accounts({ rows: accounts, api }: { rows: readonly Account[]; api: Api }) {
	const [now, setNow] = useState(Date.now);
	const { overlap } = useAction(api);
	// The worker reports Codex errors. If the call itself fails, don't leave
	// the last successful reading or its controls looking live.
	const [failed, setFailed] = useState<Record<string, boolean>>({});
	const rows = accounts.map(
		(row): Account =>
			failed[row.id] ? { ...row, choices: [], report: { checked: 0, offers: [], problem: "unavailable" } } : row,
	);
	const read = useEffectEvent(async (id: string) => {
		const result = await overlap((ctx) => api.refresh({ id }, ctx));
		const unavailable = result.kind === "failed";
		setFailed((prev) => (!!prev[id] === unavailable ? prev : { ...prev, [id]: unavailable }));
	});
	// Accounts is keyed by the exact login list; changing speeds must not restart polling.
	const [ids] = useState(() => rows.map((row) => row.id));
	useEffect(() => watchUsage(ids, (id) => read(id), setNow), [ids]);
	const current = rows.find((row) => row.current) ?? rows[0]!;
	return (
		<Popover.Root>
			<Popover.Trigger className={styles.trigger} aria-label={`Codex usage and speed · ${current.name}`}>
				{summary(current, now)}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top" sideOffset={4} align="start">
					<Popover.Popup>
						<div className={styles.panel}>
							{rows.map((row) => (
								<AccountCard key={row.id} api={api} row={row} now={now} />
							))}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

const notices = {
	auth: "Check Codex sign-in or provider settings.",
	denied: "Access denied.",
	offline: "Offline",
	limited: "Rate limited",
	invalid: "Unknown usage format",
	unavailable: "Unavailable",
};
const label = (tier: Tier) => (tier === "ultrafast" ? "Ultra Fast" : "Fast");
function clock(ms: number) {
	return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
function span(seconds?: number) {
	if (!seconds) return "Limit";
	for (const [unit, suffix] of [
		[86400, "d"],
		[3600, "h"],
		[60, "m"],
	] as const)
		if (seconds % unit === 0) return `${seconds / unit}${suffix}`;
	return `${seconds}s`;
}
function reset(ms: number | undefined, now: number) {
	if (!ms) return "—";
	const m = Math.ceil((ms - now) / 60000);
	if (m <= 0) return "due";
	if (m < 60) return `${m}m`;
	if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
	return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
const color = (value: number) => (value <= 10 ? "var(--amber)" : "var(--sea)");
const left = (used: number) => Math.max(0, Math.round((100 - used) * 10) / 10);
function limits(report?: Report) {
	return report?.usage?.windows.filter((w) => w.group === "Codex") ?? [];
}
function summary(current: Account, now: number) {
	const { report } = current;
	const windows = limits(report);
	if (!report || stale(report, now) || report.usage?.blocked || !windows.length)
		return (
			<span className={styles.badge} title={`${current.name} · Codex usage`}>
				{report ? "Codex !" : "Codex…"}
			</span>
		);
	const value = Math.min(...windows.map((w) => left(w.used)));

	const hint = windows.map((w) => `${span(w.seconds)} ${left(w.used)}% left`).join(" · ");
	return (
		<span className={styles.badge} title={`${current.name} · ${hint}`}>
			<span
				className={styles.ring}
				style={{ background: `conic-gradient(${color(value)} ${value}%,var(--line) 0)` }}
			/>
			{value}% left
		</span>
	);
}

function AccountCard({ api, row, now }: { api: Api; row: Account; now: number }) {
	const { report } = row;
	const data = report?.usage;
	const other = data?.windows.filter((w) => w.group !== "Codex") ?? [];
	function line(w: Usage["windows"][number], i: number) {
		const when = w.reset ? new Date(w.reset).toLocaleString() : "unknown";
		const value = left(w.used);
		return (
			<div className={styles.line} key={i} title={`${w.used}% used · Reset ${when}`}>
				<span>
					{w.group === "Codex" ? "" : `${w.group} `}
					{span(w.seconds)}
				</span>
				<span className={styles.track}>
					<span style={{ width: `${value}%`, background: color(value) }} />
				</span>
				<strong>{value}% left</strong>
				<span title={`Reset ${when}`}>↺ {reset(w.reset, now)}</span>
			</div>
		);
	}
	return (
		<section className={styles.card}>
			<div className={styles.heading}>
				<strong title={`${row.name} · ${row.id.slice(-6)}`}>{row.name}</strong>
				<small>{data?.plan}</small>
				{row.current && <span className={styles.dot} title={`Session: ${row.current}`} />}
			</div>
			{!report && "Checking…"}
			{report?.problem && <div className={styles.warn}>{notices[report.problem]}</div>}
			{data && report && stale(report, now) && <div className={styles.warn}>Stale · {clock(report.checked)}</div>}
			{data?.blocked && <div className={styles.warn}>Usage restricted</div>}
			{limits(report).map(line)}
			{data && !data.windows.length && "No usage reported"}
			{other.length > 0 && (
				<details>
					<summary>Other limits ({other.length})</summary>
					{other.map(line)}
				</details>
			)}
			{report && <Speeds api={api} row={row} report={report} now={now} />}
		</section>
	);
}

function SpeedIcon({ tier }: { tier?: Tier }) {
	const bolt = "M9 1 2 10h4l-1 7 7-10H8Z";
	return (
		<svg aria-hidden="true" width="22" height="18" viewBox="0 0 22 18" fill="currentColor">
			{tier ? (
				<>
					<path d={bolt} transform={tier === "priority" ? "translate(4)" : undefined} />
					{tier === "ultrafast" && <path d={bolt} transform="translate(8)" />}
				</>
			) : (
				<path
					d="M5 14a7 7 0 1 1 12 0H5Z M11 11l3-4"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.6"
					strokeLinecap="round"
				/>
			)}
		</svg>
	);
}

function Speeds({ api, row, report, now }: { api: Api; row: Account; report: Report; now: number }) {
	const { run, pending } = useAction(api);
	const [failedAt, setFailedAt] = useState<number>();
	const { choices, owner } = row;
	const suspended = paused(report, now);
	const models = new Set([...choices, ...report.offers].map((o) => o.model));
	if (!models.size && !report.catalogProblem) return null;
	async function choose(model: string, value: string) {
		const tier = tiers.find((t) => t === value) ?? null;
		const result = await run((ctx) => api.choose({ id: row.id, checked: report.checked, model, tier }, ctx));
		setFailedAt(result.kind === "done" && result.value ? undefined : report.checked);
	}
	return (
		<details className={styles.speed}>
			<summary>{choices.length ? `Speeds · ${choices.length}` : "Normal"}</summary>
			<div className={styles.controls}>
				{!owner && <span>Only a Pi owner can edit speeds.</span>}
				{report.catalogProblem && <span>Models: {notices[report.catalogProblem]}</span>}
				{Array.from(models, (model) => {
					const available = offered(report.offers, model);
					const active = choices.find((c) => c.model === model)?.tier;
					const blocked = suspended || !available.length;
					return (
						<label key={model} className={styles.model}>
							<span>
								{model}
								{row.current === model && <span className={styles.dot} title="Current model" />}
								{active && (suspended || !available.includes(active)) && <small>Paused</small>}
							</span>
							<span className={styles.picker} data-active={active}>
								<SpeedIcon tier={active} />
								<KeyboardArrowDownIcon size={13} />
								<select
									aria-label={`Speed for ${model} on ${row.name}`}
									title={`${active ? label(active) : "Normal"} · Pi-wide until reset. Requests may cost more. ?× means unknown usage cost.`}
									value={active ?? ""}
									disabled={!owner || pending || (blocked && !active)}
									onChange={(event) => choose(model, event.target.value)}
								>
									<optgroup label="Pi-wide requests · usage">
										<option value="">Normal</option>
										{tiers.map((tier) => {
											const eligible = available.includes(tier);
											const cost = `${multiplier(model, tier) ?? "?"}×`;
											return (
												<option key={tier} value={tier} disabled={suspended || !eligible}>
													{label(tier)} {eligible ? cost : tier === active ? "" : "· not offered"}
												</option>
											);
										})}
									</optgroup>
								</select>
							</span>
						</label>
					);
				})}
				{failedAt === report.checked && (
					<span role="alert" className={styles.warn}>
						Couldn’t apply. Wait for the next update.
					</span>
				)}
			</div>
		</details>
	);
}
