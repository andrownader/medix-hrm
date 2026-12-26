import { DatabaseSync } from 'node:sqlite';

const TRANSACTION_SQL = /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i;

function toArrayBuffer(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return value;
}

function rowWithArrayBuffers(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = toArrayBuffer(value);
  }
  return out;
}

function cursor(rows) {
  return {
    toArray() {
      return rows;
    },
  };
}

function splitStatements(sql) {
  const statements = [];
  let current = '';
  let quote = null;
  const text = String(sql);
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote) {
        if (text[i + 1] === quote) {
          current += text[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') {
      while (i < text.length && text[i] !== '\n') {
        current += text[i];
        i += 1;
      }
      current += text[i] ?? '';
      continue;
    }
    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

function runStatement(db, query, params) {
  if (TRANSACTION_SQL.test(String(query).trim())) {
    throw new Error(`${String(query).trim().split(/\s+/)[0].toUpperCase()} is not allowed`);
  }
  const statement = db.prepare(query);
  return statement.all(...params).map(rowWithArrayBuffers);
}

/**
 * A Durable Object storage stand-in over in-memory node:sqlite.
 * Cursors expose toArray(), BLOBs come back as ArrayBuffer, and BEGIN /
 * COMMIT / ROLLBACK / SAVEPOINT throw, as they do on Cloudflare.
 */
export function fakeStorage() {
  const db = new DatabaseSync(':memory:');

  return {
    sql: {
      exec(query, ...params) {
        const statements = splitStatements(query);
        if (statements.length <= 1) {
          return cursor(runStatement(db, statements[0] ?? query, params));
        }
        let rows = [];
        for (const statement of statements) {
          rows = runStatement(db, statement, []);
        }
        return cursor(rows);
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* ignore rollback failure */
        }
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}
