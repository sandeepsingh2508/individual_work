import express from "express";
import { aadhaarVerification, applicationByCustomerToken, bankVerification, breEligibilityCheck, createOrUpdateLoanApplication, digiLockerLoginInit, facelivenessCheck, getLoanApplicationDetails, panVerification, verifyAadhaarOtp } from "../controller/version2Api.js";
import { authorization } from "../middleware/authorization.js";
import { upload } from "../services/multerService.js";
import { aadhaarStatusCheckDigilocker, finfactorFetchTransactionDetails, finfactorRedirectUrl } from "../controller/version2Api.js";
import { validateLoanApplication } from "../middleware/validateLoanApplication.js";

const version2ApiRoutes = express.Router();


version2ApiRoutes.post("/application/loan/create",
    upload.fields([{ name: "photo", maxCount: 1 }]),
    authorization(["ADMIN", "LOAN_OFFICER", "CREDIT_MANAGER", "CUSTOMER"]),
    validateLoanApplication, createOrUpdateLoanApplication);

version2ApiRoutes.get("/loan/:applicationId", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "VERIFIER"]), getLoanApplicationDetails);
version2ApiRoutes.get("/applicationByCustomerToken", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "VERIFIER"]), applicationByCustomerToken);



version2ApiRoutes.post("/panVerification", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), panVerification);
version2ApiRoutes.get("/bre/initialize", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), breEligibilityCheck);

version2ApiRoutes.post("/aadhaar/verification", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), aadhaarVerification);
version2ApiRoutes.get("/aadhaar/status", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), aadhaarStatusCheckDigilocker);
version2ApiRoutes.post("/aadhaar/verify", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), verifyAadhaarOtp);

version2ApiRoutes.post("/face/verification", upload.single("photo"), authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), facelivenessCheck);

version2ApiRoutes.post("/bank/verification", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), bankVerification);

//finfactor
version2ApiRoutes.get("/finfactorConsentRequest", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), finfactorRedirectUrl);
version2ApiRoutes.get("/bre/finFactor", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), finfactorFetchTransactionDetails);

//digiLockerLoginInit
version2ApiRoutes.post("/customer/digilocker/login", digiLockerLoginInit);






export default version2ApiRoutes;