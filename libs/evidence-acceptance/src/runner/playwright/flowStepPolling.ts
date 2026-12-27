import { setTimeout as delay } from 'node:timers/promises';
import type {
  AsyncPollResult,
  AsyncPollSpec,
  SuiteStep,
} from '@evidence/acceptance-compiler';
import {
  readResponseField as field,
  readResponsePath,
} from '@evidence/fulfillment';
import { bindEvidenceIds } from '../../suite/evidenceIds.js';
import type { DriftIssue } from '../driftInspector.js';
import { followHal } from '../httpNavigation.js';
import type { AssertionResult } from '../index.js';
import {
  locationOf,
  type FlowHttp,
  type HttpResponse,
} from './flowStepHttp.js';
import type { FlowStepState } from './flowStepState.js';
import {
  expectations,
  type AssertionCheck,
  type ValidateResponse,
} from './flowStepValidation.js';

export function createFlowStepPolling(
  steps: readonly SuiteStep[],
  { responseOf, variables }: Pick<FlowStepState, 'responseOf' | 'variables'>,
  send: FlowHttp['send'],
  validate: ValidateResponse,
  evidenceIds: ReadonlyMap<string, string>,
  signal?: AbortSignal,
) {
  const results = new Map<
    string,
    { request: SuiteStep; result: AsyncPollResult }[]
  >();
  for (const step of steps) {
    for (const result of step.asyncPoll?.results ?? []) {
      const entries = results.get(result.afterStepRef) ?? [];
      entries.push({ request: step, result });
      results.set(result.afterStepRef, entries);
    }
  }

  async function poll(
    request: SuiteStep,
    pollSpec: AsyncPollSpec,
    resultCheck:
      | {
          confirmation: SuiteStep;
          result: AsyncPollResult;
        }
      | undefined,
    check: AssertionCheck,
    drift: DriftIssue[],
    canContinue: () => boolean,
  ): Promise<void> {
    const accepted = responseOf(request.ref);
    if (!accepted)
      throw new Error(`Missing async response from ${request.ref}`);
    const url = locationOf(accepted);
    const name = resultCheck?.result.name;
    let response: HttpResponse | undefined;
    for (let attempt = 1; attempt <= pollSpec.maxAttempts; attempt++) {
      if (attempt > 1)
        await delay(pollSpec.intervalMs, undefined, { signal: signal });
      response = await send({ ...request, omitAuth: pollSpec.omitAuth }, url, {
        read: true,
        clock: resultCheck?.confirmation.asOf ?? request.asOf,
      });
      if (attempt >= pollSpec.maxAttempts) break;
      if (response.status === 404) continue;
      if (
        name &&
        response.status === 200 &&
        !response.navigation.link('ev:result', name)
      ) {
        const attemptChecks: AssertionResult[] = [];
        const attemptDrift: DriftIssue[] = [];
        validate(response, expectations(attemptChecks), attemptDrift, {
          ...pollSpec,
          status: 200,
          step: request,
          read: true,
          prefix: 'poll.',
        });
        if (
          attemptChecks.every(({ passed }) => passed) &&
          !response.invalidJson
        ) {
          drift.push(...attemptDrift);
          continue;
        }
      }
      break;
    }
    if (!response) throw new Error('Missing polling response');
    const result = name
      ? response.navigation.link('ev:result', name)
      : undefined;
    validate(response, check, drift, {
      ...pollSpec,
      status: 200,
      step: request,
      read: true,
      prefix: 'poll.',
    });
    if (request.generatedId !== undefined)
      check(
        'poll.jsonpath.$["id"]',
        evidenceIds.get(request.generatedId),
        field(response.body, 'id'),
      );
    if (!canContinue()) return;
    if (!resultCheck) {
      for (const { name } of pollSpec.results)
        check(
          `poll._links.ev:result[${name}].availableBeforeConfirmation`,
          false,
          Boolean(response.navigation.link('ev:result', name)),
        );
      return;
    }
    const {
      confirmation,
      result: { parameters, name: resultName, readerRoleRef, omitAuth },
    } = resultCheck;
    if (
      !check(
        `poll._links.ev:result[${resultName}].href`,
        true,
        Boolean(result),
        request.ref,
      ) ||
      !result
    )
      return;
    const address = followHal(result, response.url, variables(parameters));
    const resultResponse = await send(
      { ...confirmation, actingRoleRef: readerRoleRef, omitAuth },
      address,
      { read: true },
    );
    validate(resultResponse, check, drift, {
      status: 200,
      requiredLinkRels: ['self'],
      step: confirmation,
      read: true,
      prefix: `result.ev:result[${resultName}].`,
      initiatingOccurrenceId: request.ref,
    });
    for (const [path, expected] of Object.entries(
      bindEvidenceIds(confirmation.assertions, evidenceIds),
    ))
      check(
        `result.ev:result[${resultName}].jsonpath.${path}`,
        expected,
        readResponsePath(resultResponse.body, path),
      );
  }

  function pollAfterStep(
    step: SuiteStep,
    check: AssertionCheck,
    drift: DriftIssue[],
    canContinue: () => boolean,
  ) {
    const completed = results.get(step.ref);
    if (!step.asyncPoll && !completed) return;
    return (async () => {
      if (step.asyncPoll)
        await poll(step, step.asyncPoll, undefined, check, drift, canContinue);
      for (const { request, result } of completed ?? []) {
        if (!canContinue()) break;
        if (request.asyncPoll)
          await poll(
            request,
            request.asyncPoll,
            { confirmation: step, result },
            check,
            drift,
            canContinue,
          );
      }
    })();
  }

  return pollAfterStep;
}
