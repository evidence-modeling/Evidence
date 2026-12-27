import { randomUUID } from 'node:crypto';
import type { SuiteStep } from '@evidence/acceptance-compiler';
import { readResponseField as field } from '@evidence/fulfillment';
import type { DriftIssue } from '../driftInspector.js';
import type { FlowHttp, HttpResponse } from './flowStepHttp.js';
import {
  observedLocation,
  type AssertionCheck,
  type ValidateResponse,
} from './flowStepValidation.js';

export async function executeStepRequest(
  step: SuiteStep,
  address: URL,
  send: FlowHttp['send'],
  validate: ValidateResponse,
  check: AssertionCheck,
  drift: DriftIssue[],
  canContinue: () => boolean,
): Promise<{ response: HttpResponse; stoppedAfterInitialResponse?: true }> {
  if (step.conditionalGet) {
    const first = await send(step, address);
    validate(first, check, drift, {
      ...step,
      step,
      status: 200,
      prefix: 'initial.',
    });
    const etag = first.headers.get('etag');
    check('initial.ETag present', true, Boolean(etag));
    if (!canContinue() || !etag) {
      return { response: first, stoppedAfterInitialResponse: true };
    }
    const cached = await send(step, address, { etag });
    check(
      'conditional response has no body',
      true,
      cached.body === undefined && !cached.invalidJson,
    );
    return { response: cached };
  }
  if (step.raceCount) {
    const replies = await Promise.all(
      Array.from({ length: step.raceCount }, () => send(step, address)),
    );
    let winner: HttpResponse | undefined;
    let winners = 0;
    let conflicts = 0;
    for (const reply of replies) {
      if (reply.status === step.status) {
        winner ??= reply;
        winners++;
      }
      if (reply.status === 409) conflicts++;
    }
    check('race.winners', 1, winners);
    check('race.conflicts', step.raceCount - 1, conflicts);
    for (const loser of replies) {
      if (loser.status !== 409) continue;
      validate(loser, check, drift, {
        step,
        status: 409,
        prefix: 'race.loser.',
        requiredLinkRels: [],
      });
    }
    return { response: winner ?? replies[0]! };
  }
  if (step.idempotencyMode) {
    const key = randomUUID();
    const first = await send(step, address, { key });
    const firstLocation = validate(first, check, drift, {
      ...step,
      step,
      status: step.idempotencyInitialStatus ?? step.status,
      prefix: 'initial.',
    });
    if (!canContinue()) {
      return { response: first, stoppedAfterInitialResponse: true };
    }
    const replay = await send(step, address, {
      key,
      inputs: step.idempotencyConflictInputs ?? step.inputs,
    });
    if (step.idempotencyMode === 'replay' && replay.status === first.status) {
      check(
        'replay.Location',
        firstLocation?.href,
        observedLocation(replay)?.href,
      );
      check('replay.id', field(first.body, 'id'), field(replay.body, 'id'));
    }
    return { response: replay };
  }
  return { response: await send(step, address) };
}
