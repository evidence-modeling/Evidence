import { parseTemplate } from 'url-template';

const pathSegment = parseTemplate('{value}');

export function expandPath(
  template: string,
  variables: Pick<ReadonlyMap<string, unknown>, 'get'>,
): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    const value = variables.get(name);
    if (
      (typeof value !== 'string' && typeof value !== 'number') ||
      !String(value) ||
      value === '.' ||
      value === '..'
    )
      throw new Error(`Missing or invalid URI variable '${name}'`);
    return pathSegment.expand({ value });
  });
}

export function domainSeedResourceId(
  ref: string,
  values: Record<string, unknown>,
): string {
  const id = values.id;
  return typeof id === 'number' || typeof id === 'string' ? String(id) : ref;
}
