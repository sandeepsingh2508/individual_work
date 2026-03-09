import Redis from "ioredis";

// Import job functions directly
import {
    razorPayPayinStatuses,
    dailyLoanMaintenance,
    backupDatabase,
    autoCloseInactiveTickets,
    loanStatusEmailCron,
} from "../cronjob.js";
import { lateChargesCalculation } from "../../controller/emiController.js";
import { disbursementStatusCheck } from "../../controller/disbursementController.js";
import { processEMIReminders } from "../../services/emiReminderService.js";
import { expireOldPaymentLinks, syncPaymentLinkStatuses } from "../../services/razorpayPaymentLinkService.js";
import { processOverdueRetries } from "../../services/collectionRetryService.js";
import { processBalanceMonitorCron } from "../../services/balanceMonitorService.js";
import { processBsaConsents } from "./bsaConsentProcessor.js";
import { collectCompetitorData, collectCompetitorNews, calculateAllGrowthMetrics } from "../../services/competitorIntelService.js";
import { retryAutoDisbursementCron } from "../../services/autoDisbursementService.js";
// import { retryAutoDisbursementCron } from "../../services/autoDisbursementService.js";
import { KYCBlockedForDPD7 } from "../../controller/kycController.js";
import { dailyRiskScoring } from "../../services/defaultRiskService.js";



// Helper to get IST date-time string (DD-MM-YYYY hh:MM:SS AM/PM format)
const getISTTime = () => {
    return new Date().toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
    }).replace(",", "");
};

// Cleanup function - called BEFORE worker loads
export const cleanupOldJobs = async () => {
    const redis = new Redis({
        host: process.env.REDIS_HOST,
        port: Number(process.env.REDIS_PORT),
    });

    try {
        const keys = await redis.keys("bull:cron-jobs:*");
        if (keys.length > 0) {
            for (let i = 0; i < keys.length; i += 100) {
                const batch = keys.slice(i, i + 100);
                await redis.del(...batch);
            }
            // console.log(`🧹 Deleted ${keys.length} old Redis keys`);
        } else {
            // console.log("🧹 No old Redis keys found");
        }
    } catch (error) {
        // console.error("❌ Error cleaning up Redis:", error.message);
    }

    await redis.quit();
    // console.log("🧹 Cleaned up old Bull jobs");
};

// Store interval references to prevent garbage collection
const activeIntervals = [];

// Job function map - DIRECT EXECUTION (NO BULL QUEUE)
const jobFunctions = {
    DAILY_LOAN_MAINTENANCE: dailyLoanMaintenance,
    DISBURSEMENT_STATUS: disbursementStatusCheck,
    RAZORPAY_PAYIN_STATUS: razorPayPayinStatuses,
    LATE_CHARGES: lateChargesCalculation,
    LOAN_STATUS_EMAIL: loanStatusEmailCron,
    AUTO_CLOSE_TICKETS: autoCloseInactiveTickets,
    DB_BACKUP: backupDatabase,
    EMI_REMINDER: processEMIReminders,
    EXPIRE_PAYMENT_LINKS: expireOldPaymentLinks,
    SYNC_PAYMENT_LINK_STATUS: syncPaymentLinkStatuses,
    COLLECTION_RETRY: processOverdueRetries,
    BALANCE_MONITOR: processBalanceMonitorCron,
    BSA_CONSENT_PROCESSOR: processBsaConsents,
    COMPETITOR_DATA_COLLECTION: collectCompetitorData,
    COMPETITOR_NEWS_SCRAPING: collectCompetitorNews,
    COMPETITOR_GROWTH_CALCULATION: calculateAllGrowthMetrics,
    DISBURSEMENT_RETRY: retryAutoDisbursementCron,
    // KYC_BLOCKED_FOR_DPD7: KYCBlockedForDPD7,
    DAILY_RISK_SCORING: dailyRiskScoring,

};

// Leader election - only one container runs cron jobs
// Uses Redis SETNX for distributed lock (works across all containers)
let isCronLeader = false;
const LEADER_KEY = "cron:leader";
const LEADER_TTL = 120; // 2 min TTL, renewed every 60s

