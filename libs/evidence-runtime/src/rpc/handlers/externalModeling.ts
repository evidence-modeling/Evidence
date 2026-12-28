import { bindWorkspaceMcp } from '../../modeling/mcpBinding.js';
import type { SessionHandlers } from '../request.js';

const ttl = 15 * 60_000;

export const externalModeling: SessionHandlers['modeling.external'] = async (
  call,
  { params },
) => {
  const { clientId, call: action } = params;
  const { session, editor, signal } = call;
  const bindings = session.externalModeling;
  let binding = bindings.get(clientId);
  if (!action) {
    if (binding) {
      bindings.delete(clientId);
      (await binding).close();
    }
    return {};
  }
  if (!binding) {
    if (bindings.size >= 64) throw Error('MODELING_CLIENT_LIMIT');
    const expires = Date.now() + ttl;
    binding = Promise.resolve().then(() =>
      bindWorkspaceMcp(editor.root, editor.modeling, {
        kind: 'external',
        clientId,
        version: action.version,
        expires,
        isCurrent: () => session.isOpen && bindings.get(clientId) === binding,
      }),
    );
    bindings.set(clientId, binding);
    binding.catch(() => {
      if (bindings.get(clientId) === binding) bindings.delete(clientId);
    });
  }
  const { port } = await binding;
  return call.view({
    value: await port.call(action.name, action.arguments, signal),
  });
};
