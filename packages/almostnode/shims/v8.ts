/**
 * v8 shim - V8 engine internals are not available in browser
 * Provides stubs for common usage patterns
 */

// Heap statistics stub
export function getHeapStatistics() {
	return {
		"total_heap_size": 0,
		"total_heap_size_executable": 0,
		"total_physical_size": 0,
		"total_available_size": 0,
		"used_heap_size": 0,
		"heap_size_limit": 0,
		"malloced_memory": 0,
		"peak_malloced_memory": 0,
		"does_zap_garbage": 0,
		"number_of_native_contexts": 0,
		"number_of_detached_contexts": 0
	};
}

export function getHeapSpaceStatistics() {
	return [];
}

export function getHeapCodeStatistics() {
	return {
		"code_and_metadata_size": 0,
		"bytecode_and_metadata_size": 0,
		"external_script_source_size": 0
	};
}

export function getHeapSnapshot() {
	return null;
}

export function writeHeapSnapshot() {
	return "";
}

export function setFlagsFromString(_flags: string) {
  // No-op
}

export function takeCoverage() {
  // No-op
}

export function stopCoverage() {
  // No-op
}

// Serialization (basic stubs)
export function serialize(value: unknown): Buffer {
	const json = JSON.stringify(value);

	return Buffer.from(json);
}

export function deserialize(buffer: Buffer): unknown {
	return JSON.parse(buffer.toString());
}

/* eslint-disable ts/class-methods-use-this -- Node's API has these as instance methods. */
export class Serializer {
	public writeHeader() {
		// (serialize() writes JSON, which has no header)
	}

	public writeValue(_value: unknown) {
		// (a stub: nothing is serialized)
	}

	public releaseBuffer(): Buffer {
		return Buffer.from("");
	}
}

export class Deserializer {
	public constructor(_buffer: Buffer) {
		// (a stub: nothing is deserialized)
	}

	public readHeader(): boolean {
		return true;
	}

	public readValue(): unknown {
		return null;
	}
}
/* eslint-enable ts/class-methods-use-this */

export class DefaultSerializer extends Serializer {}
export class DefaultDeserializer extends Deserializer {}

// Promise hooks (stubs)
export function promiseHooks() {
	return {
		"onInit": () => {
			// (no promise hooks run in the browser)
		},
		"onSettled": () => {
			// (no promise hooks run in the browser)
		},
		"onBefore": () => {
			// (no promise hooks run in the browser)
		},
		"onAfter": () => {
			// (no promise hooks run in the browser)
		},
		"createHook": () => ({
			"enable": () => {
				// (no promise hooks run in the browser)
			},
			"disable": () => {
				// (no promise hooks run in the browser)
			}
		})
	};
}

export default {
	"getHeapStatistics": getHeapStatistics,
	"getHeapSpaceStatistics": getHeapSpaceStatistics,
	"getHeapCodeStatistics": getHeapCodeStatistics,
	"getHeapSnapshot": getHeapSnapshot,
	"writeHeapSnapshot": writeHeapSnapshot,
	"setFlagsFromString": setFlagsFromString,
	"takeCoverage": takeCoverage,
	"stopCoverage": stopCoverage,
	"serialize": serialize,
	"deserialize": deserialize,
	"Serializer": Serializer,
	"Deserializer": Deserializer,
	"DefaultSerializer": DefaultSerializer,
	"DefaultDeserializer": DefaultDeserializer,
	"promiseHooks": promiseHooks
};
