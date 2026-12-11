import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { emptyRestrictions } from "../src/domain/order.js";
import { AppError } from "../src/lib/errors.js";
import { parseInterpretation } from "../src/services/ai.service.js";
import { MenuDocumentService, MENU_DOCUMENT_NAME, MENU_DOCUMENT_URL, shouldSendMenuDocument } from "../src/services/menu-document.service.js";
import type { InterpretacionCliente } from "../src/types/menu.types.js";

function query(overrides: Partial<InterpretacionCliente> = {}): InterpretacionCliente {
    return {
        ...emptyRestrictions(), intencion:"consulta_carta", tipo_consulta_carta:"carta_completa", query_semantico:"",
        categoria_canonica:null, seccion_menu:null, max_nivel_picante:null, min_nivel_picante:null,
        precio_minimo:null, precio_maximo:null, tiempo_maximo_minutos:null, ocasion:null, acciones_pedido:[], razonamiento:"", ...overrides,
    };
}
test("una petición de toda la carta admite el PDF y no necesita consulta semántica",()=>{
    const f=parseInterpretation({...query(),query_semantico:null},{categorias:[],secciones:[]});
    assert.equal(shouldSendMenuDocument(f),true);
});
test("pedir opciones de una sección o un plato no envía la carta PDF",()=>{
    assert.equal(shouldSendMenuDocument(query({tipo_consulta_carta:"catalogo_general",categoria_canonica:"bebidas"})),false);
    assert.equal(shouldSendMenuDocument(query({tipo_consulta_carta:"catalogo_general",seccion_menu:"ceviches"})),false);
    assert.equal(shouldSendMenuDocument(query({tipo_consulta_carta:"busqueda_especifica",query_semantico:"Pulpo al Olivo"})),false);
    // Contradictory model output is also guarded on the server.
    assert.equal(shouldSendMenuDocument(query({seccion_menu:"ceviches"})),false);
});
test("ningún filtro se pierde al decidir entre PDF y respuesta personalizada",()=>{
    for(const filter of [
        {solo_vegano:true},{solo_vegetariano:true},{alergenos_excluidos:["gluten"]},{ingredientes_excluidos:["cebolla"]},
        {precio_maximo:0},{precio_minimo:0},{max_nivel_picante:0},{min_nivel_picante:0},{tiempo_maximo_minutos:10},{ocasion:"entrada"},
    ] as Partial<InterpretacionCliente>[]) assert.equal(shouldSendMenuDocument(query(filter)),false);
});
test("un saludo o una operación de pedido no adjunta la carta",()=>{
    assert.equal(shouldSendMenuDocument(query({intencion:"saludo_despedida"})),false);
    assert.equal(shouldSendMenuDocument(query({intencion:"mixta",acciones_pedido:[{accion:"agregar",nombre_plato:"Pulpo al Olivo"}]})),false);
});
test("el documento entregado corresponde al PDF existente en la raíz",async()=>{
    const attachment=await MenuDocumentService.obtenerAdjunto();
    assert.equal(attachment.nombre,MENU_DOCUMENT_NAME);assert.equal(attachment.url,MENU_DOCUMENT_URL);
    assert.equal(attachment.mime_type,"application/pdf");assert.ok(attachment.tamano_bytes>0);
    assert.doesNotMatch(attachment.url,/\.env|[A-Z]:\\/);
});
test("un PDF ausente no se anuncia como enviado",async t=>{
    t.mock.method(console,"error",()=>{});
    await assert.rejects(()=>MenuDocumentService.obtenerAdjunto(join(tmpdir(),randomUUID()+".pdf")),
        (error:unknown)=>error instanceof AppError && error.code==="MENU_PDF_UNAVAILABLE" && !error.retryable);
});
test("un archivo que no es PDF se rechaza aunque tenga esa extensión",async t=>{
    t.mock.method(console,"error",()=>{});
    const dir=await mkdtemp(join(tmpdir(),"jokito-menu-")),file=join(dir,"invalid.pdf");
    try {
        await writeFile(file,"not a PDF");
        await assert.rejects(()=>MenuDocumentService.obtenerAdjunto(file),
            (error:unknown)=>error instanceof AppError && error.code==="MENU_PDF_UNAVAILABLE");
    }finally{await unlink(file);await rmdir(dir);}
});
