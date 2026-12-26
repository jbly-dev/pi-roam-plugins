// Subscription speed, not reasoning effort. Require both a documented pair and an
// explicit service_tiers entry on this account. Never derive support from a name.
export const backend = "https://chatgpt.com/backend-api";
export const tiers = ["priority", "ultrafast"] as const;
export type Tier = (typeof tiers)[number];
export type Offer = { model: string; tiers: Tier[] };
export type Choice = { model: string; tier: Tier };

const prices = new Map<string, Partial<Record<Tier, number>>>([
	["gpt-6.3-astra", { priority: 2 }],
	["gpt-6.2-astra", { priority: 2, ultrafast: 6 }],
	["gpt-6.2-sol", { priority: 2, ultrafast: 6 }],
	["gpt-6.1-sol", { priority: 2.5, ultrafast: 8 }],
	["gpt-6.1-terra", { priority: 2.5 }],
	["gpt-6-astra", { priority: 2.5, ultrafast: 8 }],
	["gpt-6-sol", { priority: 2.5 }],
	["gpt-6-luna", { priority: 2.5 }],
]);
export const multiplier = (model: string, tier: Tier) => prices.get(model)?.[tier];
export function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
export function offers(data: unknown, available: readonly string[]): Offer[] {
	const models = record(data).models;
	if (!Array.isArray(models)) throw new Error("Invalid catalog");
	const results: Offer[] = [];
	for (const row of models) {
		const { slug, service_tiers } = record(row);
		if (typeof slug !== "string" || !available.includes(slug) || !Array.isArray(service_tiers)) continue;
		const supported = tiers.filter(
			(tier) => multiplier(slug, tier) && service_tiers.some((t) => record(t).id === tier),
		);
		if (supported.length) results.push({ model: slug, tiers: supported });
	}
	return results;
}
export function supports(menu: Offer[], { model, tier }: Choice) {
	return menu.some((o) => o.model === model && o.tiers.includes(tier));
}

export type Request = { model: { id: string; api: string; provider: string; baseUrl: string }; payload: unknown };
// Durable passes the original model (provider = thing ID), even when pi-ai
// dispatches through the built-in provider. Preserve unrelated payload fields.
export function route({ model, payload }: Request, provider: string, choice: Choice) {
	const body = record(payload);
	if (
		model.provider !== provider ||
		model.api !== "openai-codex-responses" ||
		model.baseUrl !== backend ||
		model.id !== choice.model ||
		body.model !== choice.model ||
		body.service_tier !== undefined ||
		!multiplier(choice.model, choice.tier)
	)
		return undefined;
	return { payload: { ...body, service_tier: choice.tier } };
}

export const freshFor = 300000;
