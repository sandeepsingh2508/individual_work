/**
 * Reapply Controller
 * Handles loan reapplication flow for customers who have completed their previous loans
 *
 * Flow:
 * 1. Customer's loan is closed (status = CLOSED)
 * 2. Admin/Credit Manager approves customer for reapplication
 * 3. Customer can reapply using existing KYC data
 * 4. New application is created with pre-filled customer details
 */

import { CustomerModel } from "../model/customerModel.js";
import { ApplicationModel } from "../model/applicationModel.js";
import { LoanModel } from "../model/loanModel.js";
import { calculateLoanDetails } from "../utils/loanCalculator.js";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { sendEmail } from "../services/nodemailer.js";
import { loanApplicationStarted, reapplySubmittedEmail } from "../services/mailTemplate.js";
import { sendReapplySubmittedNotification, sendReapplyEligibilityNotification } from "../services/loanNotificationService.js";
import { triggerBRECheck } from "../services/breService.js";
import { checkBlacklistSignals } from "../utils/checkBlacklist.js";
import { analyzeContactFraud } from "../services/contactFraudService.js";

// Valid tenure options
const VALID_TENURES = [15, 30]; // Only 15 and 30 days loans allowed

// Approval expiry period in days
const APPROVAL_EXPIRY_DAYS = 90;

// Minimum time between reapply attempts (in milliseconds) - 1 minute
const REAPPLY_COOLDOWN_MS = 60 * 1000;

/**
 * Calculate dynamic max loan amount based on customer history
 */
const calculateMaxLoanAmount = async (customerId) => {
    const closedLoans = await LoanModel.find({
        customerId,
        status: "CLOSED",
        isDeleted: { $ne: true }
    }).sort({ closureDate: -1 }).lean();

    // Base max amount
    let maxAmount = 50000;

    if (closedLoans.length === 0) {
        return maxAmount;
    }

    // Get highest previous loan amount
    const highestPreviousLoan = Math.max(...closedLoans.map(l => l.principalAmount || 0));

    // Check repayment history
    const allLoansGoodStanding = closedLoans.every(loan =>
        (loan.dpd || 0) < 30 &&
        !loan.isSettled &&
        !loan.isWrittenOff
    );

    if (allLoansGoodStanding) {
        // Good standing - allow up to 1.5x of highest previous loan or 5L, whichever is lower
        maxAmount = Math.min(Math.round(highestPreviousLoan * 1.5), 500000);
    } else {
        // Not all loans were good standing - limit to previous amount or less
        maxAmount = Math.min(highestPreviousLoan, 200000);
    }

    // Minimum 10,000
    return Math.max(maxAmount, 10000);
};

/**
 * Check Reapply Eligibility
 * GET /api/reapply/eligibility/:customerId
 *
 * Checks if a customer is eligible to reapply for a loan
 * Returns eligibility status and reasons
 */
export const checkReapplyEligibility = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        let { customerId } = req.params;

        // If customer is checking their own eligibility
        if (role === "CUSTOMER") {
            customerId = userId;
        }

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID is required"
            });
        }

        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found"
            });
        }

        // Check for blocked/inactive customer
        if (!customer.isActive || customer.isBlocked) {
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: false,
                    reason: "CUSTOMER_BLOCKED",
                    message: "Your account is blocked or inactive. Please contact support."
                }
            });
        }

        // Check for BRE rejection cooldown (60 days)
        // if (customer.breRejectPullAfter) {
        //     const now = new Date();
        //     const breRejectDate = new Date(customer.breRejectPullAfter);
        //     if (now < breRejectDate) {
        //         const daysRemaining = Math.ceil((breRejectDate - now) / (1000 * 60 * 60 * 24));
        //         return res.status(200).json({
        //             success: true,
        //             data: {
        //                 isEligible: false,
        //                 reason: "BRE_COOLDOWN",
        //                 message: `You can reapply after ${daysRemaining} days (${breRejectDate.toLocaleDateString('en-IN')})`,
        //                 cooldownEndsAt: breRejectDate
        //             }
        //         });
        //     }
        // }





        if (customer.breRejectPullAfter) {
            const now = new Date();
            const breRejectDate = new Date(customer.breRejectPullAfter);

            if (now < breRejectDate) {
                const daysRemaining = Math.ceil(
                    (breRejectDate - now) / (1000 * 60 * 60 * 24)
                );

                return res.status(200).json({
                    success: true,
                    data: {
                        isEligible: false,
                        reason: "BRE_COOLDOWN",
                        message: `You can reapply after ${daysRemaining} day(s), on ${breRejectDate.toLocaleDateString('en-IN')}`,
                        daysRemaining,              // 👈 explicit number of days
                        cooldownEndsAt: breRejectDate
                    }
                });
            }
        }


        //Check for ongoing application




        // Check recent rejected application (24-hour cooldown)
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const recentRejectedApp = await ApplicationModel.findOne({
            customerId,
            status: "REJECTED",
            isDeleted: { $ne: true },
            createdAt: { $gte: oneDayAgo }
        });

        if (recentRejectedApp) {
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: false,
                    reason: "RECENT_REJECTION",
                    message: "Your previous application was rejected. Please try again after 24 hours.",
                    applicationNumber: recentRejectedApp.applicationNumber,
                }
            });
        }

        const ongoingApplication = await ApplicationModel.findOne({
            customerId,
            status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
            isDeleted: { $ne: true }
        });

        if (ongoingApplication) {
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: false,
                    reason: "ONGOING_APPLICATION",
                    message: "You have an ongoing application. Please complete or cancel it first.",
                    applicationNumber: ongoingApplication.applicationNumber,
                    applicationStatus: ongoingApplication.status
                }
            });
        }

        // Check for active loan
        const activeLoan = await LoanModel.findOne({
            customerId,
            status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
            isDeleted: { $ne: true }
        });

        if (activeLoan) {
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: false,
                    reason: "ACTIVE_LOAN",
                    message: "You have an active loan. Please complete the repayment first.",
                    loanNumber: activeLoan.loanNumber,
                    loanStatus: activeLoan.status,
                    outstandingAmount: activeLoan.totalOutstanding
                }
            });
        }

        // Check for written-off or settled loans (may need approval)
        const problematicLoan = await LoanModel.findOne({
            customerId,
            status: { $in: ["WRITTEN_OFF", "SETTLED"] },
            isDeleted: { $ne: true }
        }).sort({ closureDate: -1 });

        if (problematicLoan && !customer.reapply?.isEligible) {
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: false,
                    reason: "NEEDS_APPROVAL",
                    message: "Your previous loan was settled/written-off. Admin approval required for reapplication.",
                    requiresApproval: true,
                    lastLoanStatus: problematicLoan.status
                }
            });
        }

        // Check for closed loan (good standing)
        const closedLoan = await LoanModel.findOne({
            customerId,
            status: "CLOSED",
            isDeleted: { $ne: true }
        }).sort({ closureDate: -1 });

        // First-time customer check
        if (!closedLoan) {
            // Check if they have any rejected applications
            const rejectedApp = await ApplicationModel.findOne({
                customerId,
                status: "REJECTED",
                isDeleted: { $ne: true }
            }).sort({ createdAt: -1 });

            if (rejectedApp && !customer.reapply?.isEligible) {
                return res.status(200).json({
                    success: true,
                    data: {
                        isEligible: false,
                        reason: "NEEDS_APPROVAL",
                        message: "Your previous application was rejected. Admin approval may be required.",
                        requiresApproval: true,
                        lastApplicationStatus: rejectedApp.status
                    }
                });
            }

            // Fresh customer or no loan history - can apply normally
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: true,
                    reason: "NEW_CUSTOMER",
                    message: "You are eligible to apply for a loan.",
                    isFirstLoan: true
                }
            });
        }

        // Customer has a closed loan - check if reapply approved
        if (customer.reapply?.isEligible) {
            // Check if approval has expired (90 days)
            const approvedAt = new Date(customer.reapply.approvedAt);
            const expiryDate = new Date(approvedAt);
            expiryDate.setDate(expiryDate.getDate() + APPROVAL_EXPIRY_DAYS);
            const now = new Date();

            if (now > expiryDate) {
                // Approval expired - reset eligibility
                await CustomerModel.findByIdAndUpdate(customerId, {
                    $set: { "reapply.isEligible": false }
                });

                return res.status(200).json({
                    success: true,
                    data: {
                        isEligible: false,
                        reason: "APPROVAL_EXPIRED",
                        message: "Your reapply approval has expired. Please request approval again.",
                        expiredAt: expiryDate,
                        requiresApproval: true
                    }
                });
            }

            // Calculate max loan amount based on history
            const maxAmount = await calculateMaxLoanAmount(customerId);

            return res.status(200).json({
                success: true,
                data: {
                    isEligible: true,
                    reason: "REAPPLY_APPROVED",
                    message: "You are approved to reapply for a new loan.",
                    approvedBy: customer.reapply.approvalType,
                    approvedAt: customer.reapply.approvedAt,
                    approvalExpiresAt: expiryDate,
                    lastLoanNumber: closedLoan.loanNumber,
                    lastLoanClosedAt: closedLoan.closureDate,
                    totalLoansCompleted: customer.reapply.totalLoansCompleted || 1,
                    maxLoanAmount: maxAmount,
                    minLoanAmount: 10000
                }
            });
        }

        // Closed loan but not yet approved for reapply - auto-approval for good standing customers
        // Auto-approve if customer paid on time (no NPA history)
        const npaHistory = await LoanModel.findOne({
            customerId,
            $or: [
                { status: { $in: ["NPA", "WRITTEN_OFF"] } },
                { dpd: { $gt: 90 } }
            ],
            isDeleted: { $ne: true }
        });

        if (!npaHistory) {
            // Calculate max loan amount based on history
            const maxAmount = await calculateMaxLoanAmount(customerId);

            // Auto-approve good standing customer
            return res.status(200).json({
                success: true,
                data: {
                    isEligible: true,
                    reason: "AUTO_ELIGIBLE",
                    message: "You are eligible to reapply for a new loan.",
                    canAutoApprove: true,
                    lastLoanNumber: closedLoan.loanNumber,
                    lastLoanClosedAt: closedLoan.closureDate,
                    maxLoanAmount: maxAmount,
                    minLoanAmount: 10000
                }
            });
        }

        // Has NPA history - needs manual approval
        return res.status(200).json({
            success: true,
            data: {
                isEligible: false,
                reason: "NEEDS_APPROVAL",
                message: "Admin approval required due to previous payment history.",
                requiresApproval: true
            }
        });

    } catch (error) {
        console.error("[ReapplyEligibility] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to check reapply eligibility",
            error: error.message
        });
    }
};


/**
 * Approve Customer for Reapply
 * POST /api/reapply/approve/:customerId
 *
 * Admin/Credit Manager approves a customer for reapplication
 * Authorization: ADMIN, CEO, CREDIT_MANAGER
 */


