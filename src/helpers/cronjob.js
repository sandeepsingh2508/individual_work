import { CustomerModel } from "../model/customerModel.js";
import { LoanModel } from "../model/loanModel.js";
import cron from 'node-cron';
import { exec } from "child_process";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { lateChargesCalculation } from "../controller/emiController.js";
import ComplianceModel from "../model/complianceModel.js";
import SupportTicket from "../model/supportTicketModel.js";
import { disbursementStatusCheck, reconcileOrphanedDisbursements } from "../controller/disbursementController.js";
import { PayinModel } from "../model/payinModel.js";
import { fetchRazorpayStatus } from "../services/razorpay.js";
import { getISTDateKey } from "../utils/istDateFormat.js";
// import { sendLoanStatusMail } from "../services/mailTemplate.js";
// import { sendEmail } from "../services/nodemailer.js";
import { sendLoanStatusMail } from "../services/mailTemplate.js";
import { sendEmail } from "../services/nodemailer.js";
import { UserJourneyModel } from "../model/userJourneyModel.js";
import { processOverdueNotifications, sendLoanStatusNotification, sendLateFeeNotification } from "../services/loanNotificationService.js";
import { KYCBlockedForDPD7 } from "../controller/kycController.js";



dotenv.config();


//fetch razorpay status
export const razorPayPayinStatuses = async () => {
    try {
        const payins = await PayinModel.find({
            status: { $in: ["PENDING", "PROCESSING"] }
        });


        for (const payin of payins) {

            if (!payin?.transactionId) {
                // console.log("transactionId not found of orderId", payin?.orderId)
                continue;
            }

            const razorpayStatus = await fetchRazorpayStatus(payin.transactionId);
            // console.log("razorpayStatus payin", razorpayStatus);

            if (razorpayStatus.success) {
                const paymentData = razorpayStatus.data;
                const previousStatus = payin.status;
                const loanId = payin.loanId;
                const payinId = payin?._id;
                const paymentAmount = payin.amount;

                let newStatus = "PENDING";
                if (paymentData.status === "created") {
                    newStatus = "PENDING";
                    // newStatus = "FAILED";
                } else if (paymentData.status === "failed") {
                    newStatus = "FAILED";
                    // await sendEmail(emiPaymentStatusEmail(foundLoan.customerId.email, foundLoan.customerId.fullName, foundLoan.loanNumber, paymentAmount, newStatus, failureReason))
                } else if (paymentData.status === "captured") {
                    newStatus = "SUCCESS";
                    // await sendEmail(emiPaymentStatusEmail(foundLoan.customerId.email, foundLoan.customerId.fullName, foundLoan.loanNumber, paymentAmount, newStatus))
                } else {
                    newStatus = "PROCESSING";
                }

                // console.log("previousStatus !== newStatus", previousStatus, newStatus, previousStatus !== newStatus);
                if (previousStatus !== newStatus) {


                    await PayinModel.findByIdAndUpdate(payinId,
                        {
                            $set: {
                                status: newStatus,
                                [`paymentRes.status_${getISTDateKey()}`]: paymentData,
                            }
                        },
                        { new: true });

                    if (newStatus === "FAILED") {
                        const loan = await LoanModel.findById(loanId).populate("customerId");
                        // console.log("checking loan", loan)
                        loan.paymentBehavior.bounceCount += 1;
                        await loan.save();
                    }

                    if (newStatus === "SUCCESS") {

                        console.log("loan amount check", loanId)
                        const loan = await LoanModel.findById(loanId).populate("customerId");
                        console.log("loan.customerId", loan.customerId, loan.schedule[0])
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
                            loan.nextDueDate = null;
                            loan.paymentBehavior.totalEMIsPaid += 1;
                            if (loan.paymentHistory.length == 1) loan.paymentBehavior.onTimePayments = 1;
                            if (loan.paymentHistory.length > 1) loan.paymentBehavior.partialPaymentCount += 1;

                        } else {
                            schedule.status = "PARTIALLY_PAID";
                            loan.paymentBehavior.partialPaymentCount += 1;
                        }

                        await loan.save();
                        customer.points -= paymentAmount;
                        await customer.save();

                    }
                };


                // console.log(`Updated Payin ${payin.payinNumber} status to ${newStatus}`);
            } else {
                // console.log(`Failed to fetch Razorpay status for Payin ${payin.payinNumber}, ${payin.transactionId}`);
                continue;
            }
        }
    } catch (error) {
        console.error("Error updating Razorpay payin statuses:", error);
    }
};

