import { ApplicationModel } from "../model/applicationModel.js";
import { CustomerModel } from "../model/customerModel.js";
import { LoanModel } from "../model/loanModel.js";
import { DocumentModel } from "../model/documentModel.js";
import { uploadToS3, s3Client, getAuthenticatedUrl } from "../services/s3BucketService.js";
import { CounterModel } from "../model/counterModel.js"
import { retrieveDigilockerDocument } from "../services/verification.js";
import { credBeauro } from "../services/credBeauro.js";
import mongoose from "mongoose";
import { createNotification } from "../utils/notification.js";
import { calculateLoanDetails } from "../utils/loanCalculator.js";
import { credBeauroGlobalFunction, globalFaceLiveness } from "../utils/globalFunction.js";
import { documentsUpload } from "../utils/documentUpload.js";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { sendEmail } from "../services/nodemailer.js";
import { loanApplicationStarted } from "../services/mailTemplate.js";
import { checkDocumentExists } from "../utils/autoVerification.js";
import { autoSetupENachForApplication } from "./upiAutoPayController.js";
import { sendApplicationStatusNotification } from "../services/loanNotificationService.js";
import { LoanProductModel } from "../model/loan_productModel.js";
import { initiateAutoDisbursement } from "../services/autoDisbursementService.js";
import { checkBlacklistSignals } from "../services/contactFraudService.js";
import { analyzeContactFraud } from "../services/contactFraudService.js";



export const createOrUpdateLoanApplication = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        console.log("req.body data", req.body)
        let { customerId, basicDetails, kycDetails, loanDetails, bankDetails, isSubmit } = req.body || {}


        console.log("basicDetails", basicDetails)

        console.log("customerId", { role, customerId, userId })
        if (role === "CUSTOMER") customerId = userId;

        // ---------- VALIDATION ----------
        if (req.missingFields?.length > 0) {
            return res.status(400).json({
                success: false,
                message: `Missing required fields: ${req.missingFields.join(", ")}`
            });
        }


        if (basicDetails?.firstName || basicDetails?.lastName) basicDetails.fullName = `${basicDetails?.firstName || ""} ${basicDetails?.lastName || ""}`.trim();

        // ---------- FETCH CUSTOMER ----------
        let updatedCustomer = await CustomerModel.findById(customerId);

        if (basicDetails && updatedCustomer.isPanVerify && updatedCustomer) {
            basicDetails = {}
        }

        const ALLOWED_BASIC_FIELDS = [
            "firstName", "lastName", "fullName", "gender", "dateOfBirth", "mobile",
            "email", "maritalStatus", "education", "employmentType", "monthlyIncome", "isBasicDetailsFilled",
            "companyName", "currentAddress", "permanentAddress", "city", "state", "pincode",
            "panCard", "aadhaarNumber",
        ];

        const ALLOWED_KYC_FIELDS = [
            "isKycDetailsFilled",
            "panCard", "aadhaarNumber",
        ];

        const ALLOWED_BANK_FIELDS = [
            "accountNumber", "ifscCode", "bankName", "isBankDetailsFilled",
            "accountHolderName", "accountType",
        ];

        const filterFields = (source, allowedFields) => {
            const filtered = {};
            for (const field of allowedFields) {
                if (source && source[field] !== undefined) {
                    filtered[field] = source[field];
                }
            }
            return filtered;
        };

        // ---------- CREATE CUSTOMER ----------
        if (!updatedCustomer) {
            const year = new Date().getFullYear();
            const lastCustomer = await CustomerModel.findOne()
                .sort({ createdAt: -1 })
                .select("customerUniqueId");

            const seq = lastCustomer
                ? parseInt(lastCustomer.customerUniqueId.slice(-7)) + 1
                : 1;

            const customerUniqueId = `CUST${year}${String(seq).padStart(7, "0")}`;

            // updatedCustomer = await CustomerModel.create({
            //     customerUniqueId,
            //     ...basicDetails,
            //     ...kycDetails,
            //     ...bankDetails,
            //     // isSubmit,
            //     // banks: bankDetails ? [bankDetails] : []
            // });

            updatedCustomer = await CustomerModel.create({
                customerUniqueId,
                ...filterFields(basicDetails, ALLOWED_BASIC_FIELDS),
                ...filterFields(kycDetails, ALLOWED_KYC_FIELDS),
                ...filterFields(bankDetails, ALLOWED_BANK_FIELDS),
            });

        }

        // ---------- UPDATE CUSTOMER ----------
        else {
            // updatedCustomer = await CustomerModel.findByIdAndUpdate(
            //     customerId,
            //     {
            //         ...basicDetails,
            //         ...kycDetails,
            //         ...bankDetails,
            //         // isSubmit
            //         // banks: bankDetails ? [bankDetails] : updatedCustomer.banks
            //     },
            //     { new: true }
            // );

            updatedCustomer = await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    ...filterFields(basicDetails, ALLOWED_BASIC_FIELDS),
                    ...filterFields(kycDetails, ALLOWED_KYC_FIELDS),
                    ...filterFields(bankDetails, ALLOWED_BANK_FIELDS),
                },
                { new: true }
            );
        }

        // ---------- LOAN APPLICATION ----------
        let application = await ApplicationModel.findOne({
            customerId: customerId,
        }).sort({ createdAt: -1 });


        if (loanDetails && !application) {

            const requestedLoanAmount = loanDetails.requestedLoanAmount;

            const currentYear = new Date().getFullYear();
            const applicationNumber = `APP${currentYear}${Date.now()}`;
            const random100 = () => Math.floor(Math.random() * 100) + 1;

            // Priority logic
            let priority = "Unknown";
            if (requestedLoanAmount >= 3000 && requestedLoanAmount <= 30000) priority = "Low";
            else if (requestedLoanAmount > 30000 && requestedLoanAmount <= 50000) priority = "Medium";
            else if (requestedLoanAmount > 50000) priority = "High";

            // Calculate loan data
            const { success, message, data } = calculateLoanDetails({ loanAmount: requestedLoanAmount });

            if (!success) {
                return res.status(400).json({
                    success: false,
                    message,
                });
            }

            let applicationData = {
                customerId: updatedCustomer._id,
                disbursementBankAccount: updatedCustomer.banks[0],
                appliedDate: new Date(),
                priority,
                status: "PENDING",
                applicationNumber,
                isDeleted: false,
                // riskScore: random100(),
                // fraudScore: random100(),
                // incomeScore: random100(),
                // ...calculated.data,
                "verificationChecklist.identityVerification.aadhaarVerified": updatedCustomer?.isAadhaarVerify,
                "verificationChecklist.identityVerification.panVerified": updatedCustomer?.isPanVerify,
            };


            //veriable
            applicationData.requestedLoanAmount = data.loanAmount;

            //fixed
            applicationData.interestRate = data.interestRate;
            applicationData.tenure = data.tenure;
            applicationData.tenureUnit = data.tenureUnit;

            //varibale again calculation when bre approved
            applicationData.processingFee = data.processingFee;
            applicationData.gstOnProcessingFee = data.gstOnProcessingFee;
            applicationData.emiAmount = data.emiAmount;
            applicationData.totalInterest = data.totalInterest;
            applicationData.totalRepayment = data.totalRepayment;
            applicationData.netDisbursalAmount = data.netDisbursalAmount;
            applicationData.processingPercent = data.processingPercent;
            applicationData.gstOnProcessingPercent = data.gstOnProcessingPercent;


            application = await ApplicationModel.findOne({
                customerId,
                isSubmit: false
            }).sort({ createdAt: -1 });


            if (!application) {
                application = await ApplicationModel.create(applicationData);
                if (application) {
                    const statusMessage = await sendWhatsApp(updatedCustomer.mobile, "LOAN_APPLICATION_STARTED", { NAME: updatedCustomer.fullName })
                    await sendEmail(loanApplicationStarted(updatedCustomer.email, updatedCustomer.fullName, application.applicationNumber, application.requestedLoanAmount));
                }
            } else {
                application = await ApplicationModel.findByIdAndUpdate(
                    application._id,
                    { $set: applicationData },
                    { new: true }
                );
            }
        }

        // ---------- ALWAYS FETCH LATEST APPLICATION ----------

        if (loanDetails && application) {
            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: { isDeleted: false }
                }
            );
        }

        if (isSubmit) {

            const { panVerified, aadhaarVerified, bankAccountVerified, faceMatchDone } = application.verificationChecklist.identityVerification;
            const isReapply = !!application.previousLoanId;

            if (!panVerified || !aadhaarVerified || !bankAccountVerified || (!faceMatchDone && !isReapply)) {
                return res.status(400).json({
                    success: false,
                    message: "All verification checks must be completed before submitting the application"
                });
            }

            // --- Blacklist Check on Submit ---
            try {
                const blacklistResult = await checkBlacklistSignals(customerId);
                if (blacklistResult.blacklisted) {
                    return res.status(400).json({
                        success: false,
                        message: `Application rejected: customer is blacklisted (${blacklistResult.matches.map(m => m.type).join(", ")})`,
                        blacklistMatches: blacklistResult.matches,
                    });
                }
            } catch (blErr) {
                console.error("[LoanApp] Blacklist check error on submit:", blErr.message);
            }

            // --- Contact Fraud Checks on Submit ---
            try {
                const customerForFraud = await CustomerModel.findById(customerId).select("references");
                const references = customerForFraud?.references || [];

                if (references.length > 0) {
                    const fraudResult = await analyzeContactFraud({
                        customerId,
                        applicationId: application._id,
                        contacts: references.map(r => ({ name: r.name, phone: r.mobile, relationship: r.relationship })),
                    });

                    if (fraudResult.overallRiskScore >= 75) {
                        await ApplicationModel.findByIdAndUpdate(
                            application._id,
                            {
                                $set: {
                                    fraudFlags: {
                                        contactFraudScore: fraudResult.overallRiskScore,
                                        riskLevel: fraudResult.riskLevel,
                                        flagCount: fraudResult.contacts?.reduce((sum, c) => sum + (c.flags?.length || 0), 0) || 0,
                                        ringDetected: fraudResult.networkAnalysis?.ringDetected || false,
                                    }
                                }
                            }
                        );
                        console.log(`[LoanApp] High contact fraud score (${fraudResult.overallRiskScore}) for application ${application._id} — flagged for review`);
                    }
                }
            } catch (cfErr) {
                console.error("[LoanApp] Contact fraud check error on submit:", cfErr.message);
            }

            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: {
                        isSubmit: isSubmit,
                        status: "PENDING_DISBURSED",
                    }
                },
                { new: true, runValidators: true }
            );

            await CustomerModel.findByIdAndUpdate(
                customerId,
                { $set: { isSubmit } }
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
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};

export const createOrUpdateLoanApplicationNew = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        let { customerId, basicDetails, kycDetails, loanDetails, bankDetails, isSubmit } = req.body || {}


        console.log("basicDetails", basicDetails)

        console.log("customerId", { role, customerId, userId })
        if (role === "CUSTOMER") customerId = userId;

        // ---------- VALIDATION ----------
        if (req.missingFields?.length > 0) {
            return res.status(400).json({
                success: false,
                message: `Missing required fields: ${req.missingFields.join(", ")}`
            });
        }


        if (basicDetails?.firstName || basicDetails?.lastName) basicDetails.fullName = `${basicDetails?.firstName || ""} ${basicDetails?.lastName || ""}`.trim();

        // ---------- FETCH CUSTOMER ----------
        let updatedCustomer = await CustomerModel.findById(customerId);

        if (basicDetails && updatedCustomer.isPanVerify && updatedCustomer) {
            basicDetails = {}
        }

        // ---------- CREATE CUSTOMER ----------
        if (!updatedCustomer) {
            const year = new Date().getFullYear();
            const lastCustomer = await CustomerModel.findOne()
                .sort({ createdAt: -1 })
                .select("customerUniqueId");

            const seq = lastCustomer
                ? parseInt(lastCustomer.customerUniqueId.slice(-7)) + 1
                : 1;

            const customerUniqueId = `CUST${year}${String(seq).padStart(7, "0")}`;

            updatedCustomer = await CustomerModel.create({
                customerUniqueId,
                ...basicDetails,
                ...kycDetails,
                ...bankDetails,
                // isSubmit,
                // banks: bankDetails ? [bankDetails] : []
            });
        }

        // ---------- UPDATE CUSTOMER ----------
        else {
            updatedCustomer = await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    ...basicDetails,
                    ...kycDetails,
                    ...bankDetails,
                    // isSubmit
                    // banks: bankDetails ? [bankDetails] : updatedCustomer.banks
                },
                { new: true }
            );
        }

        // ---------- LOAN APPLICATION ----------
        let application = await ApplicationModel.findOne({
            customerId: customerId,
        }).sort({ createdAt: -1 });


        if (loanDetails && loanDetails.productId && !application) {
            const productId = loanDetails.productId;
            console.log("product id", productId)

            const product = await LoanProductModel.findById(productId);
            if (!product) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid product selected"
                });
            }

            // if (!updatedCustomer.banks || !updatedCustomer.banks.length) {
            //     return res.status(400).json({
            //         success: false,
            //         message: "No bank account found"
            //     });
            // }

            let application = await ApplicationModel.findOne({
                customerId,
                isSubmit: false
            }).sort({ createdAt: -1 });

            const currentYear = new Date().getFullYear();
            const applicationNumber = `APP${currentYear}${Date.now()}${Math.floor(Math.random() * 1000)}`;

            /**
             * ===============================
             * NON salaryDate
             * ===============================
             */
            if (product.productName !== "SALARIED_LOAN") {
                const requestedLoanAmount = loanDetails.requestedLoanAmount;

                let priority = "Low";
                if (requestedLoanAmount > 30000 && requestedLoanAmount <= 50000) priority = "Medium";
                else if (requestedLoanAmount > 50000) priority = "High";

                if (
                    requestedLoanAmount < product.minAmount ||
                    requestedLoanAmount > product.maxAmount
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `Loan amount must be between ₹${product.minAmount} and ₹${product.maxAmount}`
                    });
                }

                const { success, message, data } = calculateLoanDetails({
                    loanAmount: requestedLoanAmount,
                    interestRate: product.dailyInterestRate,
                    processingFee: product.processingFee,
                    gst: product.gst,
                    tenure: product.tenure,
                });

                if (!success) {
                    return res.status(400).json({ success: false, message });
                }

                const applicationData = {
                    customerId: updatedCustomer._id,
                    disbursementBankAccount: updatedCustomer.banks[0],
                    appliedDate: new Date(),
                    priority,
                    status: "PENDING",
                    applicationNumber,
                    isDeleted: false,
                    productId,
                    productName: product.productName,
                    requestedLoanAmount: data.loanAmount,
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
                    gstOnProcessingPercent: data.gstOnProcessingPercent,
                    "verificationChecklist.identityVerification.aadhaarVerified": updatedCustomer?.isAadhaarVerify,
                    "verificationChecklist.identityVerification.panVerified": updatedCustomer?.isPanVerify
                };

                if (!application) {
                    application = await ApplicationModel.create(applicationData);

                    await sendWhatsApp(updatedCustomer.mobile, "LOAN_APPLICATION_STARTED", {
                        NAME: updatedCustomer.fullName
                    });

                    await sendEmail(
                        loanApplicationStarted(
                            updatedCustomer.email,
                            updatedCustomer.fullName,
                            application.applicationNumber,
                            application.requestedLoanAmount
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

            /**
             * ===============================
             * salaryDate
             * ===============================
             */
            else {
                if (!application) {
                    await ApplicationModel.create({
                        customerId: updatedCustomer._id,
                        disbursementBankAccount: updatedCustomer.banks[0] || {},
                        appliedDate: new Date(),
                        priority: "Low",
                        status: "PENDING",
                        applicationNumber,
                        isDeleted: false,
                        productId,
                        productName: product.productName,
                        requestedLoanAmount: loanDetails.requestedLoanAmount,
                        "verificationChecklist.identityVerification.aadhaarVerified": updatedCustomer?.isAadhaarVerify,
                        "verificationChecklist.identityVerification.panVerified": updatedCustomer?.isPanVerify
                    });
                }
            }
        }

        // ---------- ALWAYS FETCH LATEST APPLICATION ----------

        if (loanDetails && application) {
            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: { isDeleted: false }
                }
            );
        }

        if (isSubmit) {

            const { panVerified, aadhaarVerified, bankAccountVerified, faceMatchDone } = application.verificationChecklist.identityVerification;
            const isReapply = !!application.previousLoanId;

            if (!panVerified || !aadhaarVerified || !bankAccountVerified || (!faceMatchDone && !isReapply)) {
                return res.status(400).json({
                    success: false,
                    message: "All verification checks must be completed before submitting the application"
                });
            }

            // --- Blacklist Check on Submit ---
            try {
                const blacklistResult = await checkBlacklistSignals(customerId);
                if (blacklistResult.blacklisted) {
                    return res.status(400).json({
                        success: false,
                        message: `Application rejected: customer is blacklisted (${blacklistResult.matches.map(m => m.type).join(", ")})`,
                        blacklistMatches: blacklistResult.matches,
                    });
                }
            } catch (blErr) {
                console.error("[LoanApp] Blacklist check error on submit:", blErr.message);
            }

            // --- Contact Fraud Checks on Submit ---
            try {
                const customerForFraud = await CustomerModel.findById(customerId).select("references");
                const references = customerForFraud?.references || [];

                if (references.length > 0) {
                    const fraudResult = await analyzeContactFraud({
                        customerId,
                        applicationId: application._id,
                        contacts: references.map(r => ({ name: r.name, phone: r.mobile, relationship: r.relationship })),
                    });

                    if (fraudResult.overallRiskScore >= 75) {
                        await ApplicationModel.findByIdAndUpdate(
                            application._id,
                            {
                                $set: {
                                    fraudFlags: {
                                        contactFraudScore: fraudResult.overallRiskScore,
                                        riskLevel: fraudResult.riskLevel,
                                        flagCount: fraudResult.contacts?.reduce((sum, c) => sum + (c.flags?.length || 0), 0) || 0,
                                        ringDetected: fraudResult.networkAnalysis?.ringDetected || false,
                                    }
                                }
                            }
                        );
                        console.log(`[LoanApp] High contact fraud score (${fraudResult.overallRiskScore}) for application ${application._id} — flagged for review`);
                    }
                }
            } catch (cfErr) {
                console.error("[LoanApp] Contact fraud check error on submit:", cfErr.message);
            }

            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: {
                        isSubmit: isSubmit,
                        status: "PENDING_DISBURSED",
                    }
                },
                { new: true, runValidators: true }
            );

            await CustomerModel.findByIdAndUpdate(
                customerId,
                { $set: { isSubmit } }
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
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};



