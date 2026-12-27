import { openModelingWorkspace } from '../../modeling/index.js';
import type { SessionHandlers } from '../request.js';

const ttl = 15 * 60_000;

export const externalModeling: SessionHandlers['modeling.external'] = async (
  call,
  { params },
) => {
  const { clientId, call: action } = params;
  const { session, editor, signal } = call;
  const bindings = session.externalModeling;
  let port = bindings.get(clientId);
  if (!action) {
    if (port) {
      bindings.delete(clientId);
      (await port).close();
    }
    return {};
  }
  if (!port) {
    if (bindings.size >= 64) throw Error('MODELING_CLIENT_LIMIT');
    const expires = Date.now() + ttl;
    port = Promise.resolve().then(() =>
      openModelingWorkspace(
        editor.root,
        action.version,
        () =>
          session.isOpen && bindings.get(clientId) === port
            ? {
                subject: 'desktop-external',
                client: clientId,
                task: clientId,
                mode: 'R',
                contexts: 'all',
                createContexts: false,
                expires,
              }
            : undefined,
        Date.now,
        { editor: editor.modeling },
      ),
    );
    bindings.set(clientId, port);
    port.catch(() => {
      if (bindings.get(clientId) === port) bindings.delete(clientId);
    });
  }
  return call.view({
    value: await (await port).port.call(action.name, action.arguments, signal),
  });
};
