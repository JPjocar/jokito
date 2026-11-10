import { Router } from "express";
import { DishController } from "../controllers/dish.controller.js";

export const dishRouter = Router();

dishRouter.get("/platos/metadata", DishController.getMetadata);
dishRouter.get("/platos", DishController.listDishes);
dishRouter.post("/platos", DishController.createDish);
dishRouter.post("/categorias", DishController.createCategory);
dishRouter.post("/secciones", DishController.createSection);