export const dailyLoanMaintenance = async () => {
    try {
        console.log("🚀 Starting daily loan maintenance...");

        const today = new Date();
        const todayStart = new Date(today.setHours(0, 0, 0, 0));

        // 1. Find all active loans
        const activeLoans = await LoanModel.find({
            status: { $in: ["Active", "Overdue"] }
        });

        for (const loan of activeLoans) {
            let hasUpdates = false;
            let updatedSchedule = [...loan.schedule];
            let maxDPD = 0;
            let totalLateCharges = 0;

            // 2. Update each EMI in schedule
            for (let i = 0; i < updatedSchedule.length; i++) {
                let emi = updatedSchedule[i];

                // Skip already paid EMIs
                if (emi.status === "Paid") continue;

                // Calculate DPD for this EMI
                if (new Date(emi.dueDate) < todayStart) {
                    const dpdDays = Math.floor((todayStart - new Date(emi.dueDate)) / (1000 * 60 * 60 * 24));

                    if (dpdDays > 0) {
                        // Update EMI status to Overdue if not paid
                        if (emi.status === "Pending") {
                            emi.status = "Overdue";
                            hasUpdates = true;
                        }

                        // Calculate late charges (₹50 per day)
                        const newLateCharges = dpdDays * 50;
                        if (emi.lateCharges !== newLateCharges) {
                            emi.lateCharges = newLateCharges;
                            totalLateCharges += newLateCharges;
                            hasUpdates = true;
                        }

                        maxDPD = Math.max(maxDPD, dpdDays);
                    }
                }
            }

            // 3. Determine DPD bucket
            let dpdBucket = "0";
            let loanStatus = "Active";

            if (maxDPD > 0 && maxDPD <= 30) {
                dpdBucket = "1-30";
                loanStatus = "Overdue";
            } else if (maxDPD > 30 && maxDPD <= 60) {
                dpdBucket = "31-60";
                loanStatus = "Overdue";
            } else if (maxDPD > 60 && maxDPD <= 90) {
                dpdBucket = "61-90";
                loanStatus = "Overdue";
            } else if (maxDPD > 90) {
                dpdBucket = "90+";
                loanStatus = "NPA";
            }

            // 4. Update loan if changes detected
            if (hasUpdates || loan.dpd !== maxDPD || loan.dpdBucket !== dpdBucket) {
                await LoanModel.findByIdAndUpdate(loan._id, {
                    schedule: updatedSchedule,
                    dpd: maxDPD,
                    dpdBucket,
                    status: loanStatus,
                    lateChargesOutstanding: totalLateCharges
                });

                console.log(`✅ Updated loan ${loan.loanNumber}: DPD = ${maxDPD}, Bucket = ${dpdBucket}, Status = ${loanStatus}`);
            }

            // 5. Trigger collection activities based on DPD
            await triggerCollectionActions(loan, maxDPD, dpdBucket);
        }

        console.log("✅ Daily loan maintenance completed");

    } catch (error) {
        console.error("❌ Error in daily maintenance:", error);
    }
};

