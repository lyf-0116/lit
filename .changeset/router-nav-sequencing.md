---
'@lit-labs/router': minor
---

Make navigation concurrency safe and add a navigation progress UI surface.

Each `goto()`/click navigation now carries a monotonic sequence token that is
shared with child `Routes` controllers during tail propagation; only the
latest navigation can commit, so late guard results from earlier clicks no
longer overwrite the current page. Guard rejection restores the address bar
to the last committed path instead of leaving the already-pushed URL in
place, and the initial `Router` goto is treated as a silent SSR/first-paint
takeover rather than a new navigation.

New public API: `GotoResult`/`GotoOptions`/`Navigation`/`NavigationState`
types, `Routes.navigation` and `Routes.navigationId` state,
`Routes.isActive()` for immediate menu highlighting, the
`lit-router-navigation` (`RoutesNavigationEvent`) lifecycle event, and the
`<lit-router-progress>` (`RouterProgressBar`) top progress bar element.
