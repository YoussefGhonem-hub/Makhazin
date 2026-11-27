/**
 * The JSON reader and writer under the till's Egyptian e-receipts (D11, ADR 0015 §14.3): a port of what `EtaSerializer.Parse`
 * (`JsonDocument.Parse` with the serializer's options) and `JsonNode.ToJsonString(EtaReceiptJson.Options)` do in
 * Tax.Contracts/EtaReceipts.cs. `JSON.parse` cannot serve: the canonical form writes every number token exactly as written
 * (`10.00000` is not `10`), so this reader keeps each number's text, decodes strings (so `\/` and `م` read as `/` and `م`)
 * and keeps the properties in the order written, duplicates included (the serializer refuses those, ignoring case).
 */

/** `TaxErrorCodes.EtaJsonInvalid`: text that is not JSON, or not the JSON a receipt needs. */
export const TAX_ETA_JSON_INVALID = 'TAX_ETA_JSON_INVALID';
/** `TaxErrorCodes.EtaNullValue`: a `null` (an absent field is left out). */
export const TAX_ETA_NULL_VALUE = 'TAX_ETA_NULL_VALUE';
/** `TaxErrorCodes.EtaNestedArray`: an array directly inside an array. */
export const TAX_ETA_NESTED_ARRAY = 'TAX_ETA_NESTED_ARRAY';
/** `TaxErrorCodes.EtaDuplicateProperty`: a name used twice in one object, ignoring case. */
export const TAX_ETA_DUPLICATE_PROPERTY = 'TAX_ETA_DUPLICATE_PROPERTY';
/** `TaxErrorCodes.EtaNumberFormat`: a number with an exponent (or not a finite number, when writing). */
export const TAX_ETA_NUMBER_FORMAT = 'TAX_ETA_NUMBER_FORMAT';
/** `TaxErrorCodes.EtaRequired`: a field the operation needs is missing (`header` when sealing). */
export const TAX_ETA_REQUIRED = 'TAX_ETA_REQUIRED';

/** The `TAX_ETA_*` codes the reader, the canonical serializer and the sealing refuse with. */
export type EtaErrorCode =
  | typeof TAX_ETA_JSON_INVALID
  | typeof TAX_ETA_NULL_VALUE
  | typeof TAX_ETA_NESTED_ARRAY
  | typeof TAX_ETA_DUPLICATE_PROPERTY
  | typeof TAX_ETA_NUMBER_FORMAT
  | typeof TAX_ETA_REQUIRED;

/**
 * The server's `ApiException.BadRequest(TaxErrorCodes.Eta…, message, details: { path, value })` of the ETA serializer: the code,
 * the JSON path (`$` for the whole text, `itemData[1].quantity`) and, for a number, its token.
 */
export class EtaJsonError extends Error {
  readonly code: EtaErrorCode;
  readonly path: string;
  readonly value: string | null;

  constructor(code: EtaErrorCode, path: string, message?: string, value: string | null = null) {
    super(message ? `${code} at ${path}: ${message}` : `${code} at ${path}`);
    this.name = 'EtaJsonError';
    this.code = code;
    this.path = path;
    this.value = value;
  }
}

/** A property of a {@link EtaJsonObject}: its decoded name and its value. */
export interface EtaJsonMember {
  readonly name: string;
  readonly value: EtaJsonValue;
}

/** A JSON object: its properties in the order written, duplicates kept. */
export interface EtaJsonObject {
  readonly kind: 'object';
  readonly members: EtaJsonMember[];
}

/** A JSON array. */
export interface EtaJsonArray {
  readonly kind: 'array';
  readonly items: EtaJsonValue[];
}

/** A JSON string, decoded. */
export interface EtaJsonString {
  readonly kind: 'string';
  readonly value: string;
}

/** A JSON number: its token exactly as written (`JsonElement.GetRawText`). */
export interface EtaJsonNumber {
  readonly kind: 'number';
  readonly raw: string;
}

/** `true` or `false`. */
export interface EtaJsonBoolean {
  readonly kind: 'boolean';
  readonly value: boolean;
}

/** `null`. */
export interface EtaJsonNull {
  readonly kind: 'null';
}

/** A JSON value as `JsonElement` holds it (`ValueKind` + its text). */
export type EtaJsonValue = EtaJsonObject | EtaJsonArray | EtaJsonString | EtaJsonNumber | EtaJsonBoolean | EtaJsonNull;

/** `EtaSerializer`'s `JsonDocumentOptions.MaxDepth`: objects and arrays nested at most 32 deep. */
export const ETA_JSON_MAX_DEPTH = 32;

/**
 * `EtaSerializer.Parse` (`JsonDocument.Parse` with `AllowTrailingCommas = false`, comments disallowed, `MaxDepth = 32`): strict
 * RFC 8259 JSON, any value at the root, whitespace (space, tab, CR, LF) around tokens. Refuses with {@link TAX_ETA_JSON_INVALID}:
 * anything else (a trailing comma, a comment, `01`, `1.`, a raw control character in a string, an unknown escape, a lone UTF-16
 * surrogate — .NET throws for that one when the string is read). Duplicate names are kept: the serializer refuses them.
 */
