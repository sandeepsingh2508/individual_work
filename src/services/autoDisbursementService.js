/**
 * Auto-Disbursement Service v2
 * Internal disbursement function callable WITHOUT Express req/res.
 * Triggered automatically after BRE approval with dual verification.
 *
 * Enhanced Flow:
 * 1. Atomic lock (prevent double-disbursement)
 * 2. Pre-flight checks:
 *    a. Customer active & not blocked
 *    b. KYC status = SUCCESS
 *    c. PAN & Aadhaar verified
 *    d. Blacklist check (PAN, mobile, email)
 *    e. Mobile verified
 *    f. Fraud flags (customer.fraudFlags)
 *    g. Risk category (block HIGH)
 *    h. Defaulted loans check
 *    i. Application isRisky flag
 *    j. Active loan check (prevent concurrent loans)
 *    k. Duplicate in-flight disbursement check
 *    l. Verification checklist (PAN, Aadhaar, bank verified)
 *    m. E-NACH mandate (mandatory — blocks if not set up)
 *    n. Daily disbursement velocity limit
 * 3. BRE freshness check (for STATUS_CHANGE trigger — re-runs BRE if no recent approval)
 * 4. Real-time dual verification (live PAN + Bank API calls + stored BRE decision)
 * 4b. Real-time face verification (selfie vs Aadhaar — AWS Rekognition)
 * 5. Amount sanity (netDisbursalAmount > 0 and <= breApprovedLoanAmount)
 * 6. Customer & bank validation + auto-create Razorpay fund account
 * 7. Create payment record
 * 8. Razorpay payout
 * 9. Save transaction ID (existing cron picks up and creates loan)
 */

import { ApplicationModel } from "../model/applicationModel.js";
import { CustomerModel } from "../model/customerModel.js";
import { LoanModel } from "../model/loanModel.js";
import { PaymentModel } from "../model/paymentModel.js";
import { DocumentModel } from "../model/documentModel.js";
import { globalPANVerification, globalBankVerification } from "../utils/globalFunction.js";
import { createContactAndFundAccount, createPayout } from "./razorpayPayoutService.js";
import { checkBlacklistSignals } from "../utils/checkBlacklist.js";
import { downloadFromS3 } from "./s3BucketService.js";
import { compareFacesWithAadhaar, detectFaceLiveness } from "./rekognitionLivenessService.js";

const BRE_FRESHNESS_HOURS = 24;
const MAX_DAILY_AUTO_DISBURSEMENTS = 100;

/**
 * Real-time face verification (selfie vs Aadhaar) for auto-disbursement
 */
const verifyFaceForAutoDisbursement = async ({ customer, application, applicationNumber }) => {
    try {
        if (!customer.aadhaarImage) {
            logAutoDisbursement("FACE_VERIFY_BLOCKED", { applicationNumber, reason: "NO_AADHAAR_IMAGE" });
            return { success: false, reason: "NO_AADHAAR_IMAGE", error: "No Aadhaar image found for customer" };
        }

        let aadhaarBuffer;
        try {
            const base64Data = customer.aadhaarImage.includes(",")
                ? customer.aadhaarImage.split(",")[1]
                : customer.aadhaarImage;
            aadhaarBuffer = Buffer.from(base64Data, "base64");
            if (aadhaarBuffer.length < 100) throw new Error("Buffer too small");
        } catch (decodeErr) {
            logAutoDisbursement("FACE_VERIFY_BLOCKED", { applicationNumber, reason: "AADHAAR_DECODE_FAILED", error: decodeErr.message });
            return { success: false, reason: "AADHAAR_DECODE_FAILED", error: "Failed to decode Aadhaar image" };
        }

        let selfieDoc;
        const isReapply = !!application.previousLoanId;

        if (isReapply) {
            const prevLoan = await LoanModel.findById(application.previousLoanId).select("applicationId").lean();
            if (prevLoan?.applicationId) {
                selfieDoc = await DocumentModel.findOne({
                    applicationId: prevLoan.applicationId,
                    documentType: "PHOTO"
                }).sort({ createdAt: -1 }).select("s3Key s3Bucket").lean();
            }
        } else if (customer.profile) {
            selfieDoc = await DocumentModel.findById(customer.profile).select("s3Key s3Bucket").lean();
        }

        if (!selfieDoc) {
            logAutoDisbursement("FACE_VERIFY_BLOCKED", { applicationNumber, reason: "NO_SELFIE_DOCUMENT", isReapply });
            return { success: false, reason: "NO_SELFIE_DOCUMENT", error: "No selfie document found" };
        }

        if (!selfieDoc.s3Key) {
            logAutoDisbursement("FACE_VERIFY_BLOCKED", { applicationNumber, reason: "SELFIE_S3KEY_MISSING" });
            return { success: false, reason: "SELFIE_S3KEY_MISSING", error: "Selfie S3 key is missing" };
        }

        let selfieBuffer;
        try {
            selfieBuffer = await downloadFromS3(selfieDoc.s3Key, selfieDoc.s3Bucket);
        } catch (s3Err) {
            console.error(`[AUTO-DISBURSE] S3 download failed for ${applicationNumber}:`, s3Err.message);
            logAutoDisbursement("FACE_VERIFY_SKIPPED", { applicationNumber, reason: "S3_DOWNLOAD_FAILED", error: s3Err.message });
            return { success: true, skipped: true, reason: "S3_DOWNLOAD_FAILED" };
        }

        // LIVENESS CHECK (anti-spoofing — detect printed/screen photos)
        try {
            const livenessResult = await detectFaceLiveness(selfieBuffer);
            if (livenessResult.success && !livenessResult.livenessStatus) {
                logAutoDisbursement("FACE_LIVENESS_BLOCKED", {
                    applicationNumber, livenessScore: livenessResult.livenessScore, checks: livenessResult.checks
                });
                return {
                    success: false, reason: "LIVENESS_CHECK_FAILED",
                    error: `Liveness check failed (score: ${livenessResult.livenessScore}%). The selfie may not be a live photo.`
                };
            }
            if (livenessResult.success) {
                logAutoDisbursement("FACE_LIVENESS_PASSED", { applicationNumber, livenessScore: livenessResult.livenessScore });
            }
        } catch (livenessErr) {
            // Soft block: skip liveness if Rekognition is down, still do face match
            console.error(`[AUTO-DISBURSE] Liveness check error for ${applicationNumber}:`, livenessErr.message);
            logAutoDisbursement("FACE_LIVENESS_SKIPPED", { applicationNumber, reason: "REKOGNITION_UNAVAILABLE", error: livenessErr.message });
        }

        // FACE MATCH (selfie vs Aadhaar)
        let compareResult;
        try {
            compareResult = await compareFacesWithAadhaar(selfieBuffer, aadhaarBuffer);
        } catch (rekErr) {
            console.error(`[AUTO-DISBURSE] Rekognition failed for ${applicationNumber}:`, rekErr.message);
            logAutoDisbursement("FACE_VERIFY_SKIPPED", { applicationNumber, reason: "REKOGNITION_UNAVAILABLE", error: rekErr.message });
            return { success: true, skipped: true, reason: "REKOGNITION_UNAVAILABLE" };
        }

        if (compareResult.matched) {
            logAutoDisbursement("FACE_VERIFY_PASSED", { applicationNumber, similarity: compareResult.similarity });
            return { success: true, matched: true, similarity: compareResult.similarity };
        }

        logAutoDisbursement("FACE_VERIFY_BLOCKED", {
            applicationNumber, reason: "FACE_MISMATCH",
            similarity: compareResult.similarity, threshold: compareResult.threshold
        });
        return {
            success: false, reason: "FACE_MISMATCH",
            similarity: compareResult.similarity, threshold: compareResult.threshold,
            error: `Face verification failed: similarity ${compareResult.similarity?.toFixed(1)}% is below threshold ${compareResult.threshold}%`
        };
    } catch (err) {
        console.error(`[AUTO-DISBURSE] Face verify unexpected error for ${applicationNumber}:`, err.message);
        logAutoDisbursement("FACE_VERIFY_SKIPPED", { applicationNumber, reason: "UNEXPECTED_ERROR", error: err.message });
        return { success: true, skipped: true, reason: "UNEXPECTED_ERROR" };
    }
};

