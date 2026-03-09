import { CustomerModel } from "../model/customerModel.js";
import { checkBlacklistSignals } from "../utils/checkBlacklist.js";
import { ApplicationModel } from "../model/applicationModel.js";
import { globalAadhaarVerification, globalAadharToFaceVerify, globalBankVerification, globalFaceLiveness, globalPANVerification } from "../utils/globalFunction.js";
import FormData from "form-data";
import { logApiUsage } from "../middleware/apiCounter.js";
import { sendEmail } from "../services/nodemailer.js";
import { loanApplicationBRECheck, loanApplicationStarted } from "../services/mailTemplate.js";

import { logEmail } from "../utils/logEmail.js";
import { sandboxAuthToken } from "../utils/sandbox-token.js";
import { documentsUpload } from "../utils/documentUpload.js";
import axios from "axios"
import { ifscToDetails } from "../utils/ifcToDetails.js";
import { Blob } from "buffer";
import { calculateLoanDetails } from "../utils/loanCalculator.js";
import { v4 as uuid } from "uuid";

import { createContactAndFundAccount } from "../services/razorpayPayoutService.js";
import { initiateAutoDisbursement } from "../services/autoDisbursementService.js";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { consentHandle, fiFetch, finFactorBreEligibilityCheck, finFactorBreEligibilityCheckv2, finfactorToken, fiRequest } from "../utils/finfactorToken.js";
import { getISTDateKey } from "../utils/istDateFormat.js";
import { getAuthenticatedUrl } from "../services/s3BucketService.js";

import https from "https";
import { BlacklistModel } from "../model/blacklistModel.js";
import { LoanProductModel } from "../model/loan_productModel.js";
import { creditScore } from "../utils/creditScore.js";




/* ===============================
   Surepass Axios (SAFE)
================================ */
const surepassAxios = axios.create({
    timeout: 30000, // signed document fetch can be slow
    httpsAgent: new https.Agent({
        keepAlive: false, // 🔥 prevents ECONNRESET
    }),
});

/* ===============================
   Retry Helper (NETWORK ONLY)
================================ */
const RETRYABLE_ERRORS = ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN"];

const callWithRetry = async (fn, retries = 5) => {
    try {
        return await fn();
    } catch (err) {
        if (retries > 0 && RETRYABLE_ERRORS.includes(err.code)) {
            await new Promise(r => setTimeout(r, 1500));
            return callWithRetry(fn, retries - 1);
        }
        throw err;
    }
};

// old aplication
// export const createOrUpdateLoanApplication = async (req, res) => {
//     try {
//         const { _id: userId, role } = req.user;

//         let {
//             customerId,
//             basicDetails,
//             kycDetails,
//             loanDetails,
//             bankDetails,
//             isSubmit
//         } = req.body;

//         console.log("customerId", { role, customerId, userId });

//         if (role === "CUSTOMER") customerId = userId;

//         // ---------- VALIDATION ----------
//         if (req.missingFields?.length > 0) {
//             return res.status(400).json({
//                 success: false,
//                 message: `Missing required fields: ${req.missingFields.join(", ")}`
//             });
//         }


//         // ---------- FETCH CUSTOMER ----------
//         let updatedCustomer = await CustomerModel.findById(customerId);

//         if (!updatedCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found."
//             });
//         }

//         // ---------- CLEAN EMPTY BASIC DETAILS ----------
//         if (basicDetails && typeof basicDetails === "object") {
//             Object.keys(basicDetails).forEach((key) => {
//                 const value = basicDetails[key];

//                 if (
//                     value === null ||
//                     value === undefined ||
//                     (typeof value === "string" && value.trim() === "")
//                 ) {
//                     delete basicDetails[key];
//                 } else if (typeof value === "string") {
//                     basicDetails[key] = value.trim();
//                 }
//             });
//         }

//         // ---------- UPDATE CUSTOMER ----------
//         if (Object.keys(basicDetails).length || Object.keys(kycDetails).length || Object.keys(bankDetails).length) {
//             updatedCustomer = await CustomerModel.findByIdAndUpdate(
//                 customerId,
//                 {
//                     $set: {
//                         ...basicDetails,
//                         ...kycDetails,
//                         ...bankDetails
//                     }
//                 },
//                 { new: true, runValidators: true }
//             );
//         }

//         // ---------- FETCH LATEST APPLICATION ----------
//         let application = await ApplicationModel.findOne({
//             customerId
//         }).sort({ createdAt: -1 });

//         // ---------- CREATE / UPDATE APPLICATION ----------
//         if (loanDetails && !application) {

//             if (!updatedCustomer?.isPanVerify || !updatedCustomer?.isAadhaarVerify) {
//                 return res.status(400).json({
//                     success: false,
//                     message: "Please complete PAN and Aadhaar verification first."
//                 });
//             }
//             if (!updatedCustomer?.isKycDetailsFilled) {
//                 await CustomerModel.findByIdAndUpdate(
//                     updatedCustomer._id,
//                     { $set: { isKycDetailsFilled: true } },
//                     { new: true }
//                 );
//             }

//             const requestedLoanAmount = loanDetails.requestedLoanAmount;

//             const currentYear = new Date().getFullYear();
//             const applicationNumber = `APP${currentYear}${Date.now()}`;

//             // Priority logic
//             let priority = "Unknown";
//             if (requestedLoanAmount >= 3000 && requestedLoanAmount <= 30000) priority = "Low";
//             else if (requestedLoanAmount > 30000 && requestedLoanAmount <= 50000) priority = "Medium";
//             else if (requestedLoanAmount > 50000) priority = "High";

//             const { success, message, data } = calculateLoanDetails({
//                 loanAmount: requestedLoanAmount
//             });

//             if (!success) {
//                 return res.status(400).json({
//                     success: false,
//                     message
//                 });
//             }

//             const applicationData = {
//                 customerId: updatedCustomer._id,
//                 disbursementBankAccount: updatedCustomer?.banks?.[0],
//                 appliedDate: new Date(),
//                 priority,
//                 status: "PENDING",
//                 applicationNumber,
//                 isDeleted: false,

//                 requestedLoanAmount: data.loanAmount,
//                 interestRate: data.interestRate,
//                 tenure: data.tenure,
//                 tenureUnit: data.tenureUnit,

//                 processingFee: data.processingFee,
//                 gstOnProcessingFee: data.gstOnProcessingFee,
//                 emiAmount: data.emiAmount,
//                 totalInterest: data.totalInterest,
//                 totalRepayment: data.totalRepayment,
//                 netDisbursalAmount: data.netDisbursalAmount,
//                 processingPercent: data.processingPercent,
//                 gstOnProcessingPercent: data.gstOnProcessingPercent,

//                 "verificationChecklist.identityVerification.aadhaarVerified": updatedCustomer.isAadhaarVerify,
//                 "verificationChecklist.identityVerification.panVerified": updatedCustomer.isPanVerify
//             };

//             application = await ApplicationModel.findOne({
//                 customerId,
//                 isSubmit: false
//             }).sort({ createdAt: -1 });

//             if (!application) {
//                 application = await ApplicationModel.create(applicationData);

//                 await sendWhatsApp(
//                     updatedCustomer.mobile,
//                     "LOAN_APPLICATION_STARTED",
//                     { NAME: updatedCustomer.fullName }
//                 );

//                 await sendEmail(
//                     loanApplicationStarted(
//                         updatedCustomer.email,
//                         updatedCustomer.fullName,
//                         application.applicationNumber,
//                         application.requestedLoanAmount
//                     )
//                 );
//             } else {
//                 application = await ApplicationModel.findByIdAndUpdate(
//                     application._id,
//                     { $set: applicationData },
//                     { new: true }
//                 );
//             }
//         }

//         // ---------- UNDELETE APPLICATION ----------
//         if (loanDetails && application) {
//             await ApplicationModel.findByIdAndUpdate(
//                 application._id,
//                 { $set: { isDeleted: false } }
//             );
//         }

//         // ---------- SUBMIT APPLICATION ----------
//         if (isSubmit && application) {

//             const {
//                 panVerified,
//                 aadhaarVerified,
//                 bankAccountVerified,
//                 faceMatchDone
//             } = application.verificationChecklist.identityVerification;

//             if (!panVerified || !aadhaarVerified || !bankAccountVerified || !faceMatchDone) {
//                 return res.status(400).json({
//                     success: false,
//                     message: "All verification checks must be completed before submitting the application"
//                 });
//             }

//             await ApplicationModel.findByIdAndUpdate(
//                 application._id,
//                 {
//                     $set: {
//                         isSubmit: true,
//                         status: "PENDING_DISBURSED"
//                     }
//                 },
//                 {
//                     new: true,
//                     runValidators: true,
//                 }
//             );

//             await CustomerModel.findByIdAndUpdate(
//                 customerId,
//                 { $set: { isSubmit: true } }
//             );
//         }

//         // ---------- RESPONSE ----------
//         return res.status(200).json({
//             success: true,
//             message: "Customer and application data updated successfully",
//             data: {
//                 customerId: updatedCustomer._id,
//                 fullName: updatedCustomer.fullName,
//                 mobile: updatedCustomer.mobile,
//                 email: updatedCustomer.email,
//                 applicationNumber: application?.applicationNumber
//             }
//         });

//     } catch (error) {
//         console.error(error);
//         return res.status(500).json({
//             success: false,
//             message: "Server error"
//         });
//     }
// };