export function parseEtaJson(json: string): EtaJsonValue {
  return new Reader(json).document();
}

/** `JsonElement.TryGetProperty(name)`: the value of the property with exactly this name (the last one when written twice). */
export function etaJsonProperty(value: EtaJsonValue | undefined, name: string): EtaJsonValue | undefined {
  if (value?.kind !== 'object') return undefined;
  for (let i = value.members.length - 1; i >= 0; i--) {
    if (value.members[i].name === name) return value.members[i].value;
  }
  return undefined;
}

/**
 * `JsonNode.ToJsonString(EtaReceiptJson.Options)`: compact JSON, the properties in their order, numbers and booleans as written,
 * strings escaped as {@link escapeJsonString} does.
 */
export function writeEtaJson(value: EtaJsonValue): string {
  const out: string[] = [];
  write(out, value);
  return out.join('');
}

function write(out: string[], value: EtaJsonValue): void {
  switch (value.kind) {
    case 'object':
      out.push('{');
      value.members.forEach((m, i) => {
        if (i > 0) out.push(',');
        out.push(escapeJsonString(m.name), ':');
        write(out, m.value);
      });
      out.push('}');
      return;
    case 'array':
      out.push('[');
      value.items.forEach((item, i) => {
        if (i > 0) out.push(',');
        write(out, item);
      });
      out.push(']');
      return;
    case 'string':
      out.push(escapeJsonString(value.value));
      return;
    case 'number':
      out.push(value.raw);
      return;
    case 'boolean':
      out.push(value.value ? 'true' : 'false');
      return;
    case 'null':
      out.push('null');
      return;
  }
}

// Zs (space separators but U+0020), Cc, Co (private use), Cn (unassigned, noncharacters): what `UnsafeRelaxedJsonEscaping` escapes.
const RELAXED_ESCAPED = /[\p{Zs}\p{Cc}\p{Co}\p{Cn}]/u;

/**
 * A string as `System.Text.Json` writes it with `JavaScriptEncoder.UnsafeRelaxedJsonEscaping` (`EtaReceiptJson.Options`), in
 * double quotes: `"` and `\` with a backslash, `\b \f \n \r \t`, and as `\u` + 4 upper-case hex digits the other control
 * characters, the space separators other than U+0020 (U+00A0, U+2003, U+3000…), U+2028, U+2029, U+FEFF, private-use and
 * unassigned code points, and every character beyond U+FFFF (as its surrogate pair); a lone surrogate as an escaped U+FFFD.
 * Everything else as it is (Arabic, `<`, `&`, `'`, `+`, the format characters U+200B–U+200F). Checked against .NET 10; the
 * unassigned code points follow this engine's Unicode version. The UUID never depends on it: the canonical form decodes strings.
 */
export function escapeJsonString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    switch (c) {
      case 0x22:
        out += '\\"';
        continue;
      case 0x5c:
        out += '\\\\';
        continue;
      case 0x08:
        out += '\\b';
        continue;
      case 0x0c:
        out += '\\f';
        continue;
      case 0x0a:
        out += '\\n';
        continue;
      case 0x0d:
        out += '\\r';
        continue;
      case 0x09:
        out += '\\t';
        continue;
    }
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += hex4(c) + hex4(next);
        i++;
        continue;
      }
    }
    if (c >= 0xd800 && c <= 0xdfff) {
      out += '\\uFFFD';
      continue;
    }
    const ch = value[i];
    out += c === 0x20 ? ch : c === 0x2028 || c === 0x2029 || c === 0xfeff || RELAXED_ESCAPED.test(ch) ? hex4(c) : ch;
  }
  return `${out}"`;
}

