# Federation creator studio

November 28, 2026 · Product specification

## Approved AI operating budget

Michael approved a maximum of **US $5 per day** on November 28, 2026 for direct creator AI assistance. This is a shared Federation limit across all users, rather than an allowance per member. Use an America/Chicago calendar day, including daylight-saving changes. Paid generation is not activated by recording this approval.

Before dispatching any paid request, atomically reserve its conservative maximum cost in a durable server-side ledger. Count moderation, prompt processing, image output and any retry against the same daily total. Store amounts as integer microdollars. Refuse a new reservation when settled spending plus outstanding reservations plus the proposed reservation exceeds $5. Multiple function instances must share the same transactional admission decision; a process-local counter or browser storage is insufficient.

Bind each generation intent to the authenticated member and an idempotency key. A duplicate delivery must return the existing result or pending status without dispatching another model call. Keep uncertain provider outcomes reserved; a timeout does not prove the request was unbilled. Reconcile only from trustworthy usage evidence. Never retry a paid request automatically without a fresh reservation. Provider pricing and bounded input/output settings must establish a defensible upper bound before activation; otherwise refuse the request. Provider-side limits may supplement the application ledger but cannot substitute for it.

Keep provider credentials server-only. Require authenticated access, per-member request limits, bounded prompts, content checks and a global off switch. When capacity is exhausted, explain when the shared daily allowance resets and leave the local prompt builder available. Do not add paid fallback providers or increase the $5 limit automatically.

Activation still needs the chosen provider configuration, a transactional budget store, and tests for concurrent admission, duplicate delivery, uncertain outcomes and Central Time resets. The existing prompt builder remains usable without a Federation model charge. No paid provider request was made while recording this budget.

Extend the existing Wrong Moon editor with original, square and portrait export formats, top or bottom caption placement, three caption colors and standard or large type. Keep uploaded images local and fit the complete source image inside the chosen frame. Preserve the existing download, image sharing and caption sharing flows.

Add an AI brief builder with a concept, creative format and tone. It produces a copyable prompt for the member's chosen AI tool, including caption and accessible-description requirements. The member can open ChatGPT and paste the prompt, then bring the generated artwork back through the existing upload control. This browser-local builder makes no model call. Direct in-site generation needs a server endpoint, provider account, rate limit, moderation and an approved operating budget.

Add a challenge draft for member or project opponents. Collect the challenger, opponent, creative format, theme, proposed entry and voting deadlines in UTC, and a proposed pledge. Support bragging rights, a community contribution, a sponsor prize or matched crypto stakes. The exported brief clearly identifies the proposal and the required mutual acceptance. A draft creates no contest, vote count, accepted opponent, wallet request or funded pot.

The proposed voting design uses one verified Federation account per eligible voter, a published eligibility cutoff, one entry choice per voter with a consistent close, an append-only result record and a defined tie/dispute process. Identity checks cannot establish one human per account by themselves. State eligible voter counts, excluded votes and unresolved abuse evidence alongside results. Test isolation, revocation and concurrent vote updates on the member backend before opening ballots.

Prize and matched-stake proposals need jurisdiction, age/eligibility, tax, custody/escrow, refunds, cancellation, judging and dispute terms before funding. The challenge brief calls these unresolved. The beta can accept creative drafts and free community challenges after both participants agree. [FTC contest information](https://consumer.ftc.gov/articles/fake-prize-sweepstakes-and-lottery-scams)

## Verification receipt

The selected Alliance, creator, tool catalog and static publication suites passed 261 tests with zero failures. Syntax and tool-copy checks passed. Chromium 158.0.8127.0 exercised the staged page at 1280, 375 and 305 CSS pixels, using fictional crews and a fictional matched-stake proposal. Square and portrait exports retained 1200×1200 and 1200×1500 canvas dimensions. Both prompt and challenge output received focus after generation; denied clipboard access selected the current output for manual copying. Editing a challenge invalidated the output and download immediately; reversed voting deadlines refused a result. No horizontal document overflow, clipped form controls, script errors or external requests were observed.

Static publication prepared 683 paths. The new creator module is public; this review specification remains excluded from the public build. Authenticated voting, opponent acceptance and funded stakes were not exercised or activated. Direct model generation is not connected.