export const approveReapply = async (req, res) => {
    try {
        const { _id: userId, role, fullName } = req.user;
        const { customerId } = req.params;
        const { remarks, autoApproveOnClose } = req.body;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID is required"
            });
        }

        // Authorization check
        const allowedRoles = ["ADMIN", "CEO", "CREDIT_MANAGER"];
        if (!allowedRoles.includes(role)) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to approve reapplication"
            });
        }

        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found"
            });
        }

        console.log("found custoer", customer)

        const foundApplication = await ApplicationModel
            .findOne({
                customerId: customerId,
                status: "PENDING"
            })
            .sort({ createdAt: -1 }); // latest first

        if (!foundApplication) {
            throw new Error("No pending application found for this customer");
        }
        const applicationId = foundApplication._id;
        console.log("application id", applicationId)


        console.log("validation", customer.reapply?.isEligible)

        // Check if already approved
        if (customer.reapply?.isEligible) {
            return res.status(400).json({
                success: false,
                message: "Customer is already approved for reapplication",
                approvedAt: customer.reapply.approvedAt,
                approvedBy: customer.reapply.approvedBy
            });
        }

        // Get last closed loan for reference
        const lastLoan = await LoanModel.findOne({
            customerId,
            status: "CLOSED",
            isDeleted: { $ne: true }
        }).sort({ closureDate: -1 });

        // Count total completed loans
        const totalLoansCompleted = await LoanModel.countDocuments({
            customerId,
            status: "CLOSED",
            isDeleted: { $ne: true }
        });

        // Determine approval type
        const approvalType = role === "CREDIT_MANAGER" ? "CREDIT_MANAGER" : "ADMIN";

        // Update customer with reapply approval
        const updatedCustomer = await CustomerModel.findByIdAndUpdate(
            customerId,
            {
                $set: {
                    "reapply.isEligible": true,
                    "reapply.approvedBy": userId,
                    "reapply.approvedAt": new Date(),
                    "reapply.approvalRemarks": remarks || `Approved by ${fullName || role}`,
                    "reapply.approvalType": approvalType,
                    "reapply.lastLoanClosedAt": lastLoan?.closureDate || null,
                    "reapply.lastLoanId": lastLoan?._id || null,
                    "reapply.totalLoansCompleted": totalLoansCompleted,
                    // Clear BRE rejection cooldown if any
                    breRejectPullAfter: null
                }
            },
            { new: true }
        );

        console.log(`[ReapplyApprove] Customer ${customerId} approved by ${fullName || userId} (${role})`);

        // Calculate max loan amount based on history
        const maxLoanAmount = await calculateMaxLoanAmount(customerId, totalLoansCompleted);

        // Send notification to customer (Email + WhatsApp)
        try {
            await sendReapplyEligibilityNotification(
                customerId,
                maxLoanAmount,
                lastLoan?.loanNumber || null,
                lastLoan?.closureDate || null
            );
        } catch (notifError) {
            console.error("[ReapplyApprove] Notification failed:", notifError.message);
        }


        const updateApplication = await ApplicationModel.findByIdAndUpdate(
            applicationId,   // pass ID directly
            {
                $set: {
                    "verificationChecklist.identityVerification.faceMatchDone": true,
                    "verificationChecklist.identityVerification.faceMatchScore": 100
                }
            },
            { new: true }
        );

        console.log("update application", updateApplication)

        return res.status(200).json({
            success: true,
            message: "Customer approved for reapplication successfully",
            data: {
                customerId,
                customerName: customer.fullName,
                mobile: customer.mobile,
                approvedBy: fullName || role,
                approvedAt: updatedCustomer.reapply.approvedAt,
                approvalType,
                totalLoansCompleted,
                maxLoanAmount,
                lastLoanNumber: lastLoan?.loanNumber || null,
                applicationId: applicationId
            }
        });

    } catch (error) {
        console.log("error message", error.message)
        console.error("[ReapplyApprove] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to approve customer for reapplication",
            error: error.message
        });
    }
};

/**
 * Revoke Reapply Approval
 * POST /api/reapply/revoke/:customerId
 *
 * Admin can revoke reapply approval
 * Authorization: ADMIN, CEO
 */
export const revokeReapply = async (req, res) => {
    try {
        const { _id: userId, role, fullName } = req.user;
        const { customerId } = req.params;
        const { reason } = req.body;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID is required"
            });
        }

        // Only ADMIN/CEO can revoke
        if (!["ADMIN", "CEO"].includes(role)) {
            return res.status(403).json({
                success: false,
                message: "Only Admin can revoke reapply approval"
            });
        }

        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found"
            });
        }

        if (!customer.reapply?.isEligible) {
            return res.status(400).json({
                success: false,
                message: "Customer is not currently approved for reapplication"
            });
        }

        // Revoke approval
        await CustomerModel.findByIdAndUpdate(customerId, {
            $set: {
                "reapply.isEligible": false,
                "reapply.approvalRemarks": `Revoked by ${fullName || role}: ${reason || "No reason provided"}`
            }
        });

        console.log(`[ReapplyRevoke] Customer ${customerId} approval revoked by ${fullName || userId}`);

        return res.status(200).json({
            success: true,
            message: "Reapply approval revoked successfully",
            data: {
                customerId,
                revokedBy: fullName || role,
                reason: reason || "Not specified"
            }
        });

    } catch (error) {
        console.error("[ReapplyRevoke] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to revoke reapply approval",
            error: error.message
        });
    }
};


/**
 * Reapply for Loan
 * POST /api/reapply/apply
 *
 * Creates a new loan application using existing customer KYC data
 * Customer only needs to provide new loan amount
 */
//old
// export const reapplyForLoan = async (req, res) => {
//     try {
//         const { _id: userId, role } = req.user;
//         let { customerId, loanAmount, bankAccountIndex, tenure } = req.body;

//         // If customer is applying for themselves
//         if (role === "CUSTOMER") {
//             customerId = userId;
//         }

//         if (!customerId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID is required"
//             });
//         }

//         if (!loanAmount || loanAmount <= 0) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Valid loan amount is required"
//             });
//         }

//         // --------- TENURE VALIDATION ---------
//         // Default to 30 days if not provided
//         tenure = tenure ? parseInt(tenure) : 30;

//         if (!VALID_TENURES.includes(tenure)) {
//             return res.status(400).json({
//                 success: false,
//                 message: `Invalid tenure. Allowed values: ${VALID_TENURES.join(', ')} days`,
//                 allowedTenures: VALID_TENURES
//             });
//         }

//         // Fetch customer with all details
//         const customer = await CustomerModel.findById(customerId);
//         if (!customer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found"
//             });
//         }

//         // --------- DUPLICATE PROTECTION (1-minute cooldown) ---------
//         if (customer.reapply?.reapplyRequestedAt) {
//             const lastRequest = new Date(customer.reapply.reapplyRequestedAt);
//             const now = new Date();
//             const timeDiff = now - lastRequest;

//             if (timeDiff < REAPPLY_COOLDOWN_MS) {
//                 const remainingSeconds = Math.ceil((REAPPLY_COOLDOWN_MS - timeDiff) / 1000);
//                 return res.status(429).json({
//                     success: false,
//                     message: `Please wait ${remainingSeconds} seconds before submitting another application.`,
//                     retryAfterSeconds: remainingSeconds
//                 });
//             }
//         }

//         // --------- ELIGIBILITY CHECKS ---------

//         // Check blocked/inactive
//         if (!customer.isActive || customer.isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 message: "Your account is blocked or inactive"
//             });
//         }

//         console.log("breRejectPullAfter: from re apply", customer.breRejectPullAfter);

//         // Check BRE cooldown
//         if (customer.breRejectPullAfter) {
//             const now = new Date();
//             if (now < new Date(customer.breRejectPullAfter)) {
//                 return res.status(400).json({
//                     success: false,
//                     message: "You cannot reapply yet. Please wait for the cooldown period to end."
//                 });
//             }
//         }

//         // Check recent rejected application (rate limit: 1 per 24 hours)
//         const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
//         const recentRejectedApp = await ApplicationModel.findOne({
//             customerId,
//             status: "REJECTED",
//             isDeleted: { $ne: true },
//             createdAt: { $gte: oneDayAgo }
//         });

//         if (recentRejectedApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Your previous application was rejected. Please try again after 24 hours.",
//                 applicationNumber: recentRejectedApp.applicationNumber,
//             });
//         }

//         // Check ongoing application
//         const ongoingApp = await ApplicationModel.findOne({
//             customerId,
//             status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
//             isDeleted: { $ne: true }
//         });

//         if (ongoingApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You already have an ongoing application",
//                 applicationNumber: ongoingApp.applicationNumber
//             });
//         }

//         // Check active loan
//         const activeLoan = await LoanModel.findOne({
//             customerId,
//             status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
//             isDeleted: { $ne: true }
//         });

//         if (activeLoan) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You have an active loan. Please complete repayment first.",
//                 loanNumber: activeLoan.loanNumber
//             });
//         }

//         // Check if approved for reapply OR auto-eligible (good standing with closed loan)
//         const hasClosedLoan = await LoanModel.findOne({
//             customerId,
//             status: "CLOSED",
//             isDeleted: { $ne: true }
//         }).sort({ closureDate: -1 });

//         if (hasClosedLoan) {
//             // Check approval expiry (90 days)
//             if (customer.reapply?.isEligible && customer.reapply?.approvedAt) {
//                 const approvedAt = new Date(customer.reapply.approvedAt);
//                 const expiryDate = new Date(approvedAt);
//                 expiryDate.setDate(expiryDate.getDate() + APPROVAL_EXPIRY_DAYS);

//                 if (new Date() > expiryDate) {
//                     // Approval expired
//                     await CustomerModel.findByIdAndUpdate(customerId, {
//                         $set: { "reapply.isEligible": false }
//                     });

//                     return res.status(400).json({
//                         success: false,
//                         message: "Your reapply approval has expired. Please request approval again.",
//                         expiredAt: expiryDate
//                     });
//                 }
//             }

//             if (!customer.reapply?.isEligible) {
//                 // Check if auto-eligible (no NPA history)
//                 const npaHistory = await LoanModel.findOne({
//                     customerId,
//                     $or: [
//                         { status: { $in: ["NPA", "WRITTEN_OFF"] } },
//                         { dpd: { $gt: 90 } }
//                     ],
//                     isDeleted: { $ne: true }
//                 });

//                 if (npaHistory) {
//                     return res.status(400).json({
//                         success: false,
//                         message: "You need admin approval to reapply. Please contact support."
//                     });
//                 }
//                 // Auto-approve for good standing customers
//             }

//             // Validate loan amount against max allowed
//             // const maxAmount = await calculateMaxLoanAmount(customerId);
//             // if (loanAmount > maxAmount) {
//             //     return res.status(400).json({
//             //         success: false,
//             //         message: `Requested amount exceeds maximum allowed. Maximum: ₹${maxAmount.toLocaleString('en-IN')}`,
//             //         maxLoanAmount: maxAmount
//             //     });
//             // }
//         }