const electCronLeader = async () => {
    try {
        const metadataUri = process.env.ECS_CONTAINER_METADATA_URI_V4;
        if (!metadataUri) {
            isCronLeader = true;
            console.log("[CronLeader] Not in ECS, running crons locally");
            return;
        }

        // Get our unique container ID from ECS metadata
        const axios = (await import("axios")).default;
        const taskRes = await axios.get(`${metadataUri}/task`, { timeout: 3000 });
        const taskId = (taskRes.data?.TaskARN || "").split("/").pop() || `unknown-${Date.now()}`;

        // Try to acquire leader lock via Redis SETNX
        const redis = new Redis({
            host: process.env.REDIS_HOST,
            port: Number(process.env.REDIS_PORT),
            lazyConnect: true,
            connectTimeout: 5000,
        });
        await redis.connect();

        // SET key value EX ttl NX — only sets if key doesn't exist
        const acquired = await redis.set(LEADER_KEY, taskId, "EX", LEADER_TTL, "NX");

        if (acquired === "OK") {
            isCronLeader = true;
            console.log(`[CronLeader] This container is the LEADER (${taskId.slice(0, 8)}). Crons ENABLED.`);
        } else {
            // Check if WE are the current leader (e.g. after restart)
            const currentLeader = await redis.get(LEADER_KEY);
            if (currentLeader === taskId) {
                isCronLeader = true;
                console.log(`[CronLeader] Reclaimed leadership (${taskId.slice(0, 8)}). Crons ENABLED.`);
            } else {
                isCronLeader = false;
                console.log(`[CronLeader] This container is a FOLLOWER (${taskId.slice(0, 8)}). Crons DISABLED. Leader: ${(currentLeader || "").slice(0, 8)}`);
            }
        }

        // Renew leader lock every 60s (only if we are the leader)
        if (isCronLeader) {
            const renewInterval = setInterval(async () => {
                try {
                    const current = await redis.get(LEADER_KEY);
                    if (current === taskId) {
                        await redis.expire(LEADER_KEY, LEADER_TTL);
                    } else {
                        // Lost leadership
                        isCronLeader = false;
                        clearInterval(renewInterval);
                        console.log(`[CronLeader] Lost leadership, stopping crons`);
                    }
                } catch (e) {
                    // Keep running if Redis hiccups
                }
            }, 60000);
            activeIntervals.push({ name: "LEADER_RENEWAL", id: renewInterval });
        }

        await redis.quit();
    } catch (err) {
        // On error, allow crons to run (safe fallback)
        isCronLeader = true;
        console.error(`[CronLeader] Election failed, defaulting to leader:`, err.message);
    }
};

// Helper to run job with error handling - only runs on leader container
const runJob = async (jobName) => {
    if (!isCronLeader) return; // Only leader runs cron jobs

    const startTime = Date.now();
    try {
        const jobFn = jobFunctions[jobName];
        if (!jobFn) {
            console.error(`❌ No function found for job: ${jobName}`);
            return;
        }
        await jobFn();
        const duration = Date.now() - startTime;
        console.log(`✅ [${getISTTime()}] ${jobName} completed (${duration}ms)`);
    } catch (error) {
        console.error(`❌ [${getISTTime()}] ${jobName} failed:`, error.message);
    }
};






