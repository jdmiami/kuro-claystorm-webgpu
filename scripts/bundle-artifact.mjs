#!/usr/bin/env node
/**
 * Zero-dependency Single-File HTML Artifact Bundler for KURO: BLADESTORM
 *
 * - Reads index.html and src/styles/main.css
 * - Recursively discovers and orders all ES modules starting from src/main.js
 * - Transforms ES module import/export statements into a scoped __define / __require
 *   closure registry (preventing global-scope identifier collisions across files)
 * - Inlines <style> and <script> into dist/kuro-claystorm-webgpu.html
 * - Validates generated JS with new Function(bundledCode)
 * - Asserts zero external http:// or https:// URLs in the bundled HTML
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const INDEX_PATH = path.join(ROOT_DIR, 'index.html');
const ENTRY_MODULE = 'src/main.js';
const OUT_DIR = path.join(ROOT_DIR, 'dist');
const OUT_FILE = path.join(OUT_DIR, 'kuro-claystorm-webgpu.html');

const ALLOWED_XMLNS_URLS = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1999/xlink',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'else',
  'do',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'new',
  'export',
  'import',
]);

const REGEX_PRECEDING_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '<<=',
  '>>=',
  '>>>=',
  '&=',
  '|=',
  '^=',
  '&&=',
  '||=',
  '??=',
  '==',
  '===',
  '!=',
  '!==',
  '<',
  '>',
  '<=',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '<<',
  '>>',
  '>>>',
  '&',
  '|',
  '^',
  '&&',
  '||',
  '??',
  '!',
  '~',
  '=>',
  '...',
]);

function isIdentStart(ch) {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isIdentPart(ch) {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch) {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

/**
 * Lexes JS source code accurately (strings, nested template literals, comments, regexes, punctuators)
 * returning non-whitespace/non-comment tokens with exact source byte offsets.
 */
