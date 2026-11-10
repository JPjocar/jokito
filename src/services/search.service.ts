import pgvector from "pgvector/pg";
import { pool, ensureVectorTypes } from "../config/db.js";
import type { InterpretacionCliente, PlatoSearchResult } from "../types/menu.types.js";

export class SearchService {
    /**
     * Ejecuta la búsqueda híbrida:
     * - Filtros deterministas: alérgenos, nivel de picante, vegetarianismo/veganismo, presupuesto, tiempo y ocasión.
     * - Ranking semántico: similitud coseno con índice HNSW sobre embeddings de 1536 dimensiones.
     * - Umbral de corte (threshold): descarta resultados irrelevantes con baja similitud (< 0.30).
     */
    static async buscarPlatos(
        interpretacion: InterpretacionCliente,
        embedding: number[],
        limit: number = 5,
        umbralMinimoSimilitud: number = 0.30
    ): Promise<PlatoSearchResult[]> {
        await ensureVectorTypes();

        const querySql = `
            SELECT 
                p.id_plato,
                p.nombre_oficial,
                c.nombre AS categoria_canonica,
                s.nombre AS seccion_menu,
                p.precio,
                p.nivel_picante,
                p.es_vegetariano,
                p.es_vegano,
                p.tiempo_preparacion_minutos,
                p.temperatura::text,
                p.sabores::text[] AS sabores,
                p.texturas::text[] AS texturas,
                p.tecnicas::text[] AS tecnicas,
                p.ocasiones::text[] AS ocasiones,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = TRUE) AS ingredientes_principales,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = FALSE) AS ingredientes_secundarios,
                ARRAY_AGG(DISTINCT ing.alergeno_principal::text) FILTER (WHERE ing.alergeno_principal IS NOT NULL AND ing.alergeno_principal != 'ninguno') AS alergenos_presentes,
                ROUND((1 - (p.embedding <=> $1::vector))::numeric, 4)::float AS similarity
            FROM platos p
            LEFT JOIN categorias_canonicas c ON p.id_categoria = c.id_categoria
            LEFT JOIN secciones_menu s ON p.id_seccion = s.id_seccion
            LEFT JOIN plato_ingrediente i ON p.id_plato = i.id_plato
            LEFT JOIN ingredientes ing ON i.id_ingrediente = ing.id_ingrediente
            WHERE p.disponible_venta = TRUE 
              AND p.embedding IS NOT NULL
              -- Categoría Canónica y Sección comercial
              AND ($2::text IS NULL OR c.nombre = $2)
              AND ($3::text IS NULL OR s.nombre = $3)
              -- Nivel de picante (rango máximo y mínimo)
              AND ($4::smallint IS NULL OR p.nivel_picante <= $4)
              AND ($5::smallint IS NULL OR p.nivel_picante >= $5)
              -- Restricciones dietéticas
              AND ($6::boolean IS NULL OR ($6 = TRUE AND p.es_vegetariano = TRUE))
              AND ($7::boolean IS NULL OR ($7 = TRUE AND p.es_vegano = TRUE))
              -- Presupuesto (precio mínimo y máximo)
              AND ($8::numeric IS NULL OR p.precio >= $8)
              AND ($9::numeric IS NULL OR p.precio <= $9)
              -- Tiempo de preparación máximo en minutos
              AND ($10::smallint IS NULL OR p.tiempo_preparacion_minutos <= $10)
              -- Ocasión de consumo
              AND ($11::text IS NULL OR $11::tipo_ocasion = ANY(p.ocasiones))
              -- Exclusión estricta de alérgenos
              AND (
                  CARDINALITY($12::text[]) = 0 OR $12 IS NULL OR NOT EXISTS (
                      SELECT 1 
                      FROM plato_ingrediente pi_sub
                      JOIN ingredientes ing_sub ON pi_sub.id_ingrediente = ing_sub.id_ingrediente
                      WHERE pi_sub.id_plato = p.id_plato
                        AND ing_sub.alergeno_principal::text = ANY($12::text[])
                  )
              )
              -- Umbral mínimo de similitud para eliminar platos irrelevantes
              AND (1 - (p.embedding <=> $1::vector)) >= $13
            GROUP BY p.id_plato, c.nombre, s.nombre
            ORDER BY p.embedding <=> $1::vector ASC
            LIMIT $14;
        `;

        const values = [
            pgvector.toSql(embedding),
            interpretacion.categoria_canonica,
            interpretacion.seccion_menu,
            interpretacion.max_nivel_picante,
            interpretacion.min_nivel_picante,
            interpretacion.solo_vegetariano,
            interpretacion.solo_vegano,
            interpretacion.precio_minimo,
            interpretacion.precio_maximo,
            interpretacion.tiempo_maximo_minutos,
            interpretacion.ocasion,
            interpretacion.alergenos_excluidos,
            umbralMinimoSimilitud,
            limit
        ];

        const { rows } = await pool.query(querySql, values);
        return rows as PlatoSearchResult[];
    }

    /**
     * Obtiene platos del catálogo general directamente desde PostgreSQL (sin cálculo de embeddings ni umbral).
     * Se usa cuando el cliente simplemente quiere conocer la carta, opciones disponibles o una categoría.
     */
    static async obtenerPlatosCatalogo(
        categoriaCanonica?: string | null,
        seccionMenu?: string | null,
        limit: number = 5
    ): Promise<PlatoSearchResult[]> {
        const querySql = `
            SELECT 
                p.id_plato,
                p.nombre_oficial,
                c.nombre AS categoria_canonica,
                s.nombre AS seccion_menu,
                p.precio,
                p.nivel_picante,
                p.es_vegetariano,
                p.es_vegano,
                p.tiempo_preparacion_minutos,
                p.temperatura::text,
                p.sabores::text[] AS sabores,
                p.texturas::text[] AS texturas,
                p.tecnicas::text[] AS tecnicas,
                p.ocasiones::text[] AS ocasiones,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = TRUE) AS ingredientes_principales,
                ARRAY_AGG(DISTINCT ing.nombre) FILTER (WHERE i.es_ingrediente_principal = FALSE) AS ingredientes_secundarios,
                ARRAY_AGG(DISTINCT ing.alergeno_principal::text) FILTER (WHERE ing.alergeno_principal IS NOT NULL AND ing.alergeno_principal != 'ninguno') AS alergenos_presentes,
                1.0::float AS similarity
            FROM platos p
            LEFT JOIN categorias_canonicas c ON p.id_categoria = c.id_categoria
            LEFT JOIN secciones_menu s ON p.id_seccion = s.id_seccion
            LEFT JOIN plato_ingrediente i ON p.id_plato = i.id_plato
            LEFT JOIN ingredientes ing ON i.id_ingrediente = ing.id_ingrediente
            WHERE p.disponible_venta = TRUE 
              AND ($1::text IS NULL OR c.nombre = $1)
              AND ($2::text IS NULL OR s.nombre = $2)
            GROUP BY p.id_plato, c.nombre, s.nombre
            ORDER BY p.id_plato ASC
            LIMIT $3;
        `;

        const { rows } = await pool.query(querySql, [
            categoriaCanonica || null,
            seccionMenu || null,
            limit
        ]);

        return rows as PlatoSearchResult[];
    }
}

