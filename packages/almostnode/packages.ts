import pako from "pako";

// A ustar archive's regular files, by path with the leading `package/` dropped. (a long path is pax's or GNU tar's)
export function untar(archive: Uint8Array): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	const text = (from: number, length: number): string => {
		const bytes = archive.subarray(from, from + length);
		const end = bytes.indexOf(0);

		return new TextDecoder().decode(end === -1
			? bytes
			: bytes.subarray(0, end));
	};

	let offset = 0;
	let longName: string | undefined;

	while (offset + 512 <= archive.length) {
		const name = text(offset, 100);

		if (name === "") {
			break;
		}

		const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8);
		const type = String.fromCharCode(archive[offset + 156]);
		const prefix = text(offset + 257, 6) === "ustar"
			? text(offset + 345, 155)
			: "";
		const body = archive.subarray(offset + 512, offset + 512 + size);

		if (type === "x") {
			longName = /(?:^|\n)\d+ path=([^\n]*)\n/u.exec(new TextDecoder().decode(body))?.[1];
		} else if (type === "L") {
			longName = text(offset + 512, size);
		} else if (type === "0" || type === "\0") {
			const path = longName ?? (prefix === ""
				? name
				: prefix + "/" + name);

			files.set(path.replace(/^[^/]+\//u, ""), body);
			longName = undefined;
		}

		offset += 512 + Math.ceil(size / 512) * 512;
	}

	return files;
}

// Where a gzip's deflate stream starts, past its header's optional fields (RFC 1952: extra, name, comment and a CRC16).
function deflated(gzip: Uint8Array): Uint8Array {
	const [, , , flags] = gzip;
	let at = 10;

	if ((flags & 4) !== 0) {
		at += 2 + (gzip[at] | (gzip[at + 1] << 8));
	}

	for (const field of [
		8,
		16
	]) {
		if ((flags & field) !== 0) {
			at = gzip.indexOf(0, at) + 1;
		}
	}

	if ((flags & 2) !== 0) {
		at += 2;
	}

	return gzip.subarray(at);
}

// A package's published tarball, gzipped, as its files. Its deflate stream is inflated without the gzip's CRC32, which
// a warm lint of ESLint's config spends 8% of its time on: the tarball came from the registry over HTTPS, and the store
// it's read from never changes a record's bytes.
export function unpack(tarball: Uint8Array): Map<string, Uint8Array> {
	return untar(pako.inflateRaw(deflated(tarball)));
}
