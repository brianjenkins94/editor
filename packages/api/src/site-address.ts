const LOCAL = /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./u;

// Whether `url` is a site on the internet that isn't ours: not an address only this network has, nor a host beside the
// API's own, which Cloudflare would answer from behind what guards it.
export function isSite(url: URL, api: string): boolean {
	const host = url.hostname.replace(/\.$/u, "");
	const beside = api.split(".").slice(1).join(".");

	return (url.protocol === "http:" || url.protocol === "https:")
		&& host.includes(".")
		&& !LOCAL.test(host)
		&& !/\.(?:internal|local|localhost)$/u.test(host)
		&& host !== api
		&& (!beside.includes(".") || (host !== beside && !host.endsWith(`.${beside}`)));
}
