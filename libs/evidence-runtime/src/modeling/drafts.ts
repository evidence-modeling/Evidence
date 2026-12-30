import { createHash, randomUUID } from 'node:crypto';
import { parseProgram, type Expression } from '@evidence/language';
import {
  sameModelingBase,
  type ModelingBase,
  type ModelingDiagnostic,
  type ModelingExecuteResponse,
  type ModelingRequest,
} from '@evidence/protocol/modeling';

const IDLE_TTL_MS = 30 * 60 * 1000;
const MAX_PROGRAM_BYTES = 64 * 1024;
const MAX_EDITS = 16;

type ExecuteArgs = Extract<ModelingRequest, { name: 'execute' }>['arguments'];
type EditArgs = Extract<ExecuteArgs, { editId: string }>;
type Rejected = { ok: false; response: ModelingExecuteResponse };

export type Draft = {
  editId: string;
  editVersion: number;
  program: string;
  base: ModelingBase;
};

type Entry = {
  draft: Draft;
  intent: ExecuteArgs['intent'];
  evidenceVersion: string;
  expiresAt: number;
  supplement?: { turnId: string; text: string };
};

type Failure = {
  draftId: string;
  editVersion: number;
  base: ModelingBase;
  evidenceVersion: string;
  kind: 'invalid' | 'needs_facts';
  seen?: Map<string, number>[];
  repeated: boolean;
};

const denied = (args: ExecuteArgs, reason: string): Rejected => ({
  ok: false,
  response: {
    status: 'denied',
    operationId: args.operationId,
    committed: false,
    reason,
  },
});

const stale = (args: ExecuteArgs, reason: string): Rejected => ({
  ok: false,
  response: {
    status: 'stale',
    operationId: args.operationId,
    committed: false,
    base: args.base,
    reason,
  },
});

function withinLimit(program: string): boolean {
  return (
    program.length <= MAX_PROGRAM_BYTES &&
    Buffer.byteLength(program, 'utf8') <= MAX_PROGRAM_BYTES
  );
}

function patchInvalid(
  args: EditArgs,
  draft: Draft,
  code: string,
  message: string,
  path: (string | number)[],
  matches?: number,
): Rejected {
  return {
    ok: false,
    response: {
      status: 'invalid',
      operationId: args.operationId,
      committed: false,
      editId: draft.editId,
      editVersion: draft.editVersion,
      diagnostics: [
        {
          code,
          line: 1,
          column: 1,
          message,
          path,
          ...(matches === undefined ? {} : { matches }),
        },
      ],
    },
  };
}

function patched(args: EditArgs, draft: Draft): string | Rejected {
  if (args.edits.length < 1 || args.edits.length > MAX_EDITS) {
    return patchInvalid(
      args,
      draft,
      'patch.count',
      '每次修补须提供 1–16 项替换。',
      ['edits'],
    );
  }
  let program = draft.program;
  for (const [index, { find, replace }] of args.edits.entries()) {
    const path = ['edits', index];
    if (!find) {
      return patchInvalid(
        args,
        draft,
        'patch.find',
        '查找文本不能为空。',
        [...path, 'find'],
        0,
      );
    }
    const first = program.indexOf(find);
    let matches = 0;
    for (let at = first; at !== -1; at = program.indexOf(find, at + 1))
      matches++;
    if (matches !== 1) {
      return patchInvalid(
        args,
        draft,
        'patch.matches',
        '查找文本必须在当前修补步骤中唯一匹配。',
        [...path, 'find'],
        matches,
      );
    }
    const next =
      program.length - find.length + replace.length <= MAX_PROGRAM_BYTES
        ? program.slice(0, first) + replace + program.slice(first + find.length)
        : undefined;
    if (next === undefined || !withinLimit(next)) {
      return patchInvalid(
        args,
        draft,
        'limit.source',
        '工作稿不得超过 UTF-8 64 KiB。',
        [...path, 'replace'],
      );
    }
    program = next;
  }
  return program;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function diagnosticCounts(program: string, diagnostics: ModelingDiagnostic[]) {
  const parsed = parseProgram(program);
  const nodes = new Map<string, string>();
  if (parsed.status === 'parsed') {
    const bindings = new Map<string, string>();
    const visit = (node: Expression, parent?: string | number): string => {
      let shape: unknown;
      switch (node.kind) {
        case 'literal':
          shape = node.value;
          break;
        case 'identifier':
          shape = bindings.get(node.name);
          break;
        case 'field':
          shape = [bindings.get(node.name), node.path];
          break;
        case 'call':
          shape = [
            node.name,
            node.args.map((arg, index) => visit(arg, `${node.name}:${index}`)),
          ];
          break;
        case 'record':
          shape = node.fields.map(({ name, value }) => [
            name,
            visit(value, name),
          ]);
          break;
        case 'list':
          shape = node.items.map((item, index) => visit(item, index));
          break;
        case 'binary':
          shape = [
            node.op,
            visit(node.left, 'left'),
            visit(node.right, 'right'),
          ];
          break;
      }
      // References use the initializer's identity, not its local name. Hashing
      // each initializer once also keeps repeated references from expanding it.
      const key = digest([node.kind, shape]);
      nodes.set(`${node.line}:${node.column}`, digest([parent, key]));
      return key;
    };
    for (const { line, column, name, expression } of parsed.program
      .statements) {
      const key = visit(expression);
      if (name !== undefined) {
        nodes.set(`${line}:${column}`, digest(['const', key]));
        bindings.set(name, key);
      }
    }
  }
  let lines: string[] | undefined;
  const counts = new Map<string, number>();
  for (const { code, line, column, path } of diagnostics) {
    const position = `${line}:${column}`;
    let shape = nodes.get(position);
    if (shape === undefined) {
      // A syntax error may not have an AST. Retain the failing line's token
      // structure and business names, but not bare local identifiers or layout.
      lines ??= program.split(/\r\n|\r|\n/);
      const source = lines[line - 1] ?? '';
      const tokens =
        source.match(/"(?:\\.|[^"\\])*"|[A-Za-z][A-Za-z0-9_]*|\d+|[^\s]/gu) ??
        [];
      shape = digest(
        tokens.map((token, index) =>
          /^[A-Za-z]/.test(token) &&
          token !== 'const' &&
          token !== 'true' &&
          token !== 'false' &&
          tokens[index + 1] !== '(' &&
          tokens[index + 1] !== ':' &&
          tokens[index - 1] !== '.'
            ? null
            : token,
        ),
      );
      nodes.set(position, shape);
    }
    const signature = digest([code, path ?? [], shape]);
    counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }
  return counts;
}

