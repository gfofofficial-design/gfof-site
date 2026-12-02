# Galactic Swap · Unsigned order review

November 28, 2026 · Dev specification

Prepare the exact query for one independently approved Jupiter v2 order. Use the selected pair, explicit input, minimum output, same taker and fee payer, v0 cap, and the existing explicit 50 basis-point referral intent. Exclude JupiterZ from this test because a market-maker signature needs a separate check. The prepare command makes no provider request and consumes no credential.

Review a private JSON copy of a captured response against that intent. Distinguish a quote without a transaction, a provider build refusal, and a matching unsigned candidate. Compute a provider-reported cost benchmark using input SOL, signature, priority including tip, and any reported account funding. Keep the supplied independent gross-debit breakdown separate. Bind it to the exact unsigned message, input and approved total cap. Count priority and tip once. Refuse stale blockhash evidence, mismatched messages and cost discrepancies. Every output keeps trade permission false.

The first funded review candidate remains 0.010 SOL into the reviewed GFOF mint with a 0.012 SOL total cap. The prior archived route needed at least 0.014353487 SOL. A new route must carry its own exact-cost proof. Support correspondence, public wallet identifiers used for this test, and raw captures stay in the private Dev record.

## Rehearse on Work

Run the fixture test from the reviewed checkout.

```sh
node --test tests/gfof-swap-unsigned-order-review.test.mjs
```

The fixture proves request construction, refusal at 14,353,487 lamports against a 12,000,000-lamport cap, and rejection of a changed message or mismatched cost receipt. It uses fictional addresses and responses.

## One candidate on Dev

1. Verify the exact reviewed source and record the warning already seen. Use the fee-review origin, exact warning text, wallet name and version, and whether it appeared at connection or confirmation. Use an existing redacted screenshot where available. The earlier PR181 clearance applies to its own origin.
2. Prepare a private intent file with `pairId: "SOL:GFOF"`, `amount: "0.010"`, `capLamports: "12000000"` and a reviewed `maxNetworkLamports` within the 2,000,000-lamport margin. Include the public `taker` that will also pay the fees, the minimum GFOF output in integer base units, the reviewed `feeBps: 50`, `feeMint`, `referralAccount` and `referralTokenAccount`. The three referral fields must come from the reviewed fee configuration. Use public values only. The prepared URL includes the taker and fee configuration and belongs in the private Dev record.
3. Run `node tools/swap-review/unsigned-order-review.mjs prepare <private-intent.json>`. Use the generated request for one separately approved Dev read and retain the exact response privately. The command prepares the request only. The network authorization specifies the endpoint, pair, amount, public taker and fee mode. A missing, over-cap or refused result ends that attempt.
4. Run `node tools/swap-review/unsigned-order-review.mjs review <private-review.json>` on a packet with `schemaVersion: 1`, the same `intent` and the captured provider `order`. The review shows the unsigned message hash and estimated total. Add separately obtained `context` and `debitReceipt` to the same packet when available. The context uses the existing blockhash observation contract. The receipt uses `capLamports`, the six `debits` from `gross-debit-review.mjs`, and the exact `messageSha256`, plus an optional independently recorded `knownGrossMinimumLamports`.

Funded acceptance still requires the exact-origin wallet decision, a current reviewed instruction and simulation result, a complete under-cap receipt and a separate wallet decision. Keep the user's existing self-custody wallet as the signer. Public quote and budget controls can advance independently.

## Draft for the wallet review team

> We're requesting review of `https://fee-review--galactic-swap-review-20261101.netlify.app`, the protected Galactic Swap fee preview. [Wallet name and version] displayed “[exact warning]” at [connection or confirmation] on [date and time]. The affected build is [exact reviewed revision]. Can you confirm whether this is a domain review issue or transaction simulation issue, and tell us the official way to share the relevant redacted evidence for this protected preview?

Complete the draft from an existing screenshot and the private build receipt. Phantom's domain review guide links to its form for the unreviewed-domain warning. Its separate simulation warning belongs with the transaction evidence. [Phantom warning guide](https://docs.phantom.com/developer-powertools/domain-and-transaction-warnings)

## Product sequence

Start with a clear input and receive view. Show minimum receive, total SOL debit and any funding requirement together at the final review. Put route programs, accounts, source time and expiry in one disclosure. Offer route choice only among verified alternatives for that exact pair and amount. Add the remaining reviewed Solana pairs and supported mobile wallets after the first safety path passes. Treat multi-chain bridging as a separate execution surface with its own quote, cost, and recipient checks.

[Jupiter order fields](https://developers.jup.ag/docs/api-reference/swap/order) · [Jupiter response and expiry behavior](https://developers.jup.ag/docs/swap/order-and-execute)
