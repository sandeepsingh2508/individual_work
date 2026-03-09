import express from "express";
import authRoutes from "./route/authRoute.js";
import supportTicketRoutes from "./route/supportTicketRoute.js";
import userRoutes from "./route/userRoute.js";
import subscribeRoutes from "./route/subsribeRoute.js";
import documentRoutes from "./route/documentRoute.js";
import queryRoutes from "./route/customerQueryRoute.js";
import customerRoutes from "./route/customerRoute.js";
import loanApplicationRoute from "./route/loanApplicationRoute.js";
import notificationRoutes from "./route/notificationRoute.js";
import legalCaseRoutes from "./route/legalCaseRoute.js";
import fieldVisitRoutes from "./route/fieldVisitRoute.js";
import loansRoutes from "./route/loanRoute.js";
import surepassAARouter from "./route/surepassAARoute.js";
import kycRoutes from "./route/kycRoute.js";
import twilioRoutes from "./route/twilioRoute.js";
import paymentRoutes from "./route/paymentRoute.js";
import branchRoutes from "./route/branchRoute.js";
import loanProductRoute from "./route/loanProductRoute.js";
import collectionRoutes from "./route/collectionActivityRoute.js";
import auditLogRoute from "./route/audit_logRoute.js";
import contactUsRoutes from "./route/contactUsRoute.js";
import reportRoutes from "./route/reportsRoute.js";
import commissionRuleRoutes from "./route/commissionRuleRoute.js";
import emiRoutes from "./route/emiRoute.js";
import settlementRoutes from "./route/settlementRoute.js";
import writeOffRoutes from "./route/writeOffRoute.js";
import analyticsRoutes from "./route/analyticsRoute.js";
import complianceRoutes from "./route/comlianceRoute.js";
import loanRestructuringRoutes from "./route/loanRestucturingRoute.js";
import disbursementRoutes from "./route/disbursementRoute.js";
import paymentProofRoutes from "./route/paymentProofRoute.js";
// import { logger } from "./helpers/logger.js";
import callbackRoutes from "./route/callbackRoute.js";

import thirdPartyApiManagementRoute from "./route/thirdPartyApiManagementRoute.js";
import globalFunctionRoutes from "./route/globalFunctionRoute.js";
import ipWhitelistRoutes from "./route/ipWhitelistRoute.js";
import instantFromRoutes from "./route/instantFromRoute.js";
import deviceSecurityRoutes from "./route/deviceSecurityRoute.js";
import sessionSecurityRoutes from "./route/sessionSecurityRoute.js";
import hrRoutes from "./route/hrRoute.js";
import trackingRoutes from "./route/trackingRoute.js";
// import aiChatRoutes from "./route/aiChatRoute.js"; // DISABLED - not working correctly
import deviceFingerprintRoutes from "./route/deviceFingerprintRoute.js";
import losRoutes from "./route/losRoute.js";
import emailReceiverRoutes from "./route/emailReceiverRoute.js";
import auditSyncRoutes from "./route/auditRoute.js";
import expenseRoutes from "./route/expenseRoute.js";
import reapplyRoutes from "./route/reapplyRoute.js";
import webhookRoutes from "./route/webhookRoute.js";
import reviewRoutes from "./route/reviewRoute.js";
import upiAutoPayRoutes from "./route/upiAutoPayRoute.js";
import testRoutes4 from "./testing/testRoute4.js";  // DISABLED - testing folder not in repo
import whatsappRoutes from "./route/whatsappRoute.js";
import paymentLinkRoutes from "./route/paymentLinkRoute.js";
import collectAppRoutes from "./route/collectAppRoute.js";  // Quikkred Collect - Field Collection Partner App
import skipTracingRoutes from "./route/skipTracingRoute.js";  // Skip tracing for collections
import balanceMonitorRoutes from "./route/balanceMonitorRoute.js";  // Post-disbursement AA balance monitoring
import ipCheckRoutes from "./route/ipCheckRoute.js";  // IP geolocation check
import bsaConsentRoutes from "./route/bsaConsentRoute.js";  // BSA consent page (public - WhatsApp link)
import mandateRoutes from "./route/mandateCheckoutRoute.js";  // BSA consent page (public - WhatsApp link)
import balanceCheckRoutes from "./route/balanceCheckRoute.js";  // FinFactor Balance Check API (Sentinel)
import accountDelectionRoute from "./route/accountDeletionRoute.js";
import competitiveIntelRoutes from "./route/competitiveIntelRoute.js";  // Competitive Intelligence Dashboard
import version2ApiRoutes from "./route/version2ApiRoute.js";
import complaintRoute from "./route/complaintRoute.js";
import emailLogRoute from './route/emailLogRoute.js';
import blacklistRoutes from "./route/blacklistRoute.js";
import path from "path"
import fs from "fs"
import hrRoute from "./route/newHrRoute/hrRoute.js";
import contactFraudRoutes from "./route/contactFraudRoute.js";
const router = express.Router();
//test route