export const createNewApplication = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        let { customerId, loanAmount, bankDetails } = req.body;

        if (role === "CUSTOMER") {
            customerId = userId;
        };

        // -------- BASIC VALIDATION --------
        if (!loanAmount) {
            return res.status(400).json({
                success: false,
                message: "loanAmount is required"
            });
        }

        if (!bankDetails) {
            return res.status(400).json({
                success: false,
                message: "bankDetails is required"
            });
        }

        // Validate bank details required fields
        const missing = [];
        if (!bankDetails.bankName) missing.push("bankName");
        if (!bankDetails.accountNumber) missing.push("accountNumber");
        if (!bankDetails.ifscCode) missing.push("ifscCode");
        if (!bankDetails.accountHolderName) missing.push("accountHolderName");

        if (missing.length) {
            return res.status(400).json({
                success: false,
                message: `Missing bank fields: ${missing.join(", ")}`
            });
        }

        // -------- FIND CUSTOMER --------
        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found"
            });
        };

        if (customer?.breRejectPullAfter) {
            const now = new Date();
            const breRejectDate = new Date(customer.breRejectPullAfter);

            if (isNaN(breRejectDate.getTime())) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid breRejectPullAfter date",
                });
            }

            if (now < breRejectDate) {
                return res.status(400).json({
                    success: false,
                    message: "You have to apply new loan after 60 days",
                });
            }
        }


        if (customer) {
            // -------- CHECK RECENT REJECTED APPLICATION (rate limit: 1 per 24 hours) --------
            const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
            const recentRejectedApp = await ApplicationModel.findOne({
                customerId: customer._id,
                status: "REJECTED",
                isDeleted: { $ne: true },
                createdAt: { $gte: oneDayAgo }
            });

            if (recentRejectedApp) {
                return res.status(400).json({
                    success: false,
                    message: "Your previous application was rejected. Please try again after 24 hours.",
                    applicationNumber: recentRejectedApp.applicationNumber,
                });
            }

            // -------- CHECK ONGOING APPLICATION (FIXED: use status instead of disbursementStatus) --------
            const checkOngoingApplication = await ApplicationModel.findOne({
                customerId: customer._id,
                status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
                isDeleted: { $ne: true }
            });

            if (checkOngoingApplication) {
                return res.status(400).json({
                    success: false,
                    message: "You already have an ongoing application",
                    applicationNumber: checkOngoingApplication.applicationNumber,
                    applicationStatus: checkOngoingApplication.status
                });
            }

            // -------- CHECK ACTIVE LOAN --------
            const checkOngoingLoan = await LoanModel.findOne({
                customerId: customer._id,
                status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
                isDeleted: { $ne: true }
            });

            if (checkOngoingLoan) {
                return res.status(400).json({
                    success: false,
                    message: "You already have an ongoing Loan",
                    loanNumber: checkOngoingLoan.loanNumber,
                    loanStatus: checkOngoingLoan.status
                });
            }

            // -------- REAPPLY ELIGIBILITY CHECK --------
            // Check if customer has closed loan (returning customer)
            const hasClosedLoan = await LoanModel.findOne({
                customerId: customer._id,
                status: "CLOSED",
                isDeleted: { $ne: true }
            });

            if (hasClosedLoan) {
                // Check if customer has problematic history (needs approval)
                const hasProblematicHistory = await LoanModel.findOne({
                    customerId: customer._id,
                    $or: [
                        { status: { $in: ["WRITTEN_OFF", "SETTLED"] } },
                        { dpd: { $gt: 90 } }
                    ],
                    isDeleted: { $ne: true }
                });

                // If has problematic history, must be approved for reapply
                if (hasProblematicHistory && !customer.reapply?.isEligible) {
                    return res.status(400).json({
                        success: false,
                        message: "Admin approval required to reapply due to previous loan history. Please contact support.",
                        requiresApproval: true
                    });
                }
            }

        }

        // -------- PRIORITY BASED ON LOAN AMOUNT --------
        let priority = "Unknown";
        if (loanAmount >= 3000 && loanAmount <= 30000) priority = "Low";
        else if (loanAmount > 30000 && loanAmount <= 50000) priority = "Medium";
        else if (loanAmount > 50000) priority = "High";

        // -------- LOAN CALCULATION --------
        const calculated = calculateLoanDetails({ loanAmount });
        if (!calculated.success) {
            return res.status(400).json({
                success: false,
                message: calculated.message
            });
        }

        // -------- APPLICATION NUMBER GENERATE --------
        const currentYear = new Date().getFullYear();
        const applicationNumber = `APP${currentYear}${Date.now()}`;

        // Random score function
        const random100 = () => Math.floor(Math.random() * 100) + 1;

        // --- Blacklist Check ---
        try {
            const blacklistResult = await checkBlacklistSignals(customerId);
            if (blacklistResult.blacklisted) {
                return res.status(400).json({
                    success: false,
                    message: `Application rejected: customer is blacklisted (${blacklistResult.matches.map(m => m.type).join(", ")})`,
                    blacklistMatches: blacklistResult.matches,
                });
            }
        } catch (blErr) {
            console.error("[LoanApp] Blacklist check error on createNewApplication:", blErr.message);
        }

        // -------- APPLICATION DATA --------
        const applicationData = {
            customerId,
            applicationNumber,
            priority,
            requestedLoanAmount: calculated.data.loanAmount,
            interestRate: calculated.data.interestRate,
            tenure: calculated.data.tenure,
            tenureUnit: calculated.data.tenureUnit,
            emiAmount: calculated.data.emiAmount,
            totalInterest: calculated.data.totalInterest,
            totalRepayment: calculated.data.totalPayableAmount,
            netDisbursalAmount: calculated.data.netDisbursalAmount,
            processingFee: calculated.data.processingFee,
            gstOnProcessingFee: calculated.data.gstOnProcessingFee,
            disbursementBankAccount: bankDetails,
            status: "PENDING",
            isSubmit: true,
            riskScore: random100(),
            fraudScore: random100(),
            incomeScore: random100(),
            "verificationChecklist.identityVerification.aadhaarVerified": customer.isAadhaarVerify,
            "verificationChecklist.identityVerification.panVerified": customer.isPanVerify
        };

        // -------- CREATE APPLICATION --------
        const application = await ApplicationModel.create(applicationData);

        // --- Contact Fraud Checks ---
        try {
            const references = customer?.references || [];

            if (references.length > 0) {
                const fraudResult = await analyzeContactFraud({
                    customerId,
                    applicationId: application._id,
                    contacts: references.map(r => ({ name: r.name, phone: r.mobile, relationship: r.relationship })),
                });

                if (fraudResult.overallRiskScore >= 75) {
                    await ApplicationModel.findByIdAndUpdate(
                        application._id,
                        {
                            $set: {
                                fraudFlags: {
                                    contactFraudScore: fraudResult.overallRiskScore,
                                    riskLevel: fraudResult.riskLevel,
                                    flagCount: fraudResult.contacts?.reduce((sum, c) => sum + (c.flags?.length || 0), 0) || 0,
                                    ringDetected: fraudResult.networkAnalysis?.ringDetected || false,
                                }
                            }
                        }
                    );
                    console.log(`[LoanApp] High contact fraud score (${fraudResult.overallRiskScore}) for application ${application._id} — flagged for review`);
                }
            }
        } catch (cfErr) {
            console.error("[LoanApp] Contact fraud check error on createNewApplication:", cfErr.message);
        }

        return res.status(200).json({
            success: true,
            message: "New loan application created successfully",
            data: {
                applicationId: application._id,
                applicationNumber: application.applicationNumber,
                loanAmount: application.approvedLoanAmount || application.requestedLoanAmount,
                priority
            }
        });

    } catch (error) {
        console.log("Create New Application Error:", error);
        return res.status(500).json({
            success: false,
            message: "Server error"
        });
    }
};



// old
// export const getLoanApplication = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         const {
//             page: pageStr = "1",
//             limit: limitStr = "10",
//             search,
//             status,
//             customerId,
//             priority,
//             startDate,
//             endDate
//         } = req.query;

//         if (!userId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Unauthorized user"
//             });
//         }

//         /* ---------------- Pagination ---------------- */
//         const page = Math.max(parseInt(pageStr, 10) || 1, 1);
//         const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
//         const skip = (page - 1) * limit;

//         /* ---------------- Base Filters ---------------- */
//         const filters = { isDeleted: false };

//         if (role === "CUSTOMER") {
//             filters.customerId = userId;
//         } else if (customerId) {
//             filters.customerId = customerId;
//         }

//         if (status) filters.status = status;
//         if (priority) filters.priority = priority;

//         /* ---------------- Date Filter ---------------- */
//         if (startDate || endDate) {
//             filters.createdAt = {};
//             if (startDate) {
//                 filters.createdAt.$gte = new Date(startDate);
//             }
//             if (endDate) {
//                 const end = new Date(endDate);
//                 end.setHours(23, 59, 59, 999);
//                 filters.createdAt.$lte = end;
//             }
//         }

//         /* ---------------- Search Filter (Optimized for DocumentDB) ---------------- */
//         let customerIdsFromSearch = null;

//         if (search && search.trim()) {
//             const searchTerm = search.trim();
//             // Escape special regex characters for safety
//             const escapedSearch = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

//             // Check if search looks like exact match patterns (faster queries)
//             const isExactLoanNumber = /^[A-Z]{2,5}\d+$/i.test(searchTerm);
//             const isExactMobile = /^\d{10}$/.test(searchTerm);

//             if (isExactLoanNumber) {
//                 // Direct indexed lookup for loan/application number
//                 filters.$or = [
//                     { loanNumber: searchTerm.toUpperCase() },
//                     { applicationNumber: searchTerm.toUpperCase() }
//                 ];
//             } else if (isExactMobile) {
//                 // Search by mobile - first find customers, then applications
//                 const customers = await CustomerModel
//                     .find({ mobile: searchTerm })
//                     .select("_id")
//                     .lean({ virtuals: false });

//                 if (customers.length > 0) {
//                     customerIdsFromSearch = customers.map(c => c._id);
//                     filters.customerId = { $in: customerIdsFromSearch };
//                 } else {
//                     // No customers found with this mobile
//                     return res.status(200).json({
//                         success: true,
//                         message: "Loan applications fetched successfully",
//                         pagination: { total: 0, page, limit, totalPages: 0 },
//                         data: []
//                     });
//                 }
//             } else {
//                 // General search - use regex but optimize with parallel queries
//                 const regex = { $regex: escapedSearch, $options: "i" };

//                 // Run customer search and application field search in parallel
//                 const [customers, directMatches] = await Promise.all([
//                     CustomerModel
//                         .find({
//                             $or: [
//                                 { fullName: regex },
//                                 { email: regex },
//                                 { customerUniqueId: regex }
//                             ]
//                         })
//                         .select("_id")
//                         .limit(500)
//                         .lean({ virtuals: false }),

//                     // Quick check if search matches application fields directly
//                     ApplicationModel
//                         .find({
//                             ...filters,
//                             $or: [
//                                 { loanNumber: regex },
//                                 { applicationNumber: regex }
//                             ]
//                         })
//                         .select("_id")
//                         .limit(100)
//                         .lean({ virtuals: false })
//                 ]);

//                 const customerIds = customers.map(c => c._id);
//                 const directAppIds = directMatches.map(a => a._id);

//                 // Build optimized $or - prefer $in over multiple regex
//                 const searchConditions = [];

//                 if (directAppIds.length > 0) {
//                     searchConditions.push({ _id: { $in: directAppIds } });
//                 } else {
//                     // Fallback to regex if no direct matches
//                     searchConditions.push(
//                         { loanNumber: regex },
//                         { applicationNumber: regex }
//                     );
//                 }

//                 if (customerIds.length > 0) {
//                     searchConditions.push({ customerId: { $in: customerIds } });
//                 }

//                 if (searchConditions.length > 0) {
//                     filters.$or = searchConditions;
//                 }
//             }
//         }

//         /* ---------------- Field Projection (Object-based for DocumentDB) ---------------- */
//         const projection = {
//             applicationNumber: 1,
//             loanNumber: 1,
//             netDisbursalAmount: 1,
//             customerId: 1,
//             cibilScore: 1,
//             riskScore: 1,
//             fraudScore: 1,
//             incomeScore: 1,
//             requestedLoanAmount: 1,
//             approvedLoanAmount: 1,
//             tenure: 1,
//             tenureUnit: 1,
//             emiAmount: 1,
//             purpose: 1,
//             status: 1,
//             priority: 1,
//             assignedTo: 1,
//             disbursementBankAccount: 1,
//             disbursementDate: 1,
//             disbursedAt: 1,
//             disbursementStatus: 1,
//             disbursementUTR: 1,
//             disbursementTransactionId: 1,
//             disbursementMethod: 1,
//             processingFee: 1,
//             gstOnProcessingFee: 1,
//             totalInterest: 1,
//             totalRepayment: 1,
//             interestRate: 1,
//             createdAt: 1,
//             // E-Mandate/Autopay fields
//             autopayStatus: 1,
//             razorpaySubscriptionId: 1,
//             autopayAuthenticatedDate: 1
//         };

//         if (role !== "CUSTOMER") {
//             projection["verificationChecklist.identityVerification"] = 1;
//         }

//         /* ---------------- Populate Config ---------------- */
//         const populateConfig = [
//             { path: "customerId", select: "fullName email mobile" }
//         ];

//         // Only add assignedTo populate for non-customers
//         if (role !== "CUSTOMER") {
//             populateConfig.push({ path: "assignedTo", select: "fullName email mobile" });
//         }

//         /* ---------------- Query Execution (Optimized) ---------------- */
//         // Use Promise.all for parallel execution
//         const [applications, totalCount] = await Promise.all([
//             ApplicationModel
//                 .find(filters)
//                 .select(projection)
//                 .populate(populateConfig)
//                 .sort({ createdAt: -1 })
//                 .skip(skip)
//                 .limit(limit)
//                 .lean({ virtuals: false }),

//             // Count query - simpler filter for better performance if possible
//             ApplicationModel.countDocuments(filters)
//         ]);

//         /* ---------------- Response ---------------- */
//         return res.status(200).json({
//             success: true,
//             message: "Loan applications fetched successfully",
//             pagination: {
//                 total: totalCount,
//                 page,
//                 limit,
//                 totalPages: Math.ceil(totalCount / limit)
//             },
//             data: applications
//         });

//     } catch (error) {
//         console.error("getLoanApplication error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }
// };


//new optimize

// export const getLoanApplication = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         const {
//             page: pageStr = "1",
//             limit: limitStr = "10",
//             search,
//             status,
//             customerId,
//             priority,
//             startDate,
//             endDate
//         } = req.query;

//         if (!userId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Unauthorized user"
//             });
//         }

//         /* ---------------- Pagination ---------------- */
//         const page = Math.max(parseInt(pageStr, 10) || 1, 1);
//         const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
//         const skip = (page - 1) * limit;

//         /* ---------------- Build Query Filter ---------------- */
//         const filter = { isDeleted: false };

//         if (role === "CUSTOMER") {
//             filter.customerId = new mongoose.Types.ObjectId(userId);
//         } else if (customerId) {
//             filter.customerId = new mongoose.Types.ObjectId(customerId);
//         }

//         if (status) filter.status = status;
//         if (priority) filter.priority = priority;

//         // Date filter with IST timezone
//         if (startDate || endDate) {
//             filter.createdAt = {};
//             if (startDate) {
//                 const startUTC = new Date(startDate + "T00:00:00+05:30");
//                 filter.createdAt.$gte = startUTC;
//             }
//             if (endDate) {
//                 const endUTC = new Date(endDate + "T23:59:59.999+05:30");
//                 filter.createdAt.$lte = endUTC;
//             }
//         }

//         /* ---------------- Search Logic (DocumentDB compatible) ---------------- */
//         if (search && search.trim()) {
//             const searchTerm = search.trim();

//             const isExactLoanNumber = /^[A-Z]{2,5}\d+$/i.test(searchTerm);
//             const isExactMobile = /^\d{10}$/.test(searchTerm);

//             if (isExactLoanNumber) {
//                 filter.$or = [
//                     { loanNumber: searchTerm.toUpperCase() },
//                     { applicationNumber: searchTerm.toUpperCase() }
//                 ];
//             } else if (isExactMobile) {
//                 // Pre-query customers collection to find matching customer IDs
//                 const CustomerModel = mongoose.model("Customer");
//                 const matchingCustomers = await CustomerModel.find(
//                     { mobile: searchTerm },
//                     { _id: 1 }
//                 ).lean();
//                 const customerIds = matchingCustomers.map(c => c._id);
//                 if (customerIds.length > 0) {
//                     filter.customerId = { ...filter.customerId, $in: customerIds };
//                 } else {
//                     // No customers match — return empty result immediately
//                     return res.status(200).json({
//                         success: true,
//                         message: "Loan applications fetched successfully",
//                         pagination: { total: 0, page, limit, totalPages: 0 },
//                         data: []
//                     });
//                 }
//             } else {
//                 const upperSearch = searchTerm.toUpperCase();
//                 // Pre-query customers by name/email/uniqueId
//                 const CustomerModel = mongoose.model("Customer");
//                 const matchingCustomers = await CustomerModel.find(
//                     {
//                         $or: [
//                             { fullName: { $regex: searchTerm, $options: "i" } },
//                             { email: { $regex: searchTerm, $options: "i" } },
//                             { customerUniqueId: { $regex: searchTerm, $options: "i" } }
//                         ]
//                     },
//                     { _id: 1 }
//                 ).lean();
//                 const customerIds = matchingCustomers.map(c => c._id);

//                 const orConditions = [
//                     { loanNumber: { $regex: `^${upperSearch}`, $options: "i" } },
//                     { applicationNumber: { $regex: `^${upperSearch}`, $options: "i" } }
//                 ];
//                 if (customerIds.length > 0) {
//                     orConditions.push({ customerId: { $in: customerIds } });
//                 }
//                 filter.$or = orConditions;
//             }
//         }

//         /* ---------------- Select Fields ---------------- */
//         const selectFields = [
//             "applicationNumber", "loanNumber", "netDisbursalAmount", "customerId",
//             "cibilScore", "riskScore", "fraudScore", "incomeScore",
//             "requestedLoanAmount", "approvedLoanAmount", "tenure", "tenureUnit",
//             "emiAmount", "purpose", "status", "priority", "assignedTo",
//             "disbursementBankAccount", "disbursementDate", "disbursedAt",
//             "disbursementStatus", "disbursementUTR", "disbursementTransactionId",
//             "disbursementMethod", "processingFee", "gstOnProcessingFee",
//             "totalInterest", "totalRepayment", "interestRate", "createdAt",
//             "autopayStatus", "razorpaySubscriptionId", "autopayAuthenticatedDate"
//         ];
//         if (role !== "CUSTOMER") {
//             selectFields.push("verificationChecklist.identityVerification");
//         }

//         /* ---------------- Populate Config ---------------- */
//         const populateFields = [
//             { path: "customerId", select: "fullName email mobile" }
//         ];
//         if (role !== "CUSTOMER") {
//             populateFields.push({ path: "assignedTo", select: "fullName email mobile" });
//         }

//         /* ---------------- Execute Query + Count in Parallel ---------------- */
//         const [applications, totalCount] = await Promise.all([
//             ApplicationModel.find(filter)
//                 .select(selectFields.join(" "))
//                 .populate(populateFields)
//                 .sort({ createdAt: -1 })
//                 .skip(skip)
//                 .limit(limit)
//                 .lean(),
//             ApplicationModel.countDocuments(filter)
//         ]);

//         /* ---------------- Response (Unchanged Format) ---------------- */
//         return res.status(200).json({
//             success: true,
//             message: "Loan applications fetched successfully",
//             pagination: {
//                 total: totalCount,
//                 page,
//                 limit,
//                 totalPages: Math.ceil(totalCount / limit)
//             },
//             data: applications
//         });

//     } catch (error) {
//         console.error("getLoanApplication error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }
// };







