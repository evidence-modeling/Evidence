import { expect, it } from 'vitest';
import { buildDelivery } from '@evidence/api';
import { projectAcceptanceTests } from '@evidence/acceptance-compiler';
import { compileSource } from '@evidence/compiler';
import { deriveContextMapGraph, createDomainGraph } from '@evidence/model-core';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';

const scope = { contexts: 'all', createContexts: true } as const;
const contracts = `const domain = Context("Catalog",{kind:"domain"})
const business = Party("Merchant",{domain:domain})
const customer = Party("Customer",{domain:domain})
const product = Product("Subscription",{domain:domain})
const main = Context("Subscription contract",{kind:"contract"})
const seller = Role(main,"Seller",{kind:"party"})
const buyer = Role(main,"Buyer",{kind:"party"})
Assign(business,seller)
Assign(customer,buyer)
const sale = Contract(main,"Subscription agreement",{buyer:buyer,seller:seller,subject:product,id:Id()})
const gateway = Role(main,"Payment gateway",{kind:"third_party",capabilities:{verifyPayment:{inputs:{asOf:Timestamp()},outputs:{receiptNumber:Text(),rawNote:{type:Text(),required:false}}}}})
const calculator = Role(main,"Credit calculator",{kind:"domain",capabilities:{calculate:{label:"Calculate credits",description:"Credits granted to this subscription",outputs:{creditTotal:Integer()}}}})`;
const lookup = `const main = FindContext("Subscription contract")
const sale = FindEvidence(main,"Subscription agreement")
const seller = FindRole(main,"Seller")
const buyer = FindRole(main,"Buyer")
const gateway = FindRole(main,"Payment gateway")
const calculator = FindRole(main,"Credit calculator")`;
const request = `const invoice = Request(sale,"Invoice",{responsible:seller,debtor:buyer,id:Id()})`;

const compile = (session: ModelSession, program: string) => {
  const result = compileSource(program, {
    model: session.getDocument(),
    base: session.version(),
    scope,
  });
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  return JSON.parse(JSON.stringify(result.plan)) as typeof result.plan;
};
const prepare = (session: ModelSession, program: string) => {
  const prepared = session.preparePlan(compile(session, program), scope);
  if (prepared.status !== 'prepared') throw Error(JSON.stringify(prepared));
  return prepared.document;
};
const empty = () => createModelSession({ document: createEmptyDomainModel() });
const entity = (model: DomainModelDocument, label: string) => {
  const found = model.entities.find((item) => item.label === label);
  if (!found) throw Error(`Missing ${label}`);
  return found;
};

