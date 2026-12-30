// Formula charts: a small parser and evaluator for sums, spreads, products and ratios of symbols.
// The text becomes a tree of plain arrays that evaluate() walks; nothing typed here is ever run as code.
//
//   formula = term { ("+" | "-") term }      term   = factor { ("*" | "/") factor }
//   factor  = [ "-" | "+" ] factor | number | symbol | "(" formula ")"
//
// Symbols are written as they are (NQ, EQ:SBIN) or in quotes when they hold a sign ("FUT:BAJAJ-AUTO").
const MAX_LENGTH = 200, MAX_SYMBOLS = 8, MAX_DEPTH = 32;
const PLAIN = /^[A-Z_][\w&]*(?::[\w&]+)?/i, NUMBER = /^(?:\d+\.?\d*|\.\d+)/;

export class FormulaError extends Error {}

function tokenize(text, known) {
  const names = known && [...known].map(String).sort((a, b) => b.length - a.length), out = [];
  for (let i = 0; i < text.length;) {
    const rest = text.slice(i), c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if ('+-*/()'.includes(c)) { out.push({ op: c }); i++; continue; }
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      if (end < 0) throw new FormulaError('A quote is not closed');
      const name = text.slice(i + 1, end).trim();
      if (!name) throw new FormulaError('A symbol name is empty');
      out.push({ symbol: name }); i = end + 1; continue;
    }
    const num = NUMBER.exec(rest);
    if (num && !/^[\w&.:]/.test(rest.slice(num[0].length))) { out.push({ number: +num[0], text: num[0] }); i += num[0].length; continue; }
    // a listed symbol may itself hold a sign: the longest listed name wins
    const upper = rest.toUpperCase();
    const listed = names?.find(n => upper.startsWith(n.toUpperCase()) && !/^[\w&:]/.test(rest.slice(n.length)));
    const plain = listed || PLAIN.exec(rest)?.[0];
    if (!plain) throw new FormulaError(`Unexpected "${c}"`);
    out.push({ symbol: plain }); i += plain.length;
  }
  return out;
}

/**
 * Parses `text` into { tree, symbols, text }, or throws a FormulaError with a message fit for the user.
 * `known` (optional) is the list of available symbols; without it, any well-formed name is accepted.
 */
export function parseFormula(text, known = null) {
  text = String(text ?? '').trim().replace(/^=/, '');
  if (!text.trim()) throw new FormulaError('Type a formula, such as NQ / GC');
  if (text.length > MAX_LENGTH) throw new FormulaError(`Use at most ${MAX_LENGTH} characters`);
  const tokens = tokenize(text, known), symbols = [], listed = known && new Map([...known].map(n => [String(n).toUpperCase(), String(n)]));
  let at = 0;
  const peek = () => tokens[at]?.op;
  const nested = depth => { if (depth > MAX_DEPTH) throw new FormulaError('Too many nested parts'); };
  function chain(ops, part, depth) {
    let left = part(depth);
    while (peek() && ops.includes(peek())) { const op = tokens[at++].op; left = [op, left, part(depth)]; }
    return left;
  }
  const sum = depth => { nested(depth); return chain('+-', product, depth); };
  const product = depth => chain('*/', factor, depth);
  function factor(depth) {
    nested(depth);
    const t = tokens[at++];
    if (!t) throw new FormulaError('The formula is not finished');
    if (t.op === '-') return ['neg', factor(depth + 1)];
    if (t.op === '+') return factor(depth + 1);
    if (t.op === '(') {
      const inner = sum(depth + 1);
      if (tokens[at++]?.op !== ')') throw new FormulaError('A bracket is not closed');
      return inner;
    }
    if (t.number != null) return ['num', t.number];
    if (t.symbol == null) throw new FormulaError(`Unexpected "${t.op}"`);
    const name = listed ? listed.get(t.symbol.toUpperCase()) : t.symbol.toUpperCase();
    if (!name) throw new FormulaError(`Unknown symbol ${t.symbol}`);
    t.symbol = name;
    if (!symbols.includes(name)) symbols.push(name);
    if (symbols.length > MAX_SYMBOLS) throw new FormulaError(`Use at most ${MAX_SYMBOLS} symbols`);
    return ['sym', symbols.indexOf(name)];
  }
  const tree = sum(0);
  if (at < tokens.length) throw new FormulaError(`Unexpected "${tokens[at].op ?? tokens[at].symbol ?? tokens[at].text}"`);
  if (symbols.length < 2) throw new FormulaError('Use at least two symbols');
  const quoted = name => PLAIN.exec(name)?.[0] === name ? name : name.includes('"') ? `'${name}'` : `"${name}"`;
  return { tree, symbols, text: tokens.map(t => t.op ?? t.text ?? quoted(t.symbol)).join('') };
}

/** Value of a parsed tree for one value per symbol. Not finite when a value is missing or a divisor is 0. */
export function evaluate(node, values) {
  switch (node[0]) {
    case 'num': return node[1];
    case 'sym': return values[node[1]] ?? NaN;
    case 'neg': return -evaluate(node[1], values);
    case '+': return evaluate(node[1], values) + evaluate(node[2], values);
    case '-': return evaluate(node[1], values) - evaluate(node[2], values);
    case '*': return evaluate(node[1], values) * evaluate(node[2], values);
    case '/': return evaluate(node[1], values) / evaluate(node[2], values);
    default: return NaN;
  }
}

/**
 * Bars of a formula from one ascending bar list per symbol, for the times at or after `since`.
 *  - A time that any symbol lacks gets no bar: nothing is carried forward or guessed.
 *  - Open and close are the formula of the opens and of the closes. Where the symbols stood between those two
 *    moments is not recorded together, so high and low are just the larger and smaller of them.
 *  - There is no traded size, so volume and delta are empty.
 */
export function formulaBars(tree, legs, since = -Infinity) {
  const out = [], at = legs.map(bars => { let i = bars.length; while (i > 0 && bars[i - 1].t >= since) i--; return i; });
  while (legs.every((bars, k) => at[k] < bars.length)) {
    const t = Math.max(...legs.map((bars, k) => bars[at[k]].t));
    let together = true;
    legs.forEach((bars, k) => { while (at[k] < bars.length && bars[at[k]].t < t) at[k]++; if (bars[at[k]]?.t !== t) together = false; });
    if (!together) continue;
    const row = legs.map((bars, k) => bars[at[k]++]);
    const o = evaluate(tree, row.map(b => b.o)), c = evaluate(tree, row.map(b => b.c));
    if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
    out.push({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: null, bv: null, sv: null, n: 0, fp: [],
      volumeAvailable: false, flowCoverage: 'unavailable', cvo: NaN, cvd: NaN });
  }
  return out;
}

/** Price step that shows about six significant digits of `value`: { tick, decimals }. */
export function formulaTick(value) {
  const digits = Number.isFinite(value) && value !== 0 ? Math.floor(Math.log10(Math.abs(value))) + 1 : 2;
  const decimals = Math.min(8, Math.max(0, 6 - digits));
  return { tick: Number((10 ** -decimals).toFixed(decimals)), decimals };
}

/** A formula chart is stored as its root: "=" and the formula text. */
export const isFormula = root => typeof root === 'string' && root.startsWith('=');
export const formulaRoot = (text, known) => '=' + parseFormula(text, known).text;
