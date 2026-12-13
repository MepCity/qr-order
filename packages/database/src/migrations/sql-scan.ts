/**
 * A small lexer for migration files: removes comments, string literals, quoted identifiers and
 * dollar-quoted bodies (function bodies, DO blocks), then splits the rest into top-level
 * statements. It only needs to be good enough to find the leading keywords of each statement, so
 * that `END;` inside a PL/pgSQL body is not mistaken for a transaction command.
 */
export function topLevelStatements(sql: string): string[] {
  let out = '';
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
      // E'' strings allow backslash escapes; doubling the quote escapes it everywhere.
      const escapes = c === "'" && /[eE]$/.test(sql.slice(Math.max(0, i - 1), i));
      i++;
      while (i < n) {
        if (escapes && sql[i] === '\\') i += 2;
        else if (sql[i] === c && sql[i + 1] === c) i += 2;
        else if (sql[i] === c) break;
        else i++;
      }
      i++;
      out += ' ';
      continue;
    }
    if (c === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      // `$1` is a parameter, not a dollar quote; a tag cannot follow an identifier character.
      if (tag && !/[A-Za-z0-9_]$/.test(out)) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        out += ' ';
        continue;
      }
    }
    out += c;
    i++;
  }
  const parts = out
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

/** The first offending statement and why it is refused, or undefined if the file is clean. */
export function forbiddenStatement(sql: string): { statement: string; reason: string } | undefined {
  for (const statement of topLevelStatements(sql)) {
    for (const [pattern, reason] of FORBIDDEN)
      if (pattern.test(statement)) return { statement: statement.slice(0, 60), reason };
  }
  return undefined;
}
