import { logger } from "@brianjenkins94/util/logger";

const log = logger({ "source": "workbench" });

const fetched = new Map<string, Promise<Uint8Array>>();

export const tarballUrl = (name: string, version: string, resolved?: string): string => resolved ?? `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;

export function tarball(name: string, version: string, resolved?: string): Promise<Uint8Array> {
	const url = tarballUrl(name, version, resolved);

	if (!fetched.has(url)) {
		fetched.set(url, log.span("editor.workbench.tarballs.fetch", { "name": name, "version": version }, async (span) => {
			const response = await fetch(url);

			if (!response.ok) {
				throw new Error(`${name}@${version}: ${response.status} from ${url}`);
			}

			const bytes = new Uint8Array(await response.arrayBuffer());

			span.end({ "bytes": bytes.length });

			return bytes;
		}).catch((error: unknown) => {
			fetched.delete(url);

			throw error;
		}));
	}

	return fetched.get(url);
}