// FINAL: DocumentDB optimized getLoanApplication (IMPROVED SEARCH)
// export const getLoanApplication = async (req, res) => {
//   try {
//     const { role, _id: userId } = req.user;
//     const {
//       page: pageStr = "1",
//       limit: limitStr = "10",
//       search,
//       status,
//       customerId,
//       priority,
//       startDate,
//       endDate
//     } = req.query;

//     if (!userId) {
//       return res.status(400).json({
//         success: false,
//         message: "Unauthorized user"
//       });
//     }

//     /* ---------------- Pagination ---------------- */
//     const page = Math.max(parseInt(pageStr, 10) || 1, 1);
//     const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
//     const skip = (page - 1) * limit;

//     /* ---------------- Base Filter ---------------- */
//     const filter = { isDeleted: false };

//     if (role === "CUSTOMER") {
//       filter.customerId = new mongoose.Types.ObjectId(userId);
//     } else if (customerId) {
//       filter.customerId = new mongoose.Types.ObjectId(customerId);
//     }

//     if (status) filter.status = status;
//     if (priority) filter.priority = priority;

//     /* ---------------- Date Filter (IST) ---------------- */
//     // Helper: convert DD-MM-YYYY to YYYY-MM-DD
//     const formatDate = (dateStr) => {
//       if (!dateStr || dateStr === "undefined" || dateStr === "null") return null;
//       if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) {
//         const [dd, mm, yyyy] = dateStr.split("-");
//         return `${yyyy}-${mm}-${dd}`;
//       }
//       return dateStr;
//     };

//     if (startDate || endDate) {
//       filter.createdAt = {};

//       const formattedStart = formatDate(startDate);
//       if (formattedStart) {
//         const startUTC = new Date(formattedStart + "T00:00:00+05:30");
//         if (!isNaN(startUTC.getTime())) {
//           filter.createdAt.$gte = startUTC;
//         }
//       }

//       const formattedEnd = formatDate(endDate);
//       if (formattedEnd) {
//         const endUTC = new Date(formattedEnd + "T23:59:59.999+05:30");
//         if (!isNaN(endUTC.getTime())) {
//           filter.createdAt.$lte = endUTC;
//         }
//       }

//       if (Object.keys(filter.createdAt).length === 0) {
//         delete filter.createdAt;
//       }
//     }

//     /* ---------------- Search Logic (OPTIMIZED) ---------------- */
//     if (search?.trim()) {
//       const searchTerm = search.trim();
//       const upperSearch = searchTerm.toUpperCase();

//       const isExactLoan = /^[A-Z]{2,5}\d+$/i.test(searchTerm);
//       const isDigitsOnly = /^\d+$/.test(searchTerm);

//       /* ---- Loan / Application Number ---- */
//       if (isExactLoan) {
//         filter.$or = [
//           { loanNumber: upperSearch },
//           { applicationNumber: upperSearch }
//         ];
//       }

//       /* ---- Mobile Number (digits only) ---- */
//       else if (isDigitsOnly) {
//         // Search exact mobile and prefix mobile
//         const customers = await CustomerModel.find(
//           {
//             $or: [
//               { mobile: searchTerm },                      // exact match (fast, uses index)
//               { mobile: { $regex: `^${searchTerm}` } }     // prefix match (uses index)
//             ]
//           },
//           { _id: 1 }
//         ).limit(20).lean();

//         if (!customers.length) {
//           return emptyResponse(res, page, limit);
//         }

//         filter.customerId = { $in: customers.map(c => c._id) };
//       }

//       /* ---- Name / Email / Customer ID ---- */
//       else {
//         // Capitalize first letter of each word to match stored format
//         // e.g. "jha" => "Jha", "rahul sharma" => "Rahul|Sharma"
//         const words = searchTerm.split(/\s+/).filter(Boolean);
//         const capitalizedWords = words.map(w =>
//           w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
//         );

//         // Build customer search conditions
//         const customerConditions = [];

//         // Exact first name / last name match (fast - uses index)
//         if (words.length === 1) {
//           const capitalized = capitalizedWords[0];
//           customerConditions.push({ firstName: capitalized });
//           customerConditions.push({ lastName: capitalized });
//         }

//         // Name regex search (matches partial/full name)
//         const nameRegex = capitalizedWords.join("|");
//         customerConditions.push({ fullName: { $regex: nameRegex } });

//         // Email/customerUniqueId prefix search
//         customerConditions.push({ email: { $regex: `^${searchTerm}`, $options: "i" } });
//         customerConditions.push({ customerUniqueId: { $regex: `^${searchTerm}`, $options: "i" } });

//         const customers = await CustomerModel.find(
//           { $or: customerConditions },
//           { _id: 1 }
//         ).limit(50).lean();

//         const orConditions = [
//           { applicationNumber: { $regex: `^${upperSearch}` } }
//         ];

//         if (customers.length) {
//           orConditions.push({
//             customerId: { $in: customers.map(c => c._id) }
//           });
//         }

//         filter.$or = orConditions;
//       }
//     }

//     /* ---------------- Fields ---------------- */
//     const selectFields = [
//       "applicationNumber",
//       "loanNumber",
//       "netDisbursalAmount",
//       "customerId",
//       "requestedLoanAmount",
//       "approvedLoanAmount",
//       "emiAmount",
//       "tenure",
//       "tenureUnit",
//       "purpose",
//       "status",
//       "priority",
//       "assignedTo",
//       "createdAt",
//       "autopayStatus"
//     ];

//     if (role !== "CUSTOMER") {
//       selectFields.push("verificationChecklist.identityVerification");
//     }

//     /* ---------------- Populate ---------------- */
//     const populateFields = [
//       { path: "customerId", select: "fullName email mobile" }
//     ];

//     if (role !== "CUSTOMER") {
//       populateFields.push({
//         path: "assignedTo",
//         select: "fullName email mobile"
//       });
//     }

//     /* ---------------- Execute Queries ---------------- */
//     // Run both queries in parallel for speed
//     const [applications, totalCount] = await Promise.all([
//       ApplicationModel.find(filter)
//         .select(selectFields.join(" "))
//         .populate(populateFields)
//         .sort({ createdAt: -1 })
//         .skip(skip)
//         .limit(limit)
//         .lean(),

//       // Use estimatedDocumentCount when no filter (much faster)
//       // Otherwise use countDocuments
//       (!search && !status && !priority && !startDate && !endDate && !customerId && role !== "CUSTOMER")
//         ? ApplicationModel.estimatedDocumentCount()
//         : ApplicationModel.countDocuments(filter)
//     ]);

//     return res.status(200).json({
//       success: true,
//       message: "Loan applications fetched successfully",
//       pagination: {
//         total: totalCount,
//         page,
//         limit,
//         totalPages: Math.ceil(totalCount / limit)
//       },
//       data: applications
//     });

//   } catch (error) {
//     console.error("getLoanApplication error:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Internal server error"
//     });
//   }
// };

// /* ---------------- Empty Response Helper ---------------- */
// function emptyResponse(res, page, limit) {
//   return res.status(200).json({
//     success: true,
//     message: "Loan applications fetched successfully",
//     pagination: {
//       total: 0,
//       page,
//       limit,
//       totalPages: 0
//     },
//     data: []
//   });
// }

// export const getLoanApplication = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;

//         const {
//             page: pageStr = "1",
//             limit: limitStr = "10",
//             status,
//             customerId,
//             applicationNumber,     // ✅ added
//             priority,
//             startDate,
//             endDate,
//             email,
//             fullName,
//             firstName,
//             lastName,
//             mobile,
//             search
//         } = req.query;

//         if (!userId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Unauthorized user"
//             });
//         }

//         /* ---------------- Helpers ---------------- */
//         const escapeRegex = (str = "") =>
//             str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

//         const formatDate = (dateStr) => {
//             if (!dateStr || dateStr === "undefined" || dateStr === "null") return null;
//             if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) {
//                 const [dd, mm, yyyy] = dateStr.split("-");
//                 return `${yyyy}-${mm}-${dd}`;
//             }
//             return dateStr;
//         };

//         /* ---------------- Pagination ---------------- */
//         const page = Math.max(parseInt(pageStr, 10) || 1, 1);
//         const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
//         const skip = (page - 1) * limit;

//         /* ---------------- Base Filter ---------------- */
//         const filter = { isDeleted: false };

//         /* ---------------- applicationNumber (PREFIX MATCH) ---------------- */
//         if (applicationNumber) {
//             filter.applicationNumber = new RegExp(
//                 "^" + escapeRegex(applicationNumber),
//                 "i"
//             );
//         }

//         /* ---------------- Role / Customer Filter ---------------- */
//         if (role === "CUSTOMER") {
//             filter.customerId = new mongoose.Types.ObjectId(String(userId));
//         } else if (customerId) {
//             filter.customerId = new mongoose.Types.ObjectId(String(customerId));
//         }



//         if (status) filter.status = status;
//         if (priority) filter.priority = priority;

//         /* ---------------- Date Filter (IST) ---------------- */
//         if (startDate || endDate) {
//             filter.createdAt = {};

//             const formattedStart = formatDate(startDate);
//             if (formattedStart) {
//                 const startUTC = new Date(formattedStart + "T00:00:00+05:30");
//                 if (!isNaN(startUTC.getTime())) filter.createdAt.$gte = startUTC;
//             }

//             const formattedEnd = formatDate(endDate);
//             if (formattedEnd) {
//                 const endUTC = new Date(formattedEnd + "T23:59:59.999+05:30");
//                 if (!isNaN(endUTC.getTime())) filter.createdAt.$lte = endUTC;
//             }

//             if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
//         }

//         /* ---------------- Field-wise Customer Search ---------------- */
//         const hasFieldSearch =
//             email || fullName || firstName || lastName || mobile;

//         if (hasFieldSearch) {
//             const customerQuery = {};

//             if (email) customerQuery.email = new RegExp("^" + escapeRegex(email), "i");
//             if (fullName) customerQuery.fullName = new RegExp("^" + escapeRegex(fullName), "i");
//             if (firstName) customerQuery.firstName = new RegExp("^" + escapeRegex(firstName), "i");
//             if (lastName) customerQuery.lastName = new RegExp("^" + escapeRegex(lastName), "i");
//             if (mobile) customerQuery.mobile = new RegExp("^" + escapeRegex(mobile));

//             const customers = await CustomerModel
//                 .find(customerQuery, { _id: 1 })
//                 .limit(50)
//                 .lean();

//             if (!customers.length) {
//                 return res.status(200).json({
//                     success: true,
//                     message: "Loan applications fetched successfully",
//                     pagination: { total: 0, page, limit, totalPages: 0 },
//                     data: []
//                 });
//             }

//             filter.customerId = { $in: customers.map(c => c._id) };
//         }

//         /* ---------------- GLOBAL SEARCH (DocumentDB SAFE) ---------------- */
//         if (search && String(search).trim()) {
//             const searchRegex = new RegExp("^" + escapeRegex(search.trim()), "i");

//             const matchedCustomers = await CustomerModel
//                 .find(
//                     {
//                         $or: [
//                             { fullName: searchRegex },
//                             { firstName: searchRegex },
//                             { lastName: searchRegex },
//                             { email: searchRegex },
//                             { mobile: searchRegex }
//                         ]
//                     },
//                     { _id: 1 }
//                 )
//                 .limit(50)
//                 .lean();

//             const customerIds = matchedCustomers.map(c => c._id);

//             filter.$or = [
//                 { applicationNumber: searchRegex },
//                 { loanNumber: searchRegex },
//                 { status: searchRegex },
//                 { priority: searchRegex },
//                 ...(customerIds.length
//                     ? [{ customerId: { $in: customerIds } }]
//                     : [])
//             ];
//         }

//         /* ---------------- Select & Populate ---------------- */
//         const selectFields =
//             "applicationNumber loanNumber netDisbursalAmount customerId requestedLoanAmount approvedLoanAmount emiAmount tenure tenureUnit purpose status priority assignedTo createdAt autopayStatus" +
//             (role !== "CUSTOMER"
//                 ? " verificationChecklist.identityVerification"
//                 : "");

//         const populateFields = [
//             {
//                 path: "customerId",
//                 select: "fullName firstName lastName email mobile"
//             }
//         ];

//         if (role !== "CUSTOMER") {
//             populateFields.push({
//                 path: "assignedTo",
//                 select: "fullName email mobile"
//             });
//         }

//         /* ---------------- Execute Query ---------------- */
//         const [applications, totalCount] = await Promise.all([
//             ApplicationModel.find(filter)
//                 .select(selectFields)
//                 .populate(populateFields)
//                 .sort({ createdAt: -1 })
//                 .skip(skip)
//                 .limit(limit)
//                 .lean(),
//             ApplicationModel.countDocuments(filter)
//         ]);

//         return res.status(200).json({
//             success: true,
//             message: "Loan applications fetched successfully",
//             pagination: {
//                 total: totalCount,
//                 page,
//                 limit,
//                 totalPages: Math.ceil(totalCount / limit)
//             },
//             data: applications
//         });
//     } catch (error) {
//         console.error("getLoanApplication test error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }
// }



