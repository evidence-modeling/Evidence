import { createEmptyDomainModel } from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import {
  checkRepresentation,
  DomainModelDocumentSchema,
  strictValidateDomainModel,
} from '../index.js';
import { fixtureEntity, fixtureRelationship } from '../testing/modelFixture.js';

const ids = Array.from(
  { length: 12 },
  (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
);
const business = ids[0]!;
const agency = ids[1]!;
const commission = ids[2]!;
const otherContext = ids[3]!;
const principal = ids[4]!;
const otherPrincipal = ids[5]!;
const editor = ids[6]!;
const otherEditor = ids[7]!;
const thing = ids[8]!;
const role = ids[9]!;
const otherRole = ids[10]!;
const unknown = ids[11]!;

const request = {
  representativeRef: editor,
  principalRef: principal,
  roleRef: role,
};

function model() {
  const document = createEmptyDomainModel({ entryContextRefs: [commission] });
  document.entities.push(
    fixtureEntity({
      category: 'context',
      kind: 'domain',
      id: business,
      key: 'business',
      name: 'Business',
      label: '课程业务',
      rootRefs: [principal, otherPrincipal, thing],
    }),
    fixtureEntity({
      category: 'context',
      kind: 'domain',
      id: agency,
      key: 'agency',
      name: 'Agency',
      label: '编辑部',
      rootRefs: [editor, otherEditor],
    }),
    ...[commission, otherContext].map((id, index) =>
      fixtureEntity({
        category: 'context',
        kind: 'pre_contract',
        id,
        key: `commission.${index}`,
        name: 'Commissioning',
        label: '约稿',
      }),
    ),
    ...[principal, otherPrincipal, editor, otherEditor].map((id, index) =>
      fixtureEntity({
        category: 'participant',
        kind: 'party',
        id,
        key: `party.${index}`,
        name: index < 2 ? 'Platform' : 'Lin',
        label: index < 2 ? '平台' : '小林',
        contextRef: index < 2 ? business : agency,
      }),
    ),
    fixtureEntity({
      category: 'participant',
      kind: 'thing',
      id: thing,
      key: 'course',
      name: 'Course',
      label: '课程',
      contextRef: business,
    }),
    ...[role, otherRole].map((id, index) =>
      fixtureEntity({
        category: 'role',
        kind: 'party',
        id,
        key: `role.${index}`,
        name: 'Commissioner',
        label: '约稿方',
        contextRef: index === 0 ? commission : otherContext,
      }),
    ),
  );
  const assignment = fixtureRelationship({
    kind: 'plays_role',
    id: 'assignment.commission',
    sourceRef: principal,
    targetRef: role,
    label: '分工',
  });
  document.relationships.push(
    assignment,
    {
      ...assignment,
      id: 'assignment.other-principal',
      sourceRef: otherPrincipal,
    },
    { ...assignment, id: 'assignment.other-role', targetRef: otherRole },
    { ...assignment, id: 'assignment.direct-player', sourceRef: otherEditor },
  );
  return { document, assignment };
}

const reopen = (document: unknown) =>
  DomainModelDocumentSchema.parse(JSON.parse(JSON.stringify(document)));

describe('role-scoped representation', () => {
  it('reopens a delegation without changing the role player or inferring any other grant', () => {
    const { document, assignment } = model();
    assignment.representativeRefs = [editor];
    const reopened = reopen(document);

    expect(reopened.relationships[0]).toMatchObject({
      id: assignment.id,
      sourceRef: principal,
      targetRef: role,
      representativeRefs: [editor],
    });
    expect(checkRepresentation(reopened, request)).toEqual({
      authorized: true,
      relationshipId: assignment.id,
    });
    for (const change of [
      { representativeRef: otherEditor },
      { principalRef: otherPrincipal },
      { roleRef: otherRole },
    ]) {
      expect(checkRepresentation(reopened, { ...request, ...change })).toEqual({
        authorized: false,
        reason: 'not_authorized',
      });
    }
    expect(
      checkRepresentation(reopened, {
        ...request,
        principalRef: otherPrincipal,
        roleRef: otherRole,
      }),
    ).toEqual({ authorized: false, reason: 'assignment_missing' });
    expect(
      checkRepresentation(reopened, { ...request, roleRef: thing }),
    ).toEqual({ authorized: false, reason: 'invalid_endpoints' });
    expect(
      checkRepresentation(reopened, {
        ...request,
        representativeRef: principal,
      }),
    ).toEqual({ authorized: false, reason: 'invalid_representative' });
  });

  it('denies omitted and empty representative lists after reopening', () => {
    const { document, assignment } = model();
    expect(checkRepresentation(reopen(document), request)).toEqual({
      authorized: false,
      reason: 'not_authorized',
    });
    assignment.representativeRefs = [];
    expect(checkRepresentation(reopen(document), request)).toEqual({
      authorized: false,
      reason: 'not_authorized',
    });
  });

  it.each([
    [[unknown], 'unresolved', '[0]'],
    [[thing], 'notParty', '[0]'],
    [[principal], 'self', '[0]'],
    [[editor, editor], 'duplicate', '[1]'],
  ] as const)('rejects invalid representatives: %s', (refs, code, suffix) => {
    const { document, assignment } = model();
    assignment.representativeRefs = [...refs];
    expect(strictValidateDomainModel(document)).toMatchObject({
      valid: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          code: `relationship.representativeRefs.${code}`,
          path: `relationships[0].representativeRefs${suffix}`,
          objectId: assignment.id,
        }),
      ]),
    });
  });

  it.each([{ sourceRef: thing }, { targetRef: otherContext }])(
    'rejects a representative list on an assignment without party endpoints',
    (endpoints) => {
      const { document, assignment } = model();
      Object.assign(assignment, endpoints, { representativeRefs: [editor] });
      expect(strictValidateDomainModel(document)).toMatchObject({
        valid: false,
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'relationship.representativeRefs.endpoints',
            path: 'relationships[0].representativeRefs',
            objectId: assignment.id,
          }),
        ]),
      });
    },
  );

  it('does not authorize from ambiguous assignments', () => {
    const { document, assignment } = model();
    assignment.representativeRefs = [editor];
    document.relationships.push({ ...assignment, id: 'assignment.duplicate' });
    expect(strictValidateDomainModel(document)).toMatchObject({
      valid: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          code: 'relationship.playsRole.duplicate',
          objectId: 'assignment.duplicate',
        }),
      ]),
    });
    expect(checkRepresentation(document, request)).toEqual({
      authorized: false,
      reason: 'assignment_ambiguous',
    });
  });
});
