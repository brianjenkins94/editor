// What a page's socket and the run's server it reaches say, on the server's channel (run/sockets.ts).
export type FromPage = { "id": string } & ({ "open": string; "protocols": string[] } | { "send": string | ArrayBuffer | ArrayBufferView<ArrayBuffer> } | { "close": [code?: number, reason?: string] });
export type ToPage = { "to": string } & ({ "opened": string } | { "data": string | ArrayBuffer } | { "closed": CloseEventInit });

// What the service worker answers a call with: whether it's let through, or the channel and the path that reach the
// run's server it's to.
export interface Answered { "allow"?: boolean; "served"?: { "channel": string; "path": string } }

// (its source goes in a preview's page, so it holds all it uses)
export function installSocketGate(endpoint: string): void {
	const decided = async (capability: string, resource: string): Promise<Answered> => fetch(endpoint, { "method": "POST", "body": JSON.stringify({ "capability": capability, "resource": resource }) }).then(async (response) => response.json() as Promise<Answered>).catch(() => ({}));
	const Real = globalThis.WebSocket;
	const EVENTS = ["open", "message", "error", "close"] as const;

	// A socket to a server of the tab's runs, which no socket of the browser's reaches.
	class ServedSocket extends EventTarget {
		public readyState = 0;
		public protocol = "";
		public readonly extensions = "";
		public readonly bufferedAmount = 0;
		public binaryType: BinaryType = "blob";
		private readonly id = crypto.randomUUID();
		private readonly channel: BroadcastChannel;

		public constructor({ channel, path }: Answered["served"], protocols: string[]) {
			super();
			this.channel = new BroadcastChannel(channel);
			this.channel.onmessage = ({ data }: MessageEvent<ToPage>) => {
				if (data.to !== this.id) {
					return;
				}

				if ("opened" in data) {
					this.readyState = 1;
					this.protocol = data.opened;
					this.dispatchEvent(new Event("open"));
				} else if ("data" in data) {
					this.dispatchEvent(new MessageEvent("message", {
						"data": typeof data.data !== "string" && this.binaryType === "blob"
							? new Blob([data.data])
							: data.data
					}));
				} else if ("closed" in data) {
					this.end(data.closed);
				}
			};
			addEventListener("pagehide", () => {
				this.close();
			}, { "once": true });
			this.say({ "open": path, "protocols": protocols });
			// (granted at once where nothing serves it, else when its server or its run is gone)
			void navigator.locks.request(channel, { "mode": "shared" }, () => {
				this.end({ "code": 1006, "wasClean": false });
			});
		}

		public send(data: Parameters<WebSocket["send"]>[0]): void {
			if (data instanceof Blob) {
				throw new Error("Sending a Blob over a WebSocket is not yet implemented.");
			}

			this.say({ "send": data });
		}

		public close(...asked: [code?: number, reason?: string]): void {
			if (this.readyState < 2) {
				this.readyState = 2;
				this.say({ "close": asked });
			}
		}

		private say(message: FromPage extends infer Each ? Each extends { "id": string } ? Omit<Each, "id"> : never : never): void {
			this.channel.postMessage({ ...message, "id": this.id });
		}

		private end(how: CloseEventInit): void {
			if (this.readyState === 3) {
				return;
			}

			this.readyState = 3;
			this.channel.close();

			if (how.wasClean !== true) {
				this.dispatchEvent(new Event("error"));
			}

			this.dispatchEvent(new CloseEvent("close", how));
		}
	}

	class GatedSocket extends EventTarget {
		public static readonly CONNECTING = 0;
		public static readonly OPEN = 1;
		public static readonly CLOSING = 2;
		public static readonly CLOSED = 3;

		public readonly CONNECTING = 0;
		public readonly OPEN = 1;
		public readonly CLOSING = 2;
		public readonly CLOSED = 3;
		public readonly url: string;
		public onopen: ((event: Event) => void) | null = null;
		public onmessage: ((event: Event) => void) | null = null;
		public onerror: ((event: Event) => void) | null = null;
		public onclose: ((event: Event) => void) | null = null;
		private real: WebSocket | ServedSocket | undefined;
		private refused = false;
		private closedEarly = false;
		private type: BinaryType = "blob";
		private readonly kept: Parameters<WebSocket["send"]>[0][] = [];

		public constructor(url: string, protocols?: string | string[]) {
			super();
			this.url = url;
			void decided("net.ws", url).then(({ allow, served }) => {
				if (this.closedEarly) {
					return;
				}

				if (served === undefined && allow !== true) {
					this.refused = true;
					this.tell(new Event("error"));
					this.tell(new CloseEvent("close", { "code": 1006, "reason": "refused by the policy", "wasClean": false }));

					return;
				}

				const real = served === undefined
					? new Real(url, protocols)
					: new ServedSocket(served, [protocols ?? []].flat());

				real.binaryType = this.type;
				this.real = real;

				for (const name of EVENTS) {
					real.addEventListener(name, (event: Event) => {
						if (name === "open") {
							for (const data of this.kept.splice(0)) {
								real.send(data);
							}
						}

						this.tell(event instanceof MessageEvent ? new MessageEvent("message", { "data": event.data as unknown, "origin": event.origin }) : event instanceof CloseEvent ? new CloseEvent("close", { "code": event.code, "reason": event.reason, "wasClean": event.wasClean }) : new Event(name));
					});
				}
			});
		}

		public get readyState(): number {
			return this.real?.readyState ?? (this.refused || this.closedEarly ? 3 : 0);
		}

		public get protocol(): string {
			return this.real?.protocol ?? "";
		}

		public get extensions(): string {
			return this.real?.extensions ?? "";
		}

		public get bufferedAmount(): number {
			return this.real?.bufferedAmount ?? 0;
		}

		public get binaryType(): BinaryType {
			return this.real?.binaryType ?? this.type;
		}

		public set binaryType(type: BinaryType) {
			this.type = type;

			if (this.real !== undefined) {
				this.real.binaryType = type;
			}
		}

		public send(data: Parameters<WebSocket["send"]>[0]): void {
			if (this.real?.readyState === 1) {
				this.real.send(data);
			} else {
				this.kept.push(data);
			}
		}

		public close(code?: number, reason?: string): void {
			if (this.real === undefined) {
				this.closedEarly = true;
			} else {
				this.real.close(code, reason);
			}
		}

		private tell(event: Event): void {
			this.dispatchEvent(event);
			(this[`on${event.type}` as "onopen"])?.(event);
		}
	}

	globalThis.WebSocket = new Proxy(Real, {
		construct(_target, [url, protocols]: [string | URL, (string | string[])?]) {
			return new GatedSocket(new URL(url, location.href).href.replace(/^http/u, "ws"), protocols);
		}
	});

	if (globalThis.RTCPeerConnection !== undefined) {
		const proto = globalThis.RTCPeerConnection.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;

		for (const name of ["createOffer", "createAnswer"]) {
			const real = proto[name]!;

			proto[name] = async function(this: RTCPeerConnection, ...args: unknown[]): Promise<unknown> {
				if ((await decided("net.webrtc", "")).allow !== true) {
					throw new DOMException("refused by the policy", "NotAllowedError");
				}

				return real.apply(this, args);
			};
		}
	}
}
