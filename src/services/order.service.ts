import { pool } from "../config/db.js";
import type { AccionItemPedido, ItemCarrito, ResumenCarrito } from "../types/menu.types.js";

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
     * Modifica la cantidad de un ítem existente
     */
    static async modificarCantidad(
        idPedido: string,
        idPlato: string,
        nuevaCantidad: number,
        notas?: string | null
    ): Promise<void> {
        if (nuevaCantidad <= 0) {
            await this.quitarItem(idPedido, idPlato, notas);
            return;
        }

        const notaNormalizada = notas?.trim() || null;
        let query = `
            SELECT id_item, precio_unitario 
            FROM items_pedido
            WHERE id_pedido = $1 AND id_plato = $2
        `;
        const params: any[] = [idPedido, idPlato];

        if (notaNormalizada) {
            query += ` AND notas ILIKE '%' || $3 || '%'`;
            params.push(notaNormalizada);
        }
        query += ` LIMIT 1;`;

        const res = await pool.query(query, params);
        if (res.rows.length > 0) {
            const subtotal = nuevaCantidad * Number(res.rows[0].precio_unitario);
            await pool.query(`
                UPDATE items_pedido
                SET cantidad = $1, subtotal = $2, updated_at = NOW()
                WHERE id_item = $3;
            `, [nuevaCantidad, subtotal, res.rows[0].id_item]);

            await this.recalcularTotalPedido(idPedido);
        }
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
     * Procesa una lista de acciones de pedido generadas por la IA
     */
    static async procesarAcciones(
        idSesion: string,
        clienteId: string,
        acciones: AccionItemPedido[] = []
    ): Promise<ResumenCarrito | null> {
        const idPedido = await this.obtenerOCrearPedidoActivo(idSesion, clienteId);

        for (const accion of acciones) {
            switch (accion.accion) {
                case "agregar": {
                    if (accion.nombre_plato) {
                        const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                        if (plato) {
                            await this.agregarItem(
                                idPedido,
                                plato.id_plato,
                                plato.precio,
                                accion.cantidad || 1,
                                accion.notas
                            );
                        }
                    }
                    break;
                }
                case "quitar": {
                    if (accion.nombre_plato) {
                        const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                        if (plato) {
                            await this.quitarItem(idPedido, plato.id_plato, accion.notas, accion.cantidad);
                        }
                    }
                    break;
                }
                case "modificar_cantidad": {
                    if (accion.nombre_plato && accion.cantidad !== undefined) {
                        const plato = await this.buscarPlatoPorNombre(accion.nombre_plato);
                        if (plato) {
                            await this.modificarCantidad(idPedido, plato.id_plato, accion.cantidad, accion.notas);
                        }
                    }
                    break;
                }
                case "confirmar": {
                    await this.confirmarPedido(idPedido);
                    break;
                }
                case "cancelar_todo": {
                    await this.cancelarTodo(idPedido);
                    break;
                }
                case "ver_carrito": {
                    // Solo consulta
                    break;
                }
            }
        }

        return await this.obtenerResumenCarrito(idSesion);
    }

    /**
     * Formatea el carrito como texto para el contexto de la IA
     */
    static formatearParaPrompt(carrito: ResumenCarrito | null): string {
        if (!carrito || carrito.items.length === 0) {
            return "CARRITO / COMANDA ACTUAL: El carrito está vacío. Aún no se han agregado platos.";
        }

        const lineasItems = carrito.items.map((it, idx) => {
            const notaStr = it.notas ? ` [Nota especial: ${it.notas}]` : "";
            return `• Fila ${idx + 1}: ${it.cantidad}x ${it.nombre_oficial}${notaStr} — S/ ${it.precio_unitario.toFixed(2)} c/u (Subtotal: S/ ${it.subtotal.toFixed(2)})`;
        }).join("\n");

        return `ESTADO ACTUAL DE LA COMANDA / PEDIDO (Base de datos oficial):
${lineasItems}
TOTAL MATEMÁTICO: S/ ${carrito.total.toFixed(2)} (${carrito.cantidad_items} ${carrito.cantidad_items === 1 ? 'porción' : 'porciones'} en total)
ESTADO: ${carrito.estado === 'confirmado' ? 'CONFIRMADO (Listo para cocina)' : 'EN PROCESO (Abierto)'}`;
    }
}

