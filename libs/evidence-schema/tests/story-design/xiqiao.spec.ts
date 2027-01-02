import { describe, expect, it } from 'vitest';
import {
  StoryCatalogSchema,
  StorySchema,
  type OperationStep,
  type Story,
  type StoryContent,
} from '../../src/index.js';
import { xiqiao } from './xiqiao.js';

type Reference = Extract<StoryContent, { kind: 'reference' }>;

function byId<T extends { id: string }>(items: readonly T[], id: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`Missing Xiqiao fixture entry: ${id}`);
  return item;
}

function reference(story: Story, id: string): Reference {
  const step = byId(
    story.scenes.flatMap((scene) => scene.steps),
    id,
  );
  if (step.kind !== 'reference') throw new Error(`Expected a reference: ${id}`);
  return step;
}

function operations(story: Story) {
  return story.scenes
    .flatMap((scene) => scene.steps)
    .filter((step) => step.kind === 'operation');
}

function isCreate(
  step: OperationStep,
): step is Extract<OperationStep, { operation: { action: 'create' } }> {
  return step.operation.action === 'create';
}

function boundInput(call: Reference, localInput?: string) {
  return localInput?.startsWith('input.')
    ? call.bindings[localInput.slice('input.'.length)]
    : undefined;
}

function publishesWithChapter(story: Story) {
  const steps = operations(story);
  const release = steps.findIndex(
    (step) =>
      step.operation.action === 'update' &&
      step.objectRef === 'column' &&
      'values' in step &&
      step.values?.status === 'published',
  );
  const update = steps[release];
  return (
    !!update &&
    'targetRef' in update &&
    steps
      .slice(0, release)
      .some(
        (step) =>
          isCreate(step) &&
          step.objectRef === 'article' &&
          step.parentRef === update.targetRef,
      )
  );
}

const quotedPriceMinor = 3900;

type ReadingRight = {
  resultRef: string;
  requestRef: string;
  readerRef: string;
  columnRef: string;
  active: boolean;
};

function purchasedReadingRight(
  stories: Story[],
  root: Story,
): ReadingRight | undefined {
  const purchase = reference(root, 'purchase');
  const steps = operations(byId(stories, purchase.storyRef));
  const subscribe = byId(steps, 'subscribe');
  const bill = byId(steps, 'bill');
  const paid = byId(steps, 'paid');
  const request = byId(steps, 'request');
  if (
    !isCreate(subscribe) ||
    subscribe.objectRef !== 'subscription' ||
    subscribe.values?.unit_price_minor !== quotedPriceMinor ||
    !isCreate(bill) ||
    bill.objectRef !== 'bill' ||
    !bill.basedOn?.includes(subscribe.id) ||
    bill.values?.amount_minor !== quotedPriceMinor ||
    !isCreate(paid) ||
    paid.objectRef !== 'payment' ||
    !paid.basedOn?.includes(bill.id) ||
    paid.values?.amount_minor !== quotedPriceMinor ||
    !isCreate(request) ||
    request.objectRef !== 'delivery-request' ||
    !request.basedOn?.includes(paid.id)
  )
    return undefined;
  const readerRef = boundInput(purchase, subscribe.uses?.reader);
  const columnRef = boundInput(purchase, subscribe.uses?.column);
  if (
    !readerRef?.startsWith('input.') ||
    root.inputs[readerRef.slice('input.'.length)] !== 'reader' ||
    !columnRef?.startsWith('input.') ||
    root.inputs[columnRef.slice('input.'.length)] !== 'column'
  )
    return undefined;

  const grant = reference(root, 'grant');
  const step = byId(operations(byId(stories, grant.storyRef)), 'grant');
  const requestRef = `${purchase.id}#${request.id}`;
  if (
    !isCreate(step) ||
    step.objectRef !== 'reading-right' ||
    step.actorRef !== 'platform' ||
    !step.deniedActorRefs?.includes('reader')
  )
    return undefined;
  const grantedReader = boundInput(grant, step.uses?.reader);
  const grantedColumn = boundInput(grant, step.uses?.column);
  if (
    grantedReader !== readerRef ||
    grantedColumn !== columnRef ||
    boundInput(grant, step.uses?.payment) !== `${purchase.id}#${paid.id}` ||
    boundInput(grant, step.uses?.request) !== requestRef
  )
    return undefined;

  return {
    resultRef: `${grant.id}#${step.id}`,
    requestRef,
    readerRef: grantedReader,
    columnRef: grantedColumn,
    active: step.expect?.status === 'active',
  };
}

