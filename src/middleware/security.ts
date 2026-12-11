import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { AppError } from "../lib/errors.js";

function secret(): string {
    const value = process.env.SESSION_SECRET;
    if (!value || value.length < 32) throw new Error("SESSION_SECRET no está configurada.");
    return value;
}
function sign(value: string): string { return createHmac("sha256",secret()).update(value).digest("base64url"); }
function equal(a: string, b: string): boolean {
    const x=Buffer.from(a), y=Buffer.from(b); return x.length === y.length && timingSafeEqual(x,y);
}
export function clientIdentity(req: Request, res: Response, renew = false): string {
    const cookie = req.headers.cookie?.split(";").map(s=>s.trim()).find(s=>s.startsWith("jokito_client="))?.slice(14);
    if (cookie && !renew) {
        const [id, issued, signature] = cookie.split(".");
        if (id && issued && signature && /^[0-9a-f-]{36}$/.test(id) && /^\d+$/.test(issued) &&
            Number(issued) <= Date.now() && Date.now()-Number(issued) < 7*86400000 && equal(sign(id+"."+issued),signature)) return id;
    }
    const id=randomUUID(), value=id+"."+Date.now();
    res.cookie("jokito_client",value+"."+sign(value),{httpOnly:true,sameSite:"strict",secure:process.env.NODE_ENV==="production",maxAge:7*86400000,path:"/"});
    return id;
}
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
    const token=process.env.ADMIN_TOKEN;
    if (!token || token.length < 32 || !equal(req.headers.authorization || "", "Bearer "+token)) {
        next(new AppError(401,"Acceso administrativo requerido.","UNAUTHORIZED")); return;
    }
    next();
}
export function sameOrigin(req: Request, _res: Response, next: NextFunction): void {
    const origin=req.headers.origin;
    // Browsers cannot forge Origin. CLI integrations may omit it.
    const allowed=process.env.PUBLIC_ORIGIN || req.protocol+"://"+req.get("host");
    if ((origin && origin !== allowed) || req.headers["sec-fetch-site"] === "cross-site") {
        next(new AppError(403,"Origen no permitido.","FORBIDDEN")); return;
    }
    next();
}
export function rateLimit(max: number, windowMs: number): (req: Request,res: Response,next: NextFunction)=>void {
    const buckets=new Map<string,{count:number;until:number}>();
    return (req,res,next) => {
        const now=Date.now(), key=req.ip || "unknown";
        if (buckets.size >= 10000) for (const [id,b] of buckets) if (b.until <= now) buckets.delete(id);
        let bucket=buckets.get(key);
        if (!bucket || bucket.until <= now) {
            if (buckets.size >= 10000) { next(new AppError(429,"Servidor ocupado. Intenta nuevamente.","RATE_LIMIT")); return; }
            bucket={count:0,until:now+windowMs}; buckets.set(key,bucket);
        }
        if (++bucket.count > max) {res.setHeader("Retry-After",Math.ceil((bucket.until-now)/1000));next(new AppError(429,"Demasiadas solicitudes. Espera un momento.","RATE_LIMIT"));return;}
        next();
    };
}
