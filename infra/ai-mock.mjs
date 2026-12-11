import {createServer} from 'node:http';

// CI only. The isolated Compose network has no route to OpenAI or the Internet.
createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url==='/health'){res.end('{"status":"ok"}');return;}
    if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404);res.end('{}');return;}
    try {
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const request=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const interpretation={intencion:'saludo_despedida',tipo_consulta_carta:'catalogo_general',query_semantico:null,
            categoria_canonica:null,seccion_menu:null,alergenos_excluidos:[],ingredientes_excluidos:[],solo_vegetariano:false,solo_vegano:false,
            max_nivel_picante:null,min_nivel_picante:null,precio_minimo:null,precio_maximo:null,tiempo_maximo_minutos:null,ocasion:null,
            plan_pedido:{correccion_de:null,acciones_pedido:[]},razonamiento:'Saludo de verificación del despliegue de CI.'};
        const message=request.tools ? {role:'assistant',content:null,tool_calls:[{id:'ci-call',type:'function',function:{
            name:'interpretar',arguments:JSON.stringify(interpretation)}}]} : {role:'assistant',content:'Hola. El servicio de prueba está funcionando.'};
        res.end(JSON.stringify({id:'ci-completion',object:'chat.completion',created:1,model:'ci-mock',choices:[{index:0,
            finish_reason:request.tools?'tool_calls':'stop',message}]}));
    }catch{res.writeHead(400);res.end('{"error":"Invalid CI request"}');}
}).listen(8080,'0.0.0.0');
