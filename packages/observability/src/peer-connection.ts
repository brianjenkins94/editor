import type { Logger } from "@brianjenkins94/util/logger";
import type { MetricsReporter } from "./metrics";
import { isEntry } from "@brianjenkins94/util/env";

export interface WatchPeerConnectionOptions {
	"name": string;
	"log": Logger;
	"metrics": MetricsReporter;
	"channel"?: () => RTCDataChannel | undefined;
}

// (Firefox names no pair on its transport)
function pairInUse(report: RTCStatsReport): RTCIceCandidatePairStats | undefined {
	let pair: RTCIceCandidatePairStats | undefined;

	report.forEach(function(stats) {
		if (stats.type === "transport" && stats.selectedCandidatePairId !== undefined) {
			pair = report.get(stats.selectedCandidatePairId);
		} else if (stats.type === "candidate-pair" && stats.nominated === true && stats.state === "succeeded") {
			pair ??= stats;
		}
	});

	return pair;
}

// Says each state a peer connection comes to, and why it failed where the browser knows, and measures it while its metrics
// are read. The caller stops it as the connection closes, which a connection doesn't tell the page that closed it, with the
// error that closed it if one did.
export function watchPeerConnection(connection: RTCPeerConnection, { name, log, metrics, channel }: WatchPeerConnectionOptions): (error?: Error) => void {
	const errors = new Set<string>();
	let before: RTCIceCandidatePairStats | undefined;
	let reading: Record<string, number> | undefined;
	let measuring = false;

	function say() {
		if (connection.connectionState === "failed") {
			log.warn(`${name} failed`, {
				"errors": [...errors]
			});
		} else {
			log.info(`${name} ${connection.connectionState}`);
		}
	}

	function keep({ errorCode, errorText, url }: RTCPeerConnectionIceErrorEvent) {
		errors.add(`${String(errorCode)} ${url} ${errorText}`.trim());
	}

	async function measure() {
		const pair = pairInUse(await connection.getStats());

		reading = undefined;

		if (pair !== undefined) {
			reading = {};

			if (pair.currentRoundTripTime !== undefined) {
				reading["roundTripMs"] = pair.currentRoundTripTime * 1000;
			}

			if (before?.id === pair.id && pair.timestamp > before.timestamp) {
				const seconds = (pair.timestamp - before.timestamp) / 1000;

				reading["sentBytesPerS"] = (pair.bytesSent - before.bytesSent) / seconds;
				reading["receivedBytesPerS"] = (pair.bytesReceived - before.bytesReceived) / seconds;
			}
		}

		before = pair;
	}

	// (the browser answers later, so each reading is the one asked for by the last)
	const removeGauge = metrics.gauge(name, function() {
		const waiting = channel?.()?.bufferedAmount;

		if (!measuring) {
			measuring = true;
			void measure().catch(function() {
				reading = undefined;
			}).finally(function() {
				measuring = false;
			});
		}

		return waiting === undefined
			? reading
			: { ...reading, "waitingBytes": waiting };
	});

	connection.addEventListener("connectionstatechange", say);
	connection.addEventListener("icecandidateerror", keep);
	say();

	return function(error) {
		connection.removeEventListener("connectionstatechange", say);
		connection.removeEventListener("icecandidateerror", keep);
		removeGauge();

		if (error === undefined) {
			log.info(`${name} closed`);
		} else {
			log.warn(`${name} closed: ${error.message}`, {
				"errors": [...errors]
			});
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const { METRICS_SUBJECT, reportMetrics } = await import("./metrics");

	// (Node has no peer connections: this one says what a browser's does)
	const connection = Object.assign(new EventTarget(), {
		"connectionState": "new",
		"getStats": function() {
			const timestamp = performance.now();

			return Promise.resolve(new Map<string, object>([
				[
					"other",
					{
						"id": "other",
						"type": "candidate-pair",
						"nominated": false,
						"state": "failed"
					}
				],
				[
					"pair",
					{
						"id": "pair",
						"type": "candidate-pair",
						"nominated": true,
						"state": "succeeded",
						"timestamp": timestamp,
						"currentRoundTripTime": 0.025,
						"bytesSent": timestamp * 2,
						"bytesReceived": timestamp
					}
				],
				[
					"transport",
					{ "id": "transport", "type": "transport", "selectedCandidatePairId": "pair" }
				]
			]));
		}
	});
	const said: [string, string, unknown?][] = [];
	const log = {
		"info": (message: string) => said.push(["info", message]),
		"warn": (message: string, attrs: unknown) => said.push(["warn", message, attrs])
	} as unknown as Logger;
	const hub = createHub({ "id": "page" });
	const metrics = reportMetrics(hub, { "source": "rts", "intervalMs": 20 });
	const readings: Record<string, number>[] = [];

	function become(state: string) {
		connection.connectionState = state;
		connection.dispatchEvent(new Event("connectionstatechange"));
	}

	hub.subscribe(`${METRICS_SUBJECT}.rts`, (data) => readings.push((data as { "values": Record<string, number> }).values));

	const stop = watchPeerConnection(connection as unknown as RTCPeerConnection, {
		"name": "guest",
		"log": log,
		"metrics": metrics,
		"channel": () => ({ "bufferedAmount": 7 }) as RTCDataChannel
	});

	try {
		become("connecting");
		become("connected");
		await until("a reading with its rates", () => readings.some((values) => values["guest.sentBytesPerS"] !== undefined));

		const last = readings.at(-1);

		assert.equal(last["guest.roundTripMs"], 25);
		assert.equal(last["guest.waitingBytes"], 7);
		assert.ok(Math.abs(last["guest.sentBytesPerS"] - 2000) < 1 && Math.abs(last["guest.receivedBytesPerS"] - 1000) < 1);

		connection.dispatchEvent(Object.assign(new Event("icecandidateerror"), { "errorCode": 701, "errorText": "Timed out.", "url": "stun:example.com" }));
		become("failed");
		stop();
		become("connected");
		assert.deepEqual(said, [
			["info", "guest new"],
			["info", "guest connecting"],
			["info", "guest connected"],
			[
				"warn",
				"guest failed",
				{
					"errors": ["701 stun:example.com Timed out."]
				}
			],
			["info", "guest closed"]
		]);
		assert.deepEqual(metrics.sample().values, {}, "a closed one is no longer measured");
	} finally {
		metrics.dispose();
	}
}
