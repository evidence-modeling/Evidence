import type { Diagnostic, Position } from './ast.js';

export type Token = Position &
  (
    | { kind: 'identifier'; text: string }
    | { kind: 'literal'; value: string | number | boolean }
    | {
        kind:
          | 'const'
          | '('
          | ')'
          | '['
          | ']'
          | '{'
          | '}'
          | ','
          | ':'
          | '='
          | '.'
          | '+'
          | '-'
          | 'newline'
          | 'eof';
      }
  );

const MAX_BYTES = 64 * 1024;
const WORD = /[A-Za-z][A-Za-z0-9_]*/y;
const INTEGER = /(?:0|[1-9][0-9]*)/y;
const JSON_ESCAPE = /\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})/y;

export class ParseError extends Error {
  readonly diagnostic: Diagnostic;

  constructor({ line, column }: Position, code: string, message: string) {
    super(message);
    this.diagnostic = { code, message, line, column };
  }
}

export function utf8Limit(source: string): Diagnostic | undefined {
  // Even a three-byte UTF-8 encoding per UTF-16 unit can fit for small sources.
  if (source.length * 3 <= MAX_BYTES) return;

  let bytes = 0;
  let line = 1;
  let column = 1;
  let previousWasCR = false;
  for (const character of source) {
    const code = character.charCodeAt(0);
    bytes +=
      code < 0x80 ? 1 : code < 0x800 ? 2 : character.length === 1 ? 3 : 4;
    if (bytes > MAX_BYTES) {
      return {
        code: 'limit.source',
        message:
          'Source exceeds 64 KiB in UTF-8. Split it into separate programs.',
        line,
        column,
      };
    }
    if (character === '\r' || (character === '\n' && !previousWasCR)) {
      line++;
      column = 1;
    } else if (character !== '\n') {
      column++;
    }
    previousWasCR = character === '\r';
  }
  return undefined;
}

export class Lexer {
  private offset = 0;
  private line = 1;
  private column = 1;

  constructor(private readonly source: string) {}

  private get position(): Position {
    return { line: this.line, column: this.column };
  }

  next(): Token {
    for (;;) {
      const char = this.source[this.offset];
      if (char !== ' ' && char !== '\t') break;
      this.advanceAscii(1);
    }

    const start = this.offset;
    const char = this.source[start];
    const { line, column } = this;
    switch (char) {
      case undefined:
        return { kind: 'eof', line, column };
      case '\r':
      case '\n':
        this.offset += char === '\r' && this.source[start + 1] === '\n' ? 2 : 1;
        this.line++;
        this.column = 1;
        return { kind: 'newline', line, column };
      case '(':
      case ')':
      case '[':
      case ']':
      case '{':
      case '}':
      case ',':
      case ':':
      case '=':
      case '.':
      case '+':
      case '-':
        this.advanceAscii(1);
        return { kind: char, line, column };
      case '"':
        return this.stringLiteral();
    }

    WORD.lastIndex = start;
    const word = WORD.exec(this.source)?.[0];
    if (word !== undefined) {
      this.advanceAscii(word.length);
      switch (word) {
        case 'const':
          return { kind: word, line, column };
        case 'true':
        case 'false':
          return { kind: 'literal', value: word === 'true', line, column };
        case 'import':
          throw new ParseError(
            { line, column },
            'syntax.import',
            'Module imports are not supported.',
          );
        default:
          return { kind: 'identifier', text: word, line, column };
      }
    }

    INTEGER.lastIndex = start;
    const digits = INTEGER.exec(this.source)?.[0];
    if (digits !== undefined) {
      const suffix = this.source[start + digits.length];
      if (
        suffix === '.' ||
        (suffix !== undefined && /[A-Za-z0-9_]/.test(suffix))
      ) {
        throw new ParseError(
          { line, column },
          'syntax.number',
          'Expected a decimal integer without a leading zero.',
        );
      }
      const value = Number(digits);
      if (!Number.isSafeInteger(value)) {
        throw new ParseError(
          { line, column },
          'syntax.number',
          'Integer is outside the safe integer range.',
        );
      }
      this.advanceAscii(digits.length);
      return { kind: 'literal', value, line, column };
    }

    const unexpected = String.fromCodePoint(
      this.source.codePointAt(start) as number,
    );
    throw new ParseError(
      { line, column },
      'syntax.character',
      `Unexpected character ${JSON.stringify(unexpected)}.`,
    );
  }

  private advanceAscii(length: number): void {
    this.offset += length;
    this.column += length;
  }

  private stringLiteral(): Token {
    const start = this.offset;
    const { line, column } = this;
    this.advanceAscii(1);
    while (this.offset < this.source.length) {
      const code = this.source.codePointAt(this.offset) as number;
      if (code === 0x22) {
        this.advanceAscii(1);
        const value: string = JSON.parse(this.source.slice(start, this.offset));
        return { kind: 'literal', value, line, column };
      }
      if (code === 0x5c) {
        JSON_ESCAPE.lastIndex = this.offset;
        const escape = JSON_ESCAPE.exec(this.source)?.[0];
        if (escape === undefined) {
          throw new ParseError(
            this.position,
            'syntax.string',
            'Invalid JSON string escape.',
          );
        }
        this.advanceAscii(escape.length);
        continue;
      }
      if (code < 0x20) {
        throw new ParseError(
          this.position,
          'syntax.string',
          'Use a JSON escape for control characters in strings.',
        );
      }
      this.offset += code > 0xffff ? 2 : 1;
      this.column++;
    }
    throw new ParseError(
      this.position,
      'syntax.string',
      'Unterminated string.',
    );
  }
}
