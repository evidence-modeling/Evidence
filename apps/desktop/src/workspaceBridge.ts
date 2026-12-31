import type { Method } from '@evidence/protocol';
export const workspaceMethods = [
  'workspace.snapshot',
  'workspace.flush',
  'workspace.regenerate',
  'modeling.start',
  'modeling.snapshot',
  'modeling.locate',
  'modeling.cancel',
  'modeling.verify',
  'modeling.history',
  'model.apply',
  'model.undo',
  'model.redo',
  'assumption.resolve',
  'checkpoint.create',
  'checkpoint.restore',
  'model.inspect',
  'model.compile',
  'model.lineage',
  'check.run',
  'story.compare',
  'story.reviewChanges',
  'story.deleteImpact',
  'story.step',
  'debug.start',
  'debug.invoke',
  'debug.reset',
  'debug.stop',
  'story.read',
  'story.verify',
  'story.rehearse',
  'story.simulate',
  'story.counterexamples',
  'story.saveCounterexample',
  'story.runCounterexamples',
  'delivery.preview',
  'delivery.context',
  'delivery.verify',
  'delivery.diff',
  'delivery.export',
  'events.resume',
  'task.cancel',
  'workspace.status',
  'sensors.run',
  'sensors.latest',
] as const satisfies readonly Method[];

export const runtimeChannels = {
  invoke: 'workspace:invoke',
  event: 'workspace:event',
  modelingDecision: 'workspace:modeling-decision',
} as const;
export function workspaceBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  subscribe: (listener: (message: unknown) => void) => () => void,
) {
  return {
    request: (
      handle: string,
      method: Method,
      params: Record<string, unknown> = {},
    ) => {
      if (!(workspaceMethods as readonly Method[]).includes(method))
        throw Error('INVALID_WORKSPACE_METHOD');
      return invoke(runtimeChannels.invoke, handle, method, params);
    },
    subscribe,
  };
}