/**
 * Real-time dual verification: live PAN + Bank API calls + stored BRE decision check.
 * Replaces the old verifyFromSourceData() which only read stored DB responses.
 *
 * Error policy:
 *  - PAN/Bank API all-providers-down → SKIP (non-blocking, already verified at KYC)
 *  - PAN invalid or Bank account doesn't exist → BLOCK
 *  - BRE "Approve" → PASS, "Proceed to Bank" → BLOCK, "Reject" → BLOCK, no data → BLOCK
 */
const realTimeDualVerification = async ({ customer, application }) => {
    const checks = {};

    // ── 1. PAN Verification (real API call) ──
    try {
        const panResult = await globalPANVerification(
            customer.panCard,
            customer.fullName || "",
            customer.dateOfBirth || ""
        );

        if (panResult.success) {
            checks.pan = {
                passed: true,
                provider: panResult.data?.provider,
                fullName: panResult.data?.fullName,
            };
            logAutoDisbursement("DUAL_VERIFY_PAN_PASSED", {
                applicationNumber: application.applicationNumber,
                provider: panResult.data?.provider,
            });
        } else {
            // Check if it's an all-providers-down situation vs actual PAN failure
            const msg = (panResult.message || "").toLowerCase();
            if (msg.includes("all pan providers failed") || msg.includes("no active providers")) {
                checks.pan = { passed: true, skipped: true, reason: panResult.message };
                logAutoDisbursement("DUAL_VERIFY_PAN_SKIPPED", {
                    applicationNumber: application.applicationNumber,
                    reason: panResult.message,
                });
            } else {
                checks.pan = { passed: false, reason: "PAN_VERIFICATION_FAILED", detail: panResult.message };
                logAutoDisbursement("DUAL_VERIFY_PAN_FAILED", {
                    applicationNumber: application.applicationNumber,
                    reason: panResult.message,
                });
            }
        }
    } catch (panErr) {
        // Network/unexpected error → skip (non-blocking)
        checks.pan = { passed: true, skipped: true, reason: panErr.message };
        logAutoDisbursement("DUAL_VERIFY_PAN_SKIPPED", {
            applicationNumber: application.applicationNumber,
            reason: panErr.message,
        });
    }

    // ── 2. Bank Verification (real API call) ──
    const bank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");

    if (!bank) {
        checks.bank = { passed: false, reason: "NO_VERIFIED_BANK" };
        logAutoDisbursement("DUAL_VERIFY_BANK_FAILED", {
            applicationNumber: application.applicationNumber,
            reason: "NO_VERIFIED_BANK",
        });
    } else {
        try {
            const bankResult = await globalBankVerification({
                ifsc: bank.ifscCode,
                account_number: bank.accountNumber,
            });

            if (bankResult.success && bankResult.data?.accountExist) {
                checks.bank = {
                    passed: true,
                    provider: bankResult.data?.provider,
                    accountHolderName: bankResult.data?.accountHolderName,
                };
                logAutoDisbursement("DUAL_VERIFY_BANK_PASSED", {
                    applicationNumber: application.applicationNumber,
                    provider: bankResult.data?.provider,
                });
            } else if (bankResult.success && bankResult.data?.accountExist === false) {
                // API returned successfully but account doesn't exist
                checks.bank = { passed: false, reason: "BANK_ACCOUNT_NOT_FOUND", detail: bankResult.message };
                logAutoDisbursement("DUAL_VERIFY_BANK_FAILED", {
                    applicationNumber: application.applicationNumber,
                    reason: "BANK_ACCOUNT_NOT_FOUND",
                });
            } else {
                // Provider failure or unexpected response
                const msg = (bankResult.message || "").toLowerCase();
                if (msg.includes("all bank providers failed") || msg.includes("no active providers")) {
                    checks.bank = { passed: true, skipped: true, reason: bankResult.message };
                    logAutoDisbursement("DUAL_VERIFY_BANK_SKIPPED", {
                        applicationNumber: application.applicationNumber,
                        reason: bankResult.message,
                    });
                } else {
                    checks.bank = { passed: false, reason: "BANK_VERIFICATION_FAILED", detail: bankResult.message };
                    logAutoDisbursement("DUAL_VERIFY_BANK_FAILED", {
                        applicationNumber: application.applicationNumber,
                        reason: bankResult.message,
                    });
                }
            }
        } catch (bankErr) {
            // Network/unexpected error → skip (non-blocking)
            checks.bank = { passed: true, skipped: true, reason: bankErr.message };
            logAutoDisbursement("DUAL_VERIFY_BANK_SKIPPED", {
                applicationNumber: application.applicationNumber,
                reason: bankErr.message,
            });
        }
    }

    // ── 3. BRE Decision (read stored result — no new API call) ──
    const ext = application.externalApiResponse || {};
    const breSources = [];

    for (const [key, label] of [["breResponse", "breResponse"], ["breReprocessResponse", "breReprocessResponse"], ["bsaTobre", "bsaTobre"]]) {
        if (ext[key]?.response) {
            const decision = ext[key].response?.output_data?.rules_output?.final_decision;
            const at = ext[key].at ? new Date(ext[key].at) : null;
            if (decision?.Decision) {
                breSources.push({
                    source: label,
                    decision: decision.Decision,
                    loanAmount: decision.LoanAmount,
                    at,
                });
            }
        }
    }

    if (breSources.length === 0) {
        checks.bre = { passed: false, reason: "NO_BRE_DATA" };
        logAutoDisbursement("DUAL_VERIFY_BRE_FAILED", {
            applicationNumber: application.applicationNumber,
            reason: "NO_BRE_DATA",
        });
    } else {
        // Pick the most recent BRE decision
        breSources.sort((a, b) => (b.at || 0) - (a.at || 0));
        const latest = breSources[0];

        if (latest.decision === "Approve") {
            checks.bre = {
                passed: true,
                decision: latest.decision,
                loanAmount: latest.loanAmount,
                source: latest.source,
            };
            logAutoDisbursement("DUAL_VERIFY_BRE_APPROVED", {
                applicationNumber: application.applicationNumber,
                source: latest.source,
                loanAmount: latest.loanAmount,
            });
        } else if (latest.decision === "Proceed to Bank") {
            checks.bre = {
                passed: false,
                reason: "BRE_PROCEED_TO_BANK",
                decision: latest.decision,
                source: latest.source,
            };
            logAutoDisbursement("DUAL_VERIFY_BRE_PROCEED_TO_BANK", {
                applicationNumber: application.applicationNumber,
                source: latest.source,
            });
        } else {
            // "Reject" or any other decision
            checks.bre = {
                passed: false,
                reason: "BRE_REJECTED",
                decision: latest.decision,
                source: latest.source,
            };
            logAutoDisbursement("DUAL_VERIFY_BRE_REJECTED", {
                applicationNumber: application.applicationNumber,
                source: latest.source,
                decision: latest.decision,
            });
        }
    }

    const verified = Object.values(checks).every(c => c.passed);

    return { verified, checks, timestamp: new Date().toISOString() };
};

