// An editor opened in the page over the page's own, as a person has one in a preview: its workbench, and what closes it.
// (a popover, which the browser puts over everything else)
// (`window`: the preview window it's in, for one that joins the page's own)
export async function openedEditor(page, address: string, window = "") {
	await page.evaluate(`{
		const frame = document.createElement("iframe");

		frame.id = "opened";
		frame.allow = "cross-origin-isolated";
		frame.width = "1150";
		frame.height = "650";
		frame.popover = "manual";
		frame.name = ${JSON.stringify(window)};
		frame.src = ${JSON.stringify(address)};
		document.body.append(frame);
		frame.showPopover();
	}`);

	return {
		"opened": page.frameLocator("#opened").frameLocator("iframe[title='editor']").frameLocator("iframe"),
		"close": async () => page.evaluate("document.querySelector('#opened').remove()")
	};
}

// The page's workers by the names they were started with, as a published build's files don't say what they are. (one that's
// stopped, waiting on another thread, doesn't answer)
export async function workersNamed(page, name: RegExp) {
	const named = await Promise.all(page.workers().map(async (worker) => ({
		"worker": worker,
		"name": await Promise.race([
			worker.evaluate("self.name").catch(() => ""),
			new Promise((resolve) => { setTimeout(resolve, 2000, ""); })
		]) as string
	})));

	return named.filter((each) => name.test(each.name)).map(({ worker }) => worker);
}
