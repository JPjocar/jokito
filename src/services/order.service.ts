import { pool } from "../config/db.js";
import type { AccionItemPedido, ItemCarrito, ResumenCarrito, ResultadoOperacionPedido, ResultadoGestionPedido } from "../types/menu.types.js";

export class OrderService {
    /**
     * Obtiene el pedido activo ('en_proceso') de la sesión o crea uno nuevo en la base de datos
     */
    static async obtenerOCrearPedidoActivo(idSesion: string, clienteId: string): Promise<string> {
        const res = await pool.query(`
            SELECT id_pedido 
            FROM pedidos 
            WHERE id_sesion = $1 AND estado = 'en_proceso'
            ORDER BY created_at DESC 
            LIMIT 1;
        `, [idSesion]);

        if (res.rows.length > 0) {
            return res.rows[0].id_pedido;
        }

        const nuevoRes = await pool.query(`
            INSERT INTO pedidos (id_sesion, cliente_id, estado, total)
            VALUES ($1, $2, 'en_proceso', 0.00)
            RETURNING id_pedido;
        `, [idSesion, clienteId]);

        return nuevoRes.rows[0].id_pedido;
    }

    /**
     * Busca un plato en la base de datos por nombre oficial o alias insensible a mayúsculas
     */
    static async buscarPlatoPorNombre(nombreOQuery: string): Promise<{ id_plato: string; nombre_oficial: string; precio: number } | null> {
        if (!nombreOQuery || nombreOQuery.trim().length === 0) return null;
        const limpio = nombreOQuery.trim().toLowerCase();

        // 1. Coincidencia exacta o ILIKE
        const res = await pool.query(`
            SELECT id_plato, nombre_oficial, precio::numeric AS precio
            FROM platos
            WHERE disponible_venta = TRUE
              AND (
                  LOWER(nombre_oficial) = $1
                  OR LOWER(nombre_oficial) LIKE '%' || $1 || '%'
                  OR $1 = ANY(
                      SELECT LOWER(unnest(alias_busqueda))
                  )
              )
            LIMIT 1;
        `, [limpio]);

        if (res.rows.length > 0) {
            return {
                id_plato: res.rows[0].id_plato,
                nombre_oficial: res.rows[0].nombre_oficial,
                precio: Number(res.rows[0].precio)
            };
        }

        // 2. Coincidencia por palabras individuales (ej: "choritos", "pulpo", "tequeños")
        const palabras = limpio.split(/\s+/).filter(w => w.length > 3);
        if (palabras.length > 0) {
            for (const palabra of palabras) {
                const subRes = await pool.query(`
                    SELECT id_plato, nombre_oficial, precio::numeric AS precio
                    FROM platos
                    WHERE disponible_venta = TRUE
                      AND (
                          LOWER(nombre_oficial) LIKE '%' || $1 || '%'
                          OR EXISTS (
                              SELECT 1 FROM unnest(alias_busqueda) a WHERE LOWER(a) LIKE '%' || $1 || '%'
                          )
                      )
                    LIMIT 1;
                `, [palabra]);

                if (subRes.rows.length > 0) {
                    return {
                        id_plato: subRes.rows[0].id_plato,
                        nombre_oficial: subRes.rows[0].nombre_oficial,
                        precio: Number(subRes.rows[0].precio)
                    };
                }
            }
        }

        return null;
    }

