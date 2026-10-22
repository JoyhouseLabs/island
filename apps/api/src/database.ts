import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { pg, drizzle, type PoolClient } from "@island/database";
import { CONFIG, type Config } from "./config.js";
export type AccessChange =
  | { kind: "session"; id: string; expiresAt?: string | null }
  | { kind: "physics"; id: string; revision: number }
  | { kind: "world"; id: string; token: string | null }
  | { kind: "avatar"; id: string }
  | { kind: "unavailable" };
@Injectable()
export class Database implements OnModuleDestroy {
  readonly pool;
  readonly orm;
  realtimeReady = false;
  private listener: PoolClient | null = null;
  private stopping = false;
  private reconnect: NodeJS.Timeout | undefined;
  private accessListeners = new Set<(event: AccessChange) => void>();
  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
      connectionTimeoutMillis: 5000,
    });
    this.orm = drizzle(this.pool);
  }
  onAccessChange(listener: (event: AccessChange) => void) {
    this.accessListeners.add(listener);
    return () => {
      this.accessListeners.delete(listener);
    };
  }
  async startRealtime() {
    if (this.stopping || this.listener) return;
    const client = await this.pool.connect();
    this.listener = client;
    client.on("notification", (notification) => {
      if (
        notification.channel !== "island_access_changed" ||
        !notification.payload
      )
        return;
      let event: AccessChange;
      try {
        event = JSON.parse(notification.payload);
      } catch {
        return;
      }
      if (
        !["session", "physics", "world", "avatar"].includes(event.kind) ||
        !("id" in event) ||
        typeof event.id !== "string"
      )
        return;
      for (const listener of this.accessListeners) listener(event);
    });
    let lost = false;
    const failed = () => {
      if (lost) return;
      lost = true;
      this.realtimeReady = false;
      this.listener = null;
      client.release(true);
      if (this.stopping) return;
      for (const listener of this.accessListeners)
        listener({ kind: "unavailable" });
      const retry = () => {
        if (!this.stopping)
          void this.startRealtime().catch(() => {
            this.reconnect = setTimeout(retry, 1000);
            this.reconnect.unref();
          });
      };
      this.reconnect = setTimeout(retry, 1000);
      this.reconnect.unref();
    };
    client.on("error", failed);
    try {
      await client.query("LISTEN island_access_changed");
      this.realtimeReady = true;
    } catch (error) {
      failed();
      throw error;
    }
  }
  private shutdownTasks: Array<() => Promise<void>> = [];
  beforeClose(task: () => Promise<void>) {
    this.shutdownTasks.push(task);
  }
  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.reconnect);
    for (const task of this.shutdownTasks) await task();
    this.realtimeReady = false;
    if (this.listener) {
      this.listener.release(true);
      this.listener = null;
    }
    this.accessListeners.clear();
    await this.pool.end();
  }
  async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