//new
export const createOrUpdateLoanApplication = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;

        let {
            customerId,
            basicDetails = {},
            kycDetails = {},
            loanDetails = {},
            bankDetails = {},
            isSubmit
        } = req.body;

        if (role === "CUSTOMER") customerId = userId;

        // ---------- VALIDATION ----------
        if (req.missingFields?.length > 0) {
            return res.status(400).json({
                success: false,
                message: `Missing required fields: ${req.missingFields.join(", ")}`
            });
        }

        // ---------- FETCH CUSTOMER ----------
        let updatedCustomer = await CustomerModel.findById(customerId);

        if (!updatedCustomer) {
            return res.status(400).json({
                success: false,
                message: "Customer not found."
            });
        }

        // ---------- CLEAN BASIC DETAILS ----------
        if (basicDetails && typeof basicDetails === "object") {
            Object.keys(basicDetails).forEach((key) => {
                const value = basicDetails[key];
                if (
                    value === null ||
                    value === undefined ||
                    (typeof value === "string" && value.trim() === "")
                ) {
                    delete basicDetails[key];
                } else if (typeof value === "string") {
                    basicDetails[key] = value.trim();
                }
            });
        }

        // ---------- UPDATE CUSTOMER ----------
        if (
            Object.keys(basicDetails).length ||
            Object.keys(kycDetails).length ||
            Object.keys(bankDetails).length
        ) {
            updatedCustomer = await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        ...basicDetails,
                        ...kycDetails,
                        ...bankDetails
                    }
                },
                { new: true, runValidators: true }
            );
        }

        // ---------- FETCH LATEST APPLICATION ----------
        let application = await ApplicationModel.findOne({
            customerId,
            // isSubmit: false
        }).sort({ createdAt: -1 });

        // ======================================================
        // ================= LOAN CREATION ======================
        // ======================================================

        if (loanDetails?.productId) {

            if (!updatedCustomer?.isPanVerify || !updatedCustomer?.isAadhaarVerify) {
                return res.status(400).json({
                    success: false,
                    message: "Please complete PAN and Aadhaar verification first."
                });
            }

            const product = await LoanProductModel.findById(loanDetails.productId);

            if (!product) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid product selected"
                });
            }

            const requestedLoanAmount = loanDetails.requestedLoanAmount;

            if (
                requestedLoanAmount < product.minAmount ||
                requestedLoanAmount > product.maxAmount
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Loan amount must be between ₹${product.minAmount} and ₹${product.maxAmount}`
                });
            }

            const currentYear = new Date().getFullYear();
            const applicationNumber = `APP${currentYear}${Date.now()}`;

            let priority = "Low";
            if (requestedLoanAmount > 30000 && requestedLoanAmount <= 50000) priority = "Medium";
            else if (requestedLoanAmount > 50000) priority = "High";

            let applicationData = {
                customerId: updatedCustomer._id,
                disbursementBankAccount: updatedCustomer?.banks?.[0],
                appliedDate: new Date(),
                priority,
                status: "PENDING",
                applicationNumber,
                isDeleted: false,
                productId: product._id,
                productName: product.productName,
                requestedLoanAmount,
                "verificationChecklist.identityVerification.aadhaarVerified": updatedCustomer?.isAadhaarVerify,
                "verificationChecklist.identityVerification.panVerified": updatedCustomer?.isPanVerify
            };

            // ===========================
            // NON salaryDate Product
            // ===========================
            if (product.productName !== "SALARIED_LOAN") {

                const { success, message, data } = calculateLoanDetails({
                    loanAmount: requestedLoanAmount,
                    interestRate: product.dailyInterestRate,
                    processingFee: product.processingFee,
                    gst: product.gst,
                    tenure: product.tenure
                });

                if (!success) {
                    return res.status(400).json({
                        success: false,
                        message
                    });
                }

                applicationData = {
                    ...applicationData,
                    interestRate: data.interestRate,
                    tenure: data.tenure,
                    tenureUnit: data.tenureUnit,
                    processingFee: data.processingFee,
                    gstOnProcessingFee: data.gstOnProcessingFee,
                    emiAmount: data.emiAmount,
                    totalInterest: data.totalInterest,
                    totalRepayment: data.totalRepayment,
                    netDisbursalAmount: data.netDisbursalAmount,
                    processingPercent: data.processingPercent,
                    gstOnProcessingPercent: data.gstOnProcessingPercent
                };
            }

            // ---------- CREATE / UPDATE ----------
            if (!application) {
                application = await ApplicationModel.create(applicationData);

                await sendWhatsApp(
                    updatedCustomer.mobile,
                    "LOAN_APPLICATION_STARTED",
                    { NAME: updatedCustomer.fullName }
                );

                await sendEmail(
                    loanApplicationStarted(
                        updatedCustomer.email,
                        updatedCustomer.fullName,
                        application.applicationNumber,
                        requestedLoanAmount
                    )
                );
            } else {
                application = await ApplicationModel.findByIdAndUpdate(
                    application._id,
                    { $set: applicationData },
                    { new: true }
                );
            }
        }

        // ======================================================
        // ================= SUBMIT APPLICATION =================
        // ======================================================

        if (isSubmit && application) {

            const {
                panVerified,
                aadhaarVerified,
                bankAccountVerified,
                faceMatchDone
            } = application.verificationChecklist.identityVerification;

            if (!panVerified || !aadhaarVerified || !bankAccountVerified || !faceMatchDone) {
                return res.status(400).json({
                    success: false,
                    message: "All verification checks must be completed before submitting the application"
                });
            }

            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: {
                        isSubmit: true,
                        status: "PENDING_DISBURSED"
                    }
                },
                { new: true }
            );

            await CustomerModel.findByIdAndUpdate(
                customerId,
                { $set: { isSubmit: true } }
            );
        }

        // ---------- RESPONSE ----------
        return res.status(200).json({
            success: true,
            message: "Customer and application data updated successfully",
            data: {
                customerId: updatedCustomer._id,
                fullName: updatedCustomer.fullName,
                mobile: updatedCustomer.mobile,
                email: updatedCustomer.email,
                applicationNumber: application?.applicationNumber
            }
        });

    } catch (error) {
        console.error(error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};





export const getLoanApplicationDetails = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        const { applicationId } = req.params;

        if (!applicationId) {
            return res.status(400).json({
                success: false,
                message: "Application ID is required",
            });
        }

        // Build optimized filter - avoid $or when possible for better index usage
        const isValidObjectId = mongoose.Types.ObjectId.isValid(applicationId);
        let filters = { isDeleted: { $ne: true } };

        if (role === "CUSTOMER") {
            filters.customerId = userId;
        }

        // Try direct _id lookup first (faster with index), fallback to applicationNumber
        if (isValidObjectId) {
            filters._id = new mongoose.Types.ObjectId(applicationId);
        } else {
            filters.applicationNumber = applicationId;
        }

        // Customer fields projection
        const customerSelectField = "fullName gender email mobile dateOfBirth employmentType companyName designation monthlyIncome currentAddress permanentAddress workExperienceYears panCard isPanVerify aadhaarNumber isAadhaarVerify panResponse aadhaarResponse";
        const userBasicFields = "fullName email mobile";

        // Exclude heavy fields from response based on role
        const excludeFields = { breHistory: 0, manullyExtractedBankStatement: 0, externalApiResponse: 0, finfactor: 0 };

        if (role === "CUSTOMER") {
            // Customer ke liye pura verificationChecklist exclude
            excludeFields.verificationChecklist = 0;
            excludeFields.statusHistory = 0;
            excludeFields.internalNotes = 0;
        } else {
            // Non-customer ke liye sirf bureauResponse exclude
            excludeFields["verificationChecklist.creditBureauCheck.bureauResponse"] = 0;
        }

        // Conditional populate - DocumentDB mein kam lookups = better performance
        const populateFields = [
            { path: "customerId", select: customerSelectField },
            { path: "documents.documentId", select: "s3Key status uploadedAt" },
        ];

        // Non-customer roles ke liye additional populates
        if (role !== "CUSTOMER") {
            populateFields.push(
                { path: "assignedTo", select: userBasicFields },
                { path: "assignedBy", select: userBasicFields },
                { path: "lastModifiedBy", select: userBasicFields },
                { path: "internalNotes.addedBy", select: userBasicFields },
                { path: "statusHistory", select: "-__v" },
                { path: "paymentDetails", select: "amount transactionId status paymentMode paymentNumber paymentDate createdAt receiptNumber" }
            );
        } else {
            // Customer ke liye sirf payment details
            populateFields.push({
                path: "paymentDetails",
                select: "amount transactionId status paymentMode paymentNumber paymentDate createdAt receiptNumber"
            });
        }

        // First try with _id, if not found and was ObjectId, try applicationNumber
        let application = await ApplicationModel.findOne(filters)
            .select(excludeFields)
            .populate(populateFields)
            .lean({ virtuals: false });

        // Fallback: if ObjectId was valid but not found, try as applicationNumber
        if (!application && isValidObjectId) {
            delete filters._id;
            filters.applicationNumber = applicationId;
            application = await ApplicationModel.findOne(filters)
                .select(excludeFields)
                .populate(populateFields)
                .lean({ virtuals: false });
        }

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }

        // Format totalInterest
        if (application.totalInterest != null) {
            application.totalInterest = Number(application.totalInterest.toFixed(3));
        }

        // Generate S3 URLs in parallel - filter valid docs first for efficiency
        const docsWithS3Key = application.documents?.filter(
            (doc) => doc?.documentId?.s3Key
        ) || [];

        if (docsWithS3Key.length > 0) {
            const urlPromises = docsWithS3Key.map((doc) =>
                getAuthenticatedUrl(doc.documentId.s3Key)
            );
            const urls = await Promise.all(urlPromises);

            docsWithS3Key.forEach((doc, index) => {
                doc.documentId.s3URL = urls[index];
            });
        }

        return res.status(200).json({
            success: true,
            message: "Application details fetched successfully",
            data: application,
        });
    } catch (error) {
        console.error("Error fetching application details:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
        });
    }
};

export const applicationByCustomerToken = async (req, res) => {
    try {
        const { _id: customerId } = req.user;

        if (!customerId) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized customer",
            });
        }

        // 1️⃣ Fetch active (running) applications
        const activeApplications = await ApplicationModel.find(
            {
                customerId,
                status: { $nin: ["CLOSED", "REJECTED"] },
                isDeleted: false,
            }
        )
            .select("-verificationChecklist.creditBureauCheck -externalApiResponse")
            .sort({ createdAt: -1 })
            .lean();

        if (activeApplications.length > 0) {
            return res.status(200).json({
                success: true,
                message: "Running applications fetched successfully",
                data: activeApplications,
            });
        }

        // 2️⃣ If no active apps, fetch latest rejected
        const latestRejectedApplication = await ApplicationModel.findOne(
            {
                customerId,
                status: "REJECTED",
                isDeleted: false,
            }
        )
            .select("-verificationChecklist.creditBureauCheck -externalApiResponse")
            .sort({ createdAt: -1 })
            .lean();

        return res.status(200).json({
            success: true,
            message: "Latest rejected application fetched successfully",
            data: latestRejectedApplication ? [latestRejectedApplication] : [],
        });

    } catch (error) {
        console.error("Error fetching applications:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
        });
    }
};



// old
// export const panVerification = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user
//         let { panNumber, customerId } = req.body;

//         const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

//         if (!panNumber || !panRegex.test(panNumber.toUpperCase())) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Invalid PAN number format. It should be like ABCDE1234F"
//             });
//         }
//         const isBlocked = await checkBlacklistSignals({ pan: panNumber });
//         if (isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 code: "APPLICATION_RESTRICTED",
//                 message: "We’re unable to proceed with your application at this time.",
//             });

//         }

//         if (role === "CUSTOMER") customerId = userId;

//         let checkUser = await CustomerModel.findOne({
//             _id: { $ne: customerId },
//             panCard: panNumber
//         });

//         if (checkUser) {
//             return res.status(400).json({
//                 success: false,
//                 message: "PAN card already exists",
//             });
//         }

//         const foundCustomer = await CustomerModel.findById(customerId);

//         if (!foundCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found.",
//             });
//         }

//         // const responseData = await globalPANVerification(panNumber);
//         // const { success, message, data } = responseData;

//         const success = true;
//         const message = "PAN verification successful";
//         const data = {
//             provider: "SUREPASS",
//             panNumber: "JIVPD3569R",
//             fullName: "DEVANKAR",
//             dateOfBirth: "2005-11-11",
//             mobile: "9319558980",
//             aadhaar: "XXXXXXXX1921",
//             address: {},
//             gender: "M",
//             url: "",
//             response: {}
//         };
//         /** PAN verification failed */
//         if (!success) {
//             return res.status(400).json({
//                 success: false,
//                 message: message || "PAN verification failed."
//             });
//         }

//         //check list dob, fullname, mobile
//         let isPanVerify = false;
//         if (success) isPanVerify = true;

//         const gender =
//             data?.gender?.toUpperCase() === "M"
//                 ? "MALE"
//                 : data?.gender?.toUpperCase() === "F"
//                     ? "FEMALE"
//                     : "OTHER";

//         console.log("kyc pan gender check", data?.gender, gender)


//         await CustomerModel.findOneAndUpdate(
//             { _id: customerId },
//             {
//                 $set: {
//                     panCard: panNumber,
//                     fullName: data?.fullName ? data?.fullName : "",
//                     dateOfBirth: data?.dateOfBirth,
//                     isPanVerify,
//                     panResponse: data?.response,
//                     currentAddress: data?.address,
//                     aadhaarNumber: data?.aadhaar,
//                     gender,
//                 },
//             },
//             { new: true }
//         );

//         if (!success) {
//             return res.status(400).json({ success, message });
//         }
//         return res.status(200).json({ success, message, });
//     } catch (error) {
//         console.log(error)
//         console.error("Verification error:", error.response?.data || error.message);
//         return res.status(500).json({
//             success: false,
//             message: "pan verification failed.",
//             error: error.response?.data || error.message,
//         });
//     }
// }

// export const panVerification = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user
//         let { panNumber, customerId } = req.body;

//         const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

//         if (!panNumber || !panRegex.test(panNumber.toUpperCase())) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Invalid PAN number format. It should be like ABCDE1234F"
//             });
//         }
//         const isBlocked = await checkBlacklistSignals({ pan: panNumber });
//         if (isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 code: "APPLICATION_RESTRICTED",
//                 message: "We’re unable to proceed with your application at this time.",
//             });

//         }

//         if (role === "CUSTOMER") customerId = userId;
//         const checkUser = await CustomerModel.findOne({
//             panCard: panNumber,
//             _id: { $ne: customerId },
//         });

//         if (checkUser) {
//             return res.status(400).json({
//                 success: false,
//                 message: "PAN card already exists",
//             });
//         }


//         const foundCustomer = await CustomerModel.findById(customerId);

//         if (!foundCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found.",
//             });
//         }

//         if (!foundCustomer?.isAadhaarVerify) {
//             return res.status(400).json({
//                 success: false,
//                 message: "AadhaarVerify is required before PAN verification.",
//             });
//         }


//         const token = process.env.SUREPASS_ACCESS_TOKEN;
//         const baseUrl = process.env.SUREPASS_URL;

//         if (!token || !baseUrl) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Token or BaseUrl missing",
//             });
//         }

//         const url = `${baseUrl}/pan/pan`;

//         const apiResponse = await callWithRetry(() =>
//             surepassAxios.post(
//                 url,
//                 { id_number: panNumber },
//                 {
//                     headers: {
//                         Authorization: `Bearer ${token}`,
//                     },
//                 }
//             )
//         );
//         const responseData = apiResponse?.data;
//         if (!responseData?.success || responseData?.status_code !== 200) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Something went wrong during pan verification.",
//             });
//         }
//         const { success, message, data } = responseData;



//         /** PAN verification failed */
//         if (!success) {
//             return res.status(400).json({
//                 success: false,
//                 message: message || "PAN verification failed."
//             });
//         }

//         if (
//             foundCustomer?.fullName &&
//             data?.full_name &&
//             foundCustomer.fullName.trim().toLowerCase() !==
//             data?.full_name.trim().toLowerCase()
//         ) {
//             mismatchFields.push("Full Name");
//         }

//         //check list dob, fullname, mobile
//         let isPanVerify = false;
//         if (success) isPanVerify = true;
//         let kycDetails = {};

//         if (foundCustomer?.isAadhaarVerify) {
//             kycDetails = {
//                 kycStatus: "SUCCESS",
//                 kycCompletedAt: new Date(),
//                 kycVerifiedBy: customerId,
//             };
//         }

//         await CustomerModel.findOneAndUpdate(
//             { _id: customerId },
//             {
//                 $set: {
//                     panCard: panNumber,
//                     fullName: data?.full_name ? data?.full_name : "",
//                     // dateOfBirth: data?.dateOfBirth,
//                     isPanVerify,
//                     panResponse: responseData,
//                     // currentAddress: data?.address,
//                     // aadhaarNumber: data?.aadhaar,
//                     // gender,
//                     ...(Object.keys(kycDetails).length > 0 ? kycDetails : {}),
//                 },
//             },
//             { new: true }
//         )

//         if (!success) {
//             return res.status(400).json({ success, message });
//         }
//         return res.status(200).json({ success, message: "PAN verification successful" });
//     } catch (error) {
//         console.log(error)
//         console.error("Verification error:", error.response?.data || error.message);
//         return res.status(500).json({
//             success: false,
//             message: "pan verification failed.",
//             error: error.response?.data || error.message,
//         });
//     }
// }


export const panVerification = async (req, res) => {
    try {
        const { role, _id: userId } = req.user
        let { panNumber, fullName, dateOfBirth, customerId } = req.body;

        const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

        if (!panNumber || !panRegex.test(panNumber.toUpperCase())) {
            return res.status(400).json({
                success: false,
                message: "Invalid PAN number format. It should be like ABCDE1234F"
            });
        }
        const isBlocked = await checkBlacklistSignals({ pan: panNumber });
        if (isBlocked) {
            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: {
                    remark: "PAN verification blocked due to internal risk policy."
                }
            });

            return res.status(403).json({
                success: false,
                code: "APPLICATION_RESTRICTED",
                message: "We're unable to proceed with your application at this time.",
            });

        }

        if (role === "CUSTOMER") customerId = userId;


        let checkUser = await CustomerModel.findOne({
            _id: { $ne: customerId },
            panCard: panNumber
        });

        if (checkUser) {
            return res.status(400).json({
                success: false,
                message: "PAN card already exists",
            });
        }

        const foundCustomer = await CustomerModel.findById(customerId);

        if (!foundCustomer) {
            return res.status(400).json({
                success: false,
                message: "Customer not found.",
            });
        }


        // let creditScoreData = await creditScore({ pan: panNumber, mobile: foundCustomer?.mobile, name: foundCustomer?.fullName || "abc", gender: foundCustomer?.gender || "abc", customerId });

        // if (!creditScoreData.eligibility) {
        //     // Proceed with the application
        //     return res.status(200).json({
        //         success: true,
        //         message: "We regret to inform you that your application cannot be processed due to a low credit score."
        //     });
        // }

        let kycDetails = {};
        let isBasicDetailsFilled = false;
        let isKycDetailsFilled = false;
        if (foundCustomer?.isAadhaarVerify) {
            kycDetails = {
                kycStatus: "SUCCESS",
                kycCompletedAt: new Date(),
                kycVerifiedBy: customerId
            };
            isBasicDetailsFilled = true
            isKycDetailsFilled = true
        };

        let name = foundCustomer?.fullName || fullName;
        let dob = foundCustomer?.dateOfBirth || dateOfBirth;

        const responseData = await globalPANVerification(panNumber, name, dob);
        const { success, message, data } = responseData;

        /** PAN verification failed */
        if (!success) {

            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: {
                    panCard: panNumber,
                    panResponse: data?.response,
                    remark: `PAN verification failed: ${message || "Invalid PAN details"}`
                }
            });

            return res.status(400).json({
                success: false,
                message: message || "PAN verification failed."
            });
        }

        /** PAN verified but user data mismatch */
        const mismatchFields = [];


        const isDobMatched =
            typeof data?.dobMatch === "boolean"
                ? data.dobMatch
                : (
                    foundCustomer?.dateOfBirth &&
                    data?.dateOfBirth &&
                    new Date(foundCustomer.dateOfBirth).toISOString().split("T")[0] ===
                    new Date(data.dateOfBirth).toISOString().split("T")[0]
                );

        if (isDobMatched === false) {
            mismatchFields.push("Date of Birth");
        }

        const normalizeName = (name = "") =>
            name
                .toLowerCase()
                .replace(/\b(mr|mrs|ms|miss)\b/g, "")
                .replace(/\b(s\/o|d\/o|w\/o|c\/o)\b.*$/g, "")
                .replace(/[\s.]/g, "")
                .trim();

        const isNameMatched =
            typeof data?.fullNameMatch === "boolean"
                ? data.fullNameMatch
                : (
                    foundCustomer?.fullName &&
                    data?.fullName &&
                    normalizeName(foundCustomer.fullName) ===
                    normalizeName(data.fullName)
                );

        if (isNameMatched === false) {
            mismatchFields.push("Full Name");
        }

        if (mismatchFields.length > 0) {

            const userNameValue = foundCustomer?.fullName || fullName || "N/A";

            const userDobValue = foundCustomer?.dateOfBirth
                ? new Date(foundCustomer.dateOfBirth).toISOString().split("T")[0]
                : dateOfBirth || "N/A";

            const providerNameValue =
                data?.fullName ||
                data?.full_name ||
                null;

            const providerDobValue =
                data?.dateOfBirth ||
                data?.dob ||
                null;

            const providerNameMatch =
                typeof data?.fullNameMatch === "boolean"
                    ? data.fullNameMatch
                    : typeof data?.name_as_per_pan_match === "boolean"
                        ? data.name_as_per_pan_match
                        : null;

            const providerDobMatch =
                typeof data?.dobMatch === "boolean"
                    ? data.dobMatch
                    : typeof data?.date_of_birth_match === "boolean"
                        ? data.date_of_birth_match
                        : typeof data?.dob_check === "boolean"
                            ? data.dob_check
                            : null;

            let remarkMessage = "PAN verification failed: ";

            if (mismatchFields.includes("Full Name")) {
                if (providerNameValue) {
                    remarkMessage += `Name as per PAN provider is "${providerNameValue}", while customer entered "${userNameValue}". `;
                } else {
                    remarkMessage += `Name entered "${userNameValue}" (match result: ${providerNameMatch}). `;
                }
            }

            if (mismatchFields.includes("Date of Birth")) {
                if (providerDobValue) {
                    remarkMessage += `DOB as per PAN provider is "${providerDobValue}", while customer entered "${userDobValue}".`;
                } else {
                    remarkMessage += `DOB entered "${userDobValue}" (match result: ${providerDobMatch}).`;
                }
            }

            await CustomerModel.findOneAndUpdate(
                { _id: customerId },
                {
                    $set: {
                        panCard: panNumber,
                        panResponse: data?.response,
                        remark: remarkMessage.trim()
                    },
                },
                { new: true }
            );

            return res.status(400).json({
                success: false,
                message: `PAN verification failed due to mismatch in the following details: ${mismatchFields.join(", ")}.`
            });
        }

        //check list dob, fullname, mobile
        let isPanVerify = false;
        if (success) isPanVerify = true;

        const gender =
            data?.gender?.toUpperCase() === "M"
                ? "MALE"
                : data?.gender?.toUpperCase() === "F"
                    ? "FEMALE"
                    : "OTHER";

        console.log("kyc pan gender check", data?.gender, gender)


        await CustomerModel.findOneAndUpdate(
            { _id: customerId },
            {
                $set: {
                    panCard: panNumber,
                    isPanVerify,
                    panResponse: data?.response,
                    currentAddress: data?.address,
                    // aadhaarNumber: data?.aadhaar,
                    gender,
                    isKycDetailsFilled,
                    isBasicDetailsFilled,
                    remark: "",
                    ...kycDetails
                },
            },
            { new: true }
        );

        if (success) {
            await ApplicationModel.updateMany(
                {
                    customerId,
                    "verificationChecklist.identityVerification.panVerified": false
                },
                {
                    $set: {
                        "verificationChecklist.identityVerification.panVerified": true
                    }
                }
            );
        }
        if (!success) {
            return res.status(400).json({ success, message });
        }
        return res.status(200).json({ success, message });
    } catch (error) {
        console.log(error)
        console.error("Verification error:", error.response?.data || error.message);

        await CustomerModel.findByIdAndUpdate(req.user._id, {
            $set: {
                remark: `PAN verification system error: ${error.message}`
            }
        });

        return res.status(500).json({
            success: false,
            message: "pan verification failed.",
            error: error.response?.data || error.message,
        });
    }
}

export const breEligibilityCheck = async (req, res) => {
    let application;

    try {
        const { _id: customerId } = req.user;

        /* ================= CUSTOMER ================= */
        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        }

        const {
            employmentType, fullName, dateOfBirth, monthlyIncome,
            gender, panCard, mobile, currentAddress, email,
        } = customer;

        /* ================= APPLICATION ================= */
        application = await ApplicationModel
            .findOne({ customerId, status: { $ne: "DISBURSED" } })
            .sort({ createdAt: -1 });

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }


        /* ================= DEFAULT VALUES ================= */
        let breData = {};
        let decision = "Reject";
        let breStatus = "REJECTED";
        let customerReason = "Your application does not meet our eligibility criteria";
        let loanAmount = null;
        let isFreshBRECall = false;

        /* ================= REUSE OLD BRE ================= */
        if (
            application?.breHistory?.brePulled &&
            application?.externalApiResponse?.breResponse
        ) {
            breData = application.externalApiResponse.breResponse.response || {};
        } else {
            isFreshBRECall = true;

            const genderKey =
                gender?.toUpperCase() === "MALE"
                    ? "M"
                    : gender?.toUpperCase() === "FEMALE"
                        ? "F"
                        : "OTHER";

            const onlyDate = dateOfBirth
                ? new Date(dateOfBirth).toISOString().split("T")[0]
                : null;

            if (!onlyDate || !panCard || !monthlyIncome) {
                return res.status(400).json({
                    success: false,
                    message: "Incomplete customer profile for BRE",
                });
            }

            const payload = {
                user_id: `user_${customer._id.toString()}`,
                reference_id: `ref_${application._id.toString()}`,
                input_data: {
                    lead_id: `lead_${Date.now()}`,
                    pan_number: panCard,
                    pan_name: fullName,
                    name_aadhar: fullName,
                    address_aadhar: currentAddress?.fullAddress || "",
                    state_aadhar: currentAddress?.state || "",
                    city_aadhar: currentAddress?.city || "",
                    pincode_aadhar: currentAddress?.pincode || "",
                    phone: mobile,
                    dob: onlyDate,
                    gender: genderKey,
                    declared_income: monthlyIncome,
                    profession: employmentType,
                    salary_source: "PRIVATE",
                    loan_purpose: "PERSONAL_EXPENSES",
                    income_type: "MONTHLY",
                },
            };

            try {
                const breResponse = await axios.post(
                    process.env.BRE_URL,
                    payload,
                    {
                        headers: {
                            "x-client-id": process.env.BRE_CLIENT_ID,
                            "x-auth-token": process.env.BRE_AUTH_TOKEN,
                            "Content-Type": "application/json",
                        },
                        timeout: 30000,
                    }
                );

                breData = breResponse.data;
            } catch (err) {
                application.breHistory = application.breHistory || {};
                application.breHistory.error = {
                    message: err?.message,
                    response: err?.response?.data || null,
                    at: new Date(),
                };
                await application.save();

                return res.status(502).json({
                    success: false,
                    message: "BRE service unavailable. Please try again later",
                });
            }
        }

        /* ================= SCORES ================= */
        const cibilScore =
            breData?.output_data?.features?.output_features?.bureau?.bureau_score || 0;

        const riskScore =
            breData?.output_data?.features?.output_features?.bureau?.cbs_risk_grade || 0;

        /* ================= DECISION ================= */
        const finalDecision =
            breData?.output_data?.rules_output?.final_decision || {};
        const decisionForCost =
            breData?.output_data?.rules_output?.final_decision?.Decision;

        if (decisionForCost) {
            const isSuccess = decisionForCost === "Approve";
            await logApiUsage({
                provider: "CREDIT_BUREAU",
                serviceName: "CREDIT_BUREAU",
                endpoint: process.env.BRE_URL,
                success: isSuccess,
                statusCode: isSuccess ? 200 : 433,
            });
        }

        decision = finalDecision?.Decision || "Reject";

        if (decision === "Approve") breStatus = "APPROVED";
        if (decision === "Reject") breStatus = "REJECTED";
        if (decision === "Proceed to Bank") breStatus = "PROCEED TO BANK";

        // if (application?.breHistory?.bsaStatus === "INITIATED") {
        //     decision = "Proceed to Bank";
        //     breStatus = "PROCEED TO BANK";
        // }

        // console.log("application?.breHistory?.bsaStatus", application?.breHistory?.bsaStatus, { breStatus, decision })
        const decisionReason = finalDecision?.DecisionReason || "default_reject";
        loanAmount = Number(finalDecision?.LoanAmount) || null;

        const reasonMap = {
            bureau_risk_grade_gt_5: "Your credit profile does not meet eligibility criteria",
            bureau_score_lt_600_reject: "Your credit score is too low",
            lower_income_threshold: "Your income is below eligibility limit",
            blacklisted_state: "Service not available in your state",
            default_reject: "Your application does not meet eligibility criteria",
        };

        customerReason = reasonMap[decisionReason] || reasonMap.default_reject;

        /* ================= LOAN CALC ================= */
        let loanCalcData = null;
        const approvedAmount =
            application?.approvedLoanAmount > 0
                ? application.approvedLoanAmount
                : loanAmount;

        if (decision === "Approve" && Number(loanAmount) > 0) {

            const loanCalc = calculateLoanDetails({
                loanAmount: approvedAmount,
                tenure: application?.tenure,
                tenureUnit: application?.tenureUnit,
            });

            if (!loanCalc?.success || !loanCalc?.data) {
                return res.status(400).json({
                    success: false,
                    message: "Loan calculation failed",
                });
            }

            loanCalcData = loanCalc.data;

            Object.assign(application, {
                breApprovedLoanAmount: loanAmount,
                approvedLoanAmount: loanCalcData.loanAmount,
                interestRate: loanCalcData.interestRate,
                status: breStatus,
                tenure: loanCalcData.tenure,
                tenureUnit: loanCalcData.tenureUnit,
                processingFee: loanCalcData.processingFee,
                gstOnProcessingFee: loanCalcData.gstOnProcessingFee,
                emiAmount: loanCalcData.emiAmount,
                totalInterest: loanCalcData.totalInterest,
                totalRepayment: loanCalcData.totalRepayment,
                netDisbursalAmount: loanCalcData.netDisbursalAmount,
                dueDate: loanCalcData.dueDate,
                processingPercent: loanCalcData.processingPercent,
                gstOnProcessingPercent: loanCalcData.gstOnProcessingPercent,
            });

            application.verificationChecklist.identityVerification.brePulled = true;
        }

        /* ================= SAVE BRE HISTORY ================= */
        if (isFreshBRECall) {
            application.breHistory = {
                brePulled: true,
                breStatus,
                brePulledAt: new Date(),
            };

            application.externalApiResponse = application.externalApiResponse || {};
            application.externalApiResponse.breResponse = {
                response: breData,
                at: new Date(),
            };

            application.markModified("externalApiResponse");
            await application.save();

            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: {
                    cibilScore,
                    cibilLastPulledAt: new Date(),
                },
                $push: {
                    cibilHistory: {
                        score: cibilScore,
                        pulledAt: new Date(),
                        reportId: breData?.request_id || null,
                        source: "CredBeauro",
                    },
                },
            });
        };

        await application.save();


        /* ================= FINAL UPDATE ================= */
        await ApplicationModel.findOneAndUpdate(
            { customerId, status: { $ne: "DISBURSED" } },
            {
                $set: {
                    status: breStatus,
                    cibilScore,
                    riskScore,
                    "verificationChecklist.creditBureauCheck": {
                        status: "Completed",
                        bureauPulled: true,
                        bureauSource: "CredBeauro",
                        bureauScore: cibilScore,
                        riskScore,
                        bureauReportId: breData?.request_id || null,
                        bureauResponse: breData,
                        requestedAt: new Date(),
                        respondedAt: new Date(),
                        requestedBy: customerId,
                    },
                },
            },
            { sort: { createdAt: -1 }, new: true }
        );

        if (decision === "Reject") {
            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: {
                        "verificationChecklist.identityVerification.brePulled": true,
                        isSubmit: true, status: breStatus, isDeleted: false
                    }
                }
            );
            await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        breRejectPullAfter: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
                    }
                }
            );
            // await sendWhatsApp(mobile, "BRE_FAILED", { NAME: fullName });
        }

        if (decision && isFreshBRECall) {
            const emailResponse = await sendEmail(
                loanApplicationBRECheck(
                    email,
                    fullName,
                    application.applicationNumber,
                    application.breApprovedLoanAmount,
                    decision
                )
            );
            if (emailResponse && emailResponse.success === true && customer?._id) {
                await logEmail({
                    recipientEmail: email,
                    recipientName: fullName || "",
                    emailType: "LOAN_APPLICATION_BRE_CHECK",
                    subject: "Your Loan Application Is Under Credit Review",
                    content: "",
                    relatedCustomerId: customer?._id,
                    status: "SENT",
                });
            }

        }

        // Auto-trigger disbursement after BRE approval (non-blocking)
        if (breStatus === "APPROVED") {
            setImmediate(async () => {
                try {
                    const result = await initiateAutoDisbursement(application._id, "BRE_AUTO");
                    console.log(`[AUTO-DISBURSE] ${result.success ? "Success" : "Failed"}: ${result.message}`);
                } catch (err) {
                    console.error(`[AUTO-DISBURSE] Error for application ${application._id}:`, err.message);
                }
            });
        }

        /* ================= RESPONSE ================= */
        return res.status(200).json({
            success: true,
            message: "BRE checked successfully",
            data: {
                applicationNumber: application.applicationNumber,
                applicationId: application._id,
                status: decision,
                reason: customerReason,
                ...(decision === "Approve" ? loanCalcData : {}),
            },
        });
    } catch (error) {
        if (application) {
            application.externalApiResponseErr =
                application.externalApiResponseErr || {};

            application.externalApiResponseErr[`bre_${Date.now()}`] = {
                api: "BRE",
                message: "Unexpected error during BRE eligibility check",
                error: error?.message || null,
                at: new Date(),
            };

            application.markModified("externalApiResponseErr");
            await application.save();
        }
        console.log("BRE:", error.message)

        return res.status(500).json({
            success: false,
            message: "Something went wrong. Please try again later",
        });
    }
};

// export const aadhaarVerification = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user
//         let { aadhaarNumber, customerId } = req.body;

//         if (!aadhaarNumber) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Aadhaar number is required",
//             });
//         };


//         const aadhaarRegex = /^\d{12}$/;
//         if (!aadhaarRegex.test(aadhaarNumber)) {
//             return res.status(400).json({ success: false, message: "Invalid Aadhaar number format" })
//         }

//         if (role === "CUSTOMER") customerId = userId;

//         let checkUser = await CustomerModel.findOne({
//             _id: { $ne: customerId },
//             aadhaarNumber: aadhaarNumber
//         });

//         if (checkUser) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Aadhaar number already exists",
//             });
//         };



//         const foundCustomer = await CustomerModel.findById(customerId).select("aadhaarReferenceId isPanVerify")
//         if (!foundCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found.",
//             });
//         }

//         console.log("foundCustomer?.isPanVerify", foundCustomer?.isPanVerify)
//         if (!foundCustomer?.isPanVerify) {
//             return res.status(400).json({
//                 success: false,
//                 message: "PAN verification is required before Aadhaar verification.",
//             });
//         }


//         const { success, message, data } = await globalAadhaarVerification({ aadhaarNumber, customerId, type: "v2" });

//         if (!success) {
//             return res.status(400).json({ success, message, data });
//         }

//         let kycDetails = {};
//         if (foundCustomer?.isPanVerify) {
//             kycDetails = {
//                 kycStatus: "SUCCESS",
//                 kycCompletedAt: new Date(),
//                 kycVerifiedBy: customerId
//             };
//         }

//         await CustomerModel.findByIdAndUpdate(
//             { _id: customerId },
//             {
//                 $set: {
//                     aadhaarNumber: aadhaarNumber,
//                     digilocker_client_id: data?.client_id,
//                     aadhaarReferenceId: data?.reference_id,
//                     ...kycDetails
//                 }
//             },
//             { new: true }
//         );

//         const responseData = {
//             redirect: !!data?.url,
//             aadhaarNumber: data?.aadhaarNumber,
//             url: data?.url
//         };

//         //Send OTP status response
//         return res.status(200).json({
//             success,
//             message,
//             data: responseData,
//         });
//     } catch (error) {
//         console.error("Verification error:", error.response?.data || error.message);
//         return res.status(500).json({
//             success: false,
//             message: "Aadhaar verification failed.",
//             error: error.response?.data || error.message,
//         });
//     }
// }
// export const aadhaarStatusCheckDigilocker = async (req, res) => {
//     try {
//         const { _id: customerId } = req.user;

//         const blacklistedStates = [
//             "andaman & nicobar islands",
//             "andaman and nicobar islands",
//             "arunachal pradesh",
//             "assam",
//             "jammu & kashmir",
//             "jammu and kashmir",
//             "ladakh",
//             "lakshadweep",
//             "manipur",
//             "meghalaya",
//             "mizoram",
//             "nagaland",
//             "sikkim",
//             "tripura",
//             "daman & diu"
//         ];

//         if (!customerId) {
//             return res.status(401).json({
//                 success: false,
//                 message: "Unauthorized user",
//             });
//         }

//         const customer = await CustomerModel.findById(customerId);

//         if (!customer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found",
//             });
//         }

//         if (customer.isAadhaarVerify) {
//             return res.status(404).json({
//                 success: true,
//                 message: "Customer aadhar already verify.",
//             });
//         }

//         const CLIENT_ID = customer.digilocker_client_id;

//         if (!CLIENT_ID) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Digilocker client id not found",
//             });
//         }

//         const url = `${process.env.SUREPASS_URL}/digilocker/download-aadhaar/${CLIENT_ID}`;
//         const token = process.env.SUREPASS_ACCESS_TOKEN;

//         const headers = {
//             "Content-Type": "application/json",
//             Authorization: `Bearer ${token}`,
//         };

//         let apiResponse;
//         try {
//             apiResponse = await callWithRetry(() =>
//                 surepassAxios.get(url, { headers })
//             );
//         } catch (error) {
//             return res.status(400).json({
//                 success: false,
//                 message:
//                     error?.response?.data?.message || "Internal server error",
//             });
//         }

//         const responseData = apiResponse?.data;

//         console.log("Digilocker Aadhaar Status Response:", responseData);

//         if (!responseData?.success) {
//             return res.status(400).json({
//                 success: false,
//                 message:
//                     responseData?.message || "Aadhaar verification failed",
//             });
//         }

//         const mismatchFields = [];
//         const aadharData = responseData?.data?.aadhaar_xml_data;
//         const digilockerData = responseData?.data;
//         const digilockerMeta = responseData?.data?.digilocker_metadata;
//         const address = aadharData?.address;
//         const masked_aadhaar = aadharData?.masked_aadhaar;
//         const fullAddress = aadharData?.full_address;
//         const pincode = aadharData?.zip;
//         const aadhaarImage = `data:image/jpeg;base64,${aadharData?.profile_image}`;
//         address.fullAddress = fullAddress;



//         const currentAddress = {
//             city: address?.dist || "",
//             state: address?.state || "",
//             landmark: address?.loc || "",
//             fullAddress: fullAddress || "",
//             pincode,
//         };







//         const normalize = str =>
//             str.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
//         const state = currentAddress.state;
//         if (blacklistedStates.some(s => normalize(s) === normalize(state))) {
//             mismatchFields.push("Blacklisted State");
//         }




//         if (
//             customer?.dateOfBirth &&
//             digilockerMeta?.dob &&
//             new Date(customer.dateOfBirth).toISOString().split("T")[0] !==
//             new Date(digilockerMeta.dob).toISOString().split("T")[0]
//         ) {
//             mismatchFields.push("Date of Birth");
//         }

//         if (
//             customer?.fullName &&
//             digilockerMeta?.name &&
//             customer.fullName.trim().toLowerCase() !==
//             digilockerMeta.name.trim().toLowerCase()
//         ) {
//             mismatchFields.push("Full Name");
//         }

//         if (
//             customer?.mobile &&
//             digilockerMeta?.mobile_number &&
//             customer.mobile !== digilockerMeta.mobile_number
//         ) {
//             mismatchFields.push("Mobile Number");
//         }

//         const maskedAadhaarLast4 = masked_aadhaar?.slice(-4);
//         const customerAadhaarLast4 = customer?.aadhaarNumber?.slice(-4);

//         if (!maskedAadhaarLast4 || !customerAadhaarLast4) {
//             mismatchFields.push("Aadhaar Number missing or invalid");
//         } else if (maskedAadhaarLast4 !== customerAadhaarLast4) {
//             mismatchFields.push("Aadhaar Number mismatched");
//         }

//         if (mismatchFields.length > 0) {

//             await CustomerModel.findByIdAndUpdate(
//                 customerId,
//                 {
//                     $set: {
//                         aadhaarResponse: digilockerData,
//                     },
//                 },
//                 { new: true, runValidators: true }
//             );

//             return res.status(400).json({
//                 success: false,
//                 message: `AADHAAR verification failed due to mismatch in the following details: ${mismatchFields.join(
//                     ", "
//                 )}.`,
//             });
//         }

//         const gender =
//             digilockerMeta?.gender?.toUpperCase() === "M"
//                 ? "MALE"
//                 : digilockerMeta?.gender?.toUpperCase() === "F"
//                     ? "FEMALE"
//                     : "OTHER";

//         const dateOfBirth = digilockerMeta?.dob

//         let kycDetails = {};

//         if (customer?.isPanVerify) {
//             kycDetails = {
//                 kycStatus: "SUCCESS",
//                 kycCompletedAt: new Date(),
//                 kycVerifiedBy: customerId,
//             };
//         }

//         if (digilockerData?.digilocker_metadata) {
//             await CustomerModel.findByIdAndUpdate(
//                 customerId,
//                 {
//                     $set: {
//                         isAadhaarVerify: true,
//                         aadhaarResponse: digilockerData,
//                         currentAddress,
//                         aadhaarImage,
//                         dateOfBirth,
//                         gender: gender ?? null,
//                         ...(Object.keys(kycDetails).length > 0 ? kycDetails : {}),
//                     },
//                 },
//                 { new: true, runValidators: true }
//             );

//             await ApplicationModel.updateMany(
//                 {
//                     customerId,
//                     "verificationChecklist.identityVerification.aadhaarVerified": false,
//                 },
//                 {
//                     $set: {
//                         "verificationChecklist.identityVerification.aadhaarVerified": true,
//                     },
//                 }
//             );

//             return res.status(200).json({
//                 success: true,
//                 message: "Aadhaar verified successfully",
//                 data: {
//                     isAadhaarVerify: true,
//                     responseData,
//                 },
//             });
//         }

//         return res.status(200).json({
//             success: false,
//             message: "Aadhaar verification not completed yet",
//         });

//     } catch (error) {
//         console.error(
//             "Digilocker Aadhaar Status Error:",
//             error?.response?.data?.message || error.message
//         );

//         return res.status(500).json({
//             success: false,
//             message:
//                 error?.response?.data?.message || "Internal server error",
//         });
//     }
// };

// export const verifyAadhaarOtp = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user
//         let { otp, customerId } = req.body;

//         const blacklistedStates = [
//             "andaman & nicobar islands",
//             "andaman and nicobar islands",
//             "arunachal pradesh",
//             "assam",
//             "jammu & kashmir",
//             "jammu and kashmir",
//             "ladakh",
//             "lakshadweep",
//             "manipur",
//             "meghalaya",
//             "mizoram",
//             "nagaland",
//             "sikkim",
//             "tripura",
//             "daman & diu"
//         ];


//         if (!otp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "otp and reference_id is required.",
//             });
//         }
//         if (role === "CUSTOMER") {
//             customerId = userId
//         }

//         const foundCustomer = await CustomerModel.findById({ _id: customerId })
//         if (!foundCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found.",
//             });
//         }
//         let AUTH_TOKEN = await sandboxAuthToken()
//         if (!AUTH_TOKEN) {
//             return res.status(500).json({
//                 success: false,
//                 message: "Failed to retrieve access token",
//             });
//         }

//         //Aadhaar Verification
//         const verifyUrl = `${process.env.SANDBOX_URL}/kyc/aadhaar/okyc/otp/verify`;

//         console.log("foundCustomer.aadhaarReferenceId", foundCustomer.aadhaarReferenceId);
//         console.log("otp", otp);
//         // console.log("AUTH_TOKEN", AUTH_TOKEN);

//         const verifyBody = {
//             "@entity": "in.co.sandbox.kyc.aadhaar.okyc.request",
//             reference_id: foundCustomer.aadhaarReferenceId,
//             otp: otp,
//         };


//         const verifyHeaders = {
//             authorization: `${AUTH_TOKEN}`,
//             "x-api-key": process.env.SANDBOX_API_KEY,
//             "x-api-version": "2.0",
//             accept: "application/json",
//             "Content-Type": "application/json",
//         };

//         const verifyResponse = await axios.post(verifyUrl, verifyBody, {
//             headers: verifyHeaders,
//         });


//         const aadhaarData = verifyResponse?.data?.data || {};
//         const message = aadhaarData?.message || "No message received";


//         // Check if not expired (case-insensitive)
//         if (message.toLowerCase().includes("expired") || aadhaarData?.status !== "VALID") {
//             console.log("sandbox addhar verify failed", aadhaarData?.status)
//             return res.status(400).json({
//                 success: false,
//                 message: "Aadhaar otp verification failed."
//             })
//         }


//         const mismatchFields = [];
//         // let resData = {
//         //     full_address: aadhaarData?.full_address,
//         //     date_of_birth: aadhaarData?.date_of_birth,
//         //     name: aadhaarData?.name,
//         //     address: aadhaarData?.address,
//         // };

//         const aadhaarAddress = aadhaarData?.address;

//         const aadhaarDob = aadhaarData?.date_of_birth;
//         const aadhaarName = aadhaarData?.name;
//         const aadhaarImage = `data:image/jpeg;base64,${aadhaarData?.photo}`;

//         const currentAddress = {
//             city: aadhaarAddress?.district || "",
//             state: aadhaarAddress?.state || "",
//             country: aadhaarAddress?.country || "",
//             landmark: aadhaarAddress?.landmark || "",
//             line1: aadhaarAddress?.street || "",
//             fullAddress: aadhaarData?.full_address || "",
//             pincode: aadhaarAddress?.pincode || "",
//         };

//         console.log("check aadhaar verify", foundCustomer?.dateOfBirth, aadhaarDob, foundCustomer?.fullName, aadhaarName)
//         // if (
//         //     foundCustomer?.dateOfBirth &&
//         //     aadhaarDob &&
//         //     new Date(foundCustomer.dateOfBirth).toISOString().split("T")[0] !==
//         //     new Date(aadhaarDob).toISOString().split("T")[0]
//         // ) {
//         //     mismatchFields.push("Date of Birth");
//         // }

//         const getISODateOnly = (dateValue) => {
//             if (!dateValue) return null;

//             if (typeof dateValue === "string" && /^\d{2}-\d{2}-\d{4}$/.test(dateValue)) {
//                 const [dd, mm, yyyy] = dateValue.split("-");
//                 const date = new Date(`${yyyy}-${mm}-${dd}`);
//                 if (isNaN(date.getTime())) return null;
//                 return date.toISOString().split("T")[0];
//             }

//             const date = new Date(dateValue);
//             if (isNaN(date.getTime())) return null;

//             return date.toISOString().split("T")[0];
//         };

//         const customerDob = getISODateOnly(foundCustomer?.dateOfBirth);
//         const aadhaarDobISO = getISODateOnly(aadhaarDob);





//         const normalize = str =>
//             str.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
//         const state = currentAddress.state;
//         if (blacklistedStates.some(s => normalize(s) === normalize(state))) {
//             mismatchFields.push("Blacklisted State");
//         }



//         if (
//             customerDob &&
//             aadhaarDobISO &&
//             customerDob !== aadhaarDobISO
//         ) {
//             mismatchFields.push("Date of Birth");
//         }



//         const normalizeName = (name = "") =>
//             name
//                 .toLowerCase()
//                 .replace(/\b(mr|mrs|ms|miss)\b/g, "")
//                 .replace(/\b(s\/o|d\/o|w\/o|c\/o)\b.*$/g, "")
//                 .replace(/[\s.]/g, "")
//                 .trim();

//         // if (
//         //     foundCustomer?.fullName &&
//         //     aadhaarName &&
//         //     foundCustomer.fullName.trim().toLowerCase() !==
//         //     aadhaarName.trim().toLowerCase()
//         // ) {
//         //     mismatchFields.push("Full Name");
//         // }


//         if (
//             foundCustomer?.fullName &&
//             aadhaarName &&
//             normalizeName(foundCustomer.fullName) !==
//             normalizeName(aadhaarName)
//         ) {
//             mismatchFields.push("Full Name");
//         }


//         if (mismatchFields.length > 0) {

//             await CustomerModel.findByIdAndUpdate(
//                 customerId,
//                 {
//                     $set: {
//                         aadhaarResponse: aadhaarData,
//                     },
//                 },
//                 { new: true, runValidators: true }
//             );

//             return res.status(400).json({
//                 success: false,
//                 message: `AADHAAR verification failed due to mismatch in the following details: ${mismatchFields.join(
//                     ", "
//                 )}.`,
//             });
//         }

//         const gender =
//             aadhaarData?.gender?.toUpperCase() === "M"
//                 ? "MALE"
//                 : aadhaarData?.gender?.toUpperCase() === "F"
//                     ? "FEMALE"
//                     : "OTHER";

//         const dateOfBirth = aadhaarData?.date_of_birth

//         let kycDetails = {};

//         if (foundCustomer?.isPanVerify) {
//             kycDetails = {
//                 kycStatus: "SUCCESS",
//                 kycCompletedAt: new Date(),
//                 kycVerifiedBy: customerId,
//             };
//         }

//         // Save response in DB
//         await CustomerModel.findByIdAndUpdate(
//             customerId,
//             {
//                 $set: {
//                     isAadhaarVerify: true,
//                     aadhaarResponse: aadhaarData,
//                     currentAddress,
//                     aadhaarImage,
//                     dateOfBirth,
//                     gender: gender ?? null,
//                     ...(Object.keys(kycDetails).length > 0 ? kycDetails : {}),
//                 },
//             },
//             { new: true, runValidators: true }
//         );



//         // Send response to frontend
//         return res.status(200).json({
//             success: true,
//             message: "Aadhaar verified successfully",
//             data: {
//                 isAadhaarVerify: true,
//             },
//             // ...(isAadhaarVerify ? { data: resData } : {}),
//         });

//     } catch (error) {
//         console.log("error", error);
//         console.error("Verification error:", error.response?.data || error.message);
//         return res.status(500).json({
//             success: false,
//             message: "Aadhaar otp verification failed.",
//             error: error.response?.data || error.message,
//         });
//     }
// };

// 1st calling
export const aadhaarVerification = async (req, res) => {
    try {
        const { role, _id: userId } = req.user
        let { aadhaarNumber, customerId } = req.body;

        if (!aadhaarNumber) {
            return res.status(400).json({
                success: false,
                message: "Aadhaar number is required",
            });
        };


        const aadhaarRegex = /^\d{12}$/;
        if (!aadhaarRegex.test(aadhaarNumber)) {
            return res.status(400).json({ success: false, message: "Invalid Aadhaar number format" })
        }

        if (role === "CUSTOMER") customerId = userId;

        let checkUser = await CustomerModel.findOne({
            _id: { $ne: customerId },
            aadhaarNumber: aadhaarNumber
        });

        if (checkUser) {
            return res.status(400).json({
                success: false,
                message: "Aadhaar number already exists",
            });
        };



        const foundCustomer = await CustomerModel.findById(customerId).select("aadhaarReferenceId isPanVerify")
        if (!foundCustomer) {
            return res.status(400).json({
                success: false,
                message: "Customer not found.",
            });
        }

        // console.log("foundCustomer?.isPanVerify", foundCustomer?.isPanVerify)
        // if (!foundCustomer?.isPanVerify) {
        //     return res.status(400).json({
        //         success: false,
        //         message: "PAN verification is required before Aadhaar verification.",
        //     });
        // }


        const { success, message, data } = await globalAadhaarVerification({ aadhaarNumber, customerId, type: "v2" });

        if (!success) {
            return res.status(400).json({ success, message, data });
        }

        // let kycDetails = {};
        // if (foundCustomer?.isPanVerify) {
        //     kycDetails = {
        //         kycStatus: "SUCCESS",
        //         kycCompletedAt: new Date(),
        //         kycVerifiedBy: customerId
        //     };
        // }

        await CustomerModel.findByIdAndUpdate(
            { _id: customerId },
            {
                $set: {
                    aadhaarNumber: aadhaarNumber,
                    digilocker_client_id: data?.client_id,
                    aadhaarReferenceId: data?.reference_id,
                    // ...kycDetails
                }
            },
            { new: true }
        );

        const responseData = {
            redirect: !!data?.url,
            aadhaarNumber: data?.aadhaarNumber,
            url: data?.url
        };

        //Send OTP status response
        return res.status(200).json({
            success,
            message,
            data: responseData,
        });
    } catch (error) {
        console.error("Verification error:", error.response?.data || error.message);
        return res.status(500).json({
            success: false,
            message: "Aadhaar verification failed.",
            error: error.response?.data || error.message,
        });
    }
}

// 2nd calling
export const aadhaarStatusCheckDigilocker = async (req, res) => {
    try {
        const { _id: customerId } = req.user;

        const blacklistedStates = [
            "andaman & nicobar islands",
            "andaman and nicobar islands",
            "arunachal pradesh",
            "assam",
            "jammu & kashmir",
            "jammu and kashmir",
            "ladakh",
            "lakshadweep",
            "manipur",
            "meghalaya",
            "mizoram",
            "nagaland",
            "sikkim",
            "tripura",
            "daman & diu"
        ];

        if (!customerId) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized user",
            });
        }

        const customer = await CustomerModel.findById(customerId);

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        }

        if (customer.isAadhaarVerify) {
            return res.status(404).json({
                success: true,
                message: "Customer aadhar already verify.",
            });
        }

        const CLIENT_ID = customer.digilocker_client_id;

        if (!CLIENT_ID) {
            return res.status(400).json({
                success: false,
                message: "Digilocker client id not found",
            });
        }

        const url = `${process.env.SUREPASS_URL}/digilocker/download-aadhaar/${CLIENT_ID}`;
        const token = process.env.SUREPASS_ACCESS_TOKEN;

        const headers = {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        };

        let apiResponse;
        try {
            apiResponse = await callWithRetry(() =>
                surepassAxios.get(url, { headers })
            );
        } catch (error) {
            return res.status(400).json({
                success: false,
                message:
                    error?.response?.data?.message || "Internal server error",
            });
        }

        const responseData = apiResponse?.data;

        console.log("Digilocker Aadhaar Status Response:", responseData);

        if (!responseData?.success) {
            return res.status(400).json({
                success: false,
                message:
                    responseData?.message || "Aadhaar verification failed",
            });
        }

        const mismatchFields = [];
        const aadharData = responseData?.data?.aadhaar_xml_data;
        const digilockerData = responseData?.data;
        const digilockerMeta = responseData?.data?.digilocker_metadata;
        const address = aadharData?.address;
        const masked_aadhaar = aadharData?.masked_aadhaar;
        const fullAddress = aadharData?.full_address;
        const pincode = aadharData?.zip;
        const aadhaarImage = `data:image/jpeg;base64,${aadharData?.profile_image}`;
        address.fullAddress = fullAddress;
        const digiMobile = digilockerMeta.mobile_number?.trim();
        const fullName = digilockerMeta.name.trim().toLowerCase()
        const dateOfBirth = digilockerMeta?.dob


        const currentAddress = {
            city: address?.dist || "",
            state: address?.state || "",
            landmark: address?.loc || "",
            fullAddress: fullAddress || "",
            pincode,
        };

        const normalize = str =>
            str.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
        const state = currentAddress.state;
        if (blacklistedStates.some(s => normalize(s) === normalize(state))) {
            mismatchFields.push("Blacklisted State");
        }

        if (
            customer?.mobile &&
            digilockerMeta?.mobile_number &&
            customer.mobile !== digilockerMeta.mobile_number
        ) {
            mismatchFields.push("Mobile Number");
        }

        const maskedAadhaarLast4 = masked_aadhaar?.slice(-4);
        const customerAadhaarLast4 = customer?.aadhaarNumber?.slice(-4);

        if (!maskedAadhaarLast4 || !customerAadhaarLast4) {
            mismatchFields.push("Aadhaar Number missing or invalid");
        } else if (maskedAadhaarLast4 !== customerAadhaarLast4) {
            mismatchFields.push("Aadhaar Number mismatched");
        }

        if (mismatchFields.length > 0) {

            const customerName = customer?.fullName || "N/A";
            const providerName = digilockerMeta?.name || "N/A";

            const customerDobValue = customer?.dateOfBirth
                ? new Date(customer.dateOfBirth).toISOString().split("T")[0]
                : "N/A";

            const providerDobValue = digilockerMeta?.dob || "N/A";

            const customerMobile = customer?.mobile || "N/A";
            const providerMobile = digilockerMeta?.mobile_number || "N/A";

            let remarkParts = [];

            if (mismatchFields.includes("Full Name")) {
                remarkParts.push(
                    `Entered Name "${customerName}", Aadhaar Name "${providerName}"`
                );
            }

            if (mismatchFields.includes("Date of Birth")) {
                remarkParts.push(
                    `Entered DOB "${customerDobValue}", Aadhaar DOB "${providerDobValue}"`
                );
            }

            if (mismatchFields.includes("Mobile Number")) {
                remarkParts.push(
                    `Entered Mobile "${customerMobile}", Aadhaar Mobile "${providerMobile}"`
                );
            }

            if (mismatchFields.includes("Blacklisted State")) {
                remarkParts.push(
                    `State "${state}" is blacklisted`
                );
            }

            if (mismatchFields.includes("Aadhaar Number missing or invalid") || mismatchFields.includes("Aadhaar Number mismatched")) {
                remarkParts.push(
                    `Aadhaar number mismatch or invalid`
                );
            }

            const remarkMessage =
                `AADHAAR verification failed: ${remarkParts.join("; ")}.`;

            await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        aadhaarResponse: digilockerData,
                        remark: remarkMessage
                    },
                },
                { new: true, runValidators: true }
            );

            return res.status(400).json({
                success: false,
                message: `AADHAAR verification failed due to mismatch in the following details: ${mismatchFields.join(
                    ", "
                )}.`,
            });
        }

        const gender =
            digilockerMeta?.gender?.toUpperCase() === "M"
                ? "MALE"
                : digilockerMeta?.gender?.toUpperCase() === "F"
                    ? "FEMALE"
                    : "OTHER";

        const firstSpaceIndex = fullName.indexOf(" ");
        const firstName =
            firstSpaceIndex === -1 ? fullName : fullName.substring(0, firstSpaceIndex);
        const lastName =
            firstSpaceIndex === -1 ? "" : fullName.substring(firstSpaceIndex + 1);


        let kycDetails = {};
        let isBasicDetailsFilled = false;
        let isKycDetailsFilled = false;
        if (customer?.isPanVerify) {
            kycDetails = {
                kycStatus: "SUCCESS",
                kycCompletedAt: new Date(),
                kycVerifiedBy: customerId,
            };
            isBasicDetailsFilled = true
            isKycDetailsFilled = true
        }

        if (digilockerData?.digilocker_metadata) {
            await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        isAadhaarVerify: true,
                        isMobileVerified: digiMobile != "" ? true : false,
                        mobile: digiMobile,
                        aadhaarResponse: digilockerData,
                        currentAddress,
                        aadhaarImage,
                        dateOfBirth,
                        firstName,
                        lastName,
                        fullName,
                        state: address?.state,
                        gender: gender ?? null,
                        isKycDetailsFilled,
                        isBasicDetailsFilled,
                        remark: "",
                        ...kycDetails
                    },
                },
                { new: true, runValidators: true }
            );

            await ApplicationModel.updateMany(
                {
                    customerId,
                    "verificationChecklist.identityVerification.aadhaarVerified": false,
                },
                {
                    $set: {
                        "verificationChecklist.identityVerification.aadhaarVerified": true,
                    },
                }
            );

            return res.status(200).json({
                success: true,
                message: "Aadhaar verified successfully",
                data: {
                    isAadhaarVerify: true,
                    responseData,
                },
            });
        }

        return res.status(200).json({
            success: false,
            message: "Aadhaar verification not completed yet",
        });

    } catch (error) {
        console.error(
            "Digilocker Aadhaar Status Error:",
            error?.response?.data?.message || error.message
        );

        return res.status(500).json({
            success: false,
            message:
                error?.response?.data?.message || "Internal server error",
        });
    }
};

