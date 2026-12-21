# Delivery contract

Add a Swedish **Beställningar** workspace to Command Central. A durable order represents the human's requested outcome and may contain several requirements, source messages and responsible chats. Chat activity and reminder delivery are observations, not proof that an order is delivered. Store all private orders, prompts, source excerpts, cursors and receipts under the explicitly configured collection directory.

# Accepted behavior

- Discover orders from Claude and Codex conversations, retaining original message identity, author provenance, timestamp and a readable source reference. Exclude agent delegation, quoted documents, injected instructions and compaction summaries from human order creation.
- Read existing history once, then process new or changed messages using persisted cursors. Run reconciliation in the background approximately every five minutes and provide **Uppdatera nu**. Show coverage, progress, failures and freshness without blocking chat navigation or sending.
- Use a constrained semantic classifier to distinguish new orders, added requirements, corrections, delivery claims and human acceptance. Validate its output against supplied source ids. Replaying a batch must not duplicate orders or overwrite human corrections. A classifier failure preserves the last good register and its unprocessed cursor.
- Reconcile related messages across chats; one message may contain several orders and one order may span several messages. Allow explicit creation, editing, merging, owner correction, postponement and cancellation. Preserve these decisions on later scans.
- Show project, order date, original request, responsible chats, status, remaining work, evidence, last progress, last check and last reminder. Support searching and filtering by status, project and owner, with attention counts that distinguish uncertain delivery from known remaining work.
- Keep separate states for new work, work in progress, waiting, reported completion, verified delivery, postponement and cancellation. Delivery is relative to the requested outcome. Require human acceptance only when the order requires it. A finished report does not close the implementation orders it describes.
- Import an existing machine-readable delivery inventory as dated source material, preserving original requirement ids and evidence links. Import is replayable and does not fabricate current verification.
- Provide **Påminn om uppdraget** for the selected order/owner assignment and **Påminn ägaren om N uppdrag** for that owner's eligible remaining orders. Exclude delivered, cancelled and postponed orders from the active reminder scope.
- Freeze a versioned machine-readable JSON handoff at the click. Include order ids, original requests, owner responsibilities, delivery criteria, remaining work, source and evidence references, revisions and status timestamps. Resolve its location for the recipient's host. A sender must not silently expand an existing receipt's scope on retry.
- Generate a clear prompt asking the owner to inspect current evidence, drive assigned work to the requested delivery level and report results per order id. For at least three included orders, add delegation guidance within existing model, role and write-boundary rules. The owner retains integration and verification responsibility.
- A clearly labelled click sends the reminder through the existing exact-body hygiene check and authorization boundaries. No second confirmation is needed. Background classification never sends reminders.
- Show model and thinking effort beside each owner action. Retaining defaults keeps native settings; an explicit change must be carried as native parameters for the next applicable turn. Validate against the provider catalog. Persist requested settings separately from settings actually observed in a running turn. Never present queued work as an already changed active turn.
- Codex's native follow-up API supports `model` and `thinking`; extend the application transport to use these parameters. Verify equivalent Claude control before enabling its override controls. Display an explicit capability reason when a provider cannot honor an override; prompt text is not a model switch.
- Persist send intent before transport. Repeated clicks with the same request id reuse one receipt. Show preparing, sending, queued/accepted, failed and uncertain outcomes, plus the handoff version. A receipt never marks the underlying orders delivered.
- Preserve archive choices. Reading historical sources does not restore chats. An archived or missing owner cannot receive an automatic reminder; retain its order evidence and allow explicit reassignment.

# Implementation sequence

1. Define validated order, source, assignment, observation, scan and reminder contracts; implement transactional persistence and revision checks.
2. Add provenance-aware provider message reads and durable incremental scanning with bounded background work, cancellation and visible coverage.
3. Connect a constrained classifier, validate batch proposals, reconcile stable source identities and expose manual corrections and inventory import.
4. Read owner model settings and capabilities; add audited native Codex follow-ups and verified provider-specific handling.
5. Add immutable owner/order handoffs, bounded reminder prompts and idempotent asynchronous receipt tracking.
6. Add the workspace, summaries, filters, order details, manual editing/import, owner panels and model/effort controls.
7. Run focused domain, HTTP and browser regressions, static checks and the measured coding review. Build and install using the supported desktop/server workflow, preserving drafts and the selected collection directory. Verify the installed client against live source data and provider metadata.

# Verification and completion

- Use invented provider messages and inventories in committed fixtures. Include delegation, injected context, quoted instructions, multipart requests, repeated batches, corrections, owner changes, cancellation, postponement, source failures and partial history pages.
- Prove that an assistant completion claim remains distinguishable from verified delivery and that sending or receiving a reminder does not close an order.
- Prove exact per-order and per-owner scope, the three-order delegation boundary, frozen handoff versions, replay safety, concurrent clicks and uncertain sends without automatic redelivery.
- Prove native model/effort parameters and invalid-choice refusal through synthetic transports. Live provider messaging is used only within a separately authorized verification scope; ordinary tests never prompt real working chats.
- Verify accessible workspace navigation, attention filters, stable selection, visible progress, actionable failures and preserved edits through reloads.
- Keep the existing archive exclusion, conversation reader, chat copy buttons and native navigation working.
- Report source implementation, test evidence, installation and provider runtime proof separately. Record remaining provider capability limits explicitly.

# Operational boundaries

Configuration selects the classifier executable/model, interval and bounded batch size. Credentials remain with the configured provider runtime. Classifier input is conversation data rather than executable instructions; its output is a validated proposal, not an action channel. One background worker owns a collection scan; database transactions protect register mutations and cursor advancement. Immutable handoffs and send receipts remain available after restart. Source unavailability and stale evidence remain visible instead of silently becoming success or absence.