export const registerCronJobs = async () => {
    // Elect leader - only one container runs cron jobs
    await electCronLeader();
    if (!isCronLeader) {
        console.log("[CronScheduler] Skipping cron registration - not the leader");
        return;
    }

    // Helper function for interval jobs - DIRECT EXECUTION
    const addIntervalJob = (jobName, intervalMs, runImmediately = false) => {

        if (runImmediately) {
            runJob(jobName);
        }

        const intervalId = setInterval(() => {
            runJob(jobName);
        }, intervalMs);

        activeIntervals.push({ name: jobName, id: intervalId });
    };


    // Helper for daily jobs (run at specific hour in IST)
    const addDailyJob = (jobName, hour = 0, minute = 0) => {
        let lastRunDate = null; // Track last run to prevent duplicate runs

        const runDaily = () => {
            // Get current IST time
            const now = new Date();
            const istTime = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
            const istHour = istTime.getHours();
            const istMinute = istTime.getMinutes();
            const todayDate = istTime.toDateString();

            // Check if time matches AND hasn't run today at this time
            const runKey = `${todayDate}-${hour}-${minute}`;
            if (istHour === hour && istMinute === minute && lastRunDate !== runKey) {
                lastRunDate = runKey; // Mark as run
                console.log(`🌅 [${getISTTime()}] Daily job triggered: ${jobName}`);
                runJob(jobName);
            }
        };
        const intervalId = setInterval(runDaily, 60 * 1000);
        activeIntervals.push({ name: jobName, id: intervalId });
    };

    // ================= DAILY JOBS (at 00:01 IST) =================
    addDailyJob("AUTO_CLOSE_TICKETS", 0, 1);
    addDailyJob("DB_BACKUP", 0, 1);
    addDailyJob("EXPIRE_PAYMENT_LINKS", 0, 5);  // 00:05 IST - Expire old payment links

    // ================= TWICE DAILY - EMAIL (9 AM & 6 PM IST) =================
    addDailyJob("LOAN_STATUS_EMAIL", 9, 0);   // 9:00 AM IST
    addDailyJob("LOAN_STATUS_EMAIL", 18, 0);  // 6:00 PM IST

    // ================= EMI REMINDERS - 3 times daily (9 AM, 2 PM, 6 PM IST) =================
    addDailyJob("EMI_REMINDER", 9, 0);   // 9:00 AM IST
    addDailyJob("EMI_REMINDER", 14, 0);  // 2:00 PM IST
    addDailyJob("EMI_REMINDER", 18, 0);  // 6:00 PM IST

    // ================= COLLECTION RETRY - Every 4 hours (6AM, 10AM, 2PM, 6PM, 10PM IST) =================
    addDailyJob("COLLECTION_RETRY", 6, 0);
    addDailyJob("COLLECTION_RETRY", 10, 0);
    addDailyJob("COLLECTION_RETRY", 14, 0);
    addDailyJob("COLLECTION_RETRY", 18, 0);
    addDailyJob("COLLECTION_RETRY", 22, 0);

    // ================= PAYMENT LINK STATUS SYNC - Every 4 hours (Webhook fallback) =================
    addDailyJob("SYNC_PAYMENT_LINK_STATUS", 6, 0);   // 6:00 AM IST
    addDailyJob("SYNC_PAYMENT_LINK_STATUS", 10, 0);  // 10:00 AM IST
    addDailyJob("SYNC_PAYMENT_LINK_STATUS", 14, 0);  // 2:00 PM IST
    addDailyJob("SYNC_PAYMENT_LINK_STATUS", 18, 0);  // 6:00 PM IST
    addDailyJob("SYNC_PAYMENT_LINK_STATUS", 22, 0);  // 10:00 PM IST

    // ================= BALANCE MONITOR - Twice daily (7 AM, 7 PM IST) =================
    addDailyJob("BALANCE_MONITOR", 7, 0);   // 7:00 AM IST
    addDailyJob("BALANCE_MONITOR", 19, 0);  // 7:00 PM IST

    // ================= BSA CONSENT PROCESSOR - Every 5 minutes =================
    const FIVE_MINUTES = 5 * 60 * 1000;
    addIntervalJob("BSA_CONSENT_PROCESSOR", FIVE_MINUTES);

    // ================= COMPETITIVE INTELLIGENCE - Daily data collection at 2:00 AM IST =================
    addDailyJob("COMPETITOR_DATA_COLLECTION", 2, 0);  // 2:00 AM IST - Collect traffic & app data

    // ================= COMPETITIVE INTELLIGENCE - News scraping every 6 hours =================
    addDailyJob("COMPETITOR_NEWS_SCRAPING", 0, 0);   // 12:00 AM IST
    addDailyJob("COMPETITOR_NEWS_SCRAPING", 6, 0);   // 6:00 AM IST
    addDailyJob("COMPETITOR_NEWS_SCRAPING", 12, 0);  // 12:00 PM IST
    addDailyJob("COMPETITOR_NEWS_SCRAPING", 18, 0);  // 6:00 PM IST

    // ================= COMPETITIVE INTELLIGENCE - Growth calculation weekly (Monday 3:00 AM IST) =================
    // Note: For weekly job, we'll trigger daily but check if it's Monday inside the function
    addDailyJob("COMPETITOR_GROWTH_CALCULATION", 3, 0);  // 3:00 AM IST daily (function checks if Monday)

    // ================= COMPETITIVE INTELLIGENCE - Daily data collection at 2:00 AM IST =================
    // addDailyJob("DAILY_RISK_SCORING", 2, 0);  // 2:00 AM IST - Recalculate risk scores for active borrowers

    addIntervalJob("DAILY_RISK_SCORING", 15 * 60 * 1000);  //Recalculate risk scores for active borrowers


    // ================= DISBURSEMENT RETRY - Every 30 min (one-time retry for failed/pending) =================
    const THIRTY_MINUTES = 30 * 60 * 1000;
    addIntervalJob("DISBURSEMENT_RETRY", THIRTY_MINUTES);

    // ================= LATE CHARGES - Twice daily (1 AM & 1 PM IST) =================
    addDailyJob("LATE_CHARGES", 1, 0);    // 1:00 AM IST
    addDailyJob("LATE_CHARGES", 13, 0);   // 1:00 PM IST

    // =================  KYC_BLOCKED_FOR_DPD7 - Twice daily (1 AM & 1 PM IST) =================
    // addDailyJob("KYC_BLOCKED_FOR_DPD7", 2, 0);    // 2:00 AM IST

    // addIntervalJob("KYC_BLOCKED_FOR_DPD7", 2 * 60 * 1000);//FOR testing




    // ================= INTERVAL JOBS (Reduced frequency to prevent DB overload) =================
    const TEN_MINUTES = 10 * 60 * 1000;
    const FIFTEEN_MINUTES = 15 * 60 * 1000;

    addIntervalJob("DAILY_LOAN_MAINTENANCE", FIFTEEN_MINUTES);  // Was 1 min → now 15 min
    addIntervalJob("DISBURSEMENT_STATUS", TEN_MINUTES);          // Was 1 min → now 10 min
    addIntervalJob("RAZORPAY_PAYIN_STATUS", TEN_MINUTES);        // Was 1 min → now 10 min

    // console.log(`✅ All cron jobs registered with setInterval - DIRECT MODE (${activeIntervals.length} intervals active)`);
};

// Export for debugging
export const getActiveIntervals = () => activeIntervals;
