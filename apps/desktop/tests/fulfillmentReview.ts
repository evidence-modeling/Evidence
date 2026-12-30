import { screen, within } from '@testing-library/react';
import { openCanvasFlowReview } from './editorScreenFixture';

export async function openProcurementReview() {
  await openCanvasFlowReview();
  return within(await screen.findByRole('region', { name: '业务故事复述' }));
}
