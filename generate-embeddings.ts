import OpenAI from "openai";
import pg from "pg";
import pgvector from "pgvector/pg";
import "dotenv/config";

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

const { Client } = pg;
const db = new Client({
    connectionString: process.env.DATABASE_URL
});

function obtenerDescriptorPicante(nivel: number): string {
    switch (nivel) {
        case 0:
            return "sin picor, no pica, suave";
        case 1:
            return "toque ligero de picante, picor suave";
        case 2:
            return "picante moderado";
        case 3:
            return "muy picante, picor intenso";
        default:
            return "sin picor";
    }
}

function obtenerDescriptorDieta(esVegetariano: boolean, esVegano: boolean): string {
    if (esVegano) return "100% vegano, vegetariano, a base de plantas";
    if (esVegetariano) return "vegetariano, sin carne ni mariscos";
    return "no vegetariano, contiene proteína animal/marina";
}

async function main() {
    await db.connect();
    try {
        await pgvector.registerTypes(db);

        console.log("Extrayendo platos con metadata completa desde jokitodb...");

        const result = await db.query(`
            SELECT 
                p.id_plato, 
                p.nombre_oficial, 
                c.nombre AS categoria_canonica,
                s.nombre AS seccion_menu,
                p.nivel_picante,
                p.es_vegetariano,
                p.es_vegano,
                p.temperatura::text, 
                p.sabores::text[] AS sabores,   
                p.texturas::text[] AS texturas,  
                p.tecnicas::text[] AS tecnicas,  
                p.ocasiones::text[] AS ocasiones, 
                p.alias_busqueda,    
                ARRAY_AGG(ing.nombre) FILTER (WHERE i.es_ingrediente_principal = TRUE) AS ingredientes
            FROM platos p
            LEFT JOIN categorias_canonicas c ON p.id_categoria = c.id_categoria
            LEFT JOIN secciones_menu s ON p.id_seccion = s.id_seccion
            LEFT JOIN plato_ingrediente i ON p.id_plato = i.id_plato
            LEFT JOIN ingredientes ing ON i.id_ingrediente = ing.id_ingrediente
            GROUP BY p.id_plato, c.nombre, s.nombre
            ORDER BY p.nombre_oficial;
        `);

        console.log(`Se encontraron ${result.rows.length} platos para procesar.\n`);

        for (const item of result.rows) {
            const alias = (item.alias_busqueda && item.alias_busqueda.length > 0)
                ? `(alias: ${item.alias_busqueda.join(", ")})`
                : "";

            const ingredientes = (item.ingredientes && item.ingredientes.length > 0)
                ? item.ingredientes.join(", ")
                : "ingredientes de la casa";

            const text = `
[Identidad]: ${item.nombre_oficial} ${alias}
[Categoría]: ${item.categoria_canonica ?? "general"} | [Sección de carta]: ${item.seccion_menu ?? "general"}
[Composición]: ${ingredientes}
[Sabor]: ${(item.sabores || []).join(", ") || "equilibrado"}
[Textura]: ${(item.texturas || []).join(", ") || "estándar"}
[Temperatura]: ${item.temperatura || "ambiente"}
[Técnica]: ${(item.tecnicas || []).join(", ") || "cocina tradicional"}
[Ocasión]: ${(item.ocasiones || []).join(", ") || "cualquier momento"}
[Picor]: ${obtenerDescriptorPicante(item.nivel_picante ?? 0)}
[Dieta]: ${obtenerDescriptorDieta(item.es_vegetariano, item.es_vegano)}
            `.trim();

            console.log(`Generando embedding para: ${item.nombre_oficial}...`);
            console.log(`--- Texto estructurado ---\n${text}\n---------------------------`);

            const response = await openai.embeddings.create({
                model: "text-embedding-3-small",
                dimensions: 1536,
                input: text
            });

            const embedding = response.data[0]?.embedding;
            if (!embedding) {
                throw new Error(`No se pudo generar embedding para el plato ${item.nombre_oficial}`);
            }

            await db.query(
                `UPDATE platos SET embedding=$1, updated_at=CURRENT_TIMESTAMP WHERE id_plato=$2`,
                [pgvector.toSql(embedding), item.id_plato]
            );

            console.log(`✅ Embedding actualizado exitosamente para: ${item.nombre_oficial}\n`);
        }

        console.log("🎉 Proceso finalizado: Todos los platos tienen sus embeddings sincronizados con la metadata completa.");
    } finally {
        await db.end();
    }
}

main().catch(console.error);