export const verifyAadhaarOtp = async (req, res) => {
    try {
        const { role, _id: userId } = req.user
        let { otp, customerId } = req.body;

        const blacklistedStates = [
            "andaman & nicobar islands",
            "andaman and nicobar islands",
            "arunachal pradesh",
            "assam",
            "jammu & kashmir",
            "jammu and kashmir",
            "ladakh",
            "lakshadweep",
            "manipur",
            "meghalaya",
            "mizoram",
            "nagaland",
            "sikkim",
            "tripura",
            "daman & diu"
        ];


        if (!otp) {
            return res.status(400).json({
                success: false,
                message: "otp and reference_id is required.",
            });
        }
        if (role === "CUSTOMER") {
            customerId = userId
        }

        const foundCustomer = await CustomerModel.findById({ _id: customerId })
        if (!foundCustomer) {
            return res.status(400).json({
                success: false,
                message: "Customer not found.",
            });
        }
        let AUTH_TOKEN = await sandboxAuthToken()
        if (!AUTH_TOKEN) {
            return res.status(500).json({
                success: false,
                message: "Failed to retrieve access token",
            });
        }

        //Aadhaar Verification
        const verifyUrl = `${process.env.SANDBOX_URL}/kyc/aadhaar/okyc/otp/verify`;

        console.log("foundCustomer.aadhaarReferenceId", foundCustomer.aadhaarReferenceId);
        console.log("otp", otp);
        // console.log("AUTH_TOKEN", AUTH_TOKEN);

        const verifyBody = {
            "@entity": "in.co.sandbox.kyc.aadhaar.okyc.request",
            reference_id: foundCustomer.aadhaarReferenceId,
            otp: otp,
        };


        const verifyHeaders = {
            authorization: `${AUTH_TOKEN}`,
            "x-api-key": process.env.SANDBOX_API_KEY,
            "x-api-version": "2.0",
            accept: "application/json",
            "Content-Type": "application/json",
        };

        const verifyResponse = await axios.post(verifyUrl, verifyBody, {
            headers: verifyHeaders,
        });


        const aadhaarData = verifyResponse?.data?.data || {};
        const message = aadhaarData?.message || "No message received";


        // Check if not expired (case-insensitive)
        if (message.toLowerCase().includes("expired") || aadhaarData?.status !== "VALID") {
            console.log("sandbox addhar verify failed", aadhaarData?.status)
            return res.status(400).json({
                success: false,
                message: "Aadhaar otp verification failed."
            })
        }


        const mismatchFields = [];
        // let resData = {
        //     full_address: aadhaarData?.full_address,
        //     date_of_birth: aadhaarData?.date_of_birth,
        //     name: aadhaarData?.name,
        //     address: aadhaarData?.address,
        // };

        const aadhaarAddress = aadhaarData?.address;

        const aadhaarDob = aadhaarData?.date_of_birth;
        const aadhaarName = aadhaarData?.name;
        const aadhaarImage = `data:image/jpeg;base64,${aadhaarData?.photo}`;

        const currentAddress = {
            city: aadhaarAddress?.district || "",
            state: aadhaarAddress?.state || "",
            country: aadhaarAddress?.country || "",
            landmark: aadhaarAddress?.landmark || "",
            line1: aadhaarAddress?.street || "",
            fullAddress: aadhaarData?.full_address || "",
            pincode: aadhaarAddress?.pincode || "",
        };



        const getISODateOnly = (dateValue) => {
            if (!dateValue) return null;

            if (typeof dateValue === "string" && /^\d{2}-\d{2}-\d{4}$/.test(dateValue)) {
                const [dd, mm, yyyy] = dateValue.split("-");
                const date = new Date(`${yyyy}-${mm}-${dd}`);
                if (isNaN(date.getTime())) return null;
                return date.toISOString().split("T")[0];
            }

            const date = new Date(dateValue);
            if (isNaN(date.getTime())) return null;

            return date.toISOString().split("T")[0];
        };

        // const customerDob = getISODateOnly(foundCustomer?.dateOfBirth);
        // const aadhaarDobISO = getISODateOnly(aadhaarDob);





        const normalize = str =>
            str.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
        const state = currentAddress.state;
        if (blacklistedStates.some(s => normalize(s) === normalize(state))) {
            mismatchFields.push("Blacklisted State");
        }



        const normalizeName = (name = "") =>
            name
                .toLowerCase()
                .replace(/\b(mr|mrs|ms|miss)\b/g, "")
                .replace(/\b(s\/o|d\/o|w\/o|c\/o)\b.*$/g, "")
                .replace(/[\s.]/g, "")
                .trim();



        if (mismatchFields.length > 0) {

            const customerName = foundCustomer?.fullName || "N/A";
            const providerName = aadhaarName || "N/A";

            const customerMobile = foundCustomer?.mobile || "N/A";

            let remarkParts = [];

            if (mismatchFields.includes("Full Name")) {
                remarkParts.push(
                    `Entered Name "${customerName}", Aadhaar Name "${providerName}"`
                );
            }

            if (mismatchFields.includes("Mobile Number")) {
                remarkParts.push(
                    `Entered Mobile "${customerMobile}" does not match Aadhaar record`
                );
            }

            if (mismatchFields.includes("Blacklisted State")) {
                remarkParts.push(
                    `State "${state}" is blacklisted`
                );
            }

            const remarkMessage =
                `AADHAAR verification failed: ${remarkParts.join("; ")}.`;

            await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        aadhaarResponse: aadhaarData,
                        remark: remarkMessage
                    },
                },
                { new: true, runValidators: true }
            );

            return res.status(400).json({
                success: false,
                message: `AADHAAR verification failed due to mismatch in the following details: ${mismatchFields.join(
                    ", "
                )}.`,
            });
        }

        const gender =
            aadhaarData?.gender?.toUpperCase() === "M"
                ? "MALE"
                : aadhaarData?.gender?.toUpperCase() === "F"
                    ? "FEMALE"
                    : "OTHER";

        const rawDob = aadhaarData?.date_of_birth;
        let dateOfBirth = null;
        if (rawDob && typeof rawDob === "string" && /^\d{2}-\d{2}-\d{4}$/.test(rawDob)) {
            const [dd, mm, yyyy] = rawDob.split("-");
            dateOfBirth = new Date(`${yyyy}-${mm}-${dd}`);
        } else if (rawDob) {
            dateOfBirth = new Date(rawDob);
        }
        if (dateOfBirth && isNaN(dateOfBirth.getTime())) dateOfBirth = null;
        const fullName = normalizeName(aadhaarName.trim().toLowerCase())

        let kycDetails = {};
        let isBasicDetailsFilled = false;
        let isKycDetailsFilled = false;
        if (foundCustomer?.isPanVerify) {
            kycDetails = {
                kycStatus: "SUCCESS",
                kycCompletedAt: new Date(),
                kycVerifiedBy: customerId,
            };
            isBasicDetailsFilled = true
            isKycDetailsFilled = true
        }

        // Save response in DB
        await CustomerModel.findByIdAndUpdate(
            customerId,
            {
                $set: {
                    isAadhaarVerify: true,
                    aadhaarResponse: aadhaarData,
                    currentAddress,
                    aadhaarImage,
                    dateOfBirth,
                    fullName: fullName,
                    gender: gender ?? null,
                    isKycDetailsFilled,
                    isBasicDetailsFilled,
                    remark: "",
                    // ...(Object.keys(kycDetails).length > 0 ? kycDetails : {}),
                },
            },
            { new: true, runValidators: true }
        );



        // Send response to frontend
        return res.status(200).json({
            success: true,
            message: "Aadhaar verified successfully",
            data: {
                isAadhaarVerify: true,
            },
            // ...(isAadhaarVerify ? { data: resData } : {}),
        });

    } catch (error) {
        console.log("error", error);
        console.error("Verification error:", error.response?.data || error.message);
        return res.status(500).json({
            success: false,
            message: "Aadhaar otp verification failed.",
            error: error.response?.data || error.message,
        });
    }
};

