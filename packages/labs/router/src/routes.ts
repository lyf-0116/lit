/**
 * @license
 * Copyright The Lit Project Contributors.
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: BSD-3-Clause
 */

/// <reference types="urlpattern-polyfill" />

import type {ReactiveController, ReactiveControllerHost} from 'lit';

export interface BaseRouteConfig {
  name?: string | undefined;
  render?: (params: {[key: string]: string | undefined}) => unknown;
  enter?: (params: {
    [key: string]: string | undefined;
  }) => Promise<boolean> | boolean;
}

/**
 * A RouteConfig that matches against a `path` string. `path` must be a
 * [`URLPattern` compatible pathname pattern](https://developer.mozilla.org/en-US/docs/Web/API/URLPattern/pathname).
 */
export interface PathRouteConfig extends BaseRouteConfig {
  path: string;
}

/**
 * A RouteConfig that matches against a given [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URLPattern)
 *
 * While `URLPattern` can match against protocols, hostnames, and ports,
 * routes will only be checked for matches if they're part of the current
 * origin. This means that the pattern is limited to checking `pathname` and
 * `search`.
 */
export interface URLPatternRouteConfig extends BaseRouteConfig {
  pattern: URLPattern;
}

/**
 * A description of a route, which path or pattern to match against, and a
 * render() callback used to render a match to the outlet.
 */
export type RouteConfig = PathRouteConfig | URLPatternRouteConfig;

/**
 * A correlation token for one navigation through the router tree.
 *
 * The root `Router` creates one token per top-level navigation (a click,
 * `popstate`, or programmatic `goto()`). When a parent `Routes` controller
 * propagates a trailing `/*` match to a child controller it passes the very
 * same token, so the whole parent/child chain shares one sequence number.
 *
 * Each controller remembers the highest token id it has seen and only
 * commits state for the newest one. An earlier navigation whose `enter()`
 * guard resolves late is therefore discarded as superseded instead of
 * overwriting the route of the latest click.
 */
export interface Navigation {
  /** Monotonically increasing id, unique across the router tree. */
  readonly id: number;
  /** The top-level pathname targeted by this navigation. */
  readonly pathname: string;
  /**
   * Whether this navigation adopts content already rendered on first paint
   * (for example server-rendered output). Takeover navigations are silent:
   * they do not start the progress bar and do not clear the outlet.
   */
  readonly takeover: boolean;
}

/**
 * The lifecycle phase of a navigation as observed by a `Routes` controller.
 *
 * - `idle`: no navigation in flight (the initial state).
 * - `started`: a navigation began; the address and optimistic UI may lead.
 * - `committed`: the latest navigation passed its guards and wrote state.
 * - `cancelled`: the navigation was rejected by an `enter()` guard.
 */
export type NavigationPhase = 'idle' | 'started' | 'committed' | 'cancelled';

export interface NavigationState {
  readonly phase: NavigationPhase;
  readonly id: number;
  readonly pathname: string;
  readonly takeover: boolean;
}

/**
 * Why a `goto()` call did not commit route state.
 *
 * - `rejected`: the matched route's `enter()` returned `false`.
 * - `superseded`: a newer navigation started before this one settled.
 */
export type NavigationOutcome = 'committed' | 'rejected' | 'superseded';

export interface GotoResult {
  /** Whether this navigation committed the current route state. */
  readonly committed: boolean;
  readonly outcome: NavigationOutcome;
  readonly navigation: Navigation;
}

export interface GotoOptions {
  /**
   * The shared navigation token. Supplied by a parent when propagating a
   * tail match so parent and child participate in the same sequence.
   */
  readonly navigation?: Navigation;
  /** Mark the initial first-paint/SSR takeover navigation. */
  readonly takeover?: boolean;
}

// A process-wide counter so tokens created by different router trees (and by
// standalone `Routes` controllers) never share an id.
let navigationIdCounter = 0;

const createNavigation = (pathname: string, takeover: boolean): Navigation => ({
  id: ++navigationIdCounter,
  pathname,
  takeover,
});

