import type { Request, Response, NextFunction } from "express";
import { AiService } from "../services/ai.service.js";
import { SearchService } from "../services/search.service.js";
import { SessionService } from "../services/session.service.js";
import { RestaurantService } from "../services/restaurant.service.js";
import { OrderService } from "../services/order.service.js";
import type { SearchRequestBody, SearchApiResponse, PlatoSearchResult, ResumenCarrito } from "../types/menu.types.js";

export class SearchController {
    /**
     * Endpoint POST /home
     * Gestiona la sesión, detecta si es consulta de carta, pedidos o info del restaurante y genera la respuesta RAG
     */
    static async handleSearch(
        req: Request<unknown, unknown, SearchRequestBody>,
        res: Response<SearchApiResponse | { success: false; error: string }>,
        next: NextFunction
    ): Promise<void> {
        try {
            const { mensaje, cliente_id, session_id, limit = 5 } = req.body;

            if (!mensaje || typeof mensaje !== "string" || mensaje.trim().length === 0) {
                res.status(400).json({
                    success: false,
                    error: "El campo 'mensaje' es obligatorio y debe ser una cadena de texto no vacía."
                });
                return;
            }

            const parsedLimit = Math.max(1, Math.min(Number(limit) || 5, 20));
            const idCliente = cliente_id?.trim() || "cliente_web_anonimo";

            // 1. Obtener información del restaurante (desde caché en memoria)
            const infoRestaurante = await RestaurantService.obtenerInfo();
            const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

            // 2. Obtener o crear sesión activa del cliente
            const sesion = await SessionService.obtenerOCrearSesion(idCliente, session_id?.trim());

            // 3. Guardar el mensaje del usuario en el historial
            await SessionService.guardarMensaje(sesion.id_sesion, "user", mensaje.trim());

            // 4. Obtener estado previo del carrito para contexto de la IA
            let carrito: ResumenCarrito | null = await OrderService.obtenerResumenCarrito(sesion.id_sesion);
            const carritoPromptPrevio = OrderService.formatearParaPrompt(carrito);

            // 5. Interpretar la intención y parámetros considerando el historial y el carrito
            const interpretacion = await AiService.interpretarPedido(
                mensaje.trim(),
                sesion.mensajes,
                carritoPromptPrevio
            );

            // 6. Si es gestión de pedido, ejecutar las acciones sobre la base de datos
            if (interpretacion.intencion === "gestion_pedido" && interpretacion.acciones_pedido?.length) {
                carrito = await OrderService.procesarAcciones(
                    sesion.id_sesion,
                    idCliente,
                    interpretacion.acciones_pedido
                );
            }

            // 7. Búsqueda de platos (solo si la intención involucra la carta)
            let platos: PlatoSearchResult[] = [];
            if (interpretacion.intencion === "consulta_carta" || interpretacion.intencion === "mixta") {
                const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
                platos = await SearchService.buscarPlatos(interpretacion, embedding, parsedLimit);
            }

            // 8. Generar respuesta conversacional con identidad de Calamares Cevicheria
            const carritoPromptActual = OrderService.formatearParaPrompt(carrito);
            const respuesta_asistente = await AiService.generarRespuestaConversacional(
                mensaje.trim(),
                platos,
                sesion.mensajes,
                infoPrompt,
                interpretacion.intencion,
                carritoPromptActual
            );

            // 9. Guardar la respuesta del asistente en el historial
            await SessionService.guardarMensaje(sesion.id_sesion, "assistant", respuesta_asistente);

            res.status(200).json({
                success: true,
                session_id: sesion.id_sesion,
                es_nueva_sesion: sesion.es_nueva,
                pedido_original: mensaje.trim(),
                interpretacion,
                total_encontrados: platos.length,
                respuesta_asistente,
                platos,
                carrito: carrito || null
            });
        } catch (error) {
            next(error);
        }
    }
}