export const getLoanApplication = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;

        const {
            page: pageStr = "1",
            limit: limitStr = "10",
            status,
            applicationNumber,
            priority,
            startDate,
            endDate,
            mobile,
            email,                 // ✅ ADDED
            customerUniqueId,
            search,
            applicationType,       // "NEW" | "REAPPLY" | undefined (all)
            customerId
        } = req.query;

        if (!userId) {
            return res.status(400).json({
                success: false,
                message: "Unauthorized user"
            });
        }

        /* ---------------- Helpers ---------------- */
        const escapeRegex = (str = "") =>
            str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        const formatDate = (dateStr) => {
            if (!dateStr || dateStr === "undefined" || dateStr === "null") return null;
            if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) {
                const [dd, mm, yyyy] = dateStr.split("-");
                return `${yyyy}-${mm}-${dd}`;
            }
            return dateStr;
        };

        /* ---------------- Pagination ---------------- */
        const page = Math.max(parseInt(pageStr, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
        const skip = (page - 1) * limit;

        /* ---------------- Base Filter ---------------- */
        const filter = { isDeleted: false };

        /* ---------------- Role Filter ---------------- */
        if (role === "CUSTOMER") {
            filter.customerId = new mongoose.Types.ObjectId(String(userId));
        } else if (customerId) {
            filter.customerId = customerId;
        }

        /* ---------------- Status / Priority ---------------- */
        if (status) filter.status = status;
        if (priority) filter.priority = priority;

        /* ---------------- Application Type (NEW vs REAPPLY) ---------------- */
        if (applicationType === "REAPPLY") {
            filter.applicationSource = "REAPPLY";
        } else if (applicationType === "NEW") {
            filter.applicationSource = { $ne: "REAPPLY" };
        }

        /* ---------------- Application Number (exact + prefix + contains) ---------------- */
        if (applicationNumber) {
            const escaped = escapeRegex(applicationNumber);
            filter.$or = [
                { applicationNumber },
                { applicationNumber: { $regex: `^${escaped}`, $options: "i" } },
                { applicationNumber: { $regex: escaped, $options: "i" } }
            ];
        }

        /* ---------------- Date Filter (IST) ---------------- */
        if (startDate || endDate) {
            filter.createdAt = {};

            const formattedStart = formatDate(startDate);
            if (formattedStart) {
                filter.createdAt.$gte = new Date(formattedStart + "T00:00:00+05:30");
            }

            const formattedEnd = formatDate(endDate);
            if (formattedEnd) {
                filter.createdAt.$lte = new Date(formattedEnd + "T23:59:59.999+05:30");
            }

            if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
        }

        /* ---------------- Customer Filters (mobile / email / customerUniqueId) ---------------- */
        if (mobile || email || customerUniqueId) {
            const customerOr = [];

            if (mobile) {
                const escapedMobile = escapeRegex(mobile);
                customerOr.push(
                    { mobile },
                    { mobile: { $regex: `^${escapedMobile}` } },
                    { mobile: { $regex: escapedMobile } }
                );
            }

            if (email) {
                const escapedEmail = escapeRegex(email);
                customerOr.push(
                    { email },
                    { email: { $regex: `^${escapedEmail}`, $options: "i" } },
                    { email: { $regex: escapedEmail, $options: "i" } }
                );
            }

            if (customerUniqueId) {
                const escapedCuid = escapeRegex(customerUniqueId);
                customerOr.push(
                    { customerUniqueId },
                    { customerUniqueId: { $regex: `^${escapedCuid}`, $options: "i" } },
                    { customerUniqueId: { $regex: escapedCuid, $options: "i" } }
                );
            }

            const customers = await CustomerModel.find(
                { $or: customerOr },
                { _id: 1 }
            )
                .limit(50)
                .lean();

            if (!customers.length) {
                return res.status(200).json({
                    success: true,
                    message: "Loan applications fetched successfully",
                    pagination: { total: 0, page, limit, totalPages: 0 },
                    data: []
                });
            }

            filter.customerId = { $in: customers.map(c => c._id) };
        }

        /* ---------------- GLOBAL SEARCH (email added) ---------------- */
        if (search && String(search).trim()) {
            const escaped = escapeRegex(search.trim());
            const searchRegex = new RegExp(escaped, "i");

            const matchedCustomers = await CustomerModel.find(
                {
                    $or: [
                        { fullName: searchRegex },
                        { firstName: searchRegex },
                        { lastName: searchRegex },
                        { mobile: searchRegex },
                        { email: searchRegex },            // ✅ ADDED
                        { customerUniqueId: searchRegex }
                    ]
                },
                { _id: 1 }
            )
                .limit(50)
                .lean();

            const customerIds = matchedCustomers.map(c => c._id);

            // 2️⃣ Apply search on applications
            filter.$or = [
                { applicationNumber: searchRegex },
                { loanNumber: searchRegex },
                ...(customerIds.length
                    ? [{ customerId: { $in: customerIds } }]
                    : [])
            ];
        }


        /* ---------------- Select & Populate ---------------- */
        const selectFields =
            "applicationNumber loanNumber netDisbursalAmount customerId requestedLoanAmount approvedLoanAmount emiAmount tenure tenureUnit purpose status disbursementStatus priority assignedTo createdAt autopayStatus previousLoanId applicationSource" +
            (role !== "CUSTOMER"
                ? " verificationChecklist.identityVerification"
                : "");

        const populateFields = [
            {
                path: "customerId",
                select: "fullName email mobile customerUniqueId"
            }
        ];

        if (role !== "CUSTOMER") {
            populateFields.push({
                path: "assignedTo",
                select: "fullName email mobile"
            });
        }

        /* ---------------- Execute Query ---------------- */
        const [applications, totalCount] = await Promise.all([
            ApplicationModel.find(filter)
                .select(selectFields)
                .populate(populateFields)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            ApplicationModel.countDocuments(filter)
        ]);

        return res.status(200).json({
            success: true,
            message: "Loan applications fetched successfully",
            pagination: {
                total: totalCount,
                page,
                limit,
                totalPages: Math.ceil(totalCount / limit)
            },
            data: applications
        });

    } catch (error) {
        console.error("getLoanApplication error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

export const getLoanApplicationTest = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;

        const {
            page: pageStr = "1",
            limit: limitStr = "10",
            status,
            applicationNumber,
            priority,
            startDate,
            endDate,
            mobile,
            email,
            customerUniqueId,
            search,
            applicationType
        } = req.query;

        if (!userId) {
            return res.status(400).json({
                success: false,
                message: "Unauthorized user"
            });
        }

        /* ---------- Helpers ---------- */
        const escapeRegex = (str = "") =>
            str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        const formatDate = (dateStr) => {
            if (!dateStr || dateStr === "undefined" || dateStr === "null") return null;
            if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) {
                const [dd, mm, yyyy] = dateStr.split("-");
                return `${yyyy}-${mm}-${dd}`;
            }
            return dateStr;
        };

        /* ---------- Pagination ---------- */
        const page = Math.max(parseInt(pageStr, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(limitStr, 10) || 10, 1), 100);
        const skip = (page - 1) * limit;

        /* ---------- Base Match ---------- */
        const matchStage = { isDeleted: false };

        if (role === "CUSTOMER") {
            matchStage.customerId = new mongoose.Types.ObjectId(String(userId));
        }

        if (status) matchStage.status = status;
        if (priority) matchStage.priority = priority;

        if (applicationType === "REAPPLY") {
            matchStage.applicationSource = "REAPPLY";
        } else if (applicationType === "NEW") {
            matchStage.applicationSource = { $ne: "REAPPLY" };
        }

        if (applicationNumber) {
            const escaped = escapeRegex(applicationNumber);
            matchStage.$or = [
                { applicationNumber },
                { applicationNumber: { $regex: `^${escaped}`, $options: "i" } },
                { applicationNumber: { $regex: escaped, $options: "i" } }
            ];
        }

        if (startDate || endDate) {
            matchStage.createdAt = {};
            const formattedStart = formatDate(startDate);
            const formattedEnd = formatDate(endDate);

            if (formattedStart) {
                matchStage.createdAt.$gte = new Date(formattedStart + "T00:00:00+05:30");
            }
            if (formattedEnd) {
                matchStage.createdAt.$lte = new Date(formattedEnd + "T23:59:59.999+05:30");
            }
        }

        /* ---------- Pipeline ---------- */
        const pipeline = [
            { $match: matchStage },

            // join customer
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customerId",
                },
            },
            { $unwind: "$customerId" },

            // join assigned user (only for staff)
            ...(role !== "CUSTOMER"
                ? [
                    {
                        $lookup: {
                            from: "users",
                            localField: "assignedTo",
                            foreignField: "_id",
                            as: "assignedToUser",
                        },
                    },
                    {
                        $unwind: {
                            path: "$assignedToUser",
                            preserveNullAndEmptyArrays: true,
                        },
                    },
                ]
                : []),

            /* ---------- Search + Customer Filters ---------- */
            ...(mobile || email || customerUniqueId || search
                ? [
                    {
                        $match: {
                            $or: [
                                ...(mobile
                                    ? [
                                        { "customerId.mobile": mobile },
                                        {
                                            "customerId.mobile": {
                                                $regex: escapeRegex(mobile),
                                            },
                                        },
                                    ]
                                    : []),
                                ...(email
                                    ? [
                                        {
                                            "customerId.email": {
                                                $regex: escapeRegex(email),
                                                $options: "i",
                                            },
                                        },
                                    ]
                                    : []),
                                ...(customerUniqueId
                                    ? [
                                        {
                                            "customerId.customerUniqueId": {
                                                $regex: escapeRegex(customerUniqueId),
                                                $options: "i",
                                            },
                                        },
                                    ]
                                    : []),
                                ...(search
                                    ? [
                                        {
                                            applicationNumber: {
                                                $regex: escapeRegex(search),
                                                $options: "i",
                                            },
                                        },
                                        {
                                            loanNumber: {
                                                $regex: escapeRegex(search),
                                                $options: "i",
                                            },
                                        },
                                        {
                                            "customerId.fullName": {
                                                $regex: escapeRegex(search),
                                                $options: "i",
                                            },
                                        },
                                        {
                                            "customerId.mobile": {
                                                $regex: escapeRegex(search),
                                            },
                                        },
                                        {
                                            "customerId.email": {
                                                $regex: escapeRegex(search),
                                                $options: "i",
                                            },
                                        },
                                    ]
                                    : []),
                            ],
                        },
                    },
                ]
                : []),

            /* ---------- Sorting ---------- */
            { $sort: { createdAt: -1 } },

            /* ---------- Facet for pagination + count ---------- */
            {
                $facet: {
                    data: [
                        { $skip: skip },
                        { $limit: limit },
                        {
                            $project: {
                                applicationNumber: 1,
                                loanNumber: 1,
                                netDisbursalAmount: 1,
                                requestedLoanAmount: 1,
                                approvedLoanAmount: 1,
                                emiAmount: 1,
                                tenure: 1,
                                tenureUnit: 1,
                                purpose: 1,
                                status: 1,
                                priority: 1,
                                createdAt: 1,
                                autopayStatus: 1,
                                applicationSource: 1,
                                verificationChecklist: {
                                    $ifNull: [
                                        {
                                            identityVerification:
                                                "$verificationChecklist.identityVerification",
                                        },
                                        {},
                                    ],
                                },
                                customerId: {
                                    _id: "$customerId._id",
                                    fullName: "$customerId.fullName",
                                    email: "$customerId.email",
                                    mobile: "$customerId.mobile",
                                    customerUniqueId: "$customerId.customerUniqueId",
                                },
                                assignedTo:
                                    role !== "CUSTOMER"
                                        ? {
                                            _id: "$assignedToUser._id",
                                            fullName: "$assignedToUser.fullName",
                                            email: "$assignedToUser.email",
                                            mobile: "$assignedToUser.mobile",
                                        }
                                        : "$$REMOVE",
                            },
                        },
                    ],
                    total: [{ $count: "count" }],
                },
            },
        ];

        const result = await ApplicationModel.aggregate(pipeline);

        const data = result[0].data;
        const total = result[0].total[0]?.count || 0;

        return res.status(200).json({
            success: true,
            message: "Loan applications fetched successfully",
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit)
            },
            data
        });
    } catch (error) {
        console.error("getLoanApplication error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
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
        const customerSelectField = "fullName gender email mobile dateOfBirth employmentType companyName designation monthlyIncome currentAddress permanentAddress workExperienceYears panCard isPanVerify aadhaarNumber isAadhaarVerify panResponse aadhaarResponse aadhaarImage references";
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


        //modify — fetch BRE + BSA decision data
        const breData = await ApplicationModel.findOne(filters)
            .select("breHistory externalApiResponse.breResponse.response.output_data.rules_output externalApiResponse.breReprocessResponse.response.output_data.rules_output externalApiResponse.bsaTobre")
            .lean();

        const firstBreResponse = breData?.externalApiResponse?.breReprocessResponse?.response?.output_data?.rules_output?.final_decision || null;
        const secondBreResponse = breData?.externalApiResponse?.breResponse?.response?.output_data?.rules_output?.final_decision || null;

        //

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


        // modify — attach BRE/BSA decision data
        application.finalDecision = firstBreResponse || secondBreResponse || null;
        application.breHistory = breData?.breHistory || null;
        application.breDecisionDetails = {
            breResponse: breData?.externalApiResponse?.breResponse?.response?.output_data?.rules_output || null,
            breReprocessResponse: breData?.externalApiResponse?.breReprocessResponse?.response?.output_data?.rules_output || null,
            bsaTobre: breData?.externalApiResponse?.bsaTobre || null,
        };
        //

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


export const updateLoanApplication = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        const { applicationId } = req.params;
        const updateData = req.body || {};

        if (!applicationId) {
            return res.status(400).json({ success: false, message: "Application ID is required" });
        }

        // const foundApplication = await ApplicationModel.findById(applicationId);
        const foundApplication = await ApplicationModel.findById(applicationId)
            .populate({
                path: "customerId",
                select: "references"
            });

        if (!foundApplication) {
            return res.status(404).json({ success: false, message: "Application not found" });
        }

        if (updateData?.status?.toUpperCase() === "APPROVED") {

            const references = foundApplication?.customerId?.references || [];

            // if (!Array.isArray(references) || references.length === 0) {
            //     return res.status(400).json({
            //         success: false,
            //         message: "No references found. Please add and verify references."
            //     });
            // }

            // --- Blacklist Check ---
            try {
                const blacklistResult = await checkBlacklistSignals(foundApplication.customerId._id || foundApplication.customerId);
                if (blacklistResult.blacklisted) {
                    return res.status(400).json({
                        success: false,
                        message: `Application auto-rejected: customer is blacklisted (${blacklistResult.matches.map(m => m.type).join(", ")})`,
                        blacklistMatches: blacklistResult.matches,
                    });
                }
            } catch (blErr) {
                console.error("[LoanApp] Blacklist check error (non-blocking):", blErr.message);
            }

            // --- Contact Fraud Analysis ---
            try {
                if (references.length > 0) {
                    const fraudResult = await analyzeContactFraud({
                        customerId: foundApplication.customerId._id || foundApplication.customerId,
                        applicationId,
                        contacts: references.map(r => ({ name: r.name, phone: r.mobile, relationship: r.relationship })),
                    });
                    if (fraudResult.overallRiskScore >= 75) {
                        // Flag but don't auto-reject — let manual review decide
                        updateData.fraudFlags = {
                            contactFraudScore: fraudResult.overallRiskScore,
                            riskLevel: fraudResult.riskLevel,
                            flagCount: fraudResult.contacts?.reduce((sum, c) => sum + (c.flags?.length || 0), 0) || 0,
                            ringDetected: fraudResult.networkAnalysis?.ringDetected || false,
                        };
                        console.log(`[LoanApp] High contact fraud score (${fraudResult.overallRiskScore}) for application ${applicationId} — flagged for review`);
                    }
                }
            } catch (cfErr) {
                console.error("[LoanApp] Contact fraud check error (non-blocking):", cfErr.message);
            }

            const checklist =
                foundApplication?.verificationChecklist?.identityVerification;

            if (!checklist) {
                return res.status(400).json({
                    success: false,
                    message: "Verification checklist is missing."
                });
            }

            const {
                panVerified, aadhaarVerified,
                bankAccountVerified,
                faceMatchDone, brePulled,
            } = checklist;



            const missingFields = [];

            // const isReapply = !!application.previousLoanId;

            const isReapply = !!foundApplication.previousLoanId;

            if (!panVerified) missingFields.push("PAN not verified");
            if (!aadhaarVerified) missingFields.push("Aadhaar not verified");
            if (!bankAccountVerified) missingFields.push("Bank account not verified");
            // if (!agreementSigned) missingFields.push("Agreement not signed");
            if (!faceMatchDone && !isReapply) missingFields.push("Face match not completed");
            if (!brePulled) missingFields.push("bre not pulled");

            if (missingFields.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: `Please complete the following verifications: ${missingFields.join(", ")}`
                });
            }

            // const hasVerifiedReference = references.some(ref => ref?.verified === true);

            // if (!hasVerifiedReference) {
            //     return res.status(400).json({
            //         success: false,
            //         message: "At least one reference must be verified."
            //     });
            // }

        }

        // ===== Base Objects =====
        const updateQuery = {};
        const pushQuery = {};

        // ===== 1️⃣ Normal Fields =====
        // Exclude nested/special fields that are handled separately
        const excludedFields = [
            "internalNotes",
            "documents",
            "statusHistory",
            "verificationChecklist",
            "identityVerification",
            "addressVerification",
            "employmentVerification",
            "bankVerification",
            "creditBureauCheck",
            "referenceVerification"
        ];

        for (const [key, value] of Object.entries(updateData)) {
            if (!excludedFields.includes(key)) {
                updateQuery[key] = value;
            }
        }


        // ===== 2️⃣ Append Array Fields (Push new entries) =====
        if (updateData.internalNotes) {
            const notesArray = Array.isArray(updateData.internalNotes)
                ? updateData.internalNotes
                : [updateData.internalNotes];

            pushQuery.internalNotes = {
                $each: notesArray.map(note => ({
                    ...note,
                    addedAt: note.addedAt || new Date(),
                    addedBy: note.addedBy || userId,
                })),
            };
        }

        if (updateData.documents) {
            const docsArray = Array.isArray(updateData.documents)
                ? updateData.documents
                : [updateData.documents];
            pushQuery.documents = { $each: docsArray };
        }

        if (updateData.statusHistory) {
            const statusArray = Array.isArray(updateData.statusHistory)
                ? updateData.statusHistory
                : [updateData.statusHistory];
            pushQuery.statusHistory = { $each: statusArray };
        }

        if (updateData?.status) {
            const historyEntry = {
                status: updateData.status,
                timestamp: new Date(),
                changedBy: userId,
                remarks: updateData.remarks || "",
            };
            if (!pushQuery.statusHistory) {
                pushQuery.statusHistory = { $each: [historyEntry] };
            }

            // 🔧 FIX: Auto-set isSubmit = true when status is PENDING_DISBURSED
            // This ensures disbursement can proceed (disbursement requires isSubmit = true)
            const statusUpper = updateData.status.toUpperCase();
            if (statusUpper === "PENDING_DISBURSED" || statusUpper === "APPROVED" || statusUpper === "REJECTED") {
                updateQuery.isSubmit = true;
            }
        }

        // ===== 3️⃣ Merge verificationChecklist using dot notation (only updates specific fields) =====
        if (updateData.verificationChecklist) {
            const newChecklist = updateData.verificationChecklist;

            // Use dot notation for each nested field to avoid replacing entire object
            for (const [subKey, subVal] of Object.entries(newChecklist)) {
                if (subVal && typeof subVal === 'object') {
                    // For nested objects like identityVerification, addressVerification, etc.
                    for (const [field, value] of Object.entries(subVal)) {
                        // Handle deeper nested objects like manualFaceVerify
                        if (value && typeof value === 'object' && !Array.isArray(value)) {
                            for (const [nestedField, nestedValue] of Object.entries(value)) {
                                updateQuery[`verificationChecklist.${subKey}.${field}.${nestedField}`] = nestedValue;
                            }
                        } else {
                            updateQuery[`verificationChecklist.${subKey}.${field}`] = value;
                        }
                    }
                } else {
                    updateQuery[`verificationChecklist.${subKey}`] = subVal;
                }
            }
        }

        // ===== 4️⃣ Merge verification sub-fields if directly sent (using dot notation) =====
        const verificationSubFields = [
            'identityVerification',
            'addressVerification',
            'employmentVerification',
            'bankVerification',
            'creditBureauCheck',
            'referenceVerification'
        ];

        for (const subField of verificationSubFields) {
            if (updateData?.[subField] && typeof updateData[subField] === 'object') {
                for (const [field, value] of Object.entries(updateData[subField])) {
                    // Handle nested objects like manualFaceVerify with deeper dot notation
                    if (value && typeof value === 'object' && !Array.isArray(value)) {
                        for (const [nestedField, nestedValue] of Object.entries(value)) {
                            updateQuery[`verificationChecklist.${subField}.${field}.${nestedField}`] = nestedValue;
                        }
                    } else {
                        updateQuery[`verificationChecklist.${subField}.${field}`] = value;
                    }
                }
            }
        }

        // ===== 4.1 Sync Customer verification fields =====
        const customerUpdateQuery = {};

        // Get identityVerification data from either nested or direct format
        const identityData = updateData?.verificationChecklist?.identityVerification || updateData?.identityVerification;

        if (identityData) {
            if (identityData.panVerified !== undefined) {
                customerUpdateQuery.isPanVerify = identityData.panVerified;
                // If PAN is unmarked, set isKycDetailsFilled to false
                if (identityData.panVerified === false) {
                    customerUpdateQuery.isKycDetailsFilled = false;
                }
            }
            if (identityData.aadhaarVerified !== undefined) {
                customerUpdateQuery.isAadhaarVerify = identityData.aadhaarVerified;
                // If Aadhaar is unmarked, set isKycDetailsFilled to false
                if (identityData.aadhaarVerified === false) {
                    customerUpdateQuery.isKycDetailsFilled = false;
                }
            }
            if (identityData.bankAccountVerified !== undefined) {
                customerUpdateQuery.isBankVerify = identityData.bankAccountVerified;
                // If bank account is unmarked, only update bank-related fields
                if (identityData.bankAccountVerified === false) {
                    customerUpdateQuery.isBankDetailsFilled = false;

                    // Update all banks pennyDropStatus to PENDING
                    const customerId = foundApplication.customerId._id || foundApplication.customerId;
                    await CustomerModel.updateOne(
                        { _id: customerId },
                        { $set: { "banks.$[elem].pennyDropStatus": "PENDING" } },
                        { arrayFilters: [{ "elem.pennyDropStatus": "VERIFIED" }] }
                    );
                }
            }
            if (identityData.faceMatchDone !== undefined) {
                customerUpdateQuery.isFaceMatchDone = identityData.faceMatchDone;
                // If face match is unmarked, set isKycDetailsFilled to false
                if (identityData.faceMatchDone === false) {
                    customerUpdateQuery.isKycDetailsFilled = false;

                    // Also update customer's manualFaceVerify.isVerified to false
                    customerUpdateQuery["manualFaceVerify.isVerified"] = false;

                    // Update application's manualFaceVerify.isVerified to false
                    updateQuery["verificationChecklist.identityVerification.manualFaceVerify.isVerified"] = false;

                    // Update profile document status to PENDING
                    const customerId = foundApplication.customerId._id || foundApplication.customerId;
                    const customer = await CustomerModel.findById(customerId).select("manualFaceVerify.faceDoc profile");
                    const customerFaceDocId = customer?.manualFaceVerify?.faceDoc || customer?.profile;
                    if (customerFaceDocId) {
                        await DocumentModel.findByIdAndUpdate(customerFaceDocId, {
                            $set: { status: "PENDING" }
                        });
                    }

                    // Also update application's faceDoc status
                    const appFaceDocId = foundApplication?.verificationChecklist?.identityVerification?.manualFaceVerify?.faceDoc;
                    if (appFaceDocId) {
                        await DocumentModel.findByIdAndUpdate(appFaceDocId, {
                            $set: { status: "PENDING" }
                        });
                    }
                }
            }
            // Handle manualFaceVerify.isVerified
            if (identityData.manualFaceVerify?.isVerified !== undefined) {
                // Update manualFaceVerify.isVerified in application
                updateQuery["verificationChecklist.identityVerification.manualFaceVerify.isVerified"] = identityData.manualFaceVerify.isVerified;

                // Also update customer's manualFaceVerify.isVerified
                customerUpdateQuery["manualFaceVerify.isVerified"] = identityData.manualFaceVerify.isVerified;

                // If manual face verify is unmarked, set isKycDetailsFilled to false
                if (identityData.manualFaceVerify.isVerified === false) {
                    customerUpdateQuery.isKycDetailsFilled = false;
                    customerUpdateQuery.isFaceMatchDone = false;

                    // Also set faceMatchDone to false in application
                    updateQuery["verificationChecklist.identityVerification.faceMatchDone"] = false;

                    // Update profile document status to PENDING (from application)
                    const faceDocId = foundApplication?.verificationChecklist?.identityVerification?.manualFaceVerify?.faceDoc;
                    if (faceDocId) {
                        await DocumentModel.findByIdAndUpdate(faceDocId, {
                            $set: { status: "PENDING" }
                        });
                    }

                    // Also update customer's profile document status to PENDING
                    const customerId = foundApplication.customerId._id || foundApplication.customerId;
                    const customer = await CustomerModel.findById(customerId).select("manualFaceVerify.faceDoc profile");
                    const customerFaceDocId = customer?.manualFaceVerify?.faceDoc || customer?.profile;
                    if (customerFaceDocId) {
                        await DocumentModel.findByIdAndUpdate(customerFaceDocId, {
                            $set: { status: "PENDING" }
                        });
                    }
                }
            }
        }

        // Update customer if there are verification changes
        if (Object.keys(customerUpdateQuery).length > 0 && foundApplication.customerId) {
            const customerId = foundApplication.customerId._id || foundApplication.customerId;
            await CustomerModel.findByIdAndUpdate(customerId, { $set: customerUpdateQuery });
        }

        // ===== 5️⃣ Assignment Logic =====
        if (updateData.assignedTo) {
            updateQuery.assignedTo = updateData.assignedTo;
            updateQuery.assignedBy = userId;
            updateQuery.assignedAt = new Date();
        }

        // ===== 6️⃣ Audit Fields =====
        updateQuery.lastModifiedBy = userId;
        updateQuery.updatedAt = new Date();

        // ===== 7️⃣ Build Final MongoDB Query =====
        const finalQuery = { $set: updateQuery };
        if (Object.keys(pushQuery).length > 0) {
            finalQuery.$push = {};
            for (const [k, v] of Object.entries(pushQuery)) finalQuery.$push[k] = v;
        }

        // ===== 8️⃣ File Upload Handling =====
        const files = req.files || {};
        const uploadTasks = [];

        const generateDocumentId = async () => {
            const year = new Date().getFullYear();
            const counter = await CounterModel.findOneAndUpdate(
                { name: "documents" },
                { $inc: { seq: 1 } },
                { new: true, upsert: true }
            );
            return `DOC${year}${String(counter.seq).padStart(7, "0")}`;
        };

        const uploadAndSaveDocument = async (file, type, name) => {
            const documentId = await generateDocumentId();
            const documentData = await uploadToS3(file, type, foundApplication.customerId);

            const existingDoc = await DocumentModel.findOne({
                applicationId: foundApplication._id,
                documentType: type,
            });

            let savedData;
            if (existingDoc) {
                savedData = await DocumentModel.findByIdAndUpdate(
                    existingDoc._id,
                    { $set: { s3Key: documentData.key, s3URL: documentData.url } },
                    { new: true }
                );
            } else {
                const documentDetails = new DocumentModel({
                    documentId,
                    customerId: foundApplication.customerId,
                    applicationId,
                    s3Bucket: process.env.AWS_BUCKET_NAME,
                    s3Key: documentData.key,
                    s3URL: documentData.url,
                    s3Region: process.env.AWS_REGION,
                    documentType: type,
                    documentCategory: "LOAN_DOCUMENT",
                });
                savedData = await documentDetails.save();
            }

            return {
                documentId: savedData._id,
                documentType: savedData.documentType,
                documentName: name,
                uploadedAt: savedData.createdAt,
            };
        };

        // Upload files (PAN, Aadhaar, Photo, etc.)
        if (files?.pan?.length) uploadTasks.push(uploadAndSaveDocument(files.pan[0], "PAN_CARD", "pan"));
        if (files?.aadhaarFront?.length)
            uploadTasks.push(uploadAndSaveDocument(files.aadhaarFront[0], "AADHAAR_FRONT", "aadhaarFront"));
        if (files?.aadhaarBack?.length)
            uploadTasks.push(uploadAndSaveDocument(files.aadhaarBack[0], "AADHAAR_BACK", "aadhaarBack"));
        if (files?.photo?.length)
            uploadTasks.push(uploadAndSaveDocument(files.photo[0], "PHOTO", "photo"));
        if (files?.salarySlip?.length)
            uploadTasks.push(uploadAndSaveDocument(files.salarySlip[0], "SALARY_SLIP", "salarySlip"));

        const documents = uploadTasks.length ? await Promise.all(uploadTasks) : [];

        // ===== 9️⃣ Merge Uploaded Docs Into Application =====
        if (documents.length > 0) {
            const appDocs = [...(foundApplication.documents || [])];
            for (const newDoc of documents) {
                const index = appDocs.findIndex(d => d.documentType === newDoc.documentType);
                if (index > -1) appDocs[index] = { ...appDocs[index], ...newDoc };
                else appDocs.push(newDoc);
            }
            await ApplicationModel.updateOne({ _id: foundApplication._id }, { $set: { documents: appDocs } });
        }


        // ===== 🔟 Final Application Update =====
        const updatedApplication = await ApplicationModel.findByIdAndUpdate(
            applicationId,
            finalQuery,
            { new: true, runValidators: true }
        );

        // ===== 11️⃣ Notification =====
        if (updatedApplication && Object.keys(updateData).length > 0) {
            // Generate user-friendly message
            const formatNotificationMessage = (data) => {
                const messages = [];

                if (data.status) {
                    messages.push(`Status changed to ${data.status}`);
                }
                if (data.internalNotes) {
                    const note = Array.isArray(data.internalNotes)
                        ? data.internalNotes[0]?.note
                        : data.internalNotes?.note;
                    if (note) messages.push(`Note added: ${note}`);
                }
                if (data.assignedTo) {
                    messages.push("Application reassigned");
                }
                if (data.approvedLoanAmount) {
                    messages.push(`Approved amount: ₹${data.approvedLoanAmount}`);
                }
                if (data.verificationChecklist || data.identityVerification) {
                    messages.push("Verification details updated");
                }
                if (data.documents) {
                    messages.push("Documents updated");
                }

                return messages.length > 0
                    ? `Application updated successfully. ${messages.join(". ")}`
                    : "Application updated successfully";
            };

            const payload = {
                userId,
                applicationId: updatedApplication._id,
                customerId: updatedApplication.customerId || null,
                type: "APPLICATION_UPDATE",
                title: "Application Updated",
                message: formatNotificationMessage(updateData),
            };
            await createNotification(payload);
        }

        // Send notification for status changes (Email + WhatsApp)
        if (updateData?.status) {
            const statusUpper = updateData.status.toUpperCase();
            const additionalData = {};

            // Add additional data based on status
            if (statusUpper === 'HOLD') {
                additionalData.holdReason = updateData.holdReason || updateData.remarks || 'Additional verification required';
                additionalData.actionRequired = updateData.actionRequired;
            }
            if (statusUpper === 'REJECTED') {
                additionalData.rejectionReason = updateData.rejectionReason || updateData.remarks || 'Did not meet eligibility criteria';
            }

            try {
                await sendApplicationStatusNotification(applicationId, statusUpper, additionalData);
            } catch (notifError) {
                console.error("[ApplicationUpdate] Notification error:", notifError.message);
            }
        }

        if (updatedApplication && updateData?.status?.toUpperCase() === "APPROVED") {
            // E-NACH setup is already triggered above via notification service
            // WhatsApp is also handled by notification service

            // Auto-setup E-NACH/E-Mandate when application is approved
            // This will create Razorpay subscription and send authorization link via SMS, Email, and WhatsApp
            try {
                const customerId = foundApplication.customerId?._id || foundApplication.customerId;
                console.log(`[E-NACH] Initiating auto-setup for approved application: ${applicationId}`);

                const enachResult = await autoSetupENachForApplication(
                    applicationId,
                    customerId,
                    userId
                );

                if (enachResult.success) {
                    console.log(`[E-NACH] ✅ Auto-setup completed for application: ${applicationId}`);
                } else {
                    console.warn(`[E-NACH] ⚠️ Auto-setup failed for application: ${applicationId} - ${enachResult.message}`);
                }
            } catch (enachError) {
                // Log error but don't fail the approval - E-NACH can be set up manually later
                console.error(`[E-NACH] ❌ Error during auto-setup for application: ${applicationId}`, enachError.message);
            }
        }

        // Also trigger E-NACH setup for PENDING_DISBURSED if not already set up
        // This handles cases where E-NACH wasn't set during APPROVED or application went directly to PENDING_DISBURSED
        if (updatedApplication && updateData?.status?.toUpperCase() === "PENDING_DISBURSED") {
            // Check if E-NACH is already set up
            if (!updatedApplication.razorpaySubscriptionId) {
                try {
                    const customerId = foundApplication.customerId?._id || foundApplication.customerId;
                    console.log(`[E-NACH] Initiating auto-setup for PENDING_DISBURSED application: ${applicationId}`);

                    const enachResult = await autoSetupENachForApplication(
                        applicationId,
                        customerId,
                        userId
                    );

                    if (enachResult.success) {
                        console.log(`[E-NACH] ✅ Auto-setup completed for PENDING_DISBURSED application: ${applicationId}`);
                    } else {
                        console.warn(`[E-NACH] ⚠️ Auto-setup failed for PENDING_DISBURSED application: ${applicationId} - ${enachResult.message}`);
                    }
                } catch (enachError) {
                    console.error(`[E-NACH] ❌ Error during auto-setup for PENDING_DISBURSED application: ${applicationId}`, enachError.message);
                }
            } else {
                console.log(`[E-NACH] ℹ️ E-NACH already set up for application: ${applicationId}`);
            }

            // Auto-trigger disbursement when status changes to PENDING_DISBURSED (non-blocking)
            setImmediate(async () => {
                try {
                    const result = await initiateAutoDisbursement(applicationId, "STATUS_CHANGE");
                    console.log(`[AUTO-DISBURSE] Status→PENDING_DISBURSED ${result.success ? "Success" : "Failed"}: ${result.message}`);
                } catch (err) {
                    console.error(`[AUTO-DISBURSE] Status→PENDING_DISBURSED error for ${applicationId}:`, err.message);
                }
            });
        }

        // ===== 12️⃣ Response =====
        return res.status(200).json({
            success: true,
            message: "Application updated successfully",
            data: {
                applicationId: updatedApplication._id,
                applicationNumber: updatedApplication.applicationNumber,
                status: updatedApplication.status,
                updatedAt: updatedApplication.updatedAt,
            },
        });
    } catch (error) {
        console.error("❌ Error updating application:", error);
        return res.status(500).json({
            success: false,
            message: "Server error while updating application",
            error: error.message,
        });
    }
};

