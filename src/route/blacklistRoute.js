import express from "express";
import { getAllBlacklist, toggleBlacklistStatus } from "../controller/blacklistController.js";
import { authorization } from "../middleware/authorization.js";

const router = express.Router();

router.get("/getAll", authorization(["ADMIN", "CEO"]), getAllBlacklist);
router.get("/toggle-status/:id", authorization(["ADMIN", "CEO"]), toggleBlacklistStatus);

export default router;