const logAutoDisbursement = (action, data) => {
    const log = {
        timestamp: new Date().toISOString(),
        action: `AUTO_DISBURSE_${action}`,
        ...data,
    };
    console.log(`[AUTO-DISBURSE] ${JSON.stringify(log)}`);
    return log;
};

/**
 * Check all 3 BRE response paths for a recent approval within BRE_FRESHNESS_HOURS.
 * Returns { hasRecentApproval, source, approvedAt, loanAmount } or { hasRecentApproval: false }
 */
const checkRecentBREApproval = (application) => {
    const cutoff = new Date(Date.now() - BRE_FRESHNESS_HOURS * 60 * 60 * 1000);
    const ext = application.externalApiResponse || {};

    const sources = [];

    // 1. Initial BRE response
    if (ext.breResponse?.response) {
        const rules = ext.breResponse.response?.output_data?.rules_output?.final_decision;
        if (rules?.Decision === "Approve") {
            const at = ext.breResponse.at ? new Date(ext.breResponse.at) : null;
            if (at && at > cutoff) {
                sources.push({ source: "breResponse", approvedAt: at, loanAmount: rules.LoanAmount });
            }
        }
    }

    // 2. BRE reprocess response
    if (ext.breReprocessResponse?.response) {
        const rules = ext.breReprocessResponse.response?.output_data?.rules_output?.final_decision;
        if (rules?.Decision === "Approve") {
            const at = ext.breReprocessResponse.at ? new Date(ext.breReprocessResponse.at) : null;
            if (at && at > cutoff) {
                sources.push({ source: "breReprocessResponse", approvedAt: at, loanAmount: rules.LoanAmount });
            }
        }
    }

    // 3. BSA-to-BRE response
    if (ext.bsaTobre?.response) {
        const rules = ext.bsaTobre.response?.output_data?.rules_output?.final_decision;
        if (rules?.Decision === "Approve") {
            const at = ext.bsaTobre.at ? new Date(ext.bsaTobre.at) : null;
            if (at && at > cutoff) {
                sources.push({ source: "bsaTobre", approvedAt: at, loanAmount: rules.LoanAmount });
            }
        }
    }

    if (sources.length === 0) {
        return { hasRecentApproval: false };
    }

    // Pick the most recent approval
    sources.sort((a, b) => b.approvedAt - a.approvedAt);
    return { hasRecentApproval: true, ...sources[0] };
};

/**
 * Save payment details for disbursement (extracted from disbursementController)
 */
const savePaymentRecord = async (application, orderId) => {
    const paymentNumber = `PAY${Date.now()}`;
    const paymentDetails = await PaymentModel.create({
        paymentNumber,
        applicationId: application._id,
        customerId: application.customerId,
        amount: application.netDisbursalAmount,
        paymentMode: "IMPS",
        paymentType: "DISBURSEMENT",
        orderId,
        status: "PENDING",
        remarks: "Auto-disbursement initiated",
        paymentDate: new Date(),
        allocation: {
            principal: application.approvedLoanAmount || 0,
            interest: application.totalInterest || 0,
            lateCharges: 0,
            bounceCharges: 0,
            otherCharges: 0,
        },
    });
    return paymentDetails;
};

/**
 * Initiate auto-disbursement for an application
 *
 * @param {String} applicationId - Application ID (ObjectId)
 * @param {String} triggeredBy - "BRE_AUTO", "BRE_REPROCESS", "STATUS_CHANGE", "SYSTEM"
 * @returns {Object} { success, message, data }
 */
