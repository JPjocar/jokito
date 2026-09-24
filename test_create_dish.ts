import { DishService } from "./src/services/dish.service.js";
import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { pool } from "./src/config/db.js";

async function run() {
    try {
        console.log("=== PRUEBA DE CREACIÓN Y VECTORIZACIÓN DE PLATO ===");

        // 1. Crear nuevo plato (Bebida: Chicha Morada Artesanal)
        const nuevo = await DishService.crearPlato({
            nombre_oficial: "Chicha Morada Artesanal",
            id_categoria: 6, // Bebidas
            id_seccion: null,
            precio: 8.50,
            disponible_venta: true,
            nivel_picante: 0,
            temperatura: "frío",
            tiempo_preparacion_minutos: 5,
            es_vegetariano: true,
            es_vegano: true,
            sabores: ["dulce", "ácido"],
            texturas: ["líquido"],
            tecnicas: ["hervido"],
            ocasiones: ["entrada", "plato_fuerte", "ligero"],
            alias_busqueda: ["chicha", "chichita morada", "refresco de maiz"],
            ingredientes: [
                { nombre: "Maíz morado", es_principal: true, alergeno: "ninguno" },
                { nombre: "Cáscara de piña", es_principal: true, alergeno: "ninguno" },
                { nombre: "Canela y clavo de olor", es_principal: false, alergeno: "ninguno" },
                { nombre: "Jugo de limón sutil", es_principal: false, alergeno: "ninguno" }
            ]
        });

        console.log("Plato creado exitosamente:", nuevo);

        // 2. Verificar en la base de datos que tiene embedding no nulo
        const checkDb = await pool.query(
            `SELECT nombre_oficial, precio, (embedding IS NOT NULL) as tiene_embedding FROM platos WHERE id_plato = $1;`,
            [nuevo.id_plato]
        );
        console.log("Verificación en PostgreSQL:", checkDb.rows[0]);

        // 3. Probar inmediatamente búsqueda con el RAG
        console.log("\n=== PRUEBA DEL ASISTENTE: ¿TIENES BEBIDAS? ===");
        const interpretacion = await AiService.interpretarPedido("¿Qué bebidas tienen disponibles?", []);
        console.log("Intención:", interpretacion.intencion);
        console.log("Query semántico:", interpretacion.query_semantico);
        console.log("Categoría canónica inferida:", interpretacion.categoria_canonica);

        const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
        const platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);
        console.log("Platos encontrados por el buscador:", platos.map(p => `${p.nombre_oficial} (S/ ${p.precio})`));

        const respuesta = await AiService.generarRespuestaConversacional(
            "¿Qué bebidas tienen disponibles?",
            platos,
            [],
            "",
            interpretacion.intencion
        );
        console.log("\n🤖 RESPUESTA ASISTENTE:\n", respuesta);

    } catch (err) {
        console.error("Error en la prueba:", err);
    } finally {
        await pool.end();
    }
}

run();