    /**
     * Agrega un ítem al pedido.
     * Si el ítem ya existe con las MISMAS notas, incrementa la cantidad.
     * Si tiene notas distintas (ej: "muy picante"), crea una fila separada en la comanda.
     */
    static async agregarItem(
        idPedido: string,
        idPlato: string,
        precioUnitario: number,
        cantidad: number = 1,
        notas?: string | null
    ): Promise<void> {
        const notaNormalizada = notas?.trim() || null;
        const cant = Math.max(1, cantidad);

        // Buscar si ya existe la misma fila con la misma nota
        const existente = await pool.query(`
            SELECT id_item, cantidad 
            FROM items_pedido
            WHERE id_pedido = $1 
              AND id_plato = $2 
              AND (($3::text IS NULL AND notas IS NULL) OR notas = $3);
        `, [idPedido, idPlato, notaNormalizada]);

        if (existente.rows.length > 0) {
            const nuevaCant = existente.rows[0].cantidad + cant;
            const nuevoSubtotal = nuevaCant * precioUnitario;
            await pool.query(`
                UPDATE items_pedido
                SET cantidad = $1, subtotal = $2, updated_at = NOW()
                WHERE id_item = $3;
            `, [nuevaCant, nuevoSubtotal, existente.rows[0].id_item]);
        } else {
            const subtotal = cant * precioUnitario;
            await pool.query(`
                INSERT INTO items_pedido (id_pedido, id_plato, cantidad, precio_unitario, subtotal, notas)
                VALUES ($1, $2, $3, $4, $5, $6);
            `, [idPedido, idPlato, cant, precioUnitario, subtotal, notaNormalizada]);
        }

        await this.recalcularTotalPedido(idPedido);
    }

    /**
     * Quita o decrementa un ítem del pedido
     */
    static async quitarItem(
        idPedido: string,
        idPlato: string,
        notas?: string | null,
        cantidadOpcional?: number
    ): Promise<void> {
        const notaNormalizada = notas?.trim() || null;

        let query = `
            SELECT id_item, cantidad, precio_unitario 
            FROM items_pedido
            WHERE id_pedido = $1 AND id_plato = $2
        `;
        const params: any[] = [idPedido, idPlato];

        if (notaNormalizada) {
            query += ` AND notas ILIKE '%' || $3 || '%'`;
            params.push(notaNormalizada);
        }

        query += ` ORDER BY created_at DESC LIMIT 1;`;
        const res = await pool.query(query, params);

        if (res.rows.length > 0) {
            const item = res.rows[0];
            if (cantidadOpcional && cantidadOpcional < item.cantidad) {
                const nuevaCant = item.cantidad - cantidadOpcional;
                const nuevoSubtotal = nuevaCant * Number(item.precio_unitario);
                await pool.query(`
                    UPDATE items_pedido 
                    SET cantidad = $1, subtotal = $2, updated_at = NOW()
                    WHERE id_item = $3;
                `, [nuevaCant, nuevoSubtotal, item.id_item]);
            } else {
                await pool.query(`
                    DELETE FROM items_pedido 
                    WHERE id_item = $1;
                `, [item.id_item]);
            }

            await this.recalcularTotalPedido(idPedido);
        }
    }

