import {
  deliveryOccurrenceExample as contractExample,
  type DeliveryStoryCall as ContractCall,
} from '@evidence/acceptance-compiler';
import type { DeliveryReviewRoute } from '@evidence/desktop-contracts/delivery';
import {
  formatBusinessQuantity,
  receiptCalculation,
  receiptFieldValue,
} from '@evidence/model-core';
import type { DomainModelDocument } from '@evidence/schema';
import { Button } from '@evidence/desktop-ui-kit';
import {
  conceptFocusKey,
  isModeledContractField,
} from '../../model/conceptNavigation';

export function StoryGapCallFields({
  call,
  route,
  document,
  compact,
  onViewConcept,
  hasAttribute,
}: {
  call: ContractCall;
  route: DeliveryReviewRoute;
  document: DomainModelDocument | undefined;
  compact: boolean;
  onViewConcept?: (focusKey: string, attribute: string) => void;
  hasAttribute?: (name: string) => boolean;
}) {
  const { step } = call;
  const example = contractExample(route, call.flow.storyId, step.ref);
  if (!example || example.expectedStatus >= 400) return null;

  const values = { ...example.value, ...example.requestBody };
  const fields =
    route.method === 'GET'
      ? (route.responseFields ?? route.outputFields)
      : compact
        ? [...route.derived, ...route.fields, ...route.serviceValues]
        : [...route.fields, ...route.serviceValues, ...route.derived];
  const facts = fields
    .flatMap((field) => {
      const value = values[field.name];
      if (value === undefined) return [];
      const { valueType } = field;
      const formatted =
        valueType === 'int' || valueType === 'uint' || valueType === 'money'
          ? formatBusinessQuantity({ ...field, valueType }, value, 'symbol')
          : undefined;
      const rule = field.ruleRef
        ? document?.rules.find(({ id }) => id === field.ruleRef)
        : undefined;
      return [
        {
          name: field.name,
          label: field.label,
          reason: field.reason,
          rawValue: value,
          ...receiptFieldValue(
            field,
            value,
            formatted ??
              (typeof value === 'string' ? value : JSON.stringify(value)),
          ),
          rule,
        },
      ];
    })
    .slice(0, compact ? 3 : undefined);
  if (!facts.length) return null;

  if (!compact) {
    const result = facts.find(({ reason }) => reason === 'derived');
    const calculation =
      result &&
      receiptCalculation(
        result.rule,
        route.entityRef,
        result,
        facts.filter(({ reason }) => reason === 'caller'),
      );
    return (
      <>
        {calculation && (
          <p className="py-2 text-[13px] font-semibold tabular-nums">
            {calculation}
          </p>
        )}
        <dl aria-label="调用字段" className="divide-y divide-border">
          {facts.map((field) => (
            <div
              key={field.name}
              className="grid grid-cols-2 items-center gap-2 py-3 @min-[44rem]/delivery-main:grid-cols-[2fr_3fr]"
            >
              <dt className="font-medium">
                {field.label}
                <code className="block text-[11px] text-muted-foreground">
                  {field.name}
                </code>
                {onViewConcept &&
                  hasAttribute?.(field.name) &&
                  isModeledContractField(route, field.name) && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={`调用字段词典：${field.name}`}
                      data-concept-focus={conceptFocusKey(
                        'call',
                        route.entityRef,
                        field.name,
                      )}
                      onClick={() =>
                        onViewConcept(
                          conceptFocusKey('call', route.entityRef, field.name),
                          field.name,
                        )
                      }
                    >
                      词典
                    </Button>
                  )}
              </dt>
              <dd className="grid items-center gap-2 text-right tabular-nums @min-[44rem]/delivery-main:grid-cols-2">
                <span className="text-muted-foreground @min-[44rem]/delivery-main:text-left">
                  {field.reason === 'derived'
                    ? '规则计算'
                    : route.method === 'GET'
                      ? '响应字段'
                      : field.reason === 'caller'
                        ? '请求传入'
                        : '服务返回'}
                </span>
                <span className="font-medium">{field.value}</span>
              </dd>
            </div>
          ))}
        </dl>
      </>
    );
  }
  return (
    <dl
      aria-label="调用字段"
      className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5"
    >
      {facts.map(({ name, label, value, rule }) => (
        <div key={name} className="contents">
          <dt className="font-medium">{label}</dt>
          <dd className="flex flex-wrap justify-between gap-x-2 wrap-anywhere">
            <span className="tabular-nums">{value}</span>
            {rule && (
              <span className="ms-2 text-muted-foreground">{rule.label}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
