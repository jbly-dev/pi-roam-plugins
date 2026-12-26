import assert from "node:assert/strict";
import { it } from "node:test";
import { watchUsage } from "../refresh.ts";

it("automatically checks usage when visible, respects retry dates and stops on unmount", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	const page = Object.assign(new EventTarget(), { hidden: false });
	let calls = 0;
	const stop = watchUsage(async () => {
		calls++;
		return calls === 1 ? 181000 : 0;
	}, page);
	await Promise.resolve();
	assert.equal(calls, 1);
	t.mock.timers.tick(120000);
	assert.equal(calls, 1);
	t.mock.timers.tick(60000);
	await Promise.resolve();
	assert.equal(calls, 2);
	t.mock.timers.tick(120000);
	await Promise.resolve();
	assert.equal(calls, 3);
	page.hidden = true;
	page.dispatchEvent(new Event("visibilitychange"));
	t.mock.timers.tick(360000);
	assert.equal(calls, 3);
	page.hidden = false;
	page.dispatchEvent(new Event("visibilitychange"));
	await Promise.resolve();
	assert.equal(calls, 4);
	stop();
	t.mock.timers.tick(300000);
	page.dispatchEvent(new Event("visibilitychange"));
	assert.equal(calls, 4);
});