    /**
     * Modifica un plato del pedido de forma unificada e inteligente:
     * - Puede cambiar solo la cantidad (ej: de 1 a 2).
     * - Puede cambiar o asignar notas (ej: "sin cebolla").
     * - Realiza desglose parcial (SPLIT) cuando el cliente pide nota para solo una parte de las porciones que ya tiene
     *   (ej: tenía 2 choritos normales y dice "uno que sea picante" -> reduce los normales a 1 y crea 1 con picante).
     */
    static async modificarItem(
        idPedido: string,
        idPlato: string,
        nuevaCantidad?: number | null,
        nuevasNotas?: string | null
    ): Promise<void> {
        let notaNormalizada = nuevasNotas?.trim() || null;
        let cantidadPersonalizar = (nuevaCantidad && nuevaCantidad > 0) ? nuevaCantidad : 1;

        // Limpieza defensiva y extracción partitiva (ej: "uno que sea picante", "a uno ponle picante", "uno picante")
        if (notaNormalizada) {
            const splitMatch = notaNormalizada.match(/^(?:a\s+)?(?:uno|una|1)\s+(?:que\s+sea\s+|que\s+est[eé]\s+|con\s+|sin\s+|ponle\s+|lo\s+quiero\s+|le\s+colocas\s+)?(.*)$/i);
            if (splitMatch && splitMatch[1]) {
                const resto = splitMatch[1].trim();
                if (resto.length > 0) {
                    notaNormalizada = resto;
                    cantidadPersonalizar = 1;
                }
            }
        }

        // 1. Obtener todos los items existentes para este plato en el pedido
        const resExistentes = await pool.query(`
            SELECT id_item, cantidad, precio_unitario, notas
            FROM items_pedido
            WHERE id_pedido = $1 AND id_plato = $2
            ORDER BY created_at ASC;
        `, [idPedido, idPlato]);

        const itemsExistentes = resExistentes.rows;

        // Si no existía en el pedido, lo insertamos directamente
        if (itemsExistentes.length === 0) {
            const platoRes = await pool.query(`SELECT precio FROM platos WHERE id_plato = $1;`, [idPlato]);
            if (platoRes.rows.length > 0) {
                const cantidadInicial = (nuevaCantidad && nuevaCantidad > 0) ? nuevaCantidad : 1;
                await this.agregarItem(idPedido, idPlato, Number(platoRes.rows[0].precio), cantidadInicial, notaNormalizada);
            }
            return;
        }

        const totalCantidadActual = itemsExistentes.reduce((sum, it) => sum + Number(it.cantidad), 0);
        const precioUnitario = Number(itemsExistentes[0].precio_unitario);

        // Caso 1: Eliminación si nuevaCantidad <= 0
        if (nuevaCantidad !== undefined && nuevaCantidad !== null && nuevaCantidad <= 0) {
            await this.quitarItem(idPedido, idPlato, notaNormalizada);
            return;
        }

        // Caso 2: Modificación con notas (personalización / split)
        if (notaNormalizada !== null) {
            if (cantidadPersonalizar < totalCantidadActual) {
                // DESGLOSE PARCIAL (SPLIT):
                // E.g.: Tiene 2 normales, y pide nota para 1.
                // Buscamos un item que NO tenga esa nota para reducirle la cantidad
                const itemBase = itemsExistentes.find(it => it.notas !== notaNormalizada) || itemsExistentes[0];
                const nuevaCantBase = Number(itemBase.cantidad) - cantidadPersonalizar;

                if (nuevaCantBase > 0) {
                    const subtotalBase = nuevaCantBase * precioUnitario;
                    await pool.query(`
                        UPDATE items_pedido 
                        SET cantidad = $1, subtotal = $2, updated_at = NOW() 
                        WHERE id_item = $3;
                    `, [nuevaCantBase, subtotalBase, itemBase.id_item]);
                } else {
                    await pool.query(`DELETE FROM items_pedido WHERE id_item = $1;`, [itemBase.id_item]);
                }

                // Agregamos la fila separada con la nota especificada
                await this.agregarItem(idPedido, idPlato, precioUnitario, cantidadPersonalizar, notaNormalizada);
            } else {
                // Aplica la nota a todas las porciones
                await pool.query(`DELETE FROM items_pedido WHERE id_pedido = $1 AND id_plato = $2;`, [idPedido, idPlato]);
                const cantFinal = (nuevaCantidad && nuevaCantidad > 0) ? nuevaCantidad : totalCantidadActual;
                await this.agregarItem(idPedido, idPlato, precioUnitario, cantFinal, notaNormalizada);
            }
        } 
        // Caso 3: Solo cambio de cantidad total
        else if (nuevaCantidad !== undefined && nuevaCantidad !== null) {
            if (itemsExistentes.length === 1) {
                const subtotal = nuevaCantidad * precioUnitario;
                await pool.query(`
                    UPDATE items_pedido 
                    SET cantidad = $1, subtotal = $2, updated_at = NOW() 
                    WHERE id_item = $3;
                `, [nuevaCantidad, subtotal, itemsExistentes[0].id_item]);
            } else {
                await pool.query(`DELETE FROM items_pedido WHERE id_pedido = $1 AND id_plato = $2;`, [idPedido, idPlato]);
                await this.agregarItem(idPedido, idPlato, precioUnitario, nuevaCantidad, null);
            }
        }

        await this.recalcularTotalPedido(idPedido);
    }

