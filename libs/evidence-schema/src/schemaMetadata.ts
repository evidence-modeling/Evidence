import { z } from 'zod';
import { DomainModelManifestSchema } from './model/document.js';
import { AttributeASTSchema } from './model/attribute.js';
import {
  ContextEntitySchema,
  EvidenceEntitySchema,
  NamedEntitySchema,
  ParticipantEntitySchema,
  RoleEntitySchema,
} from './model/entity.js';
import {
  EVIDENCE_TIME_ATTRIBUTES,
  TimeRoleSchema,
} from './model/evidenceTime.js';
import { RelationshipASTSchema } from './model/relationship.js';
import {
  REJECTION_ASSERTION_PATHS,
  RULE_TRIGGER_EVENTS_BY_KIND,
  RuleASTSchema,
  RuleExpectationSchema,
} from './model/rule.js';
import { JsonObjectSchema } from './json/json.js';
import { CompositionPrerequisiteBindingSchema } from './story/composition.js';
import { StoryFixtureASTSchema } from './story/context.js';
import { NarrativeStepSchema } from './story/narration.js';
import { storyEvidenceFields, storyStepOptions } from './story/operation.js';
import { StorySchema } from './story/story.js';

type Schema = z.core.JSONSchema.JSONSchema;
const has = (...required: string[]): Schema => ({ required });
const is = (value: NonNullable<Schema['const']>): Schema => ({ const: value });
const fields = (properties: NonNullable<Schema['properties']>): Schema => ({
  properties,
});
const forbids = (...keys: string[]): Schema =>
  fields(Object.fromEntries(keys.map((key) => [key, false])));
const attributeItems = (items: Schema): Schema =>
  fields({ attributes: { items } });
const timeRole = (role: string): Schema => ({
  ...has('timeRole'),
  ...fields({ timeRole: is(role) }),
});
const noTimeRole = forbids('timeRole');
const whenKind = (kind: string, then: Schema): Schema => ({
  if: fields({ kind: is(kind) }),
  then,
});

