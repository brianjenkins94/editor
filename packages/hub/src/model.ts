import type { Hub, LinkPermissions } from ".";
import { isEntry } from "@brianjenkins94/util/env";
import { createHub, pipe } from ".";

// What the README promises, as a reference router a few lines long: a message published on hub H on subject S reaches
// handler (G, pattern) exactly once if the pattern matches S and every hop of the tree path H → G lets S through (the
// sending end's `subscribe` allows it, the receiving end's `publish` allows it, and no hub on the way joins two
// non-transit links), and reaches nothing else. `interested` on H says whether a message on S would reach anything.

// NATS matching, written out: `*` is one token, `>` one or more, and only last.
function refMatches(pattern: string, subject: string): boolean {
	const patternTokens = pattern.split(".");
	const subjectTokens = subject.split(".");

	function from(at: number, to: number): boolean {
		if (at === patternTokens.length) {
			return to === subjectTokens.length;
		}

		if (patternTokens[at] === ">") {
			return to < subjectTokens.length;
		}

		return to < subjectTokens.length && (patternTokens[at] === "*" || patternTokens[at] === subjectTokens[to]) && from(at + 1, to + 1);
	}

	return from(0, 0);
}

const allows = (patterns: string[] | undefined, subject: string): boolean => patterns === undefined || patterns.some((pattern) => refMatches(pattern, subject));

// One hub's end of a link: its options for it.
interface End { "transit": boolean; "permissions"?: LinkPermissions }

// `ends[x].get(y)` is x's end of its link to y.
interface World {
	"hubs": Hub[];
	"ends": Map<number, End>[];
	"handlers": { "id": number; "hub": number; "pattern": string; "unsubscribe": () => void }[];
	"unlinks": Map<string, () => void>;
}

// The hubs from `from` to `to` along the tree, or undefined if they aren't connected.
function path(world: World, from: number, to: number): number[] | undefined {
	const previous = new Map<number, number>([
		[from, -1]
	]);
	const queue = [from];

	while (queue.length > 0) {
		const at = queue.shift();

		for (const next of world.ends[at].keys()) {
			if (!previous.has(next)) {
				previous.set(next, at);
				queue.push(next);
			}
		}
	}

	if (!previous.has(to)) {
		return undefined;
	}

	const hops = [to];

	while (hops[0] !== from) {
		hops.unshift(previous.get(hops[0]));
	}

	return hops;
}

function reaches(world: World, from: number, to: number, subject: string): boolean {
	const hops = path(world, from, to);

	return hops?.every(function(at, index) {
		const next = hops[index + 1];
		const previous = hops[index - 1];
		const sends = next === undefined || (allows(world.ends[at].get(next).permissions?.subscribe, subject) && allows(world.ends[next].get(at).permissions?.publish, subject));
		const transits = previous === undefined || next === undefined || world.ends[at].get(previous).transit || world.ends[at].get(next).transit;

		return sends && transits;
	}) ?? false;
}

