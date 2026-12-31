import type {
  DocumentCardField,
  StoryReceiptSource,
  StoryScene,
} from './types.js';

interface ReceiptPosition {
  readonly sequence: number;
  readonly ref: string;
}

// A projection may include hidden prerequisites and omit queries. Translate links
// in the same occurrence as the card, never by a global step id or ordinal offset.
export function occurrenceScene(
  scene: StoryScene,
  operation: ReceiptPosition,
  byIndex: ReadonlyMap<number, ReceiptPosition>,
  byRef: ReadonlyMap<string, ReceiptPosition>,
): StoryScene {
  const { sequence, ref } = operation;
  const { activity, documentCard } = scene;
  const source = <T extends StoryReceiptSource>(value: T) => {
    const target = value.receiptRef && byRef.get(value.receiptRef);
    return target ? { ...value, receiptRef: target.ref } : value;
  };
  const field = (value: DocumentCardField): DocumentCardField => {
    if (!value.source && !value.trail && !value.derivation) return value;
    return {
      ...value,
      source: value.source && source(value.source),
      trail: value.trail?.map((hop) =>
        hop.stepIndex === undefined
          ? hop
          : { ...hop, stepIndex: byIndex.get(hop.stepIndex)?.sequence },
      ),
      derivation: value.derivation && {
        ...value.derivation,
        operands: value.derivation.operands.map((operand) =>
          operand.source
            ? { ...operand, source: source(operand.source) }
            : operand,
        ),
      },
    };
  };
  return {
    ...scene,
    stepRef: ref,
    stepIndex: sequence,
    localStepIndex: sequence,
    activity: activity.fulfillment
      ? {
          ...activity,
          fulfillment: {
            ...activity.fulfillment,
            requests: activity.fulfillment.requests.flatMap((request) => {
              const target = byIndex.get(request.stepIndex);
              return target ? [{ ...request, stepIndex: target.sequence }] : [];
            }),
          },
        }
      : activity,
    prerequisites: scene.prerequisites.flatMap((prior) => {
      const target = byIndex.get(prior.previousStepIndex);
      if (!target) return [];
      return [
        {
          ...prior,
          previousStepIndex: target.sequence,
          previousLocalIndex: target.sequence,
        },
      ];
    }),
    gapSlots: scene.gapSlots?.map((gap) => ({
      ...gap,
      stepSequence: sequence,
    })),
    documentCard: {
      ...documentCard,
      sources: documentCard.sources?.map(source),
      submittedFields: documentCard.submittedFields.map(field),
      systemFields: documentCard.systemFields.map(field),
    },
  };
}
