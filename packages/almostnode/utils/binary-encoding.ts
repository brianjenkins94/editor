/**
 * Shared binary encoding utilities.
 * Replaces O(n²) string concatenation patterns used throughout the codebase.
 */

const CHUNK = 8192;

/** Convert Uint8Array to base64 string */
export function uint8ToBase64(bytes: Uint8Array): string {
	const parts: string[] = [];

	for (let offset = 0; offset < bytes.length; offset += CHUNK) {
		parts.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + CHUNK))));
	}

	return btoa(parts.join(""));
}

/** Convert Uint8Array to hex string */
export function uint8ToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
