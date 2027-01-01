import { z } from 'zod';

export const contractDigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export function createContractSourceSchema(name = z.string().min(1)) {
  const sourceFields = {
    modelId: name,
    modelDigest: contractDigestSchema,
    policyDigest: contractDigestSchema,
  };
  return z.discriminatedUnion('kind', [
    z.strictObject({ ...sourceFields, kind: z.literal('workspace') }),
    z.strictObject({
      ...sourceFields,
      kind: z.literal('live'),
      generation: name,
      revision: z.int().nonnegative(),
    }),
    z.strictObject({
      ...sourceFields,
      kind: z.literal('published'),
      artifactDigest: contractDigestSchema,
    }),
  ]);
}

export const contractSourceSchema = createContractSourceSchema();

export type ContractSource = z.infer<typeof contractSourceSchema>;

type SnapshotOf<T> = T extends ContractSource
  ? Omit<T, 'modelId' | 'modelDigest' | 'policyDigest'>
  : never;
export type ContractSnapshot = SnapshotOf<ContractSource>;
