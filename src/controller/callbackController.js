import { CustomerModel } from "../model/customerModel.js";
import { ApplicationModel } from "../model/applicationModel.js";
import { PaymentModel } from "../model/paymentModel.js";
import { LoanModel } from "../model/loanModel.js";
import axios from 'axios'
import { getISTDateKey } from "../utils/istDateFormat.js";
import { finfactorToken } from "../utils/finfactorToken.js";
import { PayinModel } from "../model/payinModel.js";
import { PaymentLinkModel } from "../model/paymentLinkModel.js";
import {
    verifyWebhookSignature,
    handleWebhookEvent,
    isWebhookProcessed,
    markWebhookProcessed,
    handleSubscriptionCharged
} from "../services/razorpay/WebhookService.js";
import { updatePaymentLinkAfterPayment } from "../services/razorpayPaymentLinkService.js";
import { getRazorpayCredentials } from "../config/secrets.js";

// Cache webhook secret from Secrets Manager (loaded once at first use)
let _cachedWebhookSecret = null;
let _webhookSecretLoadPromise = null;

async function getWebhookSecret() {
    if (_cachedWebhookSecret) return _cachedWebhookSecret;
    if (_webhookSecretLoadPromise) return _webhookSecretLoadPromise;

    _webhookSecretLoadPromise = (async () => {
        try {
            const creds = await getRazorpayCredentials();
            _cachedWebhookSecret = creds.webhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET || '';
            if (_cachedWebhookSecret) {
                console.log('[RazorpayCallback] Webhook secret loaded successfully');
            } else {
                console.error('[RazorpayCallback] ⚠️ No webhook secret found in Secrets Manager or env vars');
            }
            return _cachedWebhookSecret;
        } catch (err) {
            console.error('[RazorpayCallback] Failed to load webhook secret from Secrets Manager:', err.message);
            _cachedWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
            return _cachedWebhookSecret;
        }
    })();

    return _webhookSecretLoadPromise;
}

/**
 * Verify Razorpay webhook signature from request
 * Uses raw body captured by middleware for accurate signature verification
 * In production, webhook secret is fetched from AWS Secrets Manager
 */
const verifyRazorpaySignature = async (req) => {
    const signature = req.headers["x-razorpay-signature"];

    const webhookSecret = await getWebhookSecret();

    if (!webhookSecret) {
        console.error("[RazorpayCallback] RAZORPAY_WEBHOOK_SECRET not configured - REJECTING webhook (security enforced)");
        return false;
    }

    if (!signature) {
        console.error("[RazorpayCallback] Missing x-razorpay-signature header");
        return false;
    }

    if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
        console.error("[RazorpayCallback] CRITICAL: RAZORPAY_WEBHOOK_SECRET not configured - REJECTING webhook");
        return false;  // NEVER skip verification
    }

    if (!req.rawBody) {
        console.warn("[RazorpayCallback] Using re-stringified body for verification - raw body not captured");
    }

    return verifyWebhookSignature(body, signature, webhookSecret);
};


