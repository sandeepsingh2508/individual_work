
import { cronQueue } from "./cronQueue.js";
import {
  // testBull,
  razorPayPayinStatuses,
  dailyLoanMaintenance,
  // triggerCollectionActions,
    backupDatabase,
// computeNextReviewDate,
// runNextReviewDateCron,
 autoCloseInactiveTickets,
  loanStatusEmailCron,
// lateChargesCalculation,
// disbursementStatusCheck
} from "../cronjob.js";
import { lateChargesCalculation } from "../../controller/emiController.js";
import { disbursementStatusCheck } from "../../controller/disbursementController.js";
import { processEMIReminders } from "../../services/emiReminderService.js";
import { expireOldPaymentLinks, syncPaymentLinkStatuses } from "../../services/razorpayPaymentLinkService.js";
import { processBsaConsents } from "./bsaConsentProcessor.js";
import { KYCBlockedForDPD7 } from "../../controller/kycController.js";



/* =========================================================
   TEST JOBS (VERIFY BULL + REDIS WORKING)
   ========================================================= */

// // Test job to verify queue is working
// cronQueue.process("TEST_IMMEDIATE", 1, async (job) => {
//   console.log("✅ TEST_IMMEDIATE job executed! Queue is working.");
//   return true;
// });

/**
 * Runs daily loan maintenance
 */
cronQueue.process("DAILY_LOAN_MAINTENANCE", 1, async () => {
  console.log("🚀 DAILY_LOAN_MAINTENANCE started");
  await dailyLoanMaintenance();
  return true;
});


/**
 * Auto close inactive tickets
 */
cronQueue.process("AUTO_CLOSE_TICKETS", 1,async (job) => {
    console.log("🚀 AUTO_CLOSE_TICKETS started");
  await autoCloseInactiveTickets();
  return true;
});

/**
 * Database backup
 */
cronQueue.process("DB_BACKUP",1, async () => {
  await backupDatabase();
  return true;
});


cronQueue.process("DISBURSEMENT_STATUS",1, async (job) => {
  console.log("🚀 DISBURSEMENT_STATUS started");
  await disbursementStatusCheck();
    return true;
});

// cronQueue.process("KYC_BLOCKED_FOR_DPD7",1, async (job) => {
//   console.log("🚀 KYC_BLOCKED_FOR_DPD7 started");
//   await KYCBlockedForDPD7();
//     return true;
// });
// cronQueue.process("computeNextReviewDate", async (job) => {
//   return computeNextReviewDate();
// });
/**
 * 
 * Run next review date cron
 */
// cronQueue.process("NEXT_REVIEW_DATE", async () => {
//   return runNextReviewDateCron();
// });

/**
 * Disbursement status check
 */
// cronQueue.process("DISBURSEMENT_STATUS", async () => {
//   return disbursementStatusCheck();
// });

/**
 * Razorpay pay-in status
 */
cronQueue.process("RAZORPAY_PAYIN_STATUS",1, async () => {
  await razorPayPayinStatuses();
    return true;
});

/**
 * Late charges calculation
 */
cronQueue.process("LATE_CHARGES",1, async () => {
    console.log("🚀 LATE_CHARGES started");
  await lateChargesCalculation();
    return true;
});

/**
 * Loan status email
 */
cronQueue.process("LOAN_STATUS_EMAIL", 1, async () => {
  // console.log(`📧 [${new Date().toISOString()}] LOAN_STATUS_EMAIL started`);
  try {
    await loanStatusEmailCron();
    console.log(`📧 [${new Date().toISOString()}] LOAN_STATUS_EMAIL completed`);
    return true;
  } catch (error) {
    console.error(`❌ [${new Date().toISOString()}] LOAN_STATUS_EMAIL failed:`, error.message);
    throw error; // Re-throw to mark job as failed
  }
});

/**
 * EMI Reminder processing
 * Sends payment reminders before and after due dates
 */
cronQueue.process("EMI_REMINDER", 1, async () => {
  console.log(`📱 [${new Date().toISOString()}] EMI_REMINDER started`);
  try {
    const result = await processEMIReminders();
    console.log(`📱 [${new Date().toISOString()}] EMI_REMINDER completed:`, result);
    return true;
  } catch (error) {
    console.error(`❌ [${new Date().toISOString()}] EMI_REMINDER failed:`, error.message);
    throw error;
  }
});

/**
 * Expire old payment links
 * Checks and marks expired payment links
 */
cronQueue.process("EXPIRE_PAYMENT_LINKS", 1, async () => {
  console.log(`🔗 [${new Date().toISOString()}] EXPIRE_PAYMENT_LINKS started`);
  try {
    const result = await expireOldPaymentLinks();
    console.log(`🔗 [${new Date().toISOString()}] EXPIRE_PAYMENT_LINKS completed:`, result);
    return true;
  } catch (error) {
    console.error(`❌ [${new Date().toISOString()}] EXPIRE_PAYMENT_LINKS failed:`, error.message);
    throw error;
  }
});

/**
 * Sync payment link statuses from Razorpay
 * Webhook fallback - catches missed payment events
 */
cronQueue.process("SYNC_PAYMENT_LINK_STATUS", 1, async () => {
  console.log(`🔄 [${new Date().toISOString()}] SYNC_PAYMENT_LINK_STATUS started`);
  try {
    const result = await syncPaymentLinkStatuses();
    console.log(`🔄 [${new Date().toISOString()}] SYNC_PAYMENT_LINK_STATUS completed:`, result);
    return true;
  } catch (error) {
    console.error(`❌ [${new Date().toISOString()}] SYNC_PAYMENT_LINK_STATUS failed:`, error.message);
    throw error;
  }
});

cronQueue.process("BSA_CONSENT_PROCESSOR", 1, async () => {
  console.log(`[${new Date().toISOString()}] BSA_CONSENT_PROCESSOR started`);
  try {
    await processBsaConsents();
    console.log(`[${new Date().toISOString()}] BSA_CONSENT_PROCESSOR completed`);
    return true;
  } catch (error) {
    console.error(`[${new Date().toISOString()}] BSA_CONSENT_PROCESSOR failed:`, error.message);
    throw error;
  }
});

// cronQueue.process("testBull", async () => {
//   return testBull();
// });

// NOTE: Event handlers are in cronQueue.js (don't duplicate here)