function confirmsPurchasedAccess(
  stories: Story[],
  root: Story,
  right: ReadingRight | undefined,
) {
  if (!right?.active) return false;
  const confirm = reference(root, 'confirm');
  const receipt = byId(operations(byId(stories, confirm.storyRef)), 'receipt');
  return (
    isCreate(receipt) &&
    receipt.objectRef === 'delivery-receipt' &&
    receipt.basedOn?.length === 1 &&
    boundInput(confirm, receipt.basedOn[0]) === right.requestRef &&
    boundInput(confirm, receipt.uses?.right) === right.resultRef
  );
}

type Article = { columnRef: string; trial: boolean };

function permitsArticleRead(
  call: Reference,
  step: OperationStep,
  articles: Readonly<Record<string, Article>>,
  right?: ReadingRight,
) {
  if (
    !('scope' in step) ||
    step.operation.cardinality !== 'one' ||
    step.scope !== 'authorized' ||
    step.actorRef !== 'reader'
  )
    return false;
  const articleRef = boundInput(call, step.targetRef);
  const article = articleRef === undefined ? undefined : articles[articleRef];
  const selectedColumn = call.bindings.column;
  if (!article || article.columnRef !== selectedColumn) return false;
  if (!step.entitlementRef) return article.trial;
  return (
    right?.active === true &&
    right.resultRef === boundInput(call, step.entitlementRef) &&
    right.readerRef === call.bindings.reader &&
    right.columnRef === selectedColumn
  );
}

const purchaseAndRead = byId(xiqiao, 'subscribe-and-read');
const paidArticle = { columnRef: 'input.column', trial: false };

