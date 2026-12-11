import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { pool, transaction, DATABASE_MIGRATIONS } from "../config/db.js";
export async function migrate(): Promise<void> {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL es obligatoria.");
    await transaction(async c=>{
        await c.query("SELECT pg_advisory_xact_lock(7412501)");
        await c.query("CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
        // cwd-independent in source and compiled distribution.
        const root=new URL(import.meta.url.includes("/dist/") ? "../../../" : "../../",import.meta.url);
        for (const name of DATABASE_MIGRATIONS) {
            const sql=await readFile(new URL("sql/"+name,root),"utf8");
            const checksum=createHash("sha256").update(sql.replace(/\r\n/g,"\n")).digest("hex");
            const existing=await c.query("SELECT checksum FROM schema_migrations WHERE version=$1",[name]);
            if (existing.rowCount) {
                if (existing.rows[0].checksum!==checksum) throw new Error("Una migración aplicada fue modificada: "+name);
                continue;
            }
            await c.query(sql);
            await c.query("INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)",[name,checksum]);
            console.log("Migración aplicada:",name);
        }
    });
}
if (process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
    migrate().catch(error=>{console.error(error instanceof Error ? error.message : error);process.exitCode=1}).finally(()=>pool.end());
}
