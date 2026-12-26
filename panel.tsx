import { type ReactNode, useState } from "react";
import type { Account, Report } from "./own.ts";
import styles from "./panel.module.css";
import { type Choice, freshFor, multiplier, type Tier } from "./speed.ts";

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
const left = (used: number) => Math.max(0, Math.round((100 - used) * 10) / 10);
function limits(report?: Report) {
	return report?.usage?.windows.filter((w) => w.group === "Codex") ?? [];
}
function stale(report: Report, now: number) {
	return !!report.problem || report.checked + freshFor <= now;
}
export function Summary({ current, reports, now }: { current: Account; reports: Record<string, Report>; now: number }) {
	const report = reports[current.id];
	const windows = limits(report);
	const least = windows.length ? Math.min(...windows.map((w) => left(w.used))) : undefined;
	const value = report && !stale(report, now) && !report.usage?.blocked ? least : undefined;
	const hint = `${current.name} · ${value === undefined ? "Codex usage" : windows.map((w) => `${span(w.seconds)} ${left(w.used)}% left`).join(" · ")}`;
	return (
		<span className={styles.badge} title={hint}>
			{value === undefined ? (
				report ? (
					"Codex !"
				) : (
					"Codex…"
				)
			) : (
				<>
					<span
						className={styles.ring}
						style={{
							background: `conic-gradient(var(${value <= 10 ? "--amber" : "--sea"}) ${value}%,var(--line) 0)`,
						}}
					/>
					{value}% left
				</>
			)}
		</span>
	);
}
export function Panel({ children }: { children: ReactNode }) {
	return <div className={styles.panel}>{children}</div>;
}
type Props = {
	row: Account;
	report?: Report;
	now: number;
	failed: boolean;
	pending: boolean;
	choose: (choice: Choice | null) => void;
};
export function AccountCard({ row, report, now, failed, pending, choose }: Props) {
	const [picked, setPicked] = useState("");
	const active = row.expires && row.expires > now ? row.choice : undefined;
	const data = report?.usage;
	const menu = report?.offers ?? [];
	const offer =
		[picked, active?.model, row.current].map((id) => menu.find((m) => m.model === id)).find(Boolean) ?? menu[0];
	const other = data?.windows.filter((w) => w.group !== "Codex") ?? [];
	function line(w: NonNullable<Report["usage"]>["windows"][number], i: number) {
		const value = left(w.used);
		return (
			<div
				className={styles.line}
				key={i}
				title={`${w.used}% used · ${w.reset ? `Resets ${new Date(w.reset).toLocaleString()}` : "Reset unknown"}`}
			>
				<span>
					{w.group === "Codex" ? "" : `${w.group} `}
					{span(w.seconds)}
				</span>
				<span className={styles.track}>
					<span style={{ width: `${value}%`, background: value <= 10 ? "var(--amber)" : "var(--sea)" }} />
				</span>
				<strong>{value}% left</strong>
				<span title={`Reset ${w.reset ? new Date(w.reset).toLocaleString() : "unknown"}`}>
					↺ {reset(w.reset, now)}
				</span>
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
			{report && (
				<details className={styles.speed}>
					<summary data-active={active ? "" : undefined}>
						{active ? `Requesting ${label(active.tier)}` : "Normal"}
					</summary>
					<div className={styles.controls}>
						{active && (
							<span>
								{active.model} · until {clock(row.expires!)}
								{row.last ? ` · Last routed ${clock(row.last)}` : ""}
							</span>
						)}
						{active && !offer && (
							<button type="button" onClick={() => choose(null)} disabled={pending}>
								Clear
							</button>
						)}
						{report.catalogProblem && <span>Models: {notices[report.catalogProblem]}</span>}
						{!offer && !report.catalogProblem && !report.problem && <span>No speeds available.</span>}
						{offer && (
							<>
								<select
									aria-label={`Target model for ${row.name}`}
									value={offer.model}
									onChange={(event) => setPicked(event.target.value)}
								>
									{menu.map((o) => (
										<option key={o.model} value={o.model}>
											{o.model}
											{o.model === row.current ? " · current" : ""}
										</option>
									))}
								</select>
								<span>Matching agents here · up to 30 min. Does not switch models.</span>
								<div className={styles.warn}>
									<b>Request only.</b> Live tests returned default speed. × is usage, not speed. Credits may
									cost more.
								</div>
								<div className={styles.buttons}>
									<button
										type="button"
										aria-pressed={!active}
										disabled={pending || !active}
										onClick={() => choose(null)}
									>
										Normal
									</button>
									{offer.tiers.map((tier) => (
										<button
											type="button"
											key={tier}
											aria-pressed={active?.model === offer.model && active.tier === tier}
											disabled={pending || stale(report, now) || data?.blocked}
											onClick={() => choose({ model: offer.model, tier })}
										>
											{label(tier)} {multiplier(offer.model, tier)}×
										</button>
									))}
								</div>
							</>
						)}
					</div>
				</details>
			)}
			{row.paused && <div className={styles.warn}>Speed request cleared</div>}
			{failed && (
				<div role="alert" className={styles.warn}>
					Couldn’t apply. Try again.
				</div>
			)}
		</section>
	);
}
