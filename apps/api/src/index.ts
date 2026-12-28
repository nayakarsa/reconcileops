import { existsSync } from "node:fs";
import path from "node:path";
import { createDbClient } from "./db/client.js";
import { ensurePostgresSchema } from "./db/migrate.js";
import { PostgresPersistenceBridge } from "./db/persistence.js";
import { createDefaultStore } from "./db/store.js";
import { AuthService } from "./security/auth.js";
import { createObjectStorageFromEnv } from "./storage/s3.js";
import { buildServer } from "./server.js";

// Load monorepo root .env if present (Node 24 native loadEnvFile)
const rootEnvPath = path.resolve(process.cwd(), "../../.env");
const localEnvPath = path.resolve(process.cwd(), ".env");
for (const envPath of [rootEnvPath, localEnvPath]) {
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main() {
  const store = createDefaultStore();
  const authService = new AuthService();
  const dbHandle = createDbClient();
  const requireDb =
    process.env.REQUIRE_DB === "true" || process.env.NODE_ENV === "production";
  let dbConnected = false;
  let persistence: PostgresPersistenceBridge | undefined;

  if (!dbHandle && requireDb) {
    console.error(
      "Fatal: DATABASE_URL is required when REQUIRE_DB=true or NODE_ENV=production"
    );
    process.exit(1);
  }

  if (dbHandle) {
    try {
      await ensurePostgresSchema(dbHandle.sql);
      persistence = new PostgresPersistenceBridge(dbHandle.sql, {
        createSqlClient: () => {
          const next = createDbClient();
          if (!next) {
            throw new Error("DATABASE_URL is not configured for PostgreSQL reconnect");
          }
          return next.sql;
        },
      });
      const { hydratedEnvs } = await persistence.hydrateStore(store);
      const { hydratedUsers } = await persistence.hydrateAuthUsers(authService);
      dbConnected = true;
      console.log(
        `PostgreSQL connected (reconcileops). Hydrated environments: ${
          hydratedEnvs.length ? hydratedEnvs.join(", ") : "seeded fresh"
        }; auth users: ${hydratedUsers}`
      );
    } catch (err) {
      if (requireDb) {
        console.error(
          "Fatal: PostgreSQL connection failed while REQUIRE_DB/production mode is active:",
          err instanceof Error ? err.message : String(err)
        );
        process.exit(1);
      }
      console.warn(
        "PostgreSQL connection warning (falling back to in-memory store):",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  const objectStorage = createObjectStorageFromEnv();
  const app = await buildServer({
    store,
    authService,
    persistence,
    objectStorage,
    logger: true,
  });

  await app.listen({ port: PORT, host: HOST });
  app.log.info(
    {
      port: PORT,
      host: HOST,
      databaseConfigured: Boolean(dbHandle),
      databaseConnected: dbConnected,
      storageEnabled: objectStorage.isEnabled(),
      storageBucket: objectStorage.isEnabled() ? objectStorage.bucket : undefined,
      aiMode: process.env.AI_MODE || "auto",
    },
    "ReconcileOps API started"
  );
}

main().catch((err) => {
  console.error("Failed to start ReconcileOps API:", err);
  process.exit(1);
});
