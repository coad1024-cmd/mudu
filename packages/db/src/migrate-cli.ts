import "node:process";
import { createPool, runMigrations } from "./pool.js";

const pool = createPool(process.env.DATABASE_URL);
runMigrations(pool)
  .then((applied) => {
    console.log("Applied migrations:", applied.length ? applied.join(", ") : "(up to date)");
    return pool.end();
  })
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