//update application details
// export const updateLoanApplication = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         const { applicationId } = req.params;

//         if (!applicationId) {
//             return res.status(400).json({ success: false, message: "Application ID is required" });
//         }

//         const foundApplication = await ApplicationModel.findById(applicationId);

//         if (!foundApplication) {
//             return res.status(404).json({ success: false, message: "Application not found" });
//         };

//         const customerId = foundApplication?.customerId;

//         const foundCustomer = await CustomerModel.findById(customerId);

//         if (!foundCustomer) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer not found"
//             })
//         };

//         const files = req.files || {};

//         const saveUploadDocument = async ({ file, type }) => {
//             return await documentsUpload({ applicationId: applicationId, customerId, file, type });
//         }

//         if (files.bankStatement[0]) {
//             const bankStatement = await saveUploadDocument({ file: files.bankStatement[0], type: "BANK_STATEMENT" });

//         }

//         return res.status(200).json({
//             success: true,
//             message: "Application updated successfully",
//             data: {
//                 applicationId: updatedApplication._id,
//                 applicationNumber: updatedApplication.applicationNumber,
//                 status: updatedApplication.status,
//                 updatedAt: updatedApplication.updatedAt,
//             },
//         });
//     } catch (error) {
//         console.error("❌ Error updating application:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Server error while updating application",
//             error: error.message,
//         });
//     }
// };

