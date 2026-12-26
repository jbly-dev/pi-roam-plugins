import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	type Context,
	BACKGROUND_CONTEXT as context,
	isChordError,
	type Reference,
	sessionOf,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf, type ModelId, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	ids,
	person as newPerson,
	openPage,
	owner,
	ROOT_CONVERSATION,
	SHOTS,
	type TestServer,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { Dashboard } from "../own.ts";
import pkg from "../package.json" with { type: "json" };
import { credential } from "./fixture.ts";

const codex = builtInKindOf("openai-codex")!;

async function stage(t: TestContext) {
	// A user installation is a separate directory from Pi's published contracts.
	const dir = await mkdtemp(join(tmpdir(), "codexmeter-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const app = join(dir, "package"),
		stub = join(dir, "fixture");
	const archive = execFileSync(
		"npm",
		["pack", "--silent", "--offline", "--ignore-scripts", "--pack-destination", dir],
		{ encoding: "utf8" },
	).trim();
	execFileSync("tar", ["-xzf", join(dir, archive), "-C", dir]);
	await mkdir(stub);
	await writeFile(
		join(stub, "plugin.json"),
		JSON.stringify({
			name: "test.transport",
			version: "1.0.0",
			title: "Transport",
			description: "Offline generation test",
		}),
	);
	await writeFile(
		join(stub, "package.json"),
		JSON.stringify({ type: "module", peerDependencies: pkg.peerDependencies }),
	);
	await cp("test/transport-fixture.ts", join(stub, "worker.ts"));
	await cp("test/fixture.ts", join(stub, "fixture.ts"));
	return [app, stub];
}
async function setup(server: TestServer, ctx: Context, two = false) {
	const me = await owner(server, ctx);
	const by = { kind: "person" as const, person: me.person };
	const person = await server.client(me, ctx);
	const model = ids.model("gpt-6.2-sol");

	const { id, pi, work } = await server.host.root(async (call) => {
		const things = await call.get(Things, {});
		const pi = await things.pi({}, call);
		await until((await call.get(OneThing, { kind: FileVaultKind.name })).thing, (id) => id !== "", call);

		const signins = await call.get(CredentialSignIns, { person: me.person });
		async function add(account: string, name: string) {
			const attempt = await signins.hold(
				{
					flow: flowOf(codex),
					credential: credential(account),
				},
				call,
			);
			const { thing: id } = await makeThing(things, codex, { workspace: pi, name, input: { attempt }, by }, call);
			return id;
		}
		const id = await add("example", "Personal");
		const work = two ? await add("second", "Work") : undefined;
		return { id, pi, work };
	}, ctx);
	const workspace = await fresh(server, id, model, ctx);
	return { workspace, id, pi, work, model, person };
}

async function fresh(server: TestServer, provider: ProviderId, model: ModelId, ctx: Context) {
	const by = await owner(server, ctx);
	return server.host.root(async (call) => {
		const things = await call.get(Things, {});
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: await things.pi({}, call),
				name: "Routing test",
				input: { model: { provider, model, thinking: "low" }, location: null },
				by: { kind: "person", person: by.person },
			},
			call,
		);
		return workspace;
	}, ctx);
}

async function refresh(dashboard: Reference<typeof Dashboard>, id: string, ctx: Context) {
	await dashboard.refresh!({ id }, ctx);
	const report = dashboard.accounts!.value.find((row) => row.id === id)?.report;
	assert.ok(report);
	return report;
}

async function send(agent: Reference<typeof AgentConversation>, expected: string, ctx: Context) {
	// AgentConversation.view is opaque on the wire; the session worker publishes a Durable ConversationView.
	const answers = (v: unknown) =>
		(v as ConversationView | null)?.entries
			.flatMap((entry) => entry.model ?? [])
			.filter((msg) => msg.role === "assistant") ?? [];
	const index = answers(await until(agent.view!, (v) => v != null, ctx)).length;
	const requestId = `request-${index + 1}`;
	await agent.submit!({ parts: [`Reply to ${requestId}`], requestId, whenBusy: "followUp" }, ctx);
	const view = await until(agent.view!, (v) => answers(v).length > index, ctx);
	const answer = answers(view)[index];
	assert.equal(answer?.stopReason, "stop");
	assert.equal(answer.provider, "openai-codex");
	assert.equal(answer.content.find((block) => block.type === "text")?.text, `wire-${index + 1}:${expected}`);
}

