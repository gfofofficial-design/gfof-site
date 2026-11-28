# Creator AI generation recovery candidate

November 28, 2026. Extend the existing offline budget candidate; do not enable a provider, member access, cloud service or public route.

Create the generation status row in the same SQL transaction as its budget reservation. A failed status insert must roll back both. Preparation grants no permission to call a provider. A separate atomic claim authorizes one attempt after the trusted service rechecks the active session and global switch. The claim expires after 30 seconds or at the original Central Time budget boundary, whichever is earlier. Bind the claim to the immutable actor, intent and request/pricing digest plus a fresh server-generated attempt identifier.

After a claim, repeat clicks, duplicate deliveries and restarts must return recorded state and never authorize another attempt. A lost provider response remains uncertain and retains its entire cost reservation. An eventual verified response for that same attempt may resolve uncertainty. A succeeded record contains only an opaque result reference; enforce result ownership separately when serving the asset. Conflicting results cannot overwrite a completed result. Refuse cross-member state reads and completion mismatches. Revoked sessions cannot inspect private generation state or claim work.

The store accepts trusted service decisions, not client identity or authorization assertions. Its booleans are internal parameters and must never be forwarded from a request body. A future authenticated orchestrator must generate hashes/attempt identifiers, verify provider receipts, calculate maximum cost and persist/private-serve assets. This component alone does none of those tasks. An SQL admission is at-most-once permission, not proof of exactly-once external provider execution. A crash between claim and provider dispatch can leave an uncertain reservation with no image; preserve that limitation and provide status checking rather than an automatic retry.

Provider dispatch must immediately follow a successful claim without an intervening await or queue hop, after identity/configuration checks. Revalidate the returned expiry and kill switch at the actual outbound boundary. This local store cannot enforce behavior of a future caller; that boundary requires its own tests and isolated runtime acceptance before activation.

## Work verification

All 280 selected Alliance, creator, publication and budget/recovery tests passed. The 19 budget/recovery cases use native SQLite. They cover atomic job/reservation rollback, failed claim writes, lost confirmations, mismatched ownership, revoked-session assertions, expired claims at 30 seconds and Central midnight, uncertain-to-success recovery, conflicting final results and on-disk restart recovery. Twelve independent worker-thread SQLite connections received exactly one claim permission.

The local combined rehearsal with Swap PR #239 passed 462 selected tests. Static staging retained 683 public paths and added no server implementation to the browser output. No public UI changed in this follow-through. These results do not establish Cloudflare runtime durability, authentication integration, private asset delivery or actual provider execution; those remain acceptance requirements. Zero paid model requests and zero cloud changes were made.
