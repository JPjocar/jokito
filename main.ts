import express, { type Request, type Response, type NextFunction } from "express";
import "dotenv/config";
import { searchRouter } from "./src/routes/search.routes.js";
import { dishRouter } from "./src/routes/dish.routes.js";
import { pool } from "./src/config/db.js";

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Middlewares globales
app.use(express.json());
app.use(express.static("public"));

// Logger simple de peticiones en consola
app.use((req: Request, _res: Response, next: NextFunction) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});

// Rutas de API y administración
app.use("/", searchRouter);
app.use("/api", dishRouter);

// Ruta directa para el panel de administración
app.get("/admin", (_req: Request, res: Response) => {
    res.sendFile("admin.html", { root: "public" });
});

// Healthcheck
app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

// Middleware centralizado de manejo de errores
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("Error no controlado en la aplicación:", err);
    res.status(500).json({
        success: false,
        error: "Error interno del servidor al procesar la solicitud."
    });
});

// Inicio del servidor
const server = app.listen(PORT, () => {
    console.log(`\n🚀 Servidor corriendo exitosamente en http://localhost:${PORT}`);
    console.log(`📍 Endpoint disponible: POST http://localhost:${PORT}/home`);
    console.log(`💡 Ejemplo de body JSON: { "mensaje": "quiero algo con mariscos que sea fresco" }\n`);
});

// Cierre controlado (Graceful Shutdown)
async function gracefulShutdown(signal: string) {
    console.log(`\n[${signal}] Cerrando servidor de forma segura...`);
    server.close(async () => {
        console.log("Servidor HTTP cerrado.");
        await pool.end();
        console.log("Conexiones de PostgreSQL cerradas.");
        process.exit(0);
    });
}

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));