export const facelivenessCheck = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        let { customerId } = req.body || {};

        if (role === "CUSTOMER") customerId = userId;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "customerId is required",
            });
        }


        //convert to base64 string
        function base64ToBuffer(base64String) {
            const matches = base64String.match(/^data:(.+);base64,(.+)$/);
            if (!matches || matches.length !== 3) {
                throw new Error("Invalid base64 image format");
            }
            const mimeType = matches[1];
            const buffer = Buffer.from(matches[2], "base64");
            return { buffer, mimeType };
        }


        //paste here
        const customer = await CustomerModel.findById(customerId, "aadhaarImage isAadhaarVerify");

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        }

        if (!customer?.isAadhaarVerify) {
            return res.status(400).json({
                success: false,
                message: "Aadhaar verification is required before face liveness check",
            });
        }

        if (!customer.aadhaarImage) {
            return res.status(400).json({
                success: false,
                message: "Aadhaar image not found for face match",
            });
        }

        const selfie = req.file;

        if (!selfie || !selfie.buffer) {
            return res.status(400).json({
                success: false,
                message: "Selfie image is required",
            });
        }



        const id_card = customer.aadhaarImage;

        if (!id_card) {
            return res.status(400).json({
                success: false,
                message: "Aadhaar image not found for face match",
            });
        };


        const faceliveness = await globalFaceLiveness(selfie);
        console.log("faceliveness", faceliveness)

        if (!faceliveness.success) {
            return res.status(200).json({
                success: false,
                message: faceliveness.message,
                data: faceliveness.data
            });
        };

        //Face match between aadhaar and selfie
        const formData = new FormData();

        // 👉 id_card (base64 → buffer)
        const { buffer: idCardBuffer, mimeType } = base64ToBuffer(customer.aadhaarImage);
        console.log("mimeType", mimeType)

        formData.append("id_card", idCardBuffer, {
            filename: "aadhaar.jpg",
            contentType: mimeType,
        });

        // 👉 selfie (req.file)
        formData.append("selfie", selfie.buffer, {
            filename: selfie.originalname || "selfie.jpg",
            contentType: selfie.mimetype,
        });


        if (!formData) {
            return res.status(400).json({
                success: false,
                message: "Error in form data for face match",
            });
        };

        const aadharToFaceVerify = await globalAadharToFaceVerify(formData);
        console.log("aadharToFaceVerify", aadharToFaceVerify);

        if (!aadharToFaceVerify.success) {
            const confidenceInfo = aadharToFaceVerify.data?.confidence
                ? ` (Confidence: ${aadharToFaceVerify.data.confidence}%)`
                : '';

            return res.status(200).json({
                success: false,
                message: `Face match between Aadhaar and selfie failed${confidenceInfo}`,
                data: {
                    reason: aadharToFaceVerify.data?.reason || "MATCH_FAILED",
                    confidence: aadharToFaceVerify.data?.confidence,
                    threshold: aadharToFaceVerify.data?.threshold
                }
            });
        }

        const faceMatchConfidence = aadharToFaceVerify.data?.confidence || 0;

        const application = await ApplicationModel.findOne({ customerId })
            .sort({ createdAt: -1 });

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found for this customer"
            });
        }

        let livenessStatus = true;
        const uploadResult = await documentsUpload({
            applicationId: application._id,
            customerId,
            livenessStatus,
            file: selfie,
            type: "PHOTO"
        });

        if (!uploadResult.success) {
            return res.status(400).json({
                success: false,
                message: uploadResult.message || "Document upload failed",
                error: uploadResult.error
            });
        }

        const documentData = uploadResult.data;

        await ApplicationModel.updateOne(
            { _id: application._id },
            {
                $push: { documents: documentData },
                $set: {
                    "verificationChecklist.identityVerification.faceMatchDone": true,
                    "verificationChecklist.identityVerification.faceMatchScore": faceMatchConfidence
                }
            },
            {
                runValidators: true
            }
        );

        await CustomerModel.findByIdAndUpdate(
            customerId,
            {
                $set: {
                    faceMatchScore: faceMatchConfidence,
                    faceMatchVerifiedAt: new Date()
                }
            }
        );

        await CustomerModel.findByIdAndUpdate(
            customerId,
            { $set: { profile: documentData?.documentId } },
            { new: true }
        );

        return res.status(200).json({
            success: true,
            message: "Face liveness verified successfully",
            data: {
                livenessStatus,
                photo: documentData.documentUrl
            }
        });

    } catch (error) {
        console.error("Face Liveness Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const bankVerification = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        let { customerId, bankName, accountNumber, ifscCode, accountHolderName } = req.body;

        if (role === "CUSTOMER") customerId = userId;

        // ---------- Basic Validation ----------
        if (!bankName || !accountNumber || !ifscCode || !accountHolderName) {
            return res.status(400).json({
                success: false,
                message: "All bank details are required",
            });
        }

        console.log("bank name. in bank verification", bankName, accountHolderName, accountNumber, ifscCode)

        const customer = await CustomerModel.findById(customerId);

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        };
        const normalizeName = (name = "") =>
            name
                .toLowerCase()
                .replace(/\b(mr|mrs|ms|miss)\b/g, "")
                .replace(/\b(s\/o|d\/o|w\/o|c\/o)\b.*$/g, "")
                .replace(/[\s.]/g, "")
                .trim();

        const mismatchFields = [];
        const bankDetails = await ifscToDetails(ifscCode);
        const bankcode = bankDetails?.data?.BANKCODE;
        const bank = bankDetails?.data?.BANK;
        // console.log("bankDetails in bank verification", bankDetails?.data?.bank, "25", bankDetails, bankcode, bankName)
        const isNameMatched = normalizeName(customer.fullName) === normalizeName(accountHolderName)
        let isBankMatched = normalizeName(bankcode) === normalizeName(bankName)

        if (isBankMatched === false) {
            isBankMatched = normalizeName(bank) === normalizeName(bankName)
        }

        if (isNameMatched === false) {
            mismatchFields.push("Your name");
        }

        // if (isBankMatched === false && normalizeName(bankName) != "other") {
        //     mismatchFields.push("Bank Name");
        // }

        if (isBankMatched === false) {
            mismatchFields.push("Bank Name");
        };

        if (mismatchFields.length > 0) {

            let remarkMessage = `Bank verification failed: `;
            if (mismatchFields.includes("Your name")) {
                remarkMessage += `Account holder name entered "${accountHolderName}", while the saved customer name is "${customer?.fullName}". `;
            }
            if (mismatchFields.includes("Bank Name")) {
                remarkMessage += `Bank name entered "${bankName}", does not match IFSC records "${bank || bankcode}".`;
            }

            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: { remark: remarkMessage.trim() }
            });

            return res.status(400).json({
                success: false,
                message: `Bank verification failed due to mismatch of: ${mismatchFields.join(", ")}.`,
            });
        }


        // Trim inputs
        bankName = bankDetails?.data?.BANK || bankName;
        // bankName = bankName.trim();
        accountHolderName = accountHolderName.trim();
        accountNumber = accountNumber.trim();
        ifscCode = ifscCode.trim().toUpperCase();



        const application = await ApplicationModel.findOne({ customerId })
            .sort({ createdAt: -1 });

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found for this customer"
            });
        };

        if (!application?.verificationChecklist?.identityVerification?.faceMatchDone || !customer?.profile) {
            return res.status(400).json({
                success: false,
                message: "Face liveness verification is required before bank verification",
            });
        }

        // ---------- Prepare Bank Object ----------
        const newBank = {
            bankName,
            accountNumber,
            ifscCode,
            accountHolderName,
            pennyDropStatus: "PENDING",
            pennyDropDate: null,
            pennyDropRes: {},
        };


        customer.banks = customer.banks.filter(
            bank => bank.pennyDropStatus === "VERIFIED"
        );

        await customer.save();


        // ---------- Check Existing Bank ----------
        let bankIndex = customer.banks?.findIndex(
            bank =>
                bank.accountNumber === accountNumber &&
                bank.ifscCode === ifscCode
        );

        if (bankIndex === -1 || bankIndex === undefined) {
            customer.banks = customer.banks || [];
            customer.banks.push(newBank);
            bankIndex = customer.banks.length - 1;
        } else {
            // Do not overwrite VERIFIED bank
            if (customer.banks[bankIndex].pennyDropStatus === "VERIFIED") {
                return res.status(400).json({
                    success: false,
                    message: "This bank account is already verified",
                });
            }
            customer.banks[bankIndex] = {
                ...customer.banks[bankIndex],
                ...newBank,
            };
        }

        await customer.save();

        // ---------- Penny Drop API ----------
        const bankResponse = await globalBankVerification({
            ifsc: ifscCode,
            account_number: accountNumber,
        });

        const { success, message, data } = bankResponse;


        if (!success) {
            customer.banks[bankIndex].pennyDropStatus = "FAILED";
            customer.banks[bankIndex].pennyDropRes = data || {};
            customer.remark = `Bank verification failed: ${message || "Penny drop verification failed. Please check bank details."}`;
            await customer.save();

            return res.status(400).json({
                success: false,
                message: "Bank verification failed. Please check your bank details and try again."
            });
        }

        // ---------- Name Match Validation ----------

        const customerName = normalizeName(customer?.fullName);
        const bankNameFromAPI = normalizeName(data?.accountHolderName);
        console.log(bankNameFromAPI, customerName)

        const isNameMismatch = customerName && bankNameFromAPI && customerName !== bankNameFromAPI;

        if (isNameMismatch) {
            // Name mismatch - mark status but continue to create Razorpay Fund Account
            customer.banks[bankIndex].pennyDropStatus = "FAILED";
            customer.banks[bankIndex].pennyDropRes = data || {};
            customer.remark = `Bank verification failed: Account holder name at bank is "${data?.accountHolderName}", while the saved customer name is "${customer?.fullName}".`;
        } else {
            // ---------- Mark Bank VERIFIED ----------
            customer.banks[bankIndex].pennyDropStatus = "VERIFIED";
            customer.banks[bankIndex].pennyDropDate = new Date();
            customer.banks[bankIndex].pennyDropRes = data || {};
            customer.remark = "";
            customer.isBankDetailsFilled = true;
        }




        console.log("Customer ID:", customer?._id);
        console.log("Customer Full Name:", customer?.fullName);
        console.log("Customer First Name:", customer?.firstName);
        console.log("Customer Last Name:", customer?.lastName);
        console.log("Customer Email:", customer?.email);
        console.log("Customer Mobile:", customer?.mobile);
        console.log("Customer Unique ID:", customer?.customerUniqueId);

        // Bank logs
        console.log("Bank Account Holder Name:", newBank?.accountHolderName || customer?.fullName);
        console.log("Bank IFSC Code:", newBank?.ifscCode);
        console.log("Bank Account Number:", newBank?.accountNumber);






        // ---------- Create Razorpay Contact & Fund Account ----------
        // This is required for automated payouts to customer's bank account
        try {
            const razorpayResult = await createContactAndFundAccount({
                customer: {
                    _id: customer._id,
                    fullName: customer.fullName,
                    firstName: customer.firstName,
                    lastName: customer.lastName,
                    email: customer.email,
                    mobile: customer.mobile,
                    customerUniqueId: customer.customerUniqueId
                },
                bankDetails: {
                    accountHolderName: data?.accountHolderName,
                    ifscCode: newBank.ifscCode,
                    accountNumber: newBank.accountNumber
                }
            });


            console.log("Razorpay API Response:", razorpayResult);

            if (razorpayResult.success) {
                customer.banks[bankIndex].razorpayContactId = razorpayResult.contactId;
                customer.banks[bankIndex].razorpayFundAccountId = razorpayResult.fundAccountId;
                customer.banks[bankIndex].razorpayFundAccountStatus = "CREATED";
                customer.banks[bankIndex].razorpayFundAccountCreatedAt = new Date();
                console.log(`[KYC] Razorpay Fund Account created for customer ${customerId}:`, razorpayResult.fundAccountId);
            } else {
                // Log the error but don't fail the bank verification
                console.error(`[KYC] Razorpay Fund Account creation failed for customer ${customerId}:`, razorpayResult.error);
                customer.banks[bankIndex].razorpayFundAccountStatus = "FAILED";
                // Store error for debugging
                customer.banks[bankIndex].pennyDropRes = {
                    ...customer.banks[bankIndex].pennyDropRes,
                    razorpayError: razorpayResult.error
                };
            }
        } catch (razorpayError) {
            console.error(`[KYC] Razorpay integration error for customer ${customerId}:`, razorpayError.message);
            customer.banks[bankIndex].razorpayFundAccountStatus = "FAILED";
        }

        const updatedCustomer = await customer.save();

        // If name mismatch, return error after creating fund account
        if (isNameMismatch) {
            return res.status(400).json({
                success: false,
                message: "Bank verification failed due to name mismatch in bank account",
                razorpayFundAccountCreated: customer.banks[bankIndex].razorpayFundAccountStatus === "CREATED",
            });
        }

        //send message
        if (updatedCustomer) {
            await sendWhatsApp(updatedCustomer.mobile, "BANK_VERIFIED",
                {
                    NAME: updatedCustomer.fullName,
                }
            );
        }

        // ---------- Application Flow ----------
        await ApplicationModel.findOneAndUpdate(
            { customerId, status: { $ne: "DISBURSED" } },
            {
                $set: {
                    disbursementBankAccount: {
                        ...newBank,
                        status: "VERIFIED",
                        razorpayFundAccountId: customer.banks[bankIndex].razorpayFundAccountId || null,
                    },
                    "verificationChecklist.identityVerification.bankAccountVerified": true,
                },
            },
            { sort: { createdAt: -1 }, new: true }
        );

        return res.status(200).json({
            success: true,
            message: "Bank account verified successfully",
            razorpayFundAccountCreated: customer.banks[bankIndex].razorpayFundAccountStatus === "CREATED",
        });

    } catch (error) {
        console.error("Bank verification error:", error);

        return res.status(500).json({
            success: false,
            message: "Bank account verification failed",
            error: error.message,
        });
    }
};

