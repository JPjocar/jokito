const messages=document.getElementById("messages"),form=document.getElementById("chatForm");
const input=document.getElementById("messageInput"),send=form.querySelector("button");
const typing=document.getElementById("typing"),retry=document.getElementById("retry"),more=document.getElementById("more");
const newVisit=document.getElementById("newVisit");
let pending=null,lastPage=null,busy=false,sessionId=null;
try {pending=JSON.parse(sessionStorage.getItem("jokito_pending")||"null");}catch{sessionStorage.removeItem("jokito_pending");}
function show(text,role,attachments=[]) {
    const box=document.createElement("div");box.className="msg "+role;
    // All content is text, including model output and names from the database.
    box.textContent=text;box.style.whiteSpace="pre-wrap";
    if(Array.isArray(attachments))for(const attachment of attachments){
        if(!attachment || attachment.tipo!=="documento" || attachment.mime_type!=="application/pdf" || attachment.url!=="/api/carta/pdf")continue;
        const card=document.createElement("div");card.className="document-card";
        const badge=document.createElement("span");badge.className="document-badge";badge.textContent="PDF";
        const details=document.createElement("div");details.className="document-details";
        const name=document.createElement("strong");name.textContent=attachment.nombre;
        const size=document.createElement("span");size.className="document-size";
        size.textContent=Number.isFinite(attachment.tamano_bytes)&&attachment.tamano_bytes>0?Math.ceil(attachment.tamano_bytes/1024)+" KB · Documento PDF":"Documento PDF";
        const links=document.createElement("div");links.className="document-links";
        const open=document.createElement("a");open.href=attachment.url;open.target="_blank";open.rel="noopener noreferrer";open.textContent="Abrir carta";
        const download=document.createElement("a");download.href=attachment.url+"?descargar=1";download.download=attachment.nombre;download.textContent="Descargar";
        links.append(open,download);details.append(name,size,links);card.append(badge,details);box.append(card);
    }
    messages.append(box);messages.scrollTop=messages.scrollHeight;
}
function setBusy(value){busy=value;input.disabled=value||!!pending;send.disabled=value||!!pending;retry.hidden=!pending||value;more.disabled=value||!!pending;newVisit.disabled=value||!!pending||!sessionId;typing.style.display=value?"block":"none";}
function save(){if(pending)sessionStorage.setItem("jokito_pending",JSON.stringify(pending));else sessionStorage.removeItem("jokito_pending");}
async function loadSession(){
    const response=await fetch("/api/session",{cache:"no-store"});const data=await response.json();
    if(!response.ok)throw new Error(data.error||"No se pudo cargar la conversación.");
    sessionId=data.session_id;
    if(data.mensajes.length){messages.replaceChildren();for(const m of data.mensajes)show(m.contenido,m.rol==="user"?"user":"bot",m.adjuntos);}
    if(pending && pending.session_id !== sessionId){pending=null;save();show("La visita cambió. El mensaje pendiente no se reenvió. Consulta al personal si esperabas una confirmación.","bot");}
    // Session identity is always taken from the HttpOnly cookie, never from browser storage.
}
async function submitPending(){
    if(busy||!pending)return;
    setBusy(true);
    try {
        const response=await fetch("/home",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending),signal:AbortSignal.timeout(110000)});
        const data=await response.json();
        if(!response.ok){
            // Busy, network and server failures retain the same ID. Validation failures are definitive.
            if(data.retryable === false || data.code === "SESSION_CHANGED" || response.status>=400&&response.status<500&&![409,429].includes(response.status)){pending=null;save();}
            throw new Error(data.error||"No se pudo completar el mensaje.");
        }
        const completed=pending;pending=null;save();
        show(data.respuesta_asistente,"bot",data.adjuntos);
        lastPage={request_id:completed.request_id,offset:data.siguiente_offset};more.hidden=!data.hay_mas;
    } catch(error){show((error.name==="TimeoutError"?"La respuesta está demorando.":error.message)+(pending ? " Usa Reintentar para volver a enviar este mensaje." : ""),"bot");}
    finally{setBusy(false);if(!pending)input.focus();}
}
form.addEventListener("submit",event=>{
    event.preventDefault();if(busy||pending)return;
    const text=input.value.trim();if(!text)return;
    pending={request_id:crypto.randomUUID(),session_id:sessionId,mensaje:text,offset:0};save();show(text,"user");input.value="";void submitPending();
});
retry.addEventListener("click",()=>void submitPending());
more.addEventListener("click",()=>{
    if(busy||pending||!lastPage||lastPage.offset===null)return;
    pending={request_id:crypto.randomUUID(),session_id:sessionId,mensaje:"Ver más opciones de la carta",continuation_of:lastPage.request_id,offset:lastPage.offset};save();void submitPending();
});
setBusy(true);
loadSession().then(()=>setBusy(false)).catch(error=>{show(error.message+" Recarga para volver a intentar.","bot");setBusy(true);typing.style.display="none";});
newVisit.addEventListener("click",async()=>{
    if(busy||pending||!sessionId)return;
    if(!confirm("¿Iniciar una nueva visita y limpiar las preferencias de esta conversación?"))return;
    setBusy(true);
    try {
        const response=await fetch("/api/session/nueva",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({session_id:sessionId})});
        const data=await response.json();if(!response.ok)throw new Error(data.error);
        location.reload();
    }catch(error){show(error.message,"bot");setBusy(false);}
});
