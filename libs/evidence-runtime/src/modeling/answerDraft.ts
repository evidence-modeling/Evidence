// Match the answer and transport limits of the verified modeling response.
const MAX_MESSAGE_LENGTH = 32768;
const MAX_ANSWER_LENGTH = 16000;
const MAX_DEPTH = 64;
const ANSWER_KEY = 'answer';
const INTERNAL_ID_PREFIXES = [
  'sha256:',
  'call_',
  'toolu_',
  'fc_',
  'msg_',
  'src_',
];

function isDigit(char: string) {
  return char >= '0' && char <= '9';
}

function isJsonWhitespace(char: string) {
  return char === ' ' || char === '\n' || char === '\r' || char === '\t';
}

/** Hold ambiguous prefixes before emitting them, so redaction never has to undo a leak. */
function createDraftText() {
  let text = '';
  let visible = false;
  let awaitingSource = false;
  let word = '';
  let wordMode: 'candidate' | 'plain' | 'hidden' = 'candidate';
  let uuid = true;
  let digest = true;
  const brackets: string[] = [];
  let quoted = false;
  let escaped = false;
  let openingTicks = 0;
  let codeTicks = 0;
  let closingTicks = 0;
  let fenceLineStart = false;

  function append(value: string) {
    // Never join opposite sides of a missing value into a misleading sentence.
    if (awaitingSource) return;
    text += value;
    visible ||= /\S/u.test(value);
  }

  function endWord() {
    if (wordMode === 'candidate' && word) append(word);
    word = '';
    wordMode = 'candidate';
    uuid = digest = true;
  }

  return {
    get text() {
      return visible ? text : '';
    },
    finish() {
      endWord();
      return brackets.length === 0;
    },
    accept(char: string): boolean {
      // Plain text needs line breaks and tabs, but not other control characters.
      const code = char.charCodeAt(0);
      if (
        (code < 32 && !isJsonWhitespace(char)) ||
        (code >= 127 && code <= 159)
      )
        return true;

      if (brackets.length) {
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{' || char === '[') {
          if (brackets.length === MAX_DEPTH) return false;
          if (brackets.length === 1 && brackets[0] === '}' && char === '{')
            awaitingSource = true;
          brackets.push(char === '{' ? '}' : ']');
        } else if (char === '}' || char === ']') {
          if (char !== brackets.pop()) return false;
        }
        return true;
      }

      // A fence closes only on its own line, not on backticks inside its payload.
      if (openingTicks) {
        if (char === '`') {
          openingTicks++;
          return true;
        }
        codeTicks = openingTicks;
        openingTicks = 0;
        fenceLineStart = false;
      }
      if (codeTicks >= 3) {
        if (char === '\n' || char === '\r') {
          if (closingTicks >= codeTicks) codeTicks = 0;
          closingTicks = 0;
          fenceLineStart = true;
        } else if (fenceLineStart && char === '`') {
          closingTicks++;
        } else {
          fenceLineStart = false;
          if (char !== ' ' && char !== '\t') closingTicks = 0;
        }
        return true;
      }
      if (codeTicks) {
        if (char === '`') {
          closingTicks++;
          return true;
        }
        const closed = closingTicks === codeTicks;
        closingTicks = 0;
        if (!closed) return true;
        codeTicks = 0;
      }
      if (char === '`') {
        endWord();
        openingTicks = 1;
        return true;
      }

      // A citation/calculation slot starts with braces too. Do not expose it, or
      // any structured payload embedded in the prose, even before it closes.
      if (char === '{' || char === '[') {
        endWord();
        brackets.push(char === '{' ? '}' : ']');
        return true;
      }
      if (char === '}' || char === ']') {
        endWord();
        return true;
      }

      const lower = char.toLowerCase();
      const digestSeparator = char === ':' && word.toLowerCase() === 'sha256';
      if (!/^[a-z0-9_-]$/.test(lower) && !digestSeparator) {
        endWord();
        append(char);
      } else if (wordMode === 'plain') {
        append(char);
        if (char === '-' || char === '_') endWord();
      } else if (wordMode === 'candidate') {
        const index = word.length;
        word += char;
        const hex = isDigit(lower) || (lower >= 'a' && lower <= 'f');
        const dash =
          index === 8 || index === 13 || index === 18 || index === 23;
        uuid &&= dash ? char === '-' : hex;
        digest &&= hex;
        const normalized = word.toLowerCase();
        if (
          (uuid && word.length === 36) ||
          (digest && word.length === 64) ||
          INTERNAL_ID_PREFIXES.includes(normalized)
        ) {
          wordMode = 'hidden';
        } else if (
          !uuid &&
          !digest &&
          !INTERNAL_ID_PREFIXES.some((prefix) => prefix.startsWith(normalized))
        ) {
          append(word);
          word = '';
          if (char === '-' || char === '_') endWord();
          else wordMode = 'plain';
        }
      }
      return true;
    },
  };
}

type Position =
  | 'firstKey'
  | 'key'
  | 'colon'
  | 'value'
  | 'objectEnd'
  | 'firstItem'
  | 'item'
  | 'arrayEnd';
type StringToken = {
  kind: 'string';
  role: 'key' | 'answer' | 'ignored';
  escaped: boolean;
  hexLeft: number;
  code: number;
  length: number;
  keyMatch: boolean;
  highSurrogate: number;
};
type NumberState =
  | 'minus'
  | 'zero'
  | 'integer'
  | 'dot'
  | 'fraction'
  | 'exponent'
  | 'exponentSign'
  | 'exponentDigits';
type NumberChar = 'zero' | 'digit' | 'dot' | 'exponent' | 'sign';
const numberTransitions: Record<
  NumberState,
  Partial<Record<NumberChar, NumberState>>
> = {
  minus: { zero: 'zero', digit: 'integer' },
  zero: { dot: 'dot', exponent: 'exponent' },
  integer: {
    zero: 'integer',
    digit: 'integer',
    dot: 'dot',
    exponent: 'exponent',
  },
  dot: { zero: 'fraction', digit: 'fraction' },
  fraction: { zero: 'fraction', digit: 'fraction', exponent: 'exponent' },
  exponent: {
    zero: 'exponentDigits',
    digit: 'exponentDigits',
    sign: 'exponentSign',
  },
  exponentSign: { zero: 'exponentDigits', digit: 'exponentDigits' },
  exponentDigits: { zero: 'exponentDigits', digit: 'exponentDigits' },
};
type Token =
  | StringToken
  | { kind: 'number'; state: NumberState }
  | { kind: 'literal'; value: string; offset: number };

const escapes: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

/** Project only the top-level JSON answer string; the draft is never evidence. */
export function createAnswerDraft() {
  let output = createDraftText();
  const stack: Position[] = [];
  let token: Token | undefined;
  let length = 0;
  let started = false;
  let failed = false;
  let answerSeen = false;
  let answerKey = false;

  function openString(role: StringToken['role']) {
    token = {
      kind: 'string',
      role,
      escaped: false,
      hexLeft: 0,
      code: 0,
      length: 0,
      keyMatch: true,
      highSurrogate: 0,
    };
  }

  function stringChar(current: StringToken, char: string): boolean {
    if (current.role === 'ignored') return true;
    if (current.role === 'key') {
      current.keyMatch &&= char === ANSWER_KEY[current.length];
      current.length++;
      return true;
    }
    if (++current.length > MAX_ANSWER_LENGTH) return false;
    const code = char.charCodeAt(0);
    if (current.highSurrogate) {
      if (code < 0xdc00 || code > 0xdfff) return false;
      char = String.fromCharCode(current.highSurrogate, code);
      current.highSurrogate = 0;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      current.highSurrogate = code;
      return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
    return output.accept(char);
  }

  function readString(current: StringToken, char: string): boolean {
    if (current.hexLeft) {
      const digit = Number.parseInt(char, 16);
      if (Number.isNaN(digit)) return false;
      current.code = current.code * 16 + digit;
      return (
        --current.hexLeft > 0 ||
        stringChar(current, String.fromCharCode(current.code))
      );
    }
    if (current.escaped) {
      current.escaped = false;
      if (char === 'u') {
        current.hexLeft = 4;
        current.code = 0;
        return true;
      }
      const decoded = escapes[char];
      return decoded !== undefined && stringChar(current, decoded);
    }
    if (char === '\\') {
      current.escaped = true;
      return true;
    }
    if (char === '"') {
      token = undefined;
      if (current.role === 'key') {
        answerKey = current.keyMatch && current.length === ANSWER_KEY.length;
        if (answerKey && answerSeen) return false;
        answerSeen ||= answerKey;
      } else if (current.role === 'answer') {
        return !current.highSurrogate && output.finish();
      }
      return true;
    }
    return char >= ' ' && stringChar(current, char);
  }

  function openValue(char: string, answer: boolean): boolean {
    if (char === '"') openString(answer ? 'answer' : 'ignored');
    else if (answer) return false;
    else if (char === '{' || char === '[') {
      if (stack.length === MAX_DEPTH) return false;
      stack.push(char === '{' ? 'firstKey' : 'firstItem');
    } else if (char === 't' || char === 'f' || char === 'n') {
      token = {
        kind: 'literal',
        value: char === 't' ? 'true' : char === 'f' ? 'false' : 'null',
        offset: 1,
      };
    } else if (char === '-' || isDigit(char)) {
      token = {
        kind: 'number',
        state: char === '-' ? 'minus' : char === '0' ? 'zero' : 'integer',
      };
    } else return false;
    return true;
  }

  function accept(char: string): boolean {
    if (token?.kind === 'string') return readString(token, char);
    if (token?.kind === 'literal') {
      if (char !== token.value[token.offset++]) return false;
      if (token.offset === token.value.length) token = undefined;
      return true;
    }
    if (token?.kind === 'number') {
      let part: NumberChar | undefined;
      if (char === '0') part = 'zero';
      else if (isDigit(char)) part = 'digit';
      else if (char === '.') part = 'dot';
      else if (char === 'e' || char === 'E') part = 'exponent';
      else if (char === '+' || char === '-') part = 'sign';
      const next = part && numberTransitions[token.state][part];
      if (next) {
        token.state = next;
        return true;
      }
      const { state } = token;
      if (
        state !== 'zero' &&
        state !== 'integer' &&
        state !== 'fraction' &&
        state !== 'exponentDigits'
      )
        return false;
      token = undefined;
      // The current character must now be a separator or a closing delimiter.
    }
    if (isJsonWhitespace(char)) return true;
    if (!started) {
      if (char !== '{') return false;
      started = true;
      stack.push('firstKey');
      return true;
    }
    const depth = stack.length;
    const position = stack[depth - 1];
    switch (position) {
      case 'firstKey':
      case 'key':
        if (position === 'firstKey' && char === '}') stack.pop();
        else if (char === '"') {
          stack[depth - 1] = 'colon';
          openString(depth === 1 ? 'key' : 'ignored');
        } else return false;
        return true;
      case 'colon':
        if (char !== ':') return false;
        stack[depth - 1] = 'value';
        return true;
      case 'value':
        stack[depth - 1] = 'objectEnd';
        return openValue(char, depth === 1 && answerKey);
      case 'objectEnd':
        if (char === '}') stack.pop();
        else if (char === ',') stack[depth - 1] = 'key';
        else return false;
        return true;
      case 'firstItem':
      case 'item':
        if (position === 'firstItem' && char === ']') {
          stack.pop();
          return true;
        }
        stack[depth - 1] = 'arrayEnd';
        return openValue(char, false);
      case 'arrayEnd':
        if (char === ']') stack.pop();
        else if (char === ',') stack[depth - 1] = 'item';
        else return false;
        return true;
      default:
        return false;
    }
  }

  return {
    push(text: string): string {
      if (failed) return '';
      length += text.length;
      if (length <= MAX_MESSAGE_LENGTH) {
        // Index by UTF-16 units so raw and escaped surrogate pairs take the same path.
        let at = 0;
        while (at < text.length && accept(text[at])) at++;
        if (at === text.length) return output.text;
      }
      failed = true;
      return '';
    },
    reset(): void {
      output = createDraftText();
      stack.length = 0;
      token = undefined;
      length = 0;
      started = failed = answerSeen = answerKey = false;
    },
  };
}
