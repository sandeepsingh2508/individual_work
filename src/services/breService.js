/**
 * BRE (Business Rules Engine) Service
 * Handles credit decisioning via Credeau API
 */

import axios from "axios";
import { ApplicationModel } from "../model/applicationModel.js";
import { CustomerModel } from "../model/customerModel.js";
import { calculateLoanDetails } from "../utils/loanCalculator.js";
import { initiateAutoDisbursement } from "./autoDisbursementService.js";

/**
 * Trigger BRE Eligibility Check for an Application
 *
 * @param {String} customerId - Customer ID
 * @param {String} applicationId - Application ID (optional, will find latest if not provided)
 * @returns {Object} { success, data, message }
 */
export const triggerBRECheck = async (customerId, applicationId = null, options = {}) => {
    try {
        console.log(`[BRE Service] Starting BRE check for customer: ${customerId}, application: ${applicationId || 'latest'}`);

        // Fetch customer
        const customer = await CustomerModel.findById(customerId);
        if (!customer) {
            console.error(`[BRE Service] Customer not found: ${customerId}`);
            return {
                success: false,
                message: "Customer not found"
            };
        }

        const {
            employmentType, fullName, dateOfBirth, monthlyIncome,
            gender, panCard, mobile, currentAddress, email,
        } = customer;

        // Find application
        let application;
        if (applicationId) {
            application = await ApplicationModel.findById(applicationId);
        } else {
            application = await ApplicationModel
                .findOne({ customerId, status: { $ne: "DISBURSED" } })
                .sort({ createdAt: -1 });
        }

        if (!application) {
            return {
                success: false,
                message: "Application not found"
            };
        }

        // Check if bank verification is done (skip for reapply applications as they use existing verified bank)
        const isReapply = application.applicationSource === "REAPPLY" || !!application.previousLoanId;
        console.log(`[BRE Service] Application ${application._id} - isReapply: ${isReapply}, bankAccountVerified: ${application?.verificationChecklist?.identityVerification?.bankAccountVerified}`);

        if (!isReapply && !application?.verificationChecklist?.identityVerification?.bankAccountVerified) {
            console.error(`[BRE Service] Bank verification required for non-reapply application ${application._id}`);
            return {
                success: false,
                message: "Bank account verification is required before BRE check"
            };
        }

        console.log(`[BRE Service] Bank verification check passed for application ${application._id}`);

        // Default values
        let breData = {};
        let decision = "Reject";
        let breStatus = "REJECTED";
        let customerReason = "Your application does not meet our eligibility criteria";
        let loanAmount = null;
        let isFreshBRECall = false;

        // Check if BRE was already pulled (reuse old data)
        if (
            application?.breHistory?.brePulled &&
            application?.externalApiResponse?.breResponse
        ) {
            console.log(`[BRE Service] Reusing existing BRE data for application ${application._id}`);
            breData = application.externalApiResponse.breResponse.response || {};
        } else {
            // Make fresh BRE call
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
                return {
                    success: false,
                    message: "Incomplete customer profile for BRE (missing DOB, PAN, or income)"
                };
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

            console.log(`[BRE Service] Making fresh BRE API call for application ${application._id}`);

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
                console.error(`[BRE Service] API call failed:`, err.message);

                // Save error to application
                application.breHistory = application.breHistory || {};
                application.breHistory.error = {
                    message: err?.message,
                    response: err?.response?.data || null,
                    at: new Date(),
                };
                await application.save();

                return {
                    success: false,
                    message: "BRE service unavailable. Please try again later",
                    error: err.message
                };
            }
        }


        // Parse BRE response
        const rules_output = breData?.output_data?.rules_output?.final_decision;
        decision = rules_output?.Decision || "Reject";
        loanAmount = rules_output?.LoanAmount || null;
        customerReason = rules_output?.Reason || customerReason;

        const cibilScore = breData?.output_data?.ecm?.equifax?.profile?.credit_score || 0;

        // Handle riskScore - convert "N/A" or non-numeric values to null
        let riskScore = breData?.output_data?.ecm?.equifax?.profile?.risk_score;
        if (!riskScore || riskScore === "N/A" || isNaN(Number(riskScore))) {
            riskScore = null;
        } else {
            riskScore = Number(riskScore);
        }

        // Determine status
        if (decision === "Approve" && loanAmount > 0) {
            breStatus = "APPROVED";
        } else if (decision === "Proceed to Bank") {
            breStatus = "PROCEED TO BANK";
        } else {
            breStatus = "REJECTED";
        }

        console.log(`[BRE Service] Decision: ${decision}, Status: ${breStatus}, Loan Amount: ${loanAmount}`);

        // Calculate loan details if approved
        let loanCalcData = null;
        if (breStatus === "APPROVED" && loanAmount) {
            const loanCalc = calculateLoanDetails({
                loanAmount,
                tenure: application.tenure || 30
            });

            if (!loanCalc.success) {
                return {
                    success: false,
                    message: "Loan calculation failed"
                };
            }

            let priority = "LOW";
            if (loanAmount > 50000) priority = "HIGH";
            else if (loanAmount > 30000) priority = "MEDIUM";

            loanCalcData = loanCalc.data;

            // Update application with approved loan details
            Object.assign(application, {
                priority,
                breApprovedLoanAmount: loanAmount,
                requestedLoanAmount: loanAmount,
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

        // Save BRE history (only for fresh calls)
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

            // Update customer CIBIL score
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
        }

        await application.save();

        // Update application with BRE results
        await ApplicationModel.findOneAndUpdate(
            { _id: application._id },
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
            { new: true }
        );

        // Auto-trigger disbursement after BRE approval (non-blocking)
        // Skip when called from autoDisbursementService to prevent recursion
        if (breStatus === "APPROVED" && !options.skipAutoDisbursement) {
            setImmediate(async () => {
                try {
                    const result = await initiateAutoDisbursement(application._id, "BRE_AUTO");
                    console.log(`[AUTO-DISBURSE] ${result.success ? "Success" : "Failed"}: ${result.message}`);
                } catch (err) {
                    console.error(`[AUTO-DISBURSE] Error for application ${application._id}:`, err.message);
                }
            });
        }

        // If rejected, set BRE cooldown on customer (60 days)
        if (decision === "Reject") {
            await ApplicationModel.findByIdAndUpdate(
                application._id,
                {
                    $set: {
                        "verificationChecklist.identityVerification.brePulled": true,
                        isSubmit: true,
                        status: breStatus,
                        isDeleted: false
                    }
                }
            );

            const breRejectPullAfter = new Date();
            breRejectPullAfter.setDate(breRejectPullAfter.getDate() + 60); // 60 days cooldown

            await CustomerModel.findByIdAndUpdate(
                customerId,
                {
                    $set: {
                        breRejectPullAfter,
                        breLastRejectDate: new Date(),
                    }
                }
            );

            console.log(`[BRE Service] Application rejected. Customer cooldown until: ${breRejectPullAfter}`);
        }

        return {
            success: true,
            data: {
                status: breStatus,
                decision,
                loanAmount,
                cibilScore,
                riskScore,
                customerReason,
                applicationId: application._id,
                applicationNumber: application.applicationNumber,
                breRequestId: breData?.request_id || null,
                isFreshBRECall,
                approvedLoanDetails: loanCalcData
            },
            message: breStatus === "APPROVED"
                ? "Application approved by BRE"
                : breStatus === "PROCEED TO BANK"
                    ? "Additional bank verification required"
                    : "Application rejected by BRE"
        };

    } catch (error) {
        console.error("[BRE Service] Error:", error);
        return {
            success: false,
            message: "Failed to process BRE check",
            error: error.message
        };
    }
};