    /**
     * Alias compatible hacia modificarItem
     */
    static async modificarCantidad(
        idPedido: string,
        idPlato: string,
        nuevaCantidad: number,
        notas?: string | null
    ): Promise<void> {
        await this.modificarItem(idPedido, idPlato, nuevaCantidad, notas);
    }

    /**
     * Confirma el pedido pasando su estado a 'confirmado'
     */
    static async confirmarPedido(idPedido: string): Promise<boolean> {
        const res = await pool.query(`
            UPDATE pedidos
            SET estado = 'confirmado', updated_at = NOW()
            WHERE id_pedido = $1 AND total > 0
            RETURNING id_pedido;
        `, [idPedido]);

        return res.rows.length > 0;
    }

    /**
     * Cancela o vacía el pedido activo
     */
    static async cancelarTodo(idPedido: string): Promise<void> {
        await pool.query(`DELETE FROM items_pedido WHERE id_pedido = $1;`, [idPedido]);
        await pool.query(`UPDATE pedidos SET total = 0.00, updated_at = NOW() WHERE id_pedido = $1;`, [idPedido]);
    }

    /**
     * Recalcula el total del pedido con precisión numérica en PostgreSQL
     */
    private static async recalcularTotalPedido(idPedido: string): Promise<void> {
        await pool.query(`
            UPDATE pedidos
            SET total = COALESCE((
                SELECT SUM(subtotal) FROM items_pedido WHERE id_pedido = $1
            ), 0.00),
            updated_at = NOW()
            WHERE id_pedido = $1;
        `, [idPedido]);
    }

    /**
     * Obtiene el resumen del carrito / comanda actual para la sesión
     */
    static async obtenerResumenCarrito(idSesion: string): Promise<ResumenCarrito | null> {
        const pedidoRes = await pool.query(`
            SELECT id_pedido, estado, total::numeric AS total
            FROM pedidos
            WHERE id_sesion = $1 AND estado IN ('en_proceso', 'confirmado')
            ORDER BY created_at DESC
            LIMIT 1;
        `, [idSesion]);

        if (pedidoRes.rows.length === 0) return null;

        const pedido = pedidoRes.rows[0];

        const itemsRes = await pool.query(`
            SELECT 
                i.id_item,
                i.id_plato,
                p.nombre_oficial,
                i.cantidad,
                i.precio_unitario::numeric AS precio_unitario,
                i.subtotal::numeric AS subtotal,
                i.notas
            FROM items_pedido i
            JOIN platos p ON i.id_plato = p.id_plato
            WHERE i.id_pedido = $1
            ORDER BY i.created_at ASC;
        `, [pedido.id_pedido]);

        const items: ItemCarrito[] = itemsRes.rows.map(r => ({
            id_item: r.id_item,
            id_plato: r.id_plato,
            nombre_oficial: r.nombre_oficial,
            cantidad: Number(r.cantidad),
            precio_unitario: Number(r.precio_unitario),
            subtotal: Number(r.subtotal),
            notas: r.notas || null
        }));

        const cantidadItems = items.reduce((acc, curr) => acc + curr.cantidad, 0);

        return {
            id_pedido: pedido.id_pedido,
            estado: pedido.estado,
            items,
            total: Number(pedido.total),
            cantidad_items: cantidadItems
        };
    }

