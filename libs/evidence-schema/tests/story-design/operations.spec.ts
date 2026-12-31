import { describe, expect, it } from 'vitest';
import {
  resolveOperationSemantics,
  StoryCatalogSchema,
  type OperationStep,
  type ResolvedOperation,
  type Story,
} from '../../src/index.js';
import { type ExpectedOperation, operations } from './operations.js';
import { xiqiao } from './xiqiao.js';

const methods = {
  list: 'GET',
  read: 'GET',
  create: 'POST',
  issue: 'POST',
  update: 'PATCH',
  replace: 'PUT',
  delete: 'DELETE',
};

// Join the reviewed inventory to its story instances without deriving any routes or permissions.
function discrepancies(
  stories: Story[],
  inventory: readonly ExpectedOperation[],
) {
  const steps = new Map<
    string,
    {
      step: OperationStep;
      method: ResolvedOperation;
      businessId: string;
      instance: string;
      inputs: Record<string, string>;
      bindings: Record<string, string>;
    }
  >();
  for (const business of stories) {
    for (const reference of business.scenes.flatMap((scene) => scene.steps)) {
      if (reference.kind !== 'reference') continue;
      const story = stories.find(({ id }) => id === reference.storyRef);
      if (!story)
        throw new Error(
          `Missing story definition for ${business.id}/${reference.id}`,
        );
      const instance = `${business.id}/${reference.id}`;
      const category = story.rootEntityRef ? 'participant' : 'evidence';
      for (const step of story.scenes.flatMap((scene) => scene.steps)) {
        if (step.kind !== 'operation') continue;
        steps.set(`${instance}#${step.id}`, {
          step,
          method: resolveOperationSemantics(category, step.operation),
          businessId: business.id,
          instance,
          inputs: story.inputs,
          bindings: reference.bindings,
        });
      }
    }
  }

  const issues: string[] = [];
  const covered = new Set<string>();
  const routes = new Set<string>();
  const patches = new Map<string, ExpectedOperation>();
  const etagReads = new Map<string, ExpectedOperation>();
  for (const item of inventory) {
    const { route, resource, operation } = item;
    if (routes.has(route)) issues.push(`Duplicate interface: ${route}`);
    routes.add(route);
    if (!route.startsWith(`${methods[operation]} `))
      issues.push(`Wrong method for ${operation}: ${route}`);
    if (operation === 'read' && !/\/\{[^/{}]+\}$/.test(route)) {
      issues.push(`Detail read needs a terminal path parameter: ${route}`);
    }
    const entries = Object.entries(item.sources);
    if (!entries.length) issues.push(`No source for ${route}`);
    const conditions = new Map<
      string,
      { allowed: Set<string | undefined>; denied: Set<string> }
    >();
    for (const [ref, source] of entries) {
      const condition = 'view' in source ? source.view : 'act';
      let roles = conditions.get(condition);
      if (!roles) {
        roles = { allowed: new Set(), denied: new Set() };
        conditions.set(condition, roles);
      }
      roles.allowed.add('actorRef' in source ? source.actorRef : undefined); // Public includes every actor.
      for (const actor of source.deniedActorRefs ?? []) roles.denied.add(actor);

      const origin = steps.get(ref);
      if (!origin) {
        issues.push(`Missing source ${ref} for ${route}`);
        continue;
      }
      const { step, method, businessId, instance, inputs, bindings } = origin;
      if ('dependency' in source) {
        if (etagReads.has(ref) || source.actorRef !== step.actorRef)
          issues.push(`Invalid strong ETag authority for ${ref}`);
        etagReads.set(ref, item);
        continue;
      }
      if (covered.has(ref)) issues.push(`Multiple interfaces for ${ref}`);
      covered.add(ref);
      if (method !== operation || step.objectRef !== resource) {
        issues.push(`Wrong operation or resource for ${ref}: ${route}`);
      }
      if (method === 'update') patches.set(ref, item);

      const parentRef =
        method === 'issue' && 'basedOn' in step
          ? step.basedOn?.[0]
          : 'parentRef' in step
            ? step.parentRef
            : undefined;
      const parentStep =
        parentRef && steps.get(`${instance}#${parentRef}`)?.step;
      const parent = parentRef?.startsWith('input.')
        ? inputs[parentRef.slice('input.'.length)]
        : parentStep
          ? parentStep.objectRef
          : undefined;
      if (parent !== item.parent)
        issues.push(`Wrong parent for ${ref}: ${route}`);

      const scope = 'scope' in step ? step.scope : 'actor';
      if (
        source.scope !== scope ||
        ('actorRef' in source && source.actorRef !== step.actorRef)
      ) {
        issues.push(`Permission mismatch for ${ref}: ${route}`);
      }
      const denied = step.deniedActorRefs ?? [];
      const declaredDenied = source.deniedActorRefs ?? [];
      if (
        denied.length !== declaredDenied.length ||
        denied.some((actor) => !declaredDenied.includes(actor))
      ) {
        issues.push(`Wrong denied actors for ${ref}: ${route}`);
      }
      if ('subscriptionFrom' in source) {
        const subscription = steps.get(source.subscriptionFrom);
        if (
          method !== 'read' ||
          !('targetRef' in step) ||
          source.subscriptionFrom !== `${instance}#${step.targetRef}` ||
          subscription?.method !== 'issue' ||
          subscription.step.objectRef !== 'subscription' ||
          !('uses' in subscription.step)
        ) {
          issues.push(`Order must target the issued subscription for ${ref}`);
        } else {
          const owner = subscription.step.uses?.reader;
          if (
            !owner?.startsWith('input.') ||
            subscription.bindings[owner.slice('input.'.length)] !==
              source.readerFrom
          ) {
            issues.push(`Order owner must be the current reader for ${ref}`);
          }
        }
      }
      const entitlement = 'entitlementRef' in step && step.entitlementRef;
      if ('entitlementFrom' in source) {
        const binding =
          entitlement && bindings[entitlement.slice('input.'.length)];
        const grant = steps.get(source.entitlementFrom);
        if (
          !binding ||
          source.entitlementFrom !== `${businessId}/${binding}` ||
          grant?.method !== 'create' ||
          grant.step.objectRef !== 'reading-right'
        ) {
          issues.push(`Wrong entitlement for ${ref}: ${route}`);
        }
      } else if (entitlement) {
        issues.push(`Missing entitlement for ${ref}: ${route}`);
      }
    }
    for (const [condition, { allowed, denied }] of conditions) {
      for (const actor of denied) {
        if (allowed.has(undefined) || allowed.has(actor))
          issues.push(
            `Conflicting permission on ${route} (${condition}): ${actor}`,
          );
      }
    }
  }
  for (const ref of steps.keys()) {
    if (!covered.has(ref)) issues.push(`No interface for ${ref}`);
  }
  // The release patch requires a strong ETag for the same draft, not a separate resource read.
  for (const [ref, patch] of patches) {
    const read = etagReads.get(ref);
    if (!read) issues.push(`Missing strong ETag read for ${ref}`);
    else if (
      read.operation !== 'read' ||
      read.resource !== patch.resource ||
      read.route !== `GET ${patch.route.slice('PATCH '.length)}`
    ) {
      issues.push(`Strong ETag read must target the patched resource: ${ref}`);
    }
  }
  for (const ref of etagReads.keys()) {
    if (!patches.has(ref))
      issues.push(`No patch needs the strong ETag read for ${ref}`);
  }
  return issues;
}

