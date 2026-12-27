import type {
  Diagnostic,
  Expression,
  Position,
  Program,
  Statement,
} from './ast.js';
import { Lexer, ParseError, utf8Limit, type Token } from './lexer.js';

export type {
  Diagnostic,
  Expression,
  Position,
  Program,
  Statement,
} from './ast.js';

type ParseResult =
  | { status: 'parsed'; program: Program }
  | { status: 'invalid'; diagnostics: Diagnostic[] };

type TokenKind = Token['kind'];
type NameToken = Extract<Token, { kind: 'identifier' }>;
type BinaryOperand = Extract<
  Expression,
  { kind: 'identifier' | 'field' | 'call' }
>;

const MAX_STATEMENTS = 128;
const MAX_DEPTH = 16;
const MAX_ITEMS = 256;

function isBinaryOperand(expression: Expression): expression is BinaryOperand {
  return (
    expression.kind === 'identifier' ||
    expression.kind === 'field' ||
    expression.kind === 'call'
  );
}

class Parser {
  private token: Token;
  private readonly statements: Statement[] = [];
  private readonly declarations = new Set<string>();
  private readonly unresolved: NameToken[] = [];
  private openCollections = 0;

  constructor(private readonly lexer: Lexer) {
    this.token = lexer.next();
  }

  parse(): ParseResult {
    this.skipNewlines();
    if (this.at('eof')) {
      throw new ParseError(
        this.token,
        'syntax.statement',
        'Expected at least one statement.',
      );
    }
    while (!this.at('eof')) {
      if (this.statements.length === MAX_STATEMENTS) {
        throw new ParseError(
          this.token,
          'limit.statements',
          'Program exceeds 128 statements. Split it into separate programs.',
        );
      }
      this.statements.push(this.parseStatement());
      if (!this.at('eof') && !this.at('newline')) {
        throw new ParseError(
          this.token,
          'syntax.statement',
          'Expected a newline between statements.',
        );
      }
      this.skipNewlines();
    }

    if (this.unresolved.length) {
      return {
        status: 'invalid',
        diagnostics: this.unresolved.map(({ text, line, column }) =>
          this.declarations.has(text)
            ? {
                code: 'name.forward',
                message: `Variable ${text} must be declared before it is used.`,
                line,
                column,
              }
            : {
                code: 'name.unknown',
                message: `Unknown variable ${text}.`,
                line,
                column,
              },
        ),
      };
    }
    return { status: 'parsed', program: { statements: this.statements } };
  }

  private at(kind: TokenKind): boolean {
    return this.token.kind === kind;
  }

  private skipNewlines(): void {
    while (this.at('newline')) this.token = this.lexer.next();
  }

  private advance(): void {
    this.token = this.lexer.next();
    if (this.openCollections > 0) this.skipNewlines();
  }

  private expect(kind: TokenKind): void {
    if (!this.at(kind))
      throw new ParseError(this.token, 'syntax.token', `Expected ${kind}.`);
    this.advance();
  }

  private takeName(): NameToken {
    const name = this.token;
    if (name.kind !== 'identifier') {
      throw new ParseError(
        name,
        'syntax.identifier',
        'Expected an ASCII identifier.',
      );
    }
    this.advance();
    return name;
  }

  private parseStatement(): Statement {
    const { line, column } = this.token;
    if (this.at('const')) {
      this.advance();
      const name = this.takeName();
      if (this.declarations.has(name.text)) {
        throw new ParseError(
          name,
          'name.duplicate',
          `Variable ${name.text} is already declared.`,
        );
      }
      this.expect('=');
      const expression = this.parseExpression(1);
      this.declarations.add(name.text);
      return { name: name.text, expression, line, column };
    }

    const name = this.takeName();
    if (!this.at('(')) {
      throw new ParseError(
        this.token,
        'syntax.statement',
        'Only calls can be used as standalone statements.',
      );
    }
    return { expression: this.parseCall(name, 1), line, column };
  }

  private parseExpression(depth: number): Expression {
    const left = this.parseAtom(depth);
    const op = this.token.kind;
    if (op !== '+' && op !== '-') return left;
    if (!isBinaryOperand(left)) {
      throw new ParseError(
        this.token,
        'syntax.binary',
        'Binary operands must be variables, field selectors, or calls.',
      );
    }

    // The left operand was read before we knew there was a binary node. Reuse
    // its tree to check the additional level without reparsing it.
    this.checkTreeDepth(left, depth + 1);
    this.advance();
    const rightStart = this.token;
    const right = this.parseAtom(depth + 1);
    if (!isBinaryOperand(right)) {
      throw new ParseError(
        rightStart,
        'syntax.binary',
        'Binary operands must be variables, field selectors, or calls.',
      );
    }
    if (this.at('+') || this.at('-')) {
      throw new ParseError(
        this.token,
        'syntax.binary',
        'Only one binary operator is allowed in an expression.',
      );
    }
    return {
      kind: 'binary',
      op,
      left,
      right,
      line: left.line,
      column: left.column,
    };
  }