    /**
     * Procesa una lista de acciones de pedido generadas por la IA con reporte y feedback bidireccional detallado
     */
    static async procesarAccionesConFeedback(
        idSesion: string,
        clienteId: string,
        acciones: AccionItemPedido[] = []
    ): Promise<ResultadoGestionPedido> {
        const idPedido = await this.obtenerOCrearPedidoActivo(idSesion, clienteId);
        const operaciones: ResultadoOperacionPedido[] = [];

        for (const accion of acciones) {
            switch (accion.accion) {
                case "agregar": {
                    if (!accion.nombre_plato) {
                        operaciones.push({
                            accion: "agregar",
                            exito: false,
                            mensaje: "No se indicó el nombre del plato a agregar."
                        });
                        break;
                    }

                    const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                    if (!plato) {
                        operaciones.push({
                            accion: "agregar",
                            exito: false,
                            nombre_solicitado: accion.nombre_plato,
                            mensaje: `El plato o producto "${accion.nombre_plato}" NO existe en la carta activa ni en los alias del restaurante.`
                        });
                        break;
                    }

                    const cant = accion.cantidad || 1;
                    const notaNorm = accion.notas?.trim() || "";
                    const esPartitiva = /^(?:a\s+)?(?:uno|una|1)\s+/i.test(notaNorm);

                    const itemsExistentes = await pool.query(
                        `SELECT id_item, cantidad FROM items_pedido WHERE id_pedido = $1 AND id_plato = $2;`,
                        [idPedido, plato.id_plato]
                    );

                    if (esPartitiva && itemsExistentes.rows.length > 0) {
                        await this.modificarItem(idPedido, plato.id_plato, cant, accion.notas);
                        operaciones.push({
                            accion: "modificar",
                            exito: true,
                            nombre_solicitado: accion.nombre_plato,
                            plato_oficial: plato.nombre_oficial,
                            cantidad: cant,
                            notas: accion.notas,
                            mensaje: `Se desglosó y personalizó ${cant}x ${plato.nombre_oficial} con nota "${accion.notas}".`
                        });
                    } else {
                        await this.agregarItem(
                            idPedido,
                            plato.id_plato,
                            plato.precio,
                            cant,
                            accion.notas
                        );
                        const aliasDetalle = (accion.nombre_plato.toLowerCase().trim() !== plato.nombre_oficial.toLowerCase().trim())
                            ? ` (solicitado como "${accion.nombre_plato}")`
                            : "";
                        operaciones.push({
                            accion: "agregar",
                            exito: true,
                            nombre_solicitado: accion.nombre_plato,
                            plato_oficial: plato.nombre_oficial,
                            cantidad: cant,
                            notas: accion.notas,
                            mensaje: `Se agregó ${cant}x ${plato.nombre_oficial}${aliasDetalle} a S/ ${plato.precio.toFixed(2)} c/u.`
                        });
                    }
                    break;
                }

                case "modificar":
                case "modificar_cantidad": {
                    if (!accion.nombre_plato) {
                        operaciones.push({
                            accion: "modificar",
                            exito: false,
                            mensaje: "No se indicó el plato a modificar."
                        });
                        break;
                    }

                    const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                    if (!plato) {
                        operaciones.push({
                            accion: "modificar",
                            exito: false,
                            nombre_solicitado: accion.nombre_plato,
                            mensaje: `El plato "${accion.nombre_plato}" no fue encontrado en la carta ni en los alias.`
                        });
                        break;
                    }

                    await this.modificarItem(idPedido, plato.id_plato, accion.cantidad, accion.notas);
                    const aliasDetalle = (accion.nombre_plato.toLowerCase().trim() !== plato.nombre_oficial.toLowerCase().trim())
                        ? ` (solicitado como "${accion.nombre_plato}")`
                        : "";
                    operaciones.push({
                        accion: "modificar",
                        exito: true,
                        nombre_solicitado: accion.nombre_plato,
                        plato_oficial: plato.nombre_oficial,
                        cantidad: accion.cantidad,
                        notas: accion.notas,
                        mensaje: `Se modificó ${plato.nombre_oficial}${aliasDetalle}${accion.cantidad ? ` a ${accion.cantidad} porciones` : ""}${accion.notas ? ` con nota "${accion.notas}"` : ""}.`
                    });
                    break;
                }

                case "quitar": {
                    if (!accion.nombre_plato) {
                        operaciones.push({
                            accion: "quitar",
                            exito: false,
                            mensaje: "No se indicó el plato a retirar."
                        });
                        break;
                    }

                    const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                    if (!plato) {
                        operaciones.push({
                            accion: "quitar",
                            exito: false,
                            nombre_solicitado: accion.nombre_plato,
                            mensaje: `No se encontró el plato "${accion.nombre_plato}" para retirar.`
                        });
                        break;
                    }

                    await this.quitarItem(idPedido, plato.id_plato, accion.notas, accion.cantidad);
                    operaciones.push({
                        accion: "quitar",
                        exito: true,
                        nombre_solicitado: accion.nombre_plato,
                        plato_oficial: plato.nombre_oficial,
                        cantidad: accion.cantidad,
                        notas: accion.notas,
                        mensaje: `Se retiró ${accion.cantidad ? `${accion.cantidad}x ` : ""}${plato.nombre_oficial} del pedido.`
                    });
                    break;
                }

                case "confirmar": {
                    const ok = await this.confirmarPedido(idPedido);
                    operaciones.push({
                        accion: "confirmar",
                        exito: ok,
                        mensaje: ok
                            ? "Pedido confirmado exitosamente y enviado a cocina."
                            : "No se pudo confirmar el pedido porque el carrito está vacío o el total es cero."
                    });
                    break;
                }

                case "cancelar_todo": {
                    await this.cancelarTodo(idPedido);
                    operaciones.push({
                        accion: "cancelar_todo",
                        exito: true,
                        mensaje: "Se vació y canceló todo el pedido activo."
                    });
                    break;
                }

                case "ver_carrito": {
                    operaciones.push({
                        accion: "ver_carrito",
                        exito: true,
                        mensaje: "Consulta del estado actual de la comanda."
                    });
                    break;
                }
            }
        }

        const carrito = await this.obtenerResumenCarrito(idSesion);
        return {
            carrito,
            operaciones
        };
    }

