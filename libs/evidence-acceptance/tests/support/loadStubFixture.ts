import { buildDelivery, loadModel } from '@evidence/api';
import {
  readWorkspaceConfig,
  resolveWorkspaceConfig,
  workspacePaths,
} from '@evidence/model-io';
import type { StubContract } from '../../src/runner/index.js';

const ownedCatalog: Record<string, true> = {
  'publisher-main': true,
  'column-system-design': true,
  'chapter-sd-01': true,
};

export async function loadStubFixture(
  root: string,
  contextIds: readonly string[],
  modelId: string,
): Promise<StubContract> {
  const { index } = await loadModel(workspacePaths(root).model);
  if (!index || index.document.manifest.id !== modelId)
    throw Error('Invalid fixture workspace');
  const model = index.document;
  const { delivery, acceptance } = resolveWorkspaceConfig(
    readWorkspaceConfig(root),
  );
  const { openapi, routes, hypermedia, affordances } = buildDelivery(
    model,
    delivery,
  );
  const admin = model.entities.find(
    ({ key }) => key === 'role.publisher-admin',
  );
  return {
    model,
    document: openapi,
    ownerOfFact: admin
      ? ({ instanceId }) =>
          Object.hasOwn(ownedCatalog, instanceId)
            ? { actorRef: admin.id, actor: 'fixture-primary' }
            : undefined
      : undefined,
    routes,
    hypermedia,
    affordances,
    contextIds,
    ownershipRejectionStatus: acceptance.ownership.rejectionStatus,
  };
}
