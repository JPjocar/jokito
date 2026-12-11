import "dotenv/config";
export function validateEnvironment(): void {
    for (const name of ["DATABASE_URL", "OPENAI_API_KEY", "SESSION_SECRET", "ADMIN_TOKEN"]) {
        if (!process.env[name]) throw new Error("Falta configurar " + name + ". Consulta .env.example.");
    }
    for (const name of ["SESSION_SECRET", "ADMIN_TOKEN"]) {
        if (process.env[name]!.length < 32) throw new Error(name + " debe tener al menos 32 caracteres aleatorios.");
    }
    if (process.env.TRUST_PROXY_HOPS && !/^[1-9]$/.test(process.env.TRUST_PROXY_HOPS)) throw new Error("TRUST_PROXY_HOPS debe ser un entero entre 1 y 9.");
    if (process.env.NODE_ENV === "production" && !process.env.PUBLIC_ORIGIN?.startsWith("https://")) throw new Error("PUBLIC_ORIGIN debe indicar el origen HTTPS de producción.");
}