    /**
     * Procesa una lista de acciones de pedido (compatibilidad anterior)
     */
    static async procesarAcciones(
        idSesion: string,
        clienteId: string,
        acciones: AccionItemPedido[] = []
    ): Promise<ResumenCarrito | null> {
        const resultado = await this.procesarAccionesConFeedback(idSesion, clienteId, acciones);
        return resultado.carrito;
    }

    /**
     * Formatea el carrito como texto para el contexto de la IA y el resumen de comanda,
     * incluyendo el reporte de acciones ejecutadas por las tools.
     */
    static formatearParaPrompt(carrito: ResumenCarrito | null, operaciones?: ResultadoOperacionPedido[]): string {
        let feedbackReporte = "";
        if (operaciones && operaciones.length > 0) {
            const lineasOps = operaciones.map(op => {
                if (op.exito) {
                    return `✓ [ACCIÓN REALIZADA CON ÉXITO] ${op.mensaje}`;
                } else {
                    return `✗ [ACCIÓN FALLIDA / NO REALIZADA] ${op.mensaje}`;
                }
            }).join("\n");

            feedbackReporte = `REPORTE DE ACCIONES EJECUTADAS POR EL SISTEMA (FEEDBACK DE LA HERRAMIENTA DE PEDIDOS):
${lineasOps}

`;
        }

        if (!carrito || carrito.items.length === 0) {
            return `${feedbackReporte}CARRITO / COMANDA ACTUAL: El carrito está vacío. Aún no se han agregado platos.`;
        }

        const lineasItems = carrito.items.map((it) => {
            let res = `• *${it.cantidad}x ${it.nombre_oficial}* — *S/ ${it.subtotal.toFixed(2)}*`;
            if (it.cantidad > 1) {
                res += `\n  ↳ _S/ ${it.precio_unitario.toFixed(2)} c/u_`;
            }
            if (it.notas) {
                res += `\n  ↳ _Nota: ${it.notas}_`;
            }
            return res;
        }).join("\n");

        return `${feedbackReporte}ESTADO ACTUAL DE LA COMANDA / PEDIDO (Base de datos oficial):
*TU PEDIDO:*
${lineasItems}
──────────────────
*TOTAL: S/ ${carrito.total.toFixed(2)}*
(Estado: ${carrito.estado === 'confirmado' ? 'CONFIRMADO' : 'EN PROCESO'})`;
    }
}