router.use("/test4", testRoutes4);  // DISABLED - testing folder not in repo
router.use("/surepassAA", surepassAARouter)
router.use("/v2", version2ApiRoutes);
router.use("/auth", authRoutes);
router.use("/legalCase", legalCaseRoutes);
router.use("/customer", customerRoutes);
router.use("/user", userRoutes);
router.use("/subscribe", subscribeRoutes);
router.use("/notification", notificationRoutes);
router.use("/loans", loansRoutes);
router.use("/application", loanApplicationRoute);
router.use("/documents", documentRoutes);
router.use("/kyc", kycRoutes);
router.use("/collection", collectionRoutes);
router.use("/supportTicket", supportTicketRoutes);
router.use("/customerQuery", queryRoutes);
router.use("/fieldVisit", fieldVisitRoutes);
router.use("/twilio", twilioRoutes)
router.use("/branch", branchRoutes);
router.use("/loanProduct", loanProductRoute);
router.use("/payment", paymentRoutes);
router.use("/auditLog", auditLogRoute);
router.use("/contactUs", contactUsRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/reports", reportRoutes);
router.use("/commission", commissionRuleRoutes);
router.use("/emi", emiRoutes);
router.use("/settlement", settlementRoutes);
router.use("/writeOff", writeOffRoutes);
router.use("/compliance", complianceRoutes);
router.use("/restructuring", loanRestructuringRoutes);
router.use("/thirdPartyApiManagement", thirdPartyApiManagementRoute);
router.use("/globalFunctionRoutes", globalFunctionRoutes);
router.use("/callback", callbackRoutes);
router.use("/ipWhitelist", ipWhitelistRoutes);
router.use("/security/ip", ipWhitelistRoutes);  // Alias for frontend security service
router.use("/disbursement", disbursementRoutes);
router.use("/instantForm", instantFromRoutes);
router.use("/security/device", deviceSecurityRoutes);
router.use("/security/session", sessionSecurityRoutes);
router.use("/hr", hrRoutes);
router.use("/new-hr", hrRoute);  // Alias for new HR module routes
router.use("/tracking", trackingRoutes);
router.use("/payment-proof", paymentProofRoutes);
// router.use("/ai", aiChatRoutes); // DISABLED - not working correctly
router.use("/los", losRoutes);  // Loan Origination System dashboard endpoints
router.use("/email-receiver", emailReceiverRoutes);  // Email monitoring for AI auto-reply
router.use("/audit-sync", auditSyncRoutes);  // Collection sync and audit endpoints
router.use("/", deviceFingerprintRoutes);  // Device fingerprint for fraud prevention (uses /user and /admin prefixes)
router.use("/expense", expenseRoutes);
router.use("/reapply", reapplyRoutes);  // Loan reapplication flow for returning customers
router.use("/webhook", webhookRoutes);  // Razorpay and external service webhooks
router.use("/review", reviewRoutes);  // Customer reviews
router.use("/upi", upiAutoPayRoutes);  // UPI Autopay functionality
router.use("/mandate-checkout", mandateRoutes);  // UPI Autopay functionality
router.use("/whatsapp", whatsappRoutes);  // WhatsApp Business API webhook for document uploads & status
router.use("/payment-link", paymentLinkRoutes);  // Razorpay Payment Link management
router.use("/collect", collectAppRoutes);  // Quikkred Collect - Field Collection Partner App
router.use("/skip-tracing", skipTracingRoutes);  // Skip tracing for collection agents
router.use("/balance-monitor", balanceMonitorRoutes);  // Post-disbursement AA balance monitoring
router.use("/ip", ipCheckRoutes);  // IP geolocation check
router.use("/bsa-consent", bsaConsentRoutes);  // BSA consent page details (public - no auth)
router.use("/balance-check", balanceCheckRoutes);  // FinFactor Balance Check API (Sentinel)
router.use("/account-deletion-request", accountDelectionRoute);  // Account deletion requests
router.use("/competitive-intel", competitiveIntelRoutes);  // Competitive Intelligence Dashboard
router.use("/fraud/contacts", contactFraudRoutes);
router.use("/complaint", complaintRoute);
router.use('/email', emailLogRoute);
router.use("/blacklist", blacklistRoutes);



router.post("/callback", async (req, res) => {
    try {
        // Create logs folder if not exists
        const logsDir = path.join(process.cwd(), "callback_logs");
        if (!fs.existsSync(logsDir)) {
            fs.mkdirSync(logsDir);
        }

        // File name with timestamp
        const fileName = `callback_${Date.now()}.txt`;
        const filePath = path.join(logsDir, fileName);

        // Convert body to readable text
        const fileData = `
===== CALLBACK RECEIVED =====
Time: ${new Date().toISOString()}

Request Body:
${JSON.stringify(req.body, null, 2)}
============================
`;

        // Write file
        fs.writeFileSync(filePath, fileData);

        return res.status(200).json({
            success: true,
            message: "Callback received & stored successfully",
            fileName
        });

    } catch (error) {
        console.error("Callback Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to process callback"
        });
    }
});


