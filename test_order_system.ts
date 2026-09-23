import { SessionService } from "./src/services/session.service.js";
import { AiService } from "./src/services/ai.service.js";
import { OrderService } from "./src/services/order.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { pool } from "./src/config/db.js";

async function simulateTurn(clienteId: string, sesionId: string, mensaje: string) {
    console.log(`\n=============================================================`);
    console.log(`👤 CLIENTE: "${mensaje}"`);
    console.log(`=============================================================`);

    const infoRestaurante = await RestaurantService.obtenerInfo();
    const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

    // 1. Guardar mensaje usuario
    await SessionService.guardarMensaje(sesionId, "user", mensaje);

    // 2. Obtener estado previo del carrito
    let carrito = await OrderService.obtenerResumenCarrito(sesionId);
    const carritoPromptPrevio = OrderService.formatearParaPrompt(carrito);

    // 3. Interpretar
    const sesion = await SessionService.obtenerOCrearSesion(clienteId, sesionId);
    const interpretacion = await AiService.interpretarPedido(mensaje, sesion.mensajes, carritoPromptPrevio);
    console.log(`🎯 Intención: ${interpretacion.intencion}`);
    console.log(`📋 Acciones detectadas:`, JSON.stringify(interpretacion.acciones_pedido, null, 2));

    // 4. Procesar si es gestion_pedido
    if (interpretacion.intencion === "gestion_pedido" && interpretacion.acciones_pedido?.length) {
        carrito = await OrderService.procesarAcciones(sesionId, clienteId, interpretacion.acciones_pedido);
        console.log(`🛒 Carrito actualizado en BD:`);
        if (carrito) {
            carrito.items.forEach(it => {
                console.log(`   - ${it.cantidad}x ${it.nombre_oficial} (Nota: ${it.notas ?? 'ninguna'}) = S/ ${it.subtotal.toFixed(2)}`);
            });
            console.log(`   TOTAL EN BD: S/ ${carrito.total.toFixed(2)} | Estado: ${carrito.estado}`);
        }
    }

    // 5. Generar respuesta
    const carritoPromptActual = OrderService.formatearParaPrompt(carrito);
    const respuesta = await AiService.generarRespuestaConversacional(
        mensaje,
        [],
        sesion.mensajes,
        infoPrompt,
        interpretacion.intencion,
        carritoPromptActual
    );

    await SessionService.guardarMensaje(sesionId, "assistant", respuesta);
    console.log(`\n🤖 ASISTENTE:\n${respuesta}`);
}

async function run() {
    const testCliente = "cliente_test_pedido_" + Date.now();
    try {
        const sesion = await SessionService.obtenerOCrearSesion(testCliente);
        const sesionId = sesion.id_sesion;

        // Turno 1: Pedir 2 porciones de un plato con notas distintas
        await simulateTurn(testCliente, sesionId, "Quiero pedir dos choritos a la chalaca, pero a uno de ellos que esté muy picante");

        // Turno 2: Agregar otro plato diferente
        await simulateTurn(testCliente, sesionId, "Y también agrégame un Pulpo al Olivo");

        // Turno 3: Consultar cuenta
        await simulateTurn(testCliente, sesionId, "¿Cuánto va mi cuenta hasta ahora y qué tengo anotado?");

        // Turno 4: Cancelar específicamente el plato con la nota especial
        await simulateTurn(testCliente, sesionId, "Cancela el chorito que era muy picante, por favor");

        // Turno 5: Confirmar orden
        await simulateTurn(testCliente, sesionId, "Listo, confirmo mi pedido");

    } catch (e) {
        console.error(e);
    } finally {
        await pool.end();
    }
}

run();

