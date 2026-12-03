export async function isolate(): Promise<void> {
	await navigator.serviceWorker.register(new URL("coi-serviceworker.js", location.href));
	await navigator.serviceWorker.ready;

	location.reload();
}
