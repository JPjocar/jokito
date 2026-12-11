import test from "node:test";
import assert from "node:assert/strict";
import { AiService } from "../src/services/ai.service.js";
import { emptyRestrictions } from "../src/domain/order.js";
import { AppError } from "../src/lib/errors.js";
import type { ResumenCarrito } from "../src/types/menu.types.js";
const sampleCart:ResumenCarrito={id_pedido:"db14351a-f075-47eb-829e-cc803548d746",estado:"en_proceso",total:72,cantidad_items:4,items:[{
    id_item:"fcc1ccbe-ba2b-45eb-bdca-28edd40b2464",id_plato:"8a183fca-62b0-4266-a02a-416f540ab471",nombre_oficial:"Choritos a la Chalaca",cantidad:4,precio_unitario:18,subtotal:72,notas:null,
}]};

function interpretation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        intencion: "saludo_despedida", tipo_consulta_carta: "catalogo_general", query_semantico: null,
        categoria_canonica: null, seccion_menu: null, alergenos_excluidos: [], ingredientes_excluidos: [],
        solo_vegetariano: false, solo_vegano: false, max_nivel_picante: null, min_nivel_picante: null,
        precio_minimo: null, precio_maximo: null, tiempo_maximo_minutos: null, ocasion: null,
        acciones_pedido: [], razonamiento: "Saludo sin búsqueda de comida.", ...overrides,
    };
}
function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status, headers: { "content-type": "application/json", "x-request-id": "test-request", "retry-after-ms": "1" },
    });
}
function toolReply(args: Record<string, unknown>): Response {
    const {acciones_pedido,correccion_de,...rest}=args;
    const payload={...rest,plan_pedido:{acciones_pedido,correccion_de:correccion_de ?? null}};
    return json({
        id: "test-completion", object: "chat.completion", created: 1, model: "gpt-4o-mini",
        choices: [{ index: 0, finish_reason: "tool_calls", message: {
            role: "assistant", content: null, tool_calls: [{ id: "test-call", type: "function", function: {
                name: "interpretar", arguments: JSON.stringify(payload),
            } }],
        } }],
    });
}

