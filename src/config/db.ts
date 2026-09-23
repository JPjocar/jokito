import pg from "pg";
import pgvector from "pgvector/pg";
import "dotenv/config";

const { Pool } = pg;

export const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

let typesRegistered = false;

export async function ensureVectorTypes(): Promise<void> {
    if (typesRegistered) return;
    const client = await pool.connect();
    try {
        await pgvector.registerTypes(client);
        typesRegistered = true;
    } catch (error) {
        console.error("Error al registrar tipos de pgvector en PostgreSQL:", error);
    } finally {
        client.release();
    }
}

