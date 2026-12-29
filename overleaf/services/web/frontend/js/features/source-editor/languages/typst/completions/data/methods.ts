// Made by scripts/typst/generate-completion-data.mjs: do not edit
import type { TypstName, TypstParam } from './types'

const VALUES_1 = [
  '"1"',
  '"1."',
  '"1.1"',
  '"1.a"',
  '"a)"',
  '"(a)"',
  '"A."',
  '"i."',
  '"(i)"',
  '"I."',
  '"*"',
  'auto',
]
const VALUES_2 = [
  'oklab',
  'oklch',
  'rgb',
  'color.linear-rgb',
  'color.hsl',
  'color.hsv',
  'cmyk',
  'luma',
  'auto',
]
const PARAMS_1: TypstParam[] = [
  { name: 'index', types: ['int'], positional: true },
  { name: 'default', types: ['any'] },
]
const PARAMS_2: TypstParam[] = [
  { name: 'start', types: ['int'], positional: true },
  { name: 'end', types: ['int'], positional: true },
  { name: 'count', types: ['int'] },
]
const PARAMS_3: TypstParam[] = [
  { name: 'searcher', types: ['function'], positional: true },
]
const PARAMS_4: TypstParam[] = [
  { name: 'key', types: ['str'], positional: true },
  { name: 'default', types: ['any'] },
]
const PARAMS_5: TypstParam[] = [
  { name: 'endian', types: ['str'], values: ['"big"', '"little"'] },
  { name: 'size', types: ['int'] },
]
const PARAMS_6: TypstParam[] = [
  { name: 'pattern', types: ['str', 'regex'], positional: true },
]
const PARAMS_7: TypstParam[] = [
  {
    name: 'selector',
    types: ['label', 'selector', 'location', 'function'],
    positional: true,
  },
]

