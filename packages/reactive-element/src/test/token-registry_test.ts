/**
 * @license
 * Copyright The Lit Project Contributors.
 * SPDX-License-Identifier: BSD-3-Clause
 */
import {
  css,
  ReactiveElement,
  createTokenRegistry,
  supportsAdoptingStyleSheets,
  TokenRegistry,
  CSSResultGroup,
} from '@lit/reactive-element';
import {
  canTestReactiveElement,
  generateElementName,
  getComputedStyleValue,
  RenderingElement,
} from './test-helpers.js';
import {assert} from 'chai';

(canTestReactiveElement ? suite : suite.skip)('Token registry', () => {
  let container: HTMLElement;

  setup(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  teardown(() => {
    container.remove();
  });

  // A dozen-ish elements sharing one registry, mirroring the design-system
  // scenario described in the task.
  const defineConsumer = (
    tokens: TokenRegistry,
    extra?: () => ReturnType<typeof css>
  ) => {
    const name = generateElementName();
    customElements.define(
      name,
      class extends RenderingElement {
        static override styles = extra
          ? [tokens.css, extra()]
          : [
              tokens.css,
              css`
                div {
                  color: var(--brand-color);
                  border-width: var(--brand-size);
                  border-style: solid;
                }
              `,
            ];

        override render() {
          return `<div>content</div>`;
        }
      }
    );
    return name;
  };

  test('tokens exist once across every consuming element', async () => {
    const tokens = createTokenRegistry({
      '--brand-color': 'rgb(1, 2, 3)',
      '--brand-size': '5px',
    });
    const names = Array.from({length: 12}, () => defineConsumer(tokens));
    const elements = names.map((name) => {
      const el = document.createElement(name) as ReactiveElement;
      container.appendChild(el);
      return el;
    });
    await Promise.all(elements.map((el) => el.updateComplete));

    if (supportsAdoptingStyleSheets) {
      // Every shadow root adopts the exact same sheet instance.
      const sheets = elements.map(
        (el) => (el.renderRoot as ShadowRoot).adoptedStyleSheets[0]
      );
      assert.ok(sheets.every((sheet) => sheet === sheets[0]));
    } else {
      // Fallback: exactly one token <style> per shadow root, and identical
      // text rather than a copy that can drift.
      for (const el of elements) {
        const tokenStyles = (el.renderRoot as ShadowRoot).querySelectorAll(
          'style'
        );
        assert.equal(tokenStyles.length, 2);
        assert.include(
          tokenStyles[0].textContent!,
          '--brand-color:rgb(1, 2, 3);'
        );
      }
    }

    // And the values actually apply via custom property inheritance.
    for (const el of elements) {
      const div = el.renderRoot.querySelector('div')!;
      assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(1, 2, 3)');
      assert.equal(
        getComputedStyleValue(div, 'border-top-width').trim(),
        '5px'
      );
    }
  });

  test('setTheme updates every consumer without leaking to other pages', async () => {
    // Two registries model two independent pages/areas sharing the same
    // element definitions. Theming one must never reach the other, and must
    // never install anything on the document root.
    const pageOneTokens = createTokenRegistry({
      '--brand-color': 'rgb(1, 2, 3)',
      '--brand-size': '5px',
    });
    const pageTwoTokens = createTokenRegistry({
      '--brand-color': 'rgb(1, 2, 3)',
      '--brand-size': '5px',
    });
    const pageOneName = defineConsumer(pageOneTokens);
    const pageTwoName = defineConsumer(pageTwoTokens);

    const pageOne = document.createElement('div');
    const pageTwo = document.createElement('div');
    document.body.append(pageOne, pageTwo);
    const pageOneEl = document.createElement(pageOneName) as ReactiveElement;
    const pageTwoEl = document.createElement(pageTwoName) as ReactiveElement;
    pageOne.appendChild(pageOneEl);
    pageTwo.appendChild(pageTwoEl);
    await Promise.all([pageOneEl.updateComplete, pageTwoEl.updateComplete]);

    const documentTokenBefore = getComputedStyle(
      document.documentElement
    ).getPropertyValue('--brand-color');

    for (let i = 0; i < 200; i++) {
      pageOneTokens.setTheme({
        '--brand-color': `rgb(${i}, 0, 0)`,
        '--brand-size': `${i + 1}px`,
      });
      // Page one always reflects the latest value...
      const div = pageOneEl.renderRoot.querySelector('div')!;
      assert.equal(
        getComputedStyleValue(div, 'color').trim(),
        `rgb(${i}, 0, 0)`
      );
      // ...while page two stays on its original tokens.
      const otherDiv = pageTwoEl.renderRoot.querySelector('div')!;
      assert.equal(
        getComputedStyleValue(otherDiv, 'color').trim(),
        'rgb(1, 2, 3)'
      );
    }

    // Nothing leaks onto the document root.
    assert.equal(
      getComputedStyle(document.documentElement).getPropertyValue(
        '--brand-color'
      ),
      documentTokenBefore
    );

    if (!supportsAdoptingStyleSheets) {
      // No extra <style> elements may accumulate across 200 updates.
      const styles = (pageOneEl.renderRoot as ShadowRoot).querySelectorAll(
        'style'
      );
      assert.equal(styles.length, 2);
      // The token text must point at the latest theme, never stale text.
      assert.include(styles[0].textContent!, '--brand-color:rgb(199, 0, 0);');
    }
    pageOne.remove();
    pageTwo.remove();
  });

  test('applyTheme is scoped to one subtree and removable', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(0, 0, 0)'});
    const name = defineConsumer(tokens);
    const hostA = document.createElement(name) as ReactiveElement;
    const hostB = document.createElement(name) as ReactiveElement;
    container.append(hostA, hostB);
    await Promise.all([hostA.updateComplete, hostB.updateComplete]);

    tokens.applyTheme(hostA, {'--brand-color': 'rgb(9, 9, 9)'});
    assert.equal(
      getComputedStyleValue(
        hostA.renderRoot.querySelector('div')!,
        'color'
      ).trim(),
      'rgb(9, 9, 9)'
    );
    assert.equal(
      getComputedStyleValue(
        hostB.renderRoot.querySelector('div')!,
        'color'
      ).trim(),
      'rgb(0, 0, 0)'
    );

    // Repeated calls reuse the same override node (no recalculation churn).
    const beforeCount = supportsAdoptingStyleSheets
      ? (hostA.renderRoot as ShadowRoot).adoptedStyleSheets.length
      : (hostA.renderRoot as ShadowRoot).querySelectorAll('style').length;
    for (let i = 0; i < 200; i++) {
      tokens.applyTheme(hostA, {'--brand-color': `rgb(${i}, 0, 0)`});
    }
    const afterCount = supportsAdoptingStyleSheets
      ? (hostA.renderRoot as ShadowRoot).adoptedStyleSheets.length
      : (hostA.renderRoot as ShadowRoot).querySelectorAll('style').length;
    assert.equal(afterCount, beforeCount);
    assert.equal(
      getComputedStyleValue(
        hostA.renderRoot.querySelector('div')!,
        'color'
      ).trim(),
      'rgb(199, 0, 0)'
    );

    tokens.removeTheme(hostA);
    assert.equal(
      getComputedStyleValue(
        hostA.renderRoot.querySelector('div')!,
        'color'
      ).trim(),
      'rgb(0, 0, 0)'
    );
  });

  test('theme applies to elements created after the registry was themed', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(1, 1, 1)'});
    tokens.setTheme({'--brand-color': 'rgb(2, 2, 2)'});
    const name = defineConsumer(tokens);
    const el = document.createElement(name) as ReactiveElement;
    container.appendChild(el);
    await el.updateComplete;
    assert.equal(
      getComputedStyleValue(
        el.renderRoot.querySelector('div')!,
        'color'
      ).trim(),
      'rgb(2, 2, 2)'
    );
  });

  test('multiple registries each appear once and stay independent', async () => {
    const tokensA = createTokenRegistry({'--brand-color': 'rgb(1, 0, 0)'});
    const tokensB = createTokenRegistry({'--brand-color': 'rgb(0, 0, 1)'});
    const name = generateElementName();
    customElements.define(
      name,
      class extends RenderingElement {
        static override styles = [
          tokensA.css,
          tokensB.css,
          // Same registry referenced twice must collapse to one entry.
          tokensA.css,
          css`
            div {
              color: var(--brand-color);
            }
          `,
        ];
        override render() {
          return `<div>multi</div>`;
        }
      }
    );
    const el = document.createElement(name) as ReactiveElement;
    container.appendChild(el);
    await el.updateComplete;

    const registryCount = (
      el.constructor as typeof ReactiveElement
    ).elementStyles.filter((style) =>
      Object.prototype.hasOwnProperty.call(style, '_$tokenRegistry')
    ).length;
    assert.equal(registryCount, 2);

    if (!supportsAdoptingStyleSheets) {
      // Two token styles + one regular style = three <style> elements.
      assert.equal(
        (el.renderRoot as ShadowRoot).querySelectorAll('style').length,
        3
      );
    } else {
      // Two distinct registry sheets plus the regular element sheet.
      const sheets = (el.renderRoot as ShadowRoot).adoptedStyleSheets;
      assert.equal(sheets.length, 3);
    }

    // Updating one registry must not mutate the other.
    tokensA.setTheme({'--brand-color': 'rgb(9, 0, 0)'});
    assert.equal(tokensB.cssText, ':host{--brand-color:rgb(0, 0, 1);}');
  });

  test('token styles survive element disconnect and reconnect', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(4, 4, 4)'});
    const name = defineConsumer(tokens);
    const el = document.createElement(name) as ReactiveElement;
    container.appendChild(el);
    await el.updateComplete;

    container.removeChild(el);
    container.appendChild(el);
    await el.updateComplete;

    const div = el.renderRoot.querySelector('div')!;
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(4, 4, 4)');

    // A theme change after reconnection still reaches the element.
    tokens.setTheme({'--brand-color': 'rgb(8, 8, 8)'});
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(8, 8, 8)');

    if (!supportsAdoptingStyleSheets) {
      // Reconnection must not duplicate the shared token <style>.
      assert.equal(
        (el.renderRoot as ShadowRoot).querySelectorAll('style').length,
        2
      );
    }
  });

  test('token custom property overrides an inline <style> declaration', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(2, 2, 2)'});
    const name = generateElementName();
    customElements.define(
      name,
      class extends RenderingElement {
        static override styles = [
          tokens.css,
          css`
            div {
              color: var(--brand-color);
            }
          `,
        ];
        override render() {
          // An inline template <style> declares the same custom property, but
          // the registry's adopted/token style must take precedence.
          return `<style>
              :host {
                --brand-color: rgb(0, 0, 0);
              }
            </style
            ><div>cascade</div>`;
        }
      }
    );
    const el = document.createElement(name) as ReactiveElement;
    container.appendChild(el);
    await el.updateComplete;
    const div = el.renderRoot.querySelector('div')!;
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(2, 2, 2)');

    // A theme switch keeps flowing through the same single token node.
    tokens.setTheme({'--brand-color': 'rgb(6, 6, 6)'});
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(6, 6, 6)');
  });

  test('base class styles flow into subclasses without manual spreading', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(7, 7, 7)'});
    const baseName = generateElementName();
    const baseStyles = [
      tokens.css,
      css`
        div {
          color: var(--brand-color);
        }
      `,
    ];
    class BaseElement extends RenderingElement {
      static override styles = baseStyles;
      override render() {
        return `<div>base</div>`;
      }
    }
    customElements.define(baseName, BaseElement);

    const subName = generateElementName();
    // The subclass only declares its own extra style; the base styles must be
    // gathered automatically.
    customElements.define(
      subName,
      class extends BaseElement {
        static override styles = [
          css`
            div {
              border-width: 3px;
              border-style: solid;
            }
          `,
        ];
      }
    );

    const sub = document.createElement(subName) as ReactiveElement;
    container.appendChild(sub);
    await sub.updateComplete;
    const div = sub.renderRoot.querySelector('div')!;
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(7, 7, 7)');
    assert.equal(getComputedStyleValue(div, 'border-top-width').trim(), '3px');

    // The shared token entry is deduplicated to a single entry.
    const registryEntries = (
      sub.constructor as typeof ReactiveElement
    ).elementStyles.filter(
      (style) =>
        (style as {_$tokenRegistry?: unknown})._$tokenRegistry === tokens
    );
    assert.equal(registryEntries.length, 1);

    // Editing the base class styles once makes a brand-new subclass pick up
    // the change automatically, with no manual style spreading in the subclass.
    baseStyles.push(css`
      div {
        font-size: 11px;
      }
    `);
    const refreshedSubName = generateElementName();
    customElements.define(
      refreshedSubName,
      class extends BaseElement {
        static override styles = [
          css`
            div {
              border-width: 2px;
              border-style: solid;
            }
          `,
        ];
      }
    );
    const refreshed = document.createElement(
      refreshedSubName
    ) as ReactiveElement;
    container.appendChild(refreshed);
    await refreshed.updateComplete;
    const refreshedDiv = refreshed.renderRoot.querySelector('div')!;
    assert.equal(
      getComputedStyleValue(refreshedDiv, 'font-size').trim(),
      '11px'
    );
    assert.equal(
      getComputedStyleValue(refreshedDiv, 'color').trim(),
      'rgb(7, 7, 7)'
    );
  });

  test('legacy manual style spreading still dedupes and keeps order', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(5, 5, 5)'});
    const baseName = generateElementName();
    class BaseElement extends RenderingElement {
      static override styles: CSSResultGroup = [
        tokens.css,
        css`
          div {
            color: var(--brand-color);
          }
        `,
      ];
      override render() {
        return `<div>legacy</div>`;
      }
    }
    customElements.define(baseName, BaseElement);

    const subName = generateElementName();
    customElements.define(
      subName,
      class extends BaseElement {
        // Old-style explicit spreading, including the shared token entry and
        // the base styles, must still collapse to a single copy.
        static override get styles() {
          return [
            super.styles,
            tokens.css,
            css`
              div {
                border-width: 4px;
                border-style: solid;
              }
            `,
          ] as CSSResultGroup;
        }
      }
    );

    const sub = document.createElement(subName) as ReactiveElement;
    container.appendChild(sub);
    await sub.updateComplete;
    const div = sub.renderRoot.querySelector('div')!;
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(5, 5, 5)');
    assert.equal(getComputedStyleValue(div, 'border-top-width').trim(), '4px');

    const tokenEntries = (
      sub.constructor as typeof ReactiveElement
    ).elementStyles.filter(
      (style) =>
        (style as {_$tokenRegistry?: unknown})._$tokenRegistry === tokens
    );
    assert.equal(tokenEntries.length, 1);

    if (!supportsAdoptingStyleSheets) {
      // One token style, one base color style, one subclass border style.
      assert.equal(
        (sub.renderRoot as ShadowRoot).querySelectorAll('style').length,
        3
      );
    }
  });

  test('styles traverse multi-level inheritance through style-less classes', async () => {
    const tokens = createTokenRegistry({'--brand-color': 'rgb(3, 3, 3)'});
    const baseName = generateElementName();
    class BaseElement extends RenderingElement {
      static override styles: CSSResultGroup = [
        tokens.css,
        css`
          div {
            color: var(--brand-color);
          }
        `,
      ];
      override render() {
        return `<div>deep</div>`;
      }
    }
    customElements.define(baseName, BaseElement);

    // Intermediate class declares no styles of its own.
    class MiddleElement extends BaseElement {}

    const leafName = generateElementName();
    customElements.define(
      leafName,
      class extends MiddleElement {
        static override styles: CSSResultGroup = css`
          div {
            border-width: 7px;
            border-style: solid;
          }
        `;
      }
    );

    const leaf = document.createElement(leafName) as ReactiveElement;
    container.appendChild(leaf);
    await leaf.updateComplete;
    const div = leaf.renderRoot.querySelector('div')!;
    // Base token still applies despite the style-less middle class.
    assert.equal(getComputedStyleValue(div, 'color').trim(), 'rgb(3, 3, 3)');
    assert.equal(getComputedStyleValue(div, 'border-top-width').trim(), '7px');

    // The token is present exactly once across the whole inheritance chain.
    const tokenEntries = (
      leaf.constructor as typeof ReactiveElement
    ).elementStyles.filter(
      (style) =>
        (style as {_$tokenRegistry?: unknown})._$tokenRegistry === tokens
    );
    assert.equal(tokenEntries.length, 1);
  });
});
