# @brianjenkins94/hub

A message bus per context (window, frame, worker), linked into a tree. Publish on a dotted subject, subscribe with
NATS patterns (`*` one token, `>` the rest); a message crosses a link only if something past it wants it.

## What it promises

Each is checked by a test: `model` is the randomized model check (`src/model.ts`, random trees against a reference
router a few lines long); the rest are named tests in `src/index.ts`, under `isEntry`. `npm test` runs both.

1. **Delivery.** A message published on hub H on subject S reaches every handler whose pattern matches S on every hub
   the tree connects to H — **exactly once each** — and no other handler. *(model)*
2. **Non-transit.** Nothing passes between two non-transit links of one hub — a hub above several trees reaches each,
   but never joins them. *(model; "non-transit links")*
3. **Interest.** `interested(S)` on H is true exactly when a message on S published there would reach some handler.
   *(model)*
4. **Locality.** A message crosses a link only when something past it wants it. *("local traffic stays local")*
5. **Changes converge.** After a subscribe, unsubscribe or unlink, 1–3 hold again once the links have passed on the
   change. *(model)*
6. **Containment.** A throwing handler doesn't stop the others or the forwarding; a frame a transport can't send is
   dropped; a malformed frame from a peer is ignored. Each is a `fault` tap event. *("a throwing handler…", "a frame the
   transport can't send…", "subjects, patterns and ids are validated…")*
7. **Liveness.** A link whose transport closes (`Transport.onClose`) is unlinked. A new hub on the same transport (a
   reloaded frame) replaces the old one's interest. *("a link whose transport closes…", "a peer that restarts…")*
8. **Named requests.** A link made with `requests` carries those, by name, and the replies to them, and nothing else,
   whatever the far side sends, so two hubs that serve the same names, or share an id, can still be linked. *("a link of
   named requests…", "one end names them…")* It carries the `topics` it's given too. *("one that names topics too…")*

## What it assumes

- **A tree.** Hubs are wired without cycles. A message never goes back the way it came; that's all the loop prevention
  there is, so a cycle would carry a message round it forever. The one safe cycle is through a **multi-homed leaf**: a
  hub in two trees whose links are *all* non-transit (`transit: false` on every one) passes nothing from one to the
  other, so a ring through it isn't a loop. It does belong to both trees, though: a message both trees carry reaches it
  once along each. *("a multi-homed leaf")*
- **Reliable, ordered transports** once both ends listen (a MessagePort, a WebSocket). The one loss tolerated is at the
  start, before the other end listens: the `hello` handshake recovers it.
- **Interest before messages.** A message published before the far side's interest has arrived goes nowhere — `await
  link(…).ready` or `whenInterested` before a one-off message.

## What it doesn't do

No persistence or acknowledgement (a router, not a broker); no reconnect (the transport's owner relinks); no loop
detection; no queue groups (every subscriber gets every message); no permissions beyond `requests` (any other link
carries whatever its peer asks for); no headers (per-message metadata goes in `data`).