export const finfactorRedirectUrl = async (req, res) => {
    let application = null;

    try {
        const { _id: customerId } = req.user;

        /* ================= BASIC VALIDATION ================= */
        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer id is required",
            });
        }

        /* ================= CUSTOMER ================= */
        const customer = await CustomerModel.findById(customerId);

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        }

        const { mobile, email, panCard } = customer;

        if (!mobile || !email || !panCard) {
            return res.status(400).json({
                success: false,
                message: "Customer KYC incomplete (mobile, email, PAN required)",
            });
        }

        /* ================= APPLICATION ================= */
        application = await ApplicationModel
            .findOne({ customerId, status: { $ne: "DISBURSED" } })
            .sort({ createdAt: -1 });

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }

        const transactions = application?.finfactor?.transactions || [];

        if (Array.isArray(transactions) && transactions.length > 0) {

            await ApplicationModel.updateOne(
                { _id: application._id },
                {
                    $set: {
                        "breHistory.bsaInitiated": true,
                        "breHistory.bsaStatus": "COMPLETED",
                    },
                }
            );

            return res.status(200).json({
                success: true,
                message: "BSA initiated successfully",
                data: {
                    transactionFetched: true
                }
            });
        }

        /* ================= FINFACTOR TOKEN ================= */
        const tokenRes = await finfactorToken({ applicationId: application._id });

        if (!tokenRes?.success || !tokenRes?.data?.token) {
            return res.status(500).json({
                success: false,
                message: tokenRes?.message || "Failed to generate Finfactor token",
            });
        }

        const accessToken = tokenRes.data.token;

        /* ================= CONSENT API ================= */
        let apiResponse;
        try {
            apiResponse = await axios.post(
                `${process.env.FINFACTOR_BASE_URL}/ConsentRequestPlus`,
                {
                    header: {
                        channelId: process.env.CANNELID,
                        rid: uuid(),
                        ts: new Date().toISOString(),
                    },
                    body: {
                        custId: `${mobile}@finvu`,
                        consentDescription: "Bank statement verification for Quikkred",
                        templateName: process.env.FINFACTOR_TEMPLATE_NAME,
                        email,
                        pan: panCard,
                        redirectUrl: `${process.env.FRONTEND_URL}/apply/quick?finfactor=success`,
                    },
                },
                {
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        Authorization: `Bearer ${accessToken}`,
                    },
                    timeout: 15000,
                }
            );
        } catch (apiError) {
            const dateTimeKey = `finfactor_consent_err_${getISTDateKey()}`;

            await ApplicationModel.updateOne(
                { _id: application._id },
                {
                    $set: {
                        [`externalApiResponseErr.${dateTimeKey}`]: {
                            api: "ConsentRequestPlus",
                            message: "Finfactor consent API failed",
                            error: apiError?.response?.data || apiError?.message,
                            at: new Date(),
                        },
                    },
                }
            );

            return res.status(apiError?.response?.status || 502).json({
                success: false,
                message: "Failed to initiate Finfactor consent request",
            });
        }

        /* ================= RESPONSE VALIDATION ================= */
        const consentHandleId = apiResponse?.data?.body?.ConsentHandle;
        const redirectUrl = apiResponse?.data?.body?.url;

        if (!consentHandleId || !redirectUrl) {
            return res.status(502).json({
                success: false,
                message: "Invalid response received from Finfactor",
            });
        }

        /* ================= SAVE SUCCESS DATA ================= */
        await ApplicationModel.updateOne(
            { _id: application._id },
            {
                $set: {
                    "finfactor.custId": `${mobile}@finvu`,
                    "finfactor.consentHandleId": consentHandleId,
                    "finfactor.fiInitiatedAt": new Date(),
                    "breHistory.bsaInitiatedAt": new Date(),
                    "breHistory.bsaStatus": "INITIATED",
                    "externalApiResponse.finfactorUrl": {
                        response: apiResponse.data,
                        at: new Date(),
                    },
                },
            }
        );

        /* ================= RESPONSE ================= */
        return res.status(200).json({
            success: true,
            message: "Bank statement consent initiated successfully",
            data: { url: redirectUrl },
        });
    } catch (error) {
        const dateTimeKey = `finfactor_redirect_catch_${getISTDateKey()}`;

        if (application) {
            try {
                await ApplicationModel.updateOne(
                    { _id: application._id },
                    {
                        $set: {
                            [`externalApiResponseErr.${dateTimeKey}`]: {
                                api: "finfactorRedirectUrl",
                                message: "Unexpected error during Finfactor redirect flow",
                                error: error?.message || null,
                                at: new Date(),
                            },
                        },
                    }
                );
            } catch (saveErr) {
                console.error("finfactorRedirectUrl: Failed to save error log:", saveErr?.message);
            }
        }

        return res.status(500).json({
            success: false,
            message: "Internal server error while processing Finfactor request",
        });
    }
};

