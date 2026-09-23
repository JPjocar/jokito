import { pool } from "../config/db.js";
import type { InfoRestaurante } from "../types/menu.types.js";

export class RestaurantService {
    private static cacheInfo: InfoRestaurante | null = null;
    private static ultimaCarga: number = 0;
    private static readonly TTL_CACHE_MS = 5 * 60 * 1000; // 5 minutos en memoria

    /**
     * Obtiene la información del restaurante con caché en memoria de 5 minutos
     */
    static async obtenerInfo(forzarActualizacion = false): Promise<InfoRestaurante> {
        const ahora = Date.now();
        if (!forzarActualizacion && this.cacheInfo && ahora - this.ultimaCarga < this.TTL_CACHE_MS) {
            return this.cacheInfo;
        }

        const res = await pool.query(`
            SELECT 
                id_restaurante,
                nombre,
                descripcion,
                ciudad,
                direccion,
                referencia,
                telefono_contacto,
                horario_atencion,
                metodos_pago,
                politica_delivery,
                politica_reservas
            FROM info_restaurante 
            ORDER BY id_restaurante ASC 
            LIMIT 1;
        `);

        if (res.rows.length === 0) {
            // Fallback por defecto si aún no hay filas
            return {
                id_restaurante: 1,
                nombre: "Calamares Cevichería",
                descripcion: "Cevichería marina en Arequipa",
                ciudad: "Arequipa",
                direccion: "Av. Cayma 618, Cayma, Arequipa",
                referencia: "Frente al Parque Bolognesi",
                telefono_contacto: "+51 954 821 730",
                horario_atencion: "Lunes a Domingo de 10:30 AM a 5:30 PM",
                metodos_pago: ["Efectivo", "Yape", "Plin", "Tarjetas"],
                politica_delivery: "Delivery en Cayma, Yanahuara, Cercado y Cerro Colorado.",
                politica_reservas: "Por orden de llegada."
            };
        }

        this.cacheInfo = res.rows[0] as InfoRestaurante;
        this.ultimaCarga = ahora;
        return this.cacheInfo;
    }

    /**
     * Formatea los datos del restaurante para inyectarlos en el System Prompt de OpenAI
     */
    static formatearParaPrompt(info: InfoRestaurante): string {
        return `
INFORMACIÓN OFICIAL DEL RESTAURANTE:
- Nombre: ${info.nombre} (${info.ciudad})
- Concepto: ${info.descripcion}
- Dirección: ${info.direccion}${info.referencia ? ` (Ref: ${info.referencia})` : ""}
- Horario de atención: ${info.horario_atencion}
- Métodos de pago aceptados: ${info.metodos_pago.join(", ")}
- Cobertura y Delivery: ${info.politica_delivery ?? "Consultar por WhatsApp"}
- Reservas: ${info.politica_reservas ?? "Por orden de llegada"}
- Teléfono / WhatsApp: ${info.telefono_contacto ?? "No especificado"}
`.trim();
    }
}

