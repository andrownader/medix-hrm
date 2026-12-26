/**
 * The query surface src/ already uses, over a Durable Object's SQLite storage.
 *
 * storage.sql.exec returns a cursor; BLOBs arrive as ArrayBuffer and must leave
 * as Buffer, or documents will not download. Writes read changes() and
 * last_insert_rowid() because the cursor itself does not report them.
 */

function bindParam(value) {
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return value;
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
          execSql(sql, params);
          const info = rowsOf(storage.sql.exec('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid'))[0];
          return {
            changes: Number(info?.changes ?? 0),
            lastInsertRowid: Number(info?.lastInsertRowid ?? 0),
          };
        },
      };
    },
    exec(sql) {
      storage.sql.exec(sql);
    },
    close() {
      if (typeof storage.close === 'function') storage.close();
    },
    transaction(fn) {
      return storage.transactionSync(fn);
    },
  };
}
