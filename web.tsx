import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { type Access, Popover, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { type Account, Dashboard, type Report } from "./own.ts";
import styles from "./panel.module.css";
import { AccountCard, Panel, Summary } from "./panel.tsx";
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
function Accounts({ rows, api }: { rows: readonly Account[]; api: Api }) {
	const [reports, setReports] = useState<Record<string, Report>>({});
	const [now, setNow] = useState(Date.now);
	const { overlap } = useAction(api);
	const read = useEffectEvent(async (id: string) => {
		const result = await overlap((ctx) => api.refresh({ id }, ctx));
		const report: Report =
			result.kind === "done" ? result.value : { checked: 0, retryAt: 0, offers: [], problem: "unavailable" };
		setReports((prev) => ({ ...prev, [id]: report }));
		return report.retryAt;
	});
	// Accounts is keyed by the exact login list; choices and Last routed must not restart polling.
	const [ids] = useState(() => rows.map((row) => row.id));
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 15000);
		const stops = ids.map((id) => watchUsage(() => read(id)));
		return () => {
			clearInterval(timer);
			for (const stop of stops) stop();
		};
	}, [ids]);
	const current = rows.find((row) => row.current) ?? rows[0]!;
	return (
		<Popover.Root>
			<Popover.Trigger className={styles.trigger} aria-label={`Codex usage and speed · ${current.name}`}>
				<Summary current={current} reports={reports} now={now} />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top" sideOffset={4} align="start">
					<Popover.Popup>
						<Panel>
							{rows.map((row) => (
								<Connected key={row.id} api={api} row={row} report={reports[row.id]} now={now} />
							))}
						</Panel>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
function Connected({ api, row, report, now }: { api: Api; row: Account; report?: Report; now: number }) {
	const { run, pending } = useAction(api);
	const [failed, setFailed] = useState(false);
	return (
		<AccountCard
			row={row}
			report={report}
			now={now}
			failed={failed}
			pending={pending}
			choose={async (choice) => {
				const result = await run((ctx) => api.choose({ id: row.id, checked: report?.checked ?? 0, choice }, ctx));
				setFailed(result.kind !== "done" || !result.value);
			}}
		/>
	);
}
