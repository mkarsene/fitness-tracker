import Dexie, { type EntityTable } from "dexie";
import type { LogRow, LogTable, Snapshot } from "./types.ts";

/** Local copy of server data + a queue of changes made while offline. */
interface KV { key: string; value: unknown }
export interface OutboxItem { key: string; table: LogTable; row: LogRow }

class FitDB extends Dexie {
  kv!: EntityTable<KV, "key">;
  outbox!: EntityTable<OutboxItem, "key">;
  constructor() {
    super("fit");
    this.version(1).stores({ kv: "key", outbox: "key, table" });
  }
}

export const db = new FitDB();

export const local = {
  async snapshot(): Promise<Snapshot | null> {
    return ((await db.kv.get("snapshot"))?.value as Snapshot | undefined) ?? null;
  },
  async saveSnapshot(s: Snapshot) {
    await db.kv.put({ key: "snapshot", value: s });
  },
  async queue(table: LogTable, row: LogRow) {
    await db.outbox.put({ key: `${table}:${row.id}`, table, row });
  },
  async pending(): Promise<OutboxItem[]> {
    return db.outbox.toArray();
  },
  /** Remove sent items unless they were edited again while the request was in flight. */
  async ack(sent: OutboxItem[]) {
    await db.transaction("rw", db.outbox, async () => {
      for (const s of sent) {
        const cur = await db.outbox.get(s.key);
        if (cur && cur.row.updated_at === s.row.updated_at) await db.outbox.delete(s.key);
      }
    });
  },
  async clear() {
    await db.kv.clear();
    await db.outbox.clear();
  },
};
