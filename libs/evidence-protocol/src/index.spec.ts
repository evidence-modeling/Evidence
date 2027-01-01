import { describe, it, expect } from 'vitest';
import {
  VERSION,
  MAX_FRAME_BYTES,
  parseRequest,
  parseResult,
  errorData,
  event,
  methods,
  parameters,
} from './index.js';
const request = {
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: { version: { major: 6, minor: 0 }, buildId: 'demo' },
};
const response = {
  jsonrpc: '2.0',
  id: 0,
  result: {
    version: { major: 6, minor: 0 },
    buildId: 'demo',
    capabilities: ['shutdown'],
    maxFrameBytes: MAX_FRAME_BYTES,
  },
};
const roundTrip = (input: unknown) => JSON.parse(JSON.stringify(input));
describe('app server protocol', () => {
  it('accepts offset clocks for scenario changes and rejects impossible days', () => {
    const change = (asOf: string) =>
      parameters['story.rehearse'].safeParse({
        sessionId: 'example',
        revision: 0,
        flowId: 'flow',
        changes: [{ kind: 'time', stepRef: 'example#signed', asOf }],
      });
    expect(change('2024-02-29t12:30:00+08:00').success).toBe(true);
    expect(change('2026-02-29T12:30:00Z').success).toBe(false);
  });
  it('negotiates a subset of capabilities and rejects a different build', () => {
    expect(VERSION).toEqual(request.params.version);
    const r = parseRequest(request.method, roundTrip(request.params));
    expect(parseResult(roundTrip(response.result), r)).toEqual(response.result);
    expect(() =>
      parseResult({ ...response.result, buildId: 'other' }, r),
    ).toThrow('BUILD_MISMATCH');
    expect(() =>
      parseResult({ ...response.result, version: { major: 3, minor: 0 } }, r),
    ).toThrow('PROTOCOL_VERSION_MISMATCH');
  });
  it.each([
    { method: 'shell.exec' },
    { params: { version: { major: -1, minor: 0 } } },
    {
      method: 'model.apply',
      params: { sessionId: 'a', operator: 'test', input: {} },
    },
    { method: 'workspace.snapshot', params: { sessionId: 'a', root: 'other' } },
    { params: { ...request.params, apiKey: 'redacted' } },
  ])('rejects invalid input %#', (changes) => {
    const input = { ...request, ...changes };
    expect(() => parseRequest(input.method, input.params)).toThrow();
  });
  it('validates workspace development targets at the configuration boundary', () => {
    const configure = (development: unknown) =>
      parameters['workspace.configure'].parse({
        sessionId: 'session',
        expectedRevision: 1,
        operationId: 'settings',
        configRevision: 'config',
        config: { delivery: { development } },
      });
    const targets = { types: ['typescript'], mock: ['msw'] };
    expect(configure(targets).config.delivery.development).toEqual(targets);
    expect(() => configure({ mock: ['http', 'http'] })).toThrow();
    expect(() => configure({ types: ['msw'] })).toThrow();
  });
  it('accepts the current external modeling call and rejects a legacy version field', () => {
    const method = 'modeling.external';
    const client = {
      sessionId: 'session',
      clientId: '1d23675c-0790-4d8f-9431-f84c7bdd4142',
    };
    const call = { name: 'read_guide', arguments: { path: 'eml/assembly' } };
    const params = { ...client, call };
    expect(parseRequest(method, roundTrip(params))).toEqual({ method, params });
    expect(() =>
      parseRequest(method, { ...client, call: { ...call, version: 3 } }),
    ).toThrow();
  });
  it('requires method-specific parameters', () => {
    for (const name of methods)
      if (name !== 'shutdown')
        expect(parameters[name].safeParse({}).success, name).toBe(false);
  });
  it('round trips sequenced events and structured failures', () => {
    const e = {
      jsonrpc: '2.0',
      method: 'event',
      params: {
        sessionId: 's',
        seq: 2,
        revision: 1,
        type: 'applied',
        data: { name: '采购' },
      },
    };
    expect(event.parse(roundTrip(e))).toEqual(e);
    const failure = {
      jsonrpc: '2.0',
      id: 0,
      error: {
        code: -32001,
        message: 'Stale revision',
        data: {
          code: 'REVISION_CONFLICT',
          retryable: false,
          correlationId: 'r',
          currentRevision: 3,
        },
      },
    };
    expect(errorData.parse(roundTrip(failure.error.data))).toEqual(
      failure.error.data,
    );
  });
});
it.each([
  ['delivery.preview', { sessionId: 'session', revision: 7 }],
  ['story.read', { sessionId: 'session', revision: 7, flowId: 'checkout' }],
  [
    'story.step',
    {
      sessionId: 'session',
      revision: 7,
      flowId: 'checkout',
      stepRef: 'story#step',
    },
  ],
  [
    'story.simulate',
    {
      sessionId: 'session',
      revision: 7,
      flowId: 'checkout',
      changes: { stepRef: 'second.pay#step', triggerId: 'missing_evidence' },
    },
  ],
  [
    'story.compare',
    {
      sessionId: 'session',
      revision: 7,
      flowId: 'checkout',
      variantId: 'variation',
      checkpointId: 'checkpoint',
    },
  ],
  ['sensors.latest', { sessionId: 'session' }],
  ['sensors.run', { sessionId: 'session', revision: 7, scope: ['api'] }],
  ['workspace.status', { sessionId: 'session' }],
  ['events.resume', { sessionId: 'session', after: 3 }],
] as const)(
  'freezes the cross-process request identity for %s',
  (method, params) => {
    expect(parseRequest(method, roundTrip(params))).toEqual({ method, params });
    for (const extra of [
      { rootPath: '/private/workspace' },
      { document: {} },
      { transferId: 'wire-only' },
    ])
      expect(() => parseRequest(method, { ...params, ...extra })).toThrow();
  },
);

