import { Router } from "express";
import { SearchController } from "../controllers/search.controller.js";
import { rateLimit, sameOrigin } from "../middleware/security.js";
export const searchRouter=Router();
searchRouter.get("/api/carta/pdf",rateLimit(120,60000),SearchController.menuDocument);
searchRouter.get("/api/session",rateLimit(120,60000),sameOrigin,SearchController.session);
searchRouter.post("/api/session/nueva",rateLimit(10,60000),sameOrigin,SearchController.newVisit);
searchRouter.post("/home",rateLimit(60,60000),sameOrigin,SearchController.handleSearch);