//         // --------- VERIFY KYC DATA EXISTS ---------
//         if (!customer.isPanVerify || !customer.isAadhaarVerify) {
//             return res.status(400).json({
//                 success: false,
//                 message: "KYC verification incomplete. Please complete PAN and Aadhaar verification."
//             });
//         }

//         // --------- SELECT BANK ACCOUNT ---------
//         const verifiedBank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
//         if (!verifiedBank) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No verified bank account found. Please verify your bank account."
//             });
//         }

//         // If specific bank index provided, use that
//         const selectedBank = bankAccountIndex !== undefined
//             ? customer.banks[bankAccountIndex]
//             : verifiedBank;

//         if (!selectedBank || selectedBank.pennyDropStatus !== "VERIFIED") {
//             return res.status(400).json({
//                 success: false,
//                 message: "Selected bank account is not verified"
//             });
//         }

//         // --------- CALCULATE LOAN DETAILS ---------
//         // Include tenure in calculation
//         const calculated = calculateLoanDetails({ loanAmount, tenure });
//         if (!calculated.success) {
//             return res.status(400).json({
//                 success: false,
//                 message: calculated.message
//             });
//         }

//         // --------- GENERATE APPLICATION NUMBER ---------
//         const currentYear = new Date().getFullYear();
//         const applicationNumber = `APP${currentYear}${Date.now()}`;

//         // --------- PRIORITY BASED ON LOAN AMOUNT ---------
//         let priority = "LOW";
//         if (loanAmount > 50000) priority = "HIGH";
//         else if (loanAmount > 30000) priority = "MEDIUM";

//         // --------- SET REAPPLY REQUEST TIMESTAMP (for duplicate protection) ---------
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $set: { "reapply.reapplyRequestedAt": new Date() }
//         });


//         // --------- CREATE APPLICATION ---------
//         // Get previous closed loan for reference
//         const previousLoan = hasClosedLoan;

//         const applicationData = {
//             customerId,
//             applicationNumber,
//             priority,
//             requestedLoanAmount: calculated.data.loanAmount,
//             approvedLoanAmount: calculated.data.loanAmount,
//             interestRate: calculated.data.interestRate,
//             tenure: calculated.data.tenure,
//             tenureUnit: calculated.data.tenureUnit,
//             emiAmount: calculated.data.emiAmount,
//             totalInterest: calculated.data.totalInterest,
//             totalRepayment: calculated.data.totalPayableAmount,
//             netDisbursalAmount: calculated.data.netDisbursalAmount,
//             processingFee: calculated.data.processingFee,
//             processingPercent: calculated.data.processingPercent,
//             gstOnProcessingFee: calculated.data.gstOnProcessingFee,
//             gstOnProcessingPercent: calculated.data.gstOnProcessingPercent,
//             disbursementBankAccount: {
//                 bankName: selectedBank.bankName,
//                 accountNumber: selectedBank.accountNumber,
//                 ifscCode: selectedBank.ifscCode,
//                 accountHolderName: selectedBank.accountHolderName,
//                 status: "VERIFIED"
//             },
//             status: "PENDING",
//             isSubmit: true,
//             appliedDate: new Date(),
//             // Pre-fill verification checklist from existing KYC (properly nested)
//             verificationChecklist: {
//                 identityVerification: {
//                     aadhaarVerified: customer.isAadhaarVerify || false,
//                     panVerified: customer.isPanVerify || false,
//                     bankAccountVerified: true, // Bank already verified from previous loan
//                     faceMatchDone: customer.faceMatchScore ? true : false,
//                     brePulled: false // Will be set to true after BRE check
//                 }
//             },
//             // Mark as reapply application
//             isRushApplication: false,
//             applicationSource: "REAPPLY",
//             // Store previous loan reference
//             previousLoanNumber: previousLoan?.loanNumber || null,
//             previousLoanId: previousLoan?._id || null
//         };

//         const application = await ApplicationModel.create(applicationData);

//         // --------- ONLY AFTER SUCCESSFUL APPLICATION CREATION ---------
//         // Reset eligibility and increment reapply count
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $inc: { "reapply.reapplyCount": 1 },
//             $set: {
//                 "reapply.isEligible": false, // Reset only after successful application
//                 "reapply.lastApplicationId": application._id,
//                 "reapply.lastApplicationNumber": application.applicationNumber
//             }
//         });

//         // --------- AUTO-TRIGGER BRE CHECK FOR REAPPLY ---------
//         console.log(`[ReapplyForLoan] Triggering BRE check for application ${application._id}`);

//         try {
//             const breResult = await triggerBRECheck(customerId, application._id);

//             if (breResult.success) {
//                 console.log(`[ReapplyForLoan] BRE check completed: ${breResult.data.status}`);
//                 console.log(`[ReapplyForLoan] Decision: ${breResult.data.decision}, Loan Amount: ${breResult.data.loanAmount}`);
//             } else {
//                 console.error(`[ReapplyForLoan] BRE check failed:`, breResult.message);
//                 // Note: We don't fail the reapply submission if BRE fails
//                 // Admin can manually trigger BRE later or approve manually
//             }
//         } catch (breError) {
//             console.error(`[ReapplyForLoan] BRE check error:`, breError.message);
//             // Continue with notifications even if BRE fails
//         }

//         // Send notifications using the notification service
//         try {
//             // Send reapply-specific email
//             if (customer.email) {
//                 await sendEmail(reapplySubmittedEmail(
//                     customer.email,
//                     customer.fullName,
//                     application.applicationNumber,
//                     application.requestedLoanAmount,
//                     previousLoan?.loanNumber
//                 ));
//             }
//             // Send WhatsApp notification
//             if (customer.mobile) {
//                 await sendWhatsApp(customer.mobile, "REAPPLY_SUBMITTED", {
//                     NAME: customer.fullName || "Customer",
//                     APPLICATION_ID: application.applicationNumber,
//                     AMOUNT: `₹${application.requestedLoanAmount?.toLocaleString('en-IN')}`
//                 }).catch(err => console.log("WhatsApp error:", err.message));
//             }
//         } catch (notifError) {
//             console.error("[ReapplyForLoan] Notification failed:", notifError.message);
//         }

//         console.log(`[ReapplyForLoan] Application created for customer ${customerId}: ${applicationNumber}`);

//         // Refresh application to get updated BRE status
//         const updatedApplication = await ApplicationModel.findById(application._id);

//         return res.status(201).json({
//             success: true,
//             message: "Loan reapplication submitted successfully",
//             data: {
//                 applicationId: updatedApplication._id,
//                 applicationNumber: updatedApplication.applicationNumber,
//                 loanAmount: updatedApplication.requestedLoanAmount,
//                 approvedLoanAmount: updatedApplication.approvedLoanAmount || updatedApplication.requestedLoanAmount,
//                 netDisbursalAmount: updatedApplication.netDisbursalAmount,
//                 emiAmount: updatedApplication.emiAmount,
//                 tenure: updatedApplication.tenure,
//                 tenureUnit: updatedApplication.tenureUnit,
//                 status: updatedApplication.status,
//                 breStatus: updatedApplication.breHistory?.breStatus || "PENDING",
//                 brePulled: updatedApplication.breHistory?.brePulled || false,
//                 cibilScore: updatedApplication.cibilScore || null,
//                 bankAccount: {
//                     bankName: selectedBank.bankName,
//                     accountNumber: `****${selectedBank.accountNumber.slice(-4)}`
//                 }
//             }
//         });

//     } catch (error) {
//         console.error("[ReapplyForLoan] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to submit reapplication",
//             error: error.message
//         });
//     }
// };

//new
// export const reapplyForLoan = async (req, res) => {
//     try {
//         const { _id: userId, role } = req.user;
//         let { customerId, bankAccountIndex, tenure } = req.body;

//         // If customer is applying for themselves
//         if (role === "CUSTOMER") {
//             customerId = userId;
//         }

//         if (!customerId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID is required"
//             });
//         }


//         // --------- TENURE VALIDATION ---------
//         // Default to 30 days if not provided
//         tenure = tenure ? parseInt(tenure) : 30;

//         if (!VALID_TENURES.includes(tenure)) {
//             return res.status(400).json({
//                 success: false,
//                 message: `Invalid tenure. Allowed values: ${VALID_TENURES.join(', ')} days`,
//                 allowedTenures: VALID_TENURES
//             });
//         }

//         // Fetch customer with all details
//         const customer = await CustomerModel.findById(customerId);
//         if (!customer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found"
//             });
//         }

//         // --------- DUPLICATE PROTECTION (1-minute cooldown) ---------
//         if (customer.reapply?.reapplyRequestedAt) {
//             const lastRequest = new Date(customer.reapply.reapplyRequestedAt);
//             const now = new Date();
//             const timeDiff = now - lastRequest;

//             if (timeDiff < REAPPLY_COOLDOWN_MS) {
//                 const remainingSeconds = Math.ceil((REAPPLY_COOLDOWN_MS - timeDiff) / 1000);
//                 return res.status(429).json({
//                     success: false,
//                     message: `Please wait ${remainingSeconds} seconds before submitting another application.`,
//                     retryAfterSeconds: remainingSeconds
//                 });
//             }
//         }

//         // --------- ELIGIBILITY CHECKS ---------

//         // Check blocked/inactive
//         if (!customer.isActive || customer.isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 message: "Your account is blocked or inactive"
//             });
//         }

//         console.log("breRejectPullAfter: from re apply", customer.breRejectPullAfter);

//         // Check BRE cooldown
//         if (customer.breRejectPullAfter) {
//             const now = new Date();
//             if (now < new Date(customer.breRejectPullAfter)) {
//                 return res.status(400).json({
//                     success: false,
//                     message: "You cannot reapply yet. Please wait for the cooldown period to end."
//                 });
//             }
//         }

//         // Check recent rejected application (rate limit: 1 per 24 hours)
//         const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
//         const recentRejectedApp = await ApplicationModel.findOne({
//             customerId,
//             status: "REJECTED",
//             isDeleted: { $ne: true },
//             createdAt: { $gte: oneDayAgo }
//         });

//         if (recentRejectedApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Your previous application was rejected. Please try again after 24 hours.",
//                 applicationNumber: recentRejectedApp.applicationNumber,
//             });
//         }

//         // Check ongoing application
//         const ongoingApp = await ApplicationModel.findOne({
//             customerId,
//             status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
//             isDeleted: { $ne: true }
//         });

//         if (ongoingApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You already have an ongoing application",
//                 applicationNumber: ongoingApp.applicationNumber
//             });
//         }

//         // Check active loan
//         const activeLoan = await LoanModel.findOne({
//             customerId,
//             status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
//             isDeleted: { $ne: true }
//         });

//         if (activeLoan) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You have an active loan. Please complete repayment first.",
//                 loanNumber: activeLoan.loanNumber
//             });
//         }

