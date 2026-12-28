import { site } from "../shared/site";
import { outerSite } from "../shared/virtual-path";
import { hostLog } from "./logging";

const ASKS_EVERY_MS = 1000;

// The site whose workbench this editor opens: its own, or, for one its dev server serves in another editor, that one's
// while it's made from the files this one's would be, as building it there takes two minutes (F-133). Its dev server
// says which (build.ts), and until its own is built it's asked again.
export async function workbenchSite(): Promise<string> {
	const outer = outerSite(location.pathname);

	if (outer === undefined || !import.meta.env.DEV) {
		return site();
	}

	using span = hostLog.span("editor.app.workbench-site.find");
	const madeFrom = await fetch(new URL(outer + "__vscode__/made-from.json", location.href)).then(async (response) => (response.ok
		? response.text()
		: "{}"), () => "{}");

	for (;;) {
		const { use } = await (await fetch(site() + "__vscode__/workbench", { "method": "POST", "body": madeFrom })).json() as { "use": "building" | "outer" | "own" };

		if (use !== "building") {
			span.end({ "use": use });

			return use === "outer"
				? new URL(outer, location.href).href
				: site();
		}

		await new Promise(function(resolve) {
			setTimeout(resolve, ASKS_EVERY_MS);
		});
	}
}