export const methods: Record<string, TypstName[]> = {
  arguments: [
    {
      name: 'len',
      kind: 'function',
      info: 'The number of arguments. Since 0.15.',
    },
    {
      name: 'at',
      kind: 'function',
      info: 'The argument at an index or with a name.',
      params: [
        { name: 'key', types: ['int', 'str'], positional: true },
        { name: 'default', types: ['any'] },
      ],
    },
    { name: 'pos', kind: 'function', info: 'The positional arguments.' },
    { name: 'named', kind: 'function', info: 'The named arguments.' },
    {
      name: 'filter',
      kind: 'function',
      info: 'Keeps the arguments a test accepts. Since 0.15.',
      params: [{ name: 'test', types: ['function'], positional: true }],
    },
    {
      name: 'map',
      kind: 'function',
      info: 'Applies a function to every argument. Since 0.15.',
      params: [{ name: 'mapper', types: ['function'], positional: true }],
    },
  ],
  array: [
    { name: 'len', kind: 'function', info: 'The number of items.' },
    {
      name: 'first',
      kind: 'function',
      info: 'The first item.',
      params: [{ name: 'default', types: ['any'] }],
    },
    {
      name: 'last',
      kind: 'function',
      info: 'The last item.',
      params: [{ name: 'default', types: ['any'] }],
    },
    {
      name: 'at',
      kind: 'function',
      info: 'The item at an index.',
      params: PARAMS_1,
    },
    {
      name: 'push',
      kind: 'function',
      info: 'Adds an item at the end.',
      params: [{ name: 'value', types: ['any'], positional: true }],
    },
    {
      name: 'pop',
      kind: 'function',
      info: 'Removes and returns the last item.',
    },
    {
      name: 'insert',
      kind: 'function',
      info: 'Inserts an item at an index.',
      params: [
        { name: 'index', types: ['int'], positional: true },
        { name: 'value', types: ['any'], positional: true },
      ],
    },
    {
      name: 'remove',
      kind: 'function',
      info: 'Removes and returns the item at an index.',
      params: PARAMS_1,
    },
    {
      name: 'slice',
      kind: 'function',
      info: 'The part between two indices.',
      params: PARAMS_2,
    },
    {
      name: 'contains',
      kind: 'function',
      info: 'Whether a value is in the array.',
      params: [{ name: 'value', types: ['any'], positional: true }],
    },
    {
      name: 'find',
      kind: 'function',
      info: 'The first item a test accepts.',
      params: PARAMS_3,
    },
    {
      name: 'position',
      kind: 'function',
      info: 'The index of the first item a test accepts.',
      params: PARAMS_3,
    },
    {
      name: 'filter',
      kind: 'function',
      info: 'Keeps the items a test accepts.',
      params: [{ name: 'test', types: ['function'], positional: true }],
    },
    {
      name: 'map',
      kind: 'function',
      info: 'Applies a function to every item.',
      params: [{ name: 'mapper', types: ['function'], positional: true }],
    },
    {
      name: 'enumerate',
      kind: 'function',
      info: 'Pairs each item with its index.',
      params: [{ name: 'start', types: ['int'] }],
    },
    {
      name: 'zip',
      kind: 'function',
      info: 'Combines arrays item by item.',
      params: [
        { name: 'exact', types: ['bool'], values: ['true', 'false'] },
        { name: 'others', types: ['array'], positional: true },
      ],
    },
    {
      name: 'fold',
      kind: 'function',
      info: 'Folds all items into one value from a start value.',
      params: [
        { name: 'init', types: ['any'], positional: true },
        { name: 'folder', types: ['function'], positional: true },
      ],
    },
    {
      name: 'sum',
      kind: 'function',
      info: 'The sum of the items.',
      params: [{ name: 'default', types: ['any'] }],
    },
    {
      name: 'product',
      kind: 'function',
      info: 'The product of the items.',
      params: [{ name: 'default', types: ['any'] }],
    },
    {
      name: 'any',
      kind: 'function',
      info: 'Whether a test accepts some item.',
      params: [{ name: 'test', types: ['function'], positional: true }],
    },
    {
      name: 'all',
      kind: 'function',
      info: 'Whether a test accepts every item.',
      params: [{ name: 'test', types: ['function'], positional: true }],
    },
    { name: 'flatten', kind: 'function', info: 'Removes nested arrays.' },
    { name: 'rev', kind: 'function', info: 'The items in reverse order.' },
    {
      name: 'split',
      kind: 'function',
      info: 'Splits at a value.',
      params: [{ name: 'at', types: ['any'], positional: true }],
    },
    {
      name: 'join',
      kind: 'function',
      info: 'Joins the items into one value.',
      params: [
        { name: 'separator', types: ['any'], positional: true },
        { name: 'last', types: ['any'] },
        { name: 'default', types: ['any'] },
      ],
    },
    {
      name: 'intersperse',
      kind: 'function',
      info: 'Puts a separator between the items.',
      params: [{ name: 'separator', types: ['any'], positional: true }],
    },
    {
      name: 'chunks',
      kind: 'function',
      info: 'Cuts into groups of a given size.',
      params: [
        { name: 'chunk-size', types: ['int'], positional: true },
        { name: 'exact', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'windows',
      kind: 'function',
      info: 'Every run of neighbours of a given size.',
      params: [{ name: 'window-size', types: ['int'], positional: true }],
    },
    {
      name: 'sorted',
      kind: 'function',
      info: 'The items in order.',
      params: [
        { name: 'key', types: ['function'] },
        { name: 'by', types: ['function'] },
      ],
    },
    {
      name: 'dedup',
      kind: 'function',
      info: 'Removes duplicate items.',
      params: [{ name: 'key', types: ['function'] }],
    },
    {
      name: 'to-dict',
      kind: 'function',
      info: 'Turns pairs into a dictionary.',
    },
    {
      name: 'reduce',
      kind: 'function',
      info: 'Folds the items into one value.',
      params: [{ name: 'reducer', types: ['function'], positional: true }],
    },
  ],
  bytes: [
    { name: 'len', kind: 'function', info: 'The number of bytes.' },
    {
      name: 'at',
      kind: 'function',
      info: 'The byte at an index.',
      params: PARAMS_1,
    },
    {
      name: 'slice',
      kind: 'function',
      info: 'The part between two indices.',
      params: PARAMS_2,
    },
  ],
  content: [
    {
      name: 'func',
      kind: 'function',
      info: 'The element function that made this content.',
    },
    {
      name: 'has',
      kind: 'function',
      info: 'Whether the content has a field.',
      params: [{ name: 'field', types: ['str'], positional: true }],
    },
    {
      name: 'at',
      kind: 'function',
      info: 'The value of a field.',
      params: [
        { name: 'field', types: ['str'], positional: true },
        { name: 'default', types: ['any'] },
      ],
    },
    { name: 'fields', kind: 'function', info: 'All fields as a dictionary.' },
    {
      name: 'location',
      kind: 'function',
      info: 'Where the content is in the document.',
    },
  ],
  datetime: [
    {
      name: 'display',
      kind: 'function',
      info: 'Formats the date or time as text.',
      params: [
        {
          name: 'pattern',
          types: ['str', 'auto'],
          values: [
            '"[year]-[month]-[day]"',
            '"[day].[month].[year]"',
            '"[month repr:long] [day], [year]"',
            '"[hour]:[minute]:[second]"',
            'auto',
          ],
          positional: true,
        },
      ],
    },
    { name: 'year', kind: 'function', info: 'The year.' },
    { name: 'month', kind: 'function', info: 'The month.' },
    {
      name: 'weekday',
      kind: 'function',
      info: 'The day of the week, Monday is 1.',
    },
    { name: 'day', kind: 'function', info: 'The day of the month.' },
    { name: 'hour', kind: 'function', info: 'The hour.' },
    { name: 'minute', kind: 'function', info: 'The minute.' },
    { name: 'second', kind: 'function', info: 'The second.' },
    { name: 'ordinal', kind: 'function', info: 'The day of the year.' },
  ],
  dictionary: [
    { name: 'len', kind: 'function', info: 'The number of pairs.' },
    {
      name: 'at',
      kind: 'function',
      info: 'The value of a key.',
      params: PARAMS_4,
    },
    {
      name: 'insert',
      kind: 'function',
      info: 'Sets the value of a key.',
      params: [
        { name: 'key', types: ['str'], positional: true },
        { name: 'value', types: ['any'], positional: true },
      ],
    },
    {
      name: 'remove',
      kind: 'function',
      info: 'Removes a key and returns its value.',
      params: PARAMS_4,
    },
    { name: 'keys', kind: 'function', info: 'All keys.' },
    { name: 'values', kind: 'function', info: 'All values.' },
    { name: 'pairs', kind: 'function', info: 'All key and value pairs.' },
    {
      name: 'filter',
      kind: 'function',
      info: 'Keeps the pairs a test accepts. Since 0.15.',
      params: [{ name: 'test', types: ['function'], positional: true }],
    },
    {
      name: 'map',
      kind: 'function',
      info: 'Applies a function to every pair. Since 0.15.',
      params: [{ name: 'mapper', types: ['function'], positional: true }],
    },
  ],
  duration: [
    { name: 'seconds', kind: 'function', info: 'The length in seconds.' },
    { name: 'minutes', kind: 'function', info: 'The length in minutes.' },
    { name: 'hours', kind: 'function', info: 'The length in hours.' },
    { name: 'days', kind: 'function', info: 'The length in days.' },
    { name: 'weeks', kind: 'function', info: 'The length in weeks.' },
  ],
  float: [
    { name: 'is-nan', kind: 'function', info: 'Whether this is not a number.' },
    {
      name: 'is-infinite',
      kind: 'function',
      info: 'Whether this is infinite.',
    },
    { name: 'signum', kind: 'function', info: 'The sign of the number.' },
    {
      name: 'to-bytes',
      kind: 'function',
      info: 'Writes the float as bytes.',
      params: PARAMS_5,
    },
  ],
  function: [
    {
      name: 'with',
      kind: 'function',
      info: 'The function with some arguments filled in.',
    },
    {
      name: 'where',
      kind: 'function',
      info: 'Selects elements with these fields.',
    },
  ],
  int: [
    {
      name: 'signum',
      kind: 'function',
      info: 'The sign of the number: -1, 0 or 1.',
    },
    { name: 'bit-not', kind: 'function', info: 'Inverts every bit.' },
    {
      name: 'bit-and',
      kind: 'function',
      info: 'Bitwise AND.',
      params: [{ name: 'rhs', types: ['int'], positional: true }],
    },
    {
      name: 'bit-or',
      kind: 'function',
      info: 'Bitwise OR.',
      params: [{ name: 'rhs', types: ['int'], positional: true }],
    },
    {
      name: 'bit-xor',
      kind: 'function',
      info: 'Bitwise XOR.',
      params: [{ name: 'rhs', types: ['int'], positional: true }],
    },
    {
      name: 'bit-lshift',
      kind: 'function',
      info: 'Shifts the bits to the left.',
      params: [{ name: 'shift', types: ['int'], positional: true }],
    },
    {
      name: 'bit-rshift',
      kind: 'function',
      info: 'Shifts the bits to the right.',
      params: [
        { name: 'shift', types: ['int'], positional: true },
        { name: 'logical', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'to-bytes',
      kind: 'function',
      info: 'Writes the number as bytes.',
      params: PARAMS_5,
    },
  ],
  selector: [
    {
      name: 'or',
      kind: 'function',
      info: 'Matches any of the selectors.',
      params: [{ name: 'others', types: ['selector'], positional: true }],
    },
    {
      name: 'and',
      kind: 'function',
      info: 'Matches all of the selectors.',
      params: [{ name: 'others', types: ['selector'], positional: true }],
    },
    {
      name: 'before',
      kind: 'function',
      info: 'Only matches before another element.',
      params: [
        {
          name: 'end',
          types: ['label', 'selector', 'location', 'function'],
          positional: true,
        },
        { name: 'inclusive', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'after',
      kind: 'function',
      info: 'Only matches after another element.',
      params: [
        {
          name: 'start',
          types: ['label', 'selector', 'location', 'function'],
          positional: true,
        },
        { name: 'inclusive', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'within',
      kind: 'function',
      info: 'Only matches inside another element. Since 0.15.',
      params: [
        {
          name: 'ancestor',
          types: ['label', 'selector', 'location', 'function'],
          positional: true,
        },
      ],
    },
  ],
  str: [
    { name: 'len', kind: 'function', info: 'Length in UTF-8 bytes.' },
    {
      name: 'first',
      kind: 'function',
      info: 'The first grapheme cluster.',
      params: [{ name: 'default', types: ['str'] }],
    },
    {
      name: 'last',
      kind: 'function',
      info: 'The last grapheme cluster.',
      params: [{ name: 'default', types: ['str'] }],
    },
    {
      name: 'at',
      kind: 'function',
      info: 'The grapheme cluster at a byte index.',
      params: PARAMS_1,
    },
    {
      name: 'slice',
      kind: 'function',
      info: 'The part between two byte indices.',
      params: PARAMS_2,
    },
    {
      name: 'clusters',
      kind: 'function',
      info: 'The grapheme clusters as an array.',
    },
    {
      name: 'codepoints',
      kind: 'function',
      info: 'The code points as an array.',
    },
    {
      name: 'normalize',
      kind: 'function',
      info: 'Puts the text into a Unicode normal form. Since 0.14.',
      params: [
        {
          name: 'form',
          types: ['str'],
          values: ['"nfc"', '"nfd"', '"nfkc"', '"nfkd"'],
        },
      ],
    },
    {
      name: 'contains',
      kind: 'function',
      info: 'Whether the pattern occurs.',
      params: PARAMS_6,
    },
    {
      name: 'starts-with',
      kind: 'function',
      info: 'Whether the string begins with the pattern.',
      params: PARAMS_6,
    },
    {
      name: 'ends-with',
      kind: 'function',
      info: 'Whether the string ends with the pattern.',
      params: PARAMS_6,
    },
    {
      name: 'find',
      kind: 'function',
      info: 'The first match of the pattern.',
      params: PARAMS_6,
    },
    {
      name: 'position',
      kind: 'function',
      info: 'The index of the first match.',
      params: PARAMS_6,
    },
    {
      name: 'match',
      kind: 'function',
      info: 'Details of the first match.',
      params: PARAMS_6,
    },
    {
      name: 'matches',
      kind: 'function',
      info: 'Details of every match.',
      params: PARAMS_6,
    },
    {
      name: 'replace',
      kind: 'function',
      info: 'Replaces matches of a pattern.',
      params: [
        { name: 'pattern', types: ['str', 'regex'], positional: true },
        { name: 'replacement', types: ['str', 'function'], positional: true },
        { name: 'count', types: ['int'] },
      ],
    },
    {
      name: 'trim',
      kind: 'function',
      info: 'Removes a pattern or spaces at the ends.',
      params: [
        { name: 'pattern', types: ['str', 'regex'], positional: true },
        { name: 'at', types: ['alignment'], values: ['start', 'end'] },
        { name: 'repeat', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'split',
      kind: 'function',
      info: 'Splits at spaces or at a pattern.',
      params: PARAMS_6,
    },
    { name: 'rev', kind: 'function', info: 'The text in reverse order.' },
  ],
  version: [
    {
      name: 'at',
      kind: 'function',
      info: 'A part of the version.',
      params: [{ name: 'index', types: ['int'], positional: true }],
    },
  ],
  counter: [
    { name: 'get', kind: 'function', info: 'The value at the current place.' },
    {
      name: 'display',
      kind: 'function',
      info: 'Shows the value with a numbering.',
      params: [
        {
          name: 'numbering',
          types: ['str', 'function', 'auto'],
          values: VALUES_1,
          positional: true,
        },
        {
          name: 'at',
          types: ['label', 'selector', 'location', 'function', 'auto'],
          values: ['auto'],
        },
        { name: 'both', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    {
      name: 'at',
      kind: 'function',
      info: 'The value at another place.',
      params: PARAMS_7,
    },
    {
      name: 'final',
      kind: 'function',
      info: 'The value at the end of the document.',
    },
    {
      name: 'step',
      kind: 'function',
      info: 'Increases the counter by one.',
      params: [{ name: 'level', types: ['int'] }],
    },
    {
      name: 'update',
      kind: 'function',
      info: 'Changes the value.',
      params: [
        {
          name: 'update',
          types: ['int', 'array', 'function'],
          positional: true,
        },
      ],
    },
  ],
  location: [
    { name: 'page', kind: 'function', info: 'The page number there.' },
    {
      name: 'position',
      kind: 'function',
      info: 'The page and coordinates there.',
    },
    {
      name: 'page-numbering',
      kind: 'function',
      info: 'The page numbering there.',
    },
  ],
  state: [
    { name: 'get', kind: 'function', info: 'The value at the current place.' },
    {
      name: 'at',
      kind: 'function',
      info: 'The value at another place.',
      params: PARAMS_7,
    },
    {
      name: 'final',
      kind: 'function',
      info: 'The value at the end of the document.',
    },
    {
      name: 'update',
      kind: 'function',
      info: 'Changes the value.',
      params: [{ name: 'update', types: ['any'], positional: true }],
    },
  ],
  angle: [
    { name: 'rad', kind: 'function', info: 'The angle in radians.' },
    { name: 'deg', kind: 'function', info: 'The angle in degrees.' },
  ],
  length: [
    { name: 'pt', kind: 'function', info: 'The length in points.' },
    { name: 'mm', kind: 'function', info: 'The length in millimetres.' },
    { name: 'cm', kind: 'function', info: 'The length in centimetres.' },
    { name: 'inches', kind: 'function', info: 'The length in inches.' },
    {
      name: 'to-absolute',
      kind: 'function',
      info: 'Resolves em units with the current font size.',
    },
    { name: 'abs', kind: 'constant', info: 'The absolute part.' },
    {
      name: 'em',
      kind: 'constant',
      info: 'The part relative to the font size.',
    },
  ],
  color: [
    {
      name: 'components',
      kind: 'function',
      info: 'The components of the color.',
      params: [{ name: 'alpha', types: ['bool'], values: ['true', 'false'] }],
    },
    { name: 'space', kind: 'function', info: 'The color space.' },
    { name: 'to-hex', kind: 'function', info: 'The color as a hex string.' },
    {
      name: 'lighten',
      kind: 'function',
      info: 'A lighter color.',
      params: [{ name: 'factor', types: ['ratio'], positional: true }],
    },
    {
      name: 'darken',
      kind: 'function',
      info: 'A darker color.',
      params: [{ name: 'factor', types: ['ratio'], positional: true }],
    },
    {
      name: 'saturate',
      kind: 'function',
      info: 'A more saturated color.',
      params: [{ name: 'factor', types: ['ratio'], positional: true }],
    },
    {
      name: 'desaturate',
      kind: 'function',
      info: 'A less saturated color.',
      params: [{ name: 'factor', types: ['ratio'], positional: true }],
    },
    {
      name: 'negate',
      kind: 'function',
      info: 'The opposite color.',
      params: [
        { name: 'space', types: ['function', 'auto'], values: VALUES_2 },
      ],
    },
    {
      name: 'rotate',
      kind: 'function',
      info: 'Turns the hue.',
      params: [
        { name: 'angle', types: ['angle'], positional: true },
        {
          name: 'space',
          types: ['function'],
          values: ['oklch', 'color.hsl', 'color.hsv'],
        },
      ],
    },
    {
      name: 'mix',
      kind: 'function',
      info: 'Mixes colors.',
      params: [
        { name: 'colors', types: ['color', 'array'], positional: true },
        { name: 'space', types: ['function', 'auto'], values: VALUES_2 },
      ],
    },
    {
      name: 'transparentize',
      kind: 'function',
      info: 'A more transparent color.',
      params: [{ name: 'scale', types: ['ratio'], positional: true }],
    },
    {
      name: 'opacify',
      kind: 'function',
      info: 'A more opaque color.',
      params: [{ name: 'scale', types: ['ratio'], positional: true }],
    },
    {
      name: 'tint',
      kind: 'function',
      info: 'A tint of the spot color.',
      params: [{ name: 'value', types: ['ratio'], positional: true }],
    },
  ],
  gradient: [
    {
      name: 'sharp',
      kind: 'function',
      info: 'Turns a gradient into hard steps.',
      params: [
        { name: 'steps', types: ['int'], positional: true },
        { name: 'smoothness', types: ['ratio'] },
      ],
    },
    {
      name: 'repeat',
      kind: 'function',
      info: 'Repeats the gradient.',
      params: [
        { name: 'repetitions', types: ['int'], positional: true },
        { name: 'mirror', types: ['bool'], values: ['true', 'false'] },
      ],
    },
    { name: 'kind', kind: 'function', info: 'The kind of gradient.' },
    { name: 'stops', kind: 'function', info: 'The color stops.' },
    { name: 'space', kind: 'function', info: 'The space the colors mix in.' },
    {
      name: 'relative',
      kind: 'function',
      info: 'What the gradient is relative to.',
    },
    { name: 'angle', kind: 'function', info: 'The angle.' },
    { name: 'center', kind: 'function', info: 'The center. Since 0.13.' },
    { name: 'radius', kind: 'function', info: 'The radius. Since 0.13.' },
    {
      name: 'focal-center',
      kind: 'function',
      info: 'The center of the focal circle. Since 0.13.',
    },
    {
      name: 'focal-radius',
      kind: 'function',
      info: 'The radius of the focal circle. Since 0.13.',
    },
    {
      name: 'sample',
      kind: 'function',
      info: 'The color at a position.',
      params: [{ name: 't', types: ['ratio', 'angle'], positional: true }],
    },
    {
      name: 'samples',
      kind: 'function',
      info: 'The colors at several positions.',
      params: [{ name: 'ts', types: ['ratio', 'angle'], positional: true }],
    },
  ],
  stroke: [
    { name: 'paint', kind: 'constant', info: 'The color or gradient.' },
    { name: 'thickness', kind: 'constant', info: 'The width of the line.' },
    { name: 'cap', kind: 'constant', info: 'The shape of the line ends.' },
    { name: 'join', kind: 'constant', info: 'The shape of the corners.' },
    { name: 'dash', kind: 'constant', info: 'The dash pattern.' },
    {
      name: 'miter-limit',
      kind: 'constant',
      info: 'The limit for sharp corners.',
    },
  ],
  alignment: [
    { name: 'x', kind: 'constant', info: 'The horizontal part.' },
    { name: 'y', kind: 'constant', info: 'The vertical part.' },
  ],
  relative: [
    { name: 'length', kind: 'constant', info: 'The length part.' },
    { name: 'ratio', kind: 'constant', info: 'The ratio part.' },
  ],
}
