/**
 * @license
 * Copyright The Lit Project Contributors.
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {LitElement, css, html} from 'lit';
import {customElement, property, state} from 'lit/decorators.js';
import type {Router} from './router.js';
import {RoutesNavigationEvent} from './routes.js';

/**
 * A slim navigation progress bar meant to be fixed to the top of the page.
 *
 * Bind it to the root `Router` controller:
 *
 * ```ts
 * render() {
 *   return html`
 *     <lit-router-progress .router=${this._router}></lit-router-progress>
 *     <nav>...</nav>
 *     ${this._router.outlet()}
 *   `;
 * }
 * ```
 *
 * The bar becomes visible as soon as a navigation starts (on link click,
 * before any route `enter()` guard resolves), advances while the guard is
 * pending, completes when the navigation commits, and collapses when the
 * latest navigation is rejected by a guard. When one navigation supersedes
 * another the bar simply follows the newest navigation's lifecycle. The
 * initial SSR/first-paint takeover navigation is silent and never flashes
 * the bar.
 *
 * Styling is driven by CSS custom properties such as
 * `--lit-router-progress-color` and `--lit-router-progress-height`.
 */
@customElement('lit-router-progress')
export class RouterProgressBar extends LitElement {
  static override styles = css`
    :host {
      --lit-router-progress-height: 3px;
      --lit-router-progress-color: #2f6fed;
      --lit-router-progress-track: transparent;
      --lit-router-progress-duration: 250ms;

      position: fixed;
      inset: 0 0 auto 0;
      z-index: 1000;
      display: block;
      height: var(--lit-router-progress-height);
      pointer-events: none;
    }

    .track {
      position: relative;
      width: 100%;
      height: 100%;
      background: var(--lit-router-progress-track);
      overflow: hidden;
      opacity: 1;
      transition: opacity var(--lit-router-progress-duration) ease;
    }

    .track[hidden] {
      display: none;
    }

    .fill {
      position: absolute;
      inset: 0 auto 0 0;
      width: 0%;
      height: 100%;
      background: var(--lit-router-progress-color);
      border-radius: 0 999px 999px 0;
      transition:
        width 400ms cubic-bezier(0.22, 1, 0.36, 1),
        opacity var(--lit-router-progress-duration) ease;
      will-change: width;
    }

    .track[data-state='cancelled'] .fill {
      transition: width 150ms ease-out;
    }

    @media (prefers-reduced-motion: reduce) {
      .fill,
      .track {
        transition: none;
      }
    }
  `;

  /**
   * The root Router instance whose navigations drive the bar. When set, only
   * events from that router are handled.
   */
  @property({attribute: false})
  router?: Router;

  @state()
  private _visible = false;

  @state()
  private _width = 0;

  @state()
  private _state: 'idle' | 'started' | 'committed' | 'cancelled' = 'idle';

  private _hideTimer: ReturnType<typeof setTimeout> | undefined;
  private _frame1 = 0;
  private _frame2 = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(
      RoutesNavigationEvent.eventName,
      this._onNavigationEvent
    );
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(
      RoutesNavigationEvent.eventName,
      this._onNavigationEvent
    );
    clearTimeout(this._hideTimer);
    cancelAnimationFrame(this._frame1);
    cancelAnimationFrame(this._frame2);
  }

  private _onNavigationEvent = (event: Event): void => {
    const navigationEvent = event as RoutesNavigationEvent;
    if (this.router !== undefined && navigationEvent.routes !== this.router) {
      return;
    }

    const {phase} = navigationEvent.state;
    this._state = phase;
    clearTimeout(this._hideTimer);
    cancelAnimationFrame(this._frame1);
    cancelAnimationFrame(this._frame2);

    if (phase === 'started') {
      this._visible = true;
      this._width = 8;
      // Advance to a near-complete indeterminate-ish width; the commit event
      // drives the final 100%.
      this._frame1 = requestAnimationFrame(() => {
        this._frame2 = requestAnimationFrame(() => {
          this._width = 85;
        });
      });
    } else if (phase === 'committed') {
      this._width = 100;
      this._hideTimer = setTimeout(() => {
        this._visible = false;
        this._state = 'idle';
        this._width = 0;
      }, 350);
    } else if (phase === 'cancelled') {
      this._width = 0;
      this._hideTimer = setTimeout(() => {
        this._visible = false;
        this._state = 'idle';
      }, 200);
    }
  };

  override render() {
    return html`
      <div
        class="track"
        role="progressbar"
        aria-label="Page navigation"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow=${Math.round(this._width)}
        data-state=${this._state}
        ?hidden=${!this._visible}
      >
        <div class="fill" style="width: ${this._width}%"></div>
      </div>
    `;
  }
}
