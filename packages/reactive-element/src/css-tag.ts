/**
 * @license
 * Copyright The Lit Project Contributors.
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */

const NODE_MODE = false;

// Allows minifiers to rename references to globalThis
const global = globalThis;

/**
 * Whether the current browser supports `adoptedStyleSheets`.
 */
export const supportsAdoptingStyleSheets: boolean =
  global.ShadowRoot &&
  (global.ShadyCSS === undefined || global.ShadyCSS.nativeShadow) &&
  'adoptedStyleSheets' in Document.prototype &&
  'replace' in CSSStyleSheet.prototype;

/**
 * A CSSResult or native CSSStyleSheet.
 *
 * In browsers that support constructible CSS style sheets, CSSStyleSheet
 * object can be used for styling along side CSSResult from the `css`
 * template tag.
 */
export type CSSResultOrNative = CSSResult | CSSStyleSheet;

export type CSSResultArray = Array<CSSResultOrNative | CSSResultArray>;

/**
 * A single CSSResult, CSSStyleSheet, or an array or nested arrays of those.
 */
export type CSSResultGroup = CSSResultOrNative | CSSResultArray;

const constructionToken = Symbol();

const cssTagCache = new WeakMap<TemplateStringsArray, CSSStyleSheet>();

/**
 * A collection of design tokens (CSS custom properties) shared by any number
 * of custom elements.
 *
 * A registry owns the tokens once for the whole document: a single
 * constructable `CSSStyleSheet` when the platform supports adopted style
 * sheets, or a single shared `<style>` element per render root otherwise.
 * Referencing the same registry from dozens of elements therefore never
 * duplicates the token text. Runtime updates via
 * {@linkcode TokenRegistry.setTheme} mutate that single representation, so a
 * theme change only reaches subtrees that actually consume the registry.
 *
 * Create a registry with {@linkcode createTokenRegistry}.
 */
export class TokenRegistry {
  // This property needs to remain unminified.
  ['_$tokenRegistry$'] = true;

  private _tokens: Record<string, string>;
  private _cssText: string;
  private _styleSheet: CSSStyleSheet | undefined;

  // Render root -> the single shared `<style>` element holding this
  // registry's tokens in that root. Weak keys keep roots (and elements)
  // collectable.
  private _styleElements: WeakMap<DocumentFragment, HTMLStyleElement> =
    new WeakMap<DocumentFragment, HTMLStyleElement>();

  // All live shared `<style>` elements for this registry, used to refresh
  // their text on theme updates. Each entry is also keyed in `_styleElements`,
  // and removed automatically when the element is detached from the document.
  private _liveStyleElements = new Set<HTMLStyleElement>();

  // Subtree-scoped theme overrides. Each entry maps a host element to the
  // single override sheet (constructable path) or override `<style>` element
  // (fallback path) applied to that host's render root.
  private _subtreeSheets = new WeakMap<
    Element,
    CSSStyleSheet | HTMLStyleElement
  >();

  /** @internal */
  constructor(tokens: Record<string, string>, safeToken: symbol) {
    if (safeToken !== constructionToken) {
      throw new Error(
        'TokenRegistry is not constructable. Use `createTokenRegistry` instead.'
      );
    }
    this._tokens = {...tokens};
    this._cssText = tokensToCssText(this._tokens);
  }

  /**
   * The serialized token declarations, e.g. `:host{--color:red;}`.
   */
  get cssText(): string {
    return this._cssText;
  }

  /**
   * A stable value usable in an element's `static styles`. The same object is
   * returned on every access so style-list deduplication treats the tokens as
   * a single entry across every consuming element and subclass.
   */
  get css(): CSSResult {
    let result = tokenRegistryCSSResults.get(this);
    if (result === undefined) {
      result = unsafeCSS(this._cssText);
      // The cssText must follow the registry so the non-constructable path
      // always serializes the current token values rather than the text that
      // existed when the result was first created.
      Object.defineProperty(result, 'cssText', {
        get: () => this._cssText,
        configurable: true,
      });
      (
        result as CSSResult & {_$tokenRegistry?: TokenRegistry}
      )._$tokenRegistry = this;
      tokenRegistryCSSResults.set(this, result);
    }
    return result;
  }