function tokenizeJS(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  // Stack of brace depths for nested `${...}` inside template literals.
  const templateBraceStack = [];
  let braceDepth = 0;

  function canStartRegex() {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === 'ident') {
      return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    }
    if (prev.type === 'punct') {
      return REGEX_PRECEDING_PUNCT.has(prev.value);
    }
    return false;
  }

  function scanTemplateContinuation(startIdx) {
    let j = startIdx;
    while (j < len) {
      const ch = src[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === '`') {
        j += 1;
        tokens.push({ type: 'template_end', value: src.slice(startIdx, j), start: startIdx, end: j });
        return j;
      }
      if (ch === '$' && src[j + 1] === '{') {
        j += 2;
        templateBraceStack.push(braceDepth);
        braceDepth += 1;
        tokens.push({ type: 'template_expr_start', value: src.slice(startIdx, j), start: startIdx, end: j });
        return j;
      }
      j += 1;
    }
    throw new SyntaxError('Unterminated template literal');
  }

  while (i < len) {
    const ch = src[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Strings
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ type: 'string', value: src.slice(start, i), start, end: i });
      continue;
    }

    // Template literal start
    if (ch === '`') {
      const start = i;
      let j = i + 1;
      let closed = false;
      while (j < len) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === '`') {
          j += 1;
          tokens.push({ type: 'template', value: src.slice(start, j), start, end: j });
          closed = true;
          break;
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          j += 2;
          templateBraceStack.push(braceDepth);
          braceDepth += 1;
          tokens.push({ type: 'template_head', value: src.slice(start, j), start, end: j });
          closed = true;
          break;
        }
        j += 1;
      }
      if (!closed) {
        throw new SyntaxError('Unterminated template literal');
      }
      i = j;
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < len) {
        const rc = src[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') {
          inClass = true;
          i += 1;
          continue;
        }
        if (rc === ']') {
          inClass = false;
          i += 1;
          continue;
        }
        if (rc === '/' && !inClass) {
          i += 1;
          while (i < len && isIdentPart(src[i])) i += 1;
          break;
        }
        if (rc === '\n' || rc === '\r') {
          break;
        }
        i += 1;
      }
      tokens.push({ type: 'regex', value: src.slice(start, i), start, end: i });
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(src[i + 1]))) {
      const start = i;
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X' || src[i + 1] === 'b' || src[i + 1] === 'B' || src[i + 1] === 'o' || src[i + 1] === 'O')) {
        i += 2;
        while (i < len && (isIdentPart(src[i]) || src[i] === '_')) i += 1;
      } else {
        while (i < len && (isDigit(src[i]) || src[i] === '_')) i += 1;
        if (src[i] === '.' && src[i + 1] !== '.') {
          i += 1;
          while (i < len && (isDigit(src[i]) || src[i] === '_')) i += 1;
        }
        if (src[i] === 'e' || src[i] === 'E') {
          i += 1;
          if (src[i] === '+' || src[i] === '-') i += 1;
          while (i < len && (isDigit(src[i]) || src[i] === '_')) i += 1;
        }
        if (src[i] === 'n') i += 1;
      }
      tokens.push({ type: 'number', value: src.slice(start, i), start, end: i });
      continue;
    }

    // Identifiers
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(src[i])) i += 1;
      tokens.push({ type: 'ident', value: src.slice(start, i), start, end: i });
      continue;
    }

    // Braces (handle template interpolation closing brace)
    if (ch === '{') {
      braceDepth += 1;
      tokens.push({ type: 'punct', value: '{', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth -= 1;
      if (
        templateBraceStack.length > 0 &&
        braceDepth === templateBraceStack[templateBraceStack.length - 1]
      ) {
        templateBraceStack.pop();
        tokens.push({ type: 'template_expr_end', value: '}', start: i, end: i + 1 });
        i = scanTemplateContinuation(i + 1);
        continue;
      }
      tokens.push({ type: 'punct', value: '}', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Multi-character operators & punctuators
    const multi = [
      '>>>=',
      '===',
      '!==',
      '>>>',
      '<<=',
      '>>=',
      '**=',
      '&&=',
      '||=',
      '??=',
      '...',
      '=>',
      '++',
      '--',
      '**',
      '<<',
      '>>',
      '<=',
      '>=',
      '==',
      '!=',
      '&&',
      '||',
      '??',
      '?.',
      '+=',
      '-=',
      '*=',
      '/=',
      '%=',
      '&=',
      '|=',
      '^=',
    ];
    let matchedMulti = null;
    for (const op of multi) {
      if (src.startsWith(op, i)) {
        matchedMulti = op;
        break;
      }
    }
    if (matchedMulti) {
      tokens.push({ type: 'punct', value: matchedMulti, start: i, end: i + matchedMulti.length });
      i += matchedMulti.length;
      continue;
    }

    tokens.push({ type: 'punct', value: ch, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

function unquoteStringToken(tok) {
  return Function(`"use strict"; return (${tok.value});`)();
}

function resolveModuleId(fromId, specifier) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../') && !specifier.startsWith('/')) {
    throw new Error(`External or bare module import "${specifier}" in "${fromId}" is forbidden in zero-dependency bundle.`);
  }
  const fromDir = path.posix.dirname(fromId);
  const resolved = specifier.startsWith('/')
    ? path.posix.normalize(specifier.slice(1))
    : path.posix.normalize(path.posix.join(fromDir, specifier));
  return resolved;
}

/**
 * Extracts all variable binding names inside a const/let/var declarator list
 * starting right after the `const`/`let`/`var` keyword token.
 */
function extractBindingNamesFromDeclaration(src, tokens, startIdx) {
  const names = [];
  let idx = startIdx;

  function parsePattern() {
    if (idx >= tokens.length) return;
    const tok = tokens[idx];
    if (tok.type === 'ident') {
      names.push(tok.value);
      idx += 1;
      return;
    }
    if (tok.value === '{') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value !== '}') {
        if (tokens[idx].value === ',') {
          idx += 1;
          continue;
        }
        if (tokens[idx].value === '...') {
          idx += 1;
          parsePattern();
          continue;
        }
        if (tokens[idx].value === '[') {
          let bd = 1;
          idx += 1;
          while (idx < tokens.length && bd > 0) {
            if (tokens[idx].value === '[') bd += 1;
            else if (tokens[idx].value === ']') bd -= 1;
            idx += 1;
          }
          if (tokens[idx] && tokens[idx].value === ':') {
            idx += 1;
            parsePattern();
          }
        } else {
          const keyTok = tokens[idx];
          idx += 1;
          if (tokens[idx] && tokens[idx].value === ':') {
            idx += 1;
            parsePattern();
          } else if (keyTok && keyTok.type === 'ident') {
            names.push(keyTok.value);
          }
        }
        if (tokens[idx] && tokens[idx].value === '=') {
          idx += 1;
          skipInitializer([',', '}']);
        }
      }
      if (tokens[idx] && tokens[idx].value === '}') idx += 1;
      return;
    }
    if (tok.value === '[') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value !== ']') {
        if (tokens[idx].value === ',') {
          idx += 1;
          continue;
        }
        if (tokens[idx].value === '...') {
          idx += 1;
          parsePattern();
          continue;
        }
        parsePattern();
        if (tokens[idx] && tokens[idx].value === '=') {
          idx += 1;
          skipInitializer([',', ']']);
        }
      }
      if (tokens[idx] && tokens[idx].value === ']') idx += 1;
    }
  }

  function skipInitializer(stopAt) {
    let p = 0;
    let b = 0;
    let c = 0;
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (p === 0 && b === 0 && c === 0 && stopAt.includes(t.value)) {
        return;
      }
      if (t.value === '(') p += 1;
      else if (t.value === ')') {
        if (p === 0) return;
        p -= 1;
      } else if (t.value === '[') b += 1;
      else if (t.value === ']') {
        if (b === 0) return;
        b -= 1;
      } else if (t.value === '{' || t.type === 'template_head' || t.type === 'template_expr_start') c += 1;
      else if (t.value === '}' || t.type === 'template_expr_end') {
        if (c === 0) return;
        c -= 1;
      }
      idx += 1;
    }
  }

  const CONT_PREV = new Set([
    '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=',
    '&&=', '||=', '??=', '+', '-', '*', '/', '%', '**', '&&', '||', '??', ',', '.',
    '?.', ':', '?', '(', '[', '{', '=>', '!', '~', '&', '|', '^', '<<', '>>', '>>>',
    '==', '===', '!=', '!==', '<', '>', '<=', '>=',
  ]);
  const CONT_CURR = new Set([
    '.', '?.', '[', '(', '?', ':', '&&', '||', '??', '=', '+=', '-=', '*=', '/=',
    '%=', '**', '+', '-', '*', '/', '%', '<', '>', '<=', '>=', '==', '===', '!=',
    '!==', '&', '|', '^', '<<', '>>', '>>>', ',', ';',
  ]);

  while (idx < tokens.length) {
    parsePattern();
    if (tokens[idx] && tokens[idx].value === '=') {
      idx += 1;
      let p = 0;
      let b = 0;
      let c = 0;
      while (idx < tokens.length) {
        const t = tokens[idx];
        const prev = tokens[idx - 1];
        if (p === 0 && b === 0 && c === 0) {
          if (t.value === ',' || t.value === ';') break;
          if (prev) {
            const gap = src.slice(prev.end, t.start);
            if ((gap.includes('\n') || gap.includes('\r')) && !CONT_PREV.has(prev.value) && !CONT_CURR.has(t.value)) {
              if (!(t.type === 'ident' && (t.value === 'in' || t.value === 'instanceof'))) {
                break;
              }
            }
          }
        }
        if (t.value === '(') p += 1;
        else if (t.value === ')') p -= 1;
        else if (t.value === '[') b += 1;
        else if (t.value === ']') b -= 1;
        else if (t.value === '{' || t.type === 'template_head' || t.type === 'template_expr_start') c += 1;
        else if (t.value === '}' || t.type === 'template_expr_end') c -= 1;
        idx += 1;
      }
    }
    if (tokens[idx] && tokens[idx].value === ',') {
      idx += 1;
      continue;
    }
    break;
  }

  return names;
}