describe('Xiqiao Classroom story scenarios', () => {
  it('validates independent simulated publishing and reading stories', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    const publishing = byId(stories, 'publish-column');
    const reader = byId(stories, purchaseAndRead.id);
    expect(
      confirmsPurchasedAccess(
        stories,
        reader,
        purchasedReadingRight(stories, reader),
      ),
    ).toBe(true);
    expect(
      publishesWithChapter(
        byId(stories, reference(publishing, 'publish').storyRef),
      ),
    ).toBe(true);
  });

  it('buys and fulfills without browsing or trial, but still needs a reader instance', () => {
    const direct = StorySchema.parse({
      ...purchaseAndRead,
      id: 'direct-purchase',
      title: '直接购买专栏',
      inputs: { reader: 'reader', column: 'column' },
      scenes: ['purchase', 'access'].map((id) =>
        byId(purchaseAndRead.scenes, id),
      ),
    });
    expect(
      confirmsPurchasedAccess(
        xiqiao,
        direct,
        purchasedReadingRight(xiqiao, direct),
      ),
    ).toBe(true);
    const missingReader = { ...direct, inputs: { column: 'column' } };
    expect(purchasedReadingRight(xiqiao, missingReader)).toBeUndefined();
  });

  it('requires a chapter on the column being published, not merely a valid column update', () => {
    const published = byId(xiqiao, 'publish');
    const original = operations(published);
    const draft = byId(original, 'draft');
    const chapter = byId(original, 'chapter');
    const release = byId(original, 'release');
    const anotherDraft = { ...draft, id: 'other-draft' };
    if (!isCreate(chapter)) throw new Error('Expected a chapter creation');
    const wrongChapter = { ...chapter, parentRef: anotherDraft.id };
    for (const steps of [
      [draft, release],
      [draft, release, chapter],
      [draft, anotherDraft, wrongChapter, release],
    ]) {
      const story = StorySchema.parse({
        ...published,
        scenes: [{ ...published.scenes[0], steps }],
      });
      expect(publishesWithChapter(story)).toBe(false);
    }
  });

  it.each([
    ['repriced snapshot', 'subscribe', 'unit_price_minor', 4900],
    ['bill at the new catalog price', 'bill', 'amount_minor', 4900],
    ['underpayment', 'paid', 'amount_minor', 3800],
  ])(
    'cannot grant or confirm access after a %s against the 3900-fen checkout price',
    (_label, stepId, field, amountMinor) => {
      const stories = StoryCatalogSchema.parse(xiqiao);
      const step = byId(operations(byId(stories, 'purchase')), stepId);
      if (!isCreate(step))
        throw new Error('Expected checkout evidence creation');
      step.values = { ...step.values, [field]: amountMinor };
      const right = purchasedReadingRight(stories, purchaseAndRead);
      expect(right).toBeUndefined();
      expect(confirmsPurchasedAccess(stories, purchaseAndRead, right)).toBe(
        false,
      );
    },
  );

  it('rejects reader and column references swapped consistently in checkout and grant', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    for (const [story, id] of [
      ['purchase', 'subscribe'],
      ['grant', 'grant'],
    ] as const) {
      const step = byId(operations(byId(stories, story)), id);
      if (!isCreate(step)) throw new Error('Expected a create operation');
      step.uses = {
        ...step.uses,
        reader: 'input.column',
        column: 'input.reader',
      };
    }
    expect(purchasedReadingRight(stories, purchaseAndRead)).toBeUndefined();
  });

  it('does not let the reader grant access for their own correctly paid order', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    const grant = byId(operations(byId(stories, 'grant')), 'grant');
    grant.actorRef = 'reader';
    grant.deniedActorRefs = ['platform'];
    expect(purchasedReadingRight(stories, purchaseAndRead)).toBeUndefined();
  });

  it.each([
    ['grant', 'reader', 'input.other-reader'],
    ['grant', 'column', 'input.other-column'],
    ['grant', 'payment', 'other-purchase#paid'],
    ['grant', 'request', 'other-purchase#request'],
    ['confirm', 'request', 'other-purchase#request'],
    ['confirm', 'right', 'other-grant#grant'],
  ])(
    'rejects a type-correct substitution of %s.%s with %s',
    (callId, parameter, binding) => {
      const otherPurchase = {
        ...reference(purchaseAndRead, 'purchase'),
        id: 'other-purchase',
        bindings: {
          reader: 'input.other-reader',
          column: 'input.other-column',
        },
      };
      const otherGrant = {
        ...reference(purchaseAndRead, 'grant'),
        id: 'other-grant',
        bindings: {
          ...otherPurchase.bindings,
          payment: 'other-purchase#paid',
          request: 'other-purchase#request',
        },
      };
      const reader = StorySchema.parse({
        ...purchaseAndRead,
        inputs: {
          ...purchaseAndRead.inputs,
          'other-reader': 'reader',
          'other-column': 'column',
        },
        scenes: [
          {
            id: 'other',
            title: '另一次购买',
            steps: [otherPurchase, otherGrant],
          },
          ...purchaseAndRead.scenes,
        ],
      });
      reference(reader, callId).bindings[parameter] = binding;
      expect(
        confirmsPurchasedAccess(
          xiqiao,
          reader,
          purchasedReadingRight(xiqiao, reader),
        ),
      ).toBe(false);
    },
  );

  it('can stop after previewing but only previews trial articles from the selected column', () => {
    const previewOnly = StorySchema.parse({
      ...purchaseAndRead,
      id: 'preview-only',
      title: '只了解和试读',
      inputs: { column: 'column', trial: 'article' },
      scenes: [byId(purchaseAndRead.scenes, 'browse')],
    });
    const preview = reference(previewOnly, 'browse');
    const read = byId(operations(byId(xiqiao, preview.storyRef)), 'trial');
    const article = { columnRef: 'input.column', trial: true };
    expect(permitsArticleRead(preview, read, { 'input.trial': article })).toBe(
      true,
    );
    expect(
      permitsArticleRead(preview, read, {
        'input.trial': { ...article, trial: false },
      }),
    ).toBe(false);
    expect(
      permitsArticleRead(preview, read, {
        'input.trial': { ...article, columnRef: 'input.other-column' },
      }),
    ).toBe(false);
  });

  it('does not confirm or allow full reading when the grant fails', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    byId(operations(byId(stories, 'grant')), 'grant').expect = {
      status: 'failed',
    };
    const right = purchasedReadingRight(stories, purchaseAndRead);
    const call = reference(purchaseAndRead, 'reading');
    const read = byId(operations(byId(stories, call.storyRef)), 'full');
    expect(right?.active).toBe(false);
    expect(confirmsPurchasedAccess(stories, purchaseAndRead, right)).toBe(
      false,
    );
    expect(
      permitsArticleRead(call, read, { 'input.paid': paidArticle }, right),
    ).toBe(false);
  });

  it('reads full text only with the active grant for that reader and that column', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    const reader = byId(stories, purchaseAndRead.id);
    const call = reference(reader, 'reading');
    const read = byId(operations(byId(stories, call.storyRef)), 'full');
    const articles = { 'input.paid': paidArticle };
    const right = purchasedReadingRight(stories, reader);
    if (!right) throw new Error('Expected the verified reading grant');
    expect(permitsArticleRead(call, read, articles, right)).toBe(true);
    for (const invalid of [
      undefined,
      { ...right, readerRef: 'input.other-reader' },
      { ...right, columnRef: 'input.other-column' },
      { ...right, resultRef: 'confirm#receipt' },
    ]) {
      expect(permitsArticleRead(call, read, articles, invalid)).toBe(false);
    }
    const otherColumn = 'input.other-column';
    expect(
      permitsArticleRead(
        call,
        read,
        { 'input.paid': { ...paidArticle, columnRef: otherColumn } },
        { ...right, columnRef: otherColumn },
      ),
    ).toBe(false);
  });
});
