import { pool } from "../config/db.js";
import type { MensajeChat } from "../types/menu.types.js";

export interface InfoSesion {
    id_sesion: string;
    es_nueva: boolean;
    mensajes: MensajeChat[];
}

export class SessionService {
    /**
     * Obtiene la sesión activa del cliente o crea una nueva si ha expirado (más de X minutos de inactividad).
     * @param clienteId Teléfono de WhatsApp, ID de usuario o identificador de navegador.
     * @param sessionIdSolicitado Opcional, ID explícito de sesión si el cliente lo envía.
     * @param timeoutMinutos Tiempo de inactividad permitido antes de abrir una sesión limpia (default: 35 min).
     */
    static async obtenerOCrearSesion(
        clienteId: string,
        sessionIdSolicitado?: string,
        timeoutMinutos: number = 35
    ): Promise<InfoSesion> {
        // 1. Si el cliente envió un sessionId explícito, intentamos recuperarlo
        if (sessionIdSolicitado) {
            const sesionRes = await pool.query(`
                SELECT id_sesion, estado, updated_at,
                       EXTRACT(EPOCH FROM (NOW() - updated_at)) / 60 AS minutos_inactivo
                FROM sesiones_chat
                WHERE id_sesion = $1;
            `, [sessionIdSolicitado]);

            if (sesionRes.rows.length > 0) {
                const s = sesionRes.rows[0];
                const minutosInactivo = Number(s.minutos_inactivo);

                if (s.estado === "activa" && minutosInactivo <= timeoutMinutos) {
                    // Actualizar marca de tiempo
                    await pool.query(`
                        UPDATE sesiones_chat 
                        SET updated_at = NOW() 
                        WHERE id_sesion = $1;
                    `, [s.id_sesion]);

                    const mensajes = await this.obtenerMensajesSesion(s.id_sesion);
                    return { id_sesion: s.id_sesion, es_nueva: false, mensajes };
                } else {
                    // Ha expirado: marcarla como tal
                    await pool.query(`
                        UPDATE sesiones_chat 
                        SET estado = 'expirada' 
                        WHERE id_sesion = $1;
                    `, [s.id_sesion]);
                }
            }
        }

        // 2. Buscar la última sesión activa del cliente
        const ultimaSesionRes = await pool.query(`
            SELECT id_sesion, estado, updated_at,
                   EXTRACT(EPOCH FROM (NOW() - updated_at)) / 60 AS minutos_inactivo
            FROM sesiones_chat
            WHERE cliente_id = $1 AND estado = 'activa'
            ORDER BY updated_at DESC
            LIMIT 1;
        `, [clienteId]);

        if (ultimaSesionRes.rows.length > 0) {
            const s = ultimaSesionRes.rows[0];
            const minutosInactivo = Number(s.minutos_inactivo);

            if (minutosInactivo <= timeoutMinutos) {
                // Reutilizar sesión activa
                await pool.query(`
                    UPDATE sesiones_chat 
                    SET updated_at = NOW() 
                    WHERE id_sesion = $1;
                `, [s.id_sesion]);

                const mensajes = await this.obtenerMensajesSesion(s.id_sesion);
                return { id_sesion: s.id_sesion, es_nueva: false, mensajes };
            } else {
                // Expirar la sesión anterior
                await pool.query(`
                    UPDATE sesiones_chat 
                    SET estado = 'expirada' 
                    WHERE id_sesion = $1;
                `, [s.id_sesion]);
            }
        }

        // 3. Crear nueva sesión activa
        const nuevaSesionRes = await pool.query(`
            INSERT INTO sesiones_chat (cliente_id, estado)
            VALUES ($1, 'activa')
            RETURNING id_sesion;
        `, [clienteId]);

        const nuevaId = nuevaSesionRes.rows[0].id_sesion;
        return { id_sesion: nuevaId, es_nueva: true, mensajes: [] };
    }

    /**
     * Guarda un mensaje (del usuario o del asistente) y actualiza el timestamp de la sesión
     */
    static async guardarMensaje(
        id_sesion: string,
        rol: "user" | "assistant",
        contenido: string
    ): Promise<void> {
        await pool.query(`
            INSERT INTO mensajes_chat (id_sesion, rol, contenido)
            VALUES ($1, $2, $3);
        `, [id_sesion, rol, contenido]);

        await pool.query(`
            UPDATE sesiones_chat 
            SET updated_at = NOW() 
            WHERE id_sesion = $1;
        `, [id_sesion]);
    }

    /**
     * Obtiene los mensajes ordenados cronológicamente de una sesión (tope de seguridad de 30)
     */
    static async obtenerMensajesSesion(id_sesion: string, limiteSeguridad = 30): Promise<MensajeChat[]> {
        const res = await pool.query(`
            SELECT rol, contenido, created_at
            FROM (
                SELECT rol, contenido, created_at
                FROM mensajes_chat
                WHERE id_sesion = $1
                ORDER BY created_at DESC
                LIMIT $2
            ) sub
            ORDER BY created_at ASC;
        `, [id_sesion, limiteSeguridad]);

        return res.rows.map(r => ({
            rol: r.rol as "user" | "assistant",
            contenido: r.contenido,
            created_at: r.created_at
        }));
    }
}

