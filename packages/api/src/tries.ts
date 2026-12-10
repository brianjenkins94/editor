// A bucket of tries at a password, a second factor or an action's code: 5, and one back a minute.
export const TRIES = 5;

const TRY_REFILL = 60_000;

// A try from the bucket in `table`'s row matching `where`, read and spent in one statement, so guesses made at once each
// spend their own. Whether there was one to spend.
export async function spendTry(db: D1Database, table: "passwords" | "totp" | "action_codes", where: string, binds: unknown[], now: number): Promise<boolean> {
	const bucket = `min(${String(TRIES)}, tries + (? - tries_at) * 1.0 / ${String(TRY_REFILL)})`;

	return await db.prepare(`UPDATE ${table} SET tries = ${bucket} - 1, tries_at = ? WHERE ${where} AND ${bucket} >= 1 RETURNING tries`).bind(now, now, ...binds, now).first() !== null;
}
