// Bytes as just-bash carries them: a string, a character each.

export function toBytes(text: string): Uint8Array {
	return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

export function fromBytes(bytes: Uint8Array): string {
	let text = "";

	for (let at = 0; at < bytes.length; at += 8192) {
		text += String.fromCharCode(...bytes.subarray(at, at + 8192));
	}

	return text;
}
