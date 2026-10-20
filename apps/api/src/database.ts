import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { pg, drizzle, type PoolClient } from "@island/database";
import { CONFIG, type Config } from "./config.js";
@Injectable()
export class Database implements OnModuleDestroy {
  readonly pool;
  readonly orm;
  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
      connectionTimeoutMillis: 5000,
    });
    this.orm = drizzle(this.pool);
  }
  async onModuleDestroy() {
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
