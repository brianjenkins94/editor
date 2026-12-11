import { isEntry } from "@brianjenkins94/util/env";

const OSC = "\x1B]633;";
const BEL = "\x07";

function escape(value: string): string {
	return value.replaceAll(/[\\;\x00-\x20]/gu, (char) => (char === "\\"
		? "\\\\"
		: `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`));
}

export const promptStart = (): string => `${OSC}A${BEL}`;

export const commandStart = (): string => `${OSC}B${BEL}`;

export const commandLine = (line: string): string => `${OSC}E;${escape(line)}${BEL}`;

export const commandExecuted = (): string => `${OSC}C${BEL}`;

export function commandFinished(exitCode?: number): string {
	return `${OSC}D${exitCode === undefined
		? ""
		: ";" + exitCode}${BEL}`;
}

export const FINISHED = /\u001B\]633;D;(?<code>\d+)\u0007/u;

export const workingDirectory = (cwd: string): string => `${OSC}P;Cwd=${escape(cwd)}${BEL}`;

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// VS Code's own reading of a sequence's value (shellIntegrationAddon.ts, deserializeVSCodeOscMessage).
	const read = (sequence: string, prefix: string) => {
		assert.ok(sequence.startsWith(OSC + prefix) && sequence.endsWith(BEL));

		return sequence.slice((OSC + prefix).length, -1).replaceAll(/\\(\\|x([0-9a-f]{2}))/giu, (_, op: string, hex: string | undefined) => (hex === undefined
			? op
			: String.fromCharCode(Number.parseInt(hex, 16))));
	};

	// A command line reaches VS Code as it was typed, separators, backslashes and spaces too, and so does where it ran.
	const typed = "echo \"a;b\" | sed 's/\\\\/x/' && cd 'my dir'\t# done";

	assert.equal(read(commandLine(typed), "E;"), typed);
	assert.equal(read(workingDirectory("/workspace/my app"), "P;Cwd="), "/workspace/my app");

	// A command finishes with its exit code, or none when it has none.
	assert.equal(commandFinished(130), "\x1B]633;D;130\x07");
	assert.equal(commandFinished(), "\x1B]633;D\x07");
}