  /**
   * The single constructable sheet holding the tokens, lazily created.
   * Returns `undefined` on platforms without constructable style sheets.
   *
   * @internal
   */
  get styleSheet(): CSSStyleSheet | undefined {
    let styleSheet = this._styleSheet;
    if (supportsAdoptingStyleSheets && styleSheet === undefined) {
      (this._styleSheet = styleSheet = new CSSStyleSheet()).replaceSync(
        this._cssText
      );
    }
    return styleSheet;
  }

  /**
   * Returns the single shared `<style>` element for the tokens in the given
   * render root, creating it on first use. The element is appended before the
   * caller's own styles so adopted/token styles keep their precedence.
   *
   * @internal
   */
  adoptStyleElement(renderRoot: DocumentFragment): HTMLStyleElement {
    let style = this._styleElements.get(renderRoot);
    if (style === undefined || !style.isConnected) {
      // Drop stale entries from previous render roots first. The new element
      // is only added to the live set below once it exists, and it must not be
      // pruned before it has been inserted into the document.
      this._pruneDetachedStyleElements();
      style = document.createElement('style');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nonce = (global as any)['litNonce'];
      if (nonce !== undefined) {
        style.setAttribute('nonce', nonce);
      }
      style.textContent = this._cssText;
      this._styleElements.set(renderRoot, style);
      this._liveStyleElements.add(style);
    }
    return style;
  }

  /**
   * Whether the registry's shared `<style>` is already attached inside the
   * given render root.
   *
   * @internal
   */
  hasStyleElementIn(renderRoot: DocumentFragment): boolean {
    const style = this._styleElements.get(renderRoot);
    return style !== undefined && style.isConnected;
  }

  /**
   * Merges new token values into the registry.
   *
   * On constructable-sheet platforms the single shared sheet is replaced in
   * place via `replaceSync()`. On the fallback path every shared `<style>`
   * element has its `textContent` replaced, so theme updates never point at
   * stale text. Only roots that already consume the registry are touched;
   * nothing is installed globally, so unrelated pages and not-yet-created
   * elements stay on their previous values.
   */
  setTheme(tokens: Record<string, string>): void {
    this._tokens = {...this._tokens, ...tokens};
    this._cssText = tokensToCssText(this._tokens);
    if (supportsAdoptingStyleSheets) {
      this._styleSheet?.replaceSync(this._cssText);
    } else {
      this._pruneDetachedStyleElements();
      for (const style of this._liveStyleElements) {
        style.textContent = this._cssText;
      }
    }
  }

  /**
   * Applies token overrides scoped to a single element's subtree.
   *
   * The overrides are installed only on the host's own render root, so they
   * cascade to descendants of that host via normal CSS custom property
   * inheritance but never reach sibling pages or unrelated elements. On
   * constructable-sheet platforms a dedicated sheet is appended to the host's
   * `adoptedStyleSheets`; otherwise a single `<style>` element is inserted at
   * the end of the render root (highest precedence). Repeated calls update the
   * same node instead of creating new ones, so 200 theme switches perform no
   * per-element style recalculation beyond the first adoption.
   */
  applyTheme(host: ReactiveElementLike, tokens: Record<string, string>): void {
    const renderRoot = host.renderRoot as ShadowRoot | DocumentFragment;
    const cssText = tokensToCssText(tokens);
    if (
      supportsAdoptingStyleSheets &&
      'adoptedStyleSheets' in (renderRoot as ShadowRoot)
    ) {
      let sheet = this._subtreeSheets.get(host as Element) as
        | CSSStyleSheet
        | undefined;
      if (sheet === undefined) {
        sheet = new CSSStyleSheet();
        this._subtreeSheets.set(host as Element, sheet);
      }
      sheet.replaceSync(cssText);
      const root = renderRoot as ShadowRoot;
      if (!root.adoptedStyleSheets.includes(sheet)) {
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      }
    } else {
      // Light-DOM render roots (createRenderRoot() returns the host) and
      // browsers without adopted style sheets both use an override <style>.
      let style = this._subtreeSheets.get(host as Element) as
        | HTMLStyleElement
        | undefined;
      if (style === undefined || !style.isConnected) {
        style = document.createElement('style');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const nonce = (global as any)['litNonce'];
        if (nonce !== undefined) {
          style.setAttribute('nonce', nonce);
        }
        this._subtreeSheets.set(host as Element, style);
      }
      style.textContent = cssText;
      if (style.parentNode !== renderRoot) {
        // Append last so the subtree override wins over the shared token
        // `<style>` while still living entirely inside this render root.
        renderRoot.appendChild(style);
      }
    }
  }

