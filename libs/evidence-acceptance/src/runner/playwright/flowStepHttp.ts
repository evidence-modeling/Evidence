import type { APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { compactCanonicalJson } from '@evidence/schema';
import { HAL_MEDIA_TYPE, PROBLEM_MEDIA_TYPE } from '@evidence/api/delivery';
import {
  expandPath,
  type SuiteProjection,
  type SuiteStep,
} from '@evidence/acceptance-compiler';
import { bindEvidenceIds } from '../../suite/evidenceIds.js';
import { authHeaders, type AuthProfiles } from '../authProfiles.js';
import type { SuiteDrift } from '../suiteDrift.js';
import { parseNavigation } from '../httpNavigation.js';
import { requireRealResponse } from '../realTarget.js';

import { webUrl } from '../webUrl.js';
import type { CaptureVariables } from './flowStepState.js';

export interface HttpRunOptions {
  targetUrl: string;
  execution: SuiteProjection['execution'];
  authProfiles?: AuthProfiles;
  timeoutMs: number;
  strictDrift: boolean;
  asOf?: string;
  scope?: string;
  stubMap: ReadonlyMap<string, string>;
  inspectDrift?: SuiteDrift;
  /** Interactive chains require a real affordance and constrain its origin. */
  interactive?: boolean;
  discoveryRead?: (step: SuiteStep) =>
    | {
        contextRef: string;
        roles: readonly string[];
        route: SuiteStep['route'];
      }
    | undefined;
  signal?: AbortSignal;
}

export interface HttpResponse {
  url: URL;
  status: number;
  headers: Headers;
  body: unknown;
  invalidJson: boolean;
  ifMatch?: 'current' | 'stale';
  navigation: {
    link(
      rel: string,
      name?: string,
    ): { href: string; templated: boolean } | undefined;
    listNavigation(): {
      kind: 'link';
      rel: string;
      name?: string;
      href: string;
    }[];
  };
}

export type HttpTransport = (
  url: URL,
  request: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeout: number;
    isolated: boolean;
  },
) => Promise<{ status: number; headers: Headers; text: string }>;

export function locationOf(response: HttpResponse): URL {
  const location = response.headers.get('location');
  if (!location || /[{}\\\s]/.test(location))
    throw new Error('Invalid or missing Location header');
  return webUrl(location, response.url.href);
}

interface SendOptions {
  read?: boolean;
  clock?: string;
  key?: string;
  inputs?: Record<string, unknown>;
  etag?: string;
}

export interface FlowHttp {
  send(step: SuiteStep, url: URL, options?: SendOptions): Promise<HttpResponse>;
  publicPathOf(url: URL): string;
  allowedAddress(url: URL, step: SuiteStep, read?: boolean): boolean;
  routeAddress(url: URL, owner: string): { destination: URL; address: URL };
}

export function configureHttpBases(
  targetUrl: string,
  stubMap: ReadonlyMap<string, string>,
): URL[] {
  return [
    new URL(targetUrl),
    ...Array.from(stubMap.values(), (url) => new URL(url)),
  ].sort((a, b) => b.pathname.length - a.pathname.length);
}

