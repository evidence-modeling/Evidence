import { isDeepStrictEqual } from 'node:util';
import {
  EVIDENCE_CURIE,
  HAL_MEDIA_TYPE,
  PROBLEM_MEDIA_TYPE,
} from '@evidence/api/delivery';
import type { SuiteStep } from '@evidence/acceptance-compiler';
import {
  readResponseField as field,
  readResponsePath,
} from '@evidence/fulfillment';
import { bindEvidenceIds } from '../../suite/evidenceIds.js';
import type { DriftIssue } from '../driftInspector.js';
import type { AssertionResult } from '../index.js';
import { webUrl } from '../webUrl.js';
import {
  locationOf,
  type HttpResponse,
  type HttpRunOptions,
} from './flowStepHttp.js';

export type AssertionCheck = (
  path: string,
  expected: unknown,
  actual: unknown,
  initiatingOccurrenceId?: string,
) => boolean;

export function expectations(assertions: AssertionResult[]): AssertionCheck {
  return (
    path: string,
    expected: unknown,
    actual: unknown,
    initiatingOccurrenceId?: string,
  ) => {
    const passed = isDeepStrictEqual(actual, expected);
    assertions.push({
      path,
      expected,
      actual,
      passed,
      ...(initiatingOccurrenceId && { initiatingOccurrenceId }),
    });
    return passed;
  };
}

interface ResponseExpectation {
  status: number;
  requiredLinkRels: readonly string[];
  forbiddenLinkRels?: readonly string[];
  step: SuiteStep;
  read?: boolean;
  requiresLocation?: true;
  prefix?: string;
  initiatingOccurrenceId?: string;
  observeSchema?: AssertionCheck;
}
export type ValidateResponse = (
  response: HttpResponse,
  check: AssertionCheck,
  drift: DriftIssue[],
  spec: ResponseExpectation,
) => URL | undefined;

export function createResponseValidator(
  options: Pick<HttpRunOptions, 'inspectDrift' | 'strictDrift' | 'execution'>,
  publicPathOf: (url: URL) => string,
): ValidateResponse {
  return function validate(
    response: HttpResponse,
    check: AssertionCheck,
    drift: DriftIssue[],
    spec: ResponseExpectation,
  ): URL | undefined {
    const { prefix = '' } = spec;
    const statusMatches = check(
      `${prefix}res.status`,
      spec.status,
      response.status,
      spec.initiatingOccurrenceId,
    );
    const contractIssues = options.inspectDrift?.(
      spec.step,
      {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        body: response.body,
      },
      publicPathOf(response.url),
      spec.status,
      spec.read ?? false,
    );
    if (!statusMatches) {
      drift.push(...(contractIssues ?? []));
      return;
    }
    if (spec.status >= 400 || [200, 201, 202].includes(spec.status)) {
      check(
        `${prefix}content-type`,
        spec.status >= 400 ? PROBLEM_MEDIA_TYPE : HAL_MEDIA_TYPE,
        response.headers
          .get('content-type')
          ?.split(';')[0]
          ?.trim()
          .toLowerCase(),
      );
    }
    if (spec.status >= 400) {
      check(
        `${prefix}problem.status`,
        spec.status,
        field(response.body, 'status'),
      );
      for (const key of ['type', 'title', 'code', 'detail', 'instance'])
        check(
          `${prefix}problem.${key}`,
          true,
          typeof field(response.body, key) === 'string' &&
            Boolean(field(response.body, key)),
        );
    }
    if ([200, 201, 202].includes(spec.status)) {
      for (const rel of spec.requiredLinkRels) {
        const link = response.navigation.link(
          rel,
          rel === 'curies' ? EVIDENCE_CURIE.name : undefined,
        );
        check(
          `${prefix}_links.${rel}.href`,
          true,
          rel === 'curies'
            ? link?.href ===
                (options.execution.curieHrefTemplate ?? EVIDENCE_CURIE.href) &&
                link.templated &&
                Array.isArray(field(field(response.body, '_links'), rel))
            : Boolean(link),
        );
      }
    }
    for (const rel of spec.forbiddenLinkRels ?? [])
      check(
        `${prefix}_links.${rel}.absent`,
        undefined,
        field(field(response.body, '_links'), rel),
      );
    let location: URL | undefined;
    if (spec.requiresLocation || [201, 202].includes(spec.status)) {
      location = observedLocation(response);
      check(`${prefix}Location`, true, location !== undefined);
    }
    const report = response.invalidJson
      ? [
          {
            type: 'type_mismatch',
            path: '',
            keyword: 'parse',
            message: 'Response is not valid JSON',
          } satisfies DriftIssue,
        ]
      : contractIssues;
    if (report) {
      drift.push(...report);
      const observeSchema = options.strictDrift ? check : spec.observeSchema;
      observeSchema?.(`${prefix}schema`, true, report.length === 0);
    }
    return location;
  };
}

