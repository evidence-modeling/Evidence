import { fireEvent, screen, within } from '@testing-library/react';
import { showBusiness, showEngineering } from './editorScreenFixture';

export async function openProcurementReview() {
  await showEngineering();
  const graph = within(
    await screen.findByRole('region', { name: '履约详情导航' }),
  );
  // Even the highlighted flow must be opened to review it outside engineering.
  fireEvent.click(await graph.findByRole('treeitem', { name: /采购履约流/ }));
  showBusiness();
  return within(await screen.findByRole('region', { name: '业务故事复述' }));
}