function expectedHandlers(world: World, from: number, subject: string): number[] {
	return world.handlers.filter((handler) => refMatches(handler.pattern, subject) && reaches(world, from, handler.hub, subject)).map((handler) => handler.id).sort((one, other) => one - other);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// mulberry32: a small seeded PRNG, so a failure replays.
	function rng(seed: number): () => number {
		let state = seed >>> 0;

		return function() {
			state = (state + 0x6D2B79F5) >>> 0;

			let mixed = state;

			mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
			mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

			return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
		};
	}

	const SUBJECTS = ["a", "b"].flatMap((x) => [
		x,
		...["a", "b"].flatMap((y) => [`${x}.${y}`, `${x}.${y}.a`, `${x}.${y}.b`])
	]);

	function generators(random: () => number) {
		const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];

		function pattern(): string {
			const length = 1 + Math.floor(random() * 3);
			const tokens = Array.from({ "length": length }, () => pick(["a", "b", "*"]));

			if (random() < 0.3) {
				tokens[length - 1] = ">";
			}

			return tokens.join(".");
		}

		const list = (): string[] | undefined => (random() < 0.5
			? undefined
			: Array.from({
					"length": Math.floor(random() * 3)
				}, pattern));

		function permissions(): LinkPermissions | undefined {
			if (random() < 0.6) {
				return undefined;
			}

			const [publish, subscribe] = [
				list(),
				list()
			];

			return {
				...publish === undefined
					? {}
					: { "publish": publish },
				...subscribe === undefined
					? {}
					: { "subscribe": subscribe }
			};
		}

		return {
			"pick": pick,
			"pattern": pattern,
			"permissions": permissions,
			"transit": (): boolean => random() >= 0.25
		};
	}

	// Every delivery settles within one macrotask: the pipes deliver on microtasks.
	async function settle(): Promise<void> {
		return new Promise(function(resolve) {
			setImmediate(resolve);
		});
	}

	function describe(world: World): string {
		const edges = world.ends.flatMap((ends, x) => [...ends].filter(([y]) => x < y).map(([y, end]) => `h${x}${JSON.stringify(end)} ⇄ h${y}${JSON.stringify(world.ends[y].get(x))}`));
		const handlers = world.handlers.map((handler) => `#${handler.id} h${handler.hub} ${handler.pattern}`);

		return `links:\n  ${edges.length > 0
			? edges.join("\n  ")
			: "(none)"}\nhandlers:\n  ${handlers.length > 0
			? handlers.join("\n  ")
			: "(none)"}`;
	}

	const delivered: number[] = [];

	async function check(world: World, random: () => number, stage: string, context: () => string): Promise<void> {
		await settle();

		for (const [index, hub] of world.hubs.entries()) {
			for (const subject of SUBJECTS) {
				const expected = expectedHandlers(world, index, subject).length > 0;

				assert.equal(hub.interested(subject), expected, `${stage}: h${index}.interested("${subject}") should be ${expected}\n${context()}`);
			}
		}

		const { pick } = generators(random);

		for (let round = 0; round < 6; round += 1) {
			const from = Math.floor(random() * world.hubs.length);
			const subject = pick(SUBJECTS);

			delivered.length = 0;
			world.hubs[from].publish(subject);
			await settle();

			assert.deepEqual([...delivered].sort((one, other) => one - other), expectedHandlers(world, from, subject), `${stage}: h${from} publishing "${subject}", delivered to handlers (exactly once each)\n${context()}`);
		}
	}

	// A random tree of hubs, random subscriptions, permissions at either end of each link, and non-transit links,
	// checked after it's built and after each random change: unsubscribing, subscribing, permit(), unlinking.
	async function runWorld(seed: number): Promise<void> {
		const random = rng(seed);
		const gen = generators(random);
		const size = 2 + Math.floor(random() * 5);
		const world: World = {
			"hubs": [],
			"ends": [],
			"handlers": [],
			"unlinks": new Map()
		};
		let nextHandler = 0;
		const context = (): string => `seed ${seed}\n${describe(world)}`;

		function subscribe(hub: number): void {
			const id = nextHandler;
			const pattern = gen.pattern();

			nextHandler += 1;
			world.handlers.push({
				"id": id,
				"hub": hub,
				"pattern": pattern,
				"unsubscribe": world.hubs[hub].subscribe(pattern, () => { delivered.push(id); })
			});
		}

		for (let index = 0; index < size; index += 1) {
			world.hubs.push(createHub({ "id": "h" + index }));
			world.ends.push(new Map());
		}

		// Each hub after the first links to one before it.
		for (let child = 1; child < size; child += 1) {
			const parent = Math.floor(random() * child);
			const [up, down] = pipe({
				"schedule": (deliver) => { queueMicrotask(deliver); }
			});
			const childEnd: End = {
				"transit": gen.transit(),
				"permissions": gen.permissions()
			};
			const parentEnd: End = {
				"transit": gen.transit(),
				"permissions": gen.permissions()
			};

			world.ends[child].set(parent, childEnd);
			world.ends[parent].set(child, parentEnd);

			const unlinkChild = world.hubs[child].link(up, childEnd);
			const unlinkParent = world.hubs[parent].link(down, parentEnd);

			world.unlinks.set(`${child}|${parent}`, function() {
				unlinkChild();
				unlinkParent();
			});
		}

		for (let count = 1 + Math.floor(random() * 6); count > 0; count -= 1) {
			subscribe(Math.floor(random() * size));
		}

		await check(world, random, "built", context);

		world.handlers = world.handlers.filter(function(handler) {
			if (random() < 0.5) {
				handler.unsubscribe();

				return false;
			}

			return true;
		});

		for (let count = Math.floor(random() * 3); count > 0; count -= 1) {
			subscribe(Math.floor(random() * size));
		}

		await check(world, random, "after (un)subscribing", context);

		// A link's permissions change, as when a player is seated.
		const at = Math.floor(random() * size);
		const peers = [
			...world.ends[at].keys()
		];

		if (peers.length > 0) {
			const peer = gen.pick(peers);
			const permissions = gen.permissions();

			world.hubs[at].permit("h" + peer, permissions);
			world.ends[at].set(peer, {
				...world.ends[at].get(peer),
				"permissions": permissions
			});
			await check(world, random, `after h${at}.permit("h${peer}")`, context);
		}

		// A link goes, and the tree splits in two.
		if (world.unlinks.size > 0) {
			const key = gen.pick([
				...world.unlinks.keys()
			]);
			const [child, parent] = key.split("|").map(Number);

			world.unlinks.get(key)();
			world.unlinks.delete(key);
			world.ends[child].delete(parent);
			world.ends[parent].delete(child);
			await check(world, random, `after unlinking h${child} ⇄ h${parent}`, context);
		}

		for (const handler of world.handlers) {
			handler.unsubscribe();
		}

		for (const unlink of world.unlinks.values()) {
			unlink();
		}
	}

	// The reference matcher is NATS matching.
	assert.ok(refMatches("a.*", "a.b") && refMatches("a.>", "a.b.a") && refMatches(">", "b"));
	assert.ok(!refMatches("a.*", "a.b.a") && !refMatches("a.>", "a") && !refMatches("a.b", "a.a"));

	// Hub routes as the reference does. A failure prints its seed, and `HUB_MODEL_SEED=<seed>` replays it.
	const replay = process.env["HUB_MODEL_SEED"];
	const seeds = replay === undefined
		? Array.from({ "length": 1000 }, (_, index) => index + 1)
		: [
				Number(replay)
			];

	for (const seed of seeds) {
		await runWorld(seed);
	}
}
