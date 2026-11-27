import { describe, expect, it } from 'vitest';
import {
  ETA_JSON_MAX_DEPTH,
  EtaJsonError,
  TAX_ETA_JSON_INVALID,
  escapeJsonString,
  etaJsonProperty,
  parseEtaJson,
  writeEtaJson,
} from './eta-json';

// The reader under the ETA canonical form (EtaSerializer.Parse = JsonDocument.Parse) and the writer of a sealed JSON text
// (JsonNode.ToJsonString with EtaReceiptJson.Options). The escaping table was taken from .NET 10 (System.Text.Json with
// JavaScriptEncoder.UnsafeRelaxedJsonEscaping), one character at a time.

/** A JSON \u escape spelled without its two characters, as the C# tests do: the fixtures hold escapes as text, never decoded. */
const U = '\\u';

/** Characters by code point (a fixture never relies on how an editor or a tool writes them). */
const chars = (...codePoints: number[]): string => String.fromCodePoint(...codePoints);

function codeOf(f: () => unknown): string | undefined {
  try {
    f();
  } catch (e) {
    return e instanceof EtaJsonError ? e.code : String(e);
  }
  return undefined;
}

describe('parseEtaJson', () => {
  it('keeps number tokens as written, decodes strings and keeps the order of the properties, duplicates included', () => {
    const value = parseEtaJson(
      String.raw` { "b" : 10.00000, "a":[0.0, -0.5, 1e3], "s":"\/${U}0645\"\\\n${U}D83D${U}de00", "a":true, "n":null } `,
    );
    expect(value).toEqual({
      kind: 'object',
      members: [
        { name: 'b', value: { kind: 'number', raw: '10.00000' } },
        {
          name: 'a',
          value: {
            kind: 'array',
            items: [
              { kind: 'number', raw: '0.0' },
              { kind: 'number', raw: '-0.5' },
              { kind: 'number', raw: '1e3' },
            ],
          },
        },
        { name: 's', value: { kind: 'string', value: `/${chars(0x645)}"\\\n${chars(0x1f600)}` } },
        { name: 'a', value: { kind: 'boolean', value: true } },
        { name: 'n', value: { kind: 'null' } },
      ],
    });
    // JsonElement.TryGetProperty: the last of two properties with the name (checked on .NET 10), case-sensitive.
    expect(etaJsonProperty(value, 'a')).toEqual({ kind: 'boolean', value: true });
    expect(etaJsonProperty(value, 'B')).toBeUndefined();
    expect(etaJsonProperty({ kind: 'string', value: 'x' }, 'a')).toBeUndefined();
  });

  it('reads any value at the root, escaped names and characters beyond U+FFFF as written', () => {
    expect(parseEtaJson('[]')).toEqual({ kind: 'array', items: [] });
    expect(parseEtaJson('"x"')).toEqual({ kind: 'string', value: 'x' });
    expect(parseEtaJson('-0')).toEqual({ kind: 'number', raw: '-0' });
    expect(parseEtaJson(`{"${U}0061b":{}}`)).toEqual({ kind: 'object', members: [{ name: 'ab', value: { kind: 'object', members: [] } }] });
    expect(parseEtaJson(`"${chars(0x1f600, 0x645)}"`)).toEqual({ kind: 'string', value: chars(0x1f600, 0x645) });
  });

  it.each([
    [''],
    ['   '],
    ['not json'],
    ['{"rin":"1",}'],
    ['[1,]'],
    ['{"a":01}'],
    ['{"a":1.}'],
    ['{"a":.5}'],
    ['{"a":+1}'],
    ['{"a":-}'],
    ['{"a":1e}'],
    ['{"a":NaN}'],
    ['{"a":tru}'],
    ['{"a":nulll}'],
    ["{'a':1}"],
    ['{a:1}'],
    ['{"a" 1}'],
    ['{"a":1 "b":2}'],
    ['{"a":1}//'],
    ['{"a":1} {}'],
    ['{"a":"x'],
    [`{"a":"tab${chars(9)}here"}`],
    [String.raw`{"a":"\x"}`],
    [`{"a":"${U}12"}`],
    [`{"a":"${U}d800"}`],
    [`{"a":"${U}dc00"}`],
    [`{"a":"${U}d800${U}0041"}`],
    [`{"a":"${String.fromCharCode(0xd800)}"}`],
    [`{"a":"${String.fromCharCode(0xdc00, 0xd800)}"}`],
    [`${chars(0xfeff)}{}`],
  ])('refuses %j with TAX_ETA_JSON_INVALID', (json) => {
    expect(codeOf(() => parseEtaJson(json))).toBe(TAX_ETA_JSON_INVALID);
  });

  it('nests objects and arrays at most 32 deep (JsonDocumentOptions.MaxDepth)', () => {
    const nested = (n: number): string => '['.repeat(n - 1) + '{}' + ']'.repeat(n - 1);
    expect(() => parseEtaJson(nested(ETA_JSON_MAX_DEPTH))).not.toThrow();
    expect(codeOf(() => parseEtaJson(nested(ETA_JSON_MAX_DEPTH + 1)))).toBe(TAX_ETA_JSON_INVALID);
  });

  it('names the error code and the path', () => {
    let error: unknown = null;
    try {
      parseEtaJson('{');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EtaJsonError);
    expect(error).toMatchObject({ code: TAX_ETA_JSON_INVALID, path: '$', name: 'EtaJsonError' });
  });
});

