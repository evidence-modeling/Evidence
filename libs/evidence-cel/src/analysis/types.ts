import type { AttributeAST, ValueType } from '@evidence/schema';

export interface CelCandidate {
  alias: string;
  label: string;
  ref?: string;
  valueType?: ValueType;
  cardinality?: 'one' | 'many';
  attributes: readonly Pick<AttributeAST, 'name' | 'label' | 'valueType'>[];
}
