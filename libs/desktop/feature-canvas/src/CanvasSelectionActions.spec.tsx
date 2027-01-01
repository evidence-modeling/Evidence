import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createDomainGraph } from '@evidence/model-core';
import { CanvasSelectionActions } from './CanvasSelectionActions';

const graph = createDomainGraph(createDesktopFixture());
const boundary = graph.document.entities.find(
  ({ category }) => category === 'context',
)!;
const evidence = graph.document.entities.find(
  ({ category }) => category === 'evidence',
)!;

it('shows declared cardinalities without edit or delete controls on a read-only relationship', () => {
  const document = createDesktopFixture();
  const edge = {
    type: 'relationship',
    kind: 'references',
    id: 'relation.agreement',
    sourceRef: '6f95bdde-3c9e-530c-a110-0eb3b699638a',
    targetRef: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
    targetCardinality: { min: 1, max: 'many' },
    label: '合同依据',
  } as const;
  document.relationships.push(edge);
  render(
    <CanvasSelectionActions
      graph={createDomainGraph(document)}
      engineeringLens
      selection={{ kind: 'relationship', edgeId: edge.id }}
    />,
  );
  expect(screen.getByText('终点基数：1..*')).toBeVisible();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([false, true])(
  'opens a selected boundary definition (engineering lens: %s)',
  (engineeringLens) => {
    const onViewConcept = vi.fn();
    render(
      <CanvasSelectionActions
        graph={graph}
        engineeringLens={engineeringLens}
        selection={{
          kind: 'entities',
          primaryId: boundary.id,
          nodeIds: [boundary.id],
          attributeName: null,
        }}
        onViewConcept={onViewConcept}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '查看概念词典' }));

    expect(onViewConcept).toHaveBeenCalledExactlyOnceWith(boundary.id);
  },
);

it('opens the index for multiple selected objects without targeting the primary object', () => {
  const onViewConcept = vi.fn();
  render(
    <CanvasSelectionActions
      graph={graph}
      engineeringLens
      selection={{
        kind: 'entities',
        primaryId: evidence.id,
        nodeIds: [boundary.id, evidence.id],
        attributeName: null,
      }}
      onViewConcept={onViewConcept}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: '查看概念词典' }));

  expect(onViewConcept).toHaveBeenCalledExactlyOnceWith(undefined);
});