export const eSignCallback = async (req, res) => {
    try {
        const callbackData = req.body;

        // TODO: Remove hardcoded CUSTOMER_ID fallback
        // const customerId = process.env.CUSTOMER_ID;
        // console.warn("[eSignCallback] Using hardcoded CUSTOMER_ID from env - should resolve customer from callback data");

        console.log("eSign callback data:", callbackData);

        if (!callbackData) {
            return res.status(400).json({
                success: false,
                message: "Callback data is required"
            });
        }

        const allowedIPs = process.env.ESIGN_ALLOWED_IPS
            ? process.env.ESIGN_ALLOWED_IPS.split(",")
            : [];

        if (allowedIPs.length > 0) {
            const requestIP = req.ip || req.connection?.remoteAddress;
            const forwardedFor = req.headers["x-forwarded-for"]
                ?.split(",")[0]
                ?.trim();
            const clientIP = forwardedFor || requestIP;

            if (!allowedIPs.includes(clientIP)) {
                console.error(
                    `[eSignCallback] Rejected callback from unauthorized IP: ${clientIP}`,
                );
                return res
                    .status(403)
                    .json({ success: false, message: "Unauthorized source" });
            }
        };

        /* ---------------- Resolve Loan ---------------- */
        const applicationNumber =
            callbackData?.applicationNumber ||
            callbackData?.referenceId ||
            null;

        if (!applicationNumber) {
            console.error("[eSignCallback] Missing applicationNumber/referenceId");
            return res.status(400).json({
                success: false,
                message: "Unable to resolve loan from eSign callback"
            });
        }

        const loan = await LoanModel
            .findOne({ applicationNumber })
            .populate("customerId");

        if (!loan || !loan.customerId) {
            console.error("[eSignCallback] Loan or customer not found");
            return res.status(404).json({
                success: false,
                message: "Loan or customer not found for eSign callback"
            });
        }

        const customerId = loan.customerId._id;

        const dateTimeKey = getISTDateKey();

        await CustomerModel.findByIdAndUpdate(
            customerId,
            {
                $set: {
                    [`eSignCallback.${dateTimeKey}`]: callbackData,
                }
            },
            { new: true }
        );

        return res.status(200).json({
            success: true,
            message: "eSign callback data saved successfully"
        });

    } catch (error) {
        console.error("eSign callback error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};


//payin (handles all payin services including payment links)
export const razorpayCallback = async (req, res) => {
    try {
        const callbackRes = req.body;

        if (!callbackRes || Object.keys(callbackRes).length === 0) {
            return res.status(400).json({
                success: false,
                message: "Callback data is required"
            });
        }

        // Verify webhook signature (CRITICAL SECURITY)
        if (!(await verifyRazorpaySignature(req))) {
            console.error("[RazorpayCallback] Invalid signature - rejecting webhook");
            return res.status(401).json({
                success: false,
                message: "Invalid webhook signature"
            });
        }

        const eventType = callbackRes?.event;
        console.log("[RazorpayCallback] Event received (verified):", eventType);

        // Idempotency check - prevent duplicate processing
        // For payment_link events, use payment_link entity ID + event type as key
        // to avoid collision with payment.captured events that share the same payment ID
        let eventId;
        if (eventType?.startsWith("payment_link.")) {
            const plinkId = callbackRes?.payload?.payment_link?.entity?.id;
            eventId = plinkId ? `${eventType}_${plinkId}` : null;
        } else {
            eventId = callbackRes?.payload?.payment?.entity?.id ||
                callbackRes?.payload?.subscription?.entity?.id ||
                null;
        }

        if (!eventId) {
            console.warn("[RazorpayCallback] Missing payment/subscription ID for idempotency - skipping processing");
            return res.status(200).json({
                success: true,
                message: "Webhook received but missing entity ID - cannot process"
            });
        }

        if (await isWebhookProcessed(eventId)) {
            console.log(`[RazorpayCallback] Duplicate webhook ignored: ${eventId}`);
            return res.status(200).json({
                success: true,
                message: "Duplicate webhook - already processed"
            });
        }
        await markWebhookProcessed(eventId, eventType, callbackRes);

        // Check if this is a payment_link event
        if (eventType?.startsWith("payment_link.")) {
            return await handlePaymentLinkEvent(callbackRes, res);
        }

        // Check if this is a subscription/e-mandate event
        if (eventType?.startsWith("subscription.")) {
            return await handleSubscriptionEvent(callbackRes, res);
        }

        // Regular payment callback handling
        // TODO: Remove hardcoded CUSTOMER_ID fallback
        // const customerId = process.env.CUSTOMER_ID;
        // console.warn("[RazorpayCallback] Using hardcoded CUSTOMER_ID from env - should resolve customer from payin record");
        // const dateTimeKey = `payin_${getISTDateKey()}`;

        // const updatedCustomer = await CustomerModel.findByIdAndUpdate(
        //     customerId,
        //     {
        //         $set: {
        //             [`razorpayCallbackData.${dateTimeKey}`]: callbackRes,
        //             razorpayCallbackReceivedAt: new Date()
        //         }
        //     },
        //     { new: true }
        // );


        // if (!updatedCustomer) {
        //     return res.status(404).json({
        //         success: false,
        //         message: "Customer not found"
        //     });
        // }

        const callbackData = callbackRes?.payload?.payment?.entity;
        const orderId = callbackData?.order_id;
        const paymentId = callbackData?.id;
        const paymentStatus = callbackData?.status;



        let newStatus = "PENDING";
        if (paymentStatus === "created") {
            newStatus = "PENDING";
        } else if (paymentStatus === "failed") {
            newStatus = "FAILED";
        } else if (paymentStatus === "captured") {
            newStatus = "SUCCESS";
        } else {
            newStatus = "PROCESSING";
        }


        const payinData = await PayinModel.findOneAndUpdate(
            { orderId },
            {
                $set: {
                    status: newStatus,
                    transactionId: paymentId,
                    utrNumber: callbackData?.acquirer_data?.utr || null,
                    [`paymentRes.verify_${getISTDateKey()}`]: callbackRes
                }
            },
            { new: true }
        );

        let loanId = payinData?.loanId;
        const paymentAmount = payinData?.amount;

        // Fallback: if loanId is missing on the Payin record (created before loan existed),
        // look up the loan via applicationId and backfill the Payin record
        if (!loanId && payinData?.applicationId) {
            const application = await ApplicationModel.findById(payinData.applicationId);
            if (application?.loanId) {
                loanId = application.loanId;
                // Backfill the Payin record so future callbacks don't need this lookup
                await PayinModel.findByIdAndUpdate(payinData._id, { $set: { loanId } });
                console.log(`[RazorpayCallback] Backfilled loanId ${loanId} on Payin ${payinData._id} from application ${application.applicationNumber}`);
            }
        }

        if (newStatus === "FAILED") {
            const loan = loanId ? await LoanModel.findById(loanId).populate("customerId") : null;
            if (loan) {
                loan.paymentBehavior.bounceCount += 1;
                await loan.save();
            } else {
                console.warn(`[RazorpayCallback] payment.failed — loan not found for loanId: ${loanId}, orderId: ${orderId}`);
            }
        }

        if (newStatus === "SUCCESS") {

            const loan = loanId ? await LoanModel.findById(loanId).populate("customerId") : null;
            if (!loan) {
                console.warn(`[RazorpayCallback] payment.captured — loan not found for loanId: ${loanId}, orderId: ${orderId}`);
                return res.status(200).json({ success: true, message: "Payment recorded but loan not found" });
            }
            const customer = loan.customerId;
            const schedule = loan.schedule[0];

            // ---------- DEDUCTION LOGIC ----------
            let remaining = paymentAmount;

            // 1. Deduct Late Charges
            let lateDeduct = Math.min(remaining, loan.lateChargesOutstanding);
            loan.lateChargesOutstanding = Math.max(loan.lateChargesOutstanding - lateDeduct, 0);
            remaining -= lateDeduct;

            // 2. Deduct Interest Outstanding
            let interestDeduct = 0;
            if (remaining > 0) {
                interestDeduct = Math.min(remaining, loan.interestOutstanding);
                loan.interestOutstanding -= interestDeduct;
                remaining -= interestDeduct;
            }

            // 3. Deduct Principal Outstanding
            let principalDeduct = 0;
            if (remaining > 0) {
                principalDeduct = Math.min(remaining, loan.principalOutstanding);
                loan.principalOutstanding -= principalDeduct;
                remaining -= principalDeduct;
            }

            // Update schedule paid amount
            schedule.paidAmount += paymentAmount;

            // Recalculate balance
            schedule.balance =
                loan.lateChargesOutstanding +
                loan.interestOutstanding +
                loan.principalOutstanding;

            loan.totalOutstanding = schedule.balance;

            // Update status
            if (schedule.balance === 0) {
                schedule.status = "PAID";
                loan.status = "CLOSED";
                loan.closureDate = new Date();
                loan.principalOutstanding = 0;
                loan.interestOutstanding = 0;
                loan.lateChargesOutstanding = 0;
                loan.totalOutstanding = 0;
                // Note: Don't set nextDueDate to null - it's required in schema
                loan.paymentBehavior.totalEMIsPaid += 1;
                if (loan.paymentHistory.length == 1) loan.paymentBehavior.onTimePayments = 1;
                if (loan.paymentHistory.length > 1) loan.paymentBehavior.partialPaymentCount += 1;
                // Also update application status to CLOSED
                if (loan.applicationId) {
                    await ApplicationModel.findByIdAndUpdate(loan.applicationId, {
                        $set: {
                            status: "CLOSED",
                            closedAt: new Date(),
                            closureReason: "LOAN_FULLY_PAID"
                        }
                    });
                    console.log(`[RazorpayCallback] Application ${loan.applicationId} marked as CLOSED`);
                }

            } else {
                schedule.status = "PARTIALLY_PAID";
                loan.paymentBehavior.partialPaymentCount += 1;
            }

            await loan.save();
            customer.points -= paymentAmount;
            await customer.save();

            // Create Payment record for collections tracking
            try {
                await PaymentModel.create({
                    customerId: customer?._id,
                    loanId: loan._id,
                    amount: paymentAmount,
                    status: "SUCCESS",
                    paymentType: "EMI",
                    paymentMode: callbackData?.method?.toUpperCase() || "ONLINE",
                    source: "RAZORPAY",
                    transactionId: paymentId,
                    razorpayPaymentId: paymentId,
                    orderId: orderId,
                    paymentDate: new Date(),
                    isDeleted: false,
                    remarks: `Payment via Razorpay (Order: ${orderId})`
                });
                console.log(`[RazorpayCallback] Payment record created for loan ${loan.loanNumber}`);
            } catch (payErr) {
                console.error(`[RazorpayCallback] Failed to create payment record:`, payErr.message);
            }
        }


        return res.status(200).json({
            success: true,
            message: "Razorpay callback data saved successfully"
        });

    } catch (error) {
        console.error("Razorpay callback error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Handle Subscription/E-NACH webhook events
 * Called from razorpayCallback when event starts with "subscription."
 *
 * Events handled:
 * - subscription.authenticated: Customer authorized the mandate
 * - subscription.activated: Subscription is now active
 * - subscription.charged: Payment was charged via mandate
 * - subscription.pending: Subscription is pending
 * - subscription.halted: Subscription was halted
 * - subscription.cancelled: Subscription was cancelled
 * - subscription.paused: Subscription was paused
 * - subscription.resumed: Subscription was resumed
 * - subscription.completed: Subscription completed all cycles
 */
const handleSubscriptionEvent = async (callbackData, res) => {
    try {
        const eventType = callbackData?.event;
        const subscriptionEntity = callbackData?.payload?.subscription?.entity;
        const paymentEntity = callbackData?.payload?.payment?.entity;

        console.log("[SubscriptionHandler] Processing event:", eventType);

        if (!subscriptionEntity) {
            console.error("[SubscriptionHandler] Missing subscription entity");
            return res.status(400).json({
                success: false,
                message: "Invalid callback payload structure"
            });
        }

        const subscriptionId = subscriptionEntity.id;
        const subscriptionStatus = subscriptionEntity.status;
        const customerId = subscriptionEntity.customer_id;

        console.log("[SubscriptionHandler] Details:", {
            eventType,
            subscriptionId,
            subscriptionStatus,
            customerId
        });

        // Find application by subscription ID
        const application = await ApplicationModel.findOne({
            razorpaySubscriptionId: subscriptionId
        });

        if (!application) {
            console.warn(`[SubscriptionHandler] No application found for subscription: ${subscriptionId}`);
            // Still return 200 to acknowledge webhook
            return res.status(200).json({
                success: true,
                message: "Webhook received, no matching application"
            });
        }

        const previousStatus = application.autopayStatus;
        console.log(`[SubscriptionHandler] Updating application ${application.applicationNumber}: ${previousStatus} -> ${subscriptionStatus}`);

        // Update application with new status
        const updateData = {
            autopayStatus: subscriptionStatus,
        };

        // If status changed to authenticated or active, record the date
        if ((subscriptionStatus === "authenticated" || subscriptionStatus === "active") &&
            previousStatus !== "authenticated" && previousStatus !== "active") {
            updateData.autopayAuthenticatedDate = new Date();
        }

        await ApplicationModel.findByIdAndUpdate(application._id, {
            $set: updateData,
            $push: {
                autopayNotificationsSent: {
                    channel: "WEBHOOK",
                    sentAt: new Date(),
                    status: `${eventType}: ${subscriptionStatus}`
                }
            }
        });

        // Handle specific events
        switch (eventType) {
            case "subscription.authenticated":
                console.log(`[SubscriptionHandler] ✅ E-NACH authenticated for application ${application.applicationNumber}`);
                // TODO: Optionally send notification to operations team that mandate is ready
                break;

            case "subscription.activated":
                console.log(`[SubscriptionHandler] ✅ E-NACH activated for application ${application.applicationNumber}`);
                break;

            case "subscription.charged":
                console.log(`[SubscriptionHandler] 💰 Payment charged via E-NACH for application ${application.applicationNumber}`);
                // Process the autopay payment using the dedicated handler
                if (paymentEntity) {
                    try {
                        const chargedResult = await handleSubscriptionCharged(callbackData);
                        console.log(`[SubscriptionHandler] Charged result:`, chargedResult);

                        if (chargedResult.success) {
                            return res.status(200).json({
                                success: true,
                                message: "Autopay payment processed successfully",
                                data: {
                                    loanNumber: chargedResult.loanNumber,
                                    paymentAmount: chargedResult.paymentAmount,
                                    totalOutstanding: chargedResult.totalOutstanding,
                                    status: chargedResult.status
                                }
                            });
                        }
                    } catch (chargeError) {
                        console.error(`[SubscriptionHandler] Charge processing error:`, chargeError.message);
                    }
                }
                break;

            case "subscription.halted":
            case "subscription.cancelled":
                console.log(`[SubscriptionHandler] ❌ E-NACH ${subscriptionStatus} for application ${application.applicationNumber}`);

                // Flag application as mandate cancelled
                await ApplicationModel.findByIdAndUpdate(application._id, {
                    $set: {
                        emandateCancelled: true,
                        emandateCancelledAt: new Date(),
                        autopayStatus: subscriptionStatus,
                        emandateCancelledReason: eventType === "subscription.halted" ? "HALTED" : "CANCELLED_BY_CUSTOMER"
                    }
                });

                // If loan exists and is active, flag for manual collection + generate payment link + notify
                if (application.loanId) {
                    const LoanModel = (await import("../model/loanModel.js")).LoanModel;
                    const loan = await LoanModel.findById(application.loanId);

                    if (loan && ["ACTIVE", "OVERDUE", "NPA"].includes(loan.status)) {
                        await LoanModel.findByIdAndUpdate(application.loanId, {
                            $set: {
                                emandateCancelled: true,
                                emandateCancelledAt: new Date(),
                                collectionMode: "MANUAL",
                                collectionPriority: "HIGH",
                            }
                        });
                        console.log(`[SubscriptionHandler] ⚠️ Loan ${loan.loanNumber} switched to MANUAL collection`);

                        // Generate fresh payment link
                        let paymentUrl = null;
                        try {
                            const { createPaymentLink } = await import("../services/razorpayPaymentLinkService.js");
                            const linkResult = await createPaymentLink(application.loanId.toString());
                            if (linkResult.success && linkResult.paymentLink) {
                                paymentUrl = linkResult.paymentLink.shortUrl || linkResult.paymentLink.paymentLinkUrl || linkResult.paymentLink.razorpayShortUrl;
                                console.log(`[SubscriptionHandler] Payment link created: ${paymentUrl}`);
                            }
                        } catch (linkErr) {
                            console.error(`[SubscriptionHandler] Payment link creation failed:`, linkErr.message);
                        }

                        // Fetch customer for notifications
                        const customer = await (await import("../model/customerModel.js")).CustomerModel.findById(application.customerId);
                        if (customer) {
                            const formattedAmount = `₹${(loan.totalOutstanding || loan.totalRepayment || 0).toLocaleString("en-IN")}`;
                            const payLinkText = paymentUrl ? `\n\n👉 Pay now: ${paymentUrl}` : "";

                            // Send WhatsApp to customer
                            try {
                                const { sendMetaText } = await import("../utils/sendWhatsApp.js");
                                const whatsappMsg = `Dear ${customer.fullName},

Your auto-payment for loan repayment of ${formattedAmount} could not be processed.

Please make the payment manually to avoid late charges.${payLinkText}

- Team Quikkred`;
                                await sendMetaText(customer.mobile, whatsappMsg);
                                console.log(`[SubscriptionHandler] WhatsApp sent to customer ${customer.mobile}`);
                            } catch (waErr) {
                                console.error(`[SubscriptionHandler] Customer WhatsApp failed:`, waErr.message);
                            }

                            // Send SMS to customer
                            try {
                                const { sendSMS } = await import("../services/telephonyService.js");
                                const smsText = `Quikkred: Your auto-payment of ${formattedAmount} failed. Please pay manually.${paymentUrl ? ` Pay: ${paymentUrl}` : ""}`;
                                await sendSMS(customer.mobile, smsText);
                                console.log(`[SubscriptionHandler] SMS sent to customer ${customer.mobile}`);
                            } catch (smsErr) {
                                console.error(`[SubscriptionHandler] Customer SMS failed:`, smsErr.message);
                            }

                            // Send email to customer
                            try {
                                if (customer.email) {
                                    const { sendEmail } = await import("../services/nodemailer.js");
                                    await sendEmail({
                                        to: customer.email,
                                        subject: `Quikkred - Auto-Payment Failed for Loan ${loan.loanNumber}`,
                                        html: `<p>Dear ${customer.fullName},</p>
<p>Your auto-payment for loan repayment of <strong>${formattedAmount}</strong> could not be processed.</p>
<p>Please make the payment manually to avoid late charges.</p>
${paymentUrl ? `<p><a href="${paymentUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:5px;text-decoration:none;">Pay Now</a></p>` : ""}
<p>If you've already paid, please ignore this email.</p>
<p>- Team Quikkred</p>`,
                                    });
                                    console.log(`[SubscriptionHandler] Email sent to ${customer.email}`);
                                }
                            } catch (emailErr) {
                                console.error(`[SubscriptionHandler] Customer email failed:`, emailErr.message);
                            }
                        }

                        // Send WhatsApp alert to operations team
                        const opsPhone = process.env.OPS_TEAM_PHONE || process.env.ADMIN_PHONE;
                        if (opsPhone) {
                            try {
                                const { sendMetaText: sendOpsText } = await import("../utils/sendWhatsApp.js");
                                const opsMsg = `🚨 E-MANDATE ${subscriptionStatus.toUpperCase()}

Application: ${application.applicationNumber}
Loan: ${loan.loanNumber}
Outstanding: ₹${(loan.totalOutstanding || 0).toLocaleString("en-IN")}
DPD: ${loan.dpd || 0}
Customer: ${customer?.fullName || "N/A"} (${customer?.mobile || "N/A"})

${paymentUrl ? `Payment link sent: ${paymentUrl}` : "Payment link creation failed"}
Loan switched to MANUAL collection with HIGH priority.`;
                                await sendOpsText(opsPhone, opsMsg);
                                console.log(`[SubscriptionHandler] Ops alert sent to ${opsPhone}`);
                            } catch (opsErr) {
                                console.error(`[SubscriptionHandler] Ops WhatsApp failed:`, opsErr.message);
                            }
                        }
                    } else {
                        // Loan doesn't exist or is already closed
                        await LoanModel?.findByIdAndUpdate(application.loanId, {
                            $set: {
                                emandateCancelled: true,
                                emandateCancelledAt: new Date(),
                                collectionMode: "MANUAL",
                            }
                        });
                    }
                }

                console.log(`[SubscriptionHandler] 🚨 ALERT: E-Mandate ${subscriptionStatus} for ${application.applicationNumber} - all notifications sent`);
                break;

            case "subscription.pending":
                console.log(`[SubscriptionHandler] ⏳ E-NACH pending for application ${application.applicationNumber}`);
                break;

            default:
                console.log(`[SubscriptionHandler] Event ${eventType} processed for application ${application.applicationNumber}`);
        }

        return res.status(200).json({
            success: true,
            message: `Subscription event ${eventType} processed`,
            applicationNumber: application.applicationNumber,
            newStatus: subscriptionStatus
        });

    } catch (error) {
        console.error("[SubscriptionHandler] Error:", error);
        // Return 200 to prevent webhook retry loops, but log the error
        return res.status(200).json({
            success: false,
            message: "Error processing subscription webhook",
            error: error.message
        });
    }
};

/**
 * Handle Payment Link webhook events
 * Called from razorpayCallback when event starts with "payment_link."
 */
const handlePaymentLinkEvent = async (callbackData, res) => {
    try {
        const eventType = callbackData?.event;
        const paymentLinkEntity = callbackData?.payload?.payment_link?.entity;
        const paymentEntity = callbackData?.payload?.payment?.entity;

        console.log("[PaymentLinkHandler] Processing event:", eventType);

        if (!paymentLinkEntity) {
            console.error("[PaymentLinkHandler] Missing payment_link entity");
            return res.status(400).json({
                success: false,
                message: "Invalid callback payload structure"
            });
        }

        const razorpayLinkId = paymentLinkEntity.id;
        const linkStatus = paymentLinkEntity.status;
        const amountPaid = (paymentLinkEntity.amount_paid || 0) / 100; // Convert from paise

        // Extract loan info from notes or reference_id
        const referenceId = paymentLinkEntity.reference_id;
        const notes = paymentLinkEntity.notes || {};
        const loanNumber = notes.loan_number || (referenceId?.startsWith("loan_") ? referenceId.replace("loan_", "") : null);

        console.log("[PaymentLinkHandler] Details:", {
            eventType,
            razorpayLinkId,
            linkStatus,
            amountPaid,
            loanNumber
        });

        // Find payment link in our database
        let paymentLink = await PaymentLinkModel.findOne({ razorpayLinkId });

        if (!paymentLink && loanNumber) {
            // Try to find by loan number
            const loan = await LoanModel.findOne({ loanNumber });
            if (loan?.paymentLink?.paymentLinkId) {
                paymentLink = await PaymentLinkModel.findById(loan.paymentLink.paymentLinkId);
            }
        }

        // Handle different events
        switch (eventType) {
            case "payment_link.paid":
            case "payment_link.partially_paid": {
                if (paymentEntity) {
                    const paymentData = {
                        paymentId: paymentEntity.id,
                        amount: paymentEntity.amount,
                        method: paymentEntity.method,
                        status: paymentEntity.status
                    };

                    // Update payment link with payment data
                    const updateResult = await updatePaymentLinkAfterPayment(razorpayLinkId, paymentData);

                    // Use paymentLink from updateResult if local paymentLink is null
                    const effectivePaymentLink = paymentLink || updateResult.paymentLink;

                    if (updateResult.success && effectivePaymentLink) {
                        // Process payment for the loan (update outstanding, etc.)
                        const loan = await LoanModel.findById(effectivePaymentLink.loanId).populate("customerId");

                        if (loan && paymentEntity.status === "captured") {
                            const paymentAmount = paymentEntity.amount / 100;
                            const customer = loan.customerId;
                            const schedule = loan.schedule?.[0];

                            // Deduction logic (same as regular payment)
                            let remaining = paymentAmount;

                            // 1. Deduct Late Charges
                            let lateDeduct = Math.min(remaining, loan.lateChargesOutstanding || 0);
                            loan.lateChargesOutstanding = Math.max((loan.lateChargesOutstanding || 0) - lateDeduct, 0);
                            remaining -= lateDeduct;

                            // 2. Deduct Interest Outstanding
                            let interestDeduct = 0;
                            if (remaining > 0) {
                                interestDeduct = Math.min(remaining, loan.interestOutstanding || 0);
                                loan.interestOutstanding -= interestDeduct;
                                remaining -= interestDeduct;
                            }

                            // 3. Deduct Principal Outstanding
                            let principalDeduct = 0;
                            if (remaining > 0) {
                                principalDeduct = Math.min(remaining, loan.principalOutstanding || 0);
                                loan.principalOutstanding -= principalDeduct;
                                remaining -= principalDeduct;
                            }

                            // Update schedule
                            if (schedule) {
                                schedule.paidAmount = (schedule.paidAmount || 0) + paymentAmount;
                                schedule.balance = loan.lateChargesOutstanding + loan.interestOutstanding + loan.principalOutstanding;

                                if (schedule.balance === 0) {
                                    schedule.status = "PAID";
                                    schedule.paidDate = new Date();
                                } else if (schedule.paidAmount > 0) {
                                    schedule.status = "PARTIALLY_PAID";
                                }
                            }

                            // Update loan totals
                            loan.totalOutstanding = loan.lateChargesOutstanding + loan.interestOutstanding + loan.principalOutstanding;

                            // Check if loan is fully paid
                            if (loan.totalOutstanding === 0) {
                                loan.status = "CLOSED";
                                loan.closureDate = new Date();
                                // Note: Don't set nextDueDate to null - it's required in schema
                                loan.paymentBehavior.totalEMIsPaid = (loan.paymentBehavior.totalEMIsPaid || 0) + 1;
                                loan.paymentBehavior.onTimePayments = (loan.paymentBehavior.onTimePayments || 0) + 1;

                                // Also update application status to CLOSED
                                if (loan.applicationId) {
                                    await ApplicationModel.findByIdAndUpdate(loan.applicationId, {
                                        $set: {
                                            status: "CLOSED",
                                            closedAt: new Date(),
                                            closureReason: "LOAN_FULLY_PAID"
                                        }
                                    });
                                    console.log(`[PaymentLinkCallback] Application ${loan.applicationId} marked as CLOSED`);
                                }
                            } else {
                                loan.paymentBehavior.partialPaymentCount = (loan.paymentBehavior.partialPaymentCount || 0) + 1;
                            }

                            await loan.save();

                            // Create Payment record for collections tracking
                            try {
                                await PaymentModel.create({
                                    customerId: customer?._id,
                                    loanId: loan._id,
                                    applicationId: loan.applicationId,
                                    amount: paymentAmount,
                                    status: "SUCCESS",
                                    paymentType: "EMI",
                                    paymentMode: paymentEntity.method === "upi" ? "UPI" : "ONLINE",
                                    source: "RAZORPAY_PAYMENT_LINK",
                                    transactionId: paymentEntity.id,
                                    razorpayPaymentId: paymentEntity.id,
                                    paymentDate: new Date(),
                                    isDeleted: false,
                                    allocation: {
                                        lateCharges: lateDeduct,
                                        interest: interestDeduct,
                                        principal: principalDeduct,
                                        bounceCharges: 0,
                                        otherCharges: 0
                                    },
                                    remarks: `Payment via Razorpay Payment Link ${razorpayLinkId}`
                                });
                                console.log(`[PaymentLinkHandler] Payment record created for loan ${loan.loanNumber}`);
                            } catch (payErr) {
                                console.error(`[PaymentLinkHandler] Failed to create payment record:`, payErr.message);
                            }

                            // Update customer points
                            if (customer) {
                                customer.points = (customer.points || 0) - paymentAmount;
                                await customer.save();
                            }

                            console.log(`[PaymentLinkHandler] Loan ${loan.loanNumber} updated: Outstanding = ${loan.totalOutstanding}`);
                        }
                    }
                }
                break;
            }

            case "payment_link.expired": {
                if (paymentLink) {
                    await PaymentLinkModel.findByIdAndUpdate(paymentLink._id, {
                        $set: { status: "EXPIRED" },
                        $push: {
                            razorpayWebhooks: {
                                event: eventType,
                                receivedAt: new Date(),
                                payload: callbackData
                            }
                        }
                    });

                    // Update loan payment link status
                    await LoanModel.findByIdAndUpdate(paymentLink.loanId, {
                        $set: { "paymentLink.status": "EXPIRED" }
                    });
                }
                break;
            }

            case "payment_link.cancelled": {
                if (paymentLink) {
                    await PaymentLinkModel.findByIdAndUpdate(paymentLink._id, {
                        $set: { status: "CANCELLED" },
                        $push: {
                            razorpayWebhooks: {
                                event: eventType,
                                receivedAt: new Date(),
                                payload: callbackData
                            }
                        }
                    });

                    await LoanModel.findByIdAndUpdate(paymentLink.loanId, {
                        $set: { "paymentLink.status": "CANCELLED" }
                    });
                }
                break;
            }

            default:
                console.log(`[PaymentLinkHandler] Unhandled event: ${eventType}`);
        }

        return res.status(200).json({
            success: true,
            message: "Payment link callback processed",
            data: {
                event: eventType,
                razorpayLinkId,
                status: linkStatus,
                amountPaid
            }
        });

    } catch (error) {
        console.error("[PaymentLinkHandler] Error:", error);
        // Always return 200 to Razorpay to prevent retries
        return res.status(200).json({
            success: false,
            message: "Callback received but processing failed",
            error: error.message
        });
    }
};


//payout
export const razorpayPayoutCallback = async (req, res) => {
    try {
        const callbackData = req.body;

        if (!callbackData || typeof callbackData !== "object") {
            return res.status(400).json({
                success: false,
                message: "Invalid or empty callback payload"
            });
        }

        // Verify webhook signature (CRITICAL SECURITY)
        if (!(await verifyRazorpaySignature(req))) {
            console.error("[RazorpayPayoutCallback] Invalid signature - rejecting webhook");
            return res.status(401).json({
                success: false,
                message: "Invalid webhook signature"
            });
        }

        // Idempotency check
        const payoutId = callbackData?.payload?.payout?.entity?.id;
        if (payoutId && await isWebhookProcessed(payoutId)) {
            console.log(`[RazorpayPayoutCallback] Duplicate webhook ignored: ${payoutId}`);
            return res.status(200).json({
                success: true,
                message: "Duplicate webhook - already processed"
            });
        }
        if (payoutId) await markWebhookProcessed(payoutId, callbackData?.event, callbackData);

        console.log("[RazorpayPayoutCallback] Verified payout callback:", JSON.stringify(callbackData, null, 2));

        // Extract payout entity from callback
        const payoutEntity = callbackData?.payload?.payout?.entity;
        const eventType = callbackData?.event;

        if (!payoutEntity) {
            console.error("Payout callback: Missing payout entity in payload");
            return res.status(400).json({
                success: false,
                message: "Invalid callback payload structure"
            });
        }

        // Extract reference_id which contains application number (format: loan_APP123456)
        const referenceId = payoutEntity?.reference_id;
        // payoutId already declared above for idempotency check
        const payoutStatus = payoutEntity?.status;
        const utrNumber = payoutEntity?.utr || null;

        console.log("Payout callback details:", {
            eventType,
            payoutId,
            payoutStatus,
            referenceId,
            utrNumber
        });

        if (!referenceId) {
            console.error("Payout callback: Missing reference_id");
            return res.status(400).json({
                success: false,
                message: "Missing reference_id in payout callback"
            });
        }

        // Parse application number from reference_id (format: loan_APP123456)
        let applicationNumber = null;
        if (referenceId.startsWith("loan_")) {
            applicationNumber = referenceId.replace("loan_", "");
        } else {
            applicationNumber = referenceId;
        }

        // Find application by applicationNumber
        const application = await ApplicationModel.findOne({
            applicationNumber,
            isDeleted: { $ne: true }
        });

        if (!application) {
            console.error(`Payout callback: Application not found for ${applicationNumber}`);
            return res.status(200).json({
                success: false,
                message: `Application not found: ${applicationNumber}`
            });
        }

        // Save callback data to application (AUDIT ONLY - don't change disbursementStatus)
        // The disbursementStatusCheck cron job handles status updates and loan creation
        // to avoid race conditions where callback updates status before loan is created
        const dateTimeKey = `payout_${getISTDateKey()}`;

        // Map Razorpay status for logging purposes only
        let razorpayStatus = "PENDING";
        switch (payoutStatus?.toLowerCase()) {
            case "processed":
                razorpayStatus = "SUCCESS";
                break;
            case "failed":
            case "rejected":
            case "cancelled":
                razorpayStatus = "FAILED";
                break;
            case "reversed":
                razorpayStatus = "REVERSED";
                break;
            case "queued":
            case "pending":
            case "processing":
                razorpayStatus = "PENDING";
                break;
            default:
                razorpayStatus = "PENDING";
        }

        // IMPORTANT: Only save callback data for audit trail
        // Do NOT update disbursementStatus here - let cron job handle it
        // This prevents race condition where loan is never created
        const updateData = {
            [`razorpayCallbackData.${dateTimeKey}`]: callbackData,
            razorpayCallbackReceivedAt: new Date(),
            razorpayCallbackStatus: razorpayStatus // Store for reference only
        };

        // Only store UTR from callback if available (for faster access later)
        if (utrNumber && razorpayStatus === "SUCCESS") {
            updateData.razorpayCallbackUTR = utrNumber.trim().toUpperCase();
        }

        await ApplicationModel.findByIdAndUpdate(
            application._id,
            { $set: updateData },
            { new: true }
        );

        // Update payment record with callback data (don't change status - let cron handle)
        if (payoutId) {
            await PaymentModel.findOneAndUpdate(
                { transactionId: payoutId },
                {
                    $set: {
                        [`paymentRes.callback_${dateTimeKey}`]: callbackData,
                        razorpayCallbackReceivedAt: new Date()
                    }
                }
            );
        }

        // Also update customer record for audit trail
        if (application.customerId) {
            await CustomerModel.findByIdAndUpdate(
                application.customerId,
                {
                    $set: {
                        [`razorpayCallbackData.${dateTimeKey}`]: callbackData,
                        razorpayCallbackReceivedAt: new Date()
                    }
                }
            );
        }

        console.log(`Payout callback saved (audit): Application ${applicationNumber}, Razorpay Status: ${razorpayStatus}, Payout ID: ${payoutId}`);

        // Process webhook immediately using the webhook service
        // This handles loan creation, notifications, etc.
        let webhookResult = { success: false };
        try {
            if (eventType) {
                webhookResult = await handleWebhookEvent(eventType, callbackData);
                console.log(`[RazorpayCallback] Webhook processed: ${eventType}`, webhookResult);
            }
        } catch (webhookError) {
            console.error("[RazorpayCallback] Webhook processing error:", webhookError.message);
            // Don't fail the callback response - cron will handle it
        }

        return res.status(200).json({
            success: true,
            message: "Payout callback received and processed",
            data: {
                applicationNumber,
                razorpayStatus,
                payoutId,
                utrNumber,
                webhookProcessed: webhookResult.success,
                loanNumber: webhookResult.loanNumber || null
            }
        });

    } catch (error) {
        console.error("Razorpay payout callback error:", error);
        // Always return 200 to Razorpay to prevent retries
        return res.status(200).json({
            success: false,
            message: "Callback received but processing failed",
            error: error.message
        });
    }
};

//finfactor callback
// export const bankAggregatorDataCallback = async (req, res) => {
//     try {


//         const callbackData = req.body;

//         if (!callbackData) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Callback data is required"
//             });
//         }

//         console.log("Bank Aggregator callback data:", callbackData);
//         // TODO: callback se dynamic customerId nikalna
//         // const customerId = process.env.CUSTOMER_ID;
//         // const dateTimeKey = `data_${getISTDateKey()}`;
//         // const updatedCustomer = await CustomerModel.findByIdAndUpdate(
//         //     customerId,
//         //     {
//         //         $set: {
//         //             [`bankAggregatorCallbackData.${dateTimeKey}`]: callbackData,
//         //             bankAggregatorCallbackReceivedAt: new Date()
//         //         }
//         //     },
//         //     { new: true }
//         // );
//         // if (!updatedCustomer) {
//         //     return res.status(404).json({
//         //         success: false,
//         //         message: "Customer not found"
//         //     });
//         // }
//         // //Validate callback payload
//         if (!callbackData || callbackData.status !== "READY") {
//             return res.status(200).json({
//                 success: true,
//                 message: "Callback received but not READY state",
//             });
//         }




//         const sessionId = callbackData.dataSessionId;
//         if (!sessionId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "dataSessionId missing in callback",
//             });
//         }

//         //  Find customer by sessionId
//         const foundCustomer = await CustomerModel.findOne({
//             "finfactor.sessionId": sessionId,
//         });

//         if (!foundCustomer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found for given sessionId",
//             });
//         }

//         const { custId, consentId } = foundCustomer.finfactor;

//         if (!custId || !consentId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "custId or consentId missing for customer",
//             });
//         }

//         //  Fetch FI data from Finfactor
//         // const accessToken = process.env.FINFACTOR_ACCESS_TOKEN;
//         const accessToken = await finfactorToken();
//         const baseUrl = process.env.FINFACTOR_BASE_URL;

//         if (!accessToken || !baseUrl) {
//             throw new Error("Finfactor configuration missing");
//         }

//         let fiData;
//         try {
//             const apiResponse = await axios.get(
//                 `${baseUrl}/FIFetch/${custId}/${consentId}/${sessionId}`,
//                 {
//                     headers: {
//                         Accept: "application/json",
//                         Authorization: `Bearer ${accessToken}`,
//                     },
//                     timeout: 15000,
//                 }
//             );

//             fiData = apiResponse.data;
//             console.log("fiData", fiData)
//         } catch (apiError) {
//             console.error(
//                 "Finfactor FIFetch Error:",
//                 apiError?.response?.data || apiError.message
//             );

//             return res.status(502).json({
//                 success: false,
//                 message: "Failed to fetch FI data from Finfactor",
//                 error: apiError?.response?.data || apiError.message,
//             });
//         }

//         //Save FI fetch result & status
//         await CustomerModel.findByIdAndUpdate(
//             foundCustomer._id,
//             {
//                 $set: {
//                     "finfactor.fiFetchedStatus": fiData.body[0]?.fiObjects ? "FETCHED" : "FAILED",
//                     "finfactor.finfactorResponse": fiData,
//                 },
//             },
//             { new: true }
//         );

//         return res.status(200).json({
//             success: true,
//             message: "FI data fetched and saved successfully",
//         });


//     } catch (error) {
//         console.error("Bank Aggregator callback error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }
// }


// export const bankAggregatorDataCallback = async (req, res) => {
//     let foundCustomer = null;

//     try {
//         const callbackData = req.body;

//         if (!callbackData) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Callback data is required"
//             });
//         }

//         const sessionId = callbackData?.dataSessionId;

//         if (!sessionId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "dataSessionId missing in callback"
//             });
//         }

//         /* ---------------- Find Customer ---------------- */
//         foundCustomer = await CustomerModel.findOne({
//             "finfactor.sessionId": sessionId,
//         });

//         if (!foundCustomer) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Customer not found for given sessionId"
//             });
//         }

//         /* ---------------- Save Callback ---------------- */
//         const dateTimeKey = `callback_${getISTDateKey()}`;

//         foundCustomer.externalApiResponse =
//             foundCustomer.externalApiResponse || {};

//         foundCustomer.externalApiResponse.callback =
//             foundCustomer.externalApiResponse.callback || {};

//         foundCustomer.externalApiResponse.callback[dateTimeKey] = {
//             response: callbackData,
//             at: new Date()
//         };
//         foundCustomer.finfactor.status = "CALLBACK";

//         foundCustomer.markModified("externalApiResponse");
//         foundCustomer.markModified("finfactor");

//         await foundCustomer.save();

//         return res.status(200).json({
//             success: true,
//             message: "Callback received successfully"
//         });

//     } catch (error) {
//         if (foundCustomer) {
//             const dateTimeKey = `callback_error_${getISTDateKey()}`;

//             foundCustomer.externalApiResponseErr =
//                 foundCustomer.externalApiResponseErr || {};

//             foundCustomer.externalApiResponseErr[dateTimeKey] = {
//                 api: "bankAggregatorDataCallback",
//                 error: error?.response?.data || error?.message || error,
//                 at: new Date()
//             };

//             await foundCustomer.save();
//         }

//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }
// };


export const bankAggregatorDataCallback = async (req, res) => {
    let application = null;

    try {
        const callbackData = req.body;

        if (!callbackData) {
            return res.status(400).json({
                success: false,
                message: "Callback data is required"
            });
        }

        const sessionId = callbackData?.dataSessionId;

        if (!sessionId) {
            return res.status(400).json({
                success: false,
                message: "dataSessionId missing in callback"
            });
        }

        /* ---------------- Find Customer ---------------- */
        application = await ApplicationModel.findOne({
            "finfactor.sessionId": sessionId,
        });

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Customer not found for given sessionId"
            });
        }

        /* ---------------- Save Callback ---------------- */
        const dateTimeKey = `callback_${getISTDateKey()}`;

        application.externalApiResponse =
            application.externalApiResponse || {};

        application.externalApiResponse.callback =
            application.externalApiResponse.callback || {};

        application.externalApiResponse.callback[dateTimeKey] = {
            response: callbackData,
            at: new Date()
        };
        application.breHistory.bsaStatus = "CALLBACK";

        application.markModified("externalApiResponse");
        application.markModified("breHistory");

        await application.save();

        return res.status(200).json({
            success: true,
            message: "Callback received successfully"
        });

    } catch (error) {
        if (application) {
            const dateTimeKey = `callback_error_${getISTDateKey()}`;

            application.externalApiResponseErr =
                application.externalApiResponseErr || {};

            application.externalApiResponseErr[dateTimeKey] = {
                api: "bankAggregatorDataCallback",
                error: error?.response?.data || error?.message || error,
                at: new Date()
            };

            await application.save();
        }

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};


export const bankAggregatorConsentCallback = async (req, res) => {
    try {
        const callbackData = req.body;

        if (!callbackData) {
            return res.status(400).json({
                success: false,
                message: "Callback data is required"
            });
        }

        console.log("Bank Aggregator callback data:", callbackData);

        // TODO: Remove hardcoded CUSTOMER_ID fallback
        // const customerId = process.env.CUSTOMER_ID;
        // console.warn("[bankAggregatorConsentCallback] Using hardcoded CUSTOMER_ID from env - should resolve customer from callback data");

        // const dateTimeKey = `consent_${getISTDateKey()}`;

        // const updatedCustomer = await CustomerModel.findByIdAndUpdate(
        //     customerId,
        //     {
        //         $set: {
        //             [`bankAggregatorCallbackData.${dateTimeKey}`]: callbackData,
        //             bankAggregatorCallbackReceivedAt: new Date()
        //         }
        //     },
        //     { new: true }
        // );



        // if (!updatedCustomer) {
        //     return res.status(404).json({
        //         success: false,
        //         message: "Customer not found"
        //     });
        // }

        return res.status(200).json({
            success: true,
            message: "Bank Aggregator callback data saved successfully"
        });

    } catch (error) {
        console.error("Bank Aggregator callback error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
}


export const bankAggregatorPdfCallback = async (req, res) => {
    try {
        const callbackData = req.body;

        if (!callbackData) {
            return res.status(400).json({
                success: false,
                message: "Callback data is required"
            });
        }

        console.log("Bank Aggregator callback data:", callbackData);

        // TODO: Remove hardcoded CUSTOMER_ID fallback
        // const customerId = process.env.CUSTOMER_ID;
        // console.warn("[bankAggregatorPdfCallback] Using hardcoded CUSTOMER_ID from env - should resolve customer from callback data");

        // const dateTimeKey = `pdf_${getISTDateKey()}`;

        // const updatedCustomer = await CustomerModel.findByIdAndUpdate(
        //     customerId,
        //     {
        //         $set: {
        //             [`bankAggregatorCallbackData.${dateTimeKey}`]: callbackData,
        //             bankAggregatorCallbackReceivedAt: new Date()
        //         }
        //     },
        //     { new: true }
        // );



        // if (!updatedCustomer) {
        //     return res.status(404).json({
        //         success: false,
        //         message: "Customer not found"
        //     });
        // }

        return res.status(200).json({
            success: true,
            message: "Bank Aggregator callback data saved successfully"
        });

    } catch (error) {
        console.error("Bank Aggregator callback error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
}


/**
 * Razorpay Payment Link Callback/Webhook Handler
 * Handles events: payment_link.paid, payment_link.partially_paid, payment_link.expired
 */
export const razorpayPaymentLinkCallback = async (req, res) => {
    try {
        // Early log to confirm webhook reached the endpoint
        console.log("[PaymentLinkCallback] Webhook received at /api/callback/payment-link");

        const callbackData = req.body;

        if (!callbackData || typeof callbackData !== "object") {
            console.error("[PaymentLinkCallback] Invalid payload:", typeof callbackData);
            return res.status(400).json({
                success: false,
                message: "Invalid or empty callback payload"
            });
        }

        // Verify webhook signature (CRITICAL SECURITY)
        if (!(await verifyRazorpaySignature(req))) {
            console.error("[PaymentLinkCallback] Invalid signature - rejecting webhook");
            return res.status(401).json({
                success: false,
                message: "Invalid webhook signature"
            });
        }

        const eventType = callbackData?.event;
        const paymentLinkEntity = callbackData?.payload?.payment_link?.entity;
        const paymentEntity = callbackData?.payload?.payment?.entity;

        // Idempotency check
        const eventId = paymentLinkEntity?.id || paymentEntity?.id;
        if (!eventId) {
            console.warn("[PaymentLinkCallback] Missing payment link/payment ID for idempotency - skipping processing");
            return res.status(200).json({
                success: true,
                message: "Webhook received but missing entity ID - cannot process"
            });
        }
        if (await isWebhookProcessed(eventId)) {
            console.log(`[PaymentLinkCallback] Duplicate webhook ignored: ${eventId}`);
            return res.status(200).json({
                success: true,
                message: "Duplicate webhook - already processed"
            });
        }
        await markWebhookProcessed(eventId, eventType, callbackData);

        console.log("[PaymentLinkCallback] Event received (verified):", eventType);

        if (!paymentLinkEntity) {
            console.error("[PaymentLinkCallback] Missing payment_link entity");
            return res.status(400).json({
                success: false,
                message: "Invalid callback payload structure"
            });
        }

        const razorpayLinkId = paymentLinkEntity.id;
        const linkStatus = paymentLinkEntity.status;
        const amountPaid = (paymentLinkEntity.amount_paid || 0) / 100; // Convert from paise

        // Extract loan info from notes or reference_id
        const referenceId = paymentLinkEntity.reference_id;
        const notes = paymentLinkEntity.notes || {};
        const loanNumber = notes.loan_number || (referenceId?.startsWith("loan_") ? referenceId.replace("loan_", "") : null);

        console.log("[PaymentLinkCallback] Details:", {
            eventType,
            razorpayLinkId,
            linkStatus,
            amountPaid,
            loanNumber
        });

        // Find payment link in our database
        let paymentLink = await PaymentLinkModel.findOne({ razorpayLinkId });

        if (!paymentLink && loanNumber) {
            // Try to find by loan number
            const loan = await LoanModel.findOne({ loanNumber });
            if (loan?.paymentLink?.paymentLinkId) {
                paymentLink = await PaymentLinkModel.findById(loan.paymentLink.paymentLinkId);
            }
        }

        // Handle different events
        switch (eventType) {
            case "payment_link.paid":
            case "payment_link.partially_paid": {
                if (paymentEntity) {
                    const paymentData = {
                        paymentId: paymentEntity.id,
                        amount: paymentEntity.amount,
                        method: paymentEntity.method,
                        status: paymentEntity.status
                    };

                    // Update payment link with payment data
                    const updateResult = await updatePaymentLinkAfterPayment(razorpayLinkId, paymentData);

                    // Use paymentLink from updateResult if local paymentLink is null
                    const effectivePaymentLink = paymentLink || updateResult.paymentLink;

                    if (updateResult.success && effectivePaymentLink) {
                        // Process payment for the loan (update outstanding, etc.)
                        const loan = await LoanModel.findById(effectivePaymentLink.loanId).populate("customerId");

                        if (loan && paymentEntity.status === "captured") {
                            const paymentAmount = paymentEntity.amount / 100;
                            const customer = loan.customerId;
                            const schedule = loan.schedule?.[0];

                            // Deduction logic (same as razorpayCallback)
                            let remaining = paymentAmount;

                            // 1. Deduct Late Charges
                            let lateDeduct = Math.min(remaining, loan.lateChargesOutstanding || 0);
                            loan.lateChargesOutstanding = Math.max((loan.lateChargesOutstanding || 0) - lateDeduct, 0);
                            remaining -= lateDeduct;

                            // 2. Deduct Interest Outstanding
                            let interestDeduct = 0;
                            if (remaining > 0) {
                                interestDeduct = Math.min(remaining, loan.interestOutstanding || 0);
                                loan.interestOutstanding -= interestDeduct;
                                remaining -= interestDeduct;
                            }

                            // 3. Deduct Principal Outstanding
                            let principalDeduct = 0;
                            if (remaining > 0) {
                                principalDeduct = Math.min(remaining, loan.principalOutstanding || 0);
                                loan.principalOutstanding -= principalDeduct;
                                remaining -= principalDeduct;
                            }

                            // Update schedule
                            if (schedule) {
                                schedule.paidAmount = (schedule.paidAmount || 0) + paymentAmount;
                                schedule.balance = loan.lateChargesOutstanding + loan.interestOutstanding + loan.principalOutstanding;

                                if (schedule.balance === 0) {
                                    schedule.status = "PAID";
                                    schedule.paidDate = new Date();
                                } else if (schedule.paidAmount > 0) {
                                    schedule.status = "PARTIALLY_PAID";
                                }
                            }

                            // Update loan totals
                            loan.totalOutstanding = loan.lateChargesOutstanding + loan.interestOutstanding + loan.principalOutstanding;

                            // Check if loan is fully paid
                            if (loan.totalOutstanding === 0) {
                                loan.status = "CLOSED";
                                loan.closureDate = new Date();
                                // Note: Don't set nextDueDate to null - it's required in schema
                                loan.paymentBehavior.totalEMIsPaid = (loan.paymentBehavior.totalEMIsPaid || 0) + 1;
                                loan.paymentBehavior.onTimePayments = (loan.paymentBehavior.onTimePayments || 0) + 1;

                                // Also update application status to CLOSED
                                if (loan.applicationId) {
                                    await ApplicationModel.findByIdAndUpdate(loan.applicationId, {
                                        $set: {
                                            status: "CLOSED",
                                            closedAt: new Date(),
                                            closureReason: "LOAN_FULLY_PAID"
                                        }
                                    });
                                    console.log(`[PaymentLinkCallback] Application ${loan.applicationId} marked as CLOSED`);
                                }
                            } else {
                                loan.paymentBehavior.partialPaymentCount = (loan.paymentBehavior.partialPaymentCount || 0) + 1;
                            }

                            await loan.save();

                            // Create Payment record for collections tracking
                            try {
                                await PaymentModel.create({
                                    customerId: customer?._id,
                                    loanId: loan._id,
                                    amount: paymentAmount,
                                    status: "SUCCESS",
                                    paymentType: "EMI",
                                    paymentMode: "ONLINE",
                                    source: "RAZORPAY_PAYMENT_LINK",
                                    transactionId: paymentEntity.id,
                                    razorpayPaymentId: paymentEntity.id,
                                    paymentDate: new Date(),
                                    isDeleted: false,
                                    remarks: `Payment via Razorpay Payment Link ${paymentLinkEntity?.id || 'unknown'}`
                                });
                                console.log(`[PaymentLinkCallback] Payment record created for loan ${loan.loanNumber}`);
                            } catch (payErr) {
                                console.error(`[PaymentLinkCallback] Failed to create payment record:`, payErr.message);
                            }

                            // Update customer points
                            if (customer) {
                                customer.points = (customer.points || 0) - paymentAmount;
                                await customer.save();
                            }

                            console.log(`[PaymentLinkCallback] Loan ${loan.loanNumber} updated: Outstanding = ${loan.totalOutstanding}`);
                        }
                    }
                }
                break;
            }

            case "payment_link.expired": {
                if (paymentLink) {
                    await PaymentLinkModel.findByIdAndUpdate(paymentLink._id, {
                        $set: { status: "EXPIRED" },
                        $push: {
                            razorpayWebhooks: {
                                event: eventType,
                                receivedAt: new Date(),
                                payload: callbackData
                            }
                        }
                    });

                    // Update loan payment link status
                    await LoanModel.findByIdAndUpdate(paymentLink.loanId, {
                        $set: { "paymentLink.status": "EXPIRED" }
                    });
                }
                break;
            }

            case "payment_link.cancelled": {
                if (paymentLink) {
                    await PaymentLinkModel.findByIdAndUpdate(paymentLink._id, {
                        $set: { status: "CANCELLED" },
                        $push: {
                            razorpayWebhooks: {
                                event: eventType,
                                receivedAt: new Date(),
                                payload: callbackData
                            }
                        }
                    });

                    await LoanModel.findByIdAndUpdate(paymentLink.loanId, {
                        $set: { "paymentLink.status": "CANCELLED" }
                    });
                }
                break;
            }

            default:
                console.log(`[PaymentLinkCallback] Unhandled event: ${eventType}`);
        }

        return res.status(200).json({
            success: true,
            message: "Payment link callback processed",
            data: {
                event: eventType,
                razorpayLinkId,
                status: linkStatus,
                amountPaid
            }
        });

    } catch (error) {
        console.error("[PaymentLinkCallback] Error:", error);
        // Always return 200 to Razorpay to prevent retries
        return res.status(200).json({
            success: false,
            message: "Callback received but processing failed",
            error: error.message
        });
    }
}