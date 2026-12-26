import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "node:test";

// Exercise the real entry point, argument parsing, Pi adapter and serialized
// frame guard, not a second implementation of the probe in the test.
function cli(scenario: string, args: string[], status = 1) {
	const result = spawnSync(
		process.execPath,
		[
			"--permission",
			`--allow-fs-read=${process.cwd()}`,
			"--import",
			"./test/probe-fixture.ts",
			"test/live.ts",
			...args,
		],
		{ env: { HOME: "/nonexistent", SCENARIO: scenario }, encoding: "utf8", timeout: 8000 },
	);
	const text = result.stdout + result.stderr;
	assert.doesNotMatch(text, /secret|fake\./);
	assert.equal(result.status, status, text);
	const count = (line: string) => text.split("\n").filter((l) => l.startsWith(line)).length;
	assert.equal(count("socket"), count("sent "), text);
	return { text, sent: count("sent "), queries: count("query") };
}
const normal = "gpt-6.2-sol:normal";
const measure = ["--live", "--measure", "--extend", "--recheck=6"];
it("rejects unsafe flags before login, keeps catalog reads free and fails closed before sending", () => {
	for (const args of [
		[],
		["--measure"],
		["--live", "--extend"],
		[...measure, "--extend"],
		["--live", "--measure", "--recheck=361"],
		["--live", ...Array.from({ length: 17 }, (_, i) => `gpt-${i}:normal`)],
	]) {
		const { text } = cli("none", args);
		assert.match(text, /Probe stopped:/);
		assert.doesNotMatch(text, /^login$|^read$|^socket$/m);
	}
	assert.equal(cli("none", ["--live"], 0).sent, 0);
	assert.equal(cli("none", ["--live", normal, "gpt-6.3-astra:ultrafast"]).sent, 0);
	for (const scenario of ["budget", "withdraw", "wrong", "occupied", "preset"])
		assert.equal(cli(scenario, scenario === "preset" ? measure : ["--live", normal]).sent, 0);
});
it("bounds explicit pairs, retry attempts and accounting waits independently of raw default", () => {
	const match = cli("match", ["--live", normal, normal], 0);
	assert.equal(match.sent, 1);
	assert.match(match.text, /rawTier: 'default'/);
	assert.equal(cli("retry", ["--live", normal]).sent, 1);
	const raw = cli("conflict", measure);
	assert.equal(raw.sent, 1);
	assert.equal(raw.queries, 1);
	assert.match(raw.text, /rawTier: 'priority'/);
	const conflict = cli("match", ["--live", "gpt-6.2-sol:ultrafast"]);
	assert.equal(conflict.queries, 2);
	assert.match(conflict.text, /accountingMatches/);
	const missing = cli("none", ["--live", normal]);
	assert.equal(missing.queries, 4);
	assert.deepEqual(missing.text.match(/^wait \d+$/gm), ["wait 15000", "wait 60000", "wait 120000"]);
});
it("requires explicit extension and evidence; delayed recheck never spends or follows a login switch", () => {
	assert.equal(cli("separate", ["--live", "--measure"]).sent, 4);
	const same = cli("none", measure);
	assert.equal(same.sent, 4, same.text);
	assert.equal(same.queries, 3);
	assert.match(same.text, /wait 360000/);
	const changed = cli("switch", measure);
	assert.equal(changed.sent, 4);
	assert.equal(changed.queries, 2);
	assert.match(changed.text, /Probe stopped: auth/);
	const extended = cli("separate", measure);
	assert.equal(extended.sent, 16, extended.text);
	assert.equal(extended.queries, 9);
	assert.deepEqual(
		extended.text.match(/^sent .*$/gm),
		["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-luna"].flatMap((model, i) => {
			const tier = i ? "priority" : "ultrafast";
			return ["normal", tier, tier, "normal"].map((t) => `sent ${model} ${t} 512`);
		}),
	);
});