export const finfactorFetchTransactionDetails = async (req, res) => {
    let application = null;

    /* ---------------- Utils ---------------- */
    const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

    const getApplication = async (customerId, lean = false) => {
        await wait(1000);

        const query = ApplicationModel
            .findOne({ customerId, status: { $ne: "DISBURSED" } })
            .sort({ createdAt: -1 });


        return lean ? query.lean() : query;
    };

    /**
     * Wait until CALLBACK comes OR timeout completes
     */
    const waitForCallback = async ({
        customerId,
        maxWaitTime = 40 * 1000, // 40 sec
        pollInterval = 4000
    }) => {
        const startTime = Date.now();

        while (Date.now() - startTime < maxWaitTime) {
            const application = await getApplication(customerId, true);

            if (application?.breHistory?.bsaStatus === "CALLBACK") {
                return "CALLBACK";
            }

            await wait(pollInterval);
        }

        return "TIMEOUT";
    };

    try {
        const { _id: customerId } = req.user;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer id is required"
            });
        }

        /* ---------------- APPLICATION ---------------- */
        application = await getApplication(customerId);

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found"
            });
        }

        const applicationId = application._id;

        /* ---------------- TOKEN ---------------- */
        const tokenRes = await finfactorToken({ applicationId });

        if (!tokenRes?.success || !tokenRes?.data?.token) {
            return res.status(500).json({
                success: false,
                message: tokenRes?.message || "Failed to generate Finfactor token"
            });
        }

        const accessToken = tokenRes.data.token;

        /* ---------------- CONSENT ---------------- */
        if (application?.breHistory?.bsaStatus === "INITIATED") {
            const consentRes = await consentHandle({ applicationId, accessToken });

            if (!consentRes.success) {
                application.breHistory.bsaInitiated = false;
                await application.save();

                return res.status(400).json({
                    success: false,
                    message: consentRes.message,
                    data: { revert: true }
                });
            }
        }

        /* ---------------- FI REQUEST ---------------- */
        application = await getApplication(customerId);

        if (application?.breHistory?.bsaStatus === "CONSENT") {
            const fiRequestRes = await fiRequest({ applicationId, accessToken });

            if (!fiRequestRes.success) {
                application.breHistory.bsaInitiated = false;
                await application.save();

                return res.status(400).json({
                    success: false,
                    message: fiRequestRes.message,
                    data: { revert: true }
                });
            }
        }

        /* ---------------- WAIT FOR CALLBACK ---------------- */
        application = await getApplication(customerId);

        if (application?.breHistory?.bsaStatus === "FIREQUEST") {

            console.log("Waiting for Finfactor CALLBACK or TIMEOUT...");
            const waitStatus = await waitForCallback({
                customerId,
                // maxWaitTime: 50 * 1000,
                // pollInterval: 5000
            });

            console.log("Waiting for Finfactor CALLBACK or TIMEOUT...");
            console.log("waitStatus:", { waitStatus });

            // Refresh application after wait
            application = await getApplication(customerId);

            /* ---------------- FI FETCH ---------------- */
            if (waitStatus === "CALLBACK" || waitStatus === "TIMEOUT") {
                console.log("applicationId", waitStatus, applicationId)
                const fiFetchRes = await fiFetch({ applicationId, accessToken });

                if (!fiFetchRes?.success) {
                    application.breHistory.bsaInitiated = false;
                    await application.save();

                    return res.status(400).json({
                        success: false,
                        message: fiFetchRes.message || "FI fetch failed",
                        data: { revert: true }
                    });
                }
            }
        }

        /* ---------------- FINAL STATUS CHECK ---------------- */
        application = await getApplication(customerId);

        if (application?.breHistory?.bsaStatus !== "COMPLETED") {
            return res.status(202).json({
                success: false,
                status: "PENDING",
                message: "Verification is still processing. Please retry after some time."
            });
        }

        /* ---------------- BRE ---------------- */
        const breResponse = await finFactorBreEligibilityCheckv2({ customerId });

        if (!breResponse.success) {
            return res.status(400).json({
                success: false,
                message: breResponse.message
            });
        }

        return res.status(200).json({
            success: true,
            message: breResponse.message,
            data: breResponse.data
        });

    } catch (error) {
        const dateTimeKey = `finfactor_flow_catch_${getISTDateKey()}`;

        // if (application) {
        //     application.externalApiResponseErr =
        //         application.externalApiResponseErr || {};

        //     application.externalApiResponseErr[dateTimeKey] = {
        //         api: "finfactorFetchTransactionDetails",
        //         error: error?.response?.data || error?.message || error,
        //         at: new Date()
        //     };

        //     await application.save();
        // }

        await ApplicationModel.updateOne(
            { _id: application._id },
            {
                $set: {
                    [`externalApiResponseErr.${dateTimeKey}`]: {
                        api: "finfactorFetchTransactionDetails",
                        error: error?.response?.data || error?.message || error,
                        at: new Date()
                    }
                }
            }
        );

        return res.status(
            error?.status || error?.response?.status || 500
        ).json({
            success: false,
            message: error?.message || "Internal server error while fetching bank statement"
        });
    }
};