//         // Check if approved for reapply OR auto-eligible (good standing with closed loan)
//         const hasClosedLoan = await LoanModel.findOne({
//             customerId,
//             status: "CLOSED",
//             isDeleted: { $ne: true }
//         }).sort({ closureDate: -1 });

//         if (hasClosedLoan) {
//             // Check approval expiry (90 days)
//             if (customer.reapply?.isEligible && customer.reapply?.approvedAt) {
//                 const approvedAt = new Date(customer.reapply.approvedAt);
//                 const expiryDate = new Date(approvedAt);
//                 expiryDate.setDate(expiryDate.getDate() + APPROVAL_EXPIRY_DAYS);

//                 if (new Date() > expiryDate) {
//                     // Approval expired
//                     await CustomerModel.findByIdAndUpdate(customerId, {
//                         $set: { "reapply.isEligible": false }
//                     });

//                     return res.status(400).json({
//                         success: false,
//                         message: "Your reapply approval has expired. Please request approval again.",
//                         expiredAt: expiryDate
//                     });
//                 }
//             }

//             if (!customer.reapply?.isEligible) {
//                 // Check if auto-eligible (no NPA history)
//                 const npaHistory = await LoanModel.findOne({
//                     customerId,
//                     $or: [
//                         { status: { $in: ["NPA", "WRITTEN_OFF"] } },
//                         { dpd: { $gt: 90 } }
//                     ],
//                     isDeleted: { $ne: true }
//                 });

//                 if (npaHistory) {
//                     return res.status(400).json({
//                         success: false,
//                         message: "You need admin approval to reapply. Please contact support."
//                     });
//                 }
//                 // Auto-approve for good standing customers
//             }

//         }

//         // --------- VERIFY KYC DATA EXISTS ---------
//         if (!customer.isPanVerify || !customer.isAadhaarVerify) {
//             return res.status(400).json({
//                 success: false,
//                 message: "KYC verification incomplete. Please complete PAN and Aadhaar verification."
//             });
//         }

//         // --------- SELECT BANK ACCOUNT ---------
//         const verifiedBank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
//         if (!verifiedBank) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No verified bank account found. Please verify your bank account."
//             });
//         }

//         // If specific bank index provided, use that
//         const selectedBank = bankAccountIndex !== undefined
//             ? customer.banks[bankAccountIndex]
//             : verifiedBank;

//         if (!selectedBank || selectedBank.pennyDropStatus !== "VERIFIED") {
//             return res.status(400).json({
//                 success: false,
//                 message: "Selected bank account is not verified"
//             });
//         }

//         // --------- GENERATE APPLICATION NUMBER ---------
//         const currentYear = new Date().getFullYear();
//         const applicationNumber = `APP${currentYear}${Date.now()}`;


//         // --------- SET REAPPLY REQUEST TIMESTAMP (for duplicate protection) ---------
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $set: { "reapply.reapplyRequestedAt": new Date() }
//         });

//         // --------- CREATE APPLICATION ---------
//         // Get previous closed loan for reference
//         const previousLoan = hasClosedLoan;

//         const applicationData = {
//             customerId,
//             applicationNumber,
//             priority: "LOW",
//             requestedLoanAmount: 0,
//             approvedLoanAmount: 0,
//             interestRate: 0,
//             tenure: tenure,
//             tenureUnit: "Days",
//             emiAmount: 0,
//             totalInterest: 0,
//             totalRepayment: 0,
//             netDisbursalAmount: 0,
//             processingFee: 0,
//             processingPercent: 0,
//             gstOnProcessingFee: 0,
//             gstOnProcessingPercent: 0,
//             disbursementBankAccount: {
//                 bankName: selectedBank.bankName,
//                 accountNumber: selectedBank.accountNumber,
//                 ifscCode: selectedBank.ifscCode,
//                 accountHolderName: selectedBank.accountHolderName,
//                 status: "VERIFIED"
//             },
//             status: "PENDING",
//             // isSubmit: true,
//             appliedDate: new Date(),
//             // Pre-fill verification checklist from existing KYC (properly nested)
//             verificationChecklist: {
//                 identityVerification: {
//                     aadhaarVerified: customer.isAadhaarVerify || false,
//                     panVerified: customer.isPanVerify || false,
//                     bankAccountVerified: true, // Bank already verified from previous loan
//                     faceMatchDone: customer.faceMatchScore ? true : false,
//                     brePulled: false // Will be set to true after BRE check
//                 }
//             },
//             // Mark as reapply application
//             isRushApplication: false,
//             applicationSource: "REAPPLY",
//             // Store previous loan reference
//             previousLoanNumber: previousLoan?.loanNumber || null,
//             previousLoanId: previousLoan?._id || null
//         };


//         const application = await ApplicationModel.create(applicationData);

//         // --------- ONLY AFTER SUCCESSFUL APPLICATION CREATION ---------
//         // Reset eligibility and increment reapply count
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $inc: { "reapply.reapplyCount": 1 },
//             $set: {
//                 "reapply.isEligible": false, // Reset only after successful application
//                 "reapply.lastApplicationId": application._id,
//                 "reapply.lastApplicationNumber": application.applicationNumber
//             }
//         });

//         // --------- AUTO-TRIGGER BRE CHECK FOR REAPPLY ---------
//         console.log(`[ReapplyForLoan] Triggering BRE check for application ${application._id}`);
//         let breResult

//         try {
//             breResult = await triggerBRECheck(customerId, application._id);

//             if (breResult.success) {
//                 console.log(`[ReapplyForLoan] BRE check completed: ${breResult.data.status}`);
//                 console.log(`[ReapplyForLoan] Decision: ${breResult.data.decision}, Loan Amount: ${breResult.data.loanAmount}`);
//             } else {
//                 console.error(`[ReapplyForLoan] BRE check failed:`, breResult.message);
//             }
//         } catch (breError) {
//             console.error(`[ReapplyForLoan] BRE check error:`, breError.message);
//             // Continue with notifications even if BRE fails
//         }

//         if (!breResult || !breResult.success) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Unable to determine loan eligibility at the moment."
//             });
//         }

//         // Refresh application to get updated BRE status
//         const updatedApplication = await ApplicationModel.findById(application._id);

//         // Send notifications using the notification service
//         try {
//             // Send reapply-specific email
//             if (customer.email) {
//                 await sendEmail(reapplySubmittedEmail(
//                     customer.email,
//                     customer.fullName,
//                     application.applicationNumber,
//                     updatedApplication.requestedLoanAmount,//It will remove  before pushed on main as well as from reapplySubmittedEmail
//                     previousLoan?.loanNumber
//                 ));
//             }
//             // Send WhatsApp notification
//             if (customer.mobile) {
//                 await sendWhatsApp(customer.mobile, "REAPPLY_SUBMITTED", {
//                     NAME: customer.fullName || "Customer",
//                     APPLICATION_ID: application.applicationNumber,
//                     AMOUNT: `₹${updatedApplication.requestedLoanAmount?.toLocaleString('en-IN')}`
//                 }).catch(err => console.log("WhatsApp error:", err.message));
//             }
//         } catch (notifError) {
//             console.error("[ReapplyForLoan] Notification failed:", notifError.message);
//         }

//         return res.status(201).json({
//             success: true,
//             message: "Loan reapplication submitted successfully",
//             data: {
//                 applicationId: updatedApplication._id,
//                 applicationNumber: updatedApplication.applicationNumber,
//                 loanAmount: updatedApplication.requestedLoanAmount,
//                 approvedLoanAmount: updatedApplication.approvedLoanAmount || updatedApplication.requestedLoanAmount,
//                 netDisbursalAmount: updatedApplication.netDisbursalAmount,
//                 emiAmount: updatedApplication.emiAmount,
//                 tenure: updatedApplication.tenure,
//                 tenureUnit: updatedApplication.tenureUnit,
//                 status: updatedApplication.status,
//                 breStatus: updatedApplication.breHistory?.breStatus || "PENDING",
//                 brePulled: updatedApplication.breHistory?.brePulled || false,
//                 cibilScore: updatedApplication.cibilScore || null,
//                 bankAccount: {
//                     bankName: selectedBank.bankName,
//                     accountNumber: `****${selectedBank.accountNumber.slice(-4)}`
//                 }
//             }
//         });

//     } catch (error) {
//         console.error("[ReapplyForLoan] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to submit reapplication",
//             error: error.message
//         });
//     }
// };

//new update code
// export const reapplyForLoan = async (req, res) => {
//     try {
//         const { _id: userId, role } = req.user;
//         let { customerId, loanAmount = 0, bankAccountIndex, tenure } = req.body;

//         // If customer is applying for themselves
//         if (role === "CUSTOMER") {
//             customerId = userId;
//         }

//         if (!customerId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID is required"
//             });
//         }

//         // if (!loanAmount || loanAmount <= 0) {
//         //     return res.status(400).json({
//         //         success: false,
//         //         message: "Valid loan amount is required"
//         //     });
//         // }

//         // --------- TENURE VALIDATION ---------
//         // Default to 30 days if not provided
//         tenure = tenure ? parseInt(tenure) : 30;

//         if (!VALID_TENURES.includes(tenure)) {
//             return res.status(400).json({
//                 success: false,
//                 message: `Invalid tenure. Allowed values: ${VALID_TENURES.join(', ')} days`,
//                 allowedTenures: VALID_TENURES
//             });
//         }

//         // Fetch customer with all details
//         const customer = await CustomerModel.findById(customerId);
//         if (!customer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found"
//             });
//         }

//         const panNumber = customer?.panCard
//         const aadhaarNumber = customer?.aadhaarNumber

//         const isBlocked = await checkBlacklistSignals({ pan: panNumber, aadhaar: aadhaarNumber });
//         if (isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 code: "APPLICATION_RESTRICTED",
//                 message: "Loan application declined due to recent overdue (DPD) history."
//             });


//         }

//         // --------- DUPLICATE PROTECTION (1-minute cooldown) ---------
//         if (customer.reapply?.reapplyRequestedAt) {
//             const lastRequest = new Date(customer.reapply.reapplyRequestedAt);
//             const now = new Date();
//             const timeDiff = now - lastRequest;

//             if (timeDiff < REAPPLY_COOLDOWN_MS) {
//                 const remainingSeconds = Math.ceil((REAPPLY_COOLDOWN_MS - timeDiff) / 1000);
//                 return res.status(429).json({
//                     success: false,
//                     message: `Please wait ${remainingSeconds} seconds before submitting another application.`,
//                     retryAfterSeconds: remainingSeconds
//                 });
//             }
//         }

//         // --------- ELIGIBILITY CHECKS ---------

//         // Check blocked/inactive
//         if (!customer.isActive || customer.isBlocked) {
//             return res.status(403).json({
//                 success: false,
//                 message: "Your account is blocked or inactive"
//             });
//         }

//         console.log("breRejectPullAfter: from re apply", customer.breRejectPullAfter);

