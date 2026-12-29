import { expandPath, type SuiteStep } from '@evidence/acceptance-compiler';
import { followHal } from '../httpNavigation.js';
import { MockTargetError } from '../realTarget.js';
import { webUrl } from '../webUrl.js';
import {
  locationOf,
  type FlowHttp,
  type HttpResponse,
  type HttpRunOptions,
} from './flowStepHttp.js';
import type { FlowStepState } from './flowStepState.js';

export function createFlowStepNavigation(
  steps: readonly SuiteStep[],
  options: Pick<
    HttpRunOptions,
    'discoveryRead' | 'interactive' | 'signal' | 'targetUrl'
  >,
  {
    send,
    allowedAddress,
    routeAddress,
  }: Pick<FlowHttp, 'send' | 'allowedAddress' | 'routeAddress'>,
  {
    responseOf,
    dependenciesPassed,
    stepOf,
    variables,
  }: Pick<
    FlowStepState,
    'responseOf' | 'dependenciesPassed' | 'stepOf' | 'variables'
  >,
) {
  const { targetUrl } = options;
  const discovered = new Map<string, HttpResponse>();
  const discoveryDependents = new Map<string, SuiteStep[]>();
  for (const step of steps) {
    if (options.interactive && step.navigation.kind === 'follow-hal') {
      for (const ref of new Set([
        step.navigation.fromStepRef,
        ...step.dependencies,
      ])) {
        const entries = discoveryDependents.get(ref) ?? [];
        entries.push(step);
        discoveryDependents.set(ref, entries);
      }
    }
  }
  function navigate(step: SuiteStep): URL {
    const { navigation } = step;
    if (navigation.kind === 'entry')
      return webUrl(
        `${targetUrl}${expandPath(navigation.path, variables(step.parameters))}`,
      );
    const upstream =
      discovered.get(step.ref) ?? responseOf(navigation.fromStepRef);
    if (!upstream)
      throw new Error(`Missing response from ${navigation.fromStepRef}`);
    if (navigation.kind === 'follow-location') return locationOf(upstream);
    const bindings = variables(step.parameters);
    const link = upstream.navigation.link(navigation.rel, navigation.name);
    if (!link)
      throw new Error(
        `Missing HAL link '${navigation.rel}' from ${navigation.fromStepRef}`,
      );
    return followHal(link, upstream.url, bindings);
  }

  function address(step: SuiteStep) {
    if (!dependenciesPassed(step)) return;
    try {
      const url = navigate(step);
      if (!options.interactive || allowedAddress(url, step))
        return routeAddress(url, step.contextRef).address.href;
    } catch {
      // A missing or malformed affordance is not runnable.
    }
    return undefined;
  }

  function refreshDependents(step: SuiteStep) {
    const dependents = discoveryDependents.get(step.ref);
    if (!dependents) return;
    return refresh(dependents);
  }

  async function refresh(dependents: readonly SuiteStep[]) {
    for (const next of dependents) {
      const { navigation } = next;
      if (
        navigation.kind !== 'follow-hal' ||
        !dependenciesPassed(next) ||
        address(next)
      )
        continue;
      // The last dependency to pass need not be the link source. Read
      // the original source's Location when the dependent step is ready.
      const upstream = responseOf(navigation.fromStepRef);
      if (!upstream?.headers.has('location')) continue;
      const source = stepOf(navigation.fromStepRef);
      if (!source) continue;
      const reader = options.discoveryRead?.(source);
      if (
        !reader ||
        (reader.roles.length && !reader.roles.includes(next.actingRoleRef))
      )
        continue;
      if (options.signal?.aborted) return;
      try {
        const resource = await send(
          {
            ...next,
            contextRef: reader.contextRef,
            route: reader.route,
            ifMatchFrom: undefined,
            omitAuth: reader.route.requiresAuth === false ? true : undefined,
          },
          locationOf(upstream),
          { read: true },
        );
        if (resource.status === 200 && !resource.invalidJson) {
          discovered.set(next.ref, resource);
          if (allowedAddress(navigate(next), next)) continue;
        }
      } catch (error) {
        if (error instanceof MockTargetError) throw error;
        // Missing or forbidden discovery leaves the downstream step locked.
      }
      discovered.delete(next.ref);
    }
  }

  function invalidate(refs: readonly string[]) {
    // Keep the affordance for the first invalidated step so it can be retried.
    for (const ref of refs) if (ref !== refs[0]) discovered.delete(ref);
  }

  return { address, navigate, refreshDependents, invalidate };
}
