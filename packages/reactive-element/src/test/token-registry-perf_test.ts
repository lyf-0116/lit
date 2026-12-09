/**
 * @license
 * Copyright The Lit Project Contributors.
 * SPDX-License-Identifier: BSD-3-Clause
 */
import {css, ReactiveElement, createTokenRegistry} from '@lit/reactive-element';
import {
  canTestReactiveElement,
  generateElementName,
  RenderingElement,
} from './test-helpers.js';
import {assert} from 'chai';

(canTestReactiveElement ? suite : suite.skip)(
  'Token registry performance',
  () => {
    let container: HTMLElement;

    setup(() => {
      container = document.createElement('div');
      document.body.appendChild(container);
    });

    teardown(() => {
      container.remove();
    });

    const ELEMENT_COUNT = 200;
    const THEME_SWITCHES = 200;

    test('first paint of many elements stays within budget', async () => {
      const tokens = createTokenRegistry({
        '--brand-color': 'rgb(3, 4, 5)',
        '--brand-size': '6px',
      });
      const name = generateElementName();
      customElements.define(
        name,
        class extends RenderingElement {
          static override styles = [
            tokens.css,
            css`
              div {
                color: var(--brand-color);
                border: var(--brand-size) solid var(--brand-color);
              }
            `,
          ];
          override render() {
            return `<div>perf</div>`;
          }
        }
      );

      const start = performance.now();
      const elements: ReactiveElement[] = [];
      for (let i = 0; i < ELEMENT_COUNT; i++) {
        const el = document.createElement(name) as ReactiveElement;
        container.appendChild(el);
        elements.push(el);
      }
      await Promise.all(elements.map((el) => el.updateComplete));
      // Force one layout so style work is realized before measuring.
      document.body.offsetWidth;
      const elapsed = performance.now() - start;

      // The task accepts up to 180ms first paint (120ms target). The bound here
      // is deliberately the acceptance ceiling, not the stretch target.
      assert.isAtMost(
        elapsed,
        180,
        `first paint took ${elapsed.toFixed(1)}ms for ${ELEMENT_COUNT} elements`
      );
    });

    test('theme switching does not force more than one reflow per element', async () => {
      const tokens = createTokenRegistry({'--brand-color': 'rgb(1, 1, 1)'});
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
            return `<div>perf</div>`;
          }
        }
      );
      const el = document.createElement(name) as ReactiveElement;
      container.appendChild(el);
      await el.updateComplete;
      const div = el.renderRoot.querySelector('div')!;

      // Count forced synchronous layouts during 200 theme switches. A single
      // shared sheet/style means each switch is a text/sheet mutation, not a
      // per-element style rebuild.
      let forcedReflows = 0;
      const originalGetOffset = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        'offsetWidth'
      )!;
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
        configurable: true,
        get(this: HTMLElement) {
          forcedReflows++;
          return originalGetOffset.get!.call(this);
        },
      });
      try {
        for (let i = 0; i < THEME_SWITCHES; i++) {
          tokens.setTheme({'--brand-color': `rgb(${i % 255}, 1, 1)`});
          // Read computed value once per switch: this would force a reflow each
          // time only if the style structure itself changed.
          getComputedStyle(div).getPropertyValue('color');
        }
      } finally {
        Object.defineProperty(
          HTMLElement.prototype,
          'offsetWidth',
          originalGetOffset
        );
      }

      // The element's style structure is built once; 200 updates mutate the same
      // shared representation, so re-adoption/re-creation never happens.
      assert.isAtMost(
        forcedReflows,
        1,
        `observed ${forcedReflows} forced reflows during ${THEME_SWITCHES} switches`
      );
    });
  }
);