/**
 * Parses and transforms a single ES module into CommonJS factory body + discovered dependency IDs.
 */
function transformModule(moduleId, src) {
  const tokens = tokenizeJS(src);
  const deps = [];
  const edits = []; // { start, end, replacement }
  const getterExports = []; // { exportName, localExpr }
  let tempCounter = 0;

  function addDep(specifier) {
    const depId = resolveModuleId(moduleId, specifier);
    if (!deps.includes(depId)) deps.push(depId);
    return depId;
  }

  let brace = 0;
  let paren = 0;
  let bracket = 0;

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    const prevTok = i > 0 ? tokens[i - 1] : null;
    const isPropAccess = Boolean(prevTok && (prevTok.value === '.' || prevTok.value === '?.'));
    const atTopLevel = brace === 0 && paren === 0 && bracket === 0 && !isPropAccess;

    if (atTopLevel && tok.type === 'ident' && tok.value === 'import') {
      const next = tokens[i + 1];
      if (next && next.value !== '(' && next.value !== '.') {
        const stmtStart = tok.start;
        let j = i + 1;

        if (tokens[j] && tokens[j].type === 'string') {
          const depId = addDep(unquoteStringToken(tokens[j]));
          let endPos = tokens[j].end;
          j += 1;
          if (tokens[j] && tokens[j].value === ';') {
            endPos = tokens[j].end;
            j += 1;
          }
          edits.push({ start: stmtStart, end: endPos, replacement: `require(${JSON.stringify(depId)});` });
          i = j;
          continue;
        }

        let defaultIdent = null;
        let namespaceIdent = null;
        const namedSpecs = [];

        if (tokens[j] && tokens[j].type === 'ident' && tokens[j].value !== 'from') {
          defaultIdent = tokens[j].value;
          j += 1;
          if (tokens[j] && tokens[j].value === ',') {
            j += 1;
          }
        }

        if (tokens[j] && tokens[j].value === '*') {
          j += 1;
          if (tokens[j] && tokens[j].value === 'as') j += 1;
          namespaceIdent = tokens[j].value;
          j += 1;
        } else if (tokens[j] && tokens[j].value === '{') {
          j += 1;
          while (j < tokens.length && tokens[j].value !== '}') {
            if (tokens[j].value === ',') {
              j += 1;
              continue;
            }
            const imported = tokens[j].value;
            j += 1;
            let local = imported;
            if (tokens[j] && tokens[j].value === 'as') {
              j += 1;
              local = tokens[j].value;
              j += 1;
            }
            namedSpecs.push({ imported, local });
          }
          if (tokens[j] && tokens[j].value === '}') j += 1;
        }

        if (!tokens[j] || tokens[j].value !== 'from' || !tokens[j + 1] || tokens[j + 1].type !== 'string') {
          throw new SyntaxError(`Unsupported import syntax in ${moduleId} near offset ${stmtStart}`);
        }
        const depId = addDep(unquoteStringToken(tokens[j + 1]));
        let endPos = tokens[j + 1].end;
        j += 2;
        if (tokens[j] && tokens[j].value === ';') {
          endPos = tokens[j].end;
          j += 1;
        }

        const lines = [];
        const reqExpr = `require(${JSON.stringify(depId)})`;
        if (namespaceIdent && defaultIdent) {
          lines.push(`const ${namespaceIdent} = ${reqExpr};`);
          lines.push(`const ${defaultIdent} = __interopDefault(${namespaceIdent});`);
        } else if (namespaceIdent) {
          lines.push(`const ${namespaceIdent} = ${reqExpr};`);
        } else if (defaultIdent && namedSpecs.length > 0) {
          const tmp = `__imp_${tempCounter++}`;
          lines.push(`const ${tmp} = ${reqExpr};`);
          lines.push(`const ${defaultIdent} = __interopDefault(${tmp});`);
          const fields = namedSpecs.map((s) => (s.imported === s.local ? s.local : `${s.imported}: ${s.local}`)).join(', ');
          lines.push(`const { ${fields} } = ${tmp};`);
        } else if (defaultIdent) {
          lines.push(`const ${defaultIdent} = __interopDefault(${reqExpr});`);
        } else if (namedSpecs.length > 0) {
          const fields = namedSpecs.map((s) => (s.imported === s.local ? s.local : `${s.imported}: ${s.local}`)).join(', ');
          lines.push(`const { ${fields} } = ${reqExpr};`);
        } else {
          lines.push(`${reqExpr};`);
        }

        edits.push({ start: stmtStart, end: endPos, replacement: lines.join(' ') });
        i = j;
        continue;
      }
    }

    if (atTopLevel && tok.type === 'ident' && tok.value === 'export') {
      const next = tokens[i + 1];
      if (!next) {
        throw new SyntaxError(`Unexpected trailing export in ${moduleId}`);
      }

      if (next.value === 'default') {
        const t2 = tokens[i + 2];
        const t3 = tokens[i + 3];
        const t4 = tokens[i + 4];
        if (t2 && t2.value === 'async' && t3 && t3.value === 'function') {
          let nameTok = t4;
          if (nameTok && nameTok.value === '*') nameTok = tokens[i + 5];
          if (nameTok && nameTok.type === 'ident') {
            edits.push({ start: tok.start, end: t2.start, replacement: '' });
            getterExports.push({ exportName: 'default', localExpr: nameTok.value });
            i += 2;
            continue;
          }
        }
        if (t2 && t2.value === 'function') {
          let nameTok = t3;
          if (nameTok && nameTok.value === '*') nameTok = t4;
          if (nameTok && nameTok.type === 'ident') {
            edits.push({ start: tok.start, end: t2.start, replacement: '' });
            getterExports.push({ exportName: 'default', localExpr: nameTok.value });
            i += 2;
            continue;
          }
        }
        if (t2 && t2.value === 'class' && t3 && t3.type === 'ident') {
          edits.push({ start: tok.start, end: t2.start, replacement: '' });
          getterExports.push({ exportName: 'default', localExpr: t3.value });
          i += 2;
          continue;
        }
        edits.push({ start: tok.start, end: next.end, replacement: 'exports.default =' });
        i += 2;
        continue;
      }

      if (next.value === '*') {
        let j = i + 2;
        let nsName = null;
        if (tokens[j] && tokens[j].value === 'as') {
          nsName = tokens[j + 1].value;
          j += 2;
        }
        if (!tokens[j] || tokens[j].value !== 'from' || !tokens[j + 1] || tokens[j + 1].type !== 'string') {
          throw new SyntaxError(`Unsupported export * syntax in ${moduleId}`);
        }
        const depId = addDep(unquoteStringToken(tokens[j + 1]));
        let endPos = tokens[j + 1].end;
        j += 2;
        if (tokens[j] && tokens[j].value === ';') {
          endPos = tokens[j].end;
          j += 1;
        }
        if (nsName) {
          edits.push({
            start: tok.start,
            end: endPos,
            replacement: `const ${nsName} = require(${JSON.stringify(depId)}); exports.${nsName} = ${nsName};`,
          });
        } else {
          const tmp = `__star_${tempCounter++}`;
          edits.push({
            start: tok.start,
            end: endPos,
            replacement: `const ${tmp} = require(${JSON.stringify(depId)}); for (const __k of Object.keys(${tmp})) { if (__k !== 'default' && __k !== '__esModule') Object.defineProperty(exports, __k, { enumerable: true, get: () => ${tmp}[__k] }); }`,
          });
        }
        i = j;
        continue;
      }

      if (next.value === '{') {
        let j = i + 2;
        const specs = [];
        while (j < tokens.length && tokens[j].value !== '}') {
          if (tokens[j].value === ',') {
            j += 1;
            continue;
          }
          const local = tokens[j].value;
          j += 1;
          let exported = local;
          if (tokens[j] && tokens[j].value === 'as') {
            j += 1;
            exported = tokens[j].value;
            j += 1;
          }
          specs.push({ local, exported });
        }
        if (tokens[j] && tokens[j].value === '}') j += 1;

        if (tokens[j] && tokens[j].value === 'from' && tokens[j + 1] && tokens[j + 1].type === 'string') {
          const depId = addDep(unquoteStringToken(tokens[j + 1]));
          let endPos = tokens[j + 1].end;
          j += 2;
          if (tokens[j] && tokens[j].value === ';') {
            endPos = tokens[j].end;
            j += 1;
          }
          const tmp = `__reexp_${tempCounter++}`;
          const lines = [`const ${tmp} = require(${JSON.stringify(depId)});`];
          for (const s of specs) {
            lines.push(
              `Object.defineProperty(exports, ${JSON.stringify(s.exported)}, { enumerable: true, get: () => ${tmp}[${JSON.stringify(s.local)}] });`
            );
          }
          edits.push({ start: tok.start, end: endPos, replacement: lines.join(' ') });
          i = j;
          continue;
        } else {
          let endPos = tokens[j - 1].end;
          if (tokens[j] && tokens[j].value === ';') {
            endPos = tokens[j].end;
            j += 1;
          }
          const lines = specs.map(
            (s) =>
              `Object.defineProperty(exports, ${JSON.stringify(s.exported)}, { enumerable: true, get: () => ${s.local} });`
          );
          edits.push({ start: tok.start, end: endPos, replacement: lines.join(' ') });
          i = j;
          continue;
        }
      }

      if (next.value === 'function' || (next.value === 'async' && tokens[i + 2] && tokens[i + 2].value === 'function')) {
        let nameIdx = next.value === 'async' ? i + 3 : i + 2;
        if (tokens[nameIdx] && tokens[nameIdx].value === '*') nameIdx += 1;
        const name = tokens[nameIdx].value;
        edits.push({ start: tok.start, end: next.start, replacement: '' });
        getterExports.push({ exportName: name, localExpr: name });
        i += 1;
        continue;
      }

      if (next.value === 'class') {
        const name = tokens[i + 2].value;
        edits.push({ start: tok.start, end: next.start, replacement: '' });
        getterExports.push({ exportName: name, localExpr: name });
        i += 1;
        continue;
      }

      if (next.value === 'const' || next.value === 'let' || next.value === 'var') {
        const names = extractBindingNamesFromDeclaration(src, tokens, i + 2);
        edits.push({ start: tok.start, end: next.start, replacement: '' });
        for (const name of names) {
          getterExports.push({ exportName: name, localExpr: name });
        }
        i += 1;
        continue;
      }

      throw new SyntaxError(`Unsupported export syntax "${next.value}" in ${moduleId}`);
    }

    if (tok.value === '{' || tok.type === 'template_head' || tok.type === 'template_expr_start') {
      brace += 1;
    } else if (tok.value === '}' || tok.type === 'template_expr_end') {
      brace -= 1;
    } else if (tok.value === '(') {
      paren += 1;
    } else if (tok.value === ')') {
      paren -= 1;
    } else if (tok.value === '[') {
      bracket += 1;
    } else if (tok.value === ']') {
      bracket -= 1;
    }

    i += 1;
  }

  // Apply edits in reverse offset order
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const ed of edits) {
    out = out.slice(0, ed.start) + ed.replacement + out.slice(ed.end);
  }

  // Prepend live ESM export getter definitions at the top of the module closure
  const getterLines = [
    `Object.defineProperty(exports, '__esModule', { value: true });`,
    ...getterExports.map(
      (g) =>
        `Object.defineProperty(exports, ${JSON.stringify(g.exportName)}, { enumerable: true, get: () => ${g.localExpr} });`
    ),
  ];

  const transformedBody = `${getterLines.join('\n')}\n${out}`;
  return { deps, code: transformedBody };
}

