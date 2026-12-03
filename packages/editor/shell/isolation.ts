export async function isolate(): Promise<void> {
	await navigator.serviceWorker.register(new URL("coi-serviceworker.js", document.baseURI));
	await navigator.serviceWorker.ready;

	location.reload();
}