export const updateApplicationDetails = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        const { applicationId } = req.params;

        console.log("Updating application:", applicationId, "with data:", req.body);

        if (!applicationId) {
            return res.status(400).json({
                success: false,
                message: "Application ID is required",
            });
        }

        // const safeObjectId = (value) => {
        //     if (!value) return null;
        //     return mongoose.Types.ObjectId.isValid(value)
        //         ? new mongoose.Types.ObjectId(value)
        //         : null;
        // };

        let updateData = req.body;
        console.log("Received update data:", updateData);
        //Get application first
        const app = await ApplicationModel.findById(applicationId)
        // .lean();
        if (!app) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }

        const customerId = app.customerId;
        const foundCustomer = await CustomerModel.findById({ _id: customerId })

        if (!mongoose.Types.ObjectId.isValid(customerId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid customer reference in application",
            });
        }

        // ---------------------------------------------------------
        // SEPARATE CUSTOMER UPDATE + APPLICATION UPDATE
        // ---------------------------------------------------------
        let customerUpdates = {};
        let applicationUpdates = {};
        let pushUpdates = {};

        // STATUS
        if (updateData.status) {
            const newStatus = updateData.status.toUpperCase();

            applicationUpdates.status = newStatus;

            pushUpdates.statusHistory = {
                status: newStatus,
                timestamp: new Date(),
                changedBy: userId,
                remarks: updateData.statusRemark || "",
            };

            delete updateData.status;
            delete updateData.statusRemark;
        }

        //customer reference verification
        if (updateData.referenceDetails) {

            const { referenceId, verified } = updateData.referenceDetails;

            // Only process if referenceId exists and verified = true
            if (referenceId && verified === true) {

                // Ensure customer.references array exists
                if (!Array.isArray(foundCustomer.references)) {
                    foundCustomer.references = [];
                }

                // Find specific reference inside array
                const refIndex = foundCustomer.references.findIndex(
                    (ref) => ref._id.toString() === referenceId.toString()
                );

                if (refIndex !== -1) {
                    // Update this reference object
                    foundCustomer.references[refIndex].verified = true;
                    foundCustomer.references[refIndex].verifiedAt = new Date();
                    await foundCustomer.save()
                } else {
                    console.warn("Reference ID not found in customer.references");
                }
            }

            // Remove processed block
            delete updateData.referenceDetails;
        }



        // PERSONAL DETAILS (CUSTOMER)
        if (updateData.personalDetails) {
            const details = updateData.personalDetails;

            // Merge customer personal details
            Object.assign(customerUpdates, details);

            // Update cibilScore if provided
            if (details.cibilScore !== undefined) {
                applicationUpdates.cibilScore = details.cibilScore;
            }

            // Prepare verificationChecklist root only once
            const vc = (applicationUpdates.verificationChecklist =
                applicationUpdates.verificationChecklist || {});
            const identity = (vc.identityVerification =
                vc.identityVerification || {});

            // PAN changed → reset panVerified
            if (details.panCard && details.panCard !== foundCustomer.panCard) {
                foundCustomer.isPanVerify = false;
                foundCustomer.kycStatus = "PENDING";

                identity.panVerified = false;
            }

            // Aadhaar changed → reset aadhaarVerified
            if (details.aadhaarNumber && details.aadhaarNumber !== foundCustomer.aadhaarNumber) {
                foundCustomer.isAadhaarVerify = false;
                foundCustomer.kycStatus = "PENDING";

                identity.aadhaarVerified = false;
            }

            // Save customer once if any change happened
            if (foundCustomer.isModified()) {
                await foundCustomer.save();
            }

            // Remove processed payload
            delete updateData.personalDetails;
        }

        if (updateData && Array.isArray(updateData.references)) {
            // Validate references
            const mobileRegex = /^[6-9]\d{9}$/;
            const customerMobile = foundCustomer?.mobile;
            const seenMobiles = new Set();

            for (let i = 0; i < updateData.references.length; i++) {
                const ref = updateData.references[i];

                if (!ref.name || !ref.name.trim()) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Name is required.` });
                }
                if (!ref.mobile) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Mobile number is required.` });
                }
                if (!mobileRegex.test(ref.mobile)) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Invalid mobile number. Must be 10 digits starting with 6-9.` });
                }
                if (!ref.relationship || !ref.relationship.trim()) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Relationship is required.` });
                }
                if (customerMobile && ref.mobile === customerMobile) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Cannot use your own mobile number as a reference.` });
                }
                if (seenMobiles.has(ref.mobile)) {
                    return res.status(400).json({ success: false, message: `Reference ${i + 1}: Duplicate mobile number. Each reference must have a unique number.` });
                }
                seenMobiles.add(ref.mobile);
            }

            // Preserve verified status from existing references
            const existingRefs = foundCustomer?.references || [];
            const existingRefMap = new Map();
            for (const er of existingRefs) {
                if (er.mobile) existingRefMap.set(er.mobile, er);
            }

            const mergedReferences = updateData.references.map(ref => {
                const existing = existingRefMap.get(ref.mobile);
                if (existing && existing.verified) {
                    return {
                        ...ref,
                        verified: existing.verified,
                        verifiedAt: existing.verifiedAt,
                    };
                }
                return ref;
            });

            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: { references: mergedReferences }
            });
        }

        // identityVerification with document validation
        if (updateData.verificationChecklist?.identityVerification) {
            const incomingIV = updateData.verificationChecklist.identityVerification;

            // BRE Pulled cannot be manually set - API only
            if (incomingIV.brePulled !== undefined) {
                return res.status(400).json({
                    success: false,
                    message: "BRE Pulled cannot be manually toggled. Use the Reprocess BRE API instead.",
                });
            }

            // Document requirements for manual verification toggles
            const verificationDocRequirements = {
                aadhaarVerified: ["AADHAAR_FRONT", "AADHAAR_BACK"],
                faceMatchDone: ["PHOTO"],
                bankAccountVerified: ["BANK_STATEMENT"],
                bsaPulled: ["BANK_STATEMENT"],
                agreementSigned: ["LOAN_AGREEMENT"],
            };

            // Validate document existence for items being marked as true
            for (const [key, value] of Object.entries(incomingIV)) {
                // Only validate when setting to true (marking as done)
                if (value === true && verificationDocRequirements[key]) {
                    const docCheck = await checkDocumentExists(customerId, key);
                    if (!docCheck.exists) {
                        return res.status(400).json({
                            success: false,
                            message: `Cannot mark ${key} as complete. Required documents not uploaded.`,
                            required: docCheck.required,
                            uploaded: docCheck.uploaded || [],
                        });
                    }
                }

                // BSA to BRE requires BSA to be completed first
                if (key === "bsaToBrePulled" && value === true) {
                    const currentBsaPulled = app.verificationChecklist?.identityVerification?.bsaPulled;
                    if (!currentBsaPulled) {
                        return res.status(400).json({
                            success: false,
                            message: "BSA must be completed before BSA to BRE can be marked as done.",
                        });
                    }
                }
            }

            // Use MongoDB dot notation to update nested fields without overwriting siblings
            Object.entries(incomingIV).forEach(([key, value]) => {
                applicationUpdates[`verificationChecklist.identityVerification.${key}`] = value;
                // Add timestamp for when marked as done
                if (value === true) {
                    applicationUpdates[`verificationChecklist.identityVerification.${key}At`] = new Date();
                    applicationUpdates[`verificationChecklist.identityVerification.${key}By`] = userId;
                    applicationUpdates[`verificationChecklist.identityVerification.${key}Method`] = "MANUAL";
                }
            });

            delete updateData.verificationChecklist;
        }

        // EMPLOYMENT DETAILS (CUSTOMER)
        if (updateData.employmentDetails) {
            Object.assign(customerUpdates, updateData.employmentDetails);
            delete updateData.employmentDetails;
        }
        // EMPLOYMENT VERIFICATION LOGIC (CORRECTED)
        if (updateData.employerVerified === true) {
            // Update verification checklist → employmentVerification
            applicationUpdates["verificationChecklist.employmentVerification"] = {
                status: "SUCCESS",
                employerVerified: true,
                salarySlipVerified: true,
                bankStatementVerified: true,
                verifiedBy: userId,
                verifiedAt: new Date()
            };

            // // Push into status history
            pushUpdates.statusHistory = {
                status: "EMPLOYMENT_VERIFIED",
                timestamp: new Date(),
                changedBy: userId,
                remarks: updateData.employmentRemark || ""
            };

            delete updateData.employerVerified;
            delete updateData.employmentRemark;
        }
        // LOAN DETAILS (APPLICATION)
        // if (updateData.loanDetails) {
        //     Object.assign(applicationUpdates, updateData.loanDetails);

        //     if (updateData.loanDetails.appliedDate) {
        //         applicationUpdates.appliedDate = new Date(updateData.loanDetails.appliedDate);
        //     }

        //     if (updateData.loanDetails.isSubmit == true) {
        //         applicationUpdates.status = "PENDING";
        //     }

        //     delete updateData.loanDetails;
        // }

        if (updateData.loanDetails) {
            const incomingLoan = updateData.loanDetails;

            // ✅ 1. RAW FIELDS UPDATE (JO PEHLE SE WORK KAR RAHA HAI)
            Object.assign(applicationUpdates, incomingLoan);

            // appliedDate
            if (incomingLoan.appliedDate) {
                applicationUpdates.appliedDate = new Date(incomingLoan.appliedDate);
            }

            // submit flag
            if (incomingLoan.isSubmit === true) {
                applicationUpdates.status = "PENDING";
            }

            // ✅ 2. RESOLVE VALUES (approved amount drives calculation)
            const approvedLoanAmount =
                incomingLoan.approvedLoanAmount ?? app.approvedLoanAmount;

            const tenure =
                incomingLoan.tenure ?? app.tenure;

            const tenureUnit =
                incomingLoan.tenureUnit ?? app.tenureUnit ?? "Days";

            const interestRate =
                incomingLoan.interestRate ?? app.interestRate ?? 1;

            const processingPercent =
                incomingLoan.processingPercent ?? app.processingPercent ?? 10;

            const gstPercent =
                incomingLoan.gstOnProcessingPercent ?? app.gstOnProcessingPercent ?? 18;

            // ✅ 3. CALCULATION
            if (approvedLoanAmount && tenure) {
                const calc = calculateLoanDetails({
                    loanAmount: approvedLoanAmount,
                    tenure,
                    tenureUnit,
                    interestRate,
                    processingFee: processingPercent,
                    gst: gstPercent,
                });

                if (calc.success) {
                    // 🔥 IMPORTANT: calculation data bhi ROOT level pe assign
                    Object.assign(applicationUpdates, {
                        ...calc.data,
                        approvedLoanAmount, // ensure overwrite
                    });
                }
            }

            delete updateData.loanDetails;
        }

        // VERIFICATION CHECKLIST (APPLICATION)
        // if (updateData.verificationChecklist) {
        //     applicationUpdates.verificationChecklist = updateData.verificationChecklist;
        //     delete updateData.verificationChecklist;
        // }

        // DISBURSEMENT ACCOUNT
        if (updateData.disbursementBankAccount) {
            applicationUpdates.disbursementBankAccount = updateData.disbursementBankAccount;
            delete updateData.disbursementBankAccount;
        }

        // INTERNAL NOTES
        if (updateData.newNote) {
            pushUpdates.internalNotes = {
                note: updateData.newNote,
                addedBy: userId,
                addedAt: new Date(),
            };
            delete updateData.newNote;
        }

        // VERIFICATION CHECKLIST (APPLICATION)
        // if (updateData.verificationChecklist) {
        //     applicationUpdates.verificationChecklist = updateData.verificationChecklist;
        //     delete updateData.verificationChecklist;
        // }

        // DISBURSEMENT ACCOUNT
        if (updateData.disbursementBankAccount) {
            applicationUpdates.disbursementBankAccount = updateData.disbursementBankAccount;
            delete updateData.disbursementBankAccount;
        }

        // INTERNAL NOTES
        if (updateData.newNote) {
            pushUpdates.internalNotes = {
                note: updateData.newNote,
                addedBy: userId,
                addedAt: new Date(),
            };
            delete updateData.newNote;
        }

        // Any extra fields → Application
        Object.assign(applicationUpdates, updateData);

        // Always update last modified fields
        applicationUpdates.lastModifiedBy = userId;
        applicationUpdates.updatedAt = new Date();

        // ---------------------------------------------------------
        // UPDATE CUSTOMER FIRST
        // ---------------------------------------------------------
        if (Object.keys(customerUpdates).length > 0) {
            await CustomerModel.findByIdAndUpdate(customerId, {
                $set: customerUpdates,
            });
        }

        // ---------------------------------------------------------
        // UPDATE APPLICATION
        // ---------------------------------------------------------
        const updatedApp = await ApplicationModel.findByIdAndUpdate(
            applicationId,
            {
                ...(Object.keys(applicationUpdates).length ? { $set: applicationUpdates } : {}),
                ...(Object.keys(pushUpdates).length ? { $push: pushUpdates } : {}),
            },
            { new: true }
        )
            .populate([
                { path: "customerId" },
                { path: "lastModifiedBy" },
                { path: "internalNotes.addedBy" },
            ])
        // .lean();

        // ---------------------------------------------------------
        // SYNC TO LOAN MODEL (if loan exists and loan details changed)
        // ---------------------------------------------------------
        let loanSyncResult = null;
        const loanFieldsChanged = applicationUpdates.tenure !== undefined ||
            applicationUpdates.approvedLoanAmount !== undefined ||
            applicationUpdates.interestRate !== undefined ||
            applicationUpdates.emiAmount !== undefined ||
            applicationUpdates.totalRepayment !== undefined ||
            applicationUpdates.totalInterest !== undefined;

        if (app.loanId && loanFieldsChanged) {
            try {
                const existingLoan = await LoanModel.findById(app.loanId);

                if (existingLoan) {
                    // Build loan update object
                    const loanUpdates = {};

                    // Sync basic fields
                    if (applicationUpdates.tenure !== undefined) {
                        loanUpdates.tenure = applicationUpdates.tenure;
                    }
                    if (applicationUpdates.tenureUnit !== undefined) {
                        loanUpdates.tenureUnit = applicationUpdates.tenureUnit;
                    }
                    if (applicationUpdates.approvedLoanAmount !== undefined) {
                        loanUpdates.principalAmount = applicationUpdates.approvedLoanAmount;
                    }
                    if (applicationUpdates.interestRate !== undefined) {
                        loanUpdates.interestRate = applicationUpdates.interestRate;
                    }
                    if (applicationUpdates.emiAmount !== undefined) {
                        loanUpdates.emiAmount = applicationUpdates.emiAmount;
                    }
                    if (applicationUpdates.totalRepayment !== undefined) {
                        loanUpdates.totalRepayment = applicationUpdates.totalRepayment;
                    }
                    if (applicationUpdates.totalInterest !== undefined) {
                        loanUpdates.totalInterest = applicationUpdates.totalInterest;
                    }
                    if (applicationUpdates.processingFee !== undefined) {
                        loanUpdates.processingFee = applicationUpdates.processingFee;
                    }
                    if (applicationUpdates.gstOnProcessingFee !== undefined) {
                        loanUpdates.gstOnProcessingFee = applicationUpdates.gstOnProcessingFee;
                    }

                    // Regenerate EMI schedule if tenure or amounts changed
                    const newTenure = loanUpdates.tenure ?? existingLoan.tenure;
                    const newPrincipal = loanUpdates.principalAmount ?? existingLoan.principalAmount;
                    const newEmiAmount = loanUpdates.emiAmount ?? existingLoan.emiAmount;
                    const newTotalInterest = loanUpdates.totalInterest ?? existingLoan.totalInterest;
                    const newTotalRepayment = loanUpdates.totalRepayment ?? existingLoan.totalRepayment;

                    // Calculate new maturity date based on disbursement date + new tenure
                    const disbursementDate = existingLoan.disbursementDate;
                    const newMaturityDate = new Date(disbursementDate);
                    newMaturityDate.setDate(newMaturityDate.getDate() + newTenure);

                    // Generate new EMI schedule (bullet payment for payday loans)
                    const newSchedule = [{
                        installmentNo: 1,
                        dueDate: newMaturityDate,
                        emiAmount: newEmiAmount,
                        principal: newPrincipal,
                        interest: newTotalInterest,
                        totalDue: newEmiAmount,
                        balance: newEmiAmount - (existingLoan.schedule?.[0]?.paidAmount || 0),
                        paidAmount: existingLoan.schedule?.[0]?.paidAmount || 0,
                        status: existingLoan.schedule?.[0]?.status || "PENDING",
                        lateCharges: existingLoan.schedule?.[0]?.lateCharges || 0,
                    }];

                    loanUpdates.schedule = newSchedule;
                    loanUpdates.maturityDate = newMaturityDate;
                    loanUpdates.firstDueDate = newMaturityDate;
                    loanUpdates.nextDueDate = newMaturityDate;

                    // Recalculate outstanding based on paid amounts
                    const paidAmount = existingLoan.schedule?.[0]?.paidAmount || 0;
                    const principalPaid = Math.min(paidAmount, newPrincipal);
                    const interestPaid = Math.max(0, paidAmount - newPrincipal);

                    loanUpdates.principalOutstanding = newPrincipal - principalPaid;
                    loanUpdates.interestOutstanding = newTotalInterest - interestPaid;
                    loanUpdates.totalOutstanding = newTotalRepayment - paidAmount;

                    // Recalculate DPD based on new due date
                    const today = new Date();
                    today.setHours(0, 0, 0, 0);
                    const dueDate = new Date(newMaturityDate);
                    dueDate.setHours(0, 0, 0, 0);

                    if (today > dueDate && loanUpdates.totalOutstanding > 0) {
                        const dpd = Math.floor((today - dueDate) / (1000 * 60 * 60 * 24));
                        loanUpdates.dpd = dpd;
                        loanUpdates.dpdBucket = dpd === 0 ? "0" : dpd <= 30 ? "1-30" : dpd <= 60 ? "31-60" : dpd <= 90 ? "61-90" : "90+";
                        loanUpdates.status = dpd > 90 ? "NPA" : "OVERDUE";
                    } else if (loanUpdates.totalOutstanding <= 0) {
                        loanUpdates.dpd = 0;
                        loanUpdates.dpdBucket = "0";
                        loanUpdates.status = "CLOSED";
                    } else {
                        loanUpdates.dpd = 0;
                        loanUpdates.dpdBucket = "0";
                        loanUpdates.status = "ACTIVE";
                    }

                    // Update the loan
                    await LoanModel.findByIdAndUpdate(app.loanId, { $set: loanUpdates });

                    loanSyncResult = {
                        synced: true,
                        loanId: app.loanId,
                        fieldsUpdated: Object.keys(loanUpdates),
                    };

                    console.log(`✅ [updateApplicationDetails] Loan synced:`, loanSyncResult);
                }
            } catch (loanSyncError) {
                console.error(`⚠️ [updateApplicationDetails] Loan sync failed (non-blocking):`, loanSyncError.message);
                loanSyncResult = { synced: false, error: loanSyncError.message };
            }
        }

        return res.status(200).json({
            success: true,
            message: "Application updated successfully",
            // data: updatedApp,
            // loanSync: loanSyncResult,
        });

    } catch (error) {
        console.error("Error updating application details:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
        });
    }
};


// In-memory cache for calculations (TTL: 60 seconds)
// let calculationsCache = { data: null, timestamp: 0, userId: null };
// const CACHE_TTL = 60 * 1000; // 60 seconds

// export const getApplicationCalculations = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         const cacheKey = role === "CUSTOMER" ? userId : "admin";

//         // Check cache (skip for customer-specific queries)
//         const now = Date.now();
//         if (role !== "CUSTOMER" && calculationsCache.data && (now - calculationsCache.timestamp) < CACHE_TTL) {
//             return res.status(200).json({
//                 success: true,
//                 message: "Application calculation fetched successfully (cached)",
//                 data: calculationsCache.data
//             });
//         }

//         const filters = { isDeleted: false };
//         if (role === "CUSTOMER") filters.customerId = userId;

//         const statuses = ['PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'PENDING_DISBURSED', 'DISBURSED', 'CLOSED', 'PROCEED TO BANK', 'HOLD'];

//         // Optimized aggregation pipeline with allowDiskUse
//         const results = await ApplicationModel.aggregate([
//             { $match: filters },
//             {
//                 $group: {
//                     _id: "$status",
//                     totalLoanAmount: { $sum: { $ifNull: ["$approvedLoanAmount", 0] } },
//                     totalInterest: { $sum: { $ifNull: ["$totalInterest", 0] } },
//                     totalCount: { $sum: 1 }
//                 }
//             }
//         ]).allowDiskUse(true);

//         // Default structure with all statuses = 0
//         const summary = {};
//         for (const status of statuses) {
//             const found = results.find(r => r._id === status);
//             summary[status] = {
//                 totalLoanAmount: found?.totalLoanAmount || 0,
//                 totalInterest: found?.totalInterest || 0,
//                 totalCount: found?.totalCount || 0
//             };
//         }

//         // Update cache for non-customer queries
//         if (role !== "CUSTOMER") {
//             calculationsCache = { data: summary, timestamp: now };
//         }

//         return res.status(200).json({
//             success: true,
//             message: "Application calculation fetched successfully",
//             data: summary
//         });

//     } catch (error) {
//         console.error("Error in getApplicationCalculations:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error",
//             error: error.message
//         });
//     }
// };




let calculationsCache = { data: null, timestamp: 0 };
const CACHE_TTL = 60 * 1000; // 60 seconds

export const getApplicationCalculations = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;

        // Check cache (skip for customer-specific queries)
        const now = Date.now();
        if (role !== "CUSTOMER" && calculationsCache.data && (now - calculationsCache.timestamp) < CACHE_TTL) {
            return res.status(200).json({
                success: true,
                message: "Application calculation fetched successfully (cached)",
                data: calculationsCache.data
            });
        }

        const matchFilter = { isDeleted: false };
        if (role === "CUSTOMER") matchFilter.customerId = new mongoose.Types.ObjectId(userId);

        const statuses = ['PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'PENDING_DISBURSED', 'DISBURSED', 'CLOSED', 'PROCEED TO BANK', 'HOLD'];

        // Optimized: $project reduces memory by loading only 3 fields instead of full document (~50KB)
        const results = await ApplicationModel.aggregate([
            { $match: matchFilter },
            {
                $project: {
                    status: 1,
                    approvedLoanAmount: 1,
                    totalInterest: 1,
                    _id: 0
                }
            },
            {
                $group: {
                    _id: "$status",
                    totalLoanAmount: { $sum: { $ifNull: ["$approvedLoanAmount", 0] } },
                    totalInterest: { $sum: { $ifNull: ["$totalInterest", 0] } },
                    totalCount: { $sum: 1 }
                }
            }
        ]).allowDiskUse(true);

        // Build summary with defaults
        const summary = {};
        for (const status of statuses) {
            const found = results.find(r => r._id === status);
            summary[status] = {
                totalLoanAmount: found?.totalLoanAmount || 0,
                totalInterest: found?.totalInterest || 0,
                totalCount: found?.totalCount || 0
            };
        }

        // Update cache for non-customer queries
        if (role !== "CUSTOMER") {
            calculationsCache = { data: summary, timestamp: now };
        }

        return res.status(200).json({
            success: true,
            message: "Application calculation fetched successfully",
            data: summary
        });

    } catch (error) {
        console.error("Error in getApplicationCalculations:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};


export const updateBureauReport = async (req, res) => {
    try {

        const {
            applicationId,
            status,
            bureauPulled,
            bureauSource,
            bureauScore,
            bureauReportId,
            requestedAt,
            requestedBy,
            respondedAt,
            cost,
        } = req.body;

        if (!applicationId) {
            return res.status(400).json({
                success: false,
                message: "Application ID is required",
            });
        }
        const updateData = {
            status,
            bureauPulled,
            bureauSource,
            bureauScore,
            bureauReportId,
            requestedAt,
            requestedBy,
            respondedAt,
            cost,
            // verifiedBy,
            // verifiedAt,
        };

        // Update application
        const updatedApp = await ApplicationModel.findByIdAndUpdate(
            applicationId,
            { $set: { "verificationChecklist.creditBureauCheck": updateData } },
            { new: true }
        ).select("verificationChecklist")

        if (!updatedApp) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Credit bureau report updated successfully",
            data: updatedApp,
        });
    } catch (error) {
        console.error("Error updating bureau report:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message,
        });
    }
};

// export const getBureauDetails = async (req, res) => {
//     try {
//         const { search, provider, status } = req.query;

//         // ✅ Base query: only applications that have credit bureau details
//         const matchQuery = {
//             "verificationChecklist.creditBureauCheck": { $exists: true, $ne: null }
//         };

//         // ✅ Apply filters
//         if (provider) {
//             matchQuery["verificationChecklist.creditBureauCheck.bureauSource"] = provider;
//         }

//         if (status) {
//             matchQuery["verificationChecklist.creditBureauCheck.status"] = status;
//         }

//         // ✅ Fetch applications with populated customer details
//         const applications = await ApplicationModel.find(matchQuery)
//             .populate({
//                 path: "customerId",
//                 select: "fullName panCard"
//             })
//             .select("verificationChecklist.creditBureauCheck customerId")
//             .lean();

//         if (!applications.length) {
//             return res.status(404).json({
//                 success: false,
//                 message: "No applications found with given filters."
//             });
//         }

//         // ✅ Apply search filter in memory (because customerId fields come from populate)
//         let filteredResults = applications;

//         if (search) {
//             const regex = new RegExp(search, "i");
//             filteredResults = applications.filter(app =>
//                 regex.test(app.customerId?.fullName || "") ||
//                 regex.test(app.customerId?.panCard || "")
//             );
//         }

//         if (!filteredResults.length) {
//             return res.status(404).json({
//                 success: false,
//                 message: "No applications match your search criteria."
//             });
//         }

//         // ✅ Send response
//         return res.status(200).json({
//             success: true,
//             message: "Credit bureau details fetched successfully.",
//             total: filteredResults.length,
//             data: filteredResults
//         });

//     } catch (error) {
//         console.error("Error fetching bureau details:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch bureau details.",
//             error: error.message
//         });
//     }
// };


// export const getBureauDetails = async (req, res) => {
//     try {
//         const { search = "", provider, status, page = 1, limit = 10 } = req.query;
//         const skip = (page - 1) * limit;

//         const match = { "verificationChecklist.creditBureauCheck": { $exists: true, $ne: null } };
//         if (provider) match["verificationChecklist.creditBureauCheck.bureauSource"] = provider;
//         if (status) match["verificationChecklist.creditBureauCheck.status"] = status;

//         const searchMatch = search
//             ? {
//                 $or: [
//                     { "customerDetails.fullName": { $regex: search, $options: "i" } },
//                     { "customerDetails.email": { $regex: search, $options: "i" } },
//                     { "customerDetails.mobile": { $regex: search, $options: "i" } },
//                     { "customerDetails.panCard": { $regex: search, $options: "i" } },
//                     { "customerDetails.aadhaarNumber": { $regex: search, $options: "i" } },
//                 ],
//             }
//             : {};

//         const baseLookup = [
//             { $match: match },
//             {
//                 $lookup: {
//                     from: "customers",
//                     localField: "customerId",
//                     foreignField: "_id",
//                     as: "customerDetails",
//                 },
//             },
//             { $unwind: "$customerDetails" },
//             ...(search ? [{ $match: searchMatch }] : []),
//         ];

//         // ✅ Data query
//         const dataPipeline = [
//             ...baseLookup,
//             {
//                 $project: {
//                     _id: 1,
//                     customerDetails: {
//                         _id: "$customerDetails._id",
//                         fullName: 1,
//                         email: 1,
//                         mobile: 1,
//                         panCard: 1,
//                         aadhaarNumber: 1,
//                     },
//                     bureauSource: "$verificationChecklist.creditBureauCheck.bureauSource",
//                     bureauStatus: "$verificationChecklist.creditBureauCheck.status",
//                     bureauScore: "$verificationChecklist.creditBureauCheck.bureauScore",
//                     requestedAt: "$verificationChecklist.creditBureauCheck.requestedAt",
//                     bureauReportId: "$verificationChecklist.creditBureauCheck.bureauReportId",
//                     createdAt: "$verificationChecklist.creditBureauCheck.createdAt",
//                     updatedAt: "$verificationChecklist.creditBureauCheck.updatedAt",
//                 },
//             },
//             { $sort: { updatedAt: -1 } },
//             { $skip: skip },
//             { $limit: parseInt(limit) },
//         ];

//         const [data, totalArr] = await Promise.all([
//             ApplicationModel.aggregate(dataPipeline),
//             ApplicationModel.aggregate([...baseLookup, { $count: "total" }]),
//         ]);

//         const total = totalArr[0]?.total || 0;

//         return res.status(data.length ? 200 : 404).json({
//             success: !!data.length,
//             message: data.length
//                 ? "Credit bureau details fetched successfully."
//                 : "No applications found.",
//             pagination: {
//                 total,
//                 page: Number(page),
//                 limit: Number(limit),
//                 totalPages: Math.ceil(total / limit)
//             },
//             data,
//         });
//     } catch (err) {
//         console.error("Error fetching bureau details:", err);
//         res.status(500).json({ success: false, message: "Failed to fetch bureau details.", error: err.message });
//     }
// };

// export const getBureauDetails = async (req, res) => {
//     try {
//         const { search = "", provider, status, page = 1, limit = 10 } = req.query;
//         const skip = (page - 1) * parseInt(limit);

//         // ✅ Base match for existing bureau data
//         const baseMatch = { "verificationChecklist.creditBureauCheck": { $exists: true, $ne: null } };
//         if (provider) baseMatch["verificationChecklist.creditBureauCheck.bureauSource"] = provider;
//         if (status) baseMatch["verificationChecklist.creditBureauCheck.status"] = status;

//         // ✅ Search filter (applied after lookup)
//         const searchFilter = search
//             ? {
//                 $or: [
//                     { "customerDetails.fullName": { $regex: search, $options: "i" } },
//                     { "customerDetails.email": { $regex: search, $options: "i" } },
//                     { "customerDetails.mobile": { $regex: search, $options: "i" } },
//                     { "customerDetails.panCard": { $regex: search, $options: "i" } },
//                     { "customerDetails.aadhaarNumber": { $regex: search, $options: "i" } },
//                 ],
//             }
//             : {};

//         // ✅ Shared pipeline before pagination/count
//         const baseLookup = [
//             { $match: baseMatch },
//             {
//                 $lookup: {
//                     from: "customers",
//                     localField: "customerId",
//                     foreignField: "_id",
//                     as: "customerDetails",
//                 },
//             },
//             { $unwind: "$customerDetails" },
//             ...(search ? [{ $match: searchFilter }] : []),
//         ];

//         // ✅ Data pipeline with pagination
//         const dataPipeline = [
//             ...baseLookup,
//             {
//                 $project: {
//                     _id: 1,
//                     customerDetails: {
//                         _id: "$customerDetails._id",
//                         fullName: "$customerDetails.fullName",
//                         email: "$customerDetails.email",
//                         mobile: "$customerDetails.mobile",
//                         panCard: "$customerDetails.panCard",
//                         aadhaarNumber: "$customerDetails.aadhaarNumber",
//                     },
//                     bureauSource: "$verificationChecklist.creditBureauCheck.bureauSource",
//                     bureauStatus: "$verificationChecklist.creditBureauCheck.status",
//                     bureauScore: "$verificationChecklist.creditBureauCheck.bureauScore",
//                     requestedAt: "$verificationChecklist.creditBureauCheck.requestedAt",
//                     bureauReportId: "$verificationChecklist.creditBureauCheck.bureauReportId",
//                     createdAt: "$verificationChecklist.creditBureauCheck.createdAt",
//                     updatedAt: "$verificationChecklist.creditBureauCheck.updatedAt",
//                 },
//             },
//             { $sort: { updatedAt: -1 } },
//             { $skip: skip },
//             { $limit: parseInt(limit) },
//         ];

//         // ✅ Count pipeline
//         const countPipeline = [
//             ...baseLookup,
//             { $count: "total" },
//         ];

//         const [data, totalArr] = await Promise.all([
//             ApplicationModel.aggregate(dataPipeline),
//             ApplicationModel.aggregate(countPipeline),
//         ]);

//         const total = totalArr[0]?.total || 0;

//         return res.status(200).json({
//             success: true,
//             message: data.length
//                 ? "Credit bureau details fetched successfully."
//                 : "No applications found.",
//             pagination: {
//                 total,
//                 page: Number(page),
//                 limit: Number(limit),
//                 totalPages: Math.ceil(total / limit) || 1,
//             },
//             data,
//         });
//     } catch (err) {
//         console.error("Error fetching bureau details:", err);
//         res.status(500).json({
//             success: false,
//             message: "Failed to fetch bureau details.",
//             error: err.message,
//         });
//     }
// };


export const getAllBureau = async (req, res) => {
    try {
        const { search = "", provider, status, page = 1, limit = 10, startDate, endDate } = req.query;
        const skip = (page - 1) * parseInt(limit);

        // Base match - ensure bureau details exist
        const baseMatch = {
            "verificationChecklist.creditBureauCheck.bureauSource": { $exists: true }
        };

        if (provider) {
            baseMatch["verificationChecklist.creditBureauCheck.bureauSource"] = provider;
        }
        if (status) {
            baseMatch["verificationChecklist.creditBureauCheck.status"] = status;
        }

        // Date range filter on requestedAt (Frontend sends IST dates, DB stores UTC)
        if (startDate || endDate) {
            baseMatch["verificationChecklist.creditBureauCheck.requestedAt"] = {};
            if (startDate) {
                // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                baseMatch["verificationChecklist.creditBureauCheck.requestedAt"].$gte = startUTC;
            }
            if (endDate) {
                // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                baseMatch["verificationChecklist.creditBureauCheck.requestedAt"].$lte = endUTC;
            }
        }

        // Search filter (after lookup)
        const searchFilter = search
            ? {
                $or: [
                    { "customerDetails.fullName": { $regex: search, $options: "i" } },
                    { "customerDetails.email": { $regex: search, $options: "i" } },
                    { "customerDetails.panCard": { $regex: search, $options: "i" } },
                    { "customerDetails.aadhaarNumber": { $regex: search, $options: "i" } }
                ]
            }
            : {};

        // Common lookup pipeline
        const baseLookup = [
            { $match: baseMatch },

            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customerDetails"
                }
            },
            { $unwind: "$customerDetails" },

            ...(search ? [{ $match: searchFilter }] : [])
        ];

        // Data pipeline
        const dataPipeline = [
            ...baseLookup,
            {
                $project: {
                    _id: 1,

                    customerDetails: {
                        _id: "$customerDetails._id",
                        fullName: "$customerDetails.fullName",
                        email: "$customerDetails.email",
                        panCard: "$customerDetails.panCard",
                        aadhaarNumber: "$customerDetails.aadhaarNumber"
                    },

                    bureauSource: "$verificationChecklist.creditBureauCheck.bureauSource",
                    bureauStatus: "$verificationChecklist.creditBureauCheck.status",
                    bureauScore: "$verificationChecklist.creditBureauCheck.bureauScore",
                    requestedAt: "$verificationChecklist.creditBureauCheck.requestedAt",
                    bureauReportId: "$verificationChecklist.creditBureauCheck.bureauReportId"
                }
            },
            { $sort: { requestedAt: -1 } },
            { $skip: skip },
            { $limit: parseInt(limit) }
        ];

        // Count pipeline
        const countPipeline = [
            ...baseLookup,
            { $count: "total" }
        ];

        const [data, countResult] = await Promise.all([
            ApplicationModel.aggregate(dataPipeline),
            ApplicationModel.aggregate(countPipeline)
        ]);

        const total = countResult?.[0]?.total || 0;

        return res.status(200).json({
            success: true,
            message: data.length
                ? "Credit bureau details fetched successfully."
                : "No applications found.",
            pagination: {
                total,
                page: Number(page),
                limit: Number(limit),
                totalPages: Math.ceil(total / limit) || 1
            },
            data
        });

    } catch (err) {
        console.error("Error fetching bureau details:", err);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch bureau details.",
            error: err.message
        });
    }
};

export const getBureauDetails = async (req, res) => {
    try {
        const { applicationId } = req.params;

        if (!applicationId) {
            return res.status(400).json({
                success: false,
                message: "Application ID is required."
            });
        }

        let filters = {
            isDeleted: { $ne: true },
        };



        if (mongoose.Types.ObjectId.isValid(applicationId)) {
            filters.$or = [
                { _id: new mongoose.Types.ObjectId(applicationId) },
                { applicationNumber: applicationId },
            ];
        } else {
            filters.applicationNumber = applicationId;
        }

        const application = await ApplicationModel.findOne(filters).select("verificationChecklist.creditBureauCheck customerId");

        if (!application || !application.verificationChecklist?.creditBureauCheck) {
            return res.status(404).json({
                success: false,
                message: "No credit bureau details found for the given application."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Credit bureau details fetched successfully.",
            data: application.verificationChecklist.creditBureauCheck
        });

    } catch (error) {
        console.log("Error fetching bureau details:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch bureau details.",
            error: error.message
        });
    }
}

// Export Bureau Data to CSV
export const exportBureauData = async (req, res) => {
    try {
        const { search = "", provider, status, startDate, endDate } = req.query;

        // Base match - ensure bureau details exist
        const baseMatch = {
            "verificationChecklist.creditBureauCheck.bureauSource": { $exists: true }
        };

        if (provider) {
            baseMatch["verificationChecklist.creditBureauCheck.bureauSource"] = provider;
        }
        if (status) {
            baseMatch["verificationChecklist.creditBureauCheck.status"] = status;
        }

        // Date range filter (Frontend sends IST dates, DB stores UTC)
        if (startDate || endDate) {
            baseMatch["verificationChecklist.creditBureauCheck.requestedAt"] = {};
            if (startDate) {
                // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                baseMatch["verificationChecklist.creditBureauCheck.requestedAt"].$gte = startUTC;
            }
            if (endDate) {
                // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                baseMatch["verificationChecklist.creditBureauCheck.requestedAt"].$lte = endUTC;
            }
        }

        // Search filter (after lookup)
        const searchFilter = search
            ? {
                $or: [
                    { "customerDetails.fullName": { $regex: search, $options: "i" } },
                    { "customerDetails.email": { $regex: search, $options: "i" } },
                    { "customerDetails.panCard": { $regex: search, $options: "i" } },
                    { "customerDetails.aadhaarNumber": { $regex: search, $options: "i" } },
                    { "customerDetails.mobile": { $regex: search, $options: "i" } }
                ]
            }
            : {};

        // Data pipeline (no pagination for export)
        const dataPipeline = [
            { $match: baseMatch },
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customerDetails"
                }
            },
            { $unwind: "$customerDetails" },
            ...(search ? [{ $match: searchFilter }] : []),
            {
                $project: {
                    _id: 1,
                    applicationNumber: 1,
                    customerName: "$customerDetails.fullName",
                    customerEmail: "$customerDetails.email",
                    customerMobile: "$customerDetails.mobile",
                    panCard: "$customerDetails.panCard",
                    aadhaarNumber: "$customerDetails.aadhaarNumber",
                    bureauSource: "$verificationChecklist.creditBureauCheck.bureauSource",
                    bureauStatus: "$verificationChecklist.creditBureauCheck.status",
                    bureauScore: "$verificationChecklist.creditBureauCheck.bureauScore",
                    bureauReportId: "$verificationChecklist.creditBureauCheck.bureauReportId",
                    requestedAt: "$verificationChecklist.creditBureauCheck.requestedAt",
                    respondedAt: "$verificationChecklist.creditBureauCheck.respondedAt",
                    cost: "$verificationChecklist.creditBureauCheck.cost",
                    // Bureau Response Data
                    bureauResponse: "$verificationChecklist.creditBureauCheck.bureauResponse"
                }
            },
            { $sort: { requestedAt: -1 } }
        ];

        const data = await ApplicationModel.aggregate(dataPipeline);

        if (data.length === 0) {
            return res.status(200).json({
                success: false,
                message: "No bureau data to export"
            });
        }

        // Format data for export
        const exportData = data.map(item => {
            // Extract bureau response data
            const bureauRes = item.bureauResponse?.output_data?.ecm?.equifax?.fetched_data || {};
            const inquiryHeader = bureauRes?.InquiryResponseHeader || {};
            const ccrResponse = bureauRes?.CCRResponse?.CIRReportDataLst?.[0]?.CIRReportData || {};
            const accountSummary = ccrResponse?.RetailAccountsSummary || {};
            const enquirySummary = ccrResponse?.EnquirySummary || {};
            const scoreDetails = ccrResponse?.ScoreDetails?.[0] || {};

            return {
                "Application Number": item.applicationNumber || "",
                "Customer Name": item.customerName || "",
                "Customer Email": item.customerEmail || "",
                "Customer Mobile": item.customerMobile || "",
                "PAN Card": item.panCard || "",
                "Aadhaar Number": item.aadhaarNumber || "",
                "Bureau Source": item.bureauSource || "",
                "Bureau Status": item.bureauStatus || "",
                "Bureau Score": scoreDetails?.Value || item.bureauScore || 0,
                "Score Type": scoreDetails?.Name || "",
                "Report Order No": inquiryHeader?.ReportOrderNO || "",
                "Report Date": inquiryHeader?.Date || "",
                "Report Time": inquiryHeader?.Time || "",
                // Account Summary
                "Total Accounts": accountSummary?.NoOfAccounts || 0,
                "Active Accounts": accountSummary?.NoOfActiveAccounts || 0,
                "Zero Balance Accounts": accountSummary?.NoOfZeroBalanceAccounts || 0,
                "Past Due Accounts": accountSummary?.NoOfPastDueAccounts || 0,
                "Write Offs": accountSummary?.NoOfWriteOffs || 0,
                "Total Past Due": accountSummary?.TotalPastDue || "0.00",
                "Total Balance Amount": accountSummary?.TotalBalanceAmount || "0.00",
                "Total Sanction Amount": accountSummary?.TotalSanctionAmount || "0.00",
                "Oldest Account": accountSummary?.OldestAccount || "",
                "Recent Account": accountSummary?.RecentAccount || "",
                // Enquiry Summary
                "Total Enquiries": enquirySummary?.Total || 0,
                "Enquiries Last 30 Days": enquirySummary?.Past30Days || 0,
                "Enquiries Last 12 Months": enquirySummary?.Past12Months || 0,
                "Enquiries Last 24 Months": enquirySummary?.Past24Months || 0,
                "Recent Enquiry Date": enquirySummary?.Recent || "",
                // Other Details
                "Bureau Report ID": item.bureauReportId || "",
                "Cost": item.cost || 0,
                "Requested At": item.requestedAt ? new Date(item.requestedAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
                // "Responded At": item.respondedAt ? new Date(item.respondedAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : ""
            };
        });

        // Generate CSV
        const headers = Object.keys(exportData[0]);
        const csvRows = [
            headers.join(","),
            ...exportData.map(row =>
                headers.map(header => {
                    const value = row[header];
                    if (typeof value === "string" && (value.includes(",") || value.includes('"') || value.includes("\n"))) {
                        return `"${value.replace(/"/g, '""')}"`;
                    }
                    return value;
                }).join(",")
            )
        ];

        const csvContent = csvRows.join("\n");
        const filename = `bureau_export_${new Date().toISOString().split("T")[0]}.csv`;

        // Set headers for file download
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

        return res.status(200).send(csvContent);

    } catch (error) {
        console.error("Error exporting bureau data:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};


// correct
export const bureauOverview = async (req, res) => {
    try {

        const baseMatch = {
            "verificationChecklist.creditBureauCheck.bureauSource": { $exists: true }
        };

        const customerLookup = [
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customerDetails"
                }
            },
            { $unwind: "$customerDetails" }
        ];

        const [stats, bureauSources, creditScoreDistribution] = await Promise.all([

            // ✅ Overall Statistics
            ApplicationModel.aggregate([
                { $match: baseMatch },
                ...customerLookup,

                {
                    $group: {
                        _id: null,
                        totalReportsCount: { $sum: 1 },
                        totalVerified: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.breHistory.status", "APPROVED"] },
                                    // { $eq: ["$verificationChecklist.creditBureauCheck.status", "Completed"] },

                                    1,
                                    0
                                ]
                            }
                        },
                        avgCreditScore: {
                            $avg: "$verificationChecklist.creditBureauCheck.bureauScore"
                        },
                        totalCost: {
                            $sum: {
                                $ifNull: ["$verificationChecklist.creditBureauCheck.cost", 0]
                            }
                        }
                    }
                },
                {
                    $project: {
                        _id: 0,
                        totalReportsCount: 1,
                        totalVerified: 1,
                        avgCreditScore: "$avgCreditScore", // ❌ $round removed (DocumentDB safe)
                        totalCost: 1
                    }
                }
            ]),

            // ✅ Bureau Source-wise Statistics
            ApplicationModel.aggregate([
                { $match: baseMatch },
                ...customerLookup,

                {
                    $group: {
                        _id: "$verificationChecklist.creditBureauCheck.bureauSource",
                        totalCount: { $sum: 1 }
                    }
                },
                {
                    $group: {
                        _id: null,
                        totalReports: { $sum: "$totalCount" },
                        sources: {
                            $push: {
                                bureauSource: "$_id",
                                totalCount: "$totalCount"
                            }
                        }
                    }
                },
                { $unwind: "$sources" },
                {
                    $project: {
                        _id: 0,
                        bureauSource: "$sources.bureauSource",
                        totalCount: "$sources.totalCount",
                        percent: {
                            $multiply: [
                                { $divide: ["$sources.totalCount", "$totalReports"] },
                                100
                            ]
                        }
                    }
                },
                { $sort: { totalCount: -1 } }
            ]),

            // ✅ Credit Score Distribution
            ApplicationModel.aggregate([
                {
                    $match: {
                        "verificationChecklist.creditBureauCheck.bureauScore": { $exists: true }
                    }
                },
                ...customerLookup,

                {
                    $group: {
                        _id: null,
                        Excellent: {
                            $sum: { $cond: [{ $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] }, 1, 0] }
                        },
                        Good: {
                            $sum: {
                                $cond: [
                                    {
                                        $and: [
                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 700] },
                                            { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] }
                                        ]
                                    },
                                    1,
                                    0
                                ]
                            }
                        },
                        Fair: {
                            $sum: {
                                $cond: [
                                    {
                                        $and: [
                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] },
                                            { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 700] }
                                        ]
                                    },
                                    1,
                                    0
                                ]
                            }
                        },
                        Poor: {
                            $sum: {
                                $cond: [
                                    {
                                        $and: [
                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 600] },
                                            { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] }
                                        ]
                                    },
                                    1,
                                    0
                                ]
                            }
                        },
                        VeryPoor: {
                            $sum: {
                                $cond: [
                                    { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 600] },
                                    1,
                                    0
                                ]
                            }
                        }
                    }
                },
                {
                    $project: {
                        _id: 0,
                        Excellent: 1,
                        Good: 1,
                        Fair: 1,
                        Poor: 1,
                        VeryPoor: 1
                    }
                }
            ])

        ]);

        return res.status(200).json({
            success: true,
            message: "Credit bureau report statistics fetched successfully.",
            data: {
                cartDetails: stats?.[0] || {
                    totalReportsCount: 0,
                    totalVerified: 0,
                    avgCreditScore: 0,
                    totalCost: 0
                },
                bureauSources: bureauSources || [],
                creditScoreDistribution: creditScoreDistribution?.[0] || {
                    Excellent: 0,
                    Good: 0,
                    Fair: 0,
                    Poor: 0,
                    VeryPoor: 0
                }
            }
        });

    } catch (error) {
        console.error("Error fetching bureau details:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch bureau details.",
            error: error.message
        });
    }
};



