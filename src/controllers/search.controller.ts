import type { Request, Response } from "express";
import { ChatService, parseChatRequest } from "../services/chat.service.js";
import { SessionService } from "../services/session.service.js";
import { OrderService } from "../services/order.service.js";
import { clientIdentity } from "../middleware/security.js";
import * as v from "../lib/validation.js";
import { MenuDocumentService, MENU_DOCUMENT_PATH, MENU_DOCUMENT_NAME } from "../services/menu-document.service.js";
export class SearchController {
    static async menuDocument(req:Request,res:Response):Promise<void> {
        await MenuDocumentService.obtenerAdjunto();
        if(req.query.descargar === "1") res.download(MENU_DOCUMENT_PATH,MENU_DOCUMENT_NAME);
        else res.sendFile(MENU_DOCUMENT_PATH,{headers:{"Content-Type":"application/pdf","Content-Disposition":"inline; filename*=UTF-8''"+encodeURIComponent(MENU_DOCUMENT_NAME)}});
    }
    static async newVisit(req:Request,res:Response):Promise<void> {
        const body=v.object(req.body);v.keys(body,["session_id"]);
        const session=await SessionService.obtenerOCrearSesion(clientIdentity(req,res));
        if(v.uuid(body.session_id,"session_id") !== session.id_sesion) {res.status(409).json({success:false,error:"La visita cambió. Recarga la página."});return;}
        await SessionService.close(session.id_sesion);
        const fresh=await SessionService.obtenerOCrearSesion(clientIdentity(req,res,true));
        res.json({success:true,session_id:fresh.id_sesion});
    }
    static async handleSearch(req:Request,res:Response):Promise<void> {
        const request=parseChatRequest(req.body);
        const identity=clientIdentity(req,res);
        res.json(await ChatService.handle(identity,request));
    }
    static async session(req:Request,res:Response):Promise<void> {
        const session=await SessionService.obtenerOCrearSesion(clientIdentity(req,res));
        res.setHeader("Cache-Control","no-store");
        res.json({success:true,session_id:session.id_sesion,mensajes:session.mensajes,
            carrito:await OrderService.obtenerResumenCarrito(session.id_sesion)});
    }
}
