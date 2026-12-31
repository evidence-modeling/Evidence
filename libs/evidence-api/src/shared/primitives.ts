export const componentName = (identifier: string): string => {
  const name = identifier.replaceAll('.', '_').replace(/[^A-Za-z0-9._-]/g, '_');
  return Object.hasOwn(Object.prototype, name) ? `_${name}` : name;
};
