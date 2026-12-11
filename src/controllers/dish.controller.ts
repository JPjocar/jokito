import type { Request,Response } from "express";
import { DishService } from "../services/dish.service.js";
import { OrderService } from "../services/order.service.js";
import { RestaurantService } from "../services/restaurant.service.js";
import { transaction } from "../config/db.js";
import * as v from "../lib/validation.js";
export class DishController {
    static async getRestaurant(_req:Request,res:Response):Promise<void> {res.json({success:true,restaurante:await RestaurantService.obtenerInfo()});}
    static async saveRestaurant(req:Request,res:Response):Promise<void> {await RestaurantService.guardar(req.body);res.json({success:true});}
    static async getMetadata(_req:Request,res:Response):Promise<void> {res.json({success:true,metadata:await DishService.obtenerMetadatos()});}
    static async listDishes(_req:Request,res:Response):Promise<void> {res.json({success:true,platos:await DishService.listarPlatos()});}
    static async createDish(req:Request,res:Response):Promise<void> {res.status(201).json({success:true,plato:await DishService.crearPlato(req.body)});}
    static async createCategory(req:Request,res:Response):Promise<void> {res.status(201).json({success:true,categoria:await DishService.crearTaxonomia("categoria",req.body)});}
    static async createSection(req:Request,res:Response):Promise<void> {res.status(201).json({success:true,seccion:await DishService.crearTaxonomia("seccion",req.body)});}
    static async updateDish(req:Request,res:Response):Promise<void> {await DishService.actualizarPlato(v.uuid(req.params.id,"id"),req.body);res.json({success:true});}
    static async updateIngredient(req:Request,res:Response):Promise<void> {
        const id=Number(req.params.id);v.number(id,"id",1,2147483647,true);
        await DishService.actualizarIngrediente(id,req.body);res.json({success:true});
    }
    static async kitchen(_req:Request,res:Response):Promise<void> {res.json({success:true,pedidos:await OrderService.listKitchen()});}
    static async advanceKitchen(req:Request,res:Response):Promise<void> {
        const body=v.object(req.body);v.keys(body,["estado","motivo"]);const id=v.uuid(req.params.id,"id");
        const estado=v.choice(body.estado,["en_cocina","entregado","cancelado"],"estado");
        const reason=estado === "cancelado" ? v.text(body.motivo,"motivo",300) : null;
        await transaction(c=>OrderService.advanceKitchen(c,id,estado,reason));res.json({success:true});
    }
}
