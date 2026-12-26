import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { TestContext } from "node:test";
import { type Context, until } from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, type TestServer } from "@earendil-works/pi-roam/v1/testing";
export async function stage(t: TestContext) {
	// A user installation is a separate directory from Pi's published contracts.
	const dir = await mkdtemp(join(tmpdir(), "codexmeter-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const app = join(dir, "meter"),
		stub = join(dir, "fixture");
	await cp(".", app, { recursive: true, filter: (f) => !["node_modules", ".git", "test"].includes(basename(f)) });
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
		JSON.stringify({ type: "module", peerDependencies: { "@earendil-works/pi-roam": "^1.12.0" } }),
	);
	await cp("test/transport-fixture.ts", join(stub, "worker.ts"));
	return [app, stub];
}
export async function setup(server: TestServer, ctx: Context, two = false) {
	const me = await owner(server, ctx);
	const by = { kind: "person" as const, person: me.person };
	const person = await server.client(me, ctx);
	const model = ids.model("gpt-6.2-sol");
	const codex = builtInKindOf("openai-codex")!;
	const { workspace, id, pi } = await server.host.root(async (call) => {
		const things = await call.get(Things, {});
		const pi = await things.pi({}, call);
		await until((await call.get(OneThing, { kind: FileVaultKind.name })).thing, (id) => id !== "", call);

		const signins = await call.get(CredentialSignIns, { person: me.person });
		async function add(account: string, name: string) {
			const expires = Date.now() + 3600000;
			const claims = {
				exp: Math.floor(expires / 1000),
				sub: "one",
				"https://api.openai.com/auth": { chatgpt_account_id: account },
			};
			const access = `fake.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test`;
			const attempt = await signins.hold(
				{
					flow: flowOf(codex),
					credential: { type: "oauth", expires, access, refresh: "not-used", accountId: account },
				},
				call,
			);
			const { thing: id } = await makeThing(things, codex, { workspace: pi, name, input: { attempt }, by }, call);
			return id;
		}
		const id = await add("example", "Personal");
		if (two) await add("second", "Work");
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Routing test",
				input: { model: { provider: id, model, thinking: "low" }, location: null },
				by,
			},
			call,
		);
		return { workspace, id, pi };
	}, ctx);
	return { workspace, id, pi, me, model, person };
}
