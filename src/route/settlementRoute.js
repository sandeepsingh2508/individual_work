import express from "express";
import { authorization } from "../middleware/authorization.js";
import {
    createSettlement,
    getAllSettlements,
    getSettlementById,
    updateSettlement,
    approveSettlement,
    recordSettlementPayment,
    getSettlementsByLoan,
    deleteSettlement,
    getSettlementDashboard
} from "../controller/settlementController.js";

const settlementRoutes = express.Router();

settlementRoutes.post("/create", authorization(["ADMIN", "COLLECTION_AGENT"]), createSettlement);

settlementRoutes.get("/getAll", authorization(["ADMIN", "CEO", "AUDITOR", "COLLECTION_AGENT","RISK_HEAD"]), getAllSettlements);

settlementRoutes.get("/get/:id", authorization(["ADMIN", "CEO", "AUDITOR", "COLLECTION_AGENT"]), getSettlementById);

settlementRoutes.put("/update/:id", authorization(["ADMIN", "CEO", "AUDITOR"]), updateSettlement);

settlementRoutes.patch("/approve/:id", authorization(["ADMIN", "CEO", "AUDITOR"]), approveSettlement);

settlementRoutes.post("/payment/:id", authorization(["ADMIN", "CEO", "COLLECTION_AGENT"]), recordSettlementPayment);

settlementRoutes.get("/loan/:loanId", authorization(["ADMIN", "CEO", "COLLECTION_AGENT"]), getSettlementsByLoan);

settlementRoutes.delete("/delete/:id", authorization(["ADMIN"]), deleteSettlement);

settlementRoutes.get("/settlementDashboard", authorization(["ADMIN", "CEO"]), getSettlementDashboard);


export default settlementRoutes;