//         // Check BRE cooldown
//         if (customer.breRejectPullAfter) {
//             const now = new Date();
//             if (now < new Date(customer.breRejectPullAfter)) {
//                 return res.status(400).json({
//                     success: false,
//                     message: "You cannot reapply yet. Please wait for the cooldown period to end."
//                 });
//             }
//         }

//         // Check recent rejected application (rate limit: 1 per 24 hours)
//         const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
//         const recentRejectedApp = await ApplicationModel.findOne({
//             customerId,
//             status: "REJECTED",
//             isDeleted: { $ne: true },
//             createdAt: { $gte: oneDayAgo }
//         });

//         if (recentRejectedApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Your previous application was rejected. Please try again after 24 hours.",
//                 applicationNumber: recentRejectedApp.applicationNumber,
//             });
//         }

//         // Check ongoing application
//         const ongoingApp = await ApplicationModel.findOne({
//             customerId,
//             status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
//             isDeleted: { $ne: true }
//         });

//         if (ongoingApp) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You already have an ongoing application",
//                 applicationNumber: ongoingApp.applicationNumber
//             });
//         }

//         // Check active loan
//         const activeLoan = await LoanModel.findOne({
//             customerId,
//             status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
//             isDeleted: { $ne: true }
//         });

//         if (activeLoan) {
//             return res.status(400).json({
//                 success: false,
//                 message: "You have an active loan. Please complete repayment first.",
//                 loanNumber: activeLoan.loanNumber
//             });
//         }

//         // Check if approved for reapply OR auto-eligible (good standing with closed loan)
//         const hasClosedLoan = await LoanModel.findOne({
//             customerId,
//             status: "CLOSED",
//             isDeleted: { $ne: true }
//         }).sort({ closureDate: -1 });

//         if (hasClosedLoan) {
//             // Check approval expiry (90 days)
//             if (customer.reapply?.isEligible && customer.reapply?.approvedAt) {
//                 const approvedAt = new Date(customer.reapply.approvedAt);
//                 const expiryDate = new Date(approvedAt);
//                 expiryDate.setDate(expiryDate.getDate() + APPROVAL_EXPIRY_DAYS);

//                 if (new Date() > expiryDate) {
//                     // Approval expired
//                     await CustomerModel.findByIdAndUpdate(customerId, {
//                         $set: { "reapply.isEligible": false }
//                     });

//                     return res.status(400).json({
//                         success: false,
//                         message: "Your reapply approval has expired. Please request approval again.",
//                         expiredAt: expiryDate
//                     });
//                 }
//             }

//             if (!customer.reapply?.isEligible) {
//                 // Check if auto-eligible (no NPA history)
//                 const npaHistory = await LoanModel.findOne({
//                     customerId,
//                     $or: [
//                         { status: { $in: ["NPA", "WRITTEN_OFF"] } },
//                         { dpd: { $gt: 90 } }
//                     ],
//                     isDeleted: { $ne: true }
//                 });

//                 if (npaHistory) {
//                     return res.status(400).json({
//                         success: false,
//                         message: "You need admin approval to reapply. Please contact support."
//                     });
//                 }
//                 // Auto-approve for good standing customers
//             }

//             // Validate loan amount against max allowed
//             // const maxAmount = await calculateMaxLoanAmount(customerId);
//             // if (loanAmount > maxAmount) {
//             //     return res.status(400).json({
//             //         success: false,
//             //         message: `Requested amount exceeds maximum allowed. Maximum: ₹${maxAmount.toLocaleString('en-IN')}`,
//             //         maxLoanAmount: maxAmount
//             //     });
//             // }
//         }

//         // --------- VERIFY KYC DATA EXISTS ---------
//         if (!customer.isPanVerify || !customer.isAadhaarVerify) {
//             return res.status(400).json({
//                 success: false,
//                 message: "KYC verification incomplete. Please complete PAN and Aadhaar verification."
//             });
//         }

//         // --------- SELECT BANK ACCOUNT ---------
//         const verifiedBank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
//         if (!verifiedBank) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No verified bank account found. Please verify your bank account."
//             });
//         }

//         // If specific bank index provided, use that
//         const selectedBank = bankAccountIndex !== undefined
//             ? customer.banks[bankAccountIndex]
//             : verifiedBank;

//         if (!selectedBank || selectedBank.pennyDropStatus !== "VERIFIED") {
//             return res.status(400).json({
//                 success: false,
//                 message: "Selected bank account is not verified"
//             });
//         }

//         // --------- CALCULATE LOAN DETAILS ---------
//         // Include tenure in calculation
//         const calculated = calculateLoanDetails({ loanAmount, tenure, reapply: true });
//         if (!calculated.success) {
//             return res.status(400).json({
//                 success: false,
//                 message: calculated.message
//             });
//         }

//         // --------- GENERATE APPLICATION NUMBER ---------
//         const currentYear = new Date().getFullYear();
//         const applicationNumber = `APP${currentYear}${Date.now()}`;

//         // --------- PRIORITY BASED ON LOAN AMOUNT ---------
//         let priority = "LOW";
//         if (loanAmount > 50000) priority = "HIGH";
//         else if (loanAmount > 30000) priority = "MEDIUM";

