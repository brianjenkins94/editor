import type { Bablr } from "../bablr";

// BABLR for a test of what's kept on its spans (workbench/runs/index.ts): a statement's span is its code. Its real parse is
// its own to test (F-49).
export const codeSpans = {
	"refer": async (source: string, file: string, ranges: { "start": number; "end": number }[]) => Promise.resolve({ "refs": ranges.map(({ start, end }) => ({ "span": "code:" + source.slice(start, end), "key": "bablr1", "file": file })) })
} as unknown as Bablr;