function containsFailures(
  candidate: Map<string, number>,
  prior: Map<string, number>,
): boolean {
  if (candidate.size < prior.size) return false;
  for (const [signature, count] of prior) {
    if ((candidate.get(signature) ?? 0) < count) return false;
  }
  return true;
}

/** A single active working copy, owned by one trusted task binding. */
export class Drafts {
  #active: Entry | undefined;
  #failure: Failure | undefined;
  #evidenceTurn: string | undefined;

  constructor(private readonly now: () => number) {}

  #at(now: number): Entry | undefined {
    if (this.#active && this.#active.expiresAt <= now)
      this.#discard(this.#active.draft);
    return this.#active;
  }

  #evidenceVersion(grantVersion: string, turnId = this.#evidenceTurn): string {
    return JSON.stringify([grantVersion, turnId]);
  }

  begin(
    args: ExecuteArgs,
    grantVersion: string,
  ): { ok: true; draft: Draft } | Rejected {
    const now = this.now();
    const active = this.#at(now);
    let prior: Draft | undefined;
    if ('editId' in args) {
      if (!active || active.draft.editId !== args.editId)
        return stale(args, '工作稿不存在或已过期，请重新读取模型。');
      const draft = active.draft;
      if (!sameModelingBase(draft.base, args.base))
        return stale(args, '工作稿的模型基线已变化，请重新查证。');
      if (
        draft.editVersion < args.editVersion ||
        draft.editVersion > args.editVersion + 1
      )
        return stale(args, '工作稿版本不匹配，请重新读取。');
      if (draft.editVersion !== args.editVersion)
        return patchInvalid(
          args,
          draft,
          'patch.version',
          '工作稿版本已更新。',
          ['editVersion'],
        );
      prior = draft;
    }

    // A fresh program can answer a manual draft's question without patching
    // unseen source. It gets a new identity, but shares the same evidence gate.
    const supplement =
      active?.supplement && sameModelingBase(active.draft.base, args.base)
        ? active.supplement
        : undefined;
    const evidenceVersion = this.#evidenceVersion(
      grantVersion,
      supplement?.turnId,
    );
    const failure = this.#failure;
    const sameEvidence = failure?.evidenceVersion === evidenceVersion;
    const sameFailureContext =
      sameEvidence && sameModelingBase(failure.base, args.base);
    if (sameEvidence && failure.kind === 'needs_facts') {
      const message = '请先补充新证据，再修补工作稿。';
      if (!active || !sameFailureContext) return denied(args, message);
      return {
        ok: false,
        response: {
          status: 'needs_facts',
          operationId: args.operationId,
          committed: false,
          editId: active.draft.editId,
          editVersion: active.draft.editVersion,
          sources: [],
          questions: [message],
        },
      };
    }
    if (sameFailureContext && failure.repeated)
      return denied(args, '相同诊断再次出现；请补充新证据或重新查证模型基线。');

    const program = 'program' in args ? args.program : patched(args, prior!);
    if (typeof program !== 'string') return program;
    if (!withinLimit(program))
      return denied(args, '工作稿不得超过 UTF-8 64 KiB。');

    const draft: Draft = Object.freeze({
      editId: prior?.editId ?? randomUUID(),
      editVersion: (prior?.editVersion ?? 0) + 1,
      program,
      base: prior?.base ?? Object.freeze({ ...args.base }),
    });
    if (!sameFailureContext) this.#failure = undefined;
    // Only an accepted submission consumes the supplement. Keep its evidence epoch,
    // not the user's text, to distinguish a new attempt based on new facts.
    if (supplement) this.#evidenceTurn = supplement.turnId;
    this.#active = {
      draft,
      intent: args.intent,
      evidenceVersion,
      expiresAt: now + IDLE_TTL_MS,
    };
    return { ok: true, draft };
  }

  failure(
    draft: Draft,
    diagnostics: ModelingDiagnostic[],
    kind: Failure['kind'],
  ): boolean {
    const now = this.now();
    const active = this.#at(now);
    if (active?.draft !== draft) return false;
    const evidenceVersion = active.evidenceVersion;
    const previous = this.#failure;
    if (
      previous?.draftId === draft.editId &&
      previous.editVersion === draft.editVersion
    )
      return previous.repeated;

    let seen = previous?.seen;
    let repeated = false;
    if (kind === 'invalid') {
      const counts = diagnosticCounts(draft.program, diagnostics);
      seen ??= [];
      repeated = seen.some((prior) => containsFailures(counts, prior));
      if (!repeated) {
        // A state that contains another state's failures cannot detect any
        // recurrence that the smaller state wouldn't catch on its own.
        let retained = 0;
        for (const prior of seen) {
          if (!containsFailures(prior, counts)) seen[retained++] = prior;
        }
        seen.length = retained;
        seen.push(counts);
      }
    }
    this.#failure = {
      draftId: draft.editId,
      editVersion: draft.editVersion,
      base: draft.base,
      evidenceVersion,
      kind,
      seen,
      repeated,
    };
    active.expiresAt = now + IDLE_TTL_MS;
    return repeated;
  }

  current(draft: Draft): boolean {
    return this.#at(this.now())?.draft === draft;
  }

  supplement(
    base: ModelingBase,
    grantVersion: string,
    turnId: string,
    text: string,
  ): void {
    const failure = this.#failure;
    if (
      !text.trim() ||
      !failure ||
      (failure.kind !== 'needs_facts' && !failure.repeated) ||
      failure.evidenceVersion !== this.#evidenceVersion(grantVersion)
    )
      return;
    const active = this.#repairEntry(base);
    if (active) active.supplement ??= { turnId, text };
    // A new answer can clear the barrier after the old draft expires. Without
    // a matching draft, keep the evidence epoch but not the answer's text.
    else if (
      failure.kind === 'needs_facts' ||
      sameModelingBase(failure.base, base)
    )
      this.#evidenceTurn = turnId;
  }

  #repairEntry(base: ModelingBase): Entry | undefined {
    const active = this.#at(this.now());
    const draft = active?.draft;
    const failure = this.#failure;
    if (
      !draft ||
      !failure ||
      draft.editId !== failure.draftId ||
      draft.editVersion !== failure.editVersion ||
      !sameModelingBase(draft.base, base)
    )
      return;
    return active;
  }

  repairTarget(base: ModelingBase) {
    const active = this.#repairEntry(base);
    if (!active) return;
    return {
      editId: active.draft.editId,
      editVersion: active.draft.editVersion,
      intent: active.intent,
      needsFacts: this.#failure?.kind === 'needs_facts',
      userSupplement: active.supplement?.text,
    };
  }

  discard(editId: string): void {
    const active = this.#at(this.now());
    if (active?.draft.editId === editId) this.#discard(active.draft);
  }

  #discard(draft: Draft): void {
    const failure = this.#failure;
    // A successfully compiled replacement resolves the failure. Dropping a
    // failed draft alone must not discard its unresolved diagnostic history.
    if (
      failure &&
      (draft.editVersion !== failure.editVersion ||
        draft.editId !== failure.draftId)
    )
      this.#failure = undefined;
    this.#active = undefined;
  }

  clear(): void {
    this.#active = undefined;
    this.#failure = undefined;
    this.#evidenceTurn = undefined;
  }
}