it('uses declared capability outputs and an explicit callback on the confirmation route and its acceptance step', () => {
  const baseline = prepare(empty(), contracts);
  const session = createModelSession({ document: baseline });
  const model = prepare(
    session,
    `${lookup}
${request}
const receipt = Confirmation(invoice,"Receipt",{responsible:buyer,callbacks:[gateway],id:Id(),receipt:CapabilityOutput(gateway,"verifyPayment","receiptNumber")})
DeclareFields(receipt,{credits:CapabilityOutput(calculator,"calculate","credit_total")})
Reference(receipt,calculator)
const story = Story("Successful subscription",{context:main, provenance:"simulation"})
const signed = Create(story,sale,{id:"signed",actor:buyer,target:seller,activity:"Sign",asOf:"2026-01-01T00:00:00Z",values:{id:"agreement-1"}})
const billed = Create(story,invoice,{id:"billed",actor:seller,target:buyer,activity:"Request payment",asOf:"2026-01-01T00:01:00Z",basedOn:[signed],values:{id:"request-1",expiredAt:"2026-01-02T00:00:00Z"}})
Create(story,receipt,{id:"confirmed",actor:gateway,target:buyer,activity:"Record callback",asOf:"2026-01-01T00:02:00Z",basedOn:[billed],values:{id:"receipt-1",receipt:"payment-notification",credits:42}})`,
  );
  const gateway = entity(model, 'Payment gateway');
  const calculator = entity(model, 'Credit calculator');
  const buyer = entity(model, 'Buyer');
  const receipt = entity(model, 'Receipt');
  expect(receipt).toMatchObject({
    responsibleRoleRef: buyer.id,
    callbackRoleRefs: [gateway.id],
    attributes: expect.arrayContaining([
      expect.objectContaining({
        name: 'receipt',
        source: {
          kind: 'capability-output',
          roleRef: gateway.id,
          operation: 'verify_payment',
          output: 'receipt_number',
        },
      }),
      expect.objectContaining({
        name: 'credits',
        source: {
          kind: 'capability-output',
          roleRef: calculator.id,
          operation: 'calculate',
          output: 'credit_total',
        },
      }),
    ]),
  });
  const delivery = buildDelivery(model, undefined, () => false);
  const confirmation = delivery.routes.find(
    ({ purpose, entityRef }) =>
      purpose === 'confirm' && entityRef === receipt.id,
  );
  // The buyer remains responsible, but only the gateway performs this write.
  expect(confirmation).toMatchObject({
    allowedPartyRoleRefs: [],
    allowedCallbackRoleRefs: [gateway.id],
    operationUses: [
      expect.objectContaining({
        actorRef: gateway.id,
        system: 'fulfillment',
        operation: 'create',
        stepId: 'confirmed',
      }),
    ],
    capabilities: expect.arrayContaining([
      expect.objectContaining({
        roleRef: gateway.id,
        roleKind: 'third_party',
        operation: 'verify_payment',
        bindings: [
          { attribute: 'receipt', output: 'receipt_number', required: true },
        ],
      }),
      expect.objectContaining({
        roleRef: calculator.id,
        roleKind: 'domain',
        operation: 'calculate',
        bindings: [
          { attribute: 'credits', output: 'credit_total', required: true },
        ],
      }),
    ]),
  });
  expect(
    confirmation?.fields.filter(
      ({ name }) => name === 'receipt' || name === 'credits',
    ),
  ).toEqual([]);
  expect(confirmation?.serviceValues.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['receipt', 'credits']),
  );
  expect(
    delivery.routes.filter((route) =>
      route.allowedCallbackRoleRefs?.includes(gateway.id),
    ),
  ).toEqual([confirmation]);
  expect(
    delivery.routes.filter(
      ({ entityRef }) =>
        entityRef === gateway.id || entityRef === calculator.id,
    ),
  ).toEqual([]);
  const [story] = model.stories;
  const acceptance = projectAcceptanceTests(
    model,
    delivery.routes,
    story.id,
    delivery.openapi,
    { delivery },
  );
  expect(acceptance.partialStories).toEqual([]);
  const final = acceptance.flows
    .find(({ id }) => id === story.id)
    ?.steps.at(-1);
  expect(final).toMatchObject({
    status: 201,
    actingRoleRef: gateway.id,
    capabilityResults: {
      [`${gateway.key}.verify_payment`]: {
        ok: true,
        outputs: { receipt_number: 'payment-notification' },
      },
      [`${calculator.key}.calculate`]: {
        ok: true,
        outputs: { credit_total: 42 },
      },
    },
  });
});