test("adaptador OpenAI: contrato de interpretación y errores reales del SDK", async t => {
    // Exercise the real SDK and AiService. Replace only the HTTP transport; no API calls or charges.
    process.env.OPENAI_API_KEY = "test-only-api-key";
    let serve: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = async () => {
        throw new Error("No HTTP response configured for this test.");
    };
    t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => serve(input, init));
    const logs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
    const interpret = () => AiService.interpretarPedido("hola", [], null, { categorias: ["entradas"], secciones: [] }, emptyRestrictions());

    await t.test("hola admite query null y llega al validador usando el SDK completo", async () => {
        serve = async (_input, init) => {
            const request = JSON.parse(String(init?.body));
            assert.equal(request.tools[0].function.strict, true);
            assert.ok(request.tools[0].function.parameters.properties.tipo_consulta_carta.enum.includes("carta_completa"));
            assert.ok(request.tools[0].function.parameters.properties.query_semantico.anyOf.some((s: { type: string }) => s.type === "null"));
            return toolReply(interpretation());
        };
        const result = await interpret();
        assert.equal(result.intencion, "saludo_despedida");
        assert.equal(result.query_semantico, "");
        assert.deepEqual(result.acciones_pedido, []);
    });
    await t.test("un saludo con query vacía también es válido", async () => {
        serve = async () => toolReply(interpretation({ query_semantico: "" }));
        assert.equal((await interpret()).intencion, "saludo_despedida");
    });
    await t.test("el intérprete recibe la carta real y conserva la referencia abreviada para que el servidor la resuelva",async()=>{
        serve=async(_input,init)=>{
            const request=JSON.parse(String(init?.body));
            assert.match(request.messages[0].content,/Choritos a la Chalaca/);
            assert.match(request.messages[0].content,/chalaquita/);
            return toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{accion:"agregar",nombre_plato:"choritos",cantidad:2,id_item:null,notas:null}]}));
        };
        const parsed=await AiService.interpretarPedido("agregame 2 choritos",[],null,{categorias:["entradas"],secciones:[],platos:[{nombre_oficial:"Choritos a la Chalaca",alias_busqueda:["chalaquita"],disponible_venta:true}]},emptyRestrictions());
        assert.equal(parsed.acciones_pedido[0]!.nombre_plato,"choritos");assert.equal(parsed.acciones_pedido[0]!.cantidad,2);
    });
    await t.test("el contrato y las reglas de comprensión de funcional se conservan sin cambiar modificar por otra acción",async()=>{
        serve=async(_input,init)=>{
            const request=JSON.parse(String(init?.body));
            assert.match(request.messages[0].content,/LAS 3 OPERACIONES PRINCIPALES DE COMANDA/);
            assert.match(request.messages[0].content,/principio de recencia/);
            assert.match(request.messages[0].content,/atributos sensoriales POSITIVOS/);
            assert.match(request.messages[0].content,/PORCIONES CON NOTAS DISTINTAS EN EL PRIMER PEDIDO/);
            assert.doesNotMatch(request.messages[0].content,/acción personalizar|nuevo_pedido|DOS acciones/);
            const properties=request.tools[0].function.parameters.properties.plan_pedido.properties.acciones_pedido.items.properties;
            assert.ok(!properties.accion.enum.includes("modificar_cantidad"));assert.ok(!properties.accion.enum.includes("personalizar"));
            assert.match(properties.cantidad.description,/total absoluto/);
            return toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{accion:"modificar",nombre_plato:"choritos",cantidad:1,id_item:null,notas:"con mucho picante"}]}));
        };
        const result=await AiService.interpretarPedido("1 que tenga mucho picante",[],sampleCart,{categorias:[],secciones:[]},emptyRestrictions());
        assert.deepEqual(result.acciones_pedido,[{accion:"modificar",nombre_plato:"choritos",cantidad:1,notas:"con mucho picante"}]);
    });
    await t.test("las tools solo seleccionan variantes actuales, incluso al reparar preparaciones",async()=>{
        const currentId=sampleCart.items[0]!.id_item;
        const previousId="a2136d23-9bca-4276-91d8-b53c27967c73";
        const correctionId="7d7a695d-9406-4d09-97ac-b1d5a25ea590";
        const preparation={id_plato:sampleCart.items[0]!.id_plato,nombre_oficial:sampleCart.items[0]!.nombre_oficial,precio_centimos:1800,cantidad:1,nota_anterior:"picante",nota_aplicada:"mucho limón"};
        const context={request_id:correctionId,mensaje:"Una indicación anterior",acciones:[],preparaciones_reversibles:[preparation]};
        serve=async(_input,init)=>{
            const request=JSON.parse(String(init?.body));
            const plan=request.tools[0].function.parameters.properties.plan_pedido;
            assert.equal(plan.anyOf,undefined);
            assert.deepEqual(plan.properties.acciones_pedido.items.properties.id_item.anyOf[0].enum,[currentId]);
            return toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",id_item:currentId,cantidad:1,notas:"picante"}]}));
        };
        const interpretCart=()=>AiService.interpretarPedido("1 con mucho picante",[],sampleCart,{categorias:[],secciones:[]},emptyRestrictions(),context);
        assert.equal((await interpretCart()).acciones_pedido[0]!.id_item,currentId);
        for(const action of [
            {accion:"modificar",id_item:previousId},
            {accion:"modificar",id_item:"496cf0fb-d790-4969-9c52-a070de12c50e"},
            {accion:"modificar_cantidad",id_item:currentId},
        ]) {
            serve=async()=>toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{...action,nombre_plato:"Choritos a la Chalaca",cantidad:1,notas:"picante"}]}));
            await assert.rejects(interpretCart,(error:unknown)=>error instanceof AppError&&error.code==="AI_INVALID_RESPONSE");
        }
        serve=async()=>toolReply(interpretation({intencion:"gestion_pedido",correccion_de:correctionId,acciones_pedido:[{accion:"modificar",id_item:currentId,cantidad:1,notas:"picante"}]}));
        assert.equal((await interpretCart()).acciones_pedido[0]!.id_item,currentId);
        serve=async(_input,init)=>{
            const request=JSON.parse(String(init?.body));
            assert.equal(request.tools[0].function.parameters.properties.plan_pedido.properties.correccion_de.type,"null");
            return toolReply(interpretation({intencion:"gestion_pedido",correccion_de:correctionId,acciones_pedido:[]}));
        };
        await assert.rejects(()=>AiService.interpretarPedido("pero a dos ponles limón",[],sampleCart,{categorias:[],secciones:[]},emptyRestrictions(),{...context,preparaciones_reversibles:[]}),
            (error:unknown)=>error instanceof AppError&&error.code==="AI_INVALID_RESPONSE");
    });
    await t.test("pero a dos continúa el último producto del cliente y no las notas del asistente",async()=>{
        const drinkId="ac477fe6-b569-4831-8074-ff466ac2edd5";
        const cart:ResumenCarrito={...sampleCart,total:70,cantidad_items:6,items:[
            {...sampleCart.items[0]!,cantidad:2,subtotal:36},
            {...sampleCart.items[0]!,id_item:drinkId,id_plato:"fc6118cf-370b-4f24-895d-062efbbda42f",nombre_oficial:"Chicha Morada Artesanal",cantidad:4,precio_unitario:8.5,subtotal:34},
        ]};
        const history=[{rol:"user" as const,contenido:"a un chorito colócale mucho picante"},{rol:"assistant" as const,contenido:"Choritos con mucho picante"},
            {rol:"user" as const,contenido:"quisiera tambien 4 chichas"},{rol:"assistant" as const,contenido:"Choritos normales y choritos picantes, más las chichas."}];
        serve=async(_input,init)=>{
            const request=JSON.parse(String(init?.body));
            const properties=request.tools[0].function.parameters.properties.plan_pedido.properties.acciones_pedido.items.properties;
            assert.deepEqual(properties.nombre_plato.anyOf[0].enum,["Chicha Morada Artesanal"]);
            assert.deepEqual(properties.id_item.anyOf[0].enum,[drinkId]);
            return toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:2,notas:"mucho limón"}]}));
        };
        const interpretFollowUp=()=>AiService.interpretarPedido("pero a 2 colocale mucho limon",history,cart,{categorias:[],secciones:[]},emptyRestrictions());
        assert.equal((await interpretFollowUp()).acciones_pedido[0]!.cantidad,2);
        serve=async()=>toolReply(interpretation({intencion:"gestion_pedido",acciones_pedido:[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",id_item:sampleCart.items[0]!.id_item,cantidad:2,notas:"mucho limón"}]}));
        await assert.rejects(interpretFollowUp,(error:unknown)=>error instanceof AppError&&error.code==="AI_INVALID_RESPONSE");
    });
    await t.test("ambas llamadas al modelo reciben como máximo diez mensajes de conversación incluyendo el actual",async()=>{
        const history=Array.from({length:30},(_,n)=>({rol:n%2?"assistant" as const:"user" as const,contenido:"turno-"+n}));
        const check=(init?:RequestInit)=>{
            const request=JSON.parse(String(init?.body));
            const conversation=request.messages.filter((m:{role:string})=>m.role!=="system");
            assert.equal(conversation.length,10);assert.equal(conversation[0].content,"turno-21");
            assert.equal(conversation.at(-1).content,"mensaje actual");
        };
        serve=async(_input,init)=>{check(init);return toolReply(interpretation());};
        await AiService.interpretarPedido("mensaje actual",history,null,{categorias:[],secciones:[]},emptyRestrictions());
        serve=async(_input,init)=>{check(init);return json({choices:[{message:{content:"Hola"}}]});};
        await AiService.generarRespuestaConversacional("mensaje actual",[],history,"{}",false);
    });
    await t.test("una aclaración recibe las preparaciones reversibles y no un carrito antiguo",async()=>{
        const requestId="7d7a695d-9406-4d09-97ac-b1d5a25ea590";
        let calls=0;
        serve=async(_input,init)=>{
            calls++;const request=JSON.parse(String(init?.body));
            assert.ok(request.tools[0].function.parameters.required.includes("plan_pedido"));
            assert.match(request.messages[0].content,/preparaciones_reversibles/);assert.match(request.messages[0].content,new RegExp(requestId));
            assert.doesNotMatch(request.messages[0].content,/carrito_antes|plan COMPLETO/);
            return toolReply(interpretation({intencion:"gestion_pedido",correccion_de:requestId,acciones_pedido:[{accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:1,notas:"mucho limón"}]}));
        };
        const result=await AiService.interpretarPedido("dije a una chicha",[],null,{categorias:[],secciones:[]},emptyRestrictions(),{
            request_id:requestId,mensaje:"a una chica ponle limón",acciones:[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",cantidad:1,notas:"mucho limón"}],
            preparaciones_reversibles:[{id_plato:sampleCart.items[0]!.id_plato,nombre_oficial:"Choritos a la Chalaca",precio_centimos:1800,cantidad:1,nota_anterior:"picante",nota_aplicada:"mucho limón"}],
        });
        assert.equal(result.correccion_de,requestId);assert.equal(calls,1);
        serve=async()=>toolReply(interpretation({correccion_de:"inventado"}));
        await assert.rejects(interpret,(error:unknown)=>error instanceof AppError&&error.code==="AI_INVALID_RESPONSE");
    });
    await t.test("la petición de carta completa se distingue de la carta de una sección", async () => {
        serve=async()=>toolReply(interpretation({intencion:"consulta_carta",tipo_consulta_carta:"carta_completa"}));
        assert.equal((await interpret()).tipo_consulta_carta,"carta_completa");
        serve=async()=>toolReply(interpretation({intencion:"consulta_carta",tipo_consulta_carta:"catalogo_general",categoria_canonica:"entradas"}));
        const section=await interpret();assert.equal(section.tipo_consulta_carta,"catalogo_general");assert.equal(section.categoria_canonica,"entradas");
    });
    await t.test("catálogo y gestión sin búsqueda no necesitan query semántica", async () => {
        for (const intent of ["consulta_carta", "info_negocio", "gestion_pedido"]) {
            serve = async () => toolReply(interpretation({ intencion: intent }));
            assert.equal((await interpret()).query_semantico, "");
        }
    });
    await t.test("una búsqueda específica sin query sigue rechazándose antes de hacer cambios", async () => {
        serve = async () => toolReply(interpretation({ intencion: "consulta_carta", tipo_consulta_carta: "busqueda_especifica" }));
        await assert.rejects(interpret, (error: unknown) => error instanceof AppError && error.code === "AI_INVALID_RESPONSE");
    });
    await t.test("datos estructurados inválidos no se aceptan como un saludo", async () => {
        serve = async () => toolReply(interpretation({ acciones_pedido: [{ accion: "quitar", cantidad: -1 }] }));
        await assert.rejects(interpret, (error: unknown) => error instanceof AppError && error.code === "AI_INVALID_RESPONSE");
    });
    await t.test("429 por saldo se diferencia de un fallo de interpretación y no recomienda reintentar", async () => {
        for (const code of ["credit_balance_exhausted", "insufficient_quota", "billing_hard_limit_reached"]) {
            logs.length = 0;
            serve = async () => json({ error: { code, type: "insufficient_quota", message: "sensitive-provider-text" } }, 429);
            await assert.rejects(interpret, (error: unknown) => {
                assert.ok(error instanceof AppError);
                assert.equal(error.code, "AI_QUOTA_EXCEEDED");
                assert.equal(error.retryable, false);
                assert.doesNotMatch(error.message, /reformular|sensitive-provider-text/);
                return true;
            });
            const logged = JSON.stringify(logs);
            assert.match(logged, /AI_QUOTA_EXCEEDED/);
            assert.doesNotMatch(logged, /sensitive-provider-text|test-only-api-key/);
        }
    });
    await t.test("429 temporal permite reintentar el mismo mensaje", async () => {
        serve = async () => json({ error: { code: "rate_limit_exceeded", message: "Rate limit exceeded" } }, 429);
        await assert.rejects(interpret, (error: unknown) => error instanceof AppError && error.code === "AI_RATE_LIMIT" && error.retryable);
    });
    await t.test("credenciales inválidas producen un diagnóstico de configuración", async () => {
        serve = async () => json({ error: { code: "invalid_api_key", message: "sensitive-provider-text" } }, 401);
        await assert.rejects(interpret, (error: unknown) => error instanceof AppError && error.code === "AI_CONFIGURATION" && !error.retryable);
    });
    await t.test("un fallo de conexión no se describe como interpretación incorrecta", async () => {
        serve = async () => { throw new TypeError("fetch failed"); };
        await assert.rejects(interpret, (error: unknown) => error instanceof AppError && error.code === "AI_CONNECTION_ERROR" && error.retryable);
    });
    await t.test("los errores de saldo también se clasifican al generar respuesta y embeddings", async () => {
        serve = async () => json({ error: { code: "credit_balance_exhausted", message: "No credits" } }, 429);
        for (const call of [
            () => AiService.generarRespuestaConversacional("hola", [], [], "{}", false),
            () => AiService.generarEmbedding("ceviche"),
        ]) await assert.rejects(call, (error: unknown) => error instanceof AppError && error.code === "AI_QUOTA_EXCEEDED" && !error.retryable);
    });
    await t.test("la respuesta informativa se obtiene normalmente cuando el proveedor responde", async () => {
        serve = async () => json({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "¡Hola! ¿En qué puedo ayudarte?" } }] });
        assert.match(await AiService.generarRespuestaConversacional("hola", [], [], "{}", false), /Hola/);
    });
});