describe('writeEtaJson', () => {
  it('writes compactly, numbers and booleans as written, strings re-escaped (JsonNode.ToJsonString, checked on .NET 10)', () => {
    const json = String.raw`{ "header" : { "uuid" : "x", "a" : "${U}0645\/\"<" }, "n" : 10.00000, "m" : [ 1.0, { "q" : 0.0 } ], "t" : true, "f" : false, "z" : null }`;
    expect(writeEtaJson(parseEtaJson(json))).toBe(
      `{"header":{"uuid":"x","a":"${chars(0x645)}/\\"<"},"n":10.00000,"m":[1.0,{"q":0.0}],"t":true,"f":false,"z":null}`,
    );
  });
});

describe('escapeJsonString (UnsafeRelaxedJsonEscaping)', () => {
  // [code point, what .NET 10 writes between the quotes: its \u escape (hex digits), a short escape, or null for the character itself]
  const table: [number, string | null][] = [
    [0x22, '\\"'],
    [0x5c, '\\\\'],
    [0x08, '\\b'],
    [0x0c, '\\f'],
    [0x0a, '\\n'],
    [0x0d, '\\r'],
    [0x09, '\\t'],
    [0x01, '0001'],
    [0x0b, '000B'],
    [0x1f, '001F'],
    [0x7f, '007F'],
    [0x85, '0085'],
    [0x9f, '009F'],
    [0xa0, '00A0'],
    [0x2028, '2028'],
    [0x2029, '2029'],
    [0xfeff, 'FEFF'],
    [0x1f600, 'D83D DE00'],
    [0x1ee00, 'D83B DE00'],
    [0x2ffff, 'D87F DFFF'],
    [0xe0001, 'DB40 DC01'],
    [0x10fffd, 'DBFF DFFD'],
    [0xe000, 'E000'],
    [0x378, '0378'],
    [0x3000, '3000'],
    [0x2003, '2003'],
    [0x1680, '1680'],
    [0xffff, 'FFFF'],
    [0xfdd0, 'FDD0'],
    [0x2f, null],
    [0x20, null],
    [0x3c, null],
    [0x3e, null],
    [0x26, null],
    [0x27, null],
    [0x2b, null],
    [0x60, null],
    [0x7e, null],
    [0xad, null],
    [0x200b, null],
    [0x200c, null],
    [0x200d, null],
    [0x200e, null],
    [0x2060, null],
    [0x2066, null],
    [0x061c, null],
    [0x0600, null],
    [0x645, null],
    [0x640, null],
    [0x64b, null],
    [0xfe70, null],
    [0xfffd, null],
  ];

  const written = (cp: number, expected: string | null): string =>
    expected === null ? chars(cp) : expected.startsWith('\\') ? expected : expected.split(' ').map((h) => U + h).join('');

  it.each(table.map(([cp, expected]) => [cp.toString(16).toUpperCase().padStart(4, '0'), cp, expected] as const))(
    'U+%s',
    (_, cp, expected) => {
      expect(escapeJsonString(chars(cp))).toBe(`"${written(cp, expected)}"`);
    },
  );

  it('writes a lone surrogate as an escaped replacement character', () => {
    expect(escapeJsonString(`a${String.fromCharCode(0xd800)}b`)).toBe(`"a${U}FFFDb"`);
    expect(escapeJsonString(String.fromCharCode(0xdc00, 0xd800))).toBe(`"${U}FFFD${U}FFFD"`);
  });
});
