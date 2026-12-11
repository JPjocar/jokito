import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { AppError } from "../lib/errors.js";
import type { AdjuntoChat, InterpretacionCliente } from "../types/menu.types.js";

export const MENU_DOCUMENT_NAME = "Carta de Alta Cocina Peruana.pdf";
export const MENU_DOCUMENT_URL = "/api/carta/pdf";
export const MENU_DOCUMENT_PATH = fileURLToPath(new URL(
    (import.meta.url.includes("/dist/") ? "../../../" : "../../")+encodeURIComponent(MENU_DOCUMENT_NAME), import.meta.url,
));

/** A full menu document is never a substitute for a filtered or section-specific answer. */
export function shouldSendMenuDocument(f: InterpretacionCliente): boolean {
    return ["consulta_carta", "mixta"].includes(f.intencion) && f.tipo_consulta_carta === "carta_completa" &&
        f.acciones_pedido.length === 0 && !f.categoria_canonica && !f.seccion_menu && !f.ocasion &&
        !f.solo_vegetariano && !f.solo_vegano && f.alergenos_excluidos.length === 0 && f.ingredientes_excluidos.length === 0 &&
        [f.precio_minimo, f.precio_maximo, f.max_nivel_picante, f.min_nivel_picante, f.tiempo_maximo_minutos].every(value => value === null);
}

export class MenuDocumentService {
    static async obtenerAdjunto(filePath = MENU_DOCUMENT_PATH): Promise<AdjuntoChat> {
        try {
            const file = await open(filePath, "r");
            try {
                const stat = await file.stat();
                const signature = Buffer.alloc(5);
                const read = await file.read(signature, 0, signature.length, 0);
                if (!stat.isFile() || !stat.size || read.bytesRead !== 5 || signature.toString("ascii") !== "%PDF-") throw new Error("PDF inválido");
                return { tipo:"documento", nombre:MENU_DOCUMENT_NAME, mime_type:"application/pdf", url:MENU_DOCUMENT_URL, tamano_bytes:stat.size };
            } finally { await file.close(); }
        } catch {
            console.error("La carta PDF no está disponible. Comprueba el documento en la raíz del proyecto.");
            throw new AppError(503,"La carta en PDF no está disponible en este momento. Solicita ayuda al personal.","MENU_PDF_UNAVAILABLE",false);
        }
    }
}
