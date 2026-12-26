import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { person as newPerson, ROOT_CONVERSATION, testServer } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/worker";
import { Dashboard } from "../own.ts";
import { setup, stage } from "./setup.ts";

it("drives an actual Roam conversation through Codex for Fast, Ultra Fast and Normal; denies viewers", async (t) => {
	const plugins = await stage(t);
	const ctx = withAbortSignal(AbortSignal.timeout(20000), context);
	const server = await testServer({ plugins, idleMs: 30000 }, ctx);
	try {
		const { workspace, id, person, model } = await setup(server, ctx);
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
		await person.root(async (call) => {
			const agent = await call.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			await until(agent.view!, (v) => v != null, call);
			const dashboard = await call.get(Dashboard, { session });
			const rows = await until(dashboard.accounts!, (rows) => rows[0]?.current === model, call);
			assert.equal(rows[0]?.id, id);
			await assert.rejects(dashboard.refresh!({ id: "not-authorized" }, call));
			const report = await dashboard.refresh!({ id }, call);
			assert.equal(report.problem, undefined);
			assert.equal(report.usage?.windows[0]?.used, 37);
			for (const [index, tier] of (["priority", "ultrafast", null] as const).entries()) {
				const choice = tier ? { model, tier } : null;
				assert.ok(await dashboard.choose!({ id, checked: report.checked, choice }, call));
				const requestId = `request-${index + 1}`;
				await agent.submit!({ parts: [`Reply to ${requestId}`], requestId, whenBusy: "followUp" }, call);
				const answers = (v: unknown) =>
					(v as ConversationView | null)?.entries
						.flatMap((entry) => entry.model ?? [])
						.filter((msg) => msg.role === "assistant") ?? [];
				const view = await until(agent.view!, (v) => answers(v).length > index, call);
				const answer = answers(view)[index];
				assert.equal(answer?.stopReason, "stop");
				assert.equal(answer.provider, "openai-codex");
				assert.equal(answer.model, model);
				assert.equal(
					answer.content.find((block) => block.type === "text")?.text,
					`wire-${index + 1}:${model}:${tier ?? "absent"}`,
				);
				assert.equal(Boolean(dashboard.accounts!.value[0]?.last), !!tier);
			}
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
