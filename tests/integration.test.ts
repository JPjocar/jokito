import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
const url=process.env.TEST_DATABASE_URL;
test("PostgreSQL: transacciones, aislamiento, filtros e idempotencia",{skip:!url},async t=>{
    const parsed=new URL(url!);
    assert.match(parsed.pathname,/^\/jokito_test(?:_[a-z0-9_]+)?$/,"Las pruebas requieren una base dedicada llamada jokito_test.");
    process.env.DATABASE_URL=url;process.env.SESSION_SECRET="test-session-secret-".repeat(3);process.env.ADMIN_TOKEN="test-admin-token-".repeat(3);
    const schema="test_"+randomUUID().replaceAll("-","");
    const admin=new pg.Client({connectionString:url!});await admin.connect();await admin.query('CREATE SCHEMA "'+schema+'"');
    process.env.PGOPTIONS="-c search_path="+schema+",public";
    const {pool,transaction,verifyDatabaseSchema,DATABASE_MIGRATIONS}=await import("../src/config/db.js");
    const {SessionService:S}=await import("../src/services/session.service.js");
    const {OrderService:O}=await import("../src/services/order.service.js");
    const {SearchService:B}=await import("../src/services/search.service.js");
    const {ChatService:C}=await import("../src/services/chat.service.js");
    const {AiService:A}=await import("../src/services/ai.service.js");
    const {DishService:D}=await import("../src/services/dish.service.js");
    const {MenuDocumentService, MENU_DOCUMENT_PATH, MENU_DOCUMENT_URL}=await import("../src/services/menu-document.service.js");
    const {emptyRestrictions}=await import("../src/domain/order.js");
    const {createApp}=await import("../src/app.js");
    const root=new URL("../../",import.meta.url);
    let sql=await readFile(new URL("sql/schemas.sql",root),"utf8");
    const available=await admin.query("SELECT 1 FROM pg_available_extensions WHERE name='vector'");
    const vectorAvailable=!!available.rowCount;
    if(!vectorAvailable) {
        t.diagnostic("pgvector no está instalado: se prueban consultas de catálogo y el esquema con embedding TEXT; la búsqueda vectorial requiere la extensión.");
        sql=sql.replace("CREATE EXTENSION IF NOT EXISTS vector;","").replace("VECTOR(1536)","TEXT");
    }
    const upgrade=await readFile(new URL("sql/upgrade.sql",root),"utf8");
    const attachmentsMigration=await readFile(new URL("sql/chat-attachments.sql",root),"utf8");
    const correctionsMigration=await readFile(new URL("sql/order-corrections.sql",root),"utf8");
    if(vectorAvailable){const {migrate}=await import("../src/scripts/migrate.js");await migrate();await migrate();}
    else {
        await pool.query(sql);await pool.query(upgrade);await pool.query(attachmentsMigration);await pool.query(correctionsMigration);
        await pool.query("CREATE TABLE schema_migrations(version TEXT PRIMARY KEY,checksum TEXT NOT NULL)");
        for(const name of DATABASE_MIGRATIONS)await pool.query("INSERT INTO schema_migrations VALUES($1,'test')",[name]);
    }
    let server:ReturnType<ReturnType<typeof createApp>["listen"]>|undefined;
    try {
        await t.test("actualizar el modelo anterior conserva ingredientes e historial con identificadores UUID",async()=>{
            const legacy="legacy_"+randomUUID().replaceAll("-","");
            await admin.query('CREATE SCHEMA "'+legacy+'"');
            try {
                await admin.query('SET search_path TO "'+legacy+'","'+schema+'",public');await admin.query(sql);
                await admin.query("ALTER TABLE ingredientes DROP COLUMN alergenos, DROP COLUMN alergenos_verificados, ADD COLUMN alergeno_principal TEXT NOT NULL");
                await admin.query("ALTER TABLE mensajes_chat DROP COLUMN orden CASCADE, ADD COLUMN id_mensaje UUID PRIMARY KEY DEFAULT gen_random_uuid()");
                await admin.query("INSERT INTO ingredientes(nombre,alergeno_principal) VALUES('Pescado histórico','pescado')");
                const session=await admin.query("INSERT INTO sesiones_chat(cliente_id) VALUES('historico') RETURNING id_sesion");
                await admin.query("INSERT INTO mensajes_chat(id_sesion,rol,contenido) VALUES($1,'user','Mensaje anterior')",[session.rows[0].id_sesion]);
                await admin.query("BEGIN");await admin.query(upgrade);await admin.query(attachmentsMigration);await admin.query("COMMIT");
                assert.deepEqual((await admin.query("SELECT alergenos FROM ingredientes")).rows[0].alergenos,["pescado"]);
                assert.equal((await admin.query("SELECT contenido,orden FROM mensajes_chat")).rows[0].contenido,"Mensaje anterior");
                await admin.query("INSERT INTO ingredientes(nombre,alergenos) VALUES('Ingrediente nuevo',ARRAY['gluten','soya'])");
            } finally {await admin.query("ROLLBACK");await admin.query('SET search_path TO public');await admin.query('DROP SCHEMA "'+legacy+'" CASCADE');}
        });
        const cat=await pool.query("INSERT INTO categorias_canonicas(nombre) VALUES('entradas') RETURNING id_categoria");
        const id=randomUUID(),id2=randomUUID();
        await pool.query(`INSERT INTO platos(id_plato,nombre_oficial,id_categoria,precio,receta_verificada) VALUES($1,'Ceviche',$3,10,TRUE),($2,'Entrada vegetal',$3,15,TRUE)`,[id,id2,cat.rows[0].id_categoria]);
        const ing=await pool.query("INSERT INTO ingredientes(nombre,alergenos,alergenos_verificados) VALUES('Pescado',ARRAY['pescado'],TRUE) RETURNING id_ingrediente");
        await pool.query("INSERT INTO plato_ingrediente(id_plato,id_ingrediente) VALUES($1,$2)",[id,ing.rows[0].id_ingrediente]);
        const interpretation=(actions:unknown[]=[])=>({intencion:actions.length?"gestion_pedido":"consulta_carta",tipo_consulta_carta:"catalogo_general",query_semantico:"entradas",
            categoria_canonica:null,seccion_menu:null,max_nivel_picante:null,min_nivel_picante:null,precio_minimo:null,precio_maximo:null,
            tiempo_maximo_minutos:null,ocasion:null,acciones_pedido:actions,razonamiento:"",...emptyRestrictions()});
        A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"Ceviche",cantidad:1}]) as never;
        A.generarRespuestaConversacional=async()=>"Opciones disponibles.";
        await t.test("dos clientes con identidad del servidor tienen sesiones distintas",async()=>{
            const [a,b]=await Promise.all([S.obtenerOCrearSesion(randomUUID()),S.obtenerOCrearSesion(randomUUID())]);assert.notEqual(a.id_sesion,b.id_sesion);
        });
        await t.test("crear sesión concurrentemente no genera duplicados",async()=>{
            const client=randomUUID(),sessions=await Promise.all(Array.from({length:8},()=>S.obtenerOCrearSesion(client)));
            assert.equal(new Set(sessions.map(s=>s.id_sesion)).size,1);
        });
        const client=randomUUID();
        await t.test("reintentar un mensaje devuelve exactamente la respuesta sin duplicar platos",async()=>{
            const request={request_id:randomUUID(),mensaje:"Un ceviche",limit:10,offset:0};
            const first=await C.handle(client,request),second=await C.handle(client,request);
            assert.deepEqual(second,first);assert.equal(first.carrito!.cantidad_items,1);
            await assert.rejects(()=>C.handle(client,{...request,mensaje:"Dos ceviches"}),/otro contenido/);
        });
        await t.test("solicitudes concurrentes de la misma sesión se serializan o reciben ocupado",async()=>{
            const make=()=>({request_id:randomUUID(),mensaje:"Otro ceviche",limit:10,offset:0});
            const result=await Promise.allSettled([C.handle(client,make()),C.handle(client,make())]);
            const completed=result.filter(r=>r.status==="fulfilled").length;assert.ok(completed>=1);
            for(const r of result)if(r.status==="rejected")assert.equal(r.reason.code,"SESSION_BUSY");
            const session=await S.obtenerOCrearSesion(client);assert.equal((await O.obtenerResumenCarrito(session.id_sesion))!.cantidad_items,1+completed);
        });
        await t.test("un lote parcialmente inválido no persiste ninguna línea",async()=>{
            A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"Ceviche"},{accion:"agregar",nombre_plato:"Inexistente"}]) as never;
            const before=(await O.obtenerResumenCarrito((await S.obtenerOCrearSesion(client)).id_sesion))!;
            const result=await C.handle(client,{request_id:randomUUID(),mensaje:"Lote inválido",limit:10,offset:0});
            assert.equal(result.carrito!.cantidad_items,before.cantidad_items);assert.ok(result.operaciones_pedido.every(o=>!o.exito));
        });
        await t.test("fallo antes del commit no deja mensajes ni pedidos y permite reintentar",async()=>{
            const key=randomUUID(),request={request_id:randomUUID(),mensaje:"Hola",limit:10,offset:0};
            A.interpretarPedido=async()=>interpretation() as never;
            A.generarRespuestaConversacional=async()=>{throw Error("Fallo externo simulado");};
            await assert.rejects(()=>C.handle(key,request));
            const session=await S.obtenerOCrearSesion(key);assert.equal(session.mensajes.length,0);
            A.generarRespuestaConversacional=async()=>"Opciones disponibles.";
            assert.equal((await C.handle(key,request)).success,true);
        });
        await t.test("el catálogo conserva restricciones y false no vacía la búsqueda",async()=>{
            const f=interpretation() as Parameters<typeof B.buscar>[0];
            assert.equal((await B.buscar(f,null,10,0)).platos.length,2);
            assert.deepEqual((await B.buscar({...f,alergenos_excluidos:["pescado"]},null,10,0)).platos.map(p=>p.id_plato),[id2]);
            assert.equal((await B.buscar({...f,precio_maximo:12},null,10,0)).platos[0]!.id_plato,id);
            const page=await B.buscar(f,null,1,0);assert.equal(page.hay_mas,true);
            assert.equal((await B.buscar(f,null,1,1)).platos.length,1);
        });
        await t.test("la carta general entrega el PDF, persiste al recargar y no consume una segunda respuesta de IA",async()=>{
            const key=randomUUID(),request={request_id:randomUUID(),mensaje:"Quisiera ver la carta",limit:10,offset:0};
            const originalGenerator=A.generarRespuestaConversacional;
            A.interpretarPedido=async()=>({...interpretation(),tipo_consulta_carta:"carta_completa",query_semantico:""}) as never;
            A.generarRespuestaConversacional=async()=>{throw Error("La entrega del PDF general no necesita otra generación.");};
            try {
                const response=await C.handle(key,request);
                assert.equal(response.adjuntos.length,1);assert.equal(response.adjuntos[0]!.url,MENU_DOCUMENT_URL);
                assert.equal(response.platos.length,0);assert.equal(response.hay_mas,false);assert.equal(response.consulta,null);
                assert.deepEqual(await C.handle(key,request),response);
                const history=await S.obtenerMensajesSesion(response.session_id);
                assert.deepEqual(history.at(-1)!.adjuntos,response.adjuntos);
                assert.deepEqual(history[0]!.adjuntos,[]);
            }finally{A.generarRespuestaConversacional=originalGenerator;}
        });
        await t.test("las secciones y los platos concretos se responden en chat sin PDF",async()=>{
            const originalEmbedding=A.generarEmbedding;
            try {
                if(vectorAvailable)await pool.query("UPDATE platos SET embedding=$2 WHERE id_plato=$1",[id,JSON.stringify([1,...Array(1535).fill(0)])]);
                for(const overrides of [
                    {tipo_consulta_carta:"catalogo_general",categoria_canonica:"entradas"},
                    {tipo_consulta_carta:"busqueda_especifica",query_semantico:"Ceviche"},
                    {tipo_consulta_carta:"carta_completa",precio_maximo:12},
                ]) {
                    A.interpretarPedido=async()=>({...interpretation(),...overrides}) as never;
                    // In the no-vector test mode, exercise the category and filtered paths only.
                    if(overrides.tipo_consulta_carta==="busqueda_especifica" && !vectorAvailable)continue;
                    A.generarEmbedding=async()=>[1,...Array(1535).fill(0)];
                    const response=await C.handle(randomUUID(),{request_id:randomUUID(),mensaje:"Una consulta específica",limit:10,offset:0});
                    assert.deepEqual(response.adjuntos,[]);assert.equal(response.respuesta_asistente,"Opciones disponibles.");
                    assert.ok(response.platos.length>0);
                }
            }finally{A.generarEmbedding=originalEmbedding;}
        });
        await t.test("un documento ausente no deja un adjunto falso ni un mensaje persistido",async()=>{
            const key=randomUUID(),getDocument=MenuDocumentService.obtenerAdjunto;
            A.interpretarPedido=async()=>({...interpretation(),tipo_consulta_carta:"carta_completa"}) as never;
            MenuDocumentService.obtenerAdjunto=async()=>getDocument(MENU_DOCUMENT_PATH+".missing");
            try {
                await assert.rejects(()=>C.handle(key,{request_id:randomUUID(),mensaje:"La carta",limit:10,offset:0}),/no está disponible/);
                assert.equal((await S.obtenerOCrearSesion(key)).mensajes.length,0);
            }finally{MenuDocumentService.obtenerAdjunto=getDocument;}
        });
        await t.test("paginar una consulta mixta no repite las acciones del pedido",async()=>{
            const key=randomUUID(),firstRequest=randomUUID();
            A.interpretarPedido=async()=>({...interpretation([{accion:"agregar",nombre_plato:"Ceviche"}]),intencion:"mixta"}) as never;
            const first=await C.handle(key,{request_id:firstRequest,mensaje:"Agrega un ceviche y muestra la carta",limit:1,offset:0});
            assert.equal(first.carrito!.cantidad_items,1);assert.equal(first.hay_mas,true);
            A.interpretarPedido=async()=>{throw Error("La paginación no debe reinterpretar ni ejecutar acciones.");};
            const next=await C.handle(key,{request_id:randomUUID(),mensaje:"Ver más",continuation_of:firstRequest,limit:1,offset:1});
            assert.equal(next.carrito!.cantidad_items,1);assert.deepEqual(next.operaciones_pedido,[]);
        });
        await t.test("funcional: RAG aplica el umbral 0.30 y el catálogo conserva productos sin embedding",{skip:!vectorAvailable},async()=>{
            const vector=[1,...Array(1535).fill(0)],other=[0,1,...Array(1534).fill(0)];
            await pool.query("UPDATE platos SET embedding=$2 WHERE id_plato=$1",[id,JSON.stringify(vector)]);
            await pool.query("UPDATE platos SET embedding=$2 WHERE id_plato=$1",[id2,JSON.stringify(other)]);
            const missing=randomUUID();await pool.query("INSERT INTO platos(id_plato,nombre_oficial,id_categoria,precio) VALUES($1,'Sin vector',$2,5)",[missing,cat.rows[0].id_categoria]);
            const page=await B.buscar({...interpretation(),tipo_consulta_carta:"busqueda_especifica",query_semantico:"Ceviche"} as Parameters<typeof B.buscar>[0],vector,10,0);
            assert.equal(page.platos[0]!.id_plato,id);assert.equal(page.platos[0]!.similarity,1);
            assert.ok(!page.platos.some(p=>p.id_plato===missing));
            assert.ok(!page.platos.some(p=>p.id_plato===id2));
            assert.ok(page.platos.every(p=>p.similarity!==null&&p.similarity>=0.30));
            await pool.query("UPDATE platos SET embedding=$2 WHERE id_plato=$1",[id2,JSON.stringify([0.8,0.6,...Array(1534).fill(0)])]);
            const ranked=await B.buscar({...interpretation(),tipo_consulta_carta:"busqueda_especifica",query_semantico:"Entrada vegetal"} as Parameters<typeof B.buscar>[0],vector,1,0);
            assert.equal(ranked.platos[0]!.id_plato,id);assert.equal(ranked.hay_mas,true);
            const threshold=await B.buscar(interpretation() as Parameters<typeof B.buscar>[0],vector,10,0,0.9);
            assert.ok(!threshold.platos.some(p=>p.id_plato===id2));
            const catalogue=await B.buscar(interpretation() as Parameters<typeof B.buscar>[0],null,20,0);
            assert.ok(catalogue.platos.some(p=>p.id_plato===missing));
        });
        await t.test("confirmado permanece visible al consultar y no crea otro pedido",async()=>{
            A.interpretarPedido=async()=>interpretation([{accion:"confirmar"}]) as never;
            const confirmed=await C.handle(client,{request_id:randomUUID(),mensaje:"Confirmo",limit:10,offset:0});
            assert.equal(confirmed.carrito!.estado,"confirmado");
            A.interpretarPedido=async()=>interpretation([{accion:"ver_carrito"}]) as never;
            const viewed=await C.handle(client,{request_id:randomUUID(),mensaje:"Mi cuenta",limit:10,offset:0});
            assert.equal(viewed.carrito!.id_pedido,confirmed.carrito!.id_pedido);
            assert.equal(viewed.carrito!.estado,"confirmado");
            await transaction(c=>O.advanceKitchen(c,confirmed.carrito!.id_pedido,"en_cocina"));
            await transaction(c=>O.advanceKitchen(c,confirmed.carrito!.id_pedido,"entregado"));
            await assert.rejects(()=>transaction(c=>O.advanceKitchen(c,confirmed.carrito!.id_pedido,"en_cocina")));
        });
        await t.test("editar un ingrediente invalida las recetas vinculadas",async()=>{
            await D.actualizarIngrediente(ing.rows[0].id_ingrediente,{alergenos:["pescado","gluten"],alergenos_verificados:true});
            const result=await pool.query("SELECT receta_verificada FROM platos WHERE id_plato=$1",[id]);assert.equal(result.rows[0].receta_verificada,false);
        });
        await t.test("crear platos no sobrescribe alérgenos compartidos y revierte conflictos",async()=>{
            A.generarEmbedding=async()=>[1,...Array(1535).fill(0)];
            const name="Salsa de prueba "+randomUUID();
            const payload={nombre_oficial:"Plato de prueba "+randomUUID(),id_categoria:cat.rows[0].id_categoria,precio:12,receta_verificada:true,
                ingredientes:[{nombre:name,es_principal:true,alergenos:["gluten","soya"],alergenos_verificados:true}]};
            await D.crearPlato(payload);
            const ingredients=await pool.query("SELECT alergenos FROM ingredientes WHERE nombre=$1",[name]);assert.deepEqual(ingredients.rows[0].alergenos,["gluten","soya"]);
            const conflicting={...payload,nombre_oficial:"Conflicto "+randomUUID(),ingredientes:[{...payload.ingredientes[0]!,alergenos:["huevo"]}]};
            await assert.rejects(()=>D.crearPlato(conflicting),/difieren/);
            assert.equal((await pool.query("SELECT 1 FROM platos WHERE nombre_oficial=$1",[conflicting.nombre_oficial])).rowCount,0);
            assert.deepEqual((await pool.query("SELECT alergenos FROM ingredientes WHERE nombre=$1",[name])).rows[0].alergenos,["gluten","soya"]);
        });
        await t.test("la taxonomía permite nombres reales y su creación concurrente es única",async()=>{
            const body={nombre:"Especiales d'Autor "+randomUUID()};
            const results=await Promise.all([D.crearTaxonomia("categoria",body),D.crearTaxonomia("categoria",body)]);
            assert.equal(results[0].id_categoria,results[1].id_categoria);
            assert.ok((await D.obtenerContextoCarta()).categorias.includes(body.nombre));
        });
        await t.test("agregame 2 choritos usa la carta del intérprete y persiste dos Choritos a la Chalaca",async()=>{
            await pool.query("INSERT INTO platos(nombre_oficial,id_categoria,precio,alias_busqueda) VALUES('Choritos a la Chalaca',$1,18,ARRAY['chalaquita','choros'])",[cat.rows[0].id_categoria]);
            A.interpretarPedido=async(_message,_history,_cart,context)=>{
                assert.ok(context.platos?.some(p=>p.nombre_oficial==="Choritos a la Chalaca"&&p.alias_busqueda.includes("chalaquita")));
                return interpretation([{accion:"agregar",nombre_plato:"choritos",cantidad:2}]) as never;
            };
            const key=randomUUID(),request={request_id:randomUUID(),mensaje:"agregame 2 choritos",limit:10,offset:0};
            const result=await C.handle(key,request);
            assert.equal(result.operaciones_pedido[0]!.exito,true);assert.equal(result.carrito!.total,36);
            assert.equal(result.carrito!.items[0]!.nombre_oficial,"Choritos a la Chalaca");assert.equal(result.carrito!.items[0]!.cantidad,2);
            assert.deepEqual(await C.handle(key,request),result);
            assert.equal((await O.obtenerResumenCarrito(result.session_id))!.cantidad_items,2);
        });
        await t.test("personalizar uno de tres choritos conserva el total en BD y al reintentar el mismo mensaje",async()=>{
            const key=randomUUID();
            A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"choritos",cantidad:3}]) as never;
            const initial=await C.handle(key,{request_id:randomUUID(),mensaje:"agregame 3 choritos",limit:10,offset:0});
            assert.equal(initial.carrito!.total,54);
            // This is the original modificar contract from fe44eae, not an erroneous payload.
            A.interpretarPedido=async()=>interpretation([{accion:"modificar",nombre_plato:"choritos",cantidad:1,notas:"con mucho picante"}]) as never;
            const request={request_id:randomUUID(),mensaje:"1 que tenga mucho picante",limit:10,offset:0};
            const result=await C.handle(key,request);
            assert.equal(result.carrito!.cantidad_items,3);assert.equal(result.carrito!.total,54);
            assert.deepEqual(result.carrito!.items.map(i=>[i.cantidad,i.notas]),[[2,null],[1,"con mucho picante"]]);
            assert.equal(result.operaciones_pedido[0]!.accion,"modificar");
            assert.equal(result.respuesta_asistente.match(/TU PEDIDO:/g)?.length,1);
            assert.deepEqual(await C.handle(key,request),result);
            const persisted=(await O.obtenerResumenCarrito(result.session_id))!;
            assert.equal(persisted.cantidad_items,3);assert.equal(persisted.total,54);
            assert.deepEqual(persisted.items.map(i=>[i.cantidad,i.notas]).sort(),[[1,"con mucho picante"],[2,null]].sort());
        });
        await t.test("dos platos con el mismo nombre abreviado requieren aclaración y no crean un pedido",async()=>{
            await pool.query("INSERT INTO platos(nombre_oficial,id_categoria,precio) VALUES('Choritos Gratinados',$1,22)",[cat.rows[0].id_categoria]);
            A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"choritos",cantidad:2}]) as never;
            const result=await C.handle(randomUUID(),{request_id:randomUUID(),mensaje:"agregame 2 choritos",limit:10,offset:0});
            assert.equal(result.carrito,null);assert.equal(result.operaciones_pedido[0]!.exito,false);
            assert.match(result.respuesta_asistente,/Choritos a la Chalaca/);assert.match(result.respuesta_asistente,/Choritos Gratinados/);
            assert.equal((await pool.query("SELECT 1 FROM pedidos WHERE id_sesion=$1",[result.session_id])).rowCount,0);
        });
        await t.test("una clasificación mixta al reemplazar platos no genera ni concatena un segundo carrito",async()=>{
            await pool.query("INSERT INTO platos(nombre_oficial,id_categoria,precio) VALUES('Pulpo al Olivo',$1,28),('Chicha Morada Artesanal',$1,8.50)",[cat.rows[0].id_categoria]);
            const key=randomUUID(),originalGenerator=A.generarRespuestaConversacional;
            let generated=0;
            A.generarRespuestaConversacional=async()=>{generated++;return "Se realizó la operación: eliminar.\n\nTU PEDIDO:\nResumen duplicado";};
            try {
                A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"Pulpo al Olivo"}]) as never;
                await C.handle(key,{request_id:randomUUID(),mensaje:"Un pulpo",limit:10,offset:0});
                A.interpretarPedido=async()=>({...interpretation([{accion:"quitar",nombre_plato:"Pulpo al Olivo"},{accion:"agregar",nombre_plato:"Chicha Morada Artesanal"}]),intencion:"mixta"}) as never;
                const result=await C.handle(key,{request_id:randomUUID(),mensaje:"Ahora quiero una chicha morada pero quítame el pulpo al olivo",limit:10,offset:0});
                assert.equal(generated,0);
                assert.equal(result.respuesta_asistente.match(/TU PEDIDO:/g)?.length,1);
                assert.equal(result.respuesta_asistente.match(/TOTAL:/g)?.length,1);
                assert.match(result.respuesta_asistente,/Eliminé 1 Pulpo al Olivo y agregué 1 Chicha Morada Artesanal/);
                assert.doesNotMatch(result.respuesta_asistente,/Se realizó la operación|Resumen duplicado/);
                assert.equal(result.carrito!.items.length,1);assert.equal(result.carrito!.total,8.5);
            } finally { A.generarRespuestaConversacional=originalGenerator; }
        });
        await t.test("pero a dos ponles limón conserva cuatro chichas y los choritos incluso si el modelo intenta deshacer la incorporación",async()=>{
            const key=randomUUID();
            const call=async(mensaje:string,actions:unknown[],correction:string|null=null)=>{
                A.interpretarPedido=async()=>({...interpretation(actions),intencion:"gestion_pedido",correccion_de:correction}) as never;
                return C.handle(key,{request_id:randomUUID(),mensaje,limit:5,offset:0});
            };
            await call("dos choritos",[{accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:2}]);
            await call("a uno colocale mucho picante",[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",cantidad:1,notas:"mucho picante"}]);
            const drinks=await call("quisiera tambien 4 chichas",[{accion:"agregar",nombre_plato:"Chicha Morada Artesanal",cantidad:4}]);
            assert.equal(drinks.carrito!.total,70);
            const malicious=await call("pero a 2 colocale mucho limon",[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",cantidad:2,notas:"mucho limón"}],drinks.request_id);
            assert.ok(malicious.operaciones_pedido.every(op=>!op.exito));assert.deepEqual(malicious.carrito,drinks.carrito);
            A.interpretarPedido=async(_message,_history,_cart,_menu,_restrictions,context)=>{
                assert.equal(context!.request_id,drinks.request_id);assert.deepEqual(context!.preparaciones_reversibles,[]);
                assert.equal(context!.acciones[0]!.nombre_plato,"Chicha Morada Artesanal");
                return interpretation([{accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:2,notas:"mucho limón"}]) as never;
            };
            const request={request_id:randomUUID(),mensaje:"pero a 2 colocale mucho limon",limit:5,offset:0};
            const result=await C.handle(key,request);
            assert.equal(result.carrito!.total,70);assert.equal(result.carrito!.cantidad_items,6);
            const food=(items:NonNullable<typeof result.carrito>["items"])=>items.filter(i=>i.nombre_oficial==="Choritos a la Chalaca");
            assert.deepEqual(food(result.carrito!.items),food(drinks.carrito!.items));
            assert.deepEqual(result.carrito!.items.filter(i=>i.nombre_oficial==="Chicha Morada Artesanal").map(i=>[i.cantidad,i.notas]).sort(),[[2,null],[2,"mucho limón"]].sort());
            assert.equal(result.operaciones_pedido.length,1);assert.equal(result.respuesta_asistente.match(/TU PEDIDO:/g)?.length,1);
            assert.deepEqual(await C.handle(key,request),result);
        });
        await t.test("aclarar el destino de una nota restaura el chorito picante y personaliza la chicha sin duplicar al reintentar",async()=>{
            const key=randomUUID();
            const call=async(mensaje:string,actions:unknown[],correction:string|null=null)=>{
                A.interpretarPedido=async()=>({...interpretation(actions),intencion:"gestion_pedido",correccion_de:correction}) as never;
                return C.handle(key,{request_id:randomUUID(),mensaje,limit:10,offset:0});
            };
            await call("3 choritos, uno picante",[
                {accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:2},
                {accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:1,notas:"picante"},
            ]);
            const before=await call("dame 3 chichas",[{accion:"agregar",nombre_plato:"Chicha Morada Artesanal",cantidad:3}]);
            const spicy=before.carrito!.items.find(i=>i.notas==="picante")!;
            const wrong=await call("ahora a una chica colocale mucho limon",[{accion:"modificar",nombre_plato:"Choritos a la Chalaca",id_item:spicy.id_item,cantidad:1,notas:"mucho limón"}]);
            assert.ok(wrong.carrito!.items.some(i=>i.id_plato===spicy.id_plato&&i.notas==="mucho limón"));
            let interpretations=0;
            A.interpretarPedido=async(_message,_history,_cart,_menu,_restrictions,context)=>{
                interpretations++;assert.equal(context!.request_id,wrong.request_id);
                assert.equal(context!.preparaciones_reversibles[0]!.nota_anterior,"picante");
                return {...interpretation([{accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:1,notas:"mucho limón"}]),correccion_de:context!.request_id} as never;
            };
            const request={request_id:randomUUID(),mensaje:"dije a una chicha",limit:10,offset:0};
            const corrected=await C.handle(key,request);
            assert.equal(corrected.carrito!.total,79.5);assert.equal(corrected.carrito!.cantidad_items,6);
            assert.deepEqual(corrected.carrito!.items.filter(i=>i.id_plato===spicy.id_plato).map(i=>[i.cantidad,i.notas]).sort(),[[1,"picante"],[2,null]].sort());
            assert.deepEqual(corrected.carrito!.items.filter(i=>i.nombre_oficial==="Chicha Morada Artesanal").map(i=>[i.cantidad,i.notas]).sort(),[[1,"mucho limón"],[2,null]].sort());
            assert.equal(corrected.respuesta_asistente.match(/TU PEDIDO:/g)?.length,1);
            assert.match(corrected.respuesta_asistente,/Restauré la preparación aplicada por error/);
            assert.deepEqual(await C.handle(key,request),corrected);assert.equal(interpretations,1);
            const persisted=(await O.obtenerResumenCarrito(corrected.session_id))!;
            const byId=(items:typeof persisted.items)=>[...items].sort((a,b)=>a.id_item.localeCompare(b.id_item));
            assert.deepEqual({...persisted,items:byId(persisted.items)},{...corrected.carrito,items:byId(corrected.carrito!.items)});
            // A second clarification uses the effective original base, without reintroducing the wrong note.
            const revised=await call("mejor eran dos chichas con limón",[{accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:2,notas:"mucho limón"}],corrected.request_id);
            assert.equal(revised.carrito!.total,79.5);assert.equal(revised.carrito!.cantidad_items,6);
            assert.equal(revised.carrito!.items.find(i=>i.nombre_oficial==="Chicha Morada Artesanal"&&i.notas==="mucho limón")!.cantidad,2);
            assert.equal(revised.carrito!.items.find(i=>i.id_item===spicy.id_item)!.notas,"picante");
            const extra=await call("también un pulpo",[{accion:"agregar",nombre_plato:"Pulpo al Olivo",cantidad:1}]);
            assert.equal(extra.carrito!.total,107.5);
            assert.equal(extra.carrito!.items.find(i=>i.nombre_oficial==="Chicha Morada Artesanal"&&i.notas==="mucho limón")!.cantidad,2);
            const undo=await call("el pulpo no lo pedí",[{accion:"quitar",nombre_plato:"Pulpo al Olivo",cantidad:1}]);
            assert.equal(undo.carrito!.total,79.5);assert.equal(undo.carrito!.cantidad_items,6);
            assert.ok(undo.operaciones_pedido.every(op=>op.exito));
        });
        await t.test("las correcciones de productos son explícitas y reparar una nota no deshace ni repite otras acciones",async()=>{
            const key=randomUUID();
            const call=async(actions:unknown[],correction:string|null=null)=>{
                A.interpretarPedido=async()=>({...interpretation(actions),intencion:"gestion_pedido",correccion_de:correction}) as never;
                return C.handle(key,{request_id:randomUUID(),mensaje:"Una indicación compuesta",limit:10,offset:0});
            };
            const wrong=await call([{accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:3}]);
            const initial=await call([{accion:"quitar",nombre_plato:"Choritos a la Chalaca",cantidad:3},{accion:"agregar",nombre_plato:"Chicha Morada Artesanal",cantidad:3}]);
            assert.equal(initial.carrito!.id_pedido,wrong.carrito!.id_pedido);assert.equal(initial.carrito!.total,25.5);
            assert.equal((await pool.query("SELECT 1 FROM pedidos WHERE id_sesion=$1",[initial.session_id])).rowCount,1);
            const before=await call([{accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:2},{accion:"agregar",nombre_plato:"Choritos a la Chalaca",cantidad:1,notas:"picante"}]);
            const spicy=before.carrito!.items.find(i=>i.notas==="picante")!;
            const compound=await call([
                {accion:"modificar",nombre_plato:"Choritos a la Chalaca",id_item:spicy.id_item,cantidad:1,notas:"mucho limón"},
                {accion:"agregar",nombre_plato:"Chicha Morada Artesanal",cantidad:2},
            ]);
            const corrected=await call([
                {accion:"modificar",nombre_plato:"Chicha Morada Artesanal",cantidad:1,notas:"mucho limón"},
            ],compound.request_id);
            assert.equal(corrected.carrito!.total,96.5);assert.equal(corrected.carrito!.cantidad_items,8);
            assert.equal(corrected.carrito!.items.find(i=>i.id_item===spicy.id_item)!.notas,"picante");
            assert.equal(corrected.carrito!.items.filter(i=>i.nombre_oficial==="Chicha Morada Artesanal").reduce((sum,i)=>sum+i.cantidad,0),5);
        });
        await t.test("las correcciones fallidas, ajenas, antiguas o sobre confirmados no alteran el pedido",async()=>{
            const key=randomUUID();
            const call=async(actions:unknown[],correction:string|null=null)=>{
                A.interpretarPedido=async()=>({...interpretation(actions),intencion:"gestion_pedido",correccion_de:correction}) as never;
                return C.handle(key,{request_id:randomUUID(),mensaje:"Una indicación",limit:10,offset:0});
            };
            const first=await call([{accion:"agregar",nombre_plato:"Chicha Morada Artesanal",cantidad:3}]);
            const failed=await call([{accion:"agregar",nombre_plato:"Pulpo al Olivo"},{accion:"agregar",nombre_plato:"Inexistente"}],first.request_id);
            assert.deepEqual(failed.carrito,first.carrito);assert.ok(failed.operaciones_pedido.every(op=>!op.exito));
            const forged=await call([],randomUUID());assert.deepEqual(forged.carrito,first.carrito);assert.equal(forged.operaciones_pedido[0]!.exito,false);
            const otherKey=randomUUID();
            A.interpretarPedido=async()=>({...interpretation(),intencion:"gestion_pedido",correccion_de:first.request_id}) as never;
            const foreign=await C.handle(otherKey,{request_id:randomUUID(),mensaje:"Corrige eso",limit:10,offset:0});
            assert.equal(foreign.carrito,null);assert.equal(foreign.operaciones_pedido[0]!.exito,false);
            // Four intervening turns put the change outside the bounded conversation context.
            for(let n=0;n<4;n++)await call([{accion:"ver_carrito"}]);
            assert.equal(await S.recentOrderChange(first.session_id),null);
            const expired=await call([],first.request_id);assert.deepEqual(expired.carrito,first.carrito);assert.equal(expired.operaciones_pedido[0]!.exito,false);
            const confirmed=await call([{accion:"confirmar"}]);assert.equal(confirmed.carrito!.estado,"confirmado");
            const immutable=await call([],confirmed.request_id);assert.deepEqual(immutable.carrito,confirmed.carrito);assert.equal(immutable.operaciones_pedido[0]!.exito,false);
        });
        await t.test("las restricciones sobreviven al historial y se aplican a la confirmación",async()=>{
            const key=randomUUID();
            A.interpretarPedido=async()=>({...interpretation(),alergenos_excluidos:["gluten"]}) as never;
            await C.handle(key,{request_id:randomUUID(),mensaje:"Soy alérgico",limit:10,offset:0});
            A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"Ceviche"}]) as never;
            const result=await C.handle(key,{request_id:randomUUID(),mensaje:"Quiero ceviche",limit:10,offset:0});
            assert.equal(result.operaciones_pedido[0]!.exito,false);
        });
        await t.test("una transacción que falla revierte cantidades y total",async()=>{
            const session=await S.obtenerOCrearSesion(client),before=await O.obtenerResumenCarrito(session.id_sesion);
            await assert.rejects(()=>transaction(async c=>{await c.query("UPDATE pedidos SET total=999 WHERE id_sesion=$1",[session.id_sesion]);throw Error("rollback");}));
            assert.deepEqual(await O.obtenerResumenCarrito(session.id_sesion),before);
        });
        await t.test("una visita finalizada no permite ejecutar mensajes de la visita anterior",async()=>{
            const session=await S.obtenerOCrearSesion(client);
            const old={request_id:randomUUID(),mensaje:"Consulta",limit:10,offset:0,session_id:session.id_sesion};
            A.interpretarPedido=async()=>interpretation([{accion:"ver_carrito"}]) as never;
            await C.handle(client,old);await S.close(session.id_sesion);
            const fresh=await S.obtenerOCrearSesion(client);assert.notEqual(fresh.id_sesion,session.id_sesion);
            await assert.rejects(()=>C.handle(client,old),/visita cambió/);
            await assert.rejects(()=>C.handle(client,{...old,session_id:fresh.id_sesion}),/otra visita/);
        });
        await t.test("un proceso con lease vencido no puede confirmar cambios después de un reintento",async()=>{
            const session=await S.obtenerOCrearSesion(randomUUID()),requestId=randomUUID();
            const first=await S.claim(session.id_sesion,requestId,"hash");
            await pool.query("UPDATE sesiones_chat SET processing_until=NOW()-INTERVAL '1 second' WHERE id_sesion=$1",[session.id_sesion]);
            const second=await S.claim(session.id_sesion,requestId,"hash");assert.notEqual(first.token,second.token);
            await assert.rejects(()=>transaction(c=>S.lockClaim(c,session.id_sesion,first.token)),/expiró/);
            await transaction(c=>S.lockClaim(c,session.id_sesion,second.token));
            await S.release(session.id_sesion,requestId,second.token);
        });
        await t.test("200 pedidos independientes con 20 clientes concurrentes conservan cantidades y confirmaciones",async()=>{
            A.interpretarPedido=async()=>interpretation([{accion:"agregar",nombre_plato:"Entrada vegetal",cantidad:2},{accion:"confirmar"}]) as never;
            let next=0;const ids=new Set<string>();
            await Promise.all(Array.from({length:20},async()=>{
                while(next++<200){
                    const response=await C.handle(randomUUID(),{request_id:randomUUID(),mensaje:"Dos entradas, confirmo",limit:10,offset:0});
                    assert.equal(response.carrito!.estado,"confirmado");assert.equal(response.carrito!.cantidad_items,2);assert.equal(response.carrito!.total,30);
                    ids.add(response.carrito!.id_pedido);
                }
            }));
            assert.equal(ids.size,200);
            const result=await pool.query("SELECT COUNT(*)::integer AS n FROM pedidos WHERE id_pedido=ANY($1::uuid[]) AND estado='confirmado' AND total=30",[[...ids]]);
            assert.equal(result.rows[0].n,200);
        });
        server=createApp().listen(0,"127.0.0.1");await new Promise<void>(resolve=>server!.once("listening",resolve));
        const address=server.address();assert.ok(address&&typeof address!=="string");const base="http://127.0.0.1:"+address.port;
        await t.test("HTTP protege administración, origen y validación",async()=>{
            assert.equal((await fetch(base+"/api/platos")).status,401);
            assert.equal((await fetch(base+"/api/platos",{headers:{Authorization:"Bearer "+process.env.ADMIN_TOKEN}})).status,200);
            assert.equal((await fetch(base+"/home",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mensaje:"hola",cliente_id:"ajeno"})})).status,400);
            assert.equal((await fetch(base+"/api/session",{headers:{Origin:"https://evil.example"}})).status,403);
            assert.equal((await fetch(base+"/home",{method:"POST",headers:{"Content-Type":"application/json"},body:"{"})).status,400);
            assert.equal((await fetch(base+"/health")).status,200);
        });
        await t.test("sin migración el arranque se detiene con el comando necesario y health devuelve 503",async()=>{
            const migration=await pool.query("DELETE FROM schema_migrations WHERE version='order-corrections.sql' RETURNING version,checksum");
            try {
                await assert.rejects(verifyDatabaseSchema,(error:unknown)=>{
                    assert.ok(error instanceof Error&&"code" in error);assert.equal(error.code,"DATABASE_NOT_READY");
                    assert.match(error.message,/npm run db:migrate/);return true;
                });
                assert.equal((await fetch(base+"/health")).status,503);
                assert.throws(()=>execFileSync(process.execPath,[fileURLToPath(new URL("../main.js",import.meta.url))],{
                    env:{...process.env,OPENAI_API_KEY:"test-only-api-key",PORT:"31099"},encoding:"utf8",stdio:"pipe",timeout:5000,
                }),(error:unknown)=>{
                    const failed=error as {status:number;stdout:string;stderr:string};
                    assert.equal(failed.status,1);assert.match(failed.stderr,/npm run db:migrate/);
                    assert.doesNotMatch(failed.stdout,/Jokito disponible/);return true;
                });
            }finally{
                await pool.query("INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)",[migration.rows[0].version,migration.rows[0].checksum]);
            }
            await verifyDatabaseSchema();assert.equal((await fetch(base+"/health")).status,200);
        });
        await t.test("hola completa el flujo HTTP, guarda ambos mensajes y permite reintentar sin duplicar",async()=>{
            A.interpretarPedido=async()=>({...interpretation(),intencion:"saludo_despedida",query_semantico:""}) as never;
            A.generarRespuestaConversacional=async()=>"¡Hola! Bienvenido a Calamares Cevichería.";
            const request={request_id:randomUUID(),mensaje:"hola",limit:10,offset:0};
            const response=await fetch(base+"/home",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)});
            assert.equal(response.status,200);
            const data=await response.json() as {respuesta_asistente:string;session_id:string;carrito:unknown};
            assert.match(data.respuesta_asistente,/Hola/);assert.equal(data.carrito,null);
            const cookie=response.headers.getSetCookie()[0]!.split(";")[0]!;
            const retry=await fetch(base+"/home",{method:"POST",headers:{"Content-Type":"application/json",Cookie:cookie},body:JSON.stringify(request)});
            assert.equal(retry.status,200);assert.deepEqual(await retry.json(),data);
            assert.equal((await S.obtenerMensajesSesion(data.session_id)).length,2);
        });
        await t.test("HTTP entrega el PDF original para abrir y descargar sin exponer otros archivos",async()=>{
            const original=await readFile(MENU_DOCUMENT_PATH);
            const response=await fetch(base+MENU_DOCUMENT_URL);
            assert.equal(response.status,200);assert.match(response.headers.get("content-type")||"",/application\/pdf/);
            assert.match(response.headers.get("content-disposition")||"",/^inline/);
            assert.deepEqual(Buffer.from(await response.arrayBuffer()),original);
            const download=await fetch(base+MENU_DOCUMENT_URL+"?descargar=1");
            assert.equal(download.status,200);assert.match(download.headers.get("content-disposition")||"",/^attachment/);
            await download.arrayBuffer();
            assert.equal((await fetch(base+"/.env")).status,404);
        });
        await t.test("la cookie firmada es HttpOnly y una firma falsa no recupera la sesión",async()=>{
            const first=await fetch(base+"/api/session"),cookie=first.headers.getSetCookie()[0]!,data=await first.json() as {session_id:string};
            assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Strict/i);
            const repeat=await fetch(base+"/api/session",{headers:{Cookie:cookie.split(";")[0]!}});
            assert.equal((await repeat.json() as {session_id:string}).session_id,data.session_id);
            const forged=await fetch(base+"/api/session",{headers:{Cookie:cookie.split(";")[0]!.replace(/.$/,"x")}});
            assert.notEqual((await forged.json() as {session_id:string}).session_id,data.session_id);
        });
    } finally {
        if(server)await new Promise<void>((resolve,reject)=>server!.close(e=>e?reject(e):resolve()));
        await pool.end();await admin.query('DROP SCHEMA "'+schema+'" CASCADE');await admin.end();
    }
});
