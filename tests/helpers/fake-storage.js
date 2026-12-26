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
        if (TRANSACTION_SQL.test(String(query).trim())) {
          throw new Error(`${String(query).trim().split(/\s+/)[0].toUpperCase()} is not allowed`);
        }
        const statement = db.prepare(query);
        const rows = statement.all(...params).map(rowWithArrayBuffers);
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
