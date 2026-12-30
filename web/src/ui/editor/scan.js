// A small reader for script source: tokens for colouring, the places where a statement starts (for the
// line timer), unmatched brackets, and hints about code that runs but computes the wrong thing.
// It never runs or compiles the source.

const WORDS = new Set('break case catch class const continue debugger default delete do else extends finally for function if in instanceof let new of return static super switch this throw try typeof var void while with yield async await true false null undefined NaN Infinity'.split(' '));
const NOT_VALUE = new Set('break case catch class const continue debugger default delete do else extends finally for function if in instanceof let new of return static switch throw try typeof var void while with yield async await'.split(' '));
const REGEX_AFTER = new Set('return typeof case in of delete void throw new else do instanceof yield await'.split(' '));
const NEVER_STARTS = new Set('else catch finally while case default in of instanceof'.split(' ')), CONTROL = new Set(['if', 'for', 'while', 'with', 'catch']);
const PUNCT = /=>|\.\.\.|\?\.|\?\?=?|\*\*=?|&&=?|\|\|=?|[=!]==?|<<=?|>>>?=?|[<>+\-*/%&|^]=|\+\+|--|[\s\S]/y;
const CLOSES = { ')': '(', ']': '[', '}': '{' };

/** { tokens: [{type, text, start, line}], starts: [{at, line}], error: {line, message} | null } */
export function scan(code) {
  const tokens = [], starts = [], root = { kind: 'block', at: -1 }, stack = [root];
  let i = 0, line = 1, prev = null, newline = false, error = null;
  const fail = (n, message) => { error ||= { line: n, message }; }, top = () => stack[stack.length - 1];
  const push = (type, end, significant = true) => {
    const t = { type, text: code.slice(i, end), start: i, line, first: newline }; tokens.push(t); for (const c of t.text) if (c === '\n') line++; i = end;
    if (significant) { newline = false; prev = t; } else if (t.text.includes('\n')) newline = true; return t;
  };
  const template = from => { // reads text up to the closing backtick or the next ${
    let j = from; while (j < code.length) { if (code[j] === '\\') j += 2; else if (code[j] === '`') return push('string', j + 1); else if (code[j] === '$' && code[j + 1] === '{') { const t = push('string', j + 2); stack.push({ kind: 'template', at: t.start, line: t.line, ch: '${' }); return t; } else j++; }
    fail(line, 'A ` string is never closed'); return push('string', code.length);
  };
  const statement = (type, text) => {
    const lv = top(); if (lv.kind !== 'block' || NEVER_STARTS.has(text) || text === '}' || text === ';') return false;
    if (!prev || prev === lv.token || prev.text === ';' && prev.type === 'punct' || prev.ends) return true;
    const value = prev.type === 'number' || prev.type === 'string' || prev.type === 'regex' || prev.type === 'name' || (prev.type === 'word' && !NOT_VALUE.has(prev.text)) || prev.text === ']' || prev.text === '}' || (prev.text === ')' && !CONTROL.has(prev.header));
    return newline && value && (type === 'name' || type === 'word');
  };
  while (i < code.length) {
    const c = code[i], n = code[i + 1];
    if (/\s/.test(c)) { if (c === '\n') { line++; newline = true; } i++; continue; }
    if (c === '/' && n === '/') { const e = code.indexOf('\n', i); push('comment', e < 0 ? code.length : e, false); continue; }
    if (c === '/' && n === '*') { const e = code.indexOf('*/', i + 2); if (e < 0) fail(line, 'A comment is never closed'); push('comment', e < 0 ? code.length : e + 2, false); continue; }
    if (c === '}' && top().kind === 'template') { stack.pop(); template(i + 1); continue; }
    const name = /[A-Za-z_$\u0080-\uffff]/.test(c) ? /[\w$\u0080-\uffff]+/y : null; let type = 'punct', end = i + 1;
    if (name) { name.lastIndex = i; end = i + name.exec(code)[0].length; type = WORDS.has(code.slice(i, end)) && prev?.text !== '.' && prev?.text !== '?.' ? 'word' : 'name'; }
    else if (/\d/.test(c) || (c === '.' && /\d/.test(n || ''))) { const r = /0[xob][\da-f_]+n?|(?:\d[\d_]*)?\.?\d*(?:e[+-]?\d+)?n?/iy; r.lastIndex = i; end = i + Math.max(1, r.exec(code)[0].length); type = 'number'; }
    else if (c === '"' || c === "'") {
      let j = i + 1; while (j < code.length && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1;
      if (code[j] !== c) { fail(line, `A ${c} string is never closed`); end = Math.min(j, code.length); } else end = j + 1; type = 'string';
    } else if (c === '/' && (!prev || prev.type === 'punct' && !')]}'.includes(prev.text) || prev.type === 'word' && REGEX_AFTER.has(prev.text))) {
      let j = i + 1, cls = false; while (j < code.length && code[j] !== '\n' && (cls || code[j] !== '/')) { if (code[j] === '\\') j++; else if (code[j] === '[') cls = true; else if (code[j] === ']') cls = false; j++; }
      if (code[j] === '/') { j++; while (/[a-z]/.test(code[j] || '')) j++; end = j; type = 'regex'; }
    } else if (c !== '`') { PUNCT.lastIndex = i; end = i + PUNCT.exec(code)[0].length; }
    const text = code.slice(i, end), begins = statement(c === '`' ? 'string' : type, text), lv = top(), before = prev;
    if (begins) starts.push({ at: i, line });
    if (c === '`') { template(i + 1); continue; }
    if (type === 'word' && text === 'function') lv.decl = begins || (before?.text === 'async' && lv.asyncStart === before);
    if (type === 'word' && text === 'class') lv.cls = begins ? 'decl' : 'expr';
    const tok = push(type, end); if (type === 'word' && text === 'async' && begins) lv.asyncStart = tok;
    if (type !== 'punct') continue;
    if (text === '(' || text === '[') stack.push({ kind: text === '(' ? 'paren' : 'bracket', ch: text, line: tok.line, header: before?.type === 'word' ? before.text : before?.text });
    else if (text === '{') {
      let kind = 'object', ends = false; const b = before?.text;
      if (lv.cls) { kind = 'class'; ends = lv.cls === 'decl'; lv.cls = null; }
      else if (begins) { kind = 'block'; ends = true; }
      else if (b === ')') { kind = before.header === 'switch' ? 'switch' : 'block'; ends = lv.kind === 'block' && (CONTROL.has(before.header) || before.header === 'switch' || !!lv.decl); lv.decl = false; }
      else if (b === '=>') kind = 'block';
      else if (before?.type === 'word' && ['else', 'do', 'try', 'finally', 'catch'].includes(b)) { kind = 'block'; ends = true; }
      stack.push({ kind, ends, ch: '{', token: tok, line: tok.line });
    } else if (CLOSES[text]) {
      const open = top(); if (open.ch !== CLOSES[text]) { fail(tok.line, open.ch ? `${text} does not match the ${open.ch} on line ${open.line}` : `${text} has nothing to close`); if (open !== root) stack.pop(); } else { stack.pop(); tok.header = open.header; tok.ends = open.ends; }
    }
  }
  if (!error && stack.length > 1) fail(top().line, `${top().ch} is never closed`);
  return { tokens, starts, error };
}

/** The source with a timer call before every statement, on the same lines. */
export function instrument(code, call = '$line') { let out = '', at = 0; for (const s of scan(code).starts) { out += code.slice(at, s.at) + `${call}(${s.line});`; at = s.at; } return out + code.slice(at); }

const HINTS = [
  [/\[\s*[A-Za-z_$][\w$]*\s*\+\s*(?:\d+|[A-Za-z_$][\w$]*)\s*\]/g, m => `${m} may read a later bar. On a live chart that bar does not exist yet.`],
  [/\bMath\s*\.\s*random\b/g, () => 'Math.random gives a different result on every run.'],
  [/\bDate\s*\.\s*now\b|\bnew\s+Date\s*\(\s*\)/g, () => 'The current time makes past bars change. Use the time of the bar.'],
  [/\.\s*sort\s*\(\s*\)/g, () => 'sort() without a rule sorts numbers as text: 10 comes before 9. Use sort((a, b) => a - b).'],
  [/\b(?:if|while)\s*\(\s*[\w$.[\]]+\s*=(?![=>])/g, () => 'This sets a value instead of comparing. Use === to compare.'],
  [/[=!]==?\s*NaN\b|\bNaN\s*[=!]==?/g, () => 'A comparison with NaN is never true. Use Number.isNaN().'],
];
/** Things that run but usually give a wrong result: [{line, text}]. Comments and strings are ignored. */
export function hints(code) {
  let masked = code; for (const t of scan(code).tokens) if (['comment', 'string', 'regex'].includes(t.type)) masked = masked.slice(0, t.start) + t.text.replace(/[^\n]/g, ' ') + masked.slice(t.start + t.text.length);
  const out = []; for (const [re, say] of HINTS) for (const m of masked.matchAll(re)) out.push({ line: masked.slice(0, m.index).split('\n').length, text: say(m[0]) }); return out.sort((a, b) => a.line - b.line);
}
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** Coloured source as HTML. Everything from the source is escaped. */
export function highlight(code) { let out = '', at = 0; for (const t of scan(code).tokens) { out += esc(code.slice(at, t.start)); const cls = { comment: 'tk-c', string: 'tk-s', regex: 'tk-s', number: 'tk-n', word: 'tk-w' }[t.type]; out += cls ? `<span class="${cls}">${esc(t.text)}</span>` : esc(t.text); at = t.start + t.text.length; } return out + esc(code.slice(at)); }
