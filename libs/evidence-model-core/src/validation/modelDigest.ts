import { digestCanonicalJson } from '@evidence/schema';

export const digestOf = (value: unknown): string =>
  `sha256:${digestCanonicalJson(value)}`;
