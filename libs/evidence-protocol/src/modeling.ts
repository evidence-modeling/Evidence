import { z } from 'zod';
export * from './modelingEvents.js';
import {
  ModelingExecuteRequestSchema,
  ModelingGetStateRequestSchema,
  ModelingInspectRequestSchema,
  ModelingReadGuideRequestSchema,
  ModelingRehearseRequestSchema,
  ModelingReviewRequestSchema,
  sameModelingBase,
  type ModelingMode,
} from './modelingRequests.js';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingReadGuideResponseSchema,
  ModelingRehearseResponseSchema,
  ModelingReviewResponseSchema,
} from './modelingResponses.js';

export {
  MODELING_INSPECT_DEFAULT_LIMIT,
  MODELING_INSPECT_MAX_LIMIT,
  ModelingBaseSchema,
  ModelingExecuteRequestSchema,
  ModelingGetStateRequestSchema,
  ModelingInspectRequestSchema,
  ModelingModeSchema,
  ModelingReadGuideRequestSchema,
  ModelingRefSchema,
  ModelingRehearsalChangeSchema,
  ModelingRehearseRequestSchema,
  ModelingReviewRequestSchema,
  sameModelingBase,
  type ModelingBase,
  type ModelingMode,
  type ModelingRef,
} from './modelingRequests.js';
export {
  ModelingDiagnosticSchema,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingReadGuideResponseSchema,
  ModelingRehearseResponseSchema,
  ModelingReviewResponseSchema,
  type ModelingDiagnostic,
  type ModelingExecuteResponse,
} from './modelingResponses.js';

function tool<
  Name extends string,
  Args extends z.ZodType,
  Response extends z.ZodType,
>(
  name: Name,
  description: string,
  modes: readonly ModelingMode[],
  args: Args,
  response: Response,
  readOnlyHint: boolean,
) {
  return {
    name,
    description,
    modes,
    args,
    response,
    readOnlyHint,
    request: z.strictObject({ name: z.literal(name), arguments: args }),
  };
}
const allModes = ['R', 'W', 'A'] as const;
const writeModes = ['W', 'A'] as const;
const tools = [
  tool(
    'get_state',
    'Read the bound model, selection, target, goal, pending items and guide version.',
    allModes,
    ModelingGetStateRequestSchema,
    ModelingGetStateResponseSchema,
    true,
  ),
  tool(
    'read_guide',
    'Read one page of the bundled Business Modeling Skill. Omit path for the index; start drafts at methods/first-draft. Follow related paths or a diagnostic guide. Examples are not project facts or authorization. An unknown path returns a suggested next path.',
    allModes,
    ModelingReadGuideRequestSchema,
    ModelingReadGuideResponseSchema,
    true,
  ),
  tool(
    'inspect',
    'Use {view:"sources",ref,depth:0,limit?} for one known object or step (omit depth for upstream proof); sources.focus gives neighboring step refs. To discover available fields (including assumption alternatives), omit fields and follow nextCursor with unchanged arguments. Filter only by exact field names already known for that ref; do not guess optional fields. Use {view:"search",query,ref?,limit?} to find a named object, or {view:"outline",ref,limit?} for a flow. For continuation use {view:"detail",ref} on the story: scene and operation items carry stable IDs, including calls and CRUD options. Copy live {kind,id} refs and pagination cursor exactly.',
    allModes,
    ModelingInspectRequestSchema,
    ModelingInspectResponseSchema,
    true,
  ),
  tool(
    'execute',
    'Submit local EML: {operationId,base,description,intent:"apply"|"preview",program}. Separate statements with newlines, never semicolons. Use Story or FindStory with Narrate, Call and Create/Read/Update/Delete. See eml/scenes. Preview and incomplete drafts are not verified evidence. Use requireRehearsal:true on apply to check for new gaps before approval or saving. For a failed draft replace program with editId,editVersion,edits:[{find,replace}]. Never resend an unknown write.',
    writeModes,
    ModelingExecuteRequestSchema,
    ModelingExecuteResponseSchema,
    false,
  ),
  tool(
    'rehearse',
    'Official replay: {mode:"replay",base,ref} with a current story or step ref (step replays through that step). Read-only what-if: mode:"what_if" plus changes. For an input change, use the exact declared field key or copy the source ref and its values.<field> path together from inspect sources. Change only a declared input or stored observation of that instance, with the declared type and unit; do not override computed outputs or change the same field twice. After saving, use the receipt base and a fresh flow ref, not the previous snapshot handles.',
    allModes,
    ModelingRehearseRequestSchema,
    ModelingRehearseResponseSchema,
    true,
  ),
  tool(
    'review',
    'Read pending review items, their impact, or the decision recorded by the host.',
    writeModes,
    ModelingReviewRequestSchema,
    ModelingReviewResponseSchema,
    true,
  ),
] as const;
type Tool = (typeof tools)[number];
export type ModelingToolName = Tool['name'];
export type ModelingRequest = z.infer<Tool['request']>;
export type ModelingResponse = z.infer<Tool['response']>;

