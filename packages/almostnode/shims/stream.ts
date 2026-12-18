import { isEntry } from "@brianjenkins94/util/env";

// A stream's whole content, a Node one or a web one, as stream/consumers reads it.
async function whole(stream: AsyncIterable<unknown>): Promise<Buffer> {
	const chunks: Buffer[] = [];

	for await (const chunk of stream) {
		chunks.push(typeof chunk === "string"
			? Buffer.from(chunk)
			: Buffer.from(chunk as Uint8Array));
	}

	return Buffer.concat(chunks);
}

// stream/consumers, which readable-stream, the editor's node:stream, doesn't have
export const consumers = {
	"buffer": whole,
	"arrayBuffer": async (stream: AsyncIterable<unknown>): Promise<ArrayBuffer> => {
		const read = await whole(stream);

		return read.buffer.slice(read.byteOffset, read.byteOffset + read.byteLength) as ArrayBuffer;
	},
	"text": async (stream: AsyncIterable<unknown>): Promise<string> => (await whole(stream)).toString("utf8"),
	"json": async (stream: AsyncIterable<unknown>): Promise<unknown> => JSON.parse((await whole(stream)).toString("utf8")),
	"blob": async (stream: AsyncIterable<unknown>): Promise<Blob> => new Blob([
		new Uint8Array(await whole(stream))
	])
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Readable } = await import("node:stream");

	// stream/consumers reads a Node stream and a web one as Node's does.
	const node = await import("node:stream/consumers");
	const streams = () => {
		const piped = new Readable({
			"read": () => undefined
		});

		piped.push("{\"said\": \"");
		piped.push(Buffer.from("héllo\"}"));
		piped.push(null);

		return [
			piped,
			new Blob(["{\"said\": \"héllo\"}"]).stream()
		];
	};

	for (const [index, stream] of streams().entries()) {
		assert.deepEqual(await consumers.json(stream as AsyncIterable<unknown>), await node.json(streams()[index] as never));
	}

	assert.equal(await consumers.text(streams()[1] as AsyncIterable<unknown>), await node.text(streams()[1] as never));
	assert.equal((await consumers.arrayBuffer(streams()[0] as AsyncIterable<unknown>)).byteLength, 18);
}
