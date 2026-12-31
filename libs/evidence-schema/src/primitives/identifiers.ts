import { z } from 'zod';

export const slugifyIdentifier = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const DOMAIN_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export const ATTRIBUTE_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export const CEL_VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const ENTITY_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const EntityIdSchema = z.string().length(36).regex(ENTITY_ID_PATTERN);

export const DomainIdSchema = z.string().regex(DOMAIN_ID_PATTERN);
export const AttributeNameSchema = z.string().regex(ATTRIBUTE_NAME_PATTERN);
export const CelVariableNameSchema = z.string().regex(CEL_VARIABLE_PATTERN);

export function isDomainId(value: unknown): value is string {
  return DomainIdSchema.safeParse(value).success;
}

export function isAttributeName(value: unknown): value is string {
  return AttributeNameSchema.safeParse(value).success;
}

export function isCelVariableName(value: unknown): value is string {
  return CelVariableNameSchema.safeParse(value).success;
}
