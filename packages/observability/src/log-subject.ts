/**
 * Which context a log record is from: the one its SUBJECT names (`$sys.log.<source>`), not the `context.source` the
 * sender wrote into it. Permissions enforce the subject — a link lets a peer publish only its own `$sys.log.<id>` — so
 * the subject is the part a peer can't lie about; the tag inside the record is data. Collectors tag by subject.
 */
import { isEntry } from "@brianjenkins94/util/env";

/** Reserved observability namespace — records are published on `$sys.log.<source>`; app code must not use it.
 *  A separate-process sink (a Node collector) must use this same value; see @brianjenkins94/debug-mcp. */
export const LOG_SUBJECT = "$sys.log";

/** Where a root sends a linking collector the records it logged before it could receive them (see `logBacklog`) —
 *  one message, an array of LogRecords. Outside `$sys.log.>`, so the root's own collectors never see it. */
export const LOG_BACKLOG = "$sys.backlog.log";

const PREFIX = LOG_SUBJECT + ".";

/** The source a `$sys.log.<source>` subject names, or undefined for another subject. */
export function sourceOfLogSubject(subject: string): string | undefined {
	return subject.startsWith(PREFIX) && subject.length > PREFIX.length
		? subject.slice(PREFIX.length)
		: undefined;
}

/** `record`, tagged with the source its subject names, whatever it claimed (unchanged for another subject). */
export function tagBySubject<T>(record: T, subject: string): T {
	const source = sourceOfLogSubject(subject);

	if (source === undefined || typeof record !== "object" || record === null) {
		return record;
	}

	const { context } = record as { "context"?: Record<string, unknown> };

	return context?.["source"] === source
		? record
		: {
				...record,
				"context": { ...context, "source": source }
			};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// a record is tagged with the source its subject names, whatever it claims
	{
		assert.equal(sourceOfLogSubject("$sys.log.client-0"), "client-0");
		assert.equal(sourceOfLogSubject("$sys.log."), undefined);
		assert.equal(sourceOfLogSubject("$sys.arch.page"), undefined);
		assert.deepEqual(tagBySubject({
			"message": "m",
			"context": { "source": "referee", "tab": "t" }
		}, "$sys.log.client-0"), {
			"message": "m",
			"context": { "source": "client-0", "tab": "t" }
		});
		assert.deepEqual(tagBySubject({ "message": "no context" }, "$sys.log.client-0"), {
			"message": "no context",
			"context": { "source": "client-0" }
		});

		const honest = {
			"context": { "source": "page" }
		};

		assert.equal(tagBySubject(honest, "$sys.log.page"), honest, "an honest record passes as it is");
		assert.equal(tagBySubject("text", "$sys.log.page"), "text");
	}
}