// export const bureauOverview = async (req, res) => {
//     try {

//         const baseMatch = {
//             "verificationChecklist.creditBureauCheck.bureauSource": { $exists: true }
//         };

//         const customerLookup = [
//             {
//                 $lookup: {
//                     from: "customers",
//                     localField: "customerId",
//                     foreignField: "_id",
//                     as: "customerDetails"
//                 }
//             },
//             { $unwind: "$customerDetails" }
//         ];

//         const [stats, bureauSources, creditScoreDistribution] = await Promise.all([

//             // ✅ Overall Statistics
//             ApplicationModel.aggregate([
//                 { $match: baseMatch },
//                 ...customerLookup,

//                 {
//                     $group: {
//                         _id: null,
//                         totalReportsCount: { $sum: 1 },
//                         totalVerified: {
//                             $sum: {
//                                 $cond: [
//                                     {
//                                         $or: [
//                                             { $eq: ["$breHistory.status", "APPROVED"] },
//                                             {
//                                                 $eq: [
//                                                     "$breHistory.response.rules_output.final_decision.Decision",
//                                                     "Approve"
//                                                 ]
//                                             }
//                                         ]
//                                     },
//                                     1,
//                                     0
//                                 ]
//                             }
//                         }

//                         ,
//                         avgCreditScore: {
//                             $avg: "$verificationChecklist.creditBureauCheck.bureauScore"
//                         },
//                         totalCost: {
//                             $sum: {
//                                 $ifNull: ["$verificationChecklist.creditBureauCheck.cost", 0]
//                             }
//                         }
//                     }
//                 },
//                 {
//                     $project: {
//                         _id: 0,
//                         totalReportsCount: 1,
//                         totalVerified: 1,
//                         avgCreditScore: "$avgCreditScore", // ❌ $round removed (DocumentDB safe)
//                         totalCost: 1
//                     }
//                 }
//             ]),