// A cache of URLPatterns created for PathRouteConfig.
// Rather than converting all given RoutConfigs to URLPatternRouteConfig, this
// lets us make `routes` mutable so users can add new PathRouteConfigs
// dynamically.
const patternCache = new WeakMap<PathRouteConfig, URLPattern>();

const isPatternConfig = (route: RouteConfig): route is URLPatternRouteConfig =>
  (route as URLPatternRouteConfig).pattern !== undefined;

const getPattern = (route: RouteConfig) => {
  if (isPatternConfig(route)) {
    return route.pattern;
  }
  let pattern = patternCache.get(route);
  if (pattern === undefined) {
    patternCache.set(route, (pattern = new URLPattern({pathname: route.path})));
  }
  return pattern;
};

/**
 * A reactive controller that performs location-based routing using a
 * configuration of URL patterns and associated render callbacks.
 */
export class Routes implements ReactiveController {
  private readonly _host: ReactiveControllerHost & HTMLElement;

  /*
   * The currently installed set of routes in precedence order.
   *
   * This array is mutable. To dynamically add a new route you can write:
   *
   * ```ts
   * this._routes.routes.push({
   *   path: '/foo',
   *   render: () => html`<p>Foo</p>`,
   * });
   * ```
   *
   * Mutating this property does not trigger any route transitions. If the
   * changes may result is a different route matching for the current path, you
   * must instigate a route update with `goto()`.
   */
  routes: Array<RouteConfig> = [];

  /**
   * A default fallback route which will always be matched if none of the
   * {@link routes} match. Implicitly matches to the path "/*".
   */
  fallback?: BaseRouteConfig;

  /*
   * The current set of child Routes controllers. These are connected via
   * the routes-connected event.
   */
  private readonly _childRoutes: Array<Routes> = [];

  private _parentRoutes: Routes | undefined;

  /*
   * State related to the current matching route.
   *
   * We keep this so that consuming code can access current parameters, and so
   * that we can propagate tail matches to child routes if they are added after
   * navigation / matching.
   */
  private _currentPathname: string | undefined;
  private _currentRoute: RouteConfig | undefined;
  private _currentParams: {
    [key: string]: string | undefined;
  } = {};

  /*
   * Navigation sequencing state.
   *
   * `_latestNavigationId` is the newest sequence id this controller has
   * seen at `goto()` entry. A pending navigation whose token id no longer
   * matches it is stale and must not commit. `_committedNavigation` is the
   * token of the last navigation that actually wrote route state; it is also
   * propagated to child routes that connect after a render.
   */
  private _latestNavigationId = 0;
  private _committedNavigation: Navigation | undefined;
  private _committedPathname: string | undefined;
  /*
   * The path a menu should highlight. It leads the navigation: it is set to
   * the target as soon as a goto starts (so the clicked menu item highlights
   * immediately), and it reverts to the last committed path if the navigation
   * is rejected. A superseded call leaves it at the newest target, which the
   * newer goto already set.
   */
  private _activePathname: string | undefined;
  private _navigationState: NavigationState = {
    phase: 'idle',
    id: 0,
    pathname: '',
    takeover: false,
  };

  /**
   * Callback to call when this controller is disconnected.
   *
   * It's critical to call this immediately in hostDisconnected so that this
   * controller instance doesn't receive a tail match meant for another route.
   */
  // TODO (justinfagnani): Do we need this now that we have a direct reference
  // to the parent? We can call `this._parentRoutes.disconnect(this)`.
  private _onDisconnect: (() => void) | undefined;

  constructor(
    host: ReactiveControllerHost & HTMLElement,
    routes: Array<RouteConfig>,
    options?: {fallback?: BaseRouteConfig}
  ) {
    (this._host = host).addController(this);
    this.routes = [...routes];
    this.fallback = options?.fallback;
  }

  /**
   * Returns a URL string of the current route, including parent routes,
   * optionally replacing the local path with `pathname`.
   */
  link(pathname?: string): string {
    if (pathname?.startsWith('/')) {
      return pathname;
    }
    if (pathname?.startsWith('.')) {
      throw new Error('Not implemented');
    }
    pathname ??= this._currentPathname;
    return (this._parentRoutes?.link() ?? '') + pathname;
  }

