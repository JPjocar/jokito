import { Router } from "express";
import { SearchController } from "../controllers/search.controller.js";

export const searchRouter = Router();

// Ruta solicitada: POST /home
searchRouter.post("/home", SearchController.handleSearch);

