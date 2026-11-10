import pgvector from "pgvector/pg";
import { pool, ensureVectorTypes } from "../config/db.js";
import { AiService } from "./ai.service.js";

export interface IngredienteInput {
    nombre: string;
    es_principal: boolean;
    alergeno?: string;
}

export interface CrearPlatoInput {
    nombre_oficial: string;
    id_categoria: number;
    id_seccion?: number | null;
    precio: number;
    disponible_venta?: boolean;
    nivel_picante?: number;
    tiempo_preparacion_minutos?: number;
    temperatura: string;
    es_vegetariano?: boolean;
    es_vegano?: boolean;
    sabores?: string[];
    texturas?: string[];
    tecnicas?: string[];
    ocasiones?: string[];
    alias_busqueda?: string[];
    ingredientes?: IngredienteInput[];
}

export class DishService {
    /**
     * Obtiene los metadatos de categorías, secciones, alérgenos y tipos para alimentar el formulario
     */
    static async obtenerMetadatos() {
        const [catRes, secRes, ingRes] = await Promise.all([
            pool.query(`SELECT id_categoria, nombre, descripcion FROM categorias_canonicas ORDER BY id_categoria ASC;`),
            pool.query(`SELECT id_seccion, nombre, descripcion FROM secciones_menu ORDER BY id_seccion ASC;`),
            pool.query(`SELECT DISTINCT nombre, alergeno_principal FROM ingredientes ORDER BY nombre ASC;`)
        ]);

        return {
            categorias: catRes.rows,
            secciones: secRes.rows,
            ingredientes_existentes: ingRes.rows,
            temperaturas: ["frío", "caliente", "tibio", "helado", "ambiente"],
            sabores: ["salado", "dulce", "ácido", "amargo", "umami"],
            texturas: ["crujiente", "cremoso", "líquido", "fibroso", "esponjoso", "gelatinoso", "seco", "jugoso"],
            tecnicas: ["frito", "horneado", "parrilla", "brasa", "hervido", "salteado", "crudo", "al_vapor"],
            ocasiones: ["entrada", "plato_fuerte", "piqueo", "desayuno", "postre", "resaca", "ligero", "contundente"],
            alergenos: ["ninguno", "mariscos", "pescado", "gluten", "lacteos", "huevo", "soya", "frutos_secos"]
        };
    }

    /**
     * Lista todos los platos registrados con sus categorías, ingredientes y alérgenos
     */
    static async listarPlatos() {
        const res = await pool.query(`
            SELECT 
                p.id_plato,
                p.nombre_oficial,
                c.nombre AS categoria,
                s.nombre AS seccion,
                p.precio::numeric AS precio,
                p.disponible_venta,
                p.nivel_picante,
                p.temperatura,
                p.tiempo_preparacion_minutos,
                p.es_vegetariano,
                p.es_vegano,
                p.sabores::text[] AS sabores,
                p.texturas::text[] AS texturas,
                p.tecnicas::text[] AS tecnicas,
                p.ocasiones::text[] AS ocasiones,
                p.alias_busqueda,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = TRUE) AS principales,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = FALSE) AS secundarios,
                ARRAY_AGG(DISTINCT ing.alergeno_principal::text) FILTER (WHERE ing.alergeno_principal IS NOT NULL AND ing.alergeno_principal != 'ninguno') AS alergenos,
                (p.embedding IS NOT NULL) AS tiene_embedding,
                p.created_at
            FROM platos p
            LEFT JOIN categorias_canonicas c ON p.id_categoria = c.id_categoria
            LEFT JOIN secciones_menu s ON p.id_seccion = s.id_seccion
            LEFT JOIN plato_ingrediente i ON p.id_plato = i.id_plato
            LEFT JOIN ingredientes ing ON i.id_ingrediente = ing.id_ingrediente
            GROUP BY p.id_plato, c.nombre, s.nombre
            ORDER BY c.nombre, p.nombre_oficial ASC;
        `);

        return res.rows;
    }