//   🔔 4. Collection Action Triggers:
const triggerCollectionActions = async (loan, dpd, dpdBucket) => {
    const customer = await CustomerModel.findById(loan.customerId);

    // Send notifications on specific DPD days (1, 3, 7, 15, 30, 45, 60, 75, 90)
    const notifyOnDays = [1, 3, 7, 15, 30, 45, 60, 75, 90];

    if (notifyOnDays.includes(dpd)) {
        try {
            const status = dpd >= 90 ? 'NPA' : 'Overdue';
            await sendLoanStatusNotification(loan._id, status, { daysOverdue: dpd });
            console.log(`📧 [DPD = ${dpd}] Sent ${status} notification for loan ${loan.loanNumber}`);
        } catch (notifError) {
            console.error(`[CronJob] Notification error for loan ${loan.loanNumber}:`, notifError.message);
        }
    }

    switch (dpdBucket) {
        case "1-30":
            // Day 1: First overdue notification
            if (dpd === 1) {
                console.log("🕐 [DPD = 1] First Reminder Triggered");
                console.log(`➡️ Customer ID: ${customer?._id}`);
                console.log(`➡️ Loan ID: ${loan?._id || loan}`);
                console.log("Action: Sending first SMS reminder...");
                // await sendSMSReminder(customer, loan, "first_reminder");
            }

            if (dpd === 7) {
                console.log("📞 [DPD = 7] Phone Call Reminder Triggered");
                console.log(`➡️ Customer ID: ${customer?._id}`);
                console.log(`➡️ Loan ID: ${loan?._id || loan}`);
                console.log("Action: Creating collection activity for 7-day reminder...");
                // await createCollectionActivity(loan._id, "PHONE_CALL", "7_day_reminder");
            }

            if (dpd === 15) {
                console.log("📧 [DPD = 15] Second Reminder Triggered");
                console.log(`➡️ Customer ID: ${customer?._id}`);
                console.log(`➡️ Loan ID: ${loan?._id || loan}`);
                console.log("Action: Sending second Email + SMS reminder...");
                // await sendEmailReminder(customer, loan, "second_reminder");
                // await sendSMSReminder(customer, loan, "second_reminder");
            }

            break;

        case "31-60":
            // Day 31: Field visit
            if (dpd === 31) {
                await createCollectionActivity(loan._id, "FIELD_VISIT", "first_field_visit");
            }
            // Day 45: Legal notice
            if (dpd === 45) {
                await createCollectionActivity(loan._id, "LEGAL_NOTICE", "legal_notice_sent");
            }
            break;

        case "61-90":
            // Day 61: Collection agency
            if (dpd === 61) {
                await assignToCollectionAgency(loan._id);
            }
            // Day 75: Settlement discussion
            if (dpd === 75) {
                await createCollectionActivity(loan._id, "SETTLEMENT_DISCUSSION", "settlement_offer");
            }
            break;

        case "90+":
            // Day 90+: NPA notification and legal action
            if (dpd === 91) {
                await initiateLegalAction(loan._id);
                await LoanModel.findByIdAndUpdate(loan._id, {
                    isUnderLegalAction: true,
                    legalNoticeDate: new Date()
                });
            }
            break;
    }
};


//daily backup jobs
export const backupDatabase = async () => {
    try {
        const BACKUP_ROOT = path.resolve("./backup");
        const MONGODUMP_URI = process.env.MONGODB_URL2;

        // Ensure main folder exists
        if (!fs.existsSync(BACKUP_ROOT)) fs.mkdirSync(BACKUP_ROOT, { recursive: true });

        // Create subfolder with date & time
        const date = new Date();
        const dateStr = date.toISOString().split("T")[0]; // YYYY-MM-DD
        const timeStr = date.toTimeString().split(" ")[0].replace(/:/g, "-"); // HH-MM-SS
        const backupDir = path.join(BACKUP_ROOT, `${dateStr}_${timeStr}`);

        if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

        console.log("🕐 Running backup to:", backupDir);

        await new Promise((resolve, reject) => {
            exec(
                `mongodump --uri="${MONGODUMP_URI}" --out="${backupDir}"`,
                (error, stdout, stderr) => {
                    if (error) {
                        console.error("❌ Backup error:", stderr);
                        reject(error);
                    } else {
                        console.log("✅ Backup completed successfully at", backupDir);
                        resolve(stdout);
                    }
                }
            );
        });
    } catch (error) {
        console.error("❌ Backup failed:", error.message);
    }
};



// To calculate next review date
const computeNextReviewDate = (lastReviewedDate, reviewFrequency) => {
    if (!lastReviewedDate) return null;

    const date = new Date(lastReviewedDate);

    switch (reviewFrequency) {
        case "MONTHLY":
            date.setMonth(date.getMonth() + 1);
            break;
        case "QUARTERLY":
            date.setMonth(date.getMonth() + 3);
            break;
        case "HALF_YEARLY":
            date.setMonth(date.getMonth() + 6);
            break;
        case "ANNUALLY":
            date.setFullYear(date.getFullYear() + 1);
            break;
        case "AS_NEEDED":
        default:
            return null;
    }

    return date;
};


// CRON JOB FUNCTION
export const runNextReviewDateCron = async () => {
    console.log("Cron Started: Updating nextReviewDate...");

    try {
        const compliances = await ComplianceModel.find({
            isActive: true,
            isDeleted: false,
            lastReviewedDate: { $exists: true, $ne: null }
        });

        let updatedCount = 0;

        const tasks = compliances.map(async (c) => {
            const newNextDate = computeNextReviewDate(
                c.lastReviewedDate,
                c.reviewFrequency
            );

            if (!newNextDate) return;

            const currentNext = c.nextReviewDate
                ? new Date(c.nextReviewDate).getTime()
                : null;

            // If next date changed, update via updateOne() (no schema validation)
            if (!currentNext || currentNext !== newNextDate.getTime()) {
                await ComplianceModel.updateOne(
                    { _id: c._id },
                    { $set: { nextReviewDate: newNextDate } },
                    { runValidators: false }   // 🚀 IMPORTANT FIX
                );

                updatedCount++;
            }
        });

        await Promise.all(tasks);

        console.log(`Cron Completed: ${updatedCount} records updated`);

        return { success: true, updated: updatedCount };

    } catch (error) {
        console.error("❌ Cron Error updating nextReviewDate:", error);
        return { success: false, error: error.message };
    }
};


