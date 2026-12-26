import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, openPage, owner, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { setup, stage } from "./setup.ts";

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
			ctx,
		);
		try {
			const { pi, workspace } = await setup(page.server, ctx, true);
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
			await b.click('section:has([aria-label="Target model for Personal"]) summary');
			await b.wait('document.body.innerText.includes("Request only")');
			// Let the anchored popover reposition after expanding the speed controls.
			await new Promise((r) => setTimeout(r, 300));
			await b.click('section:has([aria-label="Target model for Personal"]) button[aria-pressed]:last-child');
			await b.wait('document.body.innerText.includes("Requesting Ultra Fast")');
			await shot("codex-meter-speed");
			await b.click('section:has([aria-label="Target model for Personal"]) button[aria-pressed]:first-child');
			await b.wait('!document.body.innerText.includes("Requesting")');
			await b.evaluate(
				`let s=document.querySelector('[aria-label="Target model for Personal"]');s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}))`,
			);
			await b.wait(
				`document.querySelectorAll('section:has([aria-label="Target model for Personal"]) button[aria-pressed]').length===2`,
			);
			await b.size({ width: 375, height: 720, phone: true });
			await b.colorScheme("dark");
			await shot("codex-mobile");
			assert.ok(await b.evaluate("document.body.scrollWidth <= window.innerWidth"));
		} finally {
			await page.close(ctx);
		}
	},
);
