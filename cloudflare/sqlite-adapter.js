/**
 * The query surface src/ already uses, over a Durable Object's SQLite storage.
 *
 * storage.sql.exec returns a cursor; BLOBs arrive as ArrayBuffer and must leave
 * as Buffer, or documents will not download. Writes read changes() and
 * last_insert_rowid() because the cursor itself does not report them.
 */

function bindParam(value) {
  if (value === undefined || typeof value === 'boolean') {
    throw new TypeError('Provided value cannot be bound to SQLite parameter.');
  }
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return value;
}

/** Split on semicolons that are not inside quotes or comments. */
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

function readValue(value) {
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return value;
}

function readRow(row) {
  if (!row) return row;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = readValue(value);
  }
  return out;
}

function rowsOf(cursor) {
  return cursor.toArray().map(readRow);
}

export function createSqliteAdapter(storage) {
  function execSql(sql, params = []) {
    return storage.sql.exec(sql, ...params.map(bindParam));
  }

  return {
    prepare(sql) {
      return {
        all(...params) {
          return rowsOf(execSql(sql, params));
        },
        get(...params) {
          return rowsOf(execSql(sql, params))[0];
        },
        run(...params) {
          rowsOf(execSql(sql, params));
          const info = rowsOf(storage.sql.exec('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid'))[0];
          return {
            changes: Number(info?.changes ?? 0),
            lastInsertRowid: Number(info?.lastInsertRowid ?? 0),
          };
        },
      };
    },
    exec(sql) {
      for (const statement of splitStatements(sql)) {
        rowsOf(storage.sql.exec(statement));
      }
    },
    close() {
      if (typeof storage.close === 'function') storage.close();
    },
    transaction(fn) {
      return storage.transactionSync(fn);
    },
  };
}
