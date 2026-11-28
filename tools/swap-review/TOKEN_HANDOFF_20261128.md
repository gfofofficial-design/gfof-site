# Federation token handoff

November 28, 2026 · Product specification

Give returned Command Deck tokens a **Check quote** link when their exact mint matches the reviewed Swap registry. Carry only the default reviewed token pair to Swap. The user's address and balance stay out of the link. The native SOL row defaults to SOL into GFOF, and supported SPL holdings default to SOL into that token. Fictional wallet rows have no external research or quote action.

Use the same link builder on published Alliance profiles. A published project whose mint is outside the quote registry keeps its research links. Membership alone does not make a mint quotable.

Swap reads the two mint parameters against the reviewed pair registry. Valid parameters preselect the pair, leave the amount empty, announce the handoff and wait for an explicit quote request. Reject incomplete, duplicate and unsupported mint parameters with visible guidance. URL amounts, wallet addresses and referral parameters never enter quote construction. The existing Dossier research action follows the selected output mint.