//digiLockerLogin
export const digiLockerLoginInit = async (req, res) => {
    try {
        const { mobile, email, apply, redirectUrl } = req.body;

        // Validation
        if (!mobile && !email) {
            return res.status(400).json({
                success: false,
                message: "Mobile number or email is required to initialize DigiLocker sign-in"
            });
        }

        // Validate mobile format if provided
        if (mobile) {
            const cleanMobile = mobile.toString().replace(/\D/g, '');

            // Length and prefix check
            if (cleanMobile.length !== 10 || !/^[6-9]\d{9}$/.test(cleanMobile)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid mobile number. Must be 10 digits starting with 6-9"
                });
            }

            // Reject common fake numbers
            const fakeNumbers = [
                '9999999999', '0000000000', '1111111111', '2222222222',
                '3333333333', '4444444444', '5555555555', '6666666666',
                '7777777777', '8888888888', '1234567890', '0123456789'
            ];

            if (fakeNumbers.includes(cleanMobile)) {
                return res.status(400).json({
                    success: false,
                    message: "Please provide a valid, active mobile number"
                });
            }

            // Check for repeating patterns (e.g., 9090909090, 6767676767)
            if (/^(\d{2})\1{4}$/.test(cleanMobile)) {
                return res.status(400).json({
                    success: false,
                    message: "Please provide a valid mobile number"
                });
            }

            // Rate limiting - prevent spam (max 3 attempts in 15 minutes)
            const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
            const recentAttempts = await CustomerModel.countDocuments({
                mobile: cleanMobile,
                digilocker_auth_initiated_at: { $gt: fifteenMinutesAgo }
            });

            if (recentAttempts >= 3) {
                console.log(`[DigiLocker Auth] Rate limit exceeded for mobile: ${cleanMobile}`);
                return res.status(429).json({
                    success: false,
                    message: "Too many attempts. Please try again in 15 minutes.",
                    code: "RATE_LIMIT_EXCEEDED"
                });
            }
        }

        // Validate email format if provided
        if (email) {
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid email format"
                });
            }
        }

        // Check for blacklisted mobile/email
        if (mobile) {
            const blacklistedMobile = await BlacklistModel.findOne({
                type: "MOBILE",
                value: mobile.toString().replace(/\D/g, ''),
                isActive: true,
                $or: [{ expiryAt: null }, { expiryAt: { $gt: new Date() } }]
            });
            if (blacklistedMobile) {
                return res.status(403).json({
                    success: false,
                    message: "This mobile number is not allowed to register",
                    code: "BLACKLISTED_MOBILE"
                });
            }
        }

        // Generate unique request ID for tracking this sign-in attempt
        const requestId = `DL_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        // Build redirect URL with state for callback
        const frontendUrl = process.env.FRONTEND_URL || 'https://quikkred.in';
        // const callbackUrl = redirectUrl || `${frontendUrl}/auth/digilocker/callback`;
        // const redirect_url = redirectUrl || `${frontendUrl}/login?requestId=${requestId}`;
        const redirect_url = apply ? `${frontendUrl}/apply/quick?requestId=${requestId}` : `${frontendUrl}/login?requestId=${requestId}`;


        // Call SurePass DigiLocker Initialize
        const surepassUrl = `${process.env.SUREPASS_URL}/digilocker/initialize`;
        const token = process.env.SUREPASS_ACCESS_TOKEN;

        const payload = {
            data: {
                prefill_options: {
                    mobile_number: mobile || undefined,
                    user_email: email || undefined,
                },
                expiry_minutes: 15,
                send_sms: true,
                send_email: !!email && !mobile,
                verify_phone: true,
                verify_email: false,
                redirect_url: redirect_url,
                skip_main_screen: true,
                signup_flow: true,
                state: requestId
            }
        };

        const headers = {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`,
            "User-Agent": "Quikkred/1.0",
            "Accept": "application/json"
        };

        console.log(`[DigiLocker Auth] Initializing for ${mobile || email}, requestId: ${requestId}`);

        // const apiResponse = await axios.post(surepassUrl, payload, { headers, timeout: 30000 });

        let apiResponse;
        try {
            apiResponse = await callWithRetry(() =>
                axios.post(surepassUrl, payload, { headers, timeout: 30000 })
            );
        } catch (error) {
            const status = error?.response?.status || 502;
            return res.status(status).json({
                success: false,
                message:
                    error?.response?.data?.message ||
                    "Failed to fetch DigiLocker response",
            });
        }

        if (!apiResponse.data?.success || !apiResponse.data?.data?.client_id) {
            console.error("[DigiLocker Auth] SurePass init failed:", apiResponse.data);
            return res.status(400).json({
                success: false,
                message: "Failed to initialize DigiLocker. Please try again.",
                error: apiResponse.data?.message || "Unknown error"
            });
        }

        const clientId = apiResponse.data.data.client_id;
        const digiLockerUrl = apiResponse.data.data.url;

        // Store the pending auth request in a temporary record
        // Check if customer exists
        let customer = await CustomerModel.findOne({
            $or: [
                { mobile: mobile?.toString().replace(/\D/g, '') },
                { email: email?.toLowerCase() }
            ].filter(Boolean)
        });

        if (customer) {
            // Existing customer - update with pending DigiLocker auth
            await CustomerModel.updateOne(
                { _id: customer._id },
                {
                    $set: {
                        digilocker_client_id: clientId,
                        digilocker_request_id: requestId,
                        digilocker_auth_status: "PENDING",
                        digilocker_auth_initiated_at: new Date()
                    }
                }
            );
        } else {
            // Store in temporary collection or use the client_id as reference
            // We'll create the customer when DigiLocker verification completes
            // For now, we'll track via clientId

            const year = new Date().getFullYear();
            const lastCustomer = await CustomerModel.findOne({}).sort({ createdAt: -1 }).select("customerUniqueId");

            let newSequence = 1;
            if (lastCustomer?.customerUniqueId) {
                const lastNum = parseInt(lastCustomer.customerUniqueId.slice(-7), 10);
                newSequence = lastNum + 1;
            }
            const customerUniqueId = `CUST${year}${String(newSequence).padStart(7, "0")}`;

            await CustomerModel.create({
                customerUniqueId: customerUniqueId,
                mobile: mobile ? mobile.toString().replace(/\D/g, '') : undefined,
                email: email ? email.toLowerCase() : undefined,
                digilocker_client_id: clientId,
                digilocker_request_id: requestId,
                digilocker_auth_status: "PENDING",
                digilocker_auth_initiated_at: new Date(),
                role: "CUSTOMER"
            });
        }

        console.log(`[DigiLocker Auth] Initialized successfully. clientId: ${clientId}`);

        return res.status(200).json({
            success: true,
            message: "DigiLocker sign-in initialized. Redirect user to the URL.",
            data: {
                clientId,
                requestId,
                url: digiLockerUrl,
                expiresIn: 15 * 60 // 15 minutes in seconds
            }
        });

    } catch (error) {
        console.error("[DigiLocker Auth] Init error:", error.response?.data || error.message);
        return res.status(500).json({
            success: false,
            message: "Failed to initialize DigiLocker sign-in",
            error: error.response?.data?.message || error.message
        });
    }
};






