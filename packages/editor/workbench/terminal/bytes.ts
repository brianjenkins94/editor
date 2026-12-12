import type { ResolvedCommandContext } from "just-bash/browser";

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

// What a pipe or a redirect gives a command as its stdin, as these bytes, or undefined where it has none and reads what's
// typed. (just-bash's ByteString is such a string, typed apart; latin1FromBytes, its way out, isn't in its browser build)
export function pipedIn({ stdin, stdinProvided }: ResolvedCommandContext): string | undefined {
	const bytes = stdin as unknown as string;

	return bytes.length > 0 || stdinProvided === true
		? bytes
		: undefined;
}
