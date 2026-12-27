import type { SuiteFlow, SuiteStep } from '@evidence/acceptance-compiler';
import { readResponsePath } from '@evidence/fulfillment';
import type { HttpResponse } from './flowStepHttp.js';

export type CaptureVariables = (parameters: Record<string, string>) => {
  get(name: string): unknown;
};

export interface FlowStepState {
  stepOf(ref: string): SuiteStep | undefined;
  responseOf(ref: string): HttpResponse | undefined;
  recordResponse(ref: string, response: HttpResponse): void;
  recordCaptures(step: SuiteStep, response: HttpResponse): void;
  capturesOf(ref: string): Record<string, unknown> | undefined;
  markSucceeded(ref: string): void;
  dependenciesPassed(step: SuiteStep): boolean;
  invalidate(refs: readonly string[]): void;
  variables: CaptureVariables;
}

export function createFlowStepState(
  flow: Pick<SuiteFlow, 'steps' | 'domainSeeds'>,
  evidenceIds: Map<string, string>,
): FlowStepState {
  const responses = new Map<string, HttpResponse>();
  const seeds = new Map(
    flow.domainSeeds.flatMap(({ values, captures }) =>
      Object.entries(captures).map(
        ([name, path]) => [name, readResponsePath(values, path)] as const,
      ),
    ),
  );
  const capturedByStep = new Map<
    string,
    { order: number; values: Record<string, unknown> }
  >();
  let captureOrder = 0;
  const succeeded = new Set<string>();
  let seedRefs: Set<string> | undefined;
  let stepsByRef: Map<string, SuiteStep> | undefined;
  const stepOf = (ref: string) => {
    if (!stepsByRef) {
      stepsByRef = new Map();
      for (const step of flow.steps)
        if (!stepsByRef.has(step.ref)) stepsByRef.set(step.ref, step);
    }
    return stepsByRef.get(ref);
  };
  const captureSources = new Map<string, Set<string>>();
  for (const step of flow.steps) {
    for (const name of Object.keys(step.captures)) {
      const refs = captureSources.get(name) ?? new Set<string>();
      refs.add(step.ref);
      captureSources.set(name, refs);
    }
  }
  function variables(parameters: Record<string, string>) {
    return {
      get(name: string) {
        const capture = Object.prototype.propertyIsEnumerable.call(
          parameters,
          name,
        )
          ? parameters[name]!
          : name;
        let value = seeds.get(capture);
        let order = -1;
        for (const ref of captureSources.get(capture) ?? []) {
          const observed = capturedByStep.get(ref);
          if (
            observed &&
            observed.order > order &&
            Object.hasOwn(observed.values, capture)
          ) {
            order = observed.order;
            value = observed.values[capture];
          }
        }
        return value;
      },
    };
  }
  function dependenciesPassed(step: SuiteStep) {
    return step.dependencies.every(
      (ref) =>
        succeeded.has(ref) ||
        (!stepOf(ref) &&
          (seedRefs ??= new Set(flow.domainSeeds.map(({ ref }) => ref))).has(
            ref,
          )),
    );
  }

  function recordCaptures(step: SuiteStep, response: HttpResponse) {
    capturedByStep.set(step.ref, {
      order: capturedByStep.get(step.ref)?.order ?? captureOrder++,
      values: Object.fromEntries(
        Object.entries(step.captures).map(([name, path]) => [
          name,
          readResponsePath(response.body, path),
        ]),
      ),
    });
  }
  function invalidate(refs: readonly string[]) {
    for (const ref of refs) {
      succeeded.delete(ref);
      responses.delete(ref);
      capturedByStep.delete(ref);
      const identity = stepOf(ref)?.generatedId;
      if (identity) evidenceIds.delete(identity);
    }
  }

  return {
    stepOf,
    responseOf: (ref: string) => responses.get(ref),
    recordResponse: (ref: string, response: HttpResponse) =>
      responses.set(ref, response),
    recordCaptures,
    capturesOf: (ref: string) => capturedByStep.get(ref)?.values,
    markSucceeded: (ref: string) => succeeded.add(ref),
    dependenciesPassed,
    invalidate,
    variables,
  };
}