    /**
     * Registra un nuevo plato, gestiona sus ingredientes y genera automáticamente su vector embedding
     */
    static async crearPlato(data: CrearPlatoInput) {
        await ensureVectorTypes();

        if (!data.nombre_oficial || data.nombre_oficial.trim().length === 0) {
            throw new Error("El nombre oficial del plato es obligatorio.");
        }
        if (data.precio === undefined || isNaN(Number(data.precio)) || Number(data.precio) < 0) {
            throw new Error("El precio debe ser un número válido mayor o igual a 0.");
        }
        if (!data.id_categoria) {
            throw new Error("Debe seleccionar una categoría canónica válida.");
        }

        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            // 1. Obtener nombres de categoría y sección para el texto del embedding
            const catRes = await client.query(
                `SELECT nombre FROM categorias_canonicas WHERE id_categoria = $1;`,
                [data.id_categoria]
            );
            const nombreCategoria = catRes.rows[0]?.nombre || "general";

            let nombreSeccion = "general";
            if (data.id_seccion) {
                const secRes = await client.query(
                    `SELECT nombre FROM secciones_menu WHERE id_seccion = $1;`,
                    [data.id_seccion]
                );
                nombreSeccion = secRes.rows[0]?.nombre || "general";
            }

            // 2. Insertar plato inicial sin embedding para obtener id_plato
            const insertPlatoSql = `
                INSERT INTO platos (
                    nombre_oficial,
                    id_categoria,
                    id_seccion,
                    precio,
                    disponible_venta,
                    nivel_picante,
                    tiempo_preparacion_minutos,
                    temperatura,
                    es_vegetariano,
                    es_vegano,
                    sabores,
                    texturas,
                    tecnicas,
                    ocasiones,
                    alias_busqueda
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                RETURNING id_plato, nombre_oficial, precio;
            `;

            const platoRes = await client.query(insertPlatoSql, [
                data.nombre_oficial.trim(),
                data.id_categoria,
                data.id_seccion || null,
                Number(data.precio),
                data.disponible_venta ?? true,
                data.nivel_picante ?? 0,
                data.tiempo_preparacion_minutos ?? 15,
                data.temperatura || "frío",
                data.es_vegetariano ?? false,
                data.es_vegano ?? false,
                data.sabores || [],
                data.texturas || [],
                data.tecnicas || [],
                data.ocasiones || [],
                data.alias_busqueda || []
            ]);

            const idPlato = platoRes.rows[0].id_plato;

            // 3. Procesar y vincular ingredientes
            const listaIngredientesNombres: string[] = [];

            if (data.ingredientes && Array.isArray(data.ingredientes)) {
                for (const ing of data.ingredientes) {
                    const nombreLimpio = ing.nombre?.trim();
                    if (!nombreLimpio) continue;

                    listaIngredientesNombres.push(nombreLimpio);

                    // Buscar o insertar ingrediente
                    const ingExistente = await client.query(
                        `SELECT id_ingrediente FROM ingredientes WHERE LOWER(nombre) = LOWER($1);`,
                        [nombreLimpio]
                    );

                    let idIngrediente: number;
                    if (ingExistente.rows.length > 0) {
                        idIngrediente = ingExistente.rows[0].id_ingrediente;
                        if (ing.alergeno && ing.alergeno !== "ninguno") {
                            await client.query(
                                `UPDATE ingredientes SET alergeno_principal = $1 WHERE id_ingrediente = $2;`,
                                [ing.alergeno, idIngrediente]
                            );
                        }
                    } else {
                        const nuevoIngRes = await client.query(
                            `INSERT INTO ingredientes (nombre, alergeno_principal) VALUES ($1, $2) RETURNING id_ingrediente;`,
                            [nombreLimpio, ing.alergeno || "ninguno"]
                        );
                        idIngrediente = nuevoIngRes.rows[0].id_ingrediente;
                    }

                    // Vincular en plato_ingrediente
                    await client.query(
                        `INSERT INTO plato_ingrediente (id_plato, id_ingrediente, es_ingrediente_principal)
                         VALUES ($1, $2, $3)
                         ON CONFLICT (id_plato, id_ingrediente) DO UPDATE 
                         SET es_ingrediente_principal = EXCLUDED.es_ingrediente_principal;`,
                        [idPlato, idIngrediente, ing.es_principal ?? true]
                    );
                }
            }

            // 4. Formular el texto enriquecido para el embedding vectorial
            const aliasStr = (data.alias_busqueda && data.alias_busqueda.length > 0)
                ? `(alias: ${data.alias_busqueda.join(", ")})`
                : "";

            const ingredientesStr = listaIngredientesNombres.length > 0
                ? listaIngredientesNombres.join(", ")
                : "ingredientes de la casa";

            const descriptorPicor = (nivel: number) => {
                switch (nivel) {
                    case 0: return "sin picor, no pica, suave";
                    case 1: return "toque ligero de picante, picor suave";
                    case 2: return "picante moderado";
                    case 3: return "muy picante, picor intenso";
                    default: return "sin picor";
                }
            };

            const descriptorDieta = (veg: boolean, vegAn: boolean) => {
                if (vegAn) return "100% vegano, vegetariano, a base de plantas";
                if (veg) return "vegetariano, sin carne ni mariscos";
                return "no vegetariano, contiene proteína animal/marina";
            };

            const textoSemantico = `
[Identidad]: ${data.nombre_oficial.trim()} ${aliasStr}
[Categoría]: ${nombreCategoria} | [Sección de carta]: ${nombreSeccion}
[Composición]: ${ingredientesStr}
[Sabor]: ${(data.sabores || []).join(", ") || "equilibrado"}
[Textura]: ${(data.texturas || []).join(", ") || "estándar"}
[Temperatura]: ${data.temperatura || "ambiente"}
[Técnica]: ${(data.tecnicas || []).join(", ") || "cocina tradicional"}
[Ocasión]: ${(data.ocasiones || []).join(", ") || "cualquier momento"}
[Picor]: ${descriptorPicor(data.nivel_picante ?? 0)}
[Dieta]: ${descriptorDieta(!!data.es_vegetariano, !!data.es_vegano)}
            `.trim();

            // 5. Calcular embedding con OpenAI
            const embedding = await AiService.generarEmbedding(textoSemantico);

            // 6. Actualizar el plato con su embedding vectorial
            await client.query(
                `UPDATE platos SET embedding = $1 WHERE id_plato = $2;`,
                [pgvector.toSql(embedding), idPlato]
            );

            await client.query("COMMIT");

            return {
                id_plato: idPlato,
                nombre_oficial: data.nombre_oficial.trim(),
                precio: Number(data.precio),
                vectorizado: true
            };
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * Crea una nueva categoría canónica si no existe
     */
    static async crearCategoria(nombre: string, descripcion?: string) {
        const nombreLimpio = nombre.trim();
        if (!nombreLimpio) {
            throw new Error("El nombre de la categoría es obligatorio.");
        }

        // Verificar si ya existe (case-insensitive)
        const existe = await pool.query(
            `SELECT id_categoria, nombre, descripcion FROM categorias_canonicas WHERE LOWER(nombre) = LOWER($1);`,
            [nombreLimpio]
        );
        if (existe.rows.length > 0) {
            return existe.rows[0];
        }

        const res = await pool.query(
            `INSERT INTO categorias_canonicas (nombre, descripcion) VALUES ($1, $2) RETURNING id_categoria, nombre, descripcion;`,
            [nombreLimpio, descripcion || null]
        );
        return res.rows[0];
    }

    /**
     * Crea una nueva sección de la carta si no existe
     */
    static async crearSeccion(nombre: string, descripcion?: string) {
        const nombreLimpio = nombre.trim();
        if (!nombreLimpio) {
            throw new Error("El nombre de la sección es obligatorio.");
        }

        // Verificar si ya existe (case-insensitive)
        const existe = await pool.query(
            `SELECT id_seccion, nombre, descripcion FROM secciones_menu WHERE LOWER(nombre) = LOWER($1);`,
            [nombreLimpio]
        );
        if (existe.rows.length > 0) {
            return existe.rows[0];
        }

        const res = await pool.query(
            `INSERT INTO secciones_menu (nombre, descripcion) VALUES ($1, $2) RETURNING id_seccion, nombre, descripcion;`,
            [nombreLimpio, descripcion || null]
        );
        return res.rows[0];
    }
}


