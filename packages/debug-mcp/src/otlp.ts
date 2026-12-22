import type { IncomingMessage, ServerResponse } from "node:http";
import type { HubLogRecord } from "./store";
import { isEntry } from "@brianjenkins94/util/env";
import { answer, bodyOf, fromThisMachine } from "./sessions";

// OTLP/HTTP's JSON encoding (opentelemetry-proto's ExportTraceServiceRequest): what any agent that exports
// OpenTelemetry sends. Its ids are hex, as the logger's are, and its 64-bit numbers are strings.
interface AnyValue {
	"stringValue"?: string;
	"boolValue"?: boolean;
	"intValue"?: string | number;
	"doubleValue"?: number;
	"arrayValue"?: { "values"?: AnyValue[] };
	"kvlistValue"?: { "values"?: KeyValue[] };
}

interface KeyValue { "key": string; "value"?: AnyValue }

interface OtlpSpan {
	"traceId": string;
	"spanId": string;
	"parentSpanId"?: string;
	"name": string;
	"startTimeUnixNano": string | number;
	"endTimeUnixNano": string | number;
	"attributes"?: KeyValue[];
	// 2 is ERROR.
	"status"?: { "code"?: number; "message"?: string };
}

export interface TracesRequest {
	"resourceSpans"?: {
		"resource"?: { "attributes"?: KeyValue[] };
		"scopeSpans"?: { "spans"?: OtlpSpan[] }[];
	}[];
}

export const TRACES_PATH = "/v1/traces";
const STATUS_ERROR = 2;

function valueOf(value: AnyValue | undefined): unknown {
	if (value === undefined) {
		return undefined;
	}

	if (value.arrayValue !== undefined) {
		return (value.arrayValue.values ?? []).map(valueOf);
	}

	if (value.kvlistValue !== undefined) {
		return attributesOf(value.kvlistValue.values);
	}

	if (value.intValue !== undefined) {
		return Number(value.intValue);
	}

	return value.stringValue ?? value.boolValue ?? value.doubleValue;
}

function attributesOf(attributes: KeyValue[] = []): Record<string, unknown> {
	return Object.fromEntries(attributes.map(({ key, value }) => [key, valueOf(value)]));
}

const msOf = (nanos: string | number) => Number(BigInt(nanos) / 1_000_000n);

// Each span as the logger would have logged it: opened, failed if it did, closed. They're filed under `source`, with the
// resource's service.name beside it, so an agent's spans are the agent's whichever agent sent them.
export function recordsOf(request: TracesRequest, source: string): HubLogRecord[] {
	return (request.resourceSpans ?? []).flatMap(function({ resource, scopeSpans }) {
		const service = attributesOf(resource?.attributes)["service.name"];
		const context = { "source": source, ...typeof service === "string" ? { "service": service } : {} };

		return (scopeSpans ?? []).flatMap((scope) => scope.spans ?? []).flatMap(function(span) {
			const ids = { "span": span.name, "spanId": span.spanId, "traceId": span.traceId, ...span.parentSpanId === undefined || span.parentSpanId === "" ? {} : { "parentSpanId": span.parentSpanId }, "context": context, "depth": 0 };
			const started = msOf(span.startTimeUnixNano);
			const ended = msOf(span.endTimeUnixNano);
			const records: HubLogRecord[] = [{ "kind": "span-open", "level": "trace", "message": "span started", "attrs": attributesOf(span.attributes), "time": started, ...ids }];

			if (span.status?.code === STATUS_ERROR) {
				records.push({ "kind": "log", "level": "error", "message": span.status.message ?? "span failed", "attrs": {}, "time": ended, ...ids });
			}

			records.push({ "kind": "span-close", "level": "info", "message": "span finished", "attrs": {}, "time": ended, "durationMs": (Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano))) / 1e6, ...ids });

			return records;
		});
	});
}

// `POST /v1/traces` from a program on this machine, in JSON: each span filed by `file`. False when the request isn't one.
export function otlpReceiver(file: (record: HubLogRecord) => void, source: string) {
	return function(request: IncomingMessage, response: ServerResponse): boolean {
		if (request.url !== TRACES_PATH) {
			return false;
		}

		if (request.method !== "POST" || !fromThisMachine(request)) {
			response.writeHead(request.method === "POST" ? 403 : 405).end();

			return true;
		}

		if (!(request.headers["content-type"] ?? "").startsWith("application/json") || request.headers["content-encoding"] !== undefined) {
			answer(response, 415, { "message": "Only OTLP's JSON encoding, uncompressed, is taken: OTEL_EXPORTER_OTLP_PROTOCOL=http/json." });

			return true;
		}

		bodyOf(request).then(function(body) {
			// (read whole before any is filed, so one it can't read files none)
			for (const record of recordsOf(body as TracesRequest, source)) {
				file(record);
			}

			answer(response, 200, {});
		}).catch(function(error: unknown) {
			answer(response, 400, { "message": String(error) });
		});

		return true;
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const records = recordsOf({
		"resourceSpans": [{
			"resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "codex" } }] },
			"scopeSpans": [{
				"spans": [{
					"traceId": "5b8efff798038103d269b633813fc60c",
					"spanId": "eee19b7ec3c1b174",
					"parentSpanId": "eee19b7ec3c1b173",
					"name": "tool",
					"startTimeUnixNano": "1766340000000000000",
					"endTimeUnixNano": "1766340001250000000",
					"attributes": [{ "key": "tool_name", "value": { "stringValue": "shell" } }, { "key": "exit_code", "value": { "intValue": "1" } }],
					"status": { "code": 2, "message": "exited 1" }
				}]
			}]
		}]
	}, "agent");

	assert.deepEqual(records.map((record) => record.kind), ["span-open", "log", "span-close"]);
	assert.deepEqual(records[0].attrs, { "tool_name": "shell", "exit_code": 1 });
	assert.deepEqual(records[0].context, { "source": "agent", "service": "codex" });
	assert.equal(records[0].time, 1_766_340_000_000);
	assert.equal(records[1].message, "exited 1");
	assert.equal(records[2].durationMs, 1250);
	assert.equal(records[2].parentSpanId, "eee19b7ec3c1b173");

	// One it can't read is refused, and nothing of it's filed.
	{
		const { createServer } = await import("node:http");
		const filed: HubLogRecord[] = [];
		const receive = otlpReceiver((record) => { filed.push(record); }, "agent");
		const server = createServer((request, response) => { receive(request, response); });

		await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });

		const span = { "traceId": "5b8efff798038103d269b633813fc60c", "spanId": "eee19b7ec3c1b174", "name": "tool", "startTimeUnixNano": "1766340000000000000" };
		const send = async (spans: unknown[]) => (await fetch(`http://127.0.0.1:${String((server.address() as { "port": number }).port)}${TRACES_PATH}`, {
			"method": "POST",
			"headers": { "content-type": "application/json" },
			"body": JSON.stringify({ "resourceSpans": [{ "scopeSpans": [{ "spans": spans }] }] })
		})).status;
		const ended = { ...span, "endTimeUnixNano": "1766340001250000000" };

		assert.equal(await send([ended, span]), 400);
		assert.equal(filed.length, 0);
		assert.equal(await send([ended]), 200);
		assert.equal(filed.length, 2);
		server.closeAllConnections();
		server.close();
	}
}