export const contractMetadata = () => {
  const metadata = z.registry<Schema>();
  metadata.add(JsonObjectSchema, { type: 'object' });
  metadata.add(DomainModelManifestSchema.shape.entryContextRefs, {
    uniqueItems: true,
  });
  metadata.add(NamedEntitySchema.shape.name, {
    ...NamedEntitySchema.shape.name.meta(),
    pattern: '\\S',
  });
  metadata.add(NamedEntitySchema.shape.label, {
    ...NamedEntitySchema.shape.label.meta(),
    pattern: '\\S',
  });
  metadata.add(EvidenceEntitySchema.shape.aliases, { uniqueItems: true });
  metadata.add(ContextEntitySchema.shape.rootRefs, { uniqueItems: true });
  metadata.add(EvidenceEntitySchema.shape.callbackRoleRefs, {
    uniqueItems: true,
  });
  metadata.add(EvidenceEntitySchema.shape.roleRefs, {
    uniqueItems: true,
    maxItems: 2,
    description: 'Contextual Party Roles named by the Contract.',
  });
  metadata.add(EvidenceEntitySchema.shape.attributes, {
    uniqueItems: true,
    allOf: TimeRoleSchema.options.map((role) => ({
      contains: timeRole(role),
      minContains: 0,
      maxContains: 1,
    })),
  });
  metadata.add(AttributeASTSchema, {
    not: has('derivedByRuleRef', 'source'),
    if: has('timeRole'),
    then: {
      ...has('valueType', 'required', 'keyData'),
      ...fields({
        valueType: is('timestamp'),
        required: is(true),
        keyData: is(true),
      }),
    },
  });
  metadata.add(EvidenceEntitySchema, {
    allOf: [
      {
        ...whenKind('contract', {
          ...has('roleRefs'),
          ...fields({ roleRefs: { minItems: 2 } }),
        }),
        else: has('responsibleRoleRef'),
      },
      ...Object.entries(EVIDENCE_TIME_ATTRIBUTES).map(([kind, names]) =>
        whenKind(kind, {
          ...has('attributes'),
          allOf: [
            attributeItems(
              Object.entries(names).reduceRight<Schema>(
                (otherwise, [role, name]) => ({
                  if: fields({ name: is(name) }),
                  then: timeRole(role),
                  else: otherwise,
                }),
                noTimeRole,
              ),
            ),
            ...Object.entries(names).map(([role, name]) =>
              fields({
                attributes: {
                  contains: {
                    ...has(
                      'name',
                      'timeRole',
                      'required',
                      'keyData',
                      'valueType',
                    ),
                    ...fields({
                      name: is(name),
                      timeRole: is(role),
                      required: is(true),
                      keyData: is(true),
                      valueType: is('timestamp'),
                    }),
                  },
                },
              }),
            ),
          ],
        }),
      ),
      {
        if: { anyOf: [has('entryPlacement'), has('subjectMatter')] },
        then: fields({ kind: { enum: ['rfp', 'proposal'] } }),
      },
      {
        if: { anyOf: [has('asyncAcceptance'), has('fulfillmentAction')] },
        then: fields({ kind: is('fulfillment_request') }),
      },
      {
        if: { anyOf: [has('callbackRoleRefs'), has('delivery')] },
        then: fields({ kind: is('fulfillment_confirmation') }),
      },
    ],
  });
  metadata.add(RoleEntitySchema, {
    allOf: [
      {
        if: has('capabilities'),
        then: fields({ kind: { enum: ['domain', 'third_party'] } }),
      },
      attributeItems(noTimeRole),
    ],
  });
  metadata.add(ContextEntitySchema, {
    allOf: [
      attributeItems(noTimeRole),
      whenKind('contract', {
        ...has('rootRefs'),
        ...fields({ rootRefs: { minItems: 1, maxItems: 1 } }),
      }),
      whenKind('domain', {
        ...has('rootRefs'),
        ...fields({ rootRefs: { minItems: 1 } }),
      }),
    ],
  });
  metadata.add(ParticipantEntitySchema, {
    allOf: [attributeItems(noTimeRole)],
  });
  metadata.add(RelationshipASTSchema, {
    allOf: [
      whenKind('signs', fields({ flowKind: is('primary') })),
      whenKind(
        'plays_role',
        fields({
          sourceCardinality: false,
          targetCardinality: false,
          flowKind: is('primary'),
        }),
      ),
      {
        if: has('representativeRefs'),
        then: fields({
          kind: is('plays_role'),
          representativeRefs: { uniqueItems: true },
        }),
      },
      {
        if: has('terminalRemedyKind'),
        then: {
          ...has('flowKind'),
          ...fields({
            kind: is('references'),
            flowKind: { enum: ['escalation', 'automatic_expiry'] },
          }),
        },
      },
      {
        if: {
          ...has('flowKind'),
          ...fields({ flowKind: is('automatic_expiry') }),
        },
        then: {
          ...has('terminalRemedyKind'),
          ...fields({ terminalRemedyKind: is('auto_expire') }),
        },
      },
    ],
  });
  metadata.add(RuleASTSchema, {
    allOf: [
      {
        if: has('declaredValue'),
        then: fields({ bindings: { maxProperties: 0 } }),
      },
      {
        if: has('counterexamples'),
        then: fields({
          counterexamples: {
            items: fields({ expect: forbids(...REJECTION_ASSERTION_PATHS) }),
          },
        }),
      },
      ...Object.entries(RULE_TRIGGER_EVENTS_BY_KIND).map(([kind, events]) =>
        whenKind(
          kind,
          fields({ trigger: fields({ event: { enum: events } }) }),
        ),
      ),
      {
        if: {
          anyOf: [
            fields({ kind: is('completion') }),
            fields({
              kind: is('breach'),
              trigger: fields({ event: is('on_write') }),
            }),
          ],
        },
        then: fields({ trigger: has('requestRef') }),
        else: fields({ trigger: forbids('requestRef') }),
      },
    ],
  });
  metadata.add(CompositionPrerequisiteBindingSchema, {
    anyOf: [has('providerStoryId'), has('stepId'), has('instanceOverrides')],
  });
  metadata.add(RuleExpectationSchema, {
    patternProperties: { '^\\$': {} },
    additionalProperties: false,
  });
  metadata.add(StorySchema.shape.scenes.element.shape.steps, {
    description:
      '按讲述顺序排列本幕的叙述、引用和操作。每一步可用 group 分组、用 annotation 补充注释。',
  });
  metadata.add(NarrativeStepSchema.shape.activity, {
    description:
      '结构化活动。仅当 text 仍是按活动拼出的原句时，换角才会更新人名。',
  });
  metadata.add(StorySchema.shape.tags, { uniqueItems: true });
  metadata.add(StorySchema.shape.assumptionRefs, {
    uniqueItems: true,
  });
  metadata.add(StoryFixtureASTSchema.shape.dependsOn, { uniqueItems: true });
  metadata.add(storyEvidenceFields.basedOn, { uniqueItems: true });
  metadata.add(storyStepOptions.deniedActorRefs, {
    uniqueItems: true,
  });
  metadata.add(StorySchema, {
    if: { ...has('kind'), ...fields({ kind: is('breach_branch') }) },
    then: has('forkedFrom'),
    else: forbids('forkedFrom'),
  });
  return metadata;
};