// Auto close tickets if no chat for 30 days

export const autoCloseInactiveTickets = async () => {
    try {
        console.log("Running auto-close inactive tickets cron...");

        const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
        const now = new Date();

        const tickets = await SupportTicket.find({
            status: { $ne: "CLOSED" },
            chatDetails: { $exists: true, $ne: [] }
        });

        let closedCount = 0;

        for (const ticket of tickets) {
            const lastChat =
                ticket.chatDetails[ticket.chatDetails.length - 1];

            if (!lastChat?.addedAt) continue;

            const diff = now - new Date(lastChat.addedAt);

            if (diff >= THIRTY_DAYS) {
                await SupportTicket.updateOne(
                    { _id: ticket._id },
                    {
                        $set: {
                            status: "CLOSED",
                            closedAt: new Date(),
                            closedReason: "Auto closed after 30 days of inactivity"
                        }
                    }
                );

                closedCount++;
                console.log(`Ticket auto-closed: ${ticket._id}`);
            }
        }

        console.log(`Auto-close completed. Total closed: ${closedCount}`);
    } catch (error) {
        console.error("Auto-close ticket cron error:", error.message);
    }
};


export const testBulls = async () => {
    try {
        console.log("bull jobs working");
    } catch (error) {
        console.error("[EMAIL-CRON ERROR]", error.message);
    }
};

export const loanStatusEmailCron = async () => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);

        console.log("[EMAIL-CRON] Started");

        const loans = await LoanModel.find({
            status: { $in: ["ACTIVE", "OVERDUE", "NPA"] },
            isWrittenOff: { $ne: true },
            isSettled: { $ne: true },
        }).populate("customerId");

        console.log("[EMAIL-CRON] Loans fetched:", loans.length);

        for (const loan of loans) {
            try {
                if (!loan.customerId?.email || !loan.nextDueDate) {
                    console.log("[SKIP] Missing email or dueDate", loan.loanNumber);
                    continue;
                }

                const dueDate = new Date(loan.nextDueDate);
                dueDate.setHours(0, 0, 0, 0);

                let statusToSend = null;

                // 🔴 NPA
                if (loan.status === "NPA") {
                    statusToSend = "NPA";
                }

                // 🟠 NPA WARNING
                else if (loan.dpd >= 75 && loan.dpd < 90) {
                    statusToSend = "NPA_WARNING";
                }

                // 🔴 OVERDUE (past due date)
                else if (dueDate < today) {
                    statusToSend = "OVERDUE";
                }

                // 🟡 UPCOMING OVERDUE (due tomorrow)
                else if (dueDate.getTime() === tomorrow.getTime()) {
                    statusToSend = "UPCOMING_OVERDUE";
                }

                if (!statusToSend) {
                    console.log("[NO MAIL]", loan.loanNumber);
                    continue;
                }

                // ✅ ONLY TEMPLATE FUNCTION USED
                const mailPayload = sendLoanStatusMail({
                    to: loan.customerId.email,
                    name: loan.customerId.fullName,
                    loanNumber: loan.loanNumber,
                    dpd: loan.dpd || 0,
                    status: statusToSend,
                    dueAmount: loan.totalRepayment,
                    dueDate: dueDate.toDateString(),
                });

                // ✅ SMTP SEND (required)
                await sendEmail(mailPayload);

                console.log("[MAIL SENT]", {
                    loan: loan.loanNumber,
                    type: statusToSend,
                    email: loan.customerId.email,
                });

            } catch (err) {
                console.error(
                    "[MAIL FAILED]",
                    loan.loanNumber,
                    err.message
                );
            }
        }

        console.log("[EMAIL-CRON] Completed");

    } catch (error) {
        console.error("[EMAIL-CRON ERROR]", error.message);
    }
};

/**
 * Mark stale user journeys as ABANDONED for drop-off analytics
 * Journeys with no activity for 30+ minutes that are not completed/converted
 */
