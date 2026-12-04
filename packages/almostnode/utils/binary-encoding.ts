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

/** Convert base64 string to Uint8Array */
export function base64ToUint8(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);

	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}

	return bytes;
}

/** Convert Uint8Array to hex string */
export function uint8ToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Convert Uint8Array to binary (latin1) string */
export function uint8ToBinaryString(bytes: Uint8Array): string {
	const parts: string[] = [];

	for (let offset = 0; offset < bytes.length; offset += CHUNK) {
		parts.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + CHUNK))));
	}

	return parts.join("");
}