it("denies viewers and prevents non-owner login managers from changing global speeds", async (t) => {
	const ctx = withAbortSignal(AbortSignal.timeout(30000), context);
	const server = await testServer({ plugins: await stage(t) }, ctx);
	try {
		const { workspace, pi, id, model } = await setup(server, ctx);
		const session = sessionOf(workspace);
		const viewer = await server.client(
			await newPerson(server, { name: "Reader", in: [workspace], role: "viewer" }, ctx),
			ctx,
		);
		await viewer.root(async (call) => {
			const dashboard = await call.get(Dashboard, { session });
			assert.equal(dashboard.accounts, undefined);
			assert.equal(dashboard.refresh, undefined);
			assert.equal(dashboard.choose, undefined);
		}, ctx);
		const manager = await newPerson(server, { name: "Manager", in: [workspace], role: "editor" }, ctx);
		const store = await thingsStore(server.host, ctx);
		const setRole = (role: "admin" | "viewer") =>
			store.setRole(
				{
					workspace: pi,
					thing: id,
					party: { kind: "person", person: manager.person },
					role,
					source: { kind: "manual" },
					by: { kind: "manual" },
				},
				ctx,
			);
		await setRole("admin");
		const client = await server.client(manager, ctx);
		await client.root(async (call) => {
			const dashboard = await call.get(Dashboard, { session });
			const rows = await until(dashboard.accounts!, (rows) => rows[0]?.current === model, call);
			assert.equal(rows[0]?.owner, false);
			const report = await refresh(dashboard, id, call);
			assert.equal(report.usage?.windows[0]?.used, 37);
			const change = dashboard.choose!({ id, model, checked: report.checked, tier: "priority" }, call);
			await change.then(
				(ok) => assert.equal(ok, false),
				(error) => assert.ok(isChordError(error) && error.code === "forbidden"),
			);
			await setRole("viewer");
			await until(dashboard.accounts!, (rows) => !rows.length, call);
			await assert.rejects(dashboard.refresh!({ id }, call));
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

it("shares speeds across workers, resets only one model, isolates logins and routes after restart without a dashboard", async (t) => {
	const ctx = withAbortSignal(AbortSignal.timeout(45000), context);
	let server = await testServer({ plugins: await stage(t), idleMs: 30000 }, ctx);
	try {
		const { workspace, pi, id, work, person, model: sol } = await setup(server, ctx, true);
		assert.ok(work);
		const astra = ids.model("gpt-6.3-astra");
		const other = await fresh(server, id, sol, ctx);
		const session = sessionOf(other);
		const store = await thingsStore(server.host, ctx);
		const row = (await store.placesIn(other, ctx)).find((r) => r.kind === AgentKind.name);
		assert.ok(row);
		await person.root(async (call) => {
			const agent = await call.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			const settings = await call.get(AgentKind.contract, { workspace: other, thing: row.thing });
			async function switchTo(provider: ProviderId) {
				await settings.setModel!(
					{ conversation: ROOT_CONVERSATION, model: { provider, model: astra, thinking: "low" } },
					call,
				);
				// A submit doesn't wait for a model change; wait for the worker's observed model.
				await until(
					settings.conversations,
					({ rows }) =>
						rows.some(
							(r) =>
								r.conversation === ROOT_CONVERSATION &&
								r.model?.provider === provider &&
								r.model.model === astra,
						),
					call,
				);
			}
			// Only the first session keeps its dashboard open. The second sends with no dashboard held.
			const first = await call.get(Dashboard, { session: sessionOf(workspace) });
			await until(first.accounts!, (rows) => rows.some((r) => r.current === sol && r.owner), call);
			await assert.rejects(first.refresh!({ id: "not-authorized" }, call));
			const { checked } = await refresh(first, id, call);
			assert.equal(await first.choose!({ id, checked, model: astra, tier: "ultrafast" }, call), false);
			await person.root(async (scope) => {
				const second = await scope.get(Dashboard, { session });
				await until(second.accounts!, (rows) => rows.some((r) => r.current === sol), scope);
				await second.refresh!({ id }, scope);
				const results = await Promise.all([
					first.choose!({ id, checked, model: sol, tier: "ultrafast" }, call),
					first.choose!({ id, checked, model: astra, tier: "priority" }, call),
				]);
				assert.deepEqual(results, [true, true]);
				assert.equal(await first.choose!({ id, checked: checked - 1, model: sol, tier: null }, call), false);
				const rows = await until(
					second.accounts!,
					(rows) => rows.find((r) => r.id === id)?.choices.length === 2,
					scope,
				);
				assert.deepEqual(
					rows.find((r) => r.id === id)?.choices.toSorted((a, b) => a.model.localeCompare(b.model)),
					[
						{ model: sol, tier: "ultrafast" },
						{ model: astra, tier: "priority" },
					],
				);
			}, ctx);
			const main = await call.get(AgentConversation, {
				session: sessionOf(workspace),
				conversation: ROOT_CONVERSATION,
			});
			await Promise.all([main, agent].map((ref) => send(ref, `example:${sol}:ultrafast`, call)));
			await person.root(async (scope) => {
				const second = await scope.get(Dashboard, { session });
				const report = await refresh(second, id, scope);
				assert.ok(await second.choose!({ id, checked: report.checked, model: sol, tier: null }, scope));
				const rows = await until(
					first.accounts!,
					(rows) => rows.find((r) => r.id === id)?.choices.length === 1,
					call,
				);
				assert.deepEqual(rows.find((r) => r.id === id)?.choices, [{ model: astra, tier: "priority" }]);
			}, ctx);
			await Promise.all([main, agent].map((ref) => send(ref, `example:${sol}:absent`, call)));
			await switchTo(id);
			await send(agent, `example:${astra}:priority`, call);
			await switchTo(work);
			await send(agent, `second:${astra}:absent`, call);
			const report = await refresh(first, work, call);
			assert.ok(await first.choose!({ id: work, checked: report.checked, model: astra, tier: "ultrafast" }, call));
			await send(agent, `second:${astra}:ultrafast`, call);
		}, ctx);
		assert.deepEqual(server.errors, []);
		server = await server.restart(ctx);
		const me = await owner(server, ctx);
		const client = await server.client(me, ctx);
		const sessionAfter = sessionOf(await fresh(server, id, astra, ctx));
		await client.root(async (call) => {
			const agent = await call.get(AgentConversation, { session: sessionAfter, conversation: ROOT_CONVERSATION });
			await send(agent, `example:${astra}:priority`, call);
			// Same provider and workspace account, but a different signed-in subject.
			const provider = await call.get(codex.contract, { workspace: pi, thing: id });
			async function replace(subject?: string) {
				const attempt = await server.host.root(async (hold) => {
					const signins = await hold.get(CredentialSignIns, { person: me.person });
					return signins.hold({ flow: flowOf(codex), credential: credential("example", subject) }, hold);
				}, ctx);
				await provider.signInAgain!({ attempt }, call);
			}
			const dashboard = await call.get(Dashboard, { session: sessionAfter });
			const prior = await refresh(dashboard, id, call);
			await until(dashboard.accounts!, (rows) => rows.some((r) => r.id === id && r.choices.length === 1), call);
			await replace("replacement");
			// The generation check observes the new identity first. No page refresh or edit.
			await send(agent, `example:${astra}:absent`, call);
			const after = await until(
				dashboard.accounts!,
				(rows) => rows.some((r) => r.id === id && r.report?.problem === "auth"),
				call,
			);
			const invalidated = after.find((r) => r.id === id);
			assert.equal(invalidated?.report?.usage, undefined);
			assert.deepEqual(invalidated?.choices, []);
			assert.equal(await dashboard.choose!({ id, checked: prior.checked, model: astra, tier: null }, call), false);
			await dashboard.refresh!({ id }, call);
			await until(dashboard.accounts!, (rows) => rows.some((r) => r.id === id && !r.choices.length), call);
			await send(agent, `example:${astra}:absent`, call);
			await replace();
			await send(agent, `example:${astra}:priority`, call);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

it(
	"renders the compact Codex control in a real Pi composer and switches only eligible speeds",
	{ skip: BROWSER_SKIP, timeout: 45000 },
	async (t) => {
		const plugins = await stage(t);
		const page = await openPage(
			{
				plugins,
				as: owner,
				viewport: { width: 1100, height: 640, phone: false },
				ownServer: "Disposable synthetic Codex logins",
			},
			context,
		);
		try {
			const { pi, workspace } = await setup(page.server, context, true);
			await page.open(`/w/${pi}/${workspace}?app=pi.coding.app`);
			const b = page.browser;
			const shot = async (name: string) => {
				await new Promise((r) => setTimeout(r, 350));
				await b.screenshot(join(SHOTS, `${name}.png`));
			};
			const trigger = 'button[aria-label^="Codex usage"]';
			await b.wait('document.body.innerText.includes("32% left")');
			await shot("codex-closed");
			await b.click(trigger);
			await b.wait('document.body.innerText.includes("63% left") && document.body.innerText.includes("8% left")');
			await shot("codex-meter");
			assert.doesNotMatch(await b.text("body"), /Refresh|Subscription usage/);
			const sol = 'select[aria-label="Speed for gpt-6.2-sol on Personal"]';
			const astra = 'select[aria-label="Speed for gpt-6.3-astra on Personal"]';
			await b.click(`section:has(${sol}) summary`);
			await b.wait(`document.querySelector('${sol}').getBoundingClientRect().height > 0`);
			assert.doesNotMatch(
				await b.text("body"),
				/All sessions and agents|Live tests returned|Unavailable \(|Missing a speed/,
			);
			assert.ok(await b.evaluate(`document.querySelector('${sol} optgroup').label.includes('Pi-wide')`));
			assert.ok(await b.evaluate(`document.querySelector('${astra} option[value="ultrafast"]').disabled`));
			assert.ok(
				await b.evaluate(
					`document.querySelector('select[aria-label="Speed for gpt-6.3-astra on Work"] option[value="ultrafast"]').textContent.includes('?×')`,
				),
			);
			async function choose(selector: string, value: string, count: number) {
				await b.wait(`!document.querySelector('${selector}').disabled`);
				await b.evaluate(
					`{const s=document.querySelector('${selector}');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}))}`,
				);
				await b.wait(
					`document.body.innerText.includes('Speeds · ${count}') && document.querySelector('${selector}').value==='${value}'`,
				);
			}
			await choose(sol, "ultrafast", 1);
			await choose(astra, "priority", 2);
			const bolts = (selector: string) =>
				b.evaluate(
					`document.querySelector('${selector}').parentElement.querySelectorAll('svg:first-child path').length`,
				);
			assert.ok(await b.evaluate(`document.querySelector('${sol}').offsetWidth <= 42`));
			assert.equal(await bolts(sol), 2);
			assert.equal(await bolts(astra), 1);
			await shot("codex-meter-speed");
			await choose(sol, "", 1);
			assert.ok(await b.evaluate(`document.querySelector('${astra}').value==='priority'`));
			await b.size({ width: 375, height: 720, phone: true });
			await b.colorScheme("dark");
			await shot("codex-mobile");
			if (!(await b.evaluate(`document.querySelector('${sol}') !== null`))) await b.click(trigger);
			await b.wait(`document.querySelector('${sol}') !== null`);
			if (!(await b.evaluate(`document.querySelector('${sol}').closest('details').open`)))
				await b.click(`section:has(${sol}) summary`);
			await b.wait(`document.querySelector('${sol}').getBoundingClientRect().height >= 24`);
			await shot("codex-mobile-speed");
			assert.ok(await b.evaluate("document.body.scrollWidth <= window.innerWidth"));
		} finally {
			await page.close(context);
		}
	},
);