export function createFlowHttp(
  options: Pick<
    HttpRunOptions,
    | 'targetUrl'
    | 'scope'
    | 'stubMap'
    | 'execution'
    | 'authProfiles'
    | 'asOf'
    | 'timeoutMs'
    | 'interactive'
  >,
  bases: readonly URL[],
  transport: HttpTransport,
  stubs: { address(owner: string, pathname: string, search: string): URL },
  {
    responseOf,
    variables,
  }: {
    responseOf(ref: string): HttpResponse | undefined;
    variables: CaptureVariables;
  },
  evidenceIds: ReadonlyMap<string, string>,
): FlowHttp {
  const { targetUrl, scope } = options;
  function publicPathOf(url: URL): string {
    const base = bases.find(
      (base) =>
        base.origin === url.origin &&
        base.pathname !== '/' &&
        url.pathname.startsWith(`${base.pathname}/`),
    );
    return base ? url.pathname.slice(base.pathname.length) : url.pathname;
  }
  function allowedAddress(url: URL, step: SuiteStep, read = false) {
    return (
      bases.some(
        (base) =>
          base.origin === url.origin &&
          (base.pathname === '/' ||
            url.pathname.startsWith(`${base.pathname}/`)),
      ) &&
      (read ||
        publicPathOf(url) +
          (step.navigation.kind === 'entry' ? url.search : '') ===
          expandPath(
            step.navigation.kind === 'entry'
              ? step.navigation.path
              : step.route.path,
            variables(step.parameters),
          ))
    );
  }
  function routeAddress(url: URL, owner: string) {
    if (!scope) return { destination: url, address: url };
    const publicPath = publicPathOf(url);
    const mapped = owner === scope ? targetUrl : options.stubMap.get(owner);
    if (!mapped)
      return {
        destination: stubs.address(owner, publicPath, url.search),
        address: url,
      };
    const base = new URL(mapped);
    const alreadyMapped =
      url.origin === base.origin &&
      (base.pathname === '/' || url.pathname.startsWith(`${base.pathname}/`));
    const address = alreadyMapped
      ? url
      : webUrl(`${mapped}${publicPath}${url.search}`);
    return { destination: address, address };
  }
  async function send(
    step: SuiteStep,
    url: URL,
    {
      read = false,
      clock = step.asOf,
      key,
      inputs = step.inputs,
      etag,
    }: SendOptions = {},
  ): Promise<HttpResponse> {
    const method = read ? 'GET' : step.route.method;
    const hasBody = method !== 'GET' && method !== 'DELETE';
    const priorEtag = step.ifMatchFrom
      ? responseOf(step.ifMatchFrom)?.headers.get('etag')
      : undefined;
    const match = step.staleIfMatch ? '"stale"' : priorEtag;
    if (step.ifMatchFrom && !match)
      throw new Error(`Missing ETag from ${step.ifMatchFrom}`);
    if (options.interactive && !allowedAddress(url, step, read))
      throw new Error(
        'Navigation leaves the configured backend or does not match the modeled operation.',
      );
    const { destination, address } = routeAddress(url, step.contextRef);
    const localStub = destination !== address;
    const auth = options.execution.auth;
    const sensitiveIdentity =
      auth.scheme === 'bearer' ||
      auth.scheme === 'apiKey' ||
      options.authProfiles !== undefined;
    if (
      !localStub &&
      sensitiveIdentity &&
      !bases.some((base) => base.origin === destination.origin)
    )
      throw new Error(
        `Unconfigured HTTP origin in navigation: ${destination.origin}`,
      );
    const clockHeader = options.execution.acceptance.clockHeader;
    const identity = localStub
      ? {
          ...(!step.omitAuth && {
            'x-evidence-role': step.actingRoleRef,
            'x-evidence-actor': step.actor
              ? bindEvidenceIds(step.actor, evidenceIds)
              : (step.actorSlot ?? 'primary'),
          }),
          'x-evidence-asof': options.asOf ?? clock,
        }
      : authHeaders(step, options.execution, options.authProfiles, evidenceIds);
    // A server may have set a cookie during the prefix; don't reuse it for
    // authentication-negative checks or when switching subjects.
    const { status, headers, text } = await transport(destination, {
      method,
      headers: {
        accept: `${HAL_MEDIA_TYPE}, ${PROBLEM_MEDIA_TYPE}`,
        ...identity,
        ...(localStub && !read && { 'x-evidence-step': step.ref }),
        ...(!localStub &&
          clockHeader && { [clockHeader]: options.asOf ?? clock }),
        ...(etag && { 'If-None-Match': etag }),
        ...(method === 'POST' &&
          step.route.idempotencyHeader && {
            [step.route.idempotencyHeader.name]: key ?? randomUUID(),
          }),
        ...(match && { 'If-Match': match }),
        ...(hasBody && { 'content-type': 'application/json' }),
      },
      ...(hasBody && {
        body: compactCanonicalJson(bindEvidenceIds(inputs, evidenceIds)),
      }),
      isolated: step.omitAuth === true || step.actorSlot === 'foreign',
      timeout: options.timeoutMs,
    }).catch(() => {
      throw new Error(
        `HTTP ${method} failed for ${address.origin}${address.pathname}`,
      );
    });
    requireRealResponse(headers);
    let body: unknown;
    let invalidJson = false;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        invalidJson = true;
      }
    }
    return {
      url: address,
      status,
      headers,
      body,
      invalidJson,
      ...(match &&
        priorEtag && { ifMatch: match === priorEtag ? 'current' : 'stale' }),
      navigation: parseNavigation(body),
    };
  }

  return { send, publicPathOf, allowedAddress, routeAddress };
}

export function createPlaywrightTransport(
  request: APIRequestContext,
  createIsolatedRequest: () => Promise<APIRequestContext>,
  signal?: AbortSignal,
): HttpTransport {
  return async (url, { isolated, body, ...init }) => {
    signal?.throwIfAborted();
    const context = isolated ? await createIsolatedRequest() : request;
    let cancelled: Promise<void> | undefined;
    const abort = () => {
      cancelled = context
        .dispose({ reason: 'Acceptance run stopped' })
        .catch(() => undefined);
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();
      const response = await context.fetch(url.href, {
        ...init,
        data: body,
        maxRedirects: 0,
      });
      try {
        const headers = new Headers();
        for (const { name, value } of response.headersArray())
          headers.append(name, value);
        return {
          status: response.status(),
          headers,
          text: await response.text(),
        };
      } finally {
        await response.dispose();
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      if (cancelled) await cancelled;
      else if (isolated) await context.dispose();
    }
  };
}