it('reuses one Party across contracts and inverts a real cross-contract confirmation through an existing socket', () => {
  const approved = prepare(
    empty(),
    `${contracts}
${request}
const receipt = Confirmation(invoice,"Receipt",{responsible:buyer,callbacks:[gateway],receipt:CapabilityOutput(gateway,"verifyPayment","receiptNumber")})
DeclareFields(receipt,{credits:CapabilityOutput(calculator,"calculate","credit_total")})
Reference(receipt,calculator)
const partner = Context("Settlement contract",{kind:"contract"})
const processor = Role(partner,"Processor",{kind:"party"})
const account = Role(partner,"Account holder",{kind:"party"})
Assign(business,processor)
Assign(customer,account)
const agreement = Contract(partner,"Settlement agreement",{buyer:account,seller:processor,subject:product})
const instruction = Request(agreement,"Settlement instruction",{responsible:processor,debtor:account})
const proof = Confirmation(instruction,"Settlement proof",{responsible:account})
const boundary = Role(main,"Settlement context slot",{kind:"context"})
const socket = Role(main,"Settlement proof slot",{kind:"evidence"})
Assign(partner,boundary)
Assign(boundary,socket)
Reference(receipt,boundary)
Reference(receipt,proof)`,
  );
  const model = prepare(
    createModelSession({ document: approved }),
    `const main = FindContext("Subscription contract")
const receipt = FindEvidence(main,"Receipt")
const proof = FindEvidence(FindContext("Settlement contract"),"Settlement proof")
const socket = FindRole(main,"Settlement proof slot")
InvertDependency(receipt,proof,{mode:"reuse",role:socket})`,
  );
  const id = (label: string) => entity(model, label).id;
  const links = model.relationships.map(({ kind, sourceRef, targetRef }) => [
    kind,
    sourceRef,
    targetRef,
  ]);
  const edge = (kind: string, from: string, to: string) => [
    kind,
    id(from),
    id(to),
  ];
  expect(links).toEqual(
    expect.arrayContaining([
      edge('plays_role', 'Merchant', 'Seller'),
      edge('plays_role', 'Merchant', 'Processor'),
      edge('plays_role', 'Settlement contract', 'Settlement context slot'),
      edge('plays_role', 'Settlement context slot', 'Settlement proof slot'),
      edge('plays_role', 'Settlement proof', 'Settlement proof slot'),
      edge('references', 'Receipt', 'Settlement context slot'),
      edge('references', 'Receipt', 'Settlement proof slot'),
    ]),
  );
  expect(links).not.toContainEqual(
    edge('references', 'Receipt', 'Settlement proof'),
  );
  expect(entity(model, 'Receipt')).toMatchObject({
    callbackRoleRefs: [id('Payment gateway')],
    attributes: expect.arrayContaining([
      expect.objectContaining({
        name: 'receipt',
        source: expect.objectContaining({
          kind: 'capability-output',
          roleRef: id('Payment gateway'),
        }),
      }),
      expect.objectContaining({
        name: 'credits',
        source: expect.objectContaining({
          kind: 'capability-output',
          roleRef: id('Credit calculator'),
        }),
      }),
    ]),
  });
  const map = deriveContextMapGraph(createDomainGraph(model));
  expect(
    map.clusters.find(({ id: ref }) => ref === id('Subscription contract'))
      ?.sockets,
  ).toContainEqual({
    id: id('Settlement proof slot'),
    label: 'Settlement proof slot',
    providerRefs: [id('Settlement proof')],
    placeholderContextRoleRefs: [id('Settlement context slot')],
  });
});

it('rejects unlinked outputs during preparation without publishing or modifying the existing role', () => {
  const baseline = prepare(empty(), contracts);
  const session = createModelSession({ document: baseline });
  const plan = compile(
    session,
    `${lookup}
${request}
Confirmation(invoice,"Unlinked",{responsible:buyer,credits:CapabilityOutput(calculator,"calculate","creditTotal")})`,
  );
  expect(session.preparePlan(plan, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      {
        code: 'attribute.capabilitySource.unlinked',
        origin: expect.objectContaining({ kind: 'eml', line: 8 }),
        message: expect.any(String),
      },
    ]),
  });
  expect(session.getDocument()).toBe(baseline);
  expect(session.canUndo()).toBe(false);
});

it('binds capability sources under the executing scope, including when a plan was compiled for a wider scope', () => {
  const baseline = prepare(
    empty(),
    `${contracts}
const partner = Context("Partner",{kind:"pre_contract"})
Role(partner,"Foreign calculator",{kind:"domain",capabilities:{calculate:{outputs:{amount:Integer()}}}})`,
  );
  const session = createModelSession({ document: baseline });
  const plan = compile(
    session,
    `${lookup}
const foreign = FindRole(FindContext("Partner"),"Foreign calculator")
DeclareFields(sale,{amount:CapabilityOutput(foreign,"calculate","amount")})`,
  );
  expect(
    session.preparePlan(plan, {
      contexts: [entity(baseline, 'Subscription contract').id],
      createContexts: false,
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [
      { code: 'transaction.invalidSource', origin: { kind: 'eml', line: 8 } },
    ],
  });
});