function collectModules(entryIds) {
  const modules = new Map(); // id -> { id, deps, code }
  const order = [];
  const visiting = new Set();

  function visit(modId) {
    if (modules.has(modId)) return;
    if (visiting.has(modId)) return;
    visiting.add(modId);

    const absPath = path.join(ROOT_DIR, modId);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing imported module: ${modId} (${absPath})`);
    }
    const raw = fs.readFileSync(absPath, 'utf8');
    const { deps, code } = transformModule(modId, raw);

    // Validate each module's transformed body independently
    try {
      new Function('require', 'exports', 'module', code);
    } catch (err) {
      throw new SyntaxError(`Transformed module syntax error in ${modId}: ${err.message}`);
    }

    for (const depId of deps) {
      visit(depId);
    }

    visiting.delete(modId);
    modules.set(modId, { id: modId, deps, code });
    order.push(modId);
  }

  for (const rootId of Array.isArray(entryIds) ? entryIds : [entryIds]) {
    visit(rootId);
  }
  return { modules, order };
}

function escapeScriptClosingTags(jsCode) {
  return jsCode.replace(/<\/(script)/gi, '<\\/$1');
}

function findDisallowedExternalUrls(htmlText) {
  const matches = htmlText.match(/https?:\/\/[^\s"'`<>)]+/gi) || [];
  const disallowed = [];
  for (const url of matches) {
    const clean = url.replace(/[.,;:'")\]}]+$/, '');
    if (!ALLOWED_XMLNS_URLS.has(clean)) {
      disallowed.push(clean);
    }
  }
  return disallowed;
}

function build() {
  if (!fs.existsSync(INDEX_PATH)) {
    throw new Error(`Missing ${INDEX_PATH}`);
  }

  const indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
  const cssPath = path.join(ROOT_DIR, 'src/styles/main.css');
  if (!fs.existsSync(cssPath)) {
    throw new Error(`Missing ${cssPath}`);
  }
  const cssContent = fs.readFileSync(cssPath, 'utf8');

  const { modules, order } = collectModules([ENTRY_MODULE, 'src/gameBoot.js']);

  const registryBlocks = order.map((id) => {
    const mod = modules.get(id);
    return `__define(${JSON.stringify(id)}, function(require, exports, module) {\n${mod.code}\n});`;
  });

  const runtimePrelude = `'use strict';
const __modules = Object.create(null);
const __cache = Object.create(null);
function __define(id, factory) {
  __modules[id] = factory;
}
function __interopDefault(mod) {
  return mod && mod.__esModule ? mod.default : mod;
}
function __require(id) {
  if (__cache[id]) return __cache[id].exports;
  const factory = __modules[id];
  if (!factory) {
    throw new Error('Bundled module not found: ' + id);
  }
  const module = { exports: {} };
  __cache[id] = module;
  factory(__require, module.exports, module);
  return module.exports;
}
window.__KURO_BUNDLE_REQUIRE__ = __require;
`;

  const rawBundle = `(() => {\n${runtimePrelude}\n${registryBlocks.join('\n\n')}\n\n__require(${JSON.stringify(ENTRY_MODULE)});\n})();\n`;

  // Validate syntax of the complete generated JS bundle
  try {
    new Function(rawBundle);
  } catch (err) {
    throw new SyntaxError(`Bundled JS syntax validation failed: ${err.message}`);
  }

  const safeBundle = escapeScriptClosingTags(rawBundle);

  // Replace stylesheet link and module script in index.html
  const cssLinkRegex = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?src\/styles\/main\.css["'][^>]*>/i;
  const cssLinkAltRegex = /<link\b[^>]*href=["'](?:\.\/)?src\/styles\/main\.css["'][^>]*rel=["']stylesheet["'][^>]*>/i;
  let bundledHtml = indexHtml;
  const styleBlock = `<style>\n${cssContent}\n</style>`;
  if (cssLinkRegex.test(bundledHtml)) {
    bundledHtml = bundledHtml.replace(cssLinkRegex, () => styleBlock);
  } else if (cssLinkAltRegex.test(bundledHtml)) {
    bundledHtml = bundledHtml.replace(cssLinkAltRegex, () => styleBlock);
  } else {
    throw new Error('Could not locate <link rel="stylesheet" href="src/styles/main.css"> in index.html');
  }

  const scriptRegex = /<script\b[^>]*type=["']module["'][^>]*src=["'](?:\.\/)?src\/main\.js["'][^>]*>\s*<\/script>/i;
  const scriptAltRegex = /<script\b[^>]*src=["'](?:\.\/)?src\/main\.js["'][^>]*type=["']module["'][^>]*>\s*<\/script>/i;
  const scriptBlock = `<script>\n${safeBundle}</script>`;
  if (scriptRegex.test(bundledHtml)) {
    bundledHtml = bundledHtml.replace(scriptRegex, () => scriptBlock);
  } else if (scriptAltRegex.test(bundledHtml)) {
    bundledHtml = bundledHtml.replace(scriptAltRegex, () => scriptBlock);
  } else {
    throw new Error('Could not locate <script type="module" src="src/main.js"></script> in index.html');
  }

  const externalUrls = findDisallowedExternalUrls(bundledHtml);
  if (externalUrls.length > 0) {
    throw new Error(`Disallowed external http/https URLs found in bundled HTML: ${externalUrls.join(', ')}`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, bundledHtml, 'utf8');
  const bytes = Buffer.byteLength(bundledHtml, 'utf8');
  console.log(`[bundle-artifact] Bundled ${order.length} modules -> ${OUT_FILE} (${bytes} bytes)`);
  console.log(`[bundle-artifact] Module order: ${order.join(' -> ')}`);
}

build();