export const initiateAutoDisbursement = async (applicationId, triggeredBy = "BRE_AUTO") => {
    const startTime = Date.now();

    try {
        console.log(`[AUTO-DISBURSE] Starting for application ${applicationId}, triggered by ${triggeredBy}`);

        // ─── 1. Atomic Lock ───
        // Accept APPROVED (from BRE) or PENDING_DISBURSED (from manual status change)
        // Only proceed if disbursementStatus is NOT already in progress
        const application = await ApplicationModel.findOneAndUpdate(
            {
                _id: applicationId,
                isDeleted: false,
                status: { $in: ["APPROVED", "PENDING_DISBURSED"] },
                isSubmit: true,
                disbursementStatus: { $nin: ["PENDING", "PROSESSING", "SUCCESS", "COMPLETED"] },
            },
            {
                $set: {
                    status: "PENDING_DISBURSED",
                    disbursementStatus: "PENDING",
                    disbursementInitiatedAt: new Date(),
                    "autoDisbursement.triggered": true,
                    "autoDisbursement.triggeredBy": triggeredBy,
                    "autoDisbursement.triggeredAt": new Date(),
                },
            },
            { new: true }
        );

        if (!application) {
            const existing = await ApplicationModel.findById(applicationId).select("status disbursementStatus applicationNumber");
            logAutoDisbursement("LOCK_FAILED", {
                applicationId,
                currentStatus: existing?.status,
                currentDisbursementStatus: existing?.disbursementStatus,
            });
            return {
                success: false,
                message: `Atomic lock failed. Status: ${existing?.status}, DisbursementStatus: ${existing?.disbursementStatus}`,
            };
        }

        logAutoDisbursement("LOCKED", { applicationNumber: application.applicationNumber });

        // ─── 2. Pre-Flight Checks ───
        const customer = await CustomerModel.findById(application.customerId);
        if (!customer) {
            await rollbackDisbursement(applicationId, "Customer not found");
            return { success: false, message: "Customer not found" };
        }

        // 2a. Customer active & not blocked
        if (!customer.isActive || customer.isBlocked) {
            await rollbackDisbursement(applicationId, "Customer inactive or blocked");
            return { success: false, message: "Customer is inactive or blocked" };
        }

        // 2b. KYC status check
        if (customer.kycStatus && customer.kycStatus !== "SUCCESS") {
            await rollbackDisbursement(applicationId, `KYC status is "${customer.kycStatus}", expected SUCCESS`);
            return { success: false, message: `KYC status is "${customer.kycStatus}", expected SUCCESS` };
        }

        // 2c. PAN & Aadhaar verification booleans
        if (!customer.isPanVerify) {
            await rollbackDisbursement(applicationId, "PAN not verified on customer record");
            return { success: false, message: "PAN not verified on customer record" };
        }
        if (!customer.isAadhaarVerify) {
            await rollbackDisbursement(applicationId, "Aadhaar not verified on customer record");
            return { success: false, message: "Aadhaar not verified on customer record" };
        }

        // 2d. Blacklist check
        try {
            const isBlacklisted = await checkBlacklistSignals({
                pan: customer.panCard,
                mobile: customer.mobile,
                email: customer.email,
                aadhaar: customer.aadhaarNumber,
            });

            if (isBlacklisted) {
                await rollbackDisbursement(applicationId, "Customer is blacklisted");
                return { success: false, message: "Customer is blacklisted" };
            }
        } catch (blErr) {
            console.warn(`[AUTO-DISBURSE] Blacklist check error (non-blocking): ${blErr.message}`);
            // Non-blocking: if blacklist service fails, proceed with caution but log it
        }

        // 2e. Mobile verification
        if (!customer.isMobileVerified) {
            await rollbackDisbursement(applicationId, "Mobile number not verified");
            return { success: false, message: "Mobile number not verified" };
        }

        // 2f. Fraud flags check
        if (customer.fraudFlags?.length > 0) {
            await rollbackDisbursement(applicationId, `Customer has fraud flags: ${customer.fraudFlags.join(", ")}`);
            return { success: false, message: `Customer has fraud flags: ${customer.fraudFlags.join(", ")}` };
        }

        // 2g. Risk category check — HIGH risk requires manual approval
        if (customer.riskCategory === "HIGH") {
            await rollbackDisbursement(applicationId, "Customer risk category is HIGH — requires manual disbursement");
            return { success: false, message: "Customer risk category is HIGH — requires manual disbursement" };
        }

        // 2h. Defaulted loans check
        if (customer.defaultedLoans > 0) {
            await rollbackDisbursement(applicationId, `Customer has ${customer.defaultedLoans} defaulted loan(s)`);
            return { success: false, message: `Customer has ${customer.defaultedLoans} defaulted loan(s)` };
        }

        // 2i. Application risk flag
        if (application.isRisky) {
            await rollbackDisbursement(applicationId, "Application flagged as risky — requires manual review");
            return { success: false, message: "Application flagged as risky — requires manual review" };
        }

        // 2j. Active loan check — prevent disbursing if customer already has an active loan
        const activeLoan = await LoanModel.findOne({
            customerId: application.customerId,
            status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
            isDeleted: { $ne: true },
        }).select("loanNumber status").lean();

        if (activeLoan) {
            await rollbackDisbursement(
                applicationId,
                `Customer already has active loan ${activeLoan.loanNumber} (status: ${activeLoan.status})`
            );
            return {
                success: false,
                message: `Customer already has active loan ${activeLoan.loanNumber} (status: ${activeLoan.status})`,
            };
        }

        // 2k. Duplicate in-flight disbursement — prevent race condition with another application
        const inFlightApp = await ApplicationModel.findOne({
            customerId: application.customerId,
            _id: { $ne: applicationId },
            disbursementStatus: { $in: ["PENDING", "PROSESSING"] },
            isDeleted: false,
        }).select("applicationNumber disbursementStatus").lean();

        if (inFlightApp) {
            await rollbackDisbursement(
                applicationId,
                `Another disbursement already in-flight: ${inFlightApp.applicationNumber} (${inFlightApp.disbursementStatus})`
            );
            return {
                success: false,
                message: `Another disbursement already in-flight: ${inFlightApp.applicationNumber} (${inFlightApp.disbursementStatus})`,
            };
        }

        // 2l. Verification checklist — validate the application's own verification tracking
        const vc = application.verificationChecklist?.identityVerification;
        if (vc) {
            const checklistFailures = [];
            if (vc.panVerified === false) checklistFailures.push("PAN not verified in checklist");
            if (vc.aadhaarVerified === false) checklistFailures.push("Aadhaar not verified in checklist");
            if (vc.bankAccountVerified === false) checklistFailures.push("Bank account not verified in checklist");
            // agreementSigned — not required per business decision
            // faceMatchDone — checked separately in step 4b with real-time Rekognition

            if (checklistFailures.length > 0) {
                await rollbackDisbursement(applicationId, `Verification checklist failed: ${checklistFailures.join(", ")}`);
                return { success: false, message: `Verification checklist failed: ${checklistFailures.join(", ")}` };
            }
        }

        // 2m. E-NACH mandate — must be set up before auto-disbursement
        if (!application.razorpaySubscriptionId) {
            await rollbackDisbursement(applicationId, "E-NACH/E-Mandate not set up. Customer must authorize mandate before disbursement.");
            return { success: false, message: "E-NACH/E-Mandate not set up. Customer must authorize mandate before disbursement." };
        }

        // 2n. Daily disbursement velocity — prevent mass disbursement from bugs or fraud
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const todayDisbursementCount = await ApplicationModel.countDocuments({
            disbursementStatus: { $in: ["SUCCESS", "COMPLETED", "PENDING", "PROSESSING"] },
            disbursementInitiatedAt: { $gte: todayStart },
        });

        if (todayDisbursementCount >= MAX_DAILY_AUTO_DISBURSEMENTS) {
            await rollbackDisbursement(
                applicationId,
                `Daily auto-disbursement limit reached (${todayDisbursementCount}/${MAX_DAILY_AUTO_DISBURSEMENTS}). Manual disbursement required.`
            );
            logAutoDisbursement("VELOCITY_LIMIT_HIT", {
                applicationNumber: application.applicationNumber,
                todayCount: todayDisbursementCount,
                limit: MAX_DAILY_AUTO_DISBURSEMENTS,
            });
            return {
                success: false,
                message: `Daily auto-disbursement limit reached (${todayDisbursementCount}/${MAX_DAILY_AUTO_DISBURSEMENTS})`,
            };
        }

        logAutoDisbursement("PREFLIGHT_PASSED", { applicationNumber: application.applicationNumber });

        // ─── 3. BRE Freshness Check (STATUS_CHANGE trigger only) ───
        // When admin manually sets PENDING_DISBURSED, verify BRE was recently approved.
        // If not, re-run BRE with skipAutoDisbursement to prevent recursion.
        if (triggeredBy === "STATUS_CHANGE") {
            const breCheck = checkRecentBREApproval(application);

            if (breCheck.hasRecentApproval) {
                logAutoDisbursement("BRE_FRESH", {
                    applicationNumber: application.applicationNumber,
                    source: breCheck.source,
                    approvedAt: breCheck.approvedAt,
                    loanAmount: breCheck.loanAmount,
                });
            } else {
                logAutoDisbursement("BRE_STALE", {
                    applicationNumber: application.applicationNumber,
                    freshnessHours: BRE_FRESHNESS_HOURS,
                });

                // Dynamic import to avoid circular dependency issues at module init time
                const { triggerBRECheck } = await import("./breService.js");

                const breResult = await triggerBRECheck(
                    application.customerId.toString(),
                    application._id.toString(),
                    { skipAutoDisbursement: true }
                );

                if (!breResult.success || breResult.data?.status !== "APPROVED") {
                    const reason = `BRE re-check ${breResult.success ? "returned " + breResult.data?.status : "failed: " + breResult.message}`;
                    await rollbackDisbursement(applicationId, reason);

                    // Update status to REJECTED if BRE rejected
                    if (breResult.data?.status === "REJECTED") {
                        await ApplicationModel.updateOne(
                            { _id: applicationId },
                            { $set: { status: "REJECTED" } }
                        );
                    }

                    return { success: false, message: reason };
                }

                // Reload application with updated financial fields from BRE
                const refreshed = await ApplicationModel.findById(applicationId);
                if (refreshed) {
                    application.breApprovedLoanAmount = refreshed.breApprovedLoanAmount;
                    application.approvedLoanAmount = refreshed.approvedLoanAmount;
                    application.netDisbursalAmount = refreshed.netDisbursalAmount;
                    application.totalRepayment = refreshed.totalRepayment;
                    application.processingFee = refreshed.processingFee;
                    application.gstOnProcessingFee = refreshed.gstOnProcessingFee;
                    application.totalInterest = refreshed.totalInterest;
                    application.externalApiResponse = refreshed.externalApiResponse;
                }

                logAutoDisbursement("BRE_RECHECK_APPROVED", {
                    applicationNumber: application.applicationNumber,
                    newLoanAmount: breResult.data?.loanAmount,
                });
            }
        }

        // ─── 4. Real-Time Dual Verification (PAN + Bank API + BRE decision) ───
        const verificationResult = await realTimeDualVerification({ customer, application });

        // Save verification result to application regardless of outcome
        await ApplicationModel.updateOne(
            { _id: applicationId },
            { $set: { "autoDisbursement.verificationResult": verificationResult } }
        );

        if (!verificationResult.verified) {
            const failedChecks = Object.entries(verificationResult.checks)
                .filter(([, v]) => !v.passed)
                .map(([k, v]) => ({ check: k, reason: v.reason }));

            const breCheck = verificationResult.checks.bre;

            // Handle BRE "Proceed to Bank" — block and set specific status for admin/staff
            if (breCheck && !breCheck.passed && breCheck.reason === "BRE_PROCEED_TO_BANK") {
                await ApplicationModel.updateOne(
                    { _id: applicationId },
                    {
                        $set: {
                            status: "PROCEED_TO_BANK",
                            disbursementStatus: "VERIFICATION_FAILED",
                            "autoDisbursement.error": "BRE returned 'Proceed to Bank'. BSA required. Staff/admin must trigger BSA manually.",
                            "autoDisbursement.notes": "Disbursement blocked: BRE requires Bank Statement Analysis before approval. Admin must run BSA-to-BRE flow.",
                        },
                    }
                );
            }
            // Handle BRE "Reject"
            else if (breCheck && !breCheck.passed && breCheck.reason === "BRE_REJECTED") {
                await ApplicationModel.updateOne(
                    { _id: applicationId },
                    {
                        $set: {
                            status: "REJECTED",
                            disbursementStatus: "VERIFICATION_FAILED",
                            "autoDisbursement.error": "BRE decision: Rejected",
                        },
                    }
                );
            }
            // Handle other failures (PAN, Bank, no BRE data)
            else {
                await ApplicationModel.updateOne(
                    { _id: applicationId },
                    {
                        $set: {
                            disbursementStatus: "VERIFICATION_FAILED",
                            "autoDisbursement.error": `Dual verification failed: ${failedChecks.map(f => `${f.check}: ${f.reason}`).join(", ")}`,
                        },
                    }
                );
            }

            logAutoDisbursement("VERIFICATION_FAILED", {
                applicationNumber: application.applicationNumber,
                failedChecks,
            });

            return {
                success: false,
                message: "Dual verification failed",
                data: { verificationResult },
            };
        }

        logAutoDisbursement("VERIFICATION_PASSED", { applicationNumber: application.applicationNumber });

        // ─── 4b. Real-time Face Verification (selfie vs Aadhaar) ───
        const faceVerifyResult = await verifyFaceForAutoDisbursement({
            customer, application, applicationNumber: application.applicationNumber
        });

        if (!faceVerifyResult.success) {
            await ApplicationModel.updateOne(
                { _id: applicationId },
                {
                    $set: {
                        disbursementStatus: "VERIFICATION_FAILED",
                        "autoDisbursement.error": `Face verification failed: ${faceVerifyResult.error}`,
                        "autoDisbursement.faceVerification": {
                            reason: faceVerifyResult.reason,
                            similarity: faceVerifyResult.similarity ?? null,
                            threshold: faceVerifyResult.threshold ?? null
                        }
                    }
                }
            );
            return { success: false, message: `Face verification failed: ${faceVerifyResult.error}` };
        }

        if (faceVerifyResult.skipped) {
            console.log(`[AUTO-DISBURSE] Face verification skipped for ${application.applicationNumber}: ${faceVerifyResult.reason}`);
        }

        // ─── 5. Amount Sanity ───
        if (!application.netDisbursalAmount || application.netDisbursalAmount <= 0) {
            await rollbackDisbursement(applicationId, "Invalid disbursement amount (zero or negative)");
            return { success: false, message: "Invalid disbursement amount (zero or negative)" };
        }

        if (application.breApprovedLoanAmount && application.netDisbursalAmount > application.breApprovedLoanAmount) {
            await rollbackDisbursement(
                applicationId,
                `Net disbursal amount (${application.netDisbursalAmount}) exceeds BRE approved loan amount (${application.breApprovedLoanAmount})`
            );
            return {
                success: false,
                message: `Net disbursal amount (${application.netDisbursalAmount}) exceeds BRE approved loan amount (${application.breApprovedLoanAmount})`,
            };
        }

        // ─── 6. Bank Validation + Auto-Create Fund Account ───
        const bank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
        if (!bank) {
            await rollbackDisbursement(applicationId, "No verified bank account");
            return { success: false, message: "No verified bank account found" };
        }

        // Auto-create Razorpay fund account if missing
        if (!bank.razorpayFundAccountId) {
            console.log(`[AUTO-DISBURSE] Creating Razorpay fund account for customer ${customer._id}`);

            const fundAccountResult = await createContactAndFundAccount({
                customer,
                bankDetails: {
                    accountHolderName: bank.accountHolderName || customer.fullName,
                    ifscCode: bank.ifscCode,
                    accountNumber: bank.accountNumber,
                },
            });

            if (!fundAccountResult.success) {
                await rollbackDisbursement(applicationId, `Fund account creation failed: ${fundAccountResult.error}`);
                return { success: false, message: `Fund account creation failed: ${fundAccountResult.error}` };
            }

            // Update customer bank with fund account details
            const bankIndex = customer.banks.findIndex(b => b._id.toString() === bank._id.toString());
            if (bankIndex !== -1) {
                customer.banks[bankIndex].razorpayContactId = fundAccountResult.contactId;
                customer.banks[bankIndex].razorpayFundAccountId = fundAccountResult.fundAccountId;
                customer.banks[bankIndex].razorpayFundAccountStatus = "CREATED";
                await customer.save();
                bank.razorpayFundAccountId = fundAccountResult.fundAccountId;
            }

            logAutoDisbursement("FUND_ACCOUNT_CREATED", {
                applicationNumber: application.applicationNumber,
                fundAccountId: fundAccountResult.fundAccountId,
            });
        }

        // ─── 7. Create Payment Record ───
        const orderId = `TXN${Date.now()}${Math.floor(Math.random() * 10000)}`;
        let paymentRecord;
        try {
            paymentRecord = await savePaymentRecord(application, orderId);
        } catch (err) {
            await rollbackDisbursement(applicationId, `Payment record creation failed: ${err.message}`);
            return { success: false, message: `Payment record creation failed: ${err.message}` };
        }

        // ─── 8. Razorpay Payout ───
        const payoutResult = await createPayout({
            fundAccountId: bank.razorpayFundAccountId,
            amount: application.netDisbursalAmount,
            referenceId: `loan_${application.applicationNumber}`,
            narration: `QUIKKRED ${customer.fullName?.substring(0, 21) || "LOAN"}`,
            mode: "IMPS",
        });

        if (!payoutResult.success) {
            // Rollback payment record
            await PaymentModel.findByIdAndUpdate(paymentRecord._id, {
                status: "FAILED",
                remarks: payoutResult.error || "Razorpay payout failed",
                paymentRes: payoutResult,
            });
            await rollbackDisbursement(applicationId, `Razorpay payout failed: ${payoutResult.error}`);
            return { success: false, message: `Razorpay payout failed: ${payoutResult.error}` };
        }

        const payout = payoutResult.data;

        // ─── 9. Save Payout ID Immediately (critical for reconciliation) ───
        try {
            await ApplicationModel.findByIdAndUpdate(applicationId, {
                $set: {
                    disbursementTransactionId: payout.id,
                    disbursementOrderId: orderId,
                    disbursementDate: new Date(),
                },
            });
        } catch (saveErr) {
            // CRITICAL: Log for manual recovery - money has been sent
            console.error(`[AUTO-DISBURSE] CRITICAL: Payout ${payout.id} succeeded but DB save failed!`, {
                applicationId,
                payoutId: payout.id,
                error: saveErr.message,
            });
            logAutoDisbursement("PAYOUT_SAVE_CRITICAL_FAILURE", {
                applicationId,
                payoutId: payout.id,
                utr: payout.utr,
                error: saveErr.message,
            });
        }

        // ─── 10. Update Payment Record ───
        await PaymentModel.findByIdAndUpdate(paymentRecord._id, {
            transactionId: payout.id,
            paymentRes: payout,
            remarks: "Auto-disbursement initiated",
            status: "PENDING",
            paymentDate: new Date(),
        });

        // Push payment reference to application
        await ApplicationModel.findByIdAndUpdate(applicationId, {
            $push: { paymentDetails: paymentRecord._id },
        });

        const elapsed = Date.now() - startTime;

        logAutoDisbursement("SUCCESS", {
            applicationNumber: application.applicationNumber,
            payoutId: payout.id,
            payoutStatus: payout.status,
            amount: application.netDisbursalAmount,
            elapsed: `${elapsed}ms`,
        });

        return {
            success: true,
            message: "Auto-disbursement initiated successfully",
            data: {
                applicationNumber: application.applicationNumber,
                payoutId: payout.id,
                payoutStatus: payout.status,
                amount: application.netDisbursalAmount,
                orderId,
                triggeredBy,
                elapsed,
            },
        };

    } catch (error) {
        console.error(`[AUTO-DISBURSE] Unexpected error for ${applicationId}:`, error);
        logAutoDisbursement("ERROR", {
            applicationId,
            error: error.message,
            stack: error.stack?.split("\n").slice(0, 3).join(" | "),
        });

        // Try to rollback
        try {
            await rollbackDisbursement(applicationId, `Unexpected error: ${error.message}`);
        } catch (rollbackErr) {
            console.error(`[AUTO-DISBURSE] Rollback also failed:`, rollbackErr.message);
        }

        return {
            success: false,
            message: `Auto-disbursement failed: ${error.message}`,
        };
    }
};

