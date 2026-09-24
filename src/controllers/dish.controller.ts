import type { Request, Response, NextFunction } from "express";
import { DishService } from "../services/dish.service.js";

export class DishController {
    /**
     * GET /api/platos/metadata
     * Devuelve categorías, secciones, alérgenos y listas de opciones para el formulario
     */
    static async getMetadata(_req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const metadata = await DishService.obtenerMetadatos();
            res.status(200).json({ success: true, metadata });
        } catch (error) {
            next(error);
        }
    }

    /**
     * GET /api/platos
     * Devuelve todos los platos de la carta activa
     */
    static async listDishes(_req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const platos = await DishService.listarPlatos();
            res.status(200).json({ success: true, total: platos.length, platos });
        } catch (error) {
            next(error);
        }
    }

    /**
     * POST /api/platos
     * Registra un nuevo plato y genera su vector embedding
     */
    static async createDish(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const nuevoPlato = await DishService.crearPlato(req.body);
            res.status(201).json({
                success: true,
                mensaje: `Plato "${nuevoPlato.nombre_oficial}" creado y vectorizado exitosamente.`,
                plato: nuevoPlato
            });
        } catch (error: any) {
            if (error.message && (
                error.message.includes("obligatorio") || 
                error.message.includes("válido") || 
                error.message.includes("seleccionar")
            )) {
                res.status(400).json({ success: false, error: error.message });
                return;
            }
            next(error);
        }
    }
}
