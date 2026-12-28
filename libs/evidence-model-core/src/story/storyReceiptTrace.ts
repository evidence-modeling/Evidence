import { storyProjectionStepKey } from './storyProjectionDiff.js';
import { summarizeStoryReceiptFields } from './storyReceiptSummary.js';
import type {
  BusinessStoryProjection,
  StoryReceiptSource,
  StoryScene,
} from './types.js';

export type StoryReceiptTraceDirection = 'upstream' | 'downstream';

type TraceReceipt =
  | { scene: StoryScene; source?: StoryReceiptSource }
  | { scene?: undefined; source: StoryReceiptSource };

type TraceNode = TraceReceipt & {
  key: string;
  upstream: Set<TraceNode>;
  downstream: TraceNode[];
};

export interface StoryReceiptTraceEntry {
  readonly key: string;
  readonly source: StoryReceiptSource;
  readonly scene?: StoryScene;
  /** Intervening receipts, starting from the receipt being traced. */
  readonly via: readonly Pick<
    StoryReceiptTraceEntry,
    'key' | 'scene' | 'source'
  >[];
}

function receipt(node: TraceNode) {
  if (!node.scene) return { key: node.key, source: node.source };
  const { key, scene, source } = node;
  if (source) return { key, scene, source };
  const card = scene.documentCard;
  const { primary } = summarizeStoryReceiptFields(card);
  return {
    key,
    scene,
    source: {
      title: card.title,
      referenceCode: card.businessReferenceCode,
      date: scene.timing.rawIso ? scene.timing.displayDate : undefined,
      instanceLabel: scene.instanceLabel,
      ...(scene.provenance && { provenance: scene.provenance }),
      ...(primary && {
        highlight: { label: primary.label, value: primary.value },
      }),
    },
  };
}

/** Both directions use the same resolved, example-specific edges. */
export function createStoryReceiptTrace(projection: BusinessStoryProjection) {
  const nodes = new Map<string, TraceNode>();
  const steps = new Map<number, TraceNode & { scene: StoryScene }>();
  const { source, receiptTrace } = projection;
  const fixtures = source === 'authored' ? (receiptTrace?.fixtures ?? []) : [];
  if (source === 'authored') {
    for (const scenes of [
      projection.scenes,
      receiptTrace?.prerequisiteScenes ?? [],
    ]) {
      for (const scene of scenes) {
        const key = storyProjectionStepKey(scene);
        const node = {
          key,
          scene,
          upstream: new Set<TraceNode>(),
          downstream: [],
        };
        nodes.set(key, node);
        steps.set(scene.stepIndex, node);
      }
    }
    for (const { source } of fixtures) {
      const key = source.receiptRef;
      nodes.set(key, { key, source, upstream: new Set(), downstream: [] });
    }
  }
  const link = (consumer: TraceNode, source: TraceNode | undefined) => {
    if (!source || source === consumer || consumer.upstream.has(source)) return;
    consumer.upstream.add(source);
    source.downstream.push(consumer);
  };
  for (const consumer of steps.values()) {
    const { prerequisites, documentCard } = consumer.scene;
    for (const source of documentCard.sources ?? []) {
      if (!source.receiptRef) continue;
      const node = nodes.get(source.receiptRef);
      if (!node) continue;
      node.source ??= source;
      link(consumer, node);
    }
    for (const { previousStepIndex } of prerequisites)
      link(consumer, steps.get(previousStepIndex));
  }
  for (const { source, dependsOn } of fixtures) {
    const consumer = nodes.get(source.receiptRef);
    if (!consumer) continue;
    for (const ref of dependsOn) link(consumer, nodes.get(ref));
  }
  return {
    scene: (key: string) => nodes.get(key)?.scene,
    links(
      key: string,
      direction: StoryReceiptTraceDirection,
    ): StoryReceiptTraceEntry[] {
      const root = nodes.get(key);
      if (!root) return [];
      const links: StoryReceiptTraceEntry[] = [];
      const pending = [root];
      const previous = new Map<TraceNode, TraceNode | undefined>([
        [root, undefined],
      ]);
      for (const parent of pending) {
        for (const node of parent[direction]) {
          if (previous.has(node)) continue;
          previous.set(node, parent);
          pending.push(node);
          const via: StoryReceiptTraceEntry['via'][number][] = [];
          for (let hop = parent; hop !== root; hop = previous.get(hop)!)
            via.push(receipt(hop));
          links.push({ ...receipt(node), via: via.reverse() });
        }
      }
      return links;
    },
  };
}
