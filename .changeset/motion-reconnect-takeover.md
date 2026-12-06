---
'@lit-labs/motion': patch
---

Fix `animate` directives so an element re-connected while its "out" animation
sequence is in flight takes over the exit instead of the stale sequence
finishing and removing the live node. The out run is now generation-aware:
cancelling a superseded exit no longer clears the returning run's frames or
settles the shared completion promise early, and `AnimateController` only
reports the group complete once the newest animation run finishes. The
interrupted `id`/`inId` position record is also dropped so a later card's "in"
animation cannot start from a stale position.
