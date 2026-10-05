/*
 * A small TypeScript scanner for the static unit test (test/unit/no-hardcoded-units.test.ts). Not a parser: it tells code from comments,
 * strings, template text and regex literals well enough to count a few patterns without counting words in comments.
 * `/` is a regex literal where an operand cannot precede it (after an operator, a bracket, `,`, `;` or a keyword such as `return`) and a
 * division everywhere else: `!/re/` is a regex, `x! / 2` (a non-null assertion) a division.
 */

export interface Scanned {
  /** the source with comments removed and the text of strings, templates and regex literals blanked; `${}` expressions stay code; line numbers kept */
  code: string;
  /** the text of every string literal and of every chunk of a template literal */
  strings: { line: number; value: string }[];
  /** false when the scanner ended inside a string, template or comment: it lost track and the counts cannot be trusted */
  clean: boolean;
}

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'new', 'else', 'do', 'instanceof', 'yield', 'await']);
const REGEX_AFTER_CHAR = '(,=:[!&|?{};+-*%<>~^';
const isIdent = (c: string) => /[\w$]/.test(c);

type Frame = { kind: 'template'; chunk: string; line: number } | { kind: 'expr'; depth: number };

export function scan(src: string): Scanned {
  let code = '';
  const strings: Scanned['strings'] = [];
  const stack: Frame[] = [];
  let line = 1;
  let i = 0;
  let prev = ''; // the last significant (non-blank) character of code, to tell a regex from a division
  let clean = true;
  const n = src.length;

  while (i < n) {
    const top = stack[stack.length - 1];
    const c = src[i]!;

    if (top?.kind === 'template') {
      if (c === '\\') {
        top.chunk += src.slice(i, i + 2);
        code += src[i + 1] === '\n' ? ' \n' : '  ';
        if (src[i + 1] === '\n') line += 1;
        i += 2;
      } else if (c === '`') {
        strings.push({ line: top.line, value: top.chunk });
        stack.pop();
        code += '`';
        prev = '`';
        i += 1;
      } else if (c === '$' && src[i + 1] === '{') {
        strings.push({ line: top.line, value: top.chunk });
        stack.push({ kind: 'expr', depth: 0 });
        code += '${';
        prev = '{';
        i += 2;
      } else {
        top.chunk += c;
        code += c === '\n' ? '\n' : ' ';
        if (c === '\n') line += 1;
        i += 1;
      }
      continue;
    }

    if (c === '\n') {
      code += c;
      line += 1;
      i += 1;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      code += c;
      i += 1;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i += 1;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) clean = false;
      const stop = end === -1 ? n : end + 2;
      for (const ch of src.slice(i, stop)) {
        if (ch === '\n') {
          code += '\n';
          line += 1;
        }
      }
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      while (j < n && src[j] !== c && src[j] !== '\n') {
        const step = src[j] === '\\' ? 2 : 1;
        value += src.slice(j, j + step);
        j += step;
      }
      if (src[j] === c) {
        strings.push({ line, value });
        code += c + ' '.repeat(value.length) + c;
        prev = c;
        i = j + 1;
      } else {
        clean = false; // a quote that never closes on its line: not a string, the scanner is lost
        code += c;
        i += 1;
      }
    } else if (c === '`') {
      stack.push({ kind: 'template', chunk: '', line });
      code += '`';
      prev = '`';
      i += 1;
    } else if (top?.kind === 'expr' && c === '{') {
      top.depth += 1;
      code += c;
      prev = c;
      i += 1;
    } else if (top?.kind === 'expr' && c === '}') {
      if (top.depth > 0) top.depth -= 1;
      else {
        stack.pop();
        const tpl = stack[stack.length - 1];
        if (tpl?.kind === 'template') {
          tpl.chunk = '';
          tpl.line = line;
        }
      }
      code += c;
      prev = c;
      i += 1;
    } else if (c === '/') {
      const tail = code.slice(-24).trimEnd();
      const word = /[A-Za-z_$][\w$]*$/.exec(tail)?.[0] ?? '';
      const nonNull = prev === '!' && /[\w$)\]]/.test(tail.slice(-2, -1)); // `x! / 2`, not `!/re/`
      const regexStarts = !nonNull && (prev === '' || REGEX_AFTER_CHAR.includes(prev) || (isIdent(prev) && REGEX_AFTER_WORD.has(word)));
      let end = -1;
      if (regexStarts) {
        let j = i + 1;
        let inClass = false;
        while (j < n && src[j] !== '\n') {
          const ch = src[j]!;
          if (ch === '\\') j += 1;
          else if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) break;
          j += 1;
        }
        if (src[j] === '/') {
          end = j + 1;
          while (end < n && /[a-z]/.test(src[end]!)) end += 1; // flags
        }
      }
      if (end === -1) {
        code += c;
        prev = c;
        i += 1;
      } else {
        code += ' '.repeat(end - i);
        prev = ')'; // a regex literal is an operand: a `/` after it is a division
        i = end;
      }
    } else {
      code += c;
      prev = c;
      i += 1;
    }
  }
  if (stack.length > 0) clean = false;
  return { code, strings, clean };
}

