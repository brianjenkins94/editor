type Realm = Window & typeof globalThis;

// Whether `listener` was made in `realm`, or in a frame in it.
function madeIn(listener: EventListenerOrEventListenerObject, realm: Realm): boolean {
	try {
		return listener instanceof realm.Object || Array.from({ "length": realm.frames.length }, (_, index) => realm.frames[index] as Realm).some((frame) => madeIn(listener, frame));
	} catch {
		// (another origin's: its page can't reach this window either)
		return false;
	}
}

// The preview's page `listener` came from, if one did.
function pageOf(listener: EventListenerOrEventListenerObject | null): Realm | undefined {
	if (listener === null || listener === undefined || listener instanceof Object) {
		return undefined;
	}

	// (by the window it's in, as an editor in the editor, whose own pages are in it, needn't be at a preview's address)
	return Array.from(document.querySelectorAll<HTMLIFrameElement>("app-window iframe"), (frame) => frame.contentWindow as Realm | null).find((page) => page !== null && madeIn(listener, page));
}

// A page has a tab to itself, so what it listens for on the window at the top (Phaser: the mouse let go outside its
// canvas) is on its own. Here the one at the top is the editor's, which hears nothing of what's done in the page, and
// `window.top` can't be redefined, so it's the editor's window that hands a page's listener back to the page's. A message
// is the exception: it's sent to the window it names.
export function installPreviewTop(): void {
	for (const name of ["addEventListener", "removeEventListener"] as const) {
		const own = window[name].bind(window);

		window[name] = function(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
			const page = type === "message"
				? undefined
				: pageOf(listener);

			if (page === undefined) {
				own(type, listener, options);
			} else {
				page[name](type, listener, options);
			}
		};
	}
}