//         // --------- SET REAPPLY REQUEST TIMESTAMP (for duplicate protection) ---------
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $set: {
//                 "reapply.reapplyRequestedAt": new Date(),
//                 isSubmit: false
//             }
//         });

//         // --------- CREATE APPLICATION ---------
//         // Get previous closed loan for reference
//         const previousLoan = hasClosedLoan;

//         const applicationData = {
//             customerId,
//             applicationNumber,
//             priority,
//             requestedLoanAmount: calculated.data.loanAmount,
//             approvedLoanAmount: calculated.data.loanAmount,
//             interestRate: calculated.data.interestRate,
//             tenure: calculated.data.tenure,
//             tenureUnit: calculated.data.tenureUnit,
//             emiAmount: calculated.data.emiAmount,
//             totalInterest: calculated.data.totalInterest,
//             totalRepayment: calculated.data.totalPayableAmount,
//             netDisbursalAmount: calculated.data.netDisbursalAmount,
//             processingFee: calculated.data.processingFee,
//             processingPercent: calculated.data.processingPercent,
//             gstOnProcessingFee: calculated.data.gstOnProcessingFee,
//             gstOnProcessingPercent: calculated.data.gstOnProcessingPercent,
//             disbursementBankAccount: {
//                 bankName: selectedBank.bankName,
//                 accountNumber: selectedBank.accountNumber,
//                 ifscCode: selectedBank.ifscCode,
//                 accountHolderName: selectedBank.accountHolderName,
//                 status: "VERIFIED"
//             },
//             status: "PENDING",
//             isSubmit: false,
//             appliedDate: new Date(),
//             // Pre-fill verification checklist from existing KYC (properly nested)
//             verificationChecklist: {
//                 identityVerification: {
//                     aadhaarVerified: customer.isAadhaarVerify || false,
//                     panVerified: customer.isPanVerify || false,
//                     bankAccountVerified: true, // Bank already verified from previous loan
//                     faceMatchDone: customer.faceMatchScore ? true : false,
//                     brePulled: false // Will be set to true after BRE check
//                 }
//             },
//             // Mark as reapply application
//             isRushApplication: false,
//             applicationSource: "REAPPLY",
//             // Store previous loan reference
//             previousLoanNumber: previousLoan?.loanNumber || null,
//             previousLoanId: previousLoan?._id || null
//         };

//         const application = await ApplicationModel.create(applicationData);

//         // --------- ONLY AFTER SUCCESSFUL APPLICATION CREATION ---------
//         // Reset eligibility and increment reapply count
//         await CustomerModel.findByIdAndUpdate(customerId, {
//             $inc: { "reapply.reapplyCount": 1 },
//             $set: {
//                 "reapply.isEligible": false, // Reset only after successful application
//                 "reapply.lastApplicationId": application._id,
//                 "reapply.lastApplicationNumber": application.applicationNumber
//             }
//         });

//         // --------- AUTO-TRIGGER BRE CHECK FOR REAPPLY ---------
//         console.log(`[ReapplyForLoan] Triggering BRE check for application ${application._id}`);

//         try {
//             const breResult = await triggerBRECheck(customerId, application._id);

//             if (breResult.success) {
//                 console.log(`[ReapplyForLoan] BRE check completed: ${breResult.data.status}`);
//                 console.log(`[ReapplyForLoan] Decision: ${breResult.data.decision}, Loan Amount: ${breResult.data.loanAmount}`);
//             } else {
//                 console.error(`[ReapplyForLoan] BRE check failed:`, breResult.message);
//                 // Note: We don't fail the reapply submission if BRE fails
//                 // Admin can manually trigger BRE later or approve manually
//             }
//         } catch (breError) {
//             console.error(`[ReapplyForLoan] BRE check error:`, breError.message);
//             // Continue with notifications even if BRE fails
//         }

//         // Send notifications using the notification service
//         try {
//             // Send reapply-specific email
//             if (customer.email) {
//                 await sendEmail(reapplySubmittedEmail(
//                     customer.email,
//                     customer.fullName,
//                     application.applicationNumber,
//                     application.requestedLoanAmount,
//                     previousLoan?.loanNumber
//                 ));
//             }
//             // Send WhatsApp notification
//             if (customer.mobile) {
//                 await sendWhatsApp(customer.mobile, "REAPPLY_SUBMITTED", {
//                     NAME: customer.fullName || "Customer",
//                     APPLICATION_ID: application.applicationNumber,
//                     AMOUNT: `₹${application.requestedLoanAmount?.toLocaleString('en-IN')}`
//                 }).catch(err => console.log("WhatsApp error:", err.message));
//             }
//         } catch (notifError) {
//             console.error("[ReapplyForLoan] Notification failed:", notifError.message);
//         }

//         console.log(`[ReapplyForLoan] Application created for customer ${customerId}: ${applicationNumber}`);

//         // Refresh application to get updated BRE status
//         const updatedApplication = await ApplicationModel.findById(application._id);

//         return res.status(201).json({
//             success: true,
//             message: "Loan reapplication submitted successfully",
//             data: {
//                 applicationId: updatedApplication._id,
//                 applicationNumber: updatedApplication.applicationNumber,
//                 loanAmount: updatedApplication.requestedLoanAmount,
//                 approvedLoanAmount: updatedApplication.approvedLoanAmount || updatedApplication.requestedLoanAmount,
//                 netDisbursalAmount: updatedApplication.netDisbursalAmount,
//                 emiAmount: updatedApplication.emiAmount,
//                 tenure: updatedApplication.tenure,
//                 tenureUnit: updatedApplication.tenureUnit,
//                 status: updatedApplication.status,
//                 breStatus: updatedApplication.breHistory?.breStatus || "PENDING",
//                 brePulled: updatedApplication.breHistory?.brePulled || false,
//                 cibilScore: updatedApplication.cibilScore || null,
//                 bankAccount: {
//                     bankName: selectedBank.bankName,
//                     accountNumber: `****${selectedBank.accountNumber.slice(-4)}`
//                 }
//             }
//         });

//     } catch (error) {
//         console.error("[ReapplyForLoan] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to submit reapplication",
//             error: error.message
//         });
//     }
// };

export const reapplyForLoan = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        let { customerId, loanAmount = 0, bankAccountIndex, tenure } = req.body;

        // If customer is applying for themselves
        if (role === "CUSTOMER") {
            customerId = userId;
        }

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID is required"
            });
        }

        // if (!loanAmount || loanAmount <= 0) {
        //     return res.status(400).json({
        //         success: false,
        //         message: "Valid loan amount is required"
        //     });
        // }

        // --------- TENURE VALIDATION ---------
        // Default to 30 days if not provided
        tenure = tenure ? parseInt(tenure) : 30;

        if (!VALID_TENURES.includes(tenure)) {
            return res.status(400).json({
                success: false,
                message: `Invalid tenure. Allowed values: ${VALID_TENURES.join(', ')} days`,
                allowedTenures: VALID_TENURES
            });
        }

        // Fetch customer with all details
        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found"
            });
        }

        const panNumber = customer?.panCard
        const aadhaarNumber = customer?.aadhaarNumber

        const isBlocked = await checkBlacklistSignals({ pan: panNumber, aadhaar: aadhaarNumber, mobile: customer?.mobile, email: customer?.email });
        console.log("isBlocked", isBlocked)
        if (isBlocked) {
            return res.status(403).json({
                success: false,
                code: "APPLICATION_RESTRICTED",
                message: `Loan application declined due to recent overdue (DPD) history.`,
            });
        }

        // --------- DUPLICATE PROTECTION (1-minute cooldown) ---------
        if (customer.reapply?.reapplyRequestedAt) {
            const lastRequest = new Date(customer.reapply.reapplyRequestedAt);
            const now = new Date();
            const timeDiff = now - lastRequest;

            if (timeDiff < REAPPLY_COOLDOWN_MS) {
                const remainingSeconds = Math.ceil((REAPPLY_COOLDOWN_MS - timeDiff) / 1000);
                return res.status(429).json({
                    success: false,
                    message: `Please wait ${remainingSeconds} seconds before submitting another application.`,
                    retryAfterSeconds: remainingSeconds
                });
            }
        }

        // --------- ELIGIBILITY CHECKS ---------

        // Check blocked/inactive
        if (!customer.isActive || customer.isBlocked) {
            return res.status(403).json({
                success: false,
                message: "Your account is blocked or inactive"
            });
        }

        console.log("breRejectPullAfter: from re apply", customer.breRejectPullAfter);

        // Check BRE cooldown
        if (customer.breRejectPullAfter) {
            const now = new Date();
            if (now < new Date(customer.breRejectPullAfter)) {
                return res.status(400).json({
                    success: false,
                    message: "You cannot reapply yet. Please wait for the cooldown period to end."
                });
            }
        }

        // Check recent rejected application (rate limit: 1 per 24 hours)
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const recentRejectedApp = await ApplicationModel.findOne({
            customerId,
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

        // Check ongoing application
        const ongoingApp = await ApplicationModel.findOne({
            customerId,
            status: { $in: ["PENDING", "PROCESSING", "PENDING_APPLICATION", "APPROVED", "PENDING_DISBURSED", "DISBURSED", "HOLD", "PROCEED TO BANK"] },
            isDeleted: { $ne: true }
        });

        if (ongoingApp) {
            return res.status(400).json({
                success: false,
                message: "You already have an ongoing application",
                applicationNumber: ongoingApp.applicationNumber
            });
        }

        // Check active loan
        const activeLoan = await LoanModel.findOne({
            customerId,
            status: { $in: ["ACTIVE", "OVERDUE", "NPA", "PENDING"] },
            isDeleted: { $ne: true }
        });

        if (activeLoan) {
            return res.status(400).json({
                success: false,
                message: "You have an active loan. Please complete repayment first.",
                loanNumber: activeLoan.loanNumber
            });
        }

        // Check if approved for reapply OR auto-eligible (good standing with closed loan)
        const hasClosedLoan = await LoanModel.findOne({
            customerId,
            status: "CLOSED",
            isDeleted: { $ne: true }
        }).sort({ closureDate: -1 });

        if (hasClosedLoan) {
            // Check approval expiry (90 days)
            if (customer.reapply?.isEligible && customer.reapply?.approvedAt) {
                const approvedAt = new Date(customer.reapply.approvedAt);
                const expiryDate = new Date(approvedAt);
                expiryDate.setDate(expiryDate.getDate() + APPROVAL_EXPIRY_DAYS);

                if (new Date() > expiryDate) {
                    // Approval expired
                    await CustomerModel.findByIdAndUpdate(customerId, {
                        $set: { "reapply.isEligible": false }
                    });

                    return res.status(400).json({
                        success: false,
                        message: "Your reapply approval has expired. Please request approval again.",
                        expiredAt: expiryDate
                    });
                }
            }

            if (!customer.reapply?.isEligible) {
                // Check if auto-eligible (no NPA history)
                const npaHistory = await LoanModel.findOne({
                    customerId,
                    $or: [
                        { status: { $in: ["NPA", "WRITTEN_OFF"] } },
                        { dpd: { $gt: 90 } }
                    ],
                    isDeleted: { $ne: true }
                });

                if (npaHistory) {
                    return res.status(400).json({
                        success: false,
                        message: "You need admin approval to reapply. Please contact support."
                    });
                }
                // Auto-approve for good standing customers
            }

            // Validate loan amount against max allowed
            // const maxAmount = await calculateMaxLoanAmount(customerId);
            // if (loanAmount > maxAmount) {
            //     return res.status(400).json({
            //         success: false,
            //         message: `Requested amount exceeds maximum allowed. Maximum: ₹${maxAmount.toLocaleString('en-IN')}`,
            //         maxLoanAmount: maxAmount
            //     });
            // }
        }

        // --------- VERIFY KYC DATA EXISTS ---------
        if (!customer.isPanVerify || !customer.isAadhaarVerify) {
            return res.status(400).json({
                success: false,
                message: "KYC verification incomplete. Please complete PAN and Aadhaar verification."
            });
        }

        // --------- SELECT BANK ACCOUNT ---------
        const verifiedBank = customer.banks?.find(b => b.pennyDropStatus === "VERIFIED");
        if (!verifiedBank) {
            return res.status(400).json({
                success: false,
                message: "No verified bank account found. Please verify your bank account."
            });
        }

        // If specific bank index provided, use that
        const selectedBank = bankAccountIndex !== undefined
            ? customer.banks[bankAccountIndex]
            : verifiedBank;

        if (!selectedBank || selectedBank.pennyDropStatus !== "VERIFIED") {
            return res.status(400).json({
                success: false,
                message: "Selected bank account is not verified"
            });
        }

        // --------- CALCULATE LOAN DETAILS ---------
        // Include tenure in calculation
        const calculated = calculateLoanDetails({ loanAmount, tenure, reapply: true });
        if (!calculated.success) {
            return res.status(400).json({
                success: false,
                message: calculated.message
            });
        }

        // --------- GENERATE APPLICATION NUMBER ---------
        const currentYear = new Date().getFullYear();
        const applicationNumber = `APP${currentYear}${Date.now()}`;

        // --------- PRIORITY BASED ON LOAN AMOUNT ---------
        let priority = "LOW";
        if (loanAmount > 50000) priority = "HIGH";
        else if (loanAmount > 30000) priority = "MEDIUM";

        // --------- SET REAPPLY REQUEST TIMESTAMP (for duplicate protection) ---------
        await CustomerModel.findByIdAndUpdate(customerId, {
            $set: {
                "reapply.reapplyRequestedAt": new Date(),
                isSubmit: false
            }
        });

        // --------- CREATE APPLICATION ---------
        // Get previous closed loan for reference
        const previousLoan = hasClosedLoan;

        // Get face match status from previous application
        let prevFaceMatchDone = false;
        if (previousLoan?.applicationId) {
            const prevApp = await ApplicationModel.findById(previousLoan.applicationId).select("verificationChecklist.identityVerification.faceMatchDone").lean();
            prevFaceMatchDone = prevApp?.verificationChecklist?.identityVerification?.faceMatchDone || false;
        }

        const applicationData = {
            customerId,
            applicationNumber,
            priority,
            requestedLoanAmount: calculated.data.loanAmount,
            approvedLoanAmount: calculated.data.loanAmount,
            interestRate: calculated.data.interestRate,
            tenure: calculated.data.tenure,
            tenureUnit: calculated.data.tenureUnit,
            emiAmount: calculated.data.emiAmount,
            totalInterest: calculated.data.totalInterest,
            totalRepayment: calculated.data.totalPayableAmount,
            netDisbursalAmount: calculated.data.netDisbursalAmount,
            processingFee: calculated.data.processingFee,
            processingPercent: calculated.data.processingPercent,
            gstOnProcessingFee: calculated.data.gstOnProcessingFee,
            gstOnProcessingPercent: calculated.data.gstOnProcessingPercent,
            disbursementBankAccount: {
                bankName: selectedBank.bankName,
                accountNumber: selectedBank.accountNumber,
                ifscCode: selectedBank.ifscCode,
                accountHolderName: selectedBank.accountHolderName,
                status: "VERIFIED"
            },
            status: "PENDING",
            isSubmit: false,
            appliedDate: new Date(),
            // Pre-fill verification checklist from existing KYC (properly nested)
            verificationChecklist: {
                identityVerification: {
                    aadhaarVerified: customer.isAadhaarVerify || false,
                    panVerified: customer.isPanVerify || false,
                    bankAccountVerified: true, // Bank already verified from previous loan
                    faceMatchDone: prevFaceMatchDone || !!(customer.faceMatchScore > 0 || customer.faceMatchVerifiedAt || customer.manualFaceVerify?.isVerified),
                    brePulled: false // Will be set to true after BRE check
                }
            },
            // Mark as reapply application
            isRushApplication: false,
            applicationSource: "REAPPLY",
            // Store previous loan reference
            previousLoanNumber: previousLoan?.loanNumber || null,
            previousLoanId: previousLoan?._id || null
        };

        const application = await ApplicationModel.create(applicationData);

        // --------- ONLY AFTER SUCCESSFUL APPLICATION CREATION ---------
        // Reset eligibility and increment reapply count
        await CustomerModel.findByIdAndUpdate(customerId, {
            $inc: { "reapply.reapplyCount": 1 },
            $set: {
                "reapply.isEligible": false, // Reset only after successful application
                "reapply.lastApplicationId": application._id,
                "reapply.lastApplicationNumber": application.applicationNumber
            }
        });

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
                    console.log(`[ReapplyForLoan] High contact fraud score (${fraudResult.overallRiskScore}) for application ${application._id} — flagged for review`);
                }
            }
        } catch (cfErr) {
            console.error("[ReapplyForLoan] Contact fraud check error:", cfErr.message);
        }

        // --------- AUTO-TRIGGER BRE CHECK FOR REAPPLY ---------
        console.log(`[ReapplyForLoan] Triggering BRE check for application ${application._id}`);

        // try {
        //     const breResult = await triggerBRECheck(customerId, application._id);

        //     if (breResult.success) {
        //         console.log(`[ReapplyForLoan] BRE check completed: ${breResult.data.status}`);
        //         console.log(`[ReapplyForLoan] Decision: ${breResult.data.decision}, Loan Amount: ${breResult.data.loanAmount}`);
        //     } else {
        //         console.error(`[ReapplyForLoan] BRE check failed:`, breResult.message);
        //         // Note: We don't fail the reapply submission if BRE fails
        //         // Admin can manually trigger BRE later or approve manually
        //     }
        // } catch (breError) {
        //     console.error(`[ReapplyForLoan] BRE check error:`, breError.message);
        //     // Continue with notifications even if BRE fails
        // }

        // Send notifications using the notification service
        try {
            // Send reapply-specific email
            if (customer.email) {
                await sendEmail(reapplySubmittedEmail(
                    customer.email,
                    customer.fullName,
                    application.applicationNumber,
                    application.requestedLoanAmount,
                    previousLoan?.loanNumber
                ));
            }
            // Send WhatsApp notification
            if (customer.mobile) {
                await sendWhatsApp(customer.mobile, "REAPPLY_SUBMITTED", {
                    NAME: customer.fullName || "Customer",
                    APPLICATION_ID: application.applicationNumber,
                    AMOUNT: `₹${application.requestedLoanAmount?.toLocaleString('en-IN')}`
                }).catch(err => console.log("WhatsApp error:", err.message));
            }
        } catch (notifError) {
            console.error("[ReapplyForLoan] Notification failed:", notifError.message);
        }

        console.log(`[ReapplyForLoan] Application created for customer ${customerId}: ${applicationNumber}`);

        // Refresh application to get updated BRE status
        const updatedApplication = await ApplicationModel.findById(application._id);

        return res.status(201).json({
            success: true,
            message: "Loan reapplication submitted successfully",
            data: {
                applicationId: updatedApplication._id,
                applicationNumber: updatedApplication.applicationNumber,
                loanAmount: updatedApplication.requestedLoanAmount,
                approvedLoanAmount: updatedApplication.approvedLoanAmount || updatedApplication.requestedLoanAmount,
                netDisbursalAmount: updatedApplication.netDisbursalAmount,
                emiAmount: updatedApplication.emiAmount,
                tenure: updatedApplication.tenure,
                tenureUnit: updatedApplication.tenureUnit,
                status: updatedApplication.status,
                breStatus: updatedApplication.breHistory?.breStatus || "PENDING",
                brePulled: updatedApplication.breHistory?.brePulled || false,
                cibilScore: updatedApplication.cibilScore || null,
                bankAccount: {
                    bankName: selectedBank.bankName,
                    accountNumber: `****${selectedBank.accountNumber.slice(-4)}`
                }
            }
        });

    } catch (error) {
        console.error("[ReapplyForLoan] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to submit reapplication",
            error: error.message
        });
    }
};


