import { JsonPatchSchema, type JsonPatchOperation } from './jsonPatchSchema.js';
import { assertStorySnapshot } from './storySnapshot.js';
import { enablePatches, produce, type Draft, type Patch } from 'immer';
import jsonPatch from 'fast-json-patch';
import {
  escapeJsonPointerSegment,
  unescapeJsonPointerSegment,
  type DomainModelDocument,
} from '@evidence/schema';
enablePatches();

export const toJsonPatches = (
  patches: readonly Patch[],
): JsonPatchOperation[] =>
  JsonPatchSchema.parse(
    patches.map((patch) => ({
      ...patch,
      path:
        patch.path.length === 0
          ? ''
          : `/${patch.path.map((part) => escapeJsonPointerSegment(String(part))).join('/')}`,
    })),
  );

const assertLocation = (
  root: unknown,
  pointer: string,
  adding = false,
): void => {
  if (pointer === '') return;
  const parts = pointer.slice(1).split('/').map(unescapeJsonPointerSegment);
  let node = root;
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    if (node === null || typeof node !== 'object')
      throw new Error(`Patch path '${pointer}' does not exist.`);
    if (Array.isArray(node)) {
      if (last && adding && part === '-') return;
      const offset = Number(part);
      if (
        !/^(0|[1-9][0-9]*)$/.test(part) ||
        !Number.isSafeInteger(offset) ||
        offset >= node.length + Number(last && adding)
      ) {
        throw new Error(
          `Patch path '${pointer}' has an invalid or out-of-bounds array index.`,
        );
      }
    }
    if (last && adding) return;
    if (!Object.hasOwn(node, part))
      throw new Error(`Patch path '${pointer}' does not exist.`);
    node = (node as Record<string, unknown>)[part];
  }
};

const applyJsonPatchMutator = (
  draft: Draft<DomainModelDocument>,
  patches: readonly JsonPatchOperation[],
): void => {
  const operations = structuredClone(JsonPatchSchema.parse(patches));
  if (operations.length === 0) return;
  let next: DomainModelDocument = draft;
  for (const operation of operations) {
    if (operation.op === 'move' || operation.op === 'copy')
      assertLocation(next, operation.from);
    if (operation.op === 'move') {
      if (operation.path.startsWith(`${operation.from}/`))
        throw new Error('Cannot move a value into its own descendant.');
      if (operation.path === operation.from) continue;
      const removed = jsonPatch.applyOperation(
        next,
        { op: 'remove', path: operation.from },
        true,
      );
      next = removed.newDocument;
      assertLocation(next, operation.path, true);
      next = jsonPatch.applyOperation(
        next,
        { op: 'add', path: operation.path, value: removed.removed },
        true,
      ).newDocument;
    } else {
      assertLocation(
        next,
        operation.path,
        operation.op === 'add' || operation.op === 'copy',
      );
      next = jsonPatch.applyOperation(next, operation, true).newDocument;
    }
  }
  assertStorySnapshot(next, 'patch');
  if (next !== draft) {
    for (const key of Object.keys(draft) as (keyof DomainModelDocument)[]) {
      if (!(key in next)) delete draft[key];
    }
    Object.assign(draft, next);
  }
};

export const applyModelPatches = (
  document: DomainModelDocument,
  patches: readonly JsonPatchOperation[],
): DomainModelDocument =>
  produce(document, (draft) => {
    applyJsonPatchMutator(draft, patches);
  });