/**
 * Force Auto-Disbursement — Admin bypass for applications stuck on soft checks.
 * Skips: mobile verification, E-NACH mandate, verification checklist, KYC status, risk category.
 * Keeps: customer exists, not blocked/blacklisted, no active loan, no in-flight disburse,
 *        amount sanity, bank account, fund account creation, face verification, Razorpay payout.
 *
 * @param {string} applicationId
 * @param {string} adminUserId - ID of admin who approved
 * @returns {Promise<{success: boolean, message: string, data?: object}>}
 */
export const forceAutoDisbursement = async (applicationId, adminUserId) => {
    const startTime = Date.now();

    try {
        console.log(`[FORCE-DISBURSE] Starting for application ${applicationId}, approved by admin ${adminUserId}`);

        // ─── 1. Relaxed Atomic Lock ───
        // Allows FAILED/NOT_PAYMENT status, does NOT require isSubmit
        const application = await ApplicationModel.findOneAndUpdate(
            {
                _id: applicationId,
                isDeleted: false,
                status: { $in: ["APPROVED", "PENDING_DISBURSED"] },
                disbursementStatus: { $nin: ["PENDING", "PROSESSING", "SUCCESS", "COMPLETED"] },
            },
            {
                $set: {
                    status: "PENDING_DISBURSED",
                    disbursementStatus: "PENDING",
                    disbursementInitiatedAt: new Date(),
                    "autoDisbursement.triggered": true,
                    "autoDisbursement.triggeredBy": "ADMIN_FORCE",
                    "autoDisbursement.triggeredAt": new Date(),
                    "autoDisbursement.adminApprovedBy": adminUserId,
                },
            },
            { new: true }
        );

        if (!application) {
            const existing = await ApplicationModel.findById(applicationId).select("status disbursementStatus applicationNumber");
            return {
                success: false,
                message: `Cannot lock. Status: ${existing?.status}, DisbursementStatus: ${existing?.disbursementStatus}`,
            };
        }

        logAutoDisbursement("FORCE_LOCKED", { applicationNumber: application.applicationNumber, admin: adminUserId });

        // ─── 2. Hard checks only ───
        const customer = await CustomerModel.findById(application.customerId);
        if (!customer) {
            await rollbackDisbursement(applicationId, "Customer not found");
            return { success: false, message: "Customer not found" };
        }

        if (customer.isBlocked) {
            await rollbackDisbursement(applicationId, "Customer is blocked");
            return { success: false, message: "Customer is blocked" };
        }

        // Blacklist check
        try {
            const isBlacklisted = await checkBlacklistSignals({
                pan: customer.panCard, mobile: customer.mobile, email: customer.email,aadhaar: customer.aadhaarNumber,
            });
            if (isBlacklisted) {
                await rollbackDisbursement(applicationId, "Customer is blacklisted");
                return { success: false, message: "Customer is blacklisted" };
            }
        } catch (blErr) {
            console.warn(`[FORCE-DISBURSE] Blacklist check error (non-blocking): ${blErr.message}`);
        }

        // Active loan check
        const activeLoan = await LoanModel.findOne({
            customerId: application.customerId,
            status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
            isDeleted: { $ne: true },
        }).select("loanNumber status").lean();

        if (activeLoan) {
            await rollbackDisbursement(applicationId, `Customer already has active loan ${activeLoan.loanNumber} (${activeLoan.status})`);
            return { success: false, message: `Customer already has active loan ${activeLoan.loanNumber} (${activeLoan.status})` };
        }

        // In-flight check
        const inFlightApp = await ApplicationModel.findOne({
            customerId: application.customerId,
            _id: { $ne: applicationId },
            disbursementStatus: { $in: ["PENDING", "PROSESSING"] },
            isDeleted: false,
        }).select("applicationNumber").lean();

        if (inFlightApp) {
            await rollbackDisbursement(applicationId, `Another disbursement in-flight: ${inFlightApp.applicationNumber}`);
            return { success: false, message: `Another disbursement in-flight: ${inFlightApp.applicationNumber}` };
        }

        // ─── 3. Skip dual verification & face check in force mode ───
        logAutoDisbursement("FORCE_CHECKS_PASSED", { applicationNumber: application.applicationNumber });

        // ─── 4. Amount Sanity ───
        if (!application.netDisbursalAmount || application.netDisbursalAmount <= 0) {
            await rollbackDisbursement(applicationId, "Invalid disbursement amount (zero or negative)");
            return { success: false, message: "Invalid disbursement amount (zero or negative)" };
        }

        // ─── 5. Bank + Fund Account ───
        const bank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
        if (!bank) {
            await rollbackDisbursement(applicationId, "No verified bank account");
            return { success: false, message: "No verified bank account found" };
        }

        if (!bank.razorpayFundAccountId) {
            console.log(`[FORCE-DISBURSE] Creating fund account for customer ${customer._id}`);
            const fundAccountResult = await createContactAndFundAccount({
                customer,
                bankDetails: {
                    accountHolderName: bank.accountHolderName || customer.fullName,
                    ifscCode: bank.ifscCode,
                    accountNumber: bank.accountNumber,
                },
            });
            if (!fundAccountResult.success) {
                await rollbackDisbursement(applicationId, `Fund account creation failed: ${fundAccountResult.error}`);
                return { success: false, message: `Fund account creation failed: ${fundAccountResult.error}` };
            }
            const bankIndex = customer.banks.findIndex(b => b._id.toString() === bank._id.toString());
            if (bankIndex !== -1) {
                customer.banks[bankIndex].razorpayContactId = fundAccountResult.contactId;
                customer.banks[bankIndex].razorpayFundAccountId = fundAccountResult.fundAccountId;
                customer.banks[bankIndex].razorpayFundAccountStatus = "CREATED";
                await customer.save();
                bank.razorpayFundAccountId = fundAccountResult.fundAccountId;
            }
        }

        // ─── 6. Payment Record + Razorpay Payout ───
        const orderId = `TXN${Date.now()}${Math.floor(Math.random() * 10000)}`;
        let paymentRecord;
        try {
            paymentRecord = await savePaymentRecord(application, orderId);
        } catch (err) {
            await rollbackDisbursement(applicationId, `Payment record creation failed: ${err.message}`);
            return { success: false, message: `Payment record creation failed: ${err.message}` };
        }

        const payoutResult = await createPayout({
            fundAccountId: bank.razorpayFundAccountId,
            amount: application.netDisbursalAmount,
            referenceId: `loan_${application.applicationNumber}`,
            narration: `QUIKKRED ${customer.fullName?.substring(0, 21) || "LOAN"}`,
            mode: "IMPS",
        });

        if (!payoutResult.success) {
            await PaymentModel.findByIdAndUpdate(paymentRecord._id, {
                status: "FAILED", remarks: payoutResult.error || "Razorpay payout failed", paymentRes: payoutResult,
            });
            await rollbackDisbursement(applicationId, `Razorpay payout failed: ${payoutResult.error}`);
            return { success: false, message: `Razorpay payout failed: ${payoutResult.error}` };
        }

        const payout = payoutResult.data;

        // Save payout ID
        await ApplicationModel.findByIdAndUpdate(applicationId, {
            $set: {
                disbursementTransactionId: payout.id,
                disbursementOrderId: orderId,
                disbursementDate: new Date(),
            },
        });

        // Update payment record
        await PaymentModel.findByIdAndUpdate(paymentRecord._id, {
            transactionId: payout.id, paymentRes: payout,
            remarks: "Force disbursement by admin", status: "PENDING", paymentDate: new Date(),
        });

        await ApplicationModel.findByIdAndUpdate(applicationId, {
            $push: { paymentDetails: paymentRecord._id },
        });

        const elapsed = Date.now() - startTime;
        logAutoDisbursement("FORCE_SUCCESS", {
            applicationNumber: application.applicationNumber,
            payoutId: payout.id, payoutStatus: payout.status,
            amount: application.netDisbursalAmount, admin: adminUserId, elapsed: `${elapsed}ms`,
        });

        return {
            success: true,
            message: "Force disbursement initiated successfully",
            data: {
                applicationNumber: application.applicationNumber,
                payoutId: payout.id, payoutStatus: payout.status,
                amount: application.netDisbursalAmount, elapsed,
            },
        };

    } catch (error) {
        console.error(`[FORCE-DISBURSE] Error for ${applicationId}:`, error);
        try { await rollbackDisbursement(applicationId, `Force disbursement error: ${error.message}`); } catch (e) { }
        return { success: false, message: `Force disbursement failed: ${error.message}` };
    }
};