  /**
   * Removes a subtree-scoped override previously added with
   * {@linkcode TokenRegistry.applyTheme}, restoring inherited token values.
   */
  removeTheme(host: ReactiveElementLike): void {
    const node = this._subtreeSheets.get(host as Element);
    if (node === undefined) {
      return;
    }
    const renderRoot = host.renderRoot as ShadowRoot | DocumentFragment;
    if (
      supportsAdoptingStyleSheets &&
      node instanceof CSSStyleSheet &&
      'adoptedStyleSheets' in (renderRoot as ShadowRoot)
    ) {
      const root = host.renderRoot as ShadowRoot;
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
        (sheet) => sheet !== node
      );
    } else {
      (node as HTMLStyleElement).remove?.();
    }
    this._subtreeSheets.delete(host as Element);
  }

  private _pruneDetachedStyleElements(): void {
    for (const style of this._liveStyleElements) {
      if (!style.isConnected) {
        this._liveStyleElements.delete(style);
      }
    }
  }
}

// Structural minimum of ReactiveElement needed by the subtree theme APIs,
// avoiding a circular import with reactive-element.ts.
interface ReactiveElementLike extends Element {
  renderRoot: HTMLElement | DocumentFragment;
}

const tokenRegistryCSSResults = new WeakMap<TokenRegistry, CSSResult>();

const tokensToCssText = (tokens: Record<string, string>): string => {
  const declarations = Object.entries(tokens)
    .map(([name, value]) => `${name}:${value};`)
    .join('');
  return `:host{${declarations}}`;
};

/**
 * Creates a shared registry of design token CSS custom properties.
 *
 * Reference it from element styles via the registry's `css` property:
 *
 * ```ts
  const tokens = createTokenRegistry({'--color': 'red'});
 *
 * class MyElement extends LitElement {
 *   static styles = [tokens.css, css`div {color: var(--color);}`];
 * }
 * ```
 *
 * The token declarations exist once regardless of how many elements consume
 * them. Call {@linkcode TokenRegistry.setTheme} to change tokens at runtime;
 * the change is scoped to subtrees using the registry and works identically
 * with and without constructable style sheets.
 */
export const createTokenRegistry = (
  tokens: Record<string, string>
): TokenRegistry =>
  new (TokenRegistry as unknown as new (
    tokens: Record<string, string>,
    safeToken: symbol
  ) => TokenRegistry)(tokens, constructionToken);

/**
 * A container for a string of CSS text, that may be used to create a CSSStyleSheet.
 *
 * CSSResult is the return value of `css`-tagged template literals and
 * `unsafeCSS()`. In order to ensure that CSSResults are only created via the
 * `css` tag and `unsafeCSS()`, CSSResult cannot be constructed directly.
 */
export class CSSResult {
  // This property needs to remain unminified.
  ['_$cssResult$'] = true;
  readonly cssText: string;
  private _styleSheet?: CSSStyleSheet;
  private _strings: TemplateStringsArray | undefined;

  private constructor(
    cssText: string,
    strings: TemplateStringsArray | undefined,
    safeToken: symbol
  ) {
    if (safeToken !== constructionToken) {
      throw new Error(
        'CSSResult is not constructable. Use `unsafeCSS` or `css` instead.'
      );
    }
    this.cssText = cssText;
    this._strings = strings;
  }

  // This is a getter so that it's lazy. In practice, this means stylesheets
  // are not created until the first element instance is made.
  get styleSheet(): CSSStyleSheet | undefined {
    // If `supportsAdoptingStyleSheets` is true then we assume CSSStyleSheet is
    // constructable.
    let styleSheet = this._styleSheet;
    const strings = this._strings;
    if (supportsAdoptingStyleSheets && styleSheet === undefined) {
      const cacheable = strings !== undefined && strings.length === 1;
      if (cacheable) {
        styleSheet = cssTagCache.get(strings);
      }
      if (styleSheet === undefined) {
        (this._styleSheet = styleSheet = new CSSStyleSheet()).replaceSync(
          this.cssText
        );
        if (cacheable) {
          cssTagCache.set(strings, styleSheet);
        }
      }
    }
    return styleSheet;
  }

  toString(): string {
    return this.cssText;
  }
}

type ConstructableCSSResult = CSSResult & {
  new (
    cssText: string,
    strings: TemplateStringsArray | undefined,
    safeToken: symbol
  ): CSSResult;
};

