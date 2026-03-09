import express from "express";
import { updateCustomer, softDeleteCustomer, getAllCustomers, customerOverview, getCustomerByToken, getCustomerById, customerDashboard, updateProfile, exportCustomers, customerDeatilsPdf, deleteCustomerAndOtherDataByPan, getOtpByMobile, hardDeleteCustomer } from "../controller/customerController.js";
import { authorization } from "../middleware/authorization.js";
import { upload } from "../services/multerService.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";

const customerRoutes = express.Router();


customerRoutes.patch("/update/:id", authorization(["ADMIN", "CEO", "CFO", "CREDIT_MANAGER", "LOAN_OFFICER", "SUPPORT", "SUPPORT_EXECUTIVE"]), updateCustomer);

//profile upload
customerRoutes.patch(
    "/profile/update",
    authorization(["ADMIN", "CEO", "CUSTOMER"]),
    upload.fields([{ name: "profileImage", maxCount: 1 }]),
    updateProfile
);

customerRoutes.delete("/delete/:id", authorization(["ADMIN", "CEO", "CFO"]), softDeleteCustomer);

customerRoutes.get("/get/:id", authorization(["ADMIN", "CEO", "CFO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "COLLECTION_AGENT", "SUPPORT", "AUDITOR", "VERIFIER", "SUPPORT_EXECUTIVE"]), getCustomerById);
customerRoutes.get("/get",
    authorization(["CUSTOMER"]), getCustomerByToken);

customerRoutes.get("/getAll", authorization(["ADMIN", "CEO", "CFO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "SUPPORT", "VERIFIER", "SUPPORT_EXECUTIVE"]), getAllCustomers);
customerRoutes.get("/overview", authorization(["ADMIN", "CEO", "CFO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "SUPPORT", "VERIFIER", "SUPPORT_EXECUTIVE"]), customerOverview);
customerRoutes.get("/dashboard", authorization(["CUSTOMER", "CEO", "SUPPORT"]), customerDashboard);

customerRoutes.get("/export", authorization(["ADMIN", "CEO", "CFO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "SUPPORT_EXECUTIVE"]), exportCustomers);


customerRoutes.get("/pdf/:mobile", authorization(["ADMIN", "CEO", "CFO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "COLLECTION_AGENT", "SUPPORT_EXECUTIVE"]), customerDeatilsPdf);
customerRoutes.post("/deleteByPan", authorization(["ADMIN", "CEO"]), deleteCustomerAndOtherDataByPan);
customerRoutes.delete("/hard-delete/:id", authorization(["ADMIN", "CEO"]), hardDeleteCustomer);
customerRoutes.get("/otp/:mobile", authorization(["ADMIN", "CEO"]), getOtpByMobile);

export default customerRoutes;