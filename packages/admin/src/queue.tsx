/**
 * The Queue page (packages/api/README.md, *The queue*): what was found that someone should look into — a new error
 * group, the week's review of agents' tool use — open until it's closed with what was done about it. `queue:read`;
 * closing one, `queue:close` (the owner's).
 */
import { useContext, useState } from "preact/hooks";
import { submit } from "./session";
import { Loading, Permissions, Table, useRead, ViewSelect, When } from "./ui";

export interface Item { "id": number; "at": number; "kind": "error" | "agent-use"; "ref": string | null; "title": string; "detail": string | null; "closedAt": number | null; "closedBy": string | null; "outcome": string | null }

const KIND: Record<Item["kind"], string> = { "error": "New error", "agent-use": "Agents' tool use" };

function Lines({ text }: { "text": string | null }) {
	return text === null ? null : <span class="wa-color-text-quiet">{text.split("\n").flatMap((line, index) => (index === 0 ? [line] : [<br key={index} />, line]))}</span>;
}

/** One open item's close: what was done about it, said. */
function Close({ item, onClosed }: { "item": Item; "onClosed": () => void }) {
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | undefined>();

	return (
		<inline-form
			label={`Outcome of ${item.title}`}
			label-hidden
			placeholder="What was done about it"
			action="Close"
			busy={busy}
			problem={problem}
			onsend={({ detail }: CustomEvent<string>) => {
				setBusy(true);
				void submit(`/queue/${String(item.id)}/close`, { "outcome": detail }).then(({ ok, body }) => {
					setBusy(false);

					if (ok) {
						onClosed();
					} else {
						setProblem(body.reason ?? "Couldn't close it.");
					}
				});
			}}
		/>
	);
}

/** The open items, oldest first, or (the address's `?closed=1`) the latest closed, with what was done. */
export function QueuePage({ query }: { "query": URLSearchParams }) {
	const closed = query.get("closed") === "1";
	const canClose = useContext(Permissions).includes("queue:close");
	const [again, setAgain] = useState(0);
	const read = useRead(closed ? "/queue?closed=1" : "/queue", { "again": again });

	return (
		<section class="wa-stack wa-gap-l">
			<heading-row heading="Queue" level={1}>
				<ViewSelect label="Which" value={closed ? "closed" : "open"} views={{ "open": "Open", "closed": "Closed" }} to={(shown) => (shown === "closed" ? "#/queue?closed=1" : "#/queue")} />
				<p>What was found that someone should look into, so it isn't left unnoticed: each new error group as it's first seen, and every week a review of agents' tool use. Each stays open until it's closed with what was done about it. Asked to address the queue, an agent works through these (packages/api, `npm run queue`).</p>
			</heading-row>
			<Loading read={read}>{() => (read.data!.items.length === 0
				? <async-view empty={closed ? "None closed yet" : "Nothing open"} about={closed ? "Each is kept here with what was done about it." : "What's been dealt with is under Closed."} />
				: (
						<Table head={closed ? ["Opened", "What", "Item", "Closed", "Outcome"] : ["Opened", "What", "Item", ...canClose ? ["Close"] : []]}>
							{read.data!.items.map((item) => (
								<tr key={item.id}>
									<td><When at={item.at} /></td>
									<td><wa-badge appearance="outlined" variant={item.kind === "error" ? "danger" : "brand"}>{KIND[item.kind]}</wa-badge></td>
									<td>
										<div class="wa-stack wa-gap-3xs">
											{item.kind === "error" && item.ref !== null ? <a href={`#/errors/${item.ref}`}><strong>{item.title}</strong></a> : <strong>{item.title}</strong>}
											<Lines text={item.detail} />
										</div>
									</td>
									{closed
										? (
												<>
													<td>{item.closedAt === null ? null : <When at={item.closedAt} />}</td>
													<td>{item.outcome}</td>
												</>
											)
										: canClose ? <td><Close item={item} onClosed={() => { setAgain((count) => count + 1); }} /></td> : null}
								</tr>
							))}
						</Table>
					)
			)}</Loading>
		</section>
	);
}