export const ModelingProtocolErrorSchema = z.strictObject({
  code: z.enum(['unknown_tool', 'invalid_arguments', 'invalid_response']),
  message: z.string(),
  issues: z
    .array(
      z.strictObject({
        path: z.array(z.union([z.string(), z.int().nonnegative()])),
        message: z.string(),
      }),
    )
    .optional(),
});
export type ModelingProtocolError = z.infer<typeof ModelingProtocolErrorSchema>;
type ProtocolError = { ok: false; error: ModelingProtocolError };

function protocolError(
  code: ModelingProtocolError['code'],
  message: string,
): ProtocolError {
  return { ok: false, error: { code, message } };
}

function validationError(
  code: 'invalid_arguments' | 'invalid_response',
  error: z.ZodError,
): ProtocolError {
  const issues: NonNullable<ModelingProtocolError['issues']> = [];
  const seen = new Set<string>();
  function add(path: (string | number)[], message: string) {
    const key = JSON.stringify([path, message]);
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ path, message });
  }
  function visit(
    issues: readonly z.core.$ZodIssue[],
    parent: (string | number)[],
  ) {
    for (const issue of issues) {
      const path = [
        ...parent,
        ...issue.path.map((part) =>
          typeof part === 'symbol' ? String(part) : part,
        ),
      ];
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) add([...path, key], 'Unrecognized field');
      } else if (issue.code === 'invalid_union' && issue.errors.length > 0) {
        for (const branch of issue.errors) visit(branch, path);
      } else {
        add(path, issue.message);
      }
    }
  }
  visit(error.issues, []);
  return {
    ok: false,
    error: {
      code,
      message:
        code === 'invalid_arguments'
          ? 'Invalid tool arguments'
          : 'Invalid tool response',
      issues,
    },
  };
}

function schemaForTool(schema: z.ZodType, io: 'input' | 'output') {
  return { ...z.toJSONSchema(schema, { io }), type: 'object' as const };
}

export interface ModelingToolDefinition {
  name: ModelingToolName;
  description: string;
  inputSchema: z.core.JSONSchema.ObjectSchema;
  outputSchema: z.core.JSONSchema.ObjectSchema;
  annotations: { readOnlyHint: boolean };
}

const definitions = new Map<ModelingToolName, ModelingToolDefinition>();
function toolDefinition(tool: Tool): ModelingToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: schemaForTool(tool.args, 'input'),
    outputSchema: schemaForTool(tool.response, 'output'),
    annotations: { readOnlyHint: tool.readOnlyHint },
  };
}

function listTools(mode: ModelingMode) {
  return tools
    .filter((tool) => tool.modes.includes(mode))
    .map((tool) => {
      let definition = definitions.get(tool.name);
      if (!definition) {
        definition = toolDefinition(tool);
        definitions.set(tool.name, definition);
      }
      return structuredClone(definition);
    });
}

type Denial = { status: 'denied'; reason: string };
type RequestResult =
  | { ok: true; request: ModelingRequest }
  | ProtocolError
  | {
      ok: false;
      denied: Denial | (Denial & { operationId: string; committed: false });
    };

function parseRequest(
  mode: ModelingMode,
  name: unknown,
  args: unknown,
): RequestResult {
  const tool = tools.find((tool) => tool.name === name);
  if (!tool) return protocolError('unknown_tool', 'Unknown modeling tool');
  const parsed = tool.request.safeParse({ name, arguments: args });
  if (!parsed.success) {
    const error = validationError('invalid_arguments', parsed.error);
    for (const issue of error.error.issues ?? []) issue.path.shift();
    return error;
  }
  if (!tool.modes.includes(mode)) {
    const denied = {
      status: 'denied',
      reason: 'Tool is not available in the current modeling mode',
    } as const;
    return {
      ok: false,
      denied:
        parsed.data.name === 'execute'
          ? {
              ...denied,
              operationId: parsed.data.arguments.operationId,
              committed: false,
            }
          : denied,
    };
  }
  return { ok: true, request: parsed.data };
}