  /**
   * The latest navigation lifecycle state observed by this controller.
   *
   * The root `Router`'s state drives a top progress bar and optimistic menu
   * highlighting. Child `Routes` controllers share the same navigation id via
   * tail propagation, but only the navigation owner (the controller that
   * created the token) emits lifecycle events and updates this snapshot for
   * UI consumers.
   */
  get navigation(): NavigationState {
    return this._navigationState;
  }

  /**
   * The sequence id of the navigation this controller has committed, or the
   * newest navigation token it has seen.
   *
   * A parent and the child `Routes` controllers it propagates a tail match
   * to share the same `Navigation` token, so their `navigationId` values
   * agree for one navigation. This is the correlation handle behind the
   * latest-wins sequencing.
   */
  get navigationId(): number {
    return this._committedNavigation?.id ?? this._latestNavigationId;
  }

  /**
   * The pathname argument of the last navigation that committed in this
   * controller. For the root `Router` this is the URL the outlet currently
   * renders and is the value the address bar must be restored to when a
   * guarded navigation is rejected.
   */
  get committedPathname(): string | undefined {
    return this._committedPathname;
  }

  /**
   * Returns whether `pathname` should be marked as the active navigation
   * target.
   *
   * While a navigation to `pathname` is in flight this returns `true` so a
   * menu item highlights immediately on click, before the guard resolves
   * and before the outlet renders. After the navigation commits it reflects
   * the committed path; if the navigation is cancelled the optimistic
   * highlight falls back to the previously committed route.
   *
   * Use the result to set `aria-current="page"` (or an `active` class) on
   * the corresponding menu link.
   */
  isActive(pathname: string): boolean {
    return this._activePathname === pathname;
  }

  /**
   * Navigates this routes controller to `pathname`.
   *
   * This does not navigate parent routes, so it isn't (yet) a general page
   * navigation API. It does navigate child routes if pathname matches a
   * pattern with a tail wildcard pattern (`/*`).
   */
  async goto(pathname: string, options: GotoOptions = {}): Promise<GotoResult> {
    const navigation = this._beginNavigation(pathname, options);
    // A goto call without a shared token owns the navigation it created and
    // announces its lifecycle to UI (progress bar, menu highlighting). Tail
    // propagation calls pass the parent's token and do not announce again.
    const ownsNavigation = options.navigation === undefined;

    if (ownsNavigation && !navigation.takeover) {
      // Announce the start synchronously, before any guard runs, so the
      // progress bar appears and the target menu item highlights immediately
      // on click. Route state is intentionally untouched: the previous page
      // stays rendered until this navigation commits.
      this._updateNavigationState({
        phase: 'started',
        id: navigation.id,
        pathname,
        takeover: false,
      });
      this._dispatchNavigationEvent(navigation);
      this._host.requestUpdate();
    }

    // TODO (justinfagnani): generalize this to handle query params and
    // fragments. It currently only handles path names because it's easier to
    // completely disregard the origin for now. The click handler only does
    // an in-page navigation if the origin matches anyway.
    let tailGroup: string | undefined;

    if (this.routes.length === 0 && this.fallback === undefined) {
      // If a routes controller has none of its own routes it acts like it has
      // one route of `/*` so that it passes the whole pathname as a tail
      // match.
      tailGroup = pathname;
      this._currentPathname = '';
      // Simulate a tail group with the whole pathname
      this._currentParams = {0: tailGroup};
    } else {
      const route = this._getRoute(pathname);
      if (route === undefined) {
        throw new Error(`No route found for ${pathname}`);
      }
      const pattern = getPattern(route);
      const result = pattern.exec({pathname});
      const params = result?.pathname.groups ?? {};
      tailGroup = getTailGroup(params);
      if (typeof route.enter === 'function') {
        const allowed = await route.enter(params);
        // A newer navigation started while this guard was pending. The latest
        // token owns the outlet; never let a late guard result commit over it.
        if (!this._isLatestNavigation(navigation)) {
          return this._handleSuperseded(navigation);
        }
        // If enter() returns false, cancel this navigation without changing
        // the committed route state. The root Router restores the address bar
        // to the last committed path when it observes this outcome.
        if (allowed === false) {
          return this._handleRejected(navigation, pathname, ownsNavigation);
        }
      }
      if (!this._isLatestNavigation(navigation)) {
        return this._handleSuperseded(navigation);
      }
      // Only update route state if this is still the latest navigation and the
      // enter handler completed successfully.
      this._currentRoute = route;
      this._currentParams = params;
      this._currentPathname =
        tailGroup === undefined
          ? pathname
          : pathname.substring(0, pathname.length - tailGroup.length);
    }

    // Record the committed token and full path so late-connected child routes
    // and active-menu tracking can join the same navigation.
    this._committedNavigation = navigation;
    this._committedPathname = pathname;

    if (ownsNavigation && !navigation.takeover) {
      this._updateNavigationState({
        phase: 'committed',
        id: navigation.id,
        pathname,
        takeover: false,
      });
      this._dispatchNavigationEvent(navigation);
    } else if (navigation.takeover) {
      // Takeover adopts first-paint/SSR content: stay quiet so no progress
      // bar flashes and no optimistic state disturbs the rendered outlet.
      this._updateNavigationState({
        phase: 'idle',
        id: navigation.id,
        pathname,
        takeover: true,
      });
    }

    // Propagate the tail match to children
    if (tailGroup !== undefined) {
      for (const childRoutes of this._childRoutes) {
        // Share the exact same navigation token instead of starting an
        // independent sequence in the child. Parent and child then agree on
        // which navigation is latest, so a slow child guard cannot leave the
        // list updated while the detail page stays on the old route.
        void childRoutes.goto(tailGroup, {navigation});
      }
    }
    this._host.requestUpdate();

    return {committed: true, outcome: 'committed', navigation};
  }

