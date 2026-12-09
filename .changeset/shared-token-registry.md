---
'@lit/reactive-element': minor
'lit-element': patch
'lit': patch
---

Add a `TokenRegistry` (created via `createTokenRegistry`) for sharing design
token CSS custom properties across many custom elements while storing the
tokens once:

- A registry resolves to a single constructable `CSSStyleSheet` where
  supported, or one shared `<style>` element per render root on the fallback
  path, so the token text is never duplicated or left stale after a theme
  change.
- `TokenRegistry.setTheme` updates that single representation in place (via
  `replaceSync` or shared `<style>` text replacement), and
  `TokenRegistry.applyTheme` / `removeTheme` scope overrides to one element
  subtree on both the constructable and non-constructable paths.
- `ReactiveElement.finalizeStyles` now gathers superclass `static styles`
  automatically, so subclasses no longer need to spread base-class styles;
  base-class edits propagate to every subclass and shared token entries are
  deduplicated to a single copy.
