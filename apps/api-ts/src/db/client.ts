import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { users } from "./schema.generated.js";

/**
 * The database client.
 *
 * Every query goes through the query builder, so values are always
 * parameterised. No query is assembled from user input.
 */
export type Database = PostgresJsDatabase<typeof schema>;

/** The tables the service owns. */
export const schema = { users };

/**
 * Open a database connection.
 *
 * @param url - The connection string.
 * @returns The database client and the connection it owns.
 */
export function connect(url: string): { db: Database; close: () => Promise<void> } {
  const client = postgres(url, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
    // The ORM parameterises every value, so the only interpolation here
    // is the connection string itself.
    prepare: false,
    // The tables are schema-qualified, so the search path does not
    // matter and a pooled connection needs no extra setup.
    onnotice: () => {},
  });

  const db = drizzle(client, { schema });

  return {
    db,
    close: async () => {
      await client.end({ timeout: 5 });
    },
  };
}