const textFromCSSResult = (value: CSSResultGroup | number) => {
  // This property needs to remain unminified.
  if ((value as CSSResult)['_$cssResult$'] === true) {
    return (value as CSSResult).cssText;
  } else if (typeof value === 'number') {
    return value;
  } else {
    throw new Error(
      `Value passed to 'css' function must be a 'css' function result: ` +
        `${value}. Use 'unsafeCSS' to pass non-literal values, but take care ` +
        `to ensure page security.`
    );
  }
};

/**
 * Wrap a value for interpolation in a {@linkcode css} tagged template literal.
 *
 * This is unsafe because untrusted CSS text can be used to phone home
 * or exfiltrate data to an attacker controlled site. Take care to only use
 * this with trusted input.
 */
export const unsafeCSS = (value: unknown) =>
  new (CSSResult as ConstructableCSSResult)(
    typeof value === 'string' ? value : String(value),
    undefined,
    constructionToken
  );

/**
 * A template literal tag which can be used with LitElement's
 * {@linkcode LitElement.styles} property to set element styles.
 *
 * For security reasons, only literal string values and number may be used in
 * embedded expressions. To incorporate non-literal values {@linkcode unsafeCSS}
 * may be used inside an expression.
 */
export const css = (
  strings: TemplateStringsArray,
  ...values: (CSSResultGroup | number)[]
): CSSResult => {
  const cssText =
    strings.length === 1
      ? strings[0]
      : values.reduce(
          (acc, v, idx) => acc + textFromCSSResult(v) + strings[idx + 1],
          strings[0]
        );
  return new (CSSResult as ConstructableCSSResult)(
    cssText,
    strings,
    constructionToken
  );
};

/**
 * Applies the given styles to a `shadowRoot`. When Shadow DOM is
 * available but `adoptedStyleSheets` is not, styles are appended to the
 * `shadowRoot` to [mimic the native feature](https://developer.mozilla.org/en-US/docs/Web/API/ShadowRoot/adoptedStyleSheets).
 * Note, when shimming is used, any styles that are subsequently placed into
 * the shadowRoot should be placed *before* any shimmed adopted styles. This
 * will match spec behavior that gives adopted sheets precedence over styles in
 * shadowRoot.
 */
export const adoptStyles = (
  renderRoot: ShadowRoot,
  styles: Array<CSSResultOrNative>
) => {
  if (supportsAdoptingStyleSheets) {
    (renderRoot as ShadowRoot).adoptedStyleSheets = styles.map((s) => {
      const registry = tokenRegistryOf(s);
      if (registry !== undefined) {
        return registry.styleSheet!;
      }
      return s instanceof CSSStyleSheet ? s : s.styleSheet!;
    });
  } else {
    // Shared token styles are inserted at the front (before the element's own
    // styles) and reused across every adoption, so each registry appears at
    // most once per render root and keeps the same precedence as adopted
    // sheets. The boundary tracks where token styles end so repeated adoption
    // keeps every non-token style after them.
    let tokenBoundary: ChildNode | null = null;
    for (const s of styles) {
      const registry = tokenRegistryOf(s);
      if (registry !== undefined) {
        const tokenStyle = registry.adoptStyleElement(renderRoot);
        if (tokenStyle.parentNode !== renderRoot) {
          renderRoot.insertBefore(tokenStyle, tokenBoundary);
        }
        tokenBoundary = tokenStyle.nextSibling;
        continue;
      }
      const style = document.createElement('style');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nonce = (global as any)['litNonce'];
      if (nonce !== undefined) {
        style.setAttribute('nonce', nonce);
      }
      style.textContent = (s as CSSResult).cssText;
      renderRoot.appendChild(style);
    }
  }
};

// Returns the TokenRegistry backing a style entry, if any.
const tokenRegistryOf = (style: CSSResultOrNative): TokenRegistry | undefined =>
  (style as CSSResult & {_$tokenRegistry?: TokenRegistry})._$tokenRegistry;

const cssResultFromStyleSheet = (sheet: CSSStyleSheet) => {
  let cssText = '';
  for (const rule of sheet.cssRules) {
    cssText += rule.cssText;
  }
  return unsafeCSS(cssText);
};

export const getCompatibleStyle =
  supportsAdoptingStyleSheets ||
  (NODE_MODE && global.CSSStyleSheet === undefined)
    ? (s: CSSResultOrNative) => s
    : (s: CSSResultOrNative) =>
        s instanceof CSSStyleSheet ? cssResultFromStyleSheet(s) : s;
