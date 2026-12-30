// The few calls of Cloudflare's D1 the Worker's code makes, on Node's own
// SQLite: so the local server and the tests run the very same code. A batch
// is one transaction, as there.
import { DatabaseSync } from "node:sqlite";

/** A new database in memory, with the tables of `scripts` (SQL texts). */
export function openD1(scripts) {
  const db = new DatabaseSync(":memory:");
  for (const script of scripts) db.exec(script);
  const run = ({ sql, values }) => {
    const before = db.prepare("SELECT total_changes() AS n").get().n;
    const results = db
      .prepare(sql)
      .all(...values)
      .map((row) => ({ ...row }));
    const after = db.prepare("SELECT total_changes() AS n").get().n;
    return { success: true, results, meta: { changes: after - before } };
  };
  const statement = (sql, values = []) => ({
    sql,
    values,
    bind: (...given) => statement(sql, given),
    run: async () => run({ sql, values }),
    all: async () => run({ sql, values }),
    first: async () => run({ sql, values }).results[0] ?? null,
  });
  return {
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(run);
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