  private checkDepth(depth: number, position: Position): void {
    if (depth > MAX_DEPTH) {
      throw new ParseError(
        position,
        'limit.depth',
        'Expression exceeds depth 16. Split it into named declarations.',
      );
    }
  }

  private checkTreeDepth(expression: Expression, depth: number): void {
    this.checkDepth(depth, expression);
    switch (expression.kind) {
      case 'call':
        for (const child of expression.args)
          this.checkTreeDepth(child, depth + 1);
        break;
      case 'list':
        for (const child of expression.items)
          this.checkTreeDepth(child, depth + 1);
        break;
      case 'record':
        for (const field of expression.fields)
          this.checkTreeDepth(field.value, depth + 1);
        break;
      case 'binary':
        this.checkTreeDepth(expression.left, depth + 1);
        this.checkTreeDepth(expression.right, depth + 1);
        break;
    }
  }

  private parseAtom(depth: number): Expression {
    const token = this.token;
    const { line, column } = token;
    this.checkDepth(depth, token);
    switch (token.kind) {
      case 'literal':
        this.advance();
        return { kind: 'literal', value: token.value, line, column };
      case '-': {
        this.advance();
        const number = this.token;
        if (
          number.kind !== 'literal' ||
          typeof number.value !== 'number' ||
          number.line !== line ||
          number.column !== column + 1
        ) {
          throw new ParseError(
            token,
            'syntax.number',
            'A minus sign must be followed immediately by an integer.',
          );
        }
        this.advance();
        return { kind: 'literal', value: -number.value, line, column };
      }
      case 'identifier': {
        this.advance();
        if (this.at('(')) return this.parseCall(token, depth);
        if (!this.declarations.has(token.text)) this.unresolved.push(token);
        if (!this.at('.'))
          return { kind: 'identifier', name: token.text, line, column };
        const path: string[] = [];
        do {
          this.advance();
          path.push(this.takeName().text);
        } while (this.at('.'));
        return { kind: 'field', name: token.text, path, line, column };
      }
      case '[': {
        const items = this.parseCollection(']', () =>
          this.parseExpression(depth + 1),
        );
        return { kind: 'list', items, line, column };
      }
      case '{': {
        const names = new Set<string>();
        const fields = this.parseCollection('}', () => {
          const name = this.takeName();
          if (names.has(name.text)) {
            throw new ParseError(
              name,
              'name.duplicateField',
              `Field ${name.text} is already declared in this record.`,
            );
          }
          names.add(name.text);
          this.expect(':');
          return { name: name.text, value: this.parseExpression(depth + 1) };
        });
        return { kind: 'record', fields, line, column };
      }
      default:
        throw new ParseError(
          token,
          'syntax.expression',
          'Expected a literal, variable, call, field selector, record, or list.',
        );
    }
  }

  private parseCall(
    { text, line, column }: NameToken,
    depth: number,
  ): Expression {
    const args = this.parseCollection(')', () =>
      this.parseExpression(depth + 1),
    );
    return { kind: 'call', name: text, args, line, column };
  }

  private parseCollection<T>(
    closing: ')' | ']' | '}',
    parseItem: () => T,
  ): T[] {
    this.openCollections++;
    this.advance();
    const items: T[] = [];
    if (!this.at(closing)) {
      for (;;) {
        if (items.length === MAX_ITEMS) {
          throw new ParseError(
            this.token,
            'limit.collection',
            'Collection exceeds 256 items. Split it into smaller collections.',
          );
        }
        items.push(parseItem());
        if (!this.at(',')) break;
        this.advance();
        if (this.at(closing)) {
          throw new ParseError(
            this.token,
            'syntax.token',
            'Trailing commas are not supported.',
          );
        }
      }
    }
    if (!this.at(closing))
      throw new ParseError(this.token, 'syntax.token', `Expected ${closing}.`);
    this.openCollections--;
    this.advance();
    return items;
  }
}

export function parseProgram(source: string): ParseResult {
  const limit = utf8Limit(source);
  if (limit !== undefined) return { status: 'invalid', diagnostics: [limit] };

  try {
    return new Parser(new Lexer(source)).parse();
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    return { status: 'invalid', diagnostics: [error.diagnostic] };
  }
}