function invalidResponse(path: string[], message: string): ProtocolError {
  return {
    ok: false,
    error: {
      code: 'invalid_response',
      message: 'Response does not match the request',
      issues: [{ path, message }],
    },
  };
}

function serializeResponse(
  request: ModelingRequest,
  response: unknown,
): { ok: true; result: ModelingResponse } | ProtocolError {
  if (request.name === 'execute') {
    const parsed = ModelingExecuteResponseSchema.safeParse(response);
    if (!parsed.success)
      return validationError('invalid_response', parsed.error);
    const result = parsed.data;
    const args = request.arguments;
    if (result.operationId !== args.operationId) {
      return invalidResponse(['operationId'], 'Operation ID does not match');
    }
    if (
      (args.intent === 'preview' &&
        (result.status === 'committed' ||
          result.status === 'needs_approval' ||
          result.status === 'unknown')) ||
      (args.intent === 'apply' && result.status === 'previewed')
    ) {
      return invalidResponse(
        ['status'],
        'Status cannot result from this intent',
      );
    }
    if (
      'editId' in args &&
      (result.status === 'invalid' || result.status === 'needs_facts')
    ) {
      if (result.editId !== args.editId) {
        return invalidResponse(
          ['editId'],
          'Repair result must refer to the same draft',
        );
      }
      if (
        result.editVersion < args.editVersion ||
        result.editVersion > args.editVersion + 1
      ) {
        return invalidResponse(
          ['editVersion'],
          'Repair can advance its draft by at most one version',
        );
      }
    }
    if (
      result.status === 'unchanged' &&
      !sameModelingBase(result.base, args.base)
    ) {
      return invalidResponse(
        ['base'],
        'Unchanged must use the original baseline',
      );
    }
    if (
      result.status === 'committed' &&
      (result.base.revision <= args.base.revision ||
        result.base.digest === args.base.digest)
    ) {
      return invalidResponse(
        ['base'],
        'A commit must advance the model baseline',
      );
    }
    return { ok: true, result };
  }
  if (request.name === 'rehearse') {
    const parsed = ModelingRehearseResponseSchema.safeParse(response);
    if (!parsed.success)
      return validationError('invalid_response', parsed.error);
    const result = parsed.data;
    if (result.status === 'ok') {
      if (result.mode !== request.arguments.mode)
        return invalidResponse(['mode'], 'Rehearsal mode does not match');
      if (!sameModelingBase(result.base, request.arguments.base))
        return invalidResponse(['base'], 'Rehearsal baseline does not match');
    }
    return { ok: true, result };
  }
  if (request.name === 'inspect' || request.name === 'review') {
    const schema =
      request.name === 'inspect'
        ? ModelingInspectResponseSchema
        : ModelingReviewResponseSchema;
    const parsed = schema.safeParse(response);
    if (!parsed.success)
      return validationError('invalid_response', parsed.error);
    const result = parsed.data;
    if (result.status === 'ok' && result.data.view !== request.arguments.view) {
      return invalidResponse(['data', 'view'], 'View does not match');
    }
    if (
      request.name === 'inspect' &&
      'limit' in request.arguments &&
      result.status === 'ok' &&
      'items' in result.data &&
      result.data.items.length > request.arguments.limit
    ) {
      return invalidResponse(
        ['data', 'items'],
        'Response exceeds the requested limit',
      );
    }
    return { ok: true, result };
  }
  if (request.name === 'read_guide') {
    const parsed = ModelingReadGuideResponseSchema.safeParse(response);
    if (!parsed.success)
      return validationError('invalid_response', parsed.error);
    const result = parsed.data;
    if (
      result.status === 'ok' &&
      result.data.path !== (request.arguments.path ?? 'index')
    )
      return invalidResponse(['data', 'path'], 'Guide path does not match');
    return { ok: true, result };
  }
  const parsed = ModelingGetStateResponseSchema.safeParse(response);
  return parsed.success
    ? { ok: true, result: parsed.data }
    : validationError('invalid_response', parsed.error);
}

export const modelingProtocol = Object.freeze({
  listTools,
  parseRequest,
  serializeResponse,
});
