/**
 * @license
 * Copyright The Lit Project Contributors.
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {Routes} from './routes.js';

// We cache the origin since it can't change
const origin = location.origin || location.protocol + '//' + location.host;

/**
 * A root-level router that installs global event listeners to intercept
 * navigation.
 *
 * This class extends Routes so that it can also have a route configuration.
 *
 * There should only be one Router instance on a page, since the Router
 * installs global event listeners on `window` and `document`. Nested
 * routes should be configured with the `Routes` class.
 */
export class Router extends Routes {
  override hostConnected() {
    super.hostConnected();
    window.addEventListener('click', this._onClick);
    window.addEventListener('popstate', this._onPopState);
    // Adopt the URL represented by the first paint (server-rendered output
    // or the document loaded at the current path). This is a takeover rather
    // than a new navigation: it must not start the progress bar, emit a
    // navigation-start event, or blank the outlet while guards run. The
    // matching route state is written synchronously for routes without
    // guards, so the already-rendered outlet is never emptied.
    void this.goto(window.location.pathname, {takeover: true});
  }

  override hostDisconnected() {
    super.hostDisconnected();
    window.removeEventListener('click', this._onClick);
    window.removeEventListener('popstate', this._onPopState);
  }

  private _onClick = (e: MouseEvent) => {
    const isNonNavigationClick =
      e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey;
    if (e.defaultPrevented || isNonNavigationClick) {
      return;
    }

    const anchor = e
      .composedPath()
      .find((n) => (n as HTMLElement).tagName === 'A') as
      | HTMLAnchorElement
      | undefined;
    if (
      anchor === undefined ||
      anchor.target !== '' ||
      anchor.hasAttribute('download') ||
      anchor.getAttribute('rel') === 'external'
    ) {
      return;
    }

    const href = anchor.href;
    if (href === '' || href.startsWith('mailto:')) {
      return;
    }

    const location = window.location;
    if (anchor.origin !== origin) {
      return;
    }

    e.preventDefault();
    if (href !== location.href) {
      window.history.pushState({}, '', href);
      // Lead with the address change so the URL reflects the click
      // immediately. The navigation sequence inside goto() decides whether
      // this navigation may commit; a rejected guard is rolled back in
      // _navigate().
      void this._navigate(anchor.pathname);
    }
  };

  private _onPopState = (_e: PopStateEvent) => {
    void this.goto(window.location.pathname);
  };

  /**
   * Runs a click-initiated navigation and repairs the history address when
   * the navigation is cancelled by a route guard.
   *
   * The click handler has already called `pushState` for the target URL, so
   * a rejected guard would otherwise leave the address bar pointing at a
   * page that never rendered. Replace that entry with the path of the last
   * committed route so URL and outlet agree and the rejected target does not
   * linger as the current entry. A superseded navigation needs no repair:
   * the newer click's `pushState` is already the current address and its
   * navigation is the one that commits.
   */
  private async _navigate(pathname: string): Promise<void> {
    const result = await this.goto(pathname);
    if (result.outcome !== 'rejected') {
      return;
    }
    const committedPathname = this.committedPathname;
    if (
      committedPathname !== undefined &&
      window.location.pathname !== committedPathname
    ) {
      window.history.replaceState({}, '', committedPathname);
    }
  }
}
