import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { craftSchema, users } from "./src/db/schema.generated.js";

const client = postgres("postgres://craft:craft@postgres:5432/craft");
const db = drizzle(client, { schema: { users } });

try {
  const rows = await db.select().from(users).limit(2);
  console.log("OK:", JSON.stringify(rows[0]).slice(0, 200));
} catch (error) {
  console.log("ERR:", error.message);
  console.log("CAUSE:", error.cause?.message ?? error.cause);
}

await client.end();