export const markStaleJourneysAsAbandoned = async () => {
    try {
        console.log("🔍 Running stale journey abandonment check...");

        const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);

        // Find stale journeys that are not completed or already abandoned
        const result = await UserJourneyModel.updateMany(
            {
                lastActivityAt: { $lt: thirtyMinutesAgo },
                journeyStatus: { $in: ['STARTED', 'IN_PROGRESS'] },
                isConverted: { $ne: true }
            },
            [
                {
                    $set: {
                        journeyStatus: 'ABANDONED',
                        dropOffStep: { $ifNull: ['$currentStep', { $ifNull: ['$highestStepReached', 1] }] },
                        'outcomeDetails.finalStatus': 'ABANDONED',
                        'outcomeDetails.abandonmentReason': 'TOO_LONG',
                        'outcomeDetails.timeToOutcomeMinutes': {
                            $round: [{ $divide: [{ $ifNull: ['$totalTimeSpent', 0] }, 60] }, 0]
                        }
                    }
                }
            ]
        );

        if (result.modifiedCount > 0) {
            console.log(`✅ Marked ${result.modifiedCount} stale journeys as ABANDONED`);
        } else {
            console.log("ℹ️ No stale journeys to mark as abandoned");
        }

        return { success: true, abandoned: result.modifiedCount };

    } catch (error) {
        console.error("❌ Error marking stale journeys:", error.message);
        return { success: false, error: error.message };
    }
};

const cronJobsRunFunction = () => {

    // cron.schedule('1 0 * * *', async () => {
    //     console.log('🕐 Running daily loan maintenance...');
    //     await dailyLoanMaintenance();
    // });

    // cron.schedule(
    //     '0 9,18 * * *',
    //         //  '* * * * *',
    //     async () => {
    //         console.log('⏱️ Cron running: Loan status email (2 times daily)');
    //         await loanStatusEmailCron();
    //     },
    //     {
    //         timezone: 'Asia/Kolkata',
    //     }
    // );




    // ================= AUTO CLOSE TICKETS =================
    // cron.schedule("1 0 * * *", async () => {
    //     console.log("🕐 Running daily auto-close ticket cron...");
    //     await autoCloseInactiveTickets();
    // });


    //for dbdump
    // cron.schedule('1 0 * * *', async () => {
    //     console.log('🕐 Running daily backup...');
    //     await backupDatabase();
    // });

    // cron.schedule('*/30 * * * * *', async () => {
    //     console.log('🕐 Running backup every 30 seconds...');
    //     await backupDatabase();
    // });

    // cron.schedule("1 0 * * *", async () => {
    //     console.log('🕐 Running daily for nextReviewDate ...');
    //     await runNextReviewDateCron();
    // });



    // cron.schedule('* * * * *', async () => {
    //     console.log('🕐 Cron job running every minute:', new Date().toLocaleString());

    //     try {
    //         // 👇 Your function or logic here
    //         await dailyLoanMaintenance();
    //         console.log('✅ Loan maintenance executed successfully\n');
    //     } catch (error) {
    //         console.error('❌ Error in cron job:', error.message, '\n');
    //     }
    // });


    // Disbursement status check - Poll Razorpay for pending disbursements every 2 minutes
    // This catches missed webhooks and ensures disbursements are processed
    cron.schedule('*/2 * * * *', async () => {
        console.log('⏱️ Running disbursement status check every 2 minutes...');
        await disbursementStatusCheck();
    });

    // Reconcile orphaned disbursements every 5 minutes
    // Finds applications where payout was made but transaction ID wasn't saved (server crash, network timeout)
    cron.schedule('*/5 * * * *', async () => {
        console.log('🔄 Running orphaned disbursement reconciliation every 5 minutes...');
        await reconcileOrphanedDisbursements();
    });

    // cron.schedule('*/1 * * * *', async () => {
    //     console.log('⏱️ Running razorpay payin status every 1 minute...');
    //     await razorPayPayinStatuses()
    // });

    cron.schedule('*/2 * * * *', async () => {
        console.log('⏱️ Running KYCBlockedForDPD7 every 2 minutes...');
        await KYCBlockedForDPD7();
    });

    cron.schedule('*/1 * * * *', async () => {
        console.log('⏱️ Running late charges loan every 1 minute...');
        await lateChargesCalculation();
    });

    // Mark stale user journeys as ABANDONED every 5 minutes (for drop-off analytics)
    cron.schedule('*/5 * * * *', async () => {
        console.log('⏱️ Running stale journey abandonment check every 5 minutes...');
        await markStaleJourneysAsAbandoned();
    });
}




export default cronJobsRunFunction;