function hex4(code: number): string {
  return `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** A strict recursive-descent JSON reader over UTF-16 text (what `Utf8JsonReader` accepts). */
class Reader {
  private at = 0;
  private depth = 0;

  constructor(private readonly text: string) {}

  document(): EtaJsonValue {
    this.space();
    const value = this.value();
    this.space();
    if (this.at < this.text.length) this.fail(`'${this.text[this.at]}' is invalid after a single JSON value.`);
    return value;
  }

  private value(): EtaJsonValue {
    const c = this.text[this.at];
    switch (c) {
      case '{':
        return this.object();
      case '[':
        return this.array();
      case '"':
        return { kind: 'string', value: this.string() };
      case 't':
        this.literal('true');
        return { kind: 'boolean', value: true };
      case 'f':
        this.literal('false');
        return { kind: 'boolean', value: false };
      case 'n':
        this.literal('null');
        return { kind: 'null' };
      default:
        if (c === '-' || (c >= '0' && c <= '9')) return { kind: 'number', raw: this.number() };
        return this.fail(c === undefined ? 'Expected a value, the text ended.' : `'${c}' is an invalid start of a value.`);
    }
  }

  private object(): EtaJsonObject {
    this.enter();
    this.at++;
    const members: EtaJsonMember[] = [];
    this.space();
    if (this.text[this.at] === '}') {
      this.at++;
      this.depth--;
      return { kind: 'object', members };
    }
    for (;;) {
      this.space();
      if (this.text[this.at] !== '"') this.fail('Expected a property name in double quotes.');
      const name = this.string();
      this.space();
      if (this.text[this.at] !== ':') this.fail("Expected ':' after a property name.");
      this.at++;
      this.space();
      members.push({ name, value: this.value() });
      this.space();
      const c = this.text[this.at++];
      if (c === '}') break;
      if (c !== ',') this.fail("Expected ',' or '}' after a property value.");
    }
    this.depth--;
    return { kind: 'object', members };
  }

  private array(): EtaJsonArray {
    this.enter();
    this.at++;
    const items: EtaJsonValue[] = [];
    this.space();
    if (this.text[this.at] === ']') {
      this.at++;
      this.depth--;
      return { kind: 'array', items };
    }
    for (;;) {
      this.space();
      items.push(this.value());
      this.space();
      const c = this.text[this.at++];
      if (c === ']') break;
      if (c !== ',') this.fail("Expected ',' or ']' after an array value.");
    }
    this.depth--;
    return { kind: 'array', items };
  }

  private enter(): void {
    if (this.depth >= ETA_JSON_MAX_DEPTH) this.fail(`The maximum depth of ${ETA_JSON_MAX_DEPTH} was exceeded.`);
    this.depth++;
  }

  private string(): string {
    this.at++;
    let out = '';
    let run = this.at;
    for (;;) {
      if (this.at >= this.text.length) this.fail('The string is not closed.');
      const c = this.text.charCodeAt(this.at);
      if (c === 0x22) {
        out += this.text.substring(run, this.at++);
        break;
      }
      if (c < 0x20) this.fail('A control character must be escaped in a string.');
      if (c >= 0xd800 && c <= 0xdfff) {
        const next = this.text.charCodeAt(this.at + 1);
        if (c > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) this.fail('Invalid UTF-16: a lone surrogate.');
        this.at += 2;
        continue;
      }
      if (c !== 0x5c) {
        this.at++;
        continue;
      }
      out += this.text.substring(run, this.at);
      out += this.escape();
      run = this.at;
    }
    return out;
  }

  /** One escape at the backslash; a `\u` high surrogate must be followed by a `\u` low surrogate. */
  private escape(): string {
    const e = this.text[this.at + 1];
    this.at += 2;
    switch (e) {
      case '"':
        return '"';
      case '\\':
        return '\\';
      case '/':
        return '/';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case 'u': {
        const code = this.hex();
        if (code >= 0xdc00 && code <= 0xdfff) this.fail('Invalid UTF-16: a lone low surrogate.');
        if (code < 0xd800 || code > 0xdbff) return String.fromCharCode(code);
        if (this.text[this.at] !== '\\' || this.text[this.at + 1] !== 'u') this.fail('Invalid UTF-16: a lone high surrogate.');
        this.at += 2;
        const low = this.hex();
        if (low < 0xdc00 || low > 0xdfff) this.fail('Invalid UTF-16: a lone high surrogate.');
        return String.fromCharCode(code, low);
      }
      default:
        return this.fail(`'${e ?? ''}' is not a valid escape.`);
    }
  }

  private hex(): number {
    const digits = this.text.substring(this.at, this.at + 4);
    if (!/^[0-9A-Fa-f]{4}$/.test(digits)) this.fail('Expected 4 hex digits after \\u.');
    this.at += 4;
    return parseInt(digits, 16);
  }

  /** -?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?, followed by a delimiter. */
  private number(): string {
    const start = this.at;
    if (this.text[this.at] === '-') this.at++;
    if (this.text[this.at] === '0') this.at++;
    else if (!this.digits()) this.fail('Expected a digit in a number.');
    if (this.text[this.at] === '.') {
      this.at++;
      if (!this.digits()) this.fail('Expected a digit after the decimal point.');
    }
    if (this.text[this.at] === 'e' || this.text[this.at] === 'E') {
      this.at++;
      if (this.text[this.at] === '+' || this.text[this.at] === '-') this.at++;
      if (!this.digits()) this.fail('Expected a digit in the exponent.');
    }
    const end = this.text[this.at];
    if (end !== undefined && !' \t\r\n,]}'.includes(end)) this.fail(`'${end}' is an invalid end of a number.`);
    return this.text.substring(start, this.at);
  }

  private digits(): boolean {
    const start = this.at;
    while (this.at < this.text.length && this.text[this.at] >= '0' && this.text[this.at] <= '9') this.at++;
    return this.at > start;
  }

  private literal(word: string): void {
    if (this.text.substring(this.at, this.at + word.length) !== word) this.fail(`Expected '${word}'.`);
    this.at += word.length;
    const end = this.text[this.at];
    if (end !== undefined && !' \t\r\n,]}'.includes(end)) this.fail(`'${end}' is invalid after a value.`);
  }

  private space(): void {
    while (this.at < this.text.length) {
      const c = this.text[this.at];
      if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') return;
      this.at++;
    }
  }

  private fail(message: string): never {
    throw new EtaJsonError(TAX_ETA_JSON_INVALID, '$', `${message} (position ${this.at})`);
  }
}
