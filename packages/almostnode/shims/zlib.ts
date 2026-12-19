import zlib from "node:zlib";

// (a program's zlib is Node's, which a browser build takes from util's port, but for brotli: the port leaves it a stub,
// and here it's brotli-wasm, a whole buffer at a time, and synchronous only once an asynchronous call has loaded it)

// Brotli WASM instance - loaded lazily
interface BrotliModule { "compress": (data: Uint8Array) => Uint8Array; "decompress": (data: Uint8Array) => Uint8Array }
let brotliModule: BrotliModule | null = null;
let brotliLoadPromise: Promise<BrotliModule | null> | null = null;

async function loadBrotli(): Promise<BrotliModule | null> {
	if (brotliModule) {
		return brotliModule;
	}

	if (brotliLoadPromise === null) {
		brotliLoadPromise = (async () => {
			try {
        // Dynamic import - brotli-wasm handles environment detection automatically
        // In Node.js: returns sync module
        // In browser: returns promise that resolves after WASM init
				const brotliWasmModule = await import("brotli-wasm");

        // The default export is a promise that resolves to the module
				brotliModule = await brotliWasmModule.default;
				console.log("[zlib] brotli-wasm loaded successfully");

				return brotliModule;
			} catch (error) {
				console.error("[zlib] Failed to load brotli-wasm:", error);

				return null;
			}
		})();
	}

	return brotliLoadPromise;
}

type Answered = (error: Error | null, result: Buffer) => void;

function bytesOf(buffer: Buffer | string): Buffer {
	return typeof buffer === "string"
		? Buffer.from(buffer)
		: buffer;
}

// What `work` makes, or how it failed, to `callback`.
function answer(callback: Answered, work: () => Uint8Array): void {
	try {
		callback(null, Buffer.from(work()));
	} catch (error) {
		callback(error as Error, Buffer.alloc(0));
	}
}

// What `work` makes with brotli-wasm once it's loaded, to the callback (`options` itself, when no options are given).
function withBrotli(options: unknown, callback: Answered, work: (brotli: BrotliModule) => Uint8Array): void {
	const answered = typeof options === "function"
		? options as Answered
		: callback;

	loadBrotli().then((brotli) => {
		if (!brotli) {
			answered(new Error("Brotli WASM failed to load"), Buffer.alloc(0));

			return;
		}

		answer(answered, () => work(brotli));
	}).catch((error: unknown) => {
		answered(error as Error, Buffer.alloc(0));
	});
}

// Brotli compression using brotli-wasm
export function brotliCompress(buffer: Buffer | string, options: unknown, callback?: Answered): void {
	withBrotli(options, callback, (brotli) => brotli.compress(new Uint8Array(bytesOf(buffer))));
}

export function brotliDecompress(buffer: Buffer, options: unknown, callback?: Answered): void {
	withBrotli(options, callback, (brotli) => brotli.decompress(new Uint8Array(buffer)));
}

export function brotliCompressSync(buffer: Buffer | string, _options?: unknown): Buffer {
	if (!brotliModule) {
		throw new Error("Brotli WASM not loaded. Call brotliCompress first to initialize.");
	}

	const input = bytesOf(buffer);

	return Buffer.from(brotliModule.compress(new Uint8Array(input)));
}

export function brotliDecompressSync(buffer: Buffer, _options?: unknown): Buffer {
	if (!brotliModule) {
		throw new Error("Brotli WASM not loaded. Call brotliDecompress first to initialize.");
	}

	return Buffer.from(brotliModule.decompress(new Uint8Array(buffer)));
}

export * from "node:zlib";

const shim = Object.defineProperties({}, {
	...Object.getOwnPropertyDescriptors(zlib),
	"brotliCompress": { "value": brotliCompress, "enumerable": true },
	"brotliDecompress": { "value": brotliDecompress, "enumerable": true },
	"brotliCompressSync": { "value": brotliCompressSync, "enumerable": true },
	"brotliDecompressSync": { "value": brotliDecompressSync, "enumerable": true }
}) as typeof zlib;

export default shim;
