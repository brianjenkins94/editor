import { gzipSync } from "node:zlib";

// A package's published tarball, for a test of what unpacks one (npm/install-locally.ts, npm/install.ts): each file under
// package/, in ustar's blocks, gzipped. Only what almostnode's untar reads is written: a name, a size and a type.
export function tarballOf(files: Record<string, string>): Uint8Array<ArrayBuffer> {
	const blocks = Object.entries(files).flatMap(function([path, text]) {
		const header = new Uint8Array(512);
		const body = new TextEncoder().encode(text);

		header.set(new TextEncoder().encode(`package/${path}`), 0);
		header.set(new TextEncoder().encode(body.length.toString(8).padStart(11, "0")), 124);
		header.set(new TextEncoder().encode("0"), 156);
		header.set(new TextEncoder().encode("ustar"), 257);

		return [
			header,
			body,
			new Uint8Array((512 - body.length % 512) % 512)
		];
	});

	return new Uint8Array(gzipSync(Buffer.concat([
		...blocks,
		new Uint8Array(1024)
	])));
}