  /**
   * Resolves the token for this goto call and records it as the newest
   * sequence seen by this controller.
   */
  private _beginNavigation(pathname: string, options: GotoOptions): Navigation {
    const navigation =
      options.navigation ??
      createNavigation(pathname, options.takeover === true);
    if (navigation.id > this._latestNavigationId) {
      this._latestNavigationId = navigation.id;
    }
    // Optimistically move the menu highlight to the target immediately; the
    // route outlet itself is only updated on commit.
    this._activePathname = pathname;
    return navigation;
  }

  private _isLatestNavigation(navigation: Navigation): boolean {
    return navigation.id === this._latestNavigationId;
  }

  private _updateNavigationState(state: NavigationState): void {
    this._navigationState = state;
  }

  private _dispatchNavigationEvent(navigation: Navigation): void {
    this._host.dispatchEvent(
      new RoutesNavigationEvent(this, navigation, this._navigationState)
    );
  }

  private _handleRejected(
    navigation: Navigation,
    pathname: string,
    ownsNavigation: boolean
  ): GotoResult {
    // A guard blocked this navigation: revert the optimistic highlight to the
    // route that is still committed and rendered.
    this._activePathname = this._committedPathname;
    this._updateNavigationState({
      phase: 'cancelled',
      id: navigation.id,
      pathname,
      takeover: navigation.takeover,
    });
    if (ownsNavigation) {
      this._dispatchNavigationEvent(navigation);
    }
    this._host.requestUpdate();
    return {committed: false, outcome: 'rejected', navigation};
  }

  private _handleSuperseded(navigation: Navigation): GotoResult {
    // A newer navigation already owns the outlet and the address bar. Do not
    // emit a terminal event or request an update here: the winning navigation
    // drives the progress bar and rendering.
    return {committed: false, outcome: 'superseded', navigation};
  }

  /**
   * The result of calling the current route's render() callback.
   */
  outlet() {
    return this._currentRoute?.render?.(this._currentParams);
  }

  /**
   * The current parsed route parameters.
   */
  get params() {
    return this._currentParams;
  }

