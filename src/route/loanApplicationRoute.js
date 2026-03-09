import express from "express";
import { bulkUpdateApplicationStatus, bureauOverview, getApplicationCalculations, getBureauDetails, getLoanApplication, getLoanApplicationDetails, trackApplication, updateApplicationDetails, updateBureauReport, updateLoanApplication, softDeleteLoanApplication, getAllBureau, exportBureauData, createOrUpdateLoanApplication, createNewApplication, exportApplications , createOrUpdateLoanApplicationNew, getLoanApplicationTest, resetApplicationSubmit } from "../controller/loanApplication.js";
import { authorization } from "../middleware/authorization.js";
import { upload } from "../services/multerService.js";
import { validateLoanApplication } from "../middleware/validateLoanApplication.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";


const loanApplicationRoute = express.Router();

// loanApplicationRoute.post("/loan/create2", authorization(["ADMIN", "LOAN_OFFICER", "CREDIT_MANAGER", "CUSTOMER"]),
//     upload.fields([
//         { name: "pan", maxCount: 1 },
//         { name: "aadhaarFront", maxCount: 1 },
//         { name: "aadhaarBack", maxCount: 1 },
//         { name: "photo", maxCount: 1 },
//     ]),
//     createOrUpdateLoanApplication);

// loanApplicationRoute.post("/loan/create2", validateLoanApplication, authorization(["ADMIN", "LOAN_OFFICER", "CREDIT_MANAGER", "CUSTOMER"]),
//     upload.fields([
//         { name: "photo", maxCount: 1 },
//     ]),
//     createOrUpdateLoanApplication2);

loanApplicationRoute.post(
    "/loan/create",
    upload.fields([{ name: "photo", maxCount: 1 }]),
    authorization(["ADMIN", "LOAN_OFFICER", "CREDIT_MANAGER", "CUSTOMER"]),
    validateLoanApplication,
    // createOrUpdateLoanApplication
    createOrUpdateLoanApplicationNew
);

loanApplicationRoute.post("/loan/new", authorization(["ADMIN", "LOAN_OFFICER", "CREDIT_MANAGER", "CUSTOMER"]),
    upload.fields([
        { name: "photo", maxCount: 1 },
    ]),
    createNewApplication);

loanApplicationRoute.get("/loan/get", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "VERIFIER", "SUPPORT_EXECUTIVE", "COLLECTION_AGENT"]), getLoanApplication);
loanApplicationRoute.get("/newversion/loan/get", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "VERIFIER", "SUPPORT_EXECUTIVE", "COLLECTION_AGENT"]), getLoanApplicationTest);
loanApplicationRoute.get("/loan/calculation", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "SUPPORT", "RISK_HEAD", "VERIFIER", "CUSTOMER", "SUPPORT_EXECUTIVE"]), getApplicationCalculations);
loanApplicationRoute.get("/resetSubmit/:applicationNumber", authorization(["ADMIN", "CEO"]), resetApplicationSubmit);
loanApplicationRoute.get("/loan/:applicationId", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "VERIFIER", "COLLECTION_AGENT"]), getLoanApplicationDetails);
loanApplicationRoute.patch("/loan/:applicationId", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "VERIFIER", "SUPPORT", "COLLECTION_AGENT"]),
    upload.fields([
        { name: "pan", maxCount: 1 },
        { name: "aadhaarFront", maxCount: 1 },
        { name: "aadhaarBack", maxCount: 1 },
        { name: "photo", maxCount: 1 },
        { name: "salarySlip", maxCount: 1 },
        { name: "bankStatement", maxCount: 1 },
    ]),
    updateLoanApplication);
loanApplicationRoute.patch("/updateBureauReport", authorization(["ADMIN", "CEO"]), updateBureauReport);
loanApplicationRoute.get("/getBureauDetails", authorization(["ADMIN", "CEO", "AUDITOR"]), getAllBureau);
loanApplicationRoute.get("/bureauOverview", authorization(["ADMIN", "CEO"]), bureauOverview);
// Export bureau data to CSV
loanApplicationRoute.get("/bureau/export", authorization(["ADMIN", "CEO", "AUDITOR"]), exportBureauData);


loanApplicationRoute.get("/loan/track/:applicationNumber", authorization(["ADMIN", "CEO", "CUSTOMER"]), trackApplication);
// loanApplicationRoute.post("/loan/document/verify", authorization(["ADMIN", "CUSTOMER"]), aadhaarPanVerify);
loanApplicationRoute.patch("/loan/bulkSatus/update", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), bulkUpdateApplicationStatus);

loanApplicationRoute.patch("/loan/update/:applicationId", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "CREDIT_MANAGER", "COLLECTION_AGENT"]), updateApplicationDetails);
loanApplicationRoute.get("/bureau/:applicationId", authorization(["ADMIN", "CEO", "VERIFIER"]), getBureauDetails);



loanApplicationRoute.delete("/delete/:id", authorization(["ADMIN","CEO"]), softDeleteLoanApplication);
// Export applications with search and date range
loanApplicationRoute.get("/export", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "SUPPORT", "RISK_HEAD", "COLLECTION_AGENT"]), exportApplications);



export default loanApplicationRoute;