it('requires an explicit story ID when reading an existing revision', () => {
  const params = { sessionId: 'session', revision: 7 };
  expect(() => parseRequest('story.read', params)).toThrow();
  expect(() =>
    parseRequest('story.read', { ...params, flowId: ' ' }),
  ).toThrow();
});

it('rejects a receipt from another operation or session', () => {
  const r = parseRequest('model.undo', {
    sessionId: 's',
    operationId: 'a',
    expectedRevision: 2,
  });
  const result = { sessionId: 's', operationId: 'a', revision: 3 };
  expect(parseResult(result, r)).toEqual(result);
  for (const changes of [
    { sessionId: 'other' },
    { operationId: 'other' },
    { revision: -1 },
  ])
    expect(() => parseResult({ ...result, ...changes }, r)).toThrow();
});

it('admits local HTTP targets but refuses embedded credentials and query strings', () => {
  const debug = (baseUrl: string) =>
    parameters['debug.start'].safeParse({
      sessionId: 'w',
      revision: 1,
      chainId: '12345678-1234-4123-8123-123456789abc',
      flowId: 'sign',
      target: { mode: 'backend', baseUrl },
    }).success;
  for (const origin of [
    'http://127.0.0.1:4012',
    'https://[::1]/service',
    'http://localhost',
    'https://orders',
  ])
    expect(debug(origin)).toBe(true);
  for (const origin of [
    'https://user@host',
    'file:///tmp',
    'http://localhost?token=fake',
    'http://localhost#secret',
    'http://',
  ])
    expect(debug(origin)).toBe(false);
});

it('checks acceptance input identity and preparation failures on both event boundaries', () => {
  const d = 'a'.repeat(64);
  const current = {
    sourceDigest: 'sha256:' + d,
    configDigest: d,
    suiteDigest: d,
    contractMode: 'manifest',
  };
  const input = {
    version: 1,
    current,
    executedSide: 'current',
    selectionDigest: d,
  };
  const wire = (type: string, data: unknown) =>
    roundTrip({
      jsonrpc: '2.0',
      method: 'event',
      params: { sessionId: 's', seq: 1, revision: 1, taskId: 't', type, data },
    });
  for (const data of [
    { suites: [] },
    { suites: [], input },
    {
      suites: [],
      input: {
        ...input,
        baseline: { ...current, contractMode: 'published', contractDigest: d },
        executedSide: 'baseline',
      },
    },
  ]) {
    const e = wire('completed', data);
    expect(event.parse(e)).toEqual(e);
  }
  for (const fields of [
    { selectionDigest: 'invalid' },
    { current: { ...current, sourceDigest: d } },
    { executedSide: 'baseline' },
    { current: { ...current, contractMode: 'published' } },
    { current: { ...current, credentials: 'fixture' } },
  ]) {
    expect(
      event.safeParse(
        wire('completed', { suites: [], input: { ...input, ...fields } }),
      ).success,
    ).toBe(false);
  }
  for (const code of ['ACCEPTANCE_INPUT_STALE', 'ACCEPTANCE_INPUT_MISSING']) {
    const failed = wire('failed', { code });
    expect(event.parse(failed)).toEqual(failed);
    delete failed.params.taskId;
    expect(event.safeParse(failed).success).toBe(false);
  }
  expect(
    event.safeParse(wire('failed', { code: 'ACCEPTANCE_INPUT_UNKNOWN' }))
      .success,
  ).toBe(false);
});

it('accepts versioned modeling events, not legacy streaming event types', () => {
  const taskId = 'c108f6ad-d803-4a56-b5f1-b7cec13c8e4a';
  const params = { sessionId: 'project', seq: 1, revision: 0, taskId };
  const message = {
    version: 1,
    taskId,
    turnId: 'b2df69a2-39d5-41fa-9515-460999babedd',
    sequence: 1,
    base: { revision: 0, digest: 'a'.repeat(64) },
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    verified: false,
    answer: 'model answer',
  };
  const wire = (type: string, data: unknown) => ({
    jsonrpc: '2.0',
    method: 'event',
    params: { ...params, type, data },
  });
  const clientId = '53619ca3-dca2-41a1-bb9e-a41f16491791';
  expect(
    event.safeParse(wire('modeling', { clientId, event: message })).success,
  ).toBe(true);
  expect(
    event.safeParse(
      wire('modeling', { clientId, event: { ...message, version: 0 } }),
    ).success,
  ).toBe(false);
  expect(
    event.safeParse(
      wire('modeling', {
        clientId,
        event: { ...message, citationMarks: [{ end: 1, sources: [1, 2, 3] }] },
      }),
    ).success,
  ).toBe(true);
  for (const sources of [[0], [25], Array(25).fill(1), ['src_private']]) {
    expect(
      event.safeParse(
        wire('modeling', {
          clientId,
          event: { ...message, citationMarks: [{ end: 1, sources }] },
        }),
      ).success,
    ).toBe(false);
  }
  for (const type of ['agentState', 'approval'])
    expect(event.safeParse(wire(type, {})).success).toBe(false);
});