  /**
   * Matches `url` against the installed routes and returns the first match.
   */
  private _getRoute(pathname: string): RouteConfig | undefined {
    const matchedRoute = this.routes.find((r) =>
      getPattern(r).test({pathname: pathname})
    );
    if (matchedRoute || this.fallback === undefined) {
      return matchedRoute;
    }
    if (this.fallback) {
      // The fallback route behaves like it has a "/*" path. This is hidden from
      // the public API but is added here to return a valid RouteConfig.
      return {...this.fallback, path: '/*'};
    }
    return undefined;
  }

  hostConnected() {
    this._host.addEventListener(
      RoutesConnectedEvent.eventName,
      this._onRoutesConnected
    );
    const event = new RoutesConnectedEvent(this);
    this._host.dispatchEvent(event);
    this._onDisconnect = event.onDisconnect;
  }

  hostDisconnected() {
    // When this child routes controller is disconnected because a parent
    // outlet rendered a different template, disconnecting will ensure that
    // this controller doesn't receive a tail match meant for another route.
    this._onDisconnect?.();
    this._parentRoutes = undefined;
  }

  private _onRoutesConnected = (e: RoutesConnectedEvent) => {
    // Don't handle the event fired by this routes controller, which we get
    // because we do this.dispatchEvent(...)
    if (e.routes === this) {
      return;
    }

    const childRoutes = e.routes;
    this._childRoutes.push(childRoutes);
    childRoutes._parentRoutes = this;

    e.stopImmediatePropagation();
    e.onDisconnect = () => {
      // Remove route from this._childRoutes:
      // `>>> 0` converts -1 to 2**32-1
      this._childRoutes?.splice(
        this._childRoutes.indexOf(childRoutes) >>> 0,
        1
      );
    };

    const tailGroup = getTailGroup(this._currentParams);
    if (tailGroup !== undefined) {
      // Join the navigation that produced the current parameters so a child
      // connected after a render shares the parent's sequence number.
      void childRoutes.goto(tailGroup, {
        navigation: this._committedNavigation,
      });
    }
  };
}

/**
 * Returns the tail of a pathname groups object. This is the match from a
 * wildcard at the end of a pathname pattern, like `/foo/*`
 */
const getTailGroup = (groups: {[key: string]: string | undefined}) => {
  let tailKey: string | undefined;
  for (const key of Object.keys(groups)) {
    if (/\d+/.test(key) && (tailKey === undefined || key > tailKey!)) {
      tailKey = key;
    }
  }
  return tailKey && groups[tailKey];
};

/**
 * This event is fired from Routes controllers when their host is connected to
 * announce the child route and potentially connect to a parent routes controller.
 */
export class RoutesConnectedEvent extends Event {
  static readonly eventName = 'lit-routes-connected';
  readonly routes: Routes;
  onDisconnect?: () => void;

  constructor(routes: Routes) {
    super(RoutesConnectedEvent.eventName, {
      bubbles: true,
      composed: true,
      cancelable: false,
    });
    this.routes = routes;
  }
}

/**
 * Dispatched by a `Routes` controller when a navigation it owns moves
 * through its lifecycle (`started`, `committed`, or `cancelled`).
 *
 * The event bubbles and crosses shadow roots, so a progress bar or menu
 * rendered anywhere in the app can listen on `window` and filter by
 * `event.routes === router` for the root `Router`.
 */
export class RoutesNavigationEvent extends Event {
  static readonly eventName = 'lit-router-navigation';
  readonly routes: Routes;
  readonly navigation: Navigation;
  readonly state: NavigationState;

  constructor(routes: Routes, navigation: Navigation, state: NavigationState) {
    super(RoutesNavigationEvent.eventName, {
      bubbles: true,
      composed: true,
      cancelable: false,
    });
    this.routes = routes;
    this.navigation = navigation;
    this.state = state;
  }
}

declare global {
  interface HTMLElementEventMap {
    [RoutesConnectedEvent.eventName]: RoutesConnectedEvent;
    [RoutesNavigationEvent.eventName]: RoutesNavigationEvent;
  }
}
