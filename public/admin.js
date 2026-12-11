let token="",metadata=null;
const el=id=>document.getElementById(id);
function node(tag,text){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
function notify(message,error=false){el("status").textContent=message;el("status").className=error?"error":"";}
async function api(path,method="GET",body){
    const response=await fetch("/api/"+path,{method,headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(110000)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"No se pudo completar la operación.");return data;
}
function options(select,list,idKey,nameKey,empty=false){
    select.replaceChildren();if(empty){const o=node("option","Sin sección");o.value="";select.append(o);}
    for(const value of list){const o=node("option",nameKey?value[nameKey]:value);o.value=idKey?value[idKey]:value;select.append(o);}
}
function selected(select){return [...select.selectedOptions].map(o=>o.value);}
function allergenSelect(values=[]){const s=node("select");s.multiple=true;options(s,metadata.alergenos);for(const o of s.options)o.selected=values.includes(o.value);return s;}
function checkbox(text,checked=false){const label=node("label"),input=node("input");input.type="checkbox";input.checked=checked;label.append(input,document.createTextNode(text));return {label,input};}
function ingredientRow(){
    const box=node("div");box.className="ingredient";
    const name=node("input");name.placeholder="Nombre del ingrediente";name.required=true;name.maxLength=200;
    const existing=node("select");options(existing,metadata.ingredientes_existentes,"id_ingrediente","nombre",true);existing.options[0].textContent="Elegir ingrediente registrado o escribir uno nuevo";
    const allergens=allergenSelect(),verified=checkbox("Alérgenos verificados"),principal=checkbox("Ingrediente principal",true);
    existing.addEventListener("change",()=>{const i=metadata.ingredientes_existentes.find(i=>i.id_ingrediente===Number(existing.value));if(i){name.value=i.nombre;for(const o of allergens.options)o.selected=i.alergenos.includes(o.value);verified.input.checked=i.alergenos_verificados;}});
    const remove=node("button","Quitar");remove.type="button";remove.addEventListener("click",()=>box.remove());
    box.append(existing,name,node("small","Alérgenos: selecciona todos los que correspondan (Ctrl/Cmd para varios). Ninguna selección = ninguno declarado."),allergens,verified.label,principal.label,remove);
    box.read=()=>({nombre:name.value.trim(),es_principal:principal.input.checked,alergenos:selected(allergens),alergenos_verificados:verified.input.checked});
    el("ingredients").append(box);
}
function renderAttributes(){el("attributes").replaceChildren();for(const [key,title] of [["sabores","Sabores"],["texturas","Texturas"],["tecnicas","Técnicas"],["ocasiones","Ocasiones"]]){const l=node("label",title),s=node("select");s.multiple=true;s.id=key;options(s,metadata[key]);l.append(s);el("attributes").append(l);}}
async function reload(){
    const [meta,dishes,kitchen,restaurant]=await Promise.all([api("platos/metadata"),api("platos"),api("cocina"),api("restaurante")]);
    metadata=meta.metadata;renderRestaurant(restaurant.restaurante);options(el("category"),metadata.categorias,"id_categoria","nombre");options(el("section"),metadata.secciones,"id_seccion","nombre",true);
    options(el("temperature"),metadata.temperaturas);renderAttributes();
    el("dishes").replaceChildren();
    for(const d of dishes.platos){
        const card=node("div");card.className="card";card.append(node("strong",d.nombre_oficial+" · S/ "+Number(d.precio).toFixed(2)),node("p",d.categoria+" · "+(d.receta_verificada?"Receta verificada":"Ficha pendiente de revisión")+" · "+(d.tiene_embedding?"Búsqueda disponible":"Sin vector")));
        const availability=node("button",d.disponible_venta?"Pausar venta":"Activar venta");availability.addEventListener("click",()=>perform(async()=>{await api("platos/"+d.id_plato,"PATCH",{disponible_venta:!d.disponible_venta});await reload();}));
        const verify=node("button",d.receta_verificada?"Marcar para revisión":"Verificar receta");verify.addEventListener("click",()=>{if(!d.receta_verificada&&!confirm("¿Revisaste que la receta está completa y sus ingredientes sean correctos?"))return;void perform(async()=>{await api("platos/"+d.id_plato,"PATCH",{receta_verificada:!d.receta_verificada});await reload();});});
        card.append(availability,verify);el("dishes").append(card);
    }
    renderKitchen(kitchen);
    el("ingredientRecords").replaceChildren();
    for(const i of metadata.ingredientes_existentes){
        const card=node("form");card.className="card";const select=allergenSelect(i.alergenos),verified=checkbox("Verificado",i.alergenos_verificados);
        card.append(node("strong",i.nombre),select,verified.label,node("button","Actualizar ficha del ingrediente"));
        card.addEventListener("submit",event=>{event.preventDefault();if(!confirm("Este cambio requerirá revisar las recetas que usan el ingrediente. ¿Continuar?"))return;void perform(async()=>{await api("ingredientes/"+i.id_ingrediente,"PATCH",{alergenos:selected(select),alergenos_verificados:verified.input.checked});await reload();});});
        el("ingredientRecords").append(card);
    }
}
async function perform(work){try{await work();notify("Operación completada.");}catch(error){notify(error.message,true);}}
el("login").addEventListener("submit",event=>{event.preventDefault();token=el("token").value;el("token").value="";void perform(async()=>{await reload();el("workspace").hidden=false;el("login").hidden=true;});});
el("logout").addEventListener("click",()=>{token="";location.reload();});
el("reload").addEventListener("click",()=>perform(reload));
el("addIngredient").addEventListener("click",ingredientRow);
el("taxonomy").addEventListener("submit",event=>{event.preventDefault();void perform(async()=>{await api(el("taxonomyKind").value,"POST",{nombre:el("taxonomyName").value.trim()});el("taxonomyName").value="";await reload();});});
el("dish").addEventListener("submit",event=>{
    event.preventDefault();const f=event.currentTarget,fields=f.elements;
    const payload={nombre_oficial:fields.nombre.value.trim(),precio:Number(fields.precio.value),id_categoria:Number(el("category").value),id_seccion:el("section").value?Number(el("section").value):null,
        disponible_venta:fields.disponible.checked,nivel_picante:Number(fields.picante.value),tiempo_preparacion_minutos:Number(fields.tiempo.value),temperatura:el("temperature").value,
        es_vegetariano:fields.vegetariano.checked,es_vegano:fields.vegano.checked,receta_verificada:fields.verificada.checked,
        alias_busqueda:fields.alias.value.split(",").map(s=>s.trim()).filter(Boolean),ingredientes:[...el("ingredients").children].map(row=>row.read()),
        sabores:selected(el("sabores")),texturas:selected(el("texturas")),tecnicas:selected(el("tecnicas")),ocasiones:selected(el("ocasiones"))};
    const button=el("saveDish");button.disabled=true;notify("Guardando y preparando la búsqueda…");
    void perform(async()=>{await api("platos","POST",payload);f.reset();el("ingredients").replaceChildren();await reload();}).finally(()=>{button.disabled=false;});
});

function renderKitchen(kitchen){
    el("kitchen").replaceChildren();if(!kitchen.pedidos.length)el("kitchen").append(node("p","No hay pedidos pendientes."));
    for(const p of kitchen.pedidos){
        const card=node("div");card.className="card";card.append(node("strong",p.id_pedido+" · "+p.estado+" · S/ "+Number(p.total).toFixed(2)));
        for(const i of p.items)card.append(node("p",i.cantidad+"x "+i.nombre+(i.notas?" · "+i.notas:"")));
        const button=node("button",p.estado==="confirmado"?"Aceptar en cocina":"Marcar entregado");
        button.addEventListener("click",()=>perform(async()=>{await api("cocina/"+p.id_pedido,"PATCH",{estado:p.estado==="confirmado"?"en_cocina":"entregado"});renderKitchen(await api("cocina"));}));
        const cancel=node("button","Cancelar pedido");cancel.addEventListener("click",()=>{const reason=prompt("Motivo de cancelación del pedido:");if(!reason?.trim())return;void perform(async()=>{await api("cocina/"+p.id_pedido,"PATCH",{estado:"cancelado",motivo:reason.trim()});renderKitchen(await api("cocina"));});});
        card.append(button,cancel);el("kitchen").append(card);
    }
}
const restaurantNames={nombre:"Nombre",descripcion:"Descripción",ciudad:"Ciudad",direccion:"Dirección",horario_atencion:"Horario",referencia:"Referencia",telefono_contacto:"Teléfono",politica_delivery:"Delivery",politica_reservas:"Reservas",metodos_pago:"Métodos de pago (separados por coma)"};
function renderRestaurant(data){
    if(el("restaurantFields").children.length)return;
    for(const [key,title]of Object.entries(restaurantNames)){
        const label=node("label",title),input=node("input");input.name=key;input.maxLength=1000;
        input.required=["nombre","descripcion","ciudad","direccion","horario_atencion"].includes(key);
        input.value=Array.isArray(data[key])?data[key].join(", "):data[key]||"";label.append(input);el("restaurantFields").append(label);
    }
}
el("restaurant").addEventListener("submit",event=>{event.preventDefault();const payload={};for(const key of Object.keys(restaurantNames)){const value=event.currentTarget.elements[key].value.trim();payload[key]=key==="metodos_pago"?value.split(",").map(s=>s.trim()).filter(Boolean):value;}void perform(()=>api("restaurante","PUT",payload));});
setInterval(()=>{if(token&&!document.hidden)void api("cocina").then(renderKitchen).catch(error=>notify(error.message,true));},15000);
