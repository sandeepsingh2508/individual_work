import express from "express";

import { authorization } from "../middleware/authorization.js";
import { panVerification, bankVerificationOfApplication, createThirdParty, testPanFunction, digiLockerInitialize, digiLockerStatus, facelivenessCheck, aadhaarVerification, eSignInitialize, eSignUpload, breEligibilityCheck, reprocessBRE, bankVerification, aadhaarStatusCheckDigilocker, eSignDocument, verifyAadhaarOtp, processedToBank, finfactorFetchTransactionDetails, finfactorRedirectUrl, processStatement, getStatementFromPDF, bankVerificationManual, manullyExtractedBankStatementBankBRE, panManualVerification, aadhaarManualVerification, bankManualVerification, faceManualVerification, validateAadhaarMobile, manullyBankStatementBankBRE, rekognitionFaceVerification, createRekognitionSession, getRekognitionSessionResult, KYCBlockedForDPD7 } from "../controller/kycController.js";
import { bulkInitiateBSA, bulkBsaStatus } from "../controller/bulkBsaController.js";
import { upload } from "../services/multerService.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { processBankStatement, statementFromPDF } from "../utils/bankStatementParser.js";
// import { authLimiterMiddleware } from "../middleware/rateLimiter1.js"; // Disabled - Redis not available in ECS

const kycRoutes = express.Router();

// kycRoutes.post("/aadhaar/otp", authorization(["ADMIN", "CUSTOMER", "CREDIT_MANAGER", "AUDITOR"]), generateAadhaarOtp);
kycRoutes.post("/aadhaar/verify", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), verifyAadhaarOtp);

kycRoutes.post("/aadhaar/verification", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), aadhaarVerification);
kycRoutes.get("/aadhaar/status", authorization(["ADMIN", "CUSTOMER", "CEO", "CREDIT_MANAGER", "VERIFIER"]), aadhaarStatusCheckDigilocker);
kycRoutes.post("/validate-aadhaar-mobile", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), validateAadhaarMobile);

kycRoutes.post("/pan/verification", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), panVerification);
kycRoutes.post("/bank/verification", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), bankVerification);


// kycRoutes.post("/bank/verification/manual", upload.single("bankStatement"), authorization(["ADMIN", "CEO", "VERIFIER"]), bankVerificationManual);
kycRoutes.post(
  "/bank/verification/manual",
  authorization(["ADMIN", "CEO", "VERIFIER"]),
  upload.single("bankStatement"),
  bankVerificationManual
);

kycRoutes.post("/bank/application/verification", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), bankVerificationOfApplication);
kycRoutes.get("/eSign/initialize", authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), eSignInitialize); // initialize

kycRoutes.post("/eSign/upload", upload.single("eSignDoc"), authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), eSignUpload); // upload
kycRoutes.get("/eSign/document", authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), eSignDocument); // upload

kycRoutes.get("/bre/initialize", authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), breEligibilityCheck); // initialize
kycRoutes.post("/bre/reprocess", authorization(["ADMIN", "CEO", "MANAGER", "VERIFIER"]), reprocessBRE); // reprocess BRE for an application
// kycRoutes.get("/finfactor/initialize", authorization(["CUSTOMER"]), breEligibilityCheckWithBSA); // initialize

//new api of finfactor
// kycRoutes.patch("/bsa/update", authorization(["CUSTOMER"]), updateBsaStatus); // initialize
kycRoutes.post("/processedToBank/update", authorization(["ADMIN","CEO"]), processedToBank); // initialize


//Adhar verification via digilocker
kycRoutes.post("/digiLocker/initialize", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), digiLockerInitialize); // initialize
kycRoutes.get("/digiLocker/status", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), digiLockerStatus); //status check

//Face liveness check (SurePass - legacy)
kycRoutes.post("/face/verification", upload.single("photo"), authorization(["ADMIN",  "CEO","CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), facelivenessCheck);

//AWS Rekognition Face Liveness (image-based: DetectFaces + CompareFaces)
kycRoutes.post("/face/rekognition/verify", upload.single("photo"), authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), rekognitionFaceVerification);


//AWS Rekognition Session-Based Liveness (for Amplify FaceLivenessDetector)
kycRoutes.post("/face/rekognition/create-session", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), createRekognitionSession);
kycRoutes.get("/face/rekognition/session-result/:sessionId", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), getRekognitionSessionResult);







//finfactor

kycRoutes.get("/finfactorConsentRequest", authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), finfactorRedirectUrl);
// kycRoutes.post("/consentHandleToFIRequest", authorization(["ADMIN", "CUSTOMER"]), consentHandleToFIRequest);

kycRoutes.get("/bre/finFactor", authorization(["ADMIN", "CEO", "CUSTOMER", "VERIFIER"]), finfactorFetchTransactionDetails);



//add third party services
kycRoutes.post("/createThirdParty", authorization(["ADMIN"]), createThirdParty);
kycRoutes.post("/testPanFunction", authorization(["ADMIN"]), testPanFunction);

//bankstatement parser
kycRoutes.post("/upload/bank-statement", upload.single("bankStatement"), processStatement);

kycRoutes.post("/bank-statement", upload.single("bankStatement"), authorization(["ADMIN", "CEO", "VERIFIER"]), getStatementFromPDF);
kycRoutes.post("/manual-bank-statement/bank-bre", authorization(["ADMIN", "CEO", "VERIFIER"]), manullyExtractedBankStatementBankBRE)
kycRoutes.post("/pan/manualVerify", authorization(["ADMIN", "CEO", "VERIFIER"]), upload.single("panFile"), panManualVerification)
kycRoutes.post("/aadhaar/manualVerify", authorization(["ADMIN", "CEO", "VERIFIER"]),
    upload.fields([
        { name: "aadhaarFront", maxCount: 1 },
        { name: "aadhaarBack", maxCount: 1 },
    ]),
    aadhaarManualVerification)

kycRoutes.post("/face/manualVerify", authorization(["ADMIN", "CEO", "VERIFIER"]), upload.single("faceFile"), faceManualVerification)

// Bulk BSA Processing
kycRoutes.post("/bulk-bsa-process", authorization(["ADMIN", "CEO"]), bulkInitiateBSA);
kycRoutes.get("/bulk-bsa-status", authorization(["ADMIN", "CEO"]), bulkBsaStatus);

//not in use
kycRoutes.post("/bank/manualVerify", authorization(["ADMIN", "CEO"]), upload.single("bankFile"), bankManualVerification);








kycRoutes.get("/KYCBlockedForDPD7", authorization(["ADMIN", "CEO", "CUSTOMER", "CREDIT_MANAGER", "VERIFIER"]), KYCBlockedForDPD7);

export default kycRoutes;
