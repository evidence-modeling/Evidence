import { validate } from '@scalar/openapi-parser';
import { isRecord } from '@evidence/schema';
import {
  assertLocalOpenApiDocument,
  resolveOpenApiPathItem,
} from './contractDocument.js';

export async function assertOpenApiContract(contract: unknown): Promise<void> {
  assertLocalOpenApiDocument(contract);
  const result = await validate(structuredClone(contract));
  if (!result.valid)
    throw new Error(`OPENAPI_INVALID: ${JSON.stringify(result.errors)}`);

  let paths = isRecord(contract.paths) ? contract.paths : {};
  const referenced = Object.entries(paths).filter(
    ([, item]) => isRecord(item) && Object.hasOwn(item, '$ref'),
  );
  if (referenced.length) {
    const expanded = { ...paths };
    for (const [path, item] of referenced)
      expanded[path] = resolveOpenApiPathItem(contract, item);
    const checked = await validate(
      structuredClone({ ...contract, paths: expanded }),
    );
    if (!checked.valid)
      throw new Error(`OPENAPI_INVALID: ${JSON.stringify(checked.errors)}`);
    paths = expanded;
  }
  for (const [path, item] of Object.entries(paths)) {
    if (
      isRecord(item) &&
      isRecord(item.get) &&
      Object.hasOwn(item.get, 'requestBody')
    )
      throw new Error(`OPENAPI_INVALID: GET request body: ${path}`);
  }
}