/**
 * Get Customers Pending Reapply Approval
 * GET /api/reapply/pending-approvals
 *
 * Lists customers who need approval for reapplication
 * Authorization: ADMIN, CEO, CREDIT_MANAGER
 */

// pagination count not properly
// export const getPendingReapplyApprovals = async (req, res) => {
//     try {
//         const { role } = req.user;
//         const { page = 1, limit = 20 } = req.query;

//         // Authorization check
//         if (!["ADMIN", "CEO", "CREDIT_MANAGER"].includes(role)) {
//             return res.status(403).json({
//                 success: false,
//                 message: "Not authorized to view pending approvals"
//             });
//         }

//         const skip = (parseInt(page) - 1) * parseInt(limit);

//         // Find customers with closed loans who haven't been approved for reapply
//         // and have problematic history (settled, written-off, NPA)
//         const pipeline = [
//             {
//                 $lookup: {
//                     from: "loans",
//                     localField: "_id",
//                     foreignField: "customerId",
//                     as: "loans"
//                 }
//             },
//             {
//                 $match: {
//                     isActive: true,
//                     isBlocked: { $ne: true },
//                     $or: [
//                         { "reapply.isEligible": { $ne: true } },
//                         { "reapply.isEligible": { $exists: false } }
//                     ],
//                     "loans.status": { $in: ["CLOSED", "SETTLED", "WRITTEN_OFF"] }
//                 }
//             },
//             {
//                 $addFields: {
//                     lastLoan: { $arrayElemAt: [{ $filter: { input: "$loans", as: "loan", cond: { $in: ["$$loan.status", ["CLOSED", "SETTLED", "WRITTEN_OFF"]] } } }, -1] },
//                     hasNPAHistory: { $anyElementTrue: { $map: { input: "$loans", as: "loan", in: { $or: [{ $eq: ["$$loan.status", "NPA"] }, { $eq: ["$$loan.status", "WRITTEN_OFF"] }, { $gt: ["$$loan.dpd", 90] }] } } } }
//                 }
//             },
//             {
//                 $project: {
//                     // Map to frontend expected format
//                     customerId: "$_id",
//                     customerName: "$fullName",
//                     mobileNumber: "$mobile",
//                     email: 1,
//                     lastLoanDetails: {
//                         loanNumber: "$lastLoan.loanNumber",
//                         amount: "$lastLoan.principalAmount",
//                         closedDate: "$lastLoan.closureDate",
//                         repaymentHistory: { $cond: [{ $eq: ["$hasNPAHistory", true] }, "Problematic", "Good"] }
//                     },
//                     eligibilityCheckedAt: { $ifNull: ["$updatedAt", "$createdAt"] },
//                     score: { $ifNull: ["$cibilScore", 0] },
//                     // Keep additional fields for reference
//                     customerUniqueId: 1,
//                     panCard: 1,
//                     totalLoans: { $size: "$loans" },
//                     lastLoanStatus: "$lastLoan.status",
//                     hasNPAHistory: 1,
//                     breRejectPullAfter: 1
//                 }
//             },
//             { $sort: { "lastLoanDetails.closedDate": -1 } },
//             { $skip: skip },
//             { $limit: parseInt(limit) }
//         ];

//         const customers = await CustomerModel.aggregate(pipeline);

//         const total = await CustomerModel.countDocuments({
//             isActive: true,
//             isBlocked: { $ne: true },
//             $or: [
//                 { "reapply.isEligible": { $ne: true } },
//                 { "reapply.isEligible": { $exists: false } }
//             ]
//         });

//         return res.status(200).json({
//             success: true,
//              pagination: {
//                 page: parseInt(page),
//                 limit: parseInt(limit),
//                 total,
//                 totalPages: Math.ceil(total / parseInt(limit))
//             },
//             data: customers
//         });

//     } catch (error) {
//         console.error("[PendingReapplyApprovals] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch pending approvals",
//             error: error.message
//         });
//     }
// };


// coorect pagincation 


