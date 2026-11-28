# Galactic Swap quote summary

November 28, 2026 · Product specification

Add **Copy quote summary** to the existing quote result. The copied text carries the exact token mints, input, estimated output, routing engine, reported provider fee, minimum output, slippage, browser receipt time and unknown total wallet cost. Mark the text as a dated indicative quote with trading closed. Use the reviewed canonical Swap link.

The clipboard action uses the displayed quote only. If clipboard access is unavailable, expose the same text in a named read-only field. Changing the pair or amount, clearing, expiry, or leaving the tab clears the summary and any pending feedback. A late clipboard response must not restore stale content or take focus. Clipboard feedback times out after five seconds. This action makes no provider or wallet request.

Check both wall-clock and monotonic quote age before copying and before showing clipboard feedback. A delayed expiry callback or frozen device clock must still clear an expired result and restore focus to the quote control.
