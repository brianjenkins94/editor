import type { Transport } from ".";

const ASK_EVERY = 250;
const RETRY = 5000;

type Signal = { "description": RTCSessionDescriptionInit } | { "candidate": RTCIceCandidateInit };

// How two ends that aren't linked yet reach each other.
interface Signaling {
	"send": (signal: Signal) => void;
	"listen": (onSignal: (signal: Signal) => void) => () => void;
}

export interface RtcLink {
	"connection": RTCPeerConnection;
	"channel": RTCDataChannel;
	// (with the error that closed it, if one did)
	"closed": Promise<Error | undefined>;
	"close": () => void;
}

export function dataChannelTransport(channel: RTCDataChannel): Transport {
	const held: string[] = [];

	channel.addEventListener("open", function() {
		for (const text of held.splice(0)) {
			channel.send(text);
		}
	});

	return {
		"send": function(message) {
			const text = JSON.stringify(message);

			if (channel.readyState === "connecting") {
				held.push(text);
			} else if (channel.readyState === "open") {
				channel.send(text);
			}
		},
		"listen": function(onMessage) {
			function hear({ data }: MessageEvent<string>) {
				onMessage(JSON.parse(data));
			}

			channel.addEventListener("message", hear);

			return () => {
				channel.removeEventListener("message", hear);
			};
		},
		"onClose": function(onClose) {
			channel.addEventListener("close", onClose);

			return () => {
				channel.removeEventListener("close", onClose);
			};
		}
	};
}

// One end of a link, whose other end is made with the same signaling. One of the two offers.
function linkOverRtc(signaling: Signaling, offers: boolean, config: RTCConfiguration = {}): RtcLink {
	const connection = new RTCPeerConnection(config);
	// (each end makes the same one, so each has it from the start)
	const channel = connection.createDataChannel("hub", { "negotiated": true, "id": 0 });
	const { "promise": closed, resolve } = Promise.withResolvers<Error | undefined>();
	let heard = Promise.resolve();

	async function describe(description: RTCSessionDescriptionInit) {
		await connection.setLocalDescription(description);
		signaling.send({
			"description": connection.localDescription.toJSON()
		});
	}

	async function hear(signal: Signal) {
		if ("candidate" in signal) {
			await connection.addIceCandidate(signal.candidate);
		} else {
			await connection.setRemoteDescription(signal.description);

			if (signal.description.type === "offer") {
				await describe(await connection.createAnswer());
			}
		}
	}

	// (each waits for the one before, as a candidate can't be added until its description is)
	const stopListening = signaling.listen(function(signal) {
		heard = heard.then(async () => hear(signal)).catch(close);
	});

	function close(error?: Error) {
		stopListening();
		connection.close();
		resolve(error);
	}

	connection.addEventListener("icecandidate", function({ candidate }) {
		if (candidate !== null) {
			signaling.send({
				"candidate": candidate.toJSON()
			});
		}
	});
	connection.addEventListener("connectionstatechange", function() {
		if (connection.connectionState === "failed") {
			close(new Error("The connection failed."));
		}
	});
	channel.addEventListener("close", function() {
		close();
	});

	if (offers) {
		heard = connection.createOffer().then(describe).catch(close);
	}

	return {
		"connection": connection,
		"channel": channel,
		"closed": closed,
		"close": () => { close(); }
	};
}

type Said = { "asks": string } | { "hosts": true } | { "link": string; "to": "guest" | "host"; "signal": Signal };

interface LobbyOptions {
	// This page is the host now. It was a guest until then, unless it was the first here.
	"onHost": () => void;
	// A link to the host, or as the host, to a guest. Each is still to open.
	"onLink": (link: RtcLink, to: "guest" | "host") => void;
}

// The pages of one browser that join by the same name, each linked to one of them, the host. When the host's page goes, the
// next hosts, and the rest link to it. No server introduces them.
export function joinLobby(name: string, { onHost, onLink }: LobbyOptions) {
	const lobby = new BroadcastChannel(name);
	const links = new Set<RtcLink>();
	const met = new Set<string>();
	let hosting = false;

	function say(said: Said) {
		lobby.postMessage(said);
	}

	function hear(onSaid: (said: Said) => void) {
		function listener({ data }: MessageEvent<Said>) {
			onSaid(data);
		}

		lobby.addEventListener("message", listener);

		return () => {
			lobby.removeEventListener("message", listener);
		};
	}

	function open(id: string, to: "guest" | "host"): RtcLink {
		const link = linkOverRtc({
			"send": (signal) => {
				say({ "link": id, "to": to, "signal": signal });
			},
			"listen": (onSignal) => hear(function(said) {
				if ("signal" in said && said.link === id && said.to !== to) {
					onSignal(said.signal);
				}
			})
		}, to === "guest");

		links.add(link);
		void link.closed.then(() => links.delete(link));
		onLink(link, to);

		return link;
	}

	function host() {
		hosting = true;

		for (const link of links) {
			link.close();
		}

		hear(function(said) {
			if ("asks" in said && !met.has(said.asks)) {
				met.add(said.asks);
				void open(said.asks, "guest").closed.then(function() {
					// (one that was refused is asked again, and not at once)
					setTimeout(() => met.delete(said.asks), RETRY);
				});
			}
		});
		say({ "hosts": true });
		onHost();
	}

	async function join() {
		for (;;) {
			if (hosting) {
				return;
			}

			const id = crypto.randomUUID();
			const link = open(id, "host");
			const asking = setInterval(say, ASK_EVERY, { "asks": id });
			const stop = hear(function(said) {
				if ("signal" in said && said.link === id) {
					clearInterval(asking);
				} else if ("hosts" in said) {
					link.close();
				}
			});

			say({ "asks": id });

			const error = await link.closed;

			clearInterval(asking);
			stop();

			if (error !== undefined) {
				await new Promise(function(resolve) {
					setTimeout(resolve, RETRY);
				});
			}
		}
	}

	async function hold() {
		host();
		await new Promise(function() {
			// (held until its page goes)
		});
	}

	void navigator.locks.request(name, { "ifAvailable": true }, async function(lock) {
		if (lock === null) {
			void navigator.locks.request(name, hold);
			void join();
		} else {
			await hold();
		}
	});

	// (so the others needn't wait for the browser to give each connection up)
	addEventListener("pagehide", function() {
		for (const link of links) {
			link.close();
		}
	});
}