const article = 'GET /articles/{articleId}';
const column = 'GET /columns/{columnId}';
const order = 'GET /subscriptions/{subscriptionId}';
const grant = 'POST /reading-rights';
const full = 'subscribe-and-read/reading#full';
const intro = 'subscribe-and-read/browse#intro';
const release = 'publish-column/publish#release';
const orderStep = 'subscribe-and-read/purchase#order';
const grantStep = 'subscribe-and-read/grant#grant';

function findFixture<T, K extends keyof T>(
  items: readonly T[],
  key: K,
  value: T[K],
): T {
  const item = items.find((candidate) => candidate[key] === value);
  if (item === undefined) {
    throw new Error(`Missing fixture: ${String(key)}=${String(value)}`);
  }
  return item;
}

function withSource(
  route: ExpectedOperation['route'],
  ref: keyof ExpectedOperation['sources'],
  source?: ExpectedOperation['sources'][typeof ref],
) {
  return operations.map((item) => {
    if (item.route !== route) return item;
    const sources = { ...item.sources };
    if (source) sources[ref] = source;
    else delete sources[ref];
    return { ...item, sources };
  });
}

describe('溪桥课堂 interface and permission expectations', () => {
  it('ties the entire reviewed surface to the publishing and reading stories', () => {
    expect(discrepancies(xiqiao, operations)).toEqual([]);
  });

  it('rejects a public read whose story step disappeared even though the draft read still justifies the URI', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    const browse = findFixture(stories, 'id', 'browse');
    for (const scene of browse.scenes)
      scene.steps = scene.steps.filter(({ id }) => id !== 'intro');
    expect(discrepancies(stories, operations)).toContain(
      `Missing source ${intro} for ${column}`,
    );
  });

  it('does not let a trial read stand in for full-text reading at the same URI', () => {
    expect(discrepancies(xiqiao, withSource(article, full))).toContain(
      `No interface for ${full}`,
    );
  });

  it('tracks the scene instance rather than only the reusable story definition', () => {
    const stories = StoryCatalogSchema.parse(xiqiao);
    const purchase = findFixture(stories, 'id', 'subscribe-and-read');
    const reading = findFixture(
      purchase.scenes.flatMap((scene) => scene.steps),
      'id',
      'reading',
    );
    reading.id = 'after-purchase';
    expect(discrepancies(stories, operations)).toEqual(
      expect.arrayContaining([
        `Missing source ${full} for ${article}`,
        'No interface for subscribe-and-read/after-purchase#full',
      ]),
    );
  });

  it('does not activate arbitrary CRUD or turn one own-order read into a collection read', () => {
    const extra: ExpectedOperation[] = [
      {
        route: 'DELETE /columns/{columnId}',
        operation: 'delete',
        resource: 'column',
        sources: {},
      },
      {
        route: 'GET /subscriptions',
        operation: 'list',
        resource: 'subscription',
        sources: findFixture(operations, 'route', order).sources,
      },
    ];
    expect(discrepancies(xiqiao, [...operations, ...extra])).toEqual(
      expect.arrayContaining([
        'No source for DELETE /columns/{columnId}',
        `Wrong operation or resource for ${orderStep}: GET /subscriptions`,
      ]),
    );
  });

  it('rejects widening only the order detail path to a collection', () => {
    const inventory: ExpectedOperation[] = operations.map((item) =>
      item.route === order ? { ...item, route: 'GET /subscriptions' } : item,
    );
    expect(discrepancies(xiqiao, inventory)).toContain(
      'Detail read needs a terminal path parameter: GET /subscriptions',
    );
  });

  it('rejects retargeting the order read to a different subscription of the same type', () => {
    const stories = structuredClone(xiqiao);
    const business = findFixture(stories, 'id', 'subscribe-and-read');
    const scene = findFixture(business.scenes, 'id', 'purchase').steps[0];
    const purchase = findFixture(stories, 'id', 'purchase');
    const read = findFixture(
      purchase.scenes.flatMap((part) => part.steps),
      'id',
      'order',
    );
    if (
      scene?.kind !== 'reference' ||
      read.kind !== 'operation' ||
      !('scope' in read)
    )
      throw new Error('Expected the purchase order read');
    business.inputs['another-order'] = 'subscription';
    purchase.inputs['another-order'] = 'subscription';
    scene.bindings['another-order'] = 'input.another-order';
    read.targetRef = 'input.another-order';
    expect(
      discrepancies(StoryCatalogSchema.parse(stories), operations),
    ).toContain(`Order must target the issued subscription for ${orderStep}`);
  });

  it('rejects the issued order when its owner is another reader with the same role', () => {
    const stories = structuredClone(xiqiao);
    const business = findFixture(stories, 'id', 'subscribe-and-read');
    const scene = findFixture(business.scenes, 'id', 'purchase').steps[0];
    if (scene?.kind !== 'reference')
      throw new Error('Expected the purchase scene');
    business.inputs['another-reader'] = 'reader';
    scene.bindings.reader = 'input.another-reader';
    expect(
      discrepancies(StoryCatalogSchema.parse(stories), operations),
    ).toContain(`Order owner must be the current reader for ${orderStep}`);
  });

  it('requires the author’s strong ETag read on the patched draft, not an unrelated resource', () => {
    const missing = withSource(column, release);
    expect(discrepancies(xiqiao, missing)).toContain(
      `Missing strong ETag read for ${release}`,
    );
    const extra: ExpectedOperation = {
      route: 'GET /reading-rights/{rightId}',
      operation: 'read',
      resource: 'reading-right',
      sources: {
        [release]: {
          scope: 'own',
          actorRef: 'author',
          view: 'draft-etag',
          dependency: 'strong-etag',
        },
      },
    };
    expect(discrepancies(xiqiao, [...missing, extra])).toContain(
      `Strong ETag read must target the patched resource: ${release}`,
    );
  });

  it('does not give a reader access to an author’s draft as a side effect of public introductory reading', () => {
    const inventory = withSource(column, release, {
      scope: 'own',
      actorRef: 'reader',
      view: 'draft-etag',
      dependency: 'strong-etag',
    });
    expect(discrepancies(xiqiao, inventory)).toContain(
      `Invalid strong ETag authority for ${release}`,
    );
  });

  it('rejects both allowing and denying the same actor on the same operation and condition', () => {
    const inventory = withSource(grant, grantStep, {
      scope: 'actor',
      actorRef: 'reader',
      deniedActorRefs: ['reader'],
    });
    expect(discrepancies(xiqiao, inventory)).toContain(
      `Conflicting permission on ${grant} (act): reader`,
    );
  });

  it('retains the explicit reader denial for granting rights and does not widen own-order reads', () => {
    const allowGrant = withSource(grant, grantStep, {
      scope: 'actor',
      actorRef: 'platform',
    });
    expect(discrepancies(xiqiao, allowGrant)).toContain(
      `Wrong denied actors for ${grantStep}: ${grant}`,
    );
    const widerOrders = withSource(order, orderStep, {
      scope: 'actor',
      actorRef: 'reader',
    });
    expect(discrepancies(xiqiao, widerOrders)).toContain(
      `Permission mismatch for ${orderStep}: ${order}`,
    );
  });

  it('requires the actual grant for full text, not a trial or the fulfillment receipt', () => {
    const trialOnly = withSource(article, full, {
      scope: 'authorized',
      actorRef: 'reader',
      view: 'trial-article',
    });
    expect(discrepancies(xiqiao, trialOnly)).toContain(
      `Missing entitlement for ${full}: ${article}`,
    );
    const receipt = withSource(article, full, {
      scope: 'authorized',
      actorRef: 'reader',
      view: 'full-text',
      entitlementFrom: 'subscribe-and-read/confirm#receipt',
    });
    expect(discrepancies(xiqiao, receipt)).toContain(
      `Wrong entitlement for ${full}: ${article}`,
    );
  });
});