export type UnitRule = 'rawFactor' | 'factorSymbol' | 'unitLabel' | 'unitsRead';
export interface Hit { rule: UnitRule; line: number; text: string }

/** 18.0, 18.016, 18.0182, 18.01559: any literal that looks like the mg/dL per mmol/L factor */
const FACTOR_LITERAL = /(?<![\w.$])18\.0\d*(?![\w$])/g;
/** a bare 18 counts only as a multiplier or divisor (`x / 18`), not as a length or a count */
const BARE_18 = /(?<![\w.$])18(?![\w.$])/g;
const FACTOR_SYMBOL = /\b(?:MGDL_PER_MMOL|MMOL_TO_MGDL)\b/g;
/** a copy of the rule that reads the unit of a person out of the settings JSON */
const UNITS_READ = /(?:instanceSettings|\bsettings)\??\.units\b/g;
/** the display labels, exact case: 'mg/dl' and 'mmol' are protocol values, 'mmol/l' is the unit of ketones */
const UNIT_LABEL = /mg\/dL|mmol\/L/g;

/**
 * The places a later step has to clean up, per rule:
 * - rawFactor: a numeric conversion factor in code (only glucose-units.ts may hold it);
 * - factorSymbol: the factor used by name outside the module (should become a call of its functions);
 * - unitLabel: a display label "mg/dL" or "mmol/L" inside a string or template (labels belong to the i18n layer);
 * - unitsRead: a copy of the "unit of a person from settings" rule (one `personUnits` is planned).
 */
export function findHits(src: string): { hits: Hit[]; clean: boolean } {
  const { code, strings, clean } = scan(src);
  const hits: Hit[] = [];
  code.split('\n').forEach((text, idx) => {
    const line = idx + 1;
    const snippet = text.trim().slice(0, 140);
    for (const _ of text.matchAll(FACTOR_LITERAL)) hits.push({ rule: 'rawFactor', line, text: snippet });
    for (const m of text.matchAll(BARE_18)) {
      const before = text.slice(0, m.index).trimEnd().slice(-1);
      const after = text.slice(m.index + 2).trimStart().charAt(0);
      if (before === '*' || before === '/' || after === '*' || after === '/') hits.push({ rule: 'rawFactor', line, text: snippet });
    }
    for (const _ of text.matchAll(FACTOR_SYMBOL)) hits.push({ rule: 'factorSymbol', line, text: snippet });
    for (const _ of text.matchAll(UNITS_READ)) hits.push({ rule: 'unitsRead', line, text: snippet });
  });
  for (const s of strings) for (const _ of s.value.matchAll(UNIT_LABEL)) hits.push({ rule: 'unitLabel', line: s.line, text: s.value.trim().slice(0, 140) });
  return { hits, clean };
}