export const getPendingReapplyApprovals = async (req, res) => {
    try {
        const { role } = req.user;
        const { page = 1, limit = 20, search } = req.query;

        console.log("search query:", req.query);
        // Authorization check
        if (!["ADMIN", "CEO", "CREDIT_MANAGER"].includes(role)) {
            return res.status(403).json({
                success: false,
                message: "Not authorized to view pending approvals"
            });
        }

        const skip = (parseInt(page) - 1) * parseInt(limit);
        const limitNum = parseInt(limit);

        // Step 1: Handle search - if searching by loan number, find customer IDs first
        let customerIdsFromLoanSearch = null;
        if (search && search.trim()) {
            const searchRegex = new RegExp(search.trim(), "i");

            // Search in loans by loanNumber
            const loansWithSearch = await LoanModel.find({
                loanNumber: searchRegex,
                status: { $in: ["CLOSED", "SETTLED", "WRITTEN_OFF"] }
            }).select("customerId").lean();

            if (loansWithSearch.length > 0) {
                customerIdsFromLoanSearch = loansWithSearch.map(l => l.customerId);
            }
        }

        // Step 2: Get distinct customer IDs who have CLOSED, SETTLED, or WRITTEN_OFF loans
        const customerIdsWithClosedLoans = await LoanModel.distinct("customerId", {
            status: { $in: ["CLOSED", "SETTLED", "WRITTEN_OFF"] }
        });

        // Step 3: Build customer query with all filters
        const customerQuery = {
            _id: { $in: customerIdsWithClosedLoans },
            isActive: true,
            isBlocked: { $ne: true },
            $or: [
                { "reapply.isEligible": { $ne: true } },
                { "reapply.isEligible": { $exists: false } }
            ]
        };

        // Step 4: Add search filters for name, mobile, email
        if (search && search.trim()) {
            const searchRegex = new RegExp(search.trim(), "i");

            const searchConditions = [
                { fullName: searchRegex },
                { mobile: searchRegex },
                { email: searchRegex }
            ];

            // If loan number search found customers, add those IDs
            if (customerIdsFromLoanSearch && customerIdsFromLoanSearch.length > 0) {
                searchConditions.push({ _id: { $in: customerIdsFromLoanSearch } });
            }

            // Combine with existing $or or create new one
            const existingOr = customerQuery.$or;
            delete customerQuery.$or;

            customerQuery.$and = [
                { $or: existingOr },
                { $or: searchConditions }
            ];
        }

        // Step 5: Get total count for pagination
        const total = await CustomerModel.countDocuments(customerQuery);

        // Step 6: Get paginated customers
        const customers = await CustomerModel.find(customerQuery)
            .sort({ updatedAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .lean();

        if (customers.length === 0) {
            return res.status(200).json({
                success: true,
                pagination: {
                    page: parseInt(page),
                    limit: limitNum,
                    total,
                    totalPages: Math.ceil(total / limitNum)
                },
                data: []
            });
        }

        // Step 7: Get loans for these customers
        const customerIds = customers.map(c => c._id);
        const loans = await LoanModel.find({
            customerId: { $in: customerIds },
            status: { $in: ["CLOSED", "SETTLED", "WRITTEN_OFF", "NPA"] }
        })
            .sort({ closureDate: -1 })
            .lean();

        // Step 8: Group loans by customerId
        const loansByCustomer = {};
        for (const loan of loans) {
            const custId = loan.customerId.toString();
            if (!loansByCustomer[custId]) {
                loansByCustomer[custId] = [];
            }
            loansByCustomer[custId].push(loan);
        }

        // Step 9: Map customers to response format
        const data = customers.map(customer => {
            const custId = customer._id.toString();
            const customerLoans = loansByCustomer[custId] || [];

            // Find last closed/settled/written-off loan
            const lastLoan = customerLoans.find(l =>
                ["CLOSED", "SETTLED", "WRITTEN_OFF"].includes(l.status)
            );

            // Check for NPA history
            const hasNPAHistory = customerLoans.some(l =>
                l.status === "NPA" || l.status === "WRITTEN_OFF" || (l.dpd && l.dpd > 90)
            );

            return {
                customerId: customer._id,
                customerName: customer.fullName,
                mobileNumber: customer.mobile,
                email: customer.email,
                lastLoanDetails: lastLoan ? {
                    loanNumber: lastLoan.loanNumber,
                    amount: lastLoan.principalAmount,
                    closedDate: lastLoan.closureDate,
                    repaymentHistory: hasNPAHistory ? "Problematic" : "Good"
                } : null,
                eligibilityCheckedAt: customer.updatedAt || customer.createdAt,
                score: customer.cibilScore || 0,
                customerUniqueId: customer.customerUniqueId,
                panCard: customer.panCard,
                totalLoans: customerLoans.length,
                lastLoanStatus: lastLoan?.status,
                hasNPAHistory,
                breRejectPullAfter: customer.breRejectPullAfter
            };
        });

        // Sort by last loan closed date (descending)
        data.sort((a, b) => {
            const dateA = a.lastLoanDetails?.closedDate || new Date(0);
            const dateB = b.lastLoanDetails?.closedDate || new Date(0);
            return new Date(dateB) - new Date(dateA);
        });

        return res.status(200).json({
            success: true,
            pagination: {
                page: parseInt(page),
                limit: limitNum,
                total,
                totalPages: Math.ceil(total / limitNum)
            },
            data
        });

    } catch (error) {
        console.error("[PendingReapplyApprovals] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch pending approvals",
            error: error.message
        });
    }
};






/**
 * Get Approved Reapply Customers
 * GET /api/reapply/approved-list
 *
 * Lists customers who are approved for reapplication but haven't applied yet
 */
// export const getApprovedReapplyCustomers = async (req, res) => {
//     try {
//         const { role } = req.user;
//         const { page = 1, limit = 20 } = req.query;

//         if (!["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER"].includes(role)) {
//             return res.status(403).json({
//                 success: false,
//                 message: "Not authorized"
//             });
//         }

//         const skip = (parseInt(page) - 1) * parseInt(limit);

//         // Use aggregation to get last loan details for each customer
//         const pipeline = [
//             {
//                 $match: {
//                     "reapply.isEligible": true,
//                     isActive: true,
//                     isBlocked: { $ne: true }
//                 }
//             },
//             {
//                 $lookup: {
//                     from: "loans",
//                     localField: "_id",
//                     foreignField: "customerId",
//                     as: "loans"
//                 }
//             },
//             {
//                 $lookup: {
//                     from: "users",
//                     localField: "reapply.approvedBy",
//                     foreignField: "_id",
//                     as: "approver"
//                 }
//             },
//             {
//                 $addFields: {
//                     lastLoan: { $arrayElemAt: [{ $filter: { input: "$loans", as: "loan", cond: { $eq: ["$$loan.status", "CLOSED"] } } }, -1] },
//                     approverInfo: { $arrayElemAt: ["$approver", 0] }
//                 }
//             },
//             {
//                 $project: {
//                     // Map to frontend expected format
//                     customerId: "$_id",
//                     customerName: "$fullName",
//                     mobileNumber: "$mobile",
//                     email: 1,
//                     approvedBy: { $ifNull: ["$approverInfo.fullName", "$reapply.approvalType"] },
//                     approvedAt: { $ifNull: ["$reapply.approvedAt", "$updatedAt"] },
//                     validUntil: {
//                         $dateAdd: {
//                             startDate: { $ifNull: ["$reapply.approvedAt", new Date()] },
//                             unit: "day",
//                             amount: 90
//                         }
//                     },
//                     lastLoanDetails: {
//                         loanNumber: { $ifNull: ["$lastLoan.loanNumber", "N/A"] },
//                         amount: { $ifNull: ["$lastLoan.principalAmount", 0] },
//                         closedDate: { $ifNull: ["$lastLoan.closureDate", "$reapply.lastLoanClosedAt"] }
//                     },
//                     // Additional fields for reference
//                     customerUniqueId: 1,
//                     cibilScore: 1,
//                     totalLoans: { $size: "$loans" },
//                     reapply: 1
//                 }
//             },
//             { $sort: { approvedAt: -1 } },
//             { $skip: skip },
//             { $limit: parseInt(limit) }
//         ];

//         const customers = await CustomerModel.aggregate(pipeline);

//         const total = await CustomerModel.countDocuments({
//             "reapply.isEligible": true,
//             isActive: true,
//             isBlocked: { $ne: true }
//         });

//         return res.status(200).json({
//             success: true,
//              pagination: {
//                 page: parseInt(page),
//                 limit: parseInt(limit),
//                 total,
//                 totalPages: Math.ceil(total / parseInt(limit))
//             },
//             data: customers

//         });

//     } catch (error) {
//         console.error("[ApprovedReapplyCustomers] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch approved customers",
//             error: error.message
//         });
//     }
// };



export const getApprovedReapplyCustomers = async (req, res) => {
    try {
        const { role } = req.user;
        const { page = 1, limit = 20, search } = req.query;

        if (!["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER"].includes(role)) {
            return res.status(403).json({
                success: false,
                message: "Not authorized"
            });
        }

        const skip = (parseInt(page) - 1) * parseInt(limit);
        const limitNum = parseInt(limit);

        // Step 1: Handle search - if searching by loan number, find customer IDs first
        let customerIdsFromLoanSearch = null;
        if (search && search.trim()) {
            const searchRegex = new RegExp(search.trim(), "i");

            // Search in loans by loanNumber
            const loansWithSearch = await LoanModel.find({
                loanNumber: searchRegex,
                status: "CLOSED"
            }).select("customerId").lean();

            if (loansWithSearch.length > 0) {
                customerIdsFromLoanSearch = loansWithSearch.map(l => l.customerId);
            }
        }

        // Step 2: Build base match query
        const baseMatch = {
            "reapply.isEligible": true,
            isActive: true,
            isBlocked: { $ne: true }
        };

        // Step 3: Add search filters
        if (search && search.trim()) {
            const searchRegex = new RegExp(search.trim(), "i");

            const searchConditions = [
                { fullName: searchRegex },
                { mobile: searchRegex },
                { email: searchRegex }
            ];

            // If loan number search found customers, add those IDs
            if (customerIdsFromLoanSearch && customerIdsFromLoanSearch.length > 0) {
                searchConditions.push({ _id: { $in: customerIdsFromLoanSearch } });
            }

            baseMatch.$or = searchConditions;
        }

        // Step 4: Use aggregation to get last loan details for each customer
        const pipeline = [
            {
                $match: baseMatch
            },
            {
                $lookup: {
                    from: "loans",
                    localField: "_id",
                    foreignField: "customerId",
                    as: "loans"
                }
            },
            {
                $lookup: {
                    from: "users",
                    localField: "reapply.approvedBy",
                    foreignField: "_id",
                    as: "approver"
                }
            },
            {
                $addFields: {
                    lastLoan: { $arrayElemAt: [{ $filter: { input: "$loans", as: "loan", cond: { $eq: ["$$loan.status", "CLOSED"] } } }, -1] },
                    approverInfo: { $arrayElemAt: ["$approver", 0] }
                }
            },
            {
                $project: {
                    // Map to frontend expected format
                    customerId: "$_id",
                    customerName: "$fullName",
                    mobileNumber: "$mobile",
                    email: 1,
                    approvedBy: { $ifNull: ["$approverInfo.fullName", "$reapply.approvalType"] },
                    approvedAt: { $ifNull: ["$reapply.approvedAt", "$updatedAt"] },
                    validUntil: {
                        $dateAdd: {
                            startDate: { $ifNull: ["$reapply.approvedAt", new Date()] },
                            unit: "day",
                            amount: 90
                        }
                    },
                    lastLoanDetails: {
                        loanNumber: { $ifNull: ["$lastLoan.loanNumber", "N/A"] },
                        amount: { $ifNull: ["$lastLoan.principalAmount", 0] },
                        closedDate: { $ifNull: ["$lastLoan.closureDate", "$reapply.lastLoanClosedAt"] }
                    },
                    // Additional fields for reference
                    customerUniqueId: 1,
                    cibilScore: 1,
                    totalLoans: { $size: "$loans" },
                    reapply: 1
                }
            },
            { $sort: { approvedAt: -1 } },
            { $skip: skip },
            { $limit: limitNum }
        ];

        const customers = await CustomerModel.aggregate(pipeline);

        // Step 5: Get total count with same filters for pagination
        const total = await CustomerModel.countDocuments(baseMatch);

        return res.status(200).json({
            success: true,
            pagination: {
                page: parseInt(page),
                limit: limitNum,
                total,
                totalPages: Math.ceil(total / limitNum)
            },
            data: customers
        });

    } catch (error) {
        console.error("[ApprovedReapplyCustomers] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch approved customers",
            error: error.message
        });
    }
};






/**
 * Get Reapply Management Dashboard Stats
 * GET /api/reapply/dashboard-stats
 *
 * Returns summary counts for reapply management dashboard
 */
export const getReapplyDashboardStats = async (req, res) => {
    try {
        const { role } = req.user;

        if (!["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER"].includes(role)) {
            return res.status(403).json({
                success: false,
                message: "Not authorized"
            });
        }

        // Get customer IDs who have closed/settled/written-off loans
        const customerIdsWithClosedLoans = await LoanModel.distinct("customerId", {
            status: { $in: ["CLOSED", "SETTLED", "WRITTEN_OFF"] }
        });

        // 1. Pending Approvals - customers with closed loans but not yet approved for reapply
        const pendingApprovals = await CustomerModel.countDocuments({
            _id: { $in: customerIdsWithClosedLoans },
            isActive: true,
            isBlocked: { $ne: true },
            $or: [
                { "reapply.isEligible": { $ne: true } },
                { "reapply.isEligible": { $exists: false } }
            ]
        });

        // 2. Approved - customers approved for reapply
        const approved = await CustomerModel.countDocuments({
            "reapply.isEligible": true,
            isActive: true,
            isBlocked: { $ne: true }
        });

        // 3. Total Eligible - all customers who could potentially reapply (closed loans, active, not blocked)
        const totalEligible = await CustomerModel.countDocuments({
            _id: { $in: customerIdsWithClosedLoans },
            isActive: true,
            isBlocked: { $ne: true }
        });

        // 4. Awaiting Reapply - approved but haven't submitted new application yet
        const awaitingReapply = await CustomerModel.countDocuments({
            "reapply.isEligible": true,
            isActive: true,
            isBlocked: { $ne: true },
            "reapply.lastApplicationId": { $exists: false }
        });

        return res.status(200).json({
            success: true,
            data: {
                pendingApprovals,
                approved,
                totalEligible,
                awaitingReapply
            }
        });

    } catch (error) {
        console.error("[ReapplyDashboardStats] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch dashboard stats",
            error: error.message
        });
    }
};