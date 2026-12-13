/** Marks the place of the n-th string literal in lexed code: no SQL text contains U+0001. */
const LITERAL = '\u0001';

interface Lexed {
  /** The SQL without comments; literals are placeholders, quoted identifiers and bodies blanks. */
  readonly code: string;
  /** The content of each string literal, quotes and escapes resolved. */
  readonly literals: readonly string[];
  /** The content of each dollar-quoted body (function bodies, DO blocks). */
  readonly bodies: readonly string[];
}

/** Whether the code so far ends inside an identifier or keyword, e.g. `some_e` before a quote. */
const endsInWord = (text: string) => /[A-Za-z0-9_$\u0080-￿]$/.test(text);

/**
 * A small lexer for migration files: removes comments, string literals, quoted identifiers and
 * dollar-quoted bodies. It only needs to be good enough to find the leading keywords of each
 * statement, so that `END;` inside a PL/pgSQL body is not mistaken for a transaction command, and
 * the function calls checked below.
 */
function lex(sql: string): Lexed {
  let out = '';
  const literals: string[] = [];
  const bodies: string[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i] ?? '';
    const next = sql[i + 1] ?? '';
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (c === '/' && next === '*') {
      // Block comments nest in PostgreSQL.
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      out += ' ';
      continue;
    }
    if (c === "'" || c === '"') {
      // Backslash escapes exist only in E'' strings, and E is a prefix only as a token of its own:
      // in `some_e'abc\'` the E ends an identifier and the string is a standard one, `abc\`.
      const prefixed = c === "'" && /[eE]$/.test(out) && !endsInWord(out.slice(0, -1));
      if (prefixed) out = out.slice(0, -1);
      let value = '';
      i++;
      while (i < n) {
        if (prefixed && sql[i] === '\\') {
          value += sql[i + 1] ?? '';
          i += 2;
        } else if (sql[i] === c && sql[i + 1] === c) {
          value += c;
          i += 2;
        } else if (sql[i] === c) break;
        else value += sql[i++];
      }
      i++;
      if (c === '"') out += ' ';
      else {
        literals.push(value);
        out += LITERAL + (literals.length - 1) + LITERAL;
      }
      continue;
    }
    if (c === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      // `$1` is a parameter, not a dollar quote; a tag cannot follow an identifier character.
      if (tag && !endsInWord(out)) {
        const start = i + tag[0].length;
        const end = sql.indexOf(tag[0], start);
        bodies.push(sql.slice(start, end === -1 ? n : end));
        i = end === -1 ? n : end + tag[0].length;
        out += ' ';
        continue;
      }
    }
    out += c;
    i++;
  }
  return { code: out, literals, bodies };
}

/** Splits lexed code into top-level statements, literal placeholders replaced by blanks. */
export function topLevelStatements(sql: string): string[] {
  const parts = lex(sql)
    .code.replace(new RegExp(LITERAL + '\\d+' + LITERAL, 'g'), ' ')
    .split(';')
    .map((statement) => statement.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  // A SQL-standard body (`BEGIN ATOMIC … END`) contains semicolons of its own; its statements and
  // the closing END belong to the CREATE FUNCTION/PROCEDURE around them.
  const statements: string[] = [];
  for (let k = 0; k < parts.length; k++) {
    let statement = parts[k] ?? '';
    if (/\bBEGIN ATOMIC\b/i.test(statement))
      while (k + 1 < parts.length && !/^END$/i.test(statement.split('; ').at(-1) ?? ''))
        statement += '; ' + (parts[++k] ?? '');
    statements.push(statement);
  }
  return statements;
}

/**
 * Statements a migration must not contain: the runner wraps each file in one transaction, so
 * transaction control would break that guarantee, and these commands cannot run inside one.
 */
const FORBIDDEN: readonly [RegExp, string][] = [
  [/^(BEGIN|START TRANSACTION)\b/i, 'transaction control'],
  [/^(COMMIT|END|ABORT)\b/i, 'transaction control'],
  [/^ROLLBACK\b(?! TO\b)/i, 'transaction control'],
  [/^(PREPARE TRANSACTION|COMMIT PREPARED|ROLLBACK PREPARED)\b/i, 'transaction control'],
  [
    /^(VACUUM|ALTER SYSTEM|CREATE DATABASE|DROP DATABASE|REINDEX .*\bCONCURRENTLY)\b/i,
    'a command that cannot run in a transaction',
  ],
  [/^(CREATE|DROP) (UNIQUE )?INDEX CONCURRENTLY\b/i, 'a command that cannot run in a transaction'],
  [/^(SET|RESET) ((SESSION|LOCAL) )?(ROLE|SESSION AUTHORIZATION)\b/i, 'a role change'],
];

/** Settings whose change through set_config() is a role change. */
const ROLE_SETTINGS = new Set(['role', 'session_authorization']);

/**
 * Calls refused anywhere in a file, function bodies and DO blocks included: they change the role
 * of the runner's session or release the session lock that keeps two runners apart. `code` is
 * lexed, so a call inside a comment or a string does not count.
 */
function forbiddenCall(lexed: Lexed): { statement: string; reason: string } | undefined {
  const { code, literals } = lexed;
  const unlock = /\bpg_advisory_unlock(_all|_shared)?\s*\(/i.exec(code);
  if (unlock) return { statement: unlock[0], reason: 'a release of the migration lock' };
  const setConfig = new RegExp('\\bset_config\\s*\\(\\s*' + LITERAL + '(\\d+)' + LITERAL, 'gi');
  for (const call of code.matchAll(setConfig)) {
    const name = literals[Number(call[1])]?.trim().toLowerCase() ?? '';
    if (ROLE_SETTINGS.has(name))
      return { statement: `set_config('${name}', …)`, reason: 'a role change' };
  }
  const nested = /\b(SET|RESET)\s+((SESSION|LOCAL)\s+)?(ROLE|SESSION\s+AUTHORIZATION)\b/i.exec(
    code,
  );
  if (nested) return { statement: nested[0], reason: 'a role change' };
  return undefined;
}

/** The first offending statement and why it is refused, or undefined if the file is clean. */
export function forbiddenStatement(sql: string): { statement: string; reason: string } | undefined {
  for (const statement of topLevelStatements(sql)) {
    for (const [pattern, reason] of FORBIDDEN)
      if (pattern.test(statement)) return { statement: statement.slice(0, 60), reason };
  }
  const pending = [sql];
  for (let source = pending.pop(); source !== undefined; source = pending.pop()) {
    const lexed = lex(source);
    const found = forbiddenCall(lexed);
    if (found) return found;
    pending.push(...lexed.bodies);
  }
  return undefined;
}