export function observedLocation(response: HttpResponse): URL | undefined {
  try {
    return locationOf(response);
  } catch {
    return undefined;
  }
}

function observedGeneratedId(
  response: HttpResponse,
  location: URL | undefined,
  singletonLocation: SuiteStep['singletonLocation'],
): string | undefined {
  const id = field(response.body, 'id');
  const self = response.navigation.link('self');
  if (
    typeof id !== 'string' ||
    !id ||
    id === '.' ||
    id === '..' ||
    !location ||
    /%(?![0-9a-f]{2})/i.test(location.href) ||
    !self ||
    self.templated
  )
    return undefined;

  try {
    const { pathname } = location;
    const matches = singletonLocation
      ? pathname === response.url.pathname
      : id ===
        decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
    if (matches && webUrl(self.href, response.url.href).href === location.href)
      return id;
  } catch {
    // An invalid ID escape or self URL leaves the generated ID unbound.
  }
  return undefined;
}

export function checkAllowedMethods(
  step: SuiteStep,
  response: HttpResponse,
  check: AssertionCheck,
) {
  if (step.expectedAllow) {
    const methods =
      response.headers
        .get('allow')
        ?.split(',')
        .map((value) => value.trim()) ?? [];
    for (const method of step.expectedAllow)
      check(`Allow.${method}`, true, methods.includes(method));
    check(
      `Allow.${step.route.method}`,
      false,
      methods.includes(step.route.method),
    );
  }
}

export function checkAggregateResponse(
  step: SuiteStep,
  response: HttpResponse,
  responseOf: (ref: string) => HttpResponse | undefined,
  check: AssertionCheck,
) {
  if (
    (step.stepKind === 'domain_write' || step.stepKind === 'aggregate_read') &&
    step.status < 300
  ) {
    const etag = response.headers.get('etag');
    check('strong aggregate ETag', true, /^"[^"\s]+"$/.test(etag ?? ''));
    if (step.ifMatchFrom)
      check(
        'aggregate version advanced',
        true,
        etag !== responseOf(step.ifMatchFrom)?.headers.get('etag'),
      );
    if (step.status === 204)
      check(
        'empty delete response',
        true,
        response.body === undefined && !response.invalidJson,
      );
  }
}

export function checkResponseAssertions(
  step: SuiteStep,
  response: HttpResponse,
  location: URL | undefined,
  stoppedAfterInitialResponse: boolean | undefined,
  evidenceIds: Map<string, string>,
  check: AssertionCheck,
) {
  const { generatedId } = step;
  let observedId: string | undefined;
  if (
    generatedId !== undefined &&
    !stoppedAfterInitialResponse &&
    response.status === step.status
  ) {
    observedId = observedGeneratedId(
      response,
      location,
      step.singletonLocation,
    );
    check('identity matches Location and self', true, observedId !== undefined);
    if (observedId !== undefined) evidenceIds.set(generatedId, observedId);
  }
  for (const [path, expected] of Object.entries(
    bindEvidenceIds(step.assertions, evidenceIds),
  )) {
    // A generated ID slot has no comparable value until this response binds it.
    if (
      generatedId !== undefined &&
      observedId === undefined &&
      step.assertions[path] === generatedId
    )
      continue;
    check(`jsonpath.${path}`, expected, readResponsePath(response.body, path));
  }
}
