export type Position = { line: number; column: number };

export type Diagnostic = Position & {
  code: string;
  message: string;
  candidates?: string[];
};

export type Program = { statements: Statement[] };

export type Statement = Position & { name?: string; expression: Expression };

export type Expression = Position &
  (
    | { kind: 'literal'; value: string | number | boolean }
    | { kind: 'identifier'; name: string }
    | { kind: 'call'; name: string; args: Expression[] }
    | { kind: 'record'; fields: { name: string; value: Expression }[] }
    | { kind: 'list'; items: Expression[] }
    | { kind: 'field'; name: string; path: string[] }
    | { kind: 'binary'; op: '+' | '-'; left: Expression; right: Expression }
  );