export const addPointsToUser = async () => {
    try {
        const now = new Date();

        const eligibleUsers = await UserModel.find({
            isSettlement: true,
            settlementDate: { $lte: now },
        }).select("_id points settlementTime settlementDate allowSettlementDate");

        if (!eligibleUsers.length) {
            console.log("⚠️ No eligible users found for settlement at this time.");
            return true;
        }

        console.log(`👥 Found ${eligibleUsers.length} users eligible for settlement.`);

        for (const user of eligibleUsers) {
            const userId = user._id;
            const allowSettlementDate = new Date(user?.allowSettlementDate) || new Date();

            const payins = await Payin.find({
                userId,
                isSettled: false,
                status: "completed",
                createdAt: { $gte: allowSettlementDate },
            }).select("amount commission _id");

            if (!payins.length) {
                console.log(`ℹ️ No unsettled payins found for user ${userId}.`);
            } else {
                console.log(`📦 Found ${payins.length} payins for user ${userId}.`);
            }

            for (const payin of payins) {
                const validAmount = Number(payin?.amount) || 0;
                const validCommission = Number(payin?.commission) || 0;
                const finalAmount = validAmount - validCommission;

                // Add points to user
                await UserModel.findByIdAndUpdate(
                    userId,
                    { $inc: { points: finalAmount } },
                    { new: true }
                );

                // Mark payin as settled
                await Payin.findByIdAndUpdate(payin._id, { isSettled: true });

                console.log(`✅ Added ${finalAmount} points for user ${userId}`);
            }

            // Step 5: Update user's next settlementDate = now + settlementTime (minutes)
            const nextSettlementDate = new Date(now.getTime() + (user.settlementTime || 0) * 60000);

            await UserModel.findByIdAndUpdate(userId, {
                settlementDate: nextSettlementDate,
            });

            console.log(`🕒 Updated next settlement date for user ${userId}: ${nextSettlementDate}`);
        }

        console.log("🎯 All settlements processed successfully.");
        return true;

    } catch (error) {
        console.error("❌ Error updating user points:", error.message);
        return false;
    }
};


export default router;
