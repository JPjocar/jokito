import pg, { type PoolClient } from "pg";
import "dotenv/config";
import { AppError } from "../lib/errors.js";
export const DATABASE_MIGRATIONS = ["schemas.sql","upgrade.sql","chat-attachments.sql","order-corrections.sql"] as const;
export const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
});
pool.on("error", error => console.error("Conexión PostgreSQL interrumpida:", error.message));
/** Run before listening and from /health, using the same migration list as the installer. */
export async function verifyDatabaseSchema(): Promise<void> {
    const pending = () => new AppError(503,
        "La base de datos necesita actualizarse. Ejecuta npm run db:migrate y después npm start.",
        "DATABASE_NOT_READY",false);
    try {
        const {rows}=await pool.query("SELECT version FROM schema_migrations WHERE version=ANY($1::text[])",[DATABASE_MIGRATIONS]);
        if(rows.length !== DATABASE_MIGRATIONS.length)throw pending();
        await pool.query("SELECT cambio_pedido FROM solicitudes_chat LIMIT 0");
        await pool.query("SELECT adjuntos FROM mensajes_chat LIMIT 0");
        await pool.query("SELECT restricciones FROM sesiones_chat LIMIT 0");
    } catch(error) {
        if(error && typeof error === "object" && "code" in error && ["42P01","42703"].includes(String(error.code)))throw pending();
        throw error;
    }
}
export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* Preserve the original failure. */ }
        throw error;
    } finally { client.release(); }
}
