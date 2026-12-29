import { describe, expect, it } from 'vitest';
import {
  DomainStorySchema,
  StorySetSchema,
  type StorySet,
} from '../../src/index.js';
import { xiqiao } from './xiqiao.js';

type BusinessStory = StorySet['businessStories'][number];
type BoundScene = Exclude<
  BusinessStory['scenes'][number],
  { kind: 'narrative' }
>;
type DomainStory = StorySet['domainStories'][number];

function byId<T extends { id: string }>(items: readonly T[], id: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`Missing Xiqiao fixture entry: ${id}`);
  return item;
}

function boundScene(story: BusinessStory, id: string): BoundScene {
  const scene = byId(story.scenes, id);
  if (scene.kind === 'narrative')
    throw new Error(`Expected a bound scene: ${id}`);
  return scene;
}

function businessInputOrResult(scene: BoundScene, localInput?: string) {
  return localInput?.startsWith('input.')
    ? scene.bindings[localInput.slice('input.'.length)]
    : undefined;
}

function publishesWithChapter(story: DomainStory) {
  const release = story.steps.findIndex(
    (step) =>
      step.operation === 'update' &&
      step.entityRef === 'column' &&
      step.values?.status === 'published',
  );
  const update = story.steps[release];
  return (
    update?.operation === 'update' &&
    story.steps
      .slice(0, release)
      .some(
        (step) =>
          step.operation === 'create' &&
          step.entityRef === 'article' &&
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
  model: StorySet,
  business: BusinessStory,
): ReadingRight | undefined {
  const purchase = boundScene(business, 'purchase');
  const steps = byId(model.fulfillmentStories, purchase.storyRef).steps;
  const subscribe = byId(steps, 'subscribe');
  const bill = byId(steps, 'bill');
  const paid = byId(steps, 'paid');
  const request = byId(steps, 'request');
  if (
    subscribe.operation !== 'issue' ||
    subscribe.values?.unit_price_minor !== quotedPriceMinor ||
    bill.operation !== 'issue' ||
    !bill.basedOn?.includes(subscribe.id) ||
    bill.values?.amount_minor !== quotedPriceMinor ||
    paid.operation !== 'issue' ||
    !paid.basedOn?.includes(bill.id) ||
    paid.values?.amount_minor !== quotedPriceMinor ||
    request.operation !== 'issue' ||
    !request.basedOn?.includes(paid.id)
  )
    return undefined;
  const readerRef = businessInputOrResult(purchase, subscribe.uses?.reader);
  const columnRef = businessInputOrResult(purchase, subscribe.uses?.column);
  if (
    !readerRef?.startsWith('input.') ||
    business.inputs[readerRef.slice('input.'.length)] !== 'reader' ||
    !columnRef?.startsWith('input.') ||
    business.inputs[columnRef.slice('input.'.length)] !== 'column'
  )
    return undefined;

  const grant = boundScene(business, 'grant');
  const step = byId(byId(model.domainStories, grant.storyRef).steps, 'grant');
  const requestRef = `${purchase.id}#${request.id}`;
  if (
    step.operation !== 'create' ||
    step.actorRef !== 'platform' ||
    !step.deniedActorRefs?.includes('reader')
  )
    return undefined;
  const grantedReader = businessInputOrResult(grant, step.uses?.reader);
  const grantedColumn = businessInputOrResult(grant, step.uses?.column);
  if (
    grantedReader !== readerRef ||
    grantedColumn !== columnRef ||
    businessInputOrResult(grant, step.uses?.payment) !==
      `${purchase.id}#${paid.id}` ||
    businessInputOrResult(grant, step.uses?.request) !== requestRef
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
  model: StorySet,
  business: BusinessStory,
  right: ReadingRight | undefined,
) {
  if (!right?.active) return false;
  const confirm = boundScene(business, 'confirm');
  const receipt = byId(
    byId(model.fulfillmentStories, confirm.storyRef).steps,
    'receipt',
  );
  return (
    receipt.operation === 'issue' &&
    receipt.basedOn?.length === 1 &&
    businessInputOrResult(confirm, receipt.basedOn[0]) === right.requestRef &&
    businessInputOrResult(confirm, receipt.uses?.right) === right.resultRef
  );
}

type Article = { columnRef: string; trial: boolean };

function permitsArticleRead(
  scene: BoundScene,
  step: DomainStory['steps'][number],
  articles: Readonly<Record<string, Article>>,
  right?: ReadingRight,
) {
  if (
    step.operation !== 'read' ||
    step.scope !== 'authorized' ||
    step.actorRef !== 'reader'
  )
    return false;
  const articleRef = businessInputOrResult(scene, step.targetRef);
  const article = articleRef === undefined ? undefined : articles[articleRef];
  const selectedColumn = scene.bindings.column;
  if (!article || article.columnRef !== selectedColumn) return false;
  if (!step.entitlementRef) return article.trial;
  return (
    right?.active === true &&
    right.resultRef === businessInputOrResult(scene, step.entitlementRef) &&
    right.readerRef === scene.bindings.reader &&
    right.columnRef === selectedColumn
  );
}

const purchaseAndRead = byId(xiqiao.businessStories, 'subscribe-and-read');
const published = byId(xiqiao.domainStories, 'publish');
const paidArticle = { columnRef: 'input.column', trial: false };

function withBusinessStory(business: BusinessStory) {
  return { ...xiqiao, businessStories: [business] };
}

describe('Xiqiao Classroom story scenarios', () => {
  it('validates the simulated publishing and reader journeys as independent stories', () => {
    const model = StorySetSchema.parse(xiqiao);
    const publishing = byId(model.businessStories, 'publish-column');
    const reader = byId(model.businessStories, 'subscribe-and-read');
    expect(
      confirmsPurchasedAccess(
        model,
        reader,
        purchasedReadingRight(model, reader),
      ),
    ).toBe(true);
    expect(
      publishesWithChapter(
        byId(model.domainStories, boundScene(publishing, 'publish').storyRef),
      ),
    ).toBe(true);
  });

  it('buys and fulfills without a browse or trial scene, but still needs a reader instance', () => {
    const direct: BusinessStory = {
      ...purchaseAndRead,
      id: 'direct-purchase',
      title: '直接购买专栏',
      inputs: { reader: 'reader', column: 'column' },
      scenes: ['purchase', 'grant', 'confirm'].map((id) =>
        boundScene(purchaseAndRead, id),
      ),
    };
    const model = StorySetSchema.parse(withBusinessStory(direct));
    const business = byId(model.businessStories, direct.id);
    expect(
      confirmsPurchasedAccess(
        model,
        business,
        purchasedReadingRight(model, business),
      ),
    ).toBe(true);
    const missingReader = { ...direct, inputs: { column: 'column' } };
    const result = StorySetSchema.safeParse(withBusinessStory(missingReader));
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['businessStories', 0, 'scenes', 0, 'bindings', 'reader'],
      }),
    );
  });

  it('does not bind a collection of articles to a single full-text read', () => {
    const reading = boundScene(purchaseAndRead, 'reading');
    const business = {
      ...purchaseAndRead,
      scenes: purchaseAndRead.scenes.map((scene) =>
        scene.id === reading.id
          ? {
              ...reading,
              bindings: { ...reading.bindings, article: 'browse#catalog' },
            }
          : scene,
      ),
    };
    const result = StorySetSchema.safeParse(withBusinessStory(business));
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: [
          'businessStories',
          0,
          'scenes',
          business.scenes.findIndex((scene) => scene.id === reading.id),
          'bindings',
          'article',
        ],
      }),
    );
  });

  it('requires a chapter on the column being published, not merely a valid column update', () => {
    const draft = byId(published.steps, 'draft');
    const chapter = byId(published.steps, 'chapter');
    const release = byId(published.steps, 'release');
    const anotherDraft = { ...draft, id: 'other-draft' };
    if (chapter.operation !== 'create')
      throw new Error('Expected a chapter creation');
    const wrongChapter = { ...chapter, parentRef: anotherDraft.id };
    for (const steps of [
      [draft, release],
      [draft, release, chapter],
      [draft, anotherDraft, wrongChapter, release],
    ]) {
      expect(
        publishesWithChapter(DomainStorySchema.parse({ ...published, steps })),
      ).toBe(false);
    }
  });

  it.each([
    ['repriced snapshot', 'subscribe', 'unit_price_minor', 4900],
    ['bill at the new catalog price', 'bill', 'amount_minor', 4900],
    ['underpayment', 'paid', 'amount_minor', 3800],
  ])(
    'cannot grant or confirm access after a %s against the 3900-fen checkout price',
    (_label, stepId, field, amountMinor) => {
      const fulfillmentStories = xiqiao.fulfillmentStories.map((story) =>
        story.id === 'purchase'
          ? {
              ...story,
              steps: story.steps.map((step) =>
                step.operation === 'issue' && step.id === stepId
                  ? { ...step, values: { [field]: amountMinor } }
                  : step,
              ),
            }
          : story,
      );
      const model = StorySetSchema.parse({ ...xiqiao, fulfillmentStories });
      const business = byId(model.businessStories, purchaseAndRead.id);
      const right = purchasedReadingRight(model, business);
      expect(right).toBeUndefined();
      expect(confirmsPurchasedAccess(model, business, right)).toBe(false);
    },
  );

  it('rejects reader and column references swapped consistently in checkout and grant', () => {
    const swapped = { reader: 'input.column', column: 'input.reader' };
    const fulfillmentStories = xiqiao.fulfillmentStories.map((story) =>
      story.id === 'purchase'
        ? {
            ...story,
            steps: story.steps.map((step) =>
              step.operation === 'issue' && step.id === 'subscribe'
                ? { ...step, uses: swapped }
                : step,
            ),
          }
        : story,
    );
    const domainStories = xiqiao.domainStories.map((story) =>
      story.id === 'grant'
        ? {
            ...story,
            steps: story.steps.map((step) =>
              step.operation === 'create'
                ? { ...step, uses: { ...step.uses, ...swapped } }
                : step,
            ),
          }
        : story,
    );
    const model = StorySetSchema.parse({
      ...xiqiao,
      domainStories,
      fulfillmentStories,
    });
    expect(
      purchasedReadingRight(
        model,
        byId(model.businessStories, purchaseAndRead.id),
      ),
    ).toBeUndefined();
  });

  it('does not let the reader grant access for their own correctly paid order', () => {
    const domainStories = xiqiao.domainStories.map((story) =>
      story.id === 'grant'
        ? {
            ...story,
            steps: story.steps.map((step) => ({
              ...step,
              actorRef: 'reader',
              deniedActorRefs: ['platform'],
            })),
          }
        : story,
    );
    const model = StorySetSchema.parse({ ...xiqiao, domainStories });
    expect(
      purchasedReadingRight(
        model,
        byId(model.businessStories, purchaseAndRead.id),
      ),
    ).toBeUndefined();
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
    (sceneId, parameter, binding) => {
      const otherPurchase = {
        ...boundScene(purchaseAndRead, 'purchase'),
        id: 'other-purchase',
        sectionId: 'other-purchase',
        bindings: {
          reader: 'input.other-reader',
          column: 'input.other-column',
        },
      };
      const otherGrant = {
        ...boundScene(purchaseAndRead, 'grant'),
        id: 'other-grant',
        sectionId: 'other-grant',
        bindings: {
          ...otherPurchase.bindings,
          payment: 'other-purchase#paid',
          request: 'other-purchase#request',
        },
      };
      const scene = boundScene(purchaseAndRead, sceneId);
      const business = {
        ...purchaseAndRead,
        inputs: {
          ...purchaseAndRead.inputs,
          'other-reader': 'reader',
          'other-column': 'column',
        },
        scenes: [
          otherPurchase,
          otherGrant,
          ...purchaseAndRead.scenes.map((original) =>
            original.id === sceneId
              ? {
                  ...scene,
                  bindings: { ...scene.bindings, [parameter]: binding },
                }
              : original,
          ),
        ],
      };
      const model = StorySetSchema.parse(withBusinessStory(business));
      const parsed = byId(model.businessStories, business.id);
      expect(
        confirmsPurchasedAccess(
          model,
          parsed,
          purchasedReadingRight(model, parsed),
        ),
      ).toBe(false);
    },
  );

  it('can stop after previewing but only previews trial articles from the selected column', () => {
    const previewOnly: BusinessStory = {
      ...purchaseAndRead,
      id: 'preview-only',
      title: '只了解和试读',
      inputs: { column: 'column', trial: 'article' },
      scenes: [boundScene(purchaseAndRead, 'browse')],
    };
    const model = StorySetSchema.parse(withBusinessStory(previewOnly));
    const preview = boundScene(
      byId(model.businessStories, previewOnly.id),
      'browse',
    );
    const read = byId(
      byId(model.domainStories, preview.storyRef).steps,
      'trial',
    );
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
    const domainStories = xiqiao.domainStories.map((story) =>
      story.id === 'grant'
        ? {
            ...story,
            steps: story.steps.map((step) => ({
              ...step,
              expect: { status: 'failed' },
            })),
          }
        : story,
    );
    const model = StorySetSchema.parse({ ...xiqiao, domainStories });
    const business = byId(model.businessStories, purchaseAndRead.id);
    const right = purchasedReadingRight(model, business);
    const scene = boundScene(business, 'reading');
    const read = byId(byId(model.domainStories, scene.storyRef).steps, 'full');
    expect(right?.active).toBe(false);
    expect(confirmsPurchasedAccess(model, business, right)).toBe(false);
    expect(
      permitsArticleRead(scene, read, { 'input.paid': paidArticle }, right),
    ).toBe(false);
  });

  it('reads full text only with the active grant for that reader and that column', () => {
    const model = StorySetSchema.parse(xiqiao);
    const business = byId(model.businessStories, purchaseAndRead.id);
    const scene = boundScene(business, 'reading');
    const read = byId(byId(model.domainStories, scene.storyRef).steps, 'full');
    const articles = { 'input.paid': paidArticle };
    const right = purchasedReadingRight(model, business);
    if (!right) throw new Error('Expected the verified reading grant');
    expect(permitsArticleRead(scene, read, articles, right)).toBe(true);
    for (const invalid of [
      undefined,
      { ...right, readerRef: 'input.other-reader' },
      { ...right, columnRef: 'input.other-column' },
      { ...right, resultRef: 'confirm#receipt' },
    ]) {
      expect(permitsArticleRead(scene, read, articles, invalid)).toBe(false);
    }
    const otherColumn = 'input.other-column';
    expect(
      permitsArticleRead(
        scene,
        read,
        { 'input.paid': { ...paidArticle, columnRef: otherColumn } },
        { ...right, columnRef: otherColumn },
      ),
    ).toBe(false);
  });
});
