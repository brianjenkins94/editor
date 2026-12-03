export async function isolate(): Promise<void> {
	await navigator.serviceWorker.register(import.meta.env.BASE_URL + "coi-serviceworker.js");
	await navigator.serviceWorker.ready;

	location.reload();
}
