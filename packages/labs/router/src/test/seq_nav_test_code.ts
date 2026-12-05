/**
 * @license
 * Copyright The Lit Project Contributors.
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {LitElement, html, nothing} from 'lit';
import {customElement} from 'lit/decorators.js';
import {Router} from '@lit-labs/router/router.js';
import {Routes} from '@lit-labs/router/routes.js';

export interface SeqControl {
  pending: Map<
    string,
    {promise: Promise<boolean>; resolve: (value: boolean) => void}
  >;
  hold: (key: string) => Promise<boolean>;
  release: (key: string, value?: boolean) => boolean;
}

export interface SeqEventRecord {
  phase: string;
  id: number;
  pathname: string;
  takeover: boolean;
  root: boolean;
}

declare global {
  interface Window {
    __seqControl?: SeqControl;
    __seqEvents?: SeqEventRecord[];
    __seqApp?: SeqNavApp;
  }
}

const getControl = (): SeqControl => {
  if (window.__seqControl === undefined) {
    const pending = new Map<
      string,
      {promise: Promise<boolean>; resolve: (value: boolean) => void}
    >();
    window.__seqControl = {
      pending,
      hold(key: string) {
        let resolve!: (value: boolean) => void;
        const promise = new Promise<boolean>((r) => {
          resolve = r;
        });
        pending.set(key, {promise, resolve});
        return promise;
      },
      release(key: string, value = true) {
        const held = pending.get(key);
        if (held === undefined) {
          return false;
        }
        held.resolve(value);
        pending.delete(key);
        return true;
      },
    };
    window.__seqEvents = [];
    window.addEventListener('lit-router-navigation', (event) => {
      const navigationEvent = event as CustomEvent & {
        state: {phase: string; id: number; pathname: string; takeover: boolean};
        navigation: {id: number; takeover: boolean};
        routes: Routes;
      };
      window.__seqEvents?.push({
        phase: navigationEvent.state.phase,
        id: navigationEvent.navigation.id,
        pathname: navigationEvent.state.pathname,
        takeover: navigationEvent.navigation.takeover,
        root: navigationEvent.routes === window.__seqApp?._router,
      });
    });
  }
  return window.__seqControl;
};

const guardFor = (key: string) => async (): Promise<boolean> => {
  const held = getControl().pending.get(key);
  return held === undefined ? true : await held.promise;
};

@customElement('seq-progress')
export class SeqProgress extends LitElement {
  override render() {
    return html`<div
      class="track"
      id="track"
      data-phase="idle"
      style="height: 3px; background: #eee"
    >
      <div id="fill" style="height: 100%; width: 0%; background: blue"></div>
    </div>`;
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('lit-router-navigation', this._onNavigation);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('lit-router-navigation', this._onNavigation);
  }

  private _onNavigation = (event: Event) => {
    const navigationEvent = event as CustomEvent & {
      state: {phase: string; pathname: string};
      routes: Routes;
    };
    const app = window.__seqApp;
    if (app !== undefined && navigationEvent.routes !== app._router) {
      return;
    }
    const track = this.shadowRoot!.querySelector('#track') as HTMLElement;
    const fill = this.shadowRoot!.querySelector('#fill') as HTMLElement;
    track.dataset.phase = navigationEvent.state.phase;
    if (navigationEvent.state.phase === 'started') {
      track.style.display = 'block';
      fill.style.width = '60%';
    } else if (navigationEvent.state.phase === 'committed') {
      fill.style.width = '100%';
    } else if (navigationEvent.state.phase === 'cancelled') {
      fill.style.width = '0%';
      track.style.display = 'none';
    }
  };
}

@customElement('seq-list-page')
export class SeqListPage extends LitElement {
  _routes = new Routes(this, [
    {
      path: ':id',
      enter: async ({id}) => {
        const held = getControl().pending.get(`list:${id}`);
        return held === undefined ? true : await held.promise;
      },
      render: ({id}) => html`<h3 id="list-title">List item ${id}</h3>`,
    },
  ]);

  override render() {
    return html`<section>${this._routes.outlet()}</section>`;
  }
}

@customElement('seq-detail-page')
export class SeqDetailPage extends LitElement {
  _routes = new Routes(this, [
    {
      path: ':id',
      enter: async ({id}) => {
        const held = getControl().pending.get(`detail:${id}`);
        return held === undefined ? true : await held.promise;
      },
      render: ({id}) => html`<h3 id="detail-title">Detail ${id}</h3>`,
    },
  ]);

  override render() {
    return html`<section>${this._routes.outlet()}</section>`;
  }
}

@customElement('seq-nav-app')
export class SeqNavApp extends LitElement {
  _router = new Router(
    this,
    [
      {path: '/', render: () => html`<h2 id="page-title">Home</h2>`},
      {
        path: '/seq-slow',
        enter: guardFor('/seq-slow'),
        render: () => html`<h2 id="page-title">Slow Page</h2>`,
      },
      {
        path: '/seq-race-a',
        enter: guardFor('/seq-race-a'),
        render: () => html`<h2 id="page-title">Race A</h2>`,
      },
      {
        path: '/seq-race-b',
        render: () => html`<h2 id="page-title">Race B</h2>`,
      },
      {
        path: '/seq-blocked',
        enter: guardFor('/seq-blocked'),
        render: () => html`<h2 id="page-title">Blocked</h2>`,
      },
      {
        path: '/seq-takeover',
        render: () => html`<h2 id="page-title">Takeover</h2>`,
      },
      {
        path: '/seq-list/*',
        render: () => html`<seq-list-page></seq-list-page>`,
      },
      {
        path: '/seq-detail/*',
        render: () => html`<seq-detail-page></seq-detail-page>`,
      },
    ],
    {
      fallback: {
        render: () => html`<h2 id="page-title">Fallback</h2>`,
      },
    }
  );

  override render() {
    const links: Array<[string, string]> = [
      ['home', '/'],
      ['slow', '/seq-slow'],
      ['raceA', '/seq-race-a'],
      ['raceB', '/seq-race-b'],
      ['blocked', '/seq-blocked'],
      ['list1', '/seq-list/1'],
      ['detail2', '/seq-detail/2'],
      ['takeover', '/seq-takeover'],
    ];
    return html`
      <seq-progress></seq-progress>
      <nav>
        ${links.map(
          ([id, href]) => html`
            <a
              id="menu-${id}"
              href="${href}"
              aria-current=${this._router.isActive(href) ? 'page' : nothing}
              >${id}</a
            >
          `
        )}
      </nav>
      <main>${this._router.outlet()}</main>
    `;
  }
}

export const installSeqHarness = (win: Window): SeqNavApp => {
  getControl();
  const app = win.document.createElement('seq-nav-app') as SeqNavApp;
  win.__seqApp = app;
  win.document.body.append(app);
  return app;
};

// Initialize the deferred-guard control and event recorder as soon as the
// test iframe loads this module.
getControl();
