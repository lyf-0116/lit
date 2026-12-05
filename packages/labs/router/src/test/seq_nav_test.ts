/**
 * @license
 * Copyright The Lit Project Contributors.
 * SPDX-License-Identifier: BSD-3-Clause
 */

import {assert} from 'chai';
import type {
  SeqNavApp,
  SeqControl,
  SeqEventRecord,
} from './seq_nav_test_code.js';

const canTest =
  window.ShadowRoot &&
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  !(window as any).ShadyDOM?.inUse;

(canTest ? suite : suite.skip)('Router navigation sequencing', () => {
  let container: HTMLIFrameElement;

  setup(async () => {
    container = document.createElement('iframe');
    document.body.appendChild(container);
  });

  teardown(() => {
    container?.remove();
  });

  const loadTestModule = async (filename: string) => {
    const testModuleUrl = new URL(filename, import.meta.url);
    container.src = testModuleUrl.href;
    await new Promise<void>((resolve) => {
      const loadListener = () => {
        container.removeEventListener('load', loadListener);
        resolve();
      };
      container.addEventListener('load', loadListener);
    });
  };

  const tick = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  const waitFor = async (
    predicate: () => boolean,
    timeout = 4000
  ): Promise<void> => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (predicate()) {
        return;
      }
      await tick(10);
    }
    throw new Error('Timed out waiting for condition');
  };

  const setupApp = async (initialPath = '/') => {
    await loadTestModule('./seq_nav_test.html');
    const win = container.contentWindow!;
    const doc = container.contentDocument!;
    win.history.pushState({}, '', initialPath);
    const app = doc.createElement('seq-nav-app') as SeqNavApp;
    (win as unknown as {__seqApp?: SeqNavApp}).__seqApp = app;
    doc.body.append(app);
    await app.updateComplete;
    return {win, doc, app};
  };

  const control = (win: Window): SeqControl =>
    (win as unknown as {__seqControl: SeqControl}).__seqControl;
  const events = (win: Window): SeqEventRecord[] =>
    (win as unknown as {__seqEvents: SeqEventRecord[]}).__seqEvents;
  const menu = (app: SeqNavApp, id: string): HTMLAnchorElement =>
    app.shadowRoot!.querySelector(`#menu-${id}`) as HTMLAnchorElement;
  const pageTitle = (app: SeqNavApp): string | null =>
    app.shadowRoot!.querySelector('main h2#page-title')?.textContent ?? null;

  test('initial goto is a silent takeover of the first-paint URL', async () => {
    const {win, app} = await setupApp('/seq-takeover');

    assert.equal(win.location.pathname, '/seq-takeover');
    assert.equal(pageTitle(app), 'Takeover');
    assert.deepEqual(events(win), []);

    const progress = app.shadowRoot!.querySelector('seq-progress')!;
    const track = progress.shadowRoot!.querySelector('#track') as HTMLElement;
    assert.equal(track.dataset.phase, 'idle');
    assert.equal(menu(app, 'takeover').getAttribute('aria-current'), 'page');
    assert.equal(menu(app, 'home').getAttribute('aria-current'), null);
  });

  test('click highlights immediately and renders only after guard allows', async () => {
    const {win, app} = await setupApp('/');
    assert.equal(pageTitle(app), 'Home');

    control(win).hold('/seq-slow');
    menu(app, 'slow').click();

    await waitFor(() =>
      events(win).some(
        (e) => e.phase === 'started' && e.pathname === '/seq-slow'
      )
    );

    assert.equal(win.location.pathname, '/seq-slow');
    assert.equal(menu(app, 'slow').getAttribute('aria-current'), 'page');
    assert.equal(menu(app, 'home').getAttribute('aria-current'), null);
    // The previous page stays in the outlet while the guard is pending.
    assert.equal(pageTitle(app), 'Home');

    const progress = app.shadowRoot!.querySelector('seq-progress')!;
    const track = progress.shadowRoot!.querySelector('#track') as HTMLElement;
    const fill = progress.shadowRoot!.querySelector('#fill') as HTMLElement;
    assert.equal(track.dataset.phase, 'started');
    assert.equal(fill.style.width, '60%');

    assert.isTrue(control(win).release('/seq-slow', true));
    await waitFor(() => pageTitle(app) === 'Slow Page');
    await app.updateComplete;

    assert.equal(pageTitle(app), 'Slow Page');
    assert.equal(menu(app, 'slow').getAttribute('aria-current'), 'page');
    assert.isTrue(
      events(win).some(
        (e) => e.phase === 'committed' && e.pathname === '/seq-slow'
      )
    );
  });

  test('guard rejection restores the committed path and reverts the menu', async () => {
    const {win, app} = await setupApp('/');

    control(win).hold('/seq-blocked');
    menu(app, 'blocked').click();
    await waitFor(() =>
      events(win).some(
        (e) => e.phase === 'started' && e.pathname === '/seq-blocked'
      )
    );

    assert.equal(win.location.pathname, '/seq-blocked');
    assert.equal(menu(app, 'blocked').getAttribute('aria-current'), 'page');
    assert.equal(pageTitle(app), 'Home');

    assert.isTrue(control(win).release('/seq-blocked', false));
    await waitFor(() => win.location.pathname === '/');
    await tick(50);

    assert.equal(win.location.pathname, '/');
    assert.equal(pageTitle(app), 'Home');
    assert.equal(menu(app, 'blocked').getAttribute('aria-current'), null);
    assert.equal(menu(app, 'home').getAttribute('aria-current'), 'page');
    assert.isTrue(
      events(win).some(
        (e) => e.phase === 'cancelled' && e.pathname === '/seq-blocked'
      )
    );
    assert.isFalse(
      events(win).some(
        (e) => e.phase === 'committed' && e.pathname === '/seq-blocked'
      )
    );
  });

  test('only the latest navigation commits when guards resolve out of order', async () => {
    const {win, app} = await setupApp('/');

    control(win).hold('/seq-race-a');
    menu(app, 'raceA').click();
    await waitFor(() =>
      events(win).some(
        (e) => e.phase === 'started' && e.pathname === '/seq-race-a'
      )
    );

    // The second click has no guard and commits immediately.
    menu(app, 'raceB').click();
    await waitFor(() => pageTitle(app) === 'Race B');

    assert.equal(win.location.pathname, '/seq-race-b');
    assert.equal(menu(app, 'raceB').getAttribute('aria-current'), 'page');
    assert.equal(menu(app, 'raceA').getAttribute('aria-current'), null);

    // The first navigation's guard resolves late; it must be discarded.
    assert.isTrue(control(win).release('/seq-race-a', true));
    await tick(100);

    assert.equal(pageTitle(app), 'Race B');
    assert.equal(win.location.pathname, '/seq-race-b');
    assert.isFalse(
      events(win).some(
        (e) => e.phase === 'committed' && e.pathname === '/seq-race-a'
      )
    );
  });

  test('parent and child share one sequence across tail propagation', async () => {
    const {win, app} = await setupApp('/');

    control(win).hold('list:1');
    menu(app, 'list1').click();
    await waitFor(
      () => app.shadowRoot!.querySelector('seq-list-page') !== null
    );
    await tick(50);

    const listPage = app.shadowRoot!.querySelector('seq-list-page')!;
    assert.isNull(listPage.shadowRoot!.querySelector('#list-title'));

    menu(app, 'detail2').click();
    await waitFor(
      () =>
        app
          .shadowRoot!.querySelector('seq-detail-page')
          ?.shadowRoot!.querySelector('#detail-title')?.textContent ===
        'Detail 2'
    );
    await tick(100);

    const detailPage = app.shadowRoot!.querySelector('seq-detail-page')!;
    assert.equal(
      detailPage.shadowRoot!.querySelector('#detail-title')?.textContent,
      'Detail 2'
    );
    assert.isNull(app.shadowRoot!.querySelector('seq-list-page'));
    assert.equal(win.location.pathname, '/seq-detail/2');

    const rootId = (app as unknown as {_router: {navigationId: number}})._router
      .navigationId;
    const childId = (detailPage as unknown as {_routes: {navigationId: number}})
      ._routes.navigationId;
    assert.isDefined(rootId);
    assert.equal(rootId, childId);

    // Releasing the stale list child guard must not overwrite the detail.
    assert.isTrue(control(win).release('list:1', true));
    await tick(100);
    assert.equal(
      detailPage.shadowRoot!.querySelector('#detail-title')?.textContent,
      'Detail 2'
    );
  });
});
