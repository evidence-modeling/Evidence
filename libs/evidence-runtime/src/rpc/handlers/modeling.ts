import { digestCanonicalJson } from '@evidence/schema';
import type { ModelingWorkbenchStart } from '@evidence/protocol/modeling';
import {
  openModelingWorkbench,
  type ModelingWorkbench,
  type WorkbenchPromptFactory,
} from '../../modeling/workbench.js';
import type { SessionHandlers, WorkspaceCall } from '../request.js';

export interface ModelingClient {
  taskId: string;
  scope: string;
  ready: Promise<ModelingWorkbench>;
  cancelled: boolean;
  released: boolean;
}

function clientFor(call: WorkspaceCall, clientId: string, taskId: string) {
  const client = call.session.modeling.get(clientId);
  if (!client || client.taskId !== taskId || client.released)
    throw Error('MODELING_TASK_UNAVAILABLE');
  return client;
}

export function createModelingHandlers(
  prompt?: WorkbenchPromptFactory,
  trustedDecisions = false,
) {
  async function begin(
    call: WorkspaceCall,
    clientId: string,
    data: ModelingWorkbenchStart,
  ) {
    const { taskId, selection, mode, action, turnId } = data;
    if (mode === 'W' && call.snapshot.readOnly) throw Error('READ_ONLY');
    const { session, editor } = call;
    const scope = digestCanonicalJson([mode, selection ?? null]);
    let client = session.modeling.get(clientId);
    if (client?.taskId !== taskId) {
      if (client) {
        client.cancelled = client.released = true;
        await (await client.ready).close();
      } else if (session.modeling.size >= 64)
        throw Error('MODELING_CLIENT_LIMIT');
      client = {
        taskId,
        scope,
        cancelled: false,
        released: false,
        ready: openModelingWorkbench(editor, {
          taskId,
          selection,
          prompt,
          authorize: () =>
            session.isOpen
              ? {
                  subject: 'desktop-modeler',
                  client: clientId,
                  task: taskId,
                  mode,
                  contexts: 'all',
                  // Valid only until the owning window releases this task.
                  expires: Number.MAX_SAFE_INTEGER,
                  createContexts: mode === 'W',
                  ...(mode === 'W' &&
                    trustedDecisions && { approver: clientId }),
                }
              : undefined,
          notify(event) {
            session.emit(
              editor.state().revision,
              'modeling',
              { clientId, event },
              taskId,
            );
          },
          attribute(checkpointId, trace) {
            session.feedback.attribute(checkpointId, trace);
          },
        }),
      };
      session.modeling.set(clientId, client);
    }
    if (client.scope !== scope || client.released)
      throw Error('MODELING_SCOPE_CHANGED');
    const task = await client.ready.catch((error: unknown) => {
      if (session.modeling.get(clientId) === client)
        session.modeling.delete(clientId);
      throw error;
    });
    if (client.cancelled && !task.snapshot().sequence)
      throw Error('MODELING_TASK_CANCELLED');
    client.cancelled = false;
    const work = task.run(turnId, action, {
      trustedUserInput: trustedDecisions,
    });
    // Runtime sends structural progress and a terminal event; this RPC only accepts the action.
    void work.catch((error: unknown) => {
      session.emit(
        editor.state().revision,
        'failed',
        {
          code: error instanceof Error ? error.message : 'MODELING_TASK_FAILED',
          clientId,
        },
        taskId,
      );
    });
    return { sessionId: call.snapshot.sessionId, taskId, accepted: true };
  }
  return {
    'modeling.start': (call, { params }) =>
      begin(call, params.clientId, params),
    'modeling.snapshot': async (call, { params }) =>
      call.view(
        (
          await clientFor(call, params.clientId, params.taskId).ready
        ).snapshot(),
      ),
    'modeling.locate': async (call, { params }) =>
      call.view({
        location:
          (await (
            await clientFor(call, params.clientId, params.taskId).ready
          ).locate(params.base, params.ref, params.field)) ?? null,
      }),
    'modeling.decide': async (call, { params }) => {
      if (!trustedDecisions) throw Error('APPROVAL_UNAVAILABLE');
      await (
        await clientFor(call, params.clientId, params.taskId).ready
      ).decide(params);
      return {
        sessionId: call.snapshot.sessionId,
        taskId: params.taskId,
        accepted: true,
      };
    },
    'modeling.cancel': async (call, { params }) => {
      const client = clientFor(call, params.clientId, params.taskId);
      client.cancelled = true;
      (await client.ready).cancel();
      return {
        sessionId: call.snapshot.sessionId,
        taskId: params.taskId,
        accepted: true,
      };
    },
    'modeling.verify': async (call, { params }) => {
      await (
        await clientFor(call, params.clientId, params.taskId).ready
      ).verify(params.ref);
      return {
        sessionId: call.snapshot.sessionId,
        taskId: params.taskId,
        accepted: true,
      };
    },
    'modeling.release': async (call, { params }) => {
      const client = call.session.modeling.get(params.clientId);
      if (client) {
        client.cancelled = client.released = true;
        call.session.modeling.delete(params.clientId);
        await (await client.ready).close();
      }
      return {};
    },
  } satisfies Partial<SessionHandlers>;
}
