import type { APIRequestContext } from '@playwright/test';
import type { SuiteFlow, SuiteStep } from '@evidence/acceptance-compiler';

import type { DriftIssue } from '../driftInspector.js';
import type { AssertionResult, StepExecutionResult } from '../index.js';
import { MockTargetError } from '../realTarget.js';
import type { startContractStubs } from '../stubs/stubServer.js';
import {
  configureHttpBases,
  createFlowHttp,
  createPlaywrightTransport,
  type HttpResponse,
  type HttpRunOptions,
  type HttpTransport,
} from './flowStepHttp.js';
import { createFlowStepNavigation } from './flowStepNavigation.js';
import { createFlowStepPolling } from './flowStepPolling.js';
import { executeStepRequest } from './flowStepRequests.js';
import { createFlowStepState } from './flowStepState.js';
import {
  checkAggregateResponse,
  checkAllowedMethods,
  checkResponseAssertions,
  createResponseValidator,
  expectations,
} from './flowStepValidation.js';

export type { HttpRunOptions, HttpTransport } from './flowStepHttp.js';

export function createFlowExecutor(
  flow: SuiteFlow,
  options: HttpRunOptions,
  transport: HttpTransport,
  stubs: Awaited<ReturnType<typeof startContractStubs>>,
  evidenceIds: Map<string, string>,
) {
  const { targetUrl } = options;
  const bases = configureHttpBases(targetUrl, options.stubMap);
  const state = createFlowStepState(flow, evidenceIds);
  const http = createFlowHttp(
    options,
    bases,
    transport,
    stubs,
    state,
    evidenceIds,
  );
  const { send, publicPathOf } = http;
  const validate = createResponseValidator(options, publicPathOf);
  const navigation = createFlowStepNavigation(flow.steps, options, http, state);
  const { navigate, address } = navigation;
  const pollAfterStep = createFlowStepPolling(
    flow.steps,
    state,
    send,
    validate,
    evidenceIds,
    options.signal,
  );

  async function run(step: SuiteStep, index: number, failedStep?: string) {
    const started = performance.now();
    const assertions: AssertionResult[] = [];
    const drift: DriftIssue[] = [];
    const check = expectations(assertions);
    const canContinue = () => assertions.every(({ passed }) => passed);
    const skipped = failedStep !== undefined;
    let url = `${targetUrl}${step.route.path}`;
    let failureDetails: string | undefined;
    let observed: HttpResponse | undefined;
    let advisoryAssertions: AssertionResult[] | undefined;
    if (!skipped) {
      try {
        const address = navigate(step);
        url = address.href;
        const { response, stoppedAfterInitialResponse } =
          await executeStepRequest(
            step,
            address,
            send,
            validate,
            check,
            drift,
            canContinue,
          );
        observed = response;
        url = response.url.href;
        const status = response.status;
        if (
          step.stepKind === 'domain_read' &&
          status === 404 &&
          step.status === 200
        )
          failureDetails = `Domain preflight failed: missing fixture ${step.ref} at ${address.pathname}`;
        checkAllowedMethods(step, response, check);
        let location: URL | undefined;
        if (!stoppedAfterInitialResponse) {
          if (step.ifMatchFrom && response.ifMatch)
            check(
              'request.If-Match',
              step.staleIfMatch ? 'stale' : 'current',
              response.ifMatch,
            );
          location = validate(response, check, drift, {
            ...step,
            step,
            ...(step.responseSchemaRef &&
              !options.interactive &&
              !options.strictDrift && {
                observeSchema: (path, expected, actual) =>
                  expectations((advisoryAssertions ??= []))(
                    path,
                    expected,
                    actual,
                  ),
              }),
          });
        }
        checkAggregateResponse(step, response, state.responseOf, check);
        checkResponseAssertions(
          step,
          response,
          location,
          stoppedAfterInitialResponse,
          evidenceIds,
          check,
        );
        if (canContinue()) {
          state.recordResponse(step.ref, response);
          if (step.stepKind === 'domain_read' && status === 200)
            stubs.recordDomainRead(step, response.body);
          if (location || status === 200) {
            stubs.recordResource(
              step,
              publicPathOf(location ?? response.url),
              response.body,
            );
          }
          state.recordCaptures(step, response);
          const polling = pollAfterStep(step, check, drift, canContinue);
          if (polling) await polling;
        }
      } catch (error) {
        if (error instanceof MockTargetError) throw error;
        failureDetails = error instanceof Error ? error.message : String(error);
      }
    }
    const passed = !skipped && !failureDetails && canContinue();
    if (passed) {
      state.markSucceeded(step.ref);
      const discovery = navigation.refreshDependents(step);
      if (discovery) await discovery;
    } else invalidate([step.ref]);
    return {
      id: `${flow.id}/${index + 1}`,
      flow: flow.id,
      tier: flow.tier,
      name: step.ref,
      method: step.route.method,
      url,
      ...(observed && {
        observation: 'http' as const,
        status: observed.status,
      }),
      expectedStatus: step.status,
      passed,
      skipped,
      ...(skipped && { skipReason: `upstream step failed: ${failedStep}` }),
      errored: failureDetails !== undefined,
      durationMs: skipped ? 0 : Math.round(performance.now() - started),
      assertions: advisoryAssertions
        ? assertions.concat(advisoryAssertions)
        : assertions,
      ...(failureDetails && { failureDetails }),
      ...(drift.length && { driftIssues: drift }),
      body: observed?.body,
      captures: state.capturesOf(step.ref) ?? {},
      navigation: observed?.navigation.listNavigation() ?? [],
    };
  }

  function invalidate(refs: readonly string[]) {
    state.invalidate(refs);
    navigation.invalidate(refs);
    stubs.invalidate(refs);
  }

  return { address, invalidate, run, variables: state.variables };
}

export async function executeFlow(
  flow: SuiteFlow,
  options: HttpRunOptions,
  request: APIRequestContext,
  stubs: Awaited<ReturnType<typeof startContractStubs>>,
  evidenceIds: Map<string, string>,
  createIsolatedRequest: () => Promise<APIRequestContext>,
): Promise<StepExecutionResult[]> {
  const { signal } = options;
  const transport = createPlaywrightTransport(
    request,
    createIsolatedRequest,
    signal,
  );
  const executor = createFlowExecutor(
    flow,
    options,
    transport,
    stubs,
    evidenceIds,
  );
  const steps: StepExecutionResult[] = [];
  let failedStep: string | undefined;
  for (const [index, step] of flow.steps.entries()) {
    signal?.throwIfAborted();
    const {
      body: _body,
      captures: _captures,
      navigation: _navigation,
      ...result
    } = await executor.run(step, index, failedStep);
    steps.push(result);
    if (!result.passed && !result.skipped) failedStep = step.ref;
  }
  return steps;
}
