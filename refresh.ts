// A single in-flight check per visible page/login. Resume when overdue, but
// never turn a visibility change into a way around the server's Retry-After.
export function watchUsage(
	read: () => Promise<number>,
	page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document,
) {
	let stopped = false,
		busy = false,
		due = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	async function check() {
		clearTimeout(timer);
		if (stopped || busy || page.hidden) return;
		if (Date.now() >= due) {
			busy = true;
			try {
				const retryAt = await read();
				due = Math.max(Date.now() + 120000, retryAt);
			} catch {
				due = Date.now() + 120000;
			} finally {
				busy = false;
			}
		}
		if (!stopped && !page.hidden) timer = setTimeout(check, Math.max(0, due - Date.now()));
	}
	page.addEventListener("visibilitychange", check);
	void check();
	return () => {
		stopped = true;
		clearTimeout(timer);
		page.removeEventListener("visibilitychange", check);
	};
}
