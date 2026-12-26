// One clock for reset labels and all logins. A slow or rate-limited login
// doesn't hold up the others, and hidden pages have no timer.
export function watchUsage(
	ids: readonly string[],
	read: (id: string) => Promise<number>,
	setNow: (now: number) => void,
	page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document,
) {
	const due = new Map<string, number>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	function tick() {
		clearTimeout(timer);
		if (page.hidden) return;
		const now = Date.now();
		setNow(now);
		for (const id of ids) {
			if (now < (due.get(id) ?? 0)) continue;
			due.set(id, Infinity);
			void read(id).then(
				(retry) => due.set(id, Math.max(now + 120000, retry)),
				() => due.set(id, now + 120000),
			);
		}
		timer = setTimeout(tick, 15000);
	}
	page.addEventListener("visibilitychange", tick);
	tick();
	return () => {
		clearTimeout(timer);
		page.removeEventListener("visibilitychange", tick);
	};
}