//             // ✅ Bureau Source-wise Statistics
//             ApplicationModel.aggregate([
//                 { $match: baseMatch },
//                 ...customerLookup,

//                 {
//                     $group: {
//                         _id: "$verificationChecklist.creditBureauCheck.bureauSource",
//                         totalCount: { $sum: 1 }
//                     }
//                 },
//                 {
//                     $group: {
//                         _id: null,
//                         totalReports: { $sum: "$totalCount" },
//                         sources: {
//                             $push: {
//                                 bureauSource: "$_id",
//                                 totalCount: "$totalCount"
//                             }
//                         }
//                     }
//                 },
//                 { $unwind: "$sources" },
//                 {
//                     $project: {
//                         _id: 0,
//                         bureauSource: "$sources.bureauSource",
//                         totalCount: "$sources.totalCount",
//                         percent: {
//                             $multiply: [
//                                 { $divide: ["$sources.totalCount", "$totalReports"] },
//                                 100
//                             ]
//                         }
//                     }
//                 },
//                 { $sort: { totalCount: -1 } }
//             ]),

//             // ✅ Credit Score Distribution
//             ApplicationModel.aggregate([
//                 {
//                     $match: {
//                         "verificationChecklist.creditBureauCheck.bureauScore": { $exists: true }
//                     }
//                 },
//                 ...customerLookup,

//                 {
//                     $group: {
//                         _id: null,
//                         Excellent: {
//                             $sum: { $cond: [{ $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] }, 1, 0] }
//                         },
//                         Good: {
//                             $sum: {
//                                 $cond: [
//                                     {
//                                         $and: [
//                                             { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 700] },
//                                             { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] }
//                                         ]
//                                     },
//                                     1,
//                                     0
//                                 ]
//                             }
//                         },
//                         Fair: {
//                             $sum: {
//                                 $cond: [
//                                     {
//                                         $and: [
//                                             { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] },
//                                             { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 700] }
//                                         ]
//                                     },
//                                     1,
//                                     0
//                                 ]
//                             }
//                         },
//                         Poor: {
//                             $sum: {
//                                 $cond: [
//                                     {
//                                         $and: [
//                                             { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 600] },
//                                             { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] }
//                                         ]
//                                     },
//                                     1,
//                                     0
//                                 ]
//                             }
//                         },
//                         VeryPoor: {
//                             $sum: {
//                                 $cond: [
//                                     { $lt: ["$verificationChecklist.creditBureauCheck.bureauScore", 600] },
//                                     1,
//                                     0
//                                 ]
//                             }
//                         }
//                     }
//                 },
//                 {
//                     $project: {
//                         _id: 0,
//                         Excellent: 1,
//                         Good: 1,
//                         Fair: 1,
//                         Poor: 1,
//                         VeryPoor: 1
//                     }
//                 }
//             ])

//         ]);

//         return res.status(200).json({
//             success: true,
//             message: "Credit bureau report statistics fetched successfully.",
//             data: {
//                 cartDetails: stats?.[0] || {
//                     totalReportsCount: 0,
//                     totalVerified: 0,
//                     avgCreditScore: 0,
//                     totalCost: 0
//                 },
//                 bureauSources: bureauSources || [],
//                 creditScoreDistribution: creditScoreDistribution?.[0] || {
//                     Excellent: 0,
//                     Good: 0,
//                     Fair: 0,
//                     Poor: 0,
//                     VeryPoor: 0
//                 }
//             }
//         });

//     } catch (error) {
//         console.error("Error fetching bureau details:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch bureau details.",
//             error: error.message
//         });
//     }
// };



export const trackApplication = async (req, res) => {
    try {
        const { role, _id: customerId } = req.user;
        const { applicationNumber } = req.params;

        if (!applicationNumber) {
            return res.status(400).json({
                success: false,
                message: "Application number is required",
            });
        }

        const application = await ApplicationModel.findOne({
            applicationNumber,
            customerId,
        }).select("applicationNumber status loanAmount tenure purpose priority interestRate assignedTo assignedAt assignedBy createdAt updatedAt");

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "No application found for the given number",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Application details fetched successfully",
            data: application,
        });
    } catch (error) {
        console.error("Error tracking application:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message,
        });
    }
};

//not in use
// export const aadhaarPanVerify = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         const { customerId, panCard, aadhaarNumber } = req.body;

//         // Validation: at least one of PAN or Aadhaar must be provided
//         if (!panCard && !aadhaarNumber) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Either PAN or Aadhaar number is required.",
//             });
//         }

//         // Build filters
//         const filters = {};
//         if (role === "CUSTOMER") {
//             filters._id = userId;
//         } else if (customerId) {
//             filters._id = customerId;
//         } else {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID is required for non-customer roles.",
//             });
//         }

//         // Determine document type & number
//         let docType = "";
//         let docNumber = "";

//         if (panCard) {
//             docType = "PAN";
//             docNumber = panCard.trim().toUpperCase();
//         } else if (aadhaarNumber) {
//             docType = "AADHAAR";
//             docNumber = aadhaarNumber.trim();
//         }

//         // ✅ Call DigiLocker / verification API
//         const responseDetail = await retrieveDigilockerDocument({ docType, docNumber });

//         if (!responseDetail?.success) {
//             return res.status(400).json({
//                 success: false,
//                 message: responseDetail?.message || `${docType} verification failed.`,
//             });
//         }

//         // ✅ Update customer document based on doc type
//         if (docType === "PAN") {
//             await CustomerModel.findOneAndUpdate(
//                 filters,
//                 {
//                     $set: {
//                         panCard: docNumber,
//                         isPanVerify: true,
//                         panResponse: responseDetail.data,
//                     },
//                 },
//                 { new: true }
//             );
//         } else if (docType === "AADHAAR") {
//             await CustomerModel.findOneAndUpdate(
//                 filters,
//                 {
//                     $set: {
//                         aadhaarNumber: docNumber,
//                         isAadhaarVerify: true,
//                         aadhaarResponse: responseDetail.data,
//                     },
//                 },
//                 { new: true }
//             );
//         }

//         // ✅ Return success
//         return res.status(200).json({
//             success: true,
//             message: `${docType} verification successful.`,
//             data: responseDetail.data,
//         });

//     } catch (error) {
//         console.error("Error in aadhaarPanVerify:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error.",
//             error: error.message,
//         });
//     }
// };


export const bulkUpdateApplicationStatus = async (req, res) => {
    try {
        const { _id: userId } = req.user;
        const { applicationIds, status, remarks } = req.body;

        // Validate input
        if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
            return res.status(400).json({
                success: false,
                message: "applicationIds must be a non-empty array.",
            });
        }

        if (!status) {
            return res.status(400).json({
                success: false,
                message: "New status is required.",
            });
        }

        // Prepare statusHistory object
        const historyEntry = {
            status,
            timestamp: new Date(),
            changedBy: userId,
            remarks: remarks || "",
        };

        // Update applications with new status and push history
        const result = await ApplicationModel.updateMany(
            { _id: { $in: applicationIds } },
            {
                $set: { status },
                $push: { statusHistory: historyEntry }
            }
        );

        // Return response
        return res.status(200).json({
            success: true,
            message: "Application statuses updated and history saved successfully.",
            matchedCount: result.matchedCount,
            modifiedCount: result.modifiedCount,
        });

    } catch (error) {
        console.error("❌ Error in bulkUpdateApplicationStatus:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error while updating application statuses.",
            error: error.message,
        });
    }
};




export const softDeleteLoanApplication = async (req, res) => {
    try {
        const { id } = req.params;

        // ⭐ Validate ObjectId before querying
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid application ID",
            });
        }

        const user = req.user;

        const application = await ApplicationModel.findById(id);

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found",
            });
        }

        if (application.isDeleted) {
            return res.status(400).json({
                success: false,
                message: "Application already deleted",
            });
        }

        // Soft delete
        application.isDeleted = true;
        application.deletedAt = new Date();
        application.deletedBy = user._id;

        await application.save();

        return res.status(200).json({
            success: true,
            message: "Application soft deleted successfully",
        });

    } catch (error) {
        console.error("Soft delete error:", error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};



// Export applications with search and date range (same filters as getLoanApplication)
export const exportApplications = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        let { search, status, customerId, applicationType, priority, startDate, endDate } = req.query;

        // ===== Build Filters (same as getLoanApplication) =====
        let filters = { isDeleted: false };

        // Role-based filtering with deletion check
        if (role === "CUSTOMER") {
            const customer = await CustomerModel.findById(userId).select("isDeleted");
            if (!customer || customer.isDeleted) {
                return res.status(403).json({
                    success: false,
                    message: "Customer account not found or has been deleted",
                });
            }
            filters.customerId = userId;
        } else if (role === "SUPPORT") {
            const { UserModel } = await import("./model/userModel.js");
            const supportUser = await UserModel.findById(userId).select("isDeleted");
            if (!supportUser || supportUser.isDeleted) {
                return res.status(403).json({
                    success: false,
                    message: "Support user account not found or has been deleted",
                });
            }
            filters.assignedTo = userId;
        }

        // Customer ID filter
        if (customerId) {
            const customer = await CustomerModel.findById(customerId).select("isDeleted");
            if (!customer || customer.isDeleted) {
                return res.status(404).json({
                    success: false,
                    message: "Customer not found or has been deleted",
                });
            }
            filters.customerId = customerId;
        }

        // Status filter
        if (status) {
            filters.status = status;
        }

        // Priority filter
        if (priority) {
            filters.priority = priority;
        }

        // ==============================
        // Application Type filter (NEW / REAPPLY logic)
        // ==============================
        if (applicationType) {
            if (applicationType === "REAPPLY") {
                filters.applicationSource = "REAPPLY";
            } else if (applicationType === "NEW") {
                filters.applicationSource = { $ne: "REAPPLY" };
            }
        }


        // Search filter
        if (search) {
            const searchRegex = new RegExp(search, "i");

            const matchedCustomers = await CustomerModel.find({
                isDeleted: { $ne: true },
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                    { email: searchRegex },
                    { customerUniqueId: searchRegex },
                ],
            }).select("_id").lean();

            const customerIds = matchedCustomers.map(c => c._id);

            filters.$and = [
                ...(filters.$and || []),
                {
                    $or: [
                        { customerId: { $in: customerIds } },
                        { loanNumber: searchRegex },
                        { applicationNumber: searchRegex },
                        { purpose: searchRegex },
                    ]
                }
            ];
        }

        // Date range filter (Frontend sends IST dates, DB stores UTC)
        if (startDate || endDate) {
            filters.createdAt = {};
            if (startDate) {
                // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                filters.createdAt.$gte = startUTC;
            }
            if (endDate) {
                // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                filters.createdAt.$lte = endUTC;
            }
        }

        // Fetch ALL matching applications (no pagination)
        const applications = await ApplicationModel.find(filters)
            .sort({ createdAt: -1, updatedAt: -1 })
            .populate({
                path: "customerId",
                select: "fullName email mobile customerUniqueId",
            })
            .populate({
                path: "assignedTo",
                select: "fullName email mobile",
            })
            .lean();

        if (applications.length === 0) {
            return res.status(200).json({
                success: false,
                message: "No data to export",
            });
        }

        // Format data for export with readable headers
        const exportData = applications.map(app => ({
            "Application Number": app.applicationNumber || "",
            "Application Type": app.applicationSource || "NEW",
            "Customer Name": app.customerId?.fullName || "",
            "Customer Email": app.customerId?.email || "",
            "Customer Mobile": app.customerId?.mobile || "",
            // "Customer ID": app.customerId?.customerUniqueId || "",
            "Requested Amount": app.requestedLoanAmount || 0,
            "Approved Amount": app.approvedLoanAmount || 0,
            "Net Disbursal": app.netDisbursalAmount || 0,
            "Tenure": app.tenure || 0,
            "Tenure Unit": app.tenureUnit || "",
            "Interest Rate": app.interestRate || 0,
            "EMI Amount": app.emiAmount || 0,
            // "Processing Fee": app.processingFee || 0,
            "Status": app.status || "",
            "Autopay Status": app.autopayStatus || "",
            // "Priority": app.priority || "",
            // "CIBIL Score": app.cibilScore || 0,
            // "Assigned To": app.assignedTo?.fullName || "",
            // "Disbursement Status": app.disbursementStatus || "",
            "Applied Date": app.appliedDate ? new Date(app.appliedDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
            //  "Disbursement Date": app.disbursementDate ? new Date(app.disbursementDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }): "",
            // "Created At": app.createdAt ? new Date(app.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }): "",

        }));

        // Generate CSV content
        const headers = Object.keys(exportData[0]);
        const csvRows = [
            headers.join(","),
            ...exportData.map(row =>
                headers.map(header => {
                    const value = row[header];
                    if (typeof value === "string" && (value.includes(",") || value.includes('"') || value.includes("\n"))) {
                        return `"${value.replace(/"/g, '""')}"`;
                    }
                    return value;
                }).join(",")
            )
        ];

        const csvContent = csvRows.join("\n");
        const filename = `applications_export_${new Date().toISOString().split("T")[0]}.csv`;

        // Set headers for file download
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

        return res.status(200).send(csvContent);

    } catch (error) {
        console.error("Error exporting applications:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
        });
    }
}

export const getUpcomingDues = async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const twoDaysLater = new Date(today);
        twoDaysLater.setDate(today.getDate() + 2);
        twoDaysLater.setHours(23, 59, 59, 999);

        const loans = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: false,
                    totalOutstanding: { $gt: 0 },
                    status: { $nin: ["CLOSED", "SETTLED", "WRITTEN_OFF"] },
                    nextDueDate: {
                        $gte: today,
                        $lte: twoDaysLater,
                    },
                },
            },
            {
                $lookup: {
                    from: "customers", // collection name in MongoDB
                    localField: "customerId",
                    pipeline: [{ $project: { fullName: 1 } }], // Only fetch fullName
                    foreignField: "_id",
                    as: "customer",
                },
            },
            {
                $unwind: {
                    path: "$customer",
                    preserveNullAndEmptyArrays: true,
                },
            },
            {
                $project: {
                    _id: 1,
                    loanNumber: 1,
                    nextDueDate: 1,
                    emiAmount: 1,
                    totalOutstanding: 1,
                    status: 1,
                    customerName: { $ifNull: ["$customer.fullName", "-"] },
                },
            },
            {
                $sort: { nextDueDate: 1 },
            },
        ]);

        const responseData = loans.map(loan => ({
            _id: loan._id,
            customerName: loan.customerName || "-",
            loanNumber: loan.loanNumber,
            dueDate: loan.nextDueDate,
            dueAmount: loan.emiAmount || loan.totalOutstanding,
            status: "UPCOMING"
        }));

        return res.status(200).json({
            success: true,
            message: "Upcoming due details fetched successfully",
            data: responseData
        });

    } catch (error) {
        console.error("Upcoming Dues Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch upcoming dues"
        });
    }
};

// Reset isSubmit for application and customer by applicationNumber
export const resetApplicationSubmit = async (req, res) => {
  try {
    const { applicationNumber } = req.params;

    if (!applicationNumber) {
      return res.status(400).json({
        success: false,
        message: "applicationNumber is required"
      });
    }

    const application = await ApplicationModel.findOne({ applicationNumber:applicationNumber });

    if (!application) {
      return res.status(404).json({
        success: false,
        message: "Application not found"
      });
    }

    // Reset application submit
    application.isSubmit = false;
    await application.save();

    // Reset customer submit
    const customer = await CustomerModel.findByIdAndUpdate(
      application.customerId,
      { $set: { isSubmit: false } },
      { new: true }
    );

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found for this application"
      });
    }

    return res.status(200).json({
      success: true,
      message: "isSubmit reset successfully for application and customer",
      data: {
        applicationNumber: application.applicationNumber,
        applicationId: application._id,
        customerId: customer._id
      }
    });

  } catch (error) {
    console.error("Reset Application Submit Error:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};