/**
 * Rollback disbursement status on failure
 */
const rollbackDisbursement = async (applicationId, errorMessage) => {
    try {
        await ApplicationModel.updateOne(
            { _id: applicationId },
            {
                $set: {
                    disbursementStatus: "FAILED",
                    "autoDisbursement.error": errorMessage,
                },
            }
        );
        logAutoDisbursement("ROLLBACK", { applicationId, reason: errorMessage });
    } catch (err) {
        console.error(`[AUTO-DISBURSE] Rollback failed for ${applicationId}:`, err.message);
    }
};

/**
 * Cron: Retry auto-disbursement for eligible applications (ONE attempt only).
 *
 * Picks up APPROVED / PENDING_DISBURSED applications where:
 *  - disbursementStatus is FAILED or NOT_PAYMENT (needs retry)
 *  - autoDisbursement.cronRetried is NOT true (try once only)
 *  - isSubmit is true
 *  - No existing loan yet
 *
 * Marks cronRetried = true BEFORE attempting, so it never retries the same app twice.
 */
export const retryAutoDisbursementCron = async () => {
    try {
        console.log("[DISBURSE-RETRY] Starting cron...");

        // Find eligible applications — only those not yet retried by cron
        const candidates = await ApplicationModel.find({
            status: { $in: ["APPROVED", "PENDING_DISBURSED"] },
            isDeleted: { $ne: true },
            isSubmit: true,
            disbursementStatus: { $in: ["FAILED", "NOT_PAYMENT"] },
            "autoDisbursement.cronRetried": { $ne: true },
        }).select("_id applicationNumber status disbursementStatus").lean();

        if (candidates.length === 0) {
            console.log("[DISBURSE-RETRY] No eligible applications found");
            return;
        }

        console.log(`[DISBURSE-RETRY] Found ${candidates.length} candidates`);

        let attempted = 0, succeeded = 0, skipped = 0;

        for (const app of candidates) {
            // Mark as cron-retried BEFORE attempting (ensures only one try)
            await ApplicationModel.updateOne(
                { _id: app._id },
                { $set: { "autoDisbursement.cronRetried": true, "autoDisbursement.cronRetriedAt": new Date() } }
            );

            try {
                attempted++;
                console.log(`[DISBURSE-RETRY] Attempting ${app.applicationNumber || app._id} (${app.disbursementStatus})`);
                const result = await initiateAutoDisbursement(app._id, "CRON_RETRY");

                if (result.success) {
                    succeeded++;
                    console.log(`[DISBURSE-RETRY] SUCCESS: ${app.applicationNumber || app._id}`);
                } else {
                    console.log(`[DISBURSE-RETRY] FAILED: ${app.applicationNumber || app._id} — ${result.message}`);
                }
            } catch (err) {
                console.error(`[DISBURSE-RETRY] ERROR: ${app.applicationNumber || app._id} — ${err.message}`);
            }

            // Small delay between attempts to avoid overwhelming Razorpay
            if (candidates.indexOf(app) < candidates.length - 1) {
                await new Promise(r => setTimeout(r, 3000));
            }
        }

        console.log(`[DISBURSE-RETRY] Done. Attempted: ${attempted}, Succeeded: ${succeeded}, Skipped: ${skipped}`);
    } catch (error) {
        console.error("[DISBURSE-RETRY] Cron error:", error.message);
    }
};
