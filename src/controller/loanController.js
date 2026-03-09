import { ApplicationModel } from "../model/applicationModel.js";
import { LoanModel } from "../model/loanModel.js";
import { PaymentModel } from "../model/paymentModel.js";
import { CustomerModel } from "../model/customerModel.js";
import { documentsUpload } from "../utils/documentUpload.js";
import { CollectionActivityModel } from "../model/collectionActivityModel.js";
import mongoose from "mongoose";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { sendLoanStatusNotification } from "../services/loanNotificationService.js";
import { subscriptionSyncService } from "../services/razorpay/subscriptionSyncService.js";
import { UserModel } from "../model/userModel.js";

import { Parser } from "json2csv";

/**
 * Find and report duplicate loans by applicationId
 * GET /api/loans/duplicates
 * @access Admin, CEO only
 */
export const findDuplicateLoans = async (req, res) => {
    try {
        const { cleanup } = req.query;

        const duplicates = await LoanModel.aggregate([
            { $match: { applicationId: { $ne: null }, isDeleted: { $ne: true } } },
            {
                $group: {
                    _id: "$applicationId",
                    count: { $sum: 1 },
                    loans: { $push: { loanId: "$_id", loanNumber: "$loanNumber", status: "$status", createdAt: "$createdAt", outstandingAmount: "$totalOutstanding" } }
                }
            },
            { $match: { count: { $gt: 1 } } },
            { $sort: { count: -1 } }
        ]);

        if (duplicates.length === 0) {
            return res.status(200).json({ success: true, message: "No duplicate loans found", data: { duplicateCount: 0, duplicates: [] } });
        }

        let cleanedCount = 0;
        if (cleanup === 'true') {
            for (const dup of duplicates) {
                const sortedLoans = dup.loans.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
                const toDelete = sortedLoans.slice(1).map(l => l.loanId);
                if (toDelete.length > 0) {
                    await LoanModel.updateMany({ _id: { $in: toDelete } }, { $set: { isDeleted: true, deletedAt: new Date(), deletedReason: "Duplicate loan cleanup" } });
                    cleanedCount += toDelete.length;
                }
            }
        }

        return res.status(200).json({
            success: true,
            message: cleanup === 'true' ? `Found ${duplicates.length} duplicate sets, cleaned ${cleanedCount} duplicate loans` : `Found ${duplicates.length} application(s) with duplicate loans`,
            data: { duplicateCount: duplicates.length, totalDuplicateLoans: duplicates.reduce((sum, d) => sum + d.count - 1, 0), cleanedCount: cleanup === 'true' ? cleanedCount : null, duplicates: duplicates.map(d => ({ applicationId: d._id, loanCount: d.count, loans: d.loans })) }
        });
    } catch (error) {
        console.error("❌ Error finding duplicate loans:", error);
        return res.status(500).json({ success: false, message: error.message || "Internal server error" });
    }
};


/**
 * Get loans for authenticated customer (for landing page payments)
 * GET /api/loans/my-loans
 * @access Customer only
 */
export const getMyLoans = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;

        if (!userId) {
            return res.status(400).json({ success: false, message: "User ID is required" });
        }

        if (role !== "CUSTOMER") {
            return res.status(403).json({ success: false, message: "This endpoint is for customers only" });
        }

        // Find payable loans
        // const loans = await LoanModel.find({
        //     customerId: userId,
        //     status: { $in: ["ACTIVE", "DISBURSED", "OVERDUE", "NPA"] },
        //     isDeleted: { $ne: true }
        // })
        //     .select("loanNumber applicationId principalAmount disbursementAmount totalOutstanding interestRate tenure tenureUnit emiAmount totalRepayment lateCharges lateChargesOutstanding status dpd createdAt nextDueDate firstDueDate maturityDate")
        //     .sort({ createdAt: -1 })
        //     .lean();

        const [loans, disbursedAppsWithoutLoans] = await Promise.all([
            LoanModel.find({
                customerId: userId,
                status: { $in: ["ACTIVE", "DISBURSED", "OVERDUE", "NPA"] },
                isDeleted: { $ne: true },
            })
                .select(
                    "loanNumber applicationId principalAmount disbursementAmount totalOutstanding interestRate tenure tenureUnit emiAmount totalRepayment lateCharges lateChargesOutstanding status dpd createdAt nextDueDate firstDueDate maturityDate",
                )
                .sort({ createdAt: -1 })
                .lean(),
            ApplicationModel.find({
                customerId: userId,
                disbursementStatus: { $in: ["SUCCESS", "COMPLETED"] },
                loanId: { $exists: false },
                status: { $nin: ["REJECTED", "CANCELLED", "EXPIRED"] },
            })
                .select(
                    "applicationNumber approvedLoanAmount tenure totalRepayment netDisbursalAmount createdAt disbursementCompletedAt",
                )
                .lean(),
        ]);

        // Deduplicate by applicationId (keep most recent)
        const loansByApp = {};
        for (const loan of loans) {
            const appId = loan.applicationId?.toString() || loan._id.toString();
            if (!loansByApp[appId] || new Date(loan.createdAt) > new Date(loansByApp[appId].createdAt)) {
                loansByApp[appId] = loan;
            }
        }
        const deduplicatedLoans = Object.values(loansByApp);

        // Check for disbursed applications without loans
        // const disbursedAppsWithoutLoans = await ApplicationModel.find({
        //     customerId: userId,
        //     disbursementStatus: { $in: ["SUCCESS", "COMPLETED"] },
        //     loanId: { $exists: false },
        //     status: { $nin: ["REJECTED", "CANCELLED", "EXPIRED"] }
        // }).select("applicationNumber approvedLoanAmount tenure totalRepayment netDisbursalAmount createdAt disbursementCompletedAt").lean();

        // Transform loans
        const transformedLoans = deduplicatedLoans.map(loan => ({
            id: loan._id.toString(),
            loanNumber: loan.loanNumber,
            loanType: "Personal Loan",
            requestedAmount: loan.principalAmount,
            approvedAmount: loan.principalAmount,
            disbursedAmount: loan.disbursementAmount,
            outstandingAmount: loan.totalOutstanding || loan.totalRepayment,
            interestRate: loan.interestRate,
            tenure: loan.tenure,
            emiAmount: loan.emiAmount || loan.totalRepayment,
            emi: loan.emiAmount || loan.totalRepayment,
            lateCharges: loan.lateCharges || 0,
            lateChargesOutstanding: loan.lateChargesOutstanding || 0,
            status: loan.status,
            applicationDate: loan.createdAt,
            disbursementDate: loan.createdAt,
            nextDueDate: loan.nextDueDate,
            nextPaymentDate: loan.nextDueDate,
            dpd: loan.dpd || 0,
            source: "loan"
        }));

        // Transform apps without loans (fallback)
        const transformedApps = disbursedAppsWithoutLoans.map(app => ({
            id: app._id.toString(),
            loanNumber: app.applicationNumber,
            loanType: "Personal Loan",
            requestedAmount: app.approvedLoanAmount,
            approvedAmount: app.approvedLoanAmount,
            disbursedAmount: app.netDisbursalAmount,
            outstandingAmount: app.totalRepayment,
            interestRate: 1,
            tenure: app.tenure,
            emiAmount: app.totalRepayment,
            emi: app.totalRepayment,
            status: "DISBURSED",
            applicationDate: app.createdAt,
            disbursementDate: app.disbursementCompletedAt || app.createdAt,
            nextDueDate: null,
            nextPaymentDate: null,
            dpd: 0,
            source: "application"
        }));

        return res.status(200).json({
            success: true,
            message: "Loans fetched successfully",
            data: [...transformedLoans, ...transformedApps],
            meta: { loansCount: transformedLoans.length, appsWithoutLoansCount: transformedApps.length }
        });

    } catch (error) {
        console.error("❌ Error fetching customer loans:", error);
        return res.status(500).json({ success: false, message: error.message || "Internal server error" });
    }
};


// export const getAllLoans = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         let { page = 1, limit = 10, search, status, collectionPriority, customerId, dpd } = req.query;

//         if (!userId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID is required",
//             });
//         }

//         page = parseInt(page);
//         limit = parseInt(limit);
//         const skip = (page - 1) * limit;

//         // ===== Filters =====
//         let filters = role === "CUSTOMER" ? { customerId: userId } : {};

//         if (status) filters.status = status;
//         if (customerId) filters.customerId = customerId;
//         if (collectionPriority) filters.collectionPriority = collectionPriority;

//         // if (dpd) filters.dpd = dpd;

//         // ===== Search =====
//         if (search) {
//             const searchRegex = new RegExp(search, "i");

//             // Step 1: Find matching customers
//             const matchedCustomers = await CustomerModel.find({
//                 $or: [
//                     { fullName: searchRegex },
//                     { mobile: searchRegex },
//                     { email: searchRegex },
//                     { customerUniqueId: searchRegex },
//                 ],
//             }).select("_id");

//             const customerIds = matchedCustomers.map((c) => c._id);

//             // Step 2: Combine loan + customer search
//             filters.$or = [
//                 { loanNumber: searchRegex },
//                 { customerId: { $in: customerIds } },
//             ];
//         }

//         const selectFields =
//             "loanNumber customerId principalAmount interestRate tenure tenureUnit emiAmount totalRepayment disbursementAmount status dpd createdAt nextDueDate";

//         // ===== DPD Sort =====
//         let sortCondition = { createdAt: -1 };

//         if (dpd) {
//             const dpdSort = dpd.toLowerCase();

//             // Add dpd filter only if sorting is applied
//             filters.dpd = { $gt: 0 };

//             if (dpdSort === "asc") {
//                 sortCondition = { dpd: 1 };
//             } else if (dpdSort === "desc") {
//                 sortCondition = { dpd: -1 };
//             }
//         }

//         // ===== Fetch Data =====
//         const [loans, totalCount] = await Promise.all([
//             LoanModel.find(filters)
//                 .select(selectFields)
//                 .sort(sortCondition)
//                 .skip(skip)
//                 .limit(limit)
//                 .populate({
//                     path: "customerId",
//                     select: "fullName email mobile customerUniqueId",
//                 })
//                 .populate({
//                     path: "assignedTo",
//                     select: "fullName email mobile",
//                 }).sort({ createdAt: -1 })
//                 .lean(),
//             LoanModel.countDocuments(filters),
//         ]);

//         const finalData = dpd ? (loans.length ? loans : []) : loans;
//         const totalPages = Math.ceil(totalCount / limit);

//         return res.status(200).json({
//             success: true,
//             message: "Loans fetched successfully",
//             pagination: {
//                 total: totalCount,
//                 totalPages,
//                 page,
//                 limit,
//             },
//             data: finalData,
//         });
//     } catch (error) {
//         console.error("❌ Error fetching loans:", error);
//         return res.status(500).json({
//             success: false,
//             message: error.message || "Internal server error",
//             error:
//                 process.env.NODE_ENV === "development" ? error.stack : undefined,
//         });
//     }
// };

export const getAllLoans = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        let { page = 1, limit = 10, search, status, collectionPriority, customerId, dpd, startDate, endDate } = req.query;

        if (!userId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID is required",
            });
        }

        page = parseInt(page);
        limit = parseInt(limit);
        const skip = (page - 1) * limit;

        // ===== Filters =====
        let filters = role === "CUSTOMER" ? { customerId: userId, isDeleted: { $ne: true } } : { isDeleted: { $ne: true } };

        if (status) filters.status = status;
        if (customerId) filters.customerId = customerId;
        if (collectionPriority) filters.collectionPriority = collectionPriority;

        // ===== Date Range Filter (Frontend sends IST dates, DB stores UTC) =====
        if (startDate || endDate) {
            filters.nextDueDate = {};
            if (startDate) {
                // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                filters.nextDueDate.$gte = startUTC;
            }
            if (endDate) {
                // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                filters.nextDueDate.$lte = endUTC;
            }
        }

        // if (dpd) filters.dpd = dpd;

        // ===== Search =====
        if (search) {
            const searchRegex = new RegExp(search, "i");

            // Step 1: Find matching customers
            const matchedCustomers = await CustomerModel.find({
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                    { email: searchRegex },
                    { customerUniqueId: searchRegex },
                ],
            }).select("_id").lean();

            const customerIds = matchedCustomers.map((c) => c._id);

            // Step 2: Combine loan + customer search
            filters.$or = [
                { loanNumber: searchRegex },
                { customerId: { $in: customerIds } },
            ];
        }

        const selectFields =
            "loanNumber customerId principalAmount interestRate tenure tenureUnit emiAmount lateCharges lateChargeInterest totalRepayment disbursementAmount status dpd createdAt nextDueDate totalInterest";

        // ===== DPD Sort =====
        let sortCondition = { createdAt: -1 };

        if (dpd) {
            const dpdSort = dpd.toLowerCase();

            // Add dpd filter only if sorting is applied
            filters.dpd = { $gt: 0 };

            if (dpdSort === "asc") {
                sortCondition = { dpd: 1 };
            } else if (dpdSort === "desc") {
                sortCondition = { dpd: -1 };
            }
        }

        // ===== Fetch Data =====
        const [loans, totalCount] = await Promise.all([
            LoanModel.find(filters)
                .select(selectFields)
                .sort(sortCondition)
                .skip(skip)
                .limit(limit)
                .populate({
                    path: "customerId",
                    select: "fullName email mobile customerUniqueId",
                })
                .populate({
                    path: "assignedTo",
                    select: "fullName email mobile",
                }).sort({ createdAt: -1 })
                .lean(),
            LoanModel.countDocuments(filters),
        ]);

        const finalData = dpd ? (loans.length ? loans : []) : loans;
        const totalPages = Math.ceil(totalCount / limit);

        return res.status(200).json({
            success: true,
            message: "Loans fetched successfully",
            pagination: {
                total: totalCount,
                totalPages,
                page,
                limit,
            },
            data: finalData,
        });
    } catch (error) {
        console.error("❌ Error fetching loans:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
            error:
                process.env.NODE_ENV === "development" ? error.stack : undefined,
        });
    }
};


export const getLoanDetails = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        const { loanId } = req.params;

        if (!loanId) {
            return res.status(400).json({
                success: false,
                message: "Loan ID is required",
            });
        }

        let filters = {
            isDeleted: { $ne: true }
        };

        if (role === "CUSTOMER") {
            filters.customerId = userId;
        }

        if (mongoose.Types.ObjectId.isValid(loanId)) {
            filters.$or = [{ _id: new mongoose.Types.ObjectId(loanId) }, { loanNumber: loanId }];
        } else {
            filters.loanNumber = loanId;
        }

        const populateFields = [
            { path: "customerId", select: "fullName email mobile panCard aadhaarNumber" },
            { path: "createdBy", select: "fullName email mobile" },
            { path: "collectionAgent", select: "fullName email mobile" },
            { path: "settlementId", select: "waiverAmount waiverPercentage settlementAmount totalOutstanding settlementType status" },
            {
                path: "paymentHistory",
                select: "payinNumber applicationId paymentDate amount paymentMode transactionId receiptNumber utrNumber status createdAt",
                options: { sort: { createdAt: -1 } } // Sort by createdAt descending (latest first)
            },
            {
                path: "documents",
                select: "documentNumber documentType s3URL status uploadedAt verified verifiedAt",
                options: { sort: { createdAt: -1 } }
            },
        ];

        let loan = await LoanModel.findOne(filters).populate(populateFields).lean();

        if (loan?.customerId) {
            const pan = loan.customerId.panCard || "";
            const aadhaar = loan.customerId.aadhaarNumber || "";

            loan.customerId.panCard = pan
                ? `XXXXXX${pan.slice(-4)}`
                : null;

            loan.customerId.aadhaarNumber = aadhaar
                ? `XXXXXXXX${aadhaar.slice(-4)}`
                : null;
        }

        if (!loan) {
            return res.status(404).json({
                success: false,
                message: "Loan not found",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Loan details fetched successfully",
            data: loan,
        });
    } catch (error) {
        console.error("❌ Error fetching loan details:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
        });
    }
};




export const updateLoanNotes = async (req, res) => {
    try {
        const { _id: userId } = req.user;
        const { loanId } = req.params;
        const { internalNotes } = req.body;

        if (!loanId) {
            return res.status(400).json({ success: false, message: "Loan ID is required" });
        }

        if (!internalNotes) {
            return res.status(400).json({ success: false, message: "Internal notes are required" });
        }

        const notesArray = Array.isArray(internalNotes) ? internalNotes : [internalNotes];

        const formattedNotes = notesArray.map(note => ({
            ...note,
            addedAt: new Date(),
            addedBy: userId
        }));

        // 1️⃣ Push new notes
        const updatedLoan = await LoanModel.findByIdAndUpdate(
            loanId,
            {
                $push: { internalNotes: { $each: formattedNotes } },
                $set: { lastModifiedBy: userId, updatedAt: new Date() }
            },
            { new: true }
        );

        if (!updatedLoan) {
            return res.status(404).json({ success: false, message: "Loan not found" });
        }

        // ---------- COMMUNICATION STATUS LOGIC ----------

        const normalizeText = (text = "") =>
            text
                .toLowerCase()
                .replace(/[^\w\s]/gi, "")
                .replace(/[_\-]/g, " ")
                .replace(/\s+/g, " ")
                .trim();

        // ❌ Failure patterns
        const NOT_CONNECTED_PATTERNS = [
            /not\s*connect/,
            /not\s*reach/,
            /call\s*failed/,
            /unable\s*to\s*reach/,
            /no\s*response/,
            /switched\s*off/,
            /out\s*of\s*coverage/,
            /number\s*busy/,
            /not\s*connet/,
            /not\s*conect/,
            /^nc$/,                  // nc, NC
            /\bnc\b/


        ];

        // ✅ Success patterns
        const CONNECTED_PATTERNS = [
            /^connected$/,
            /^connect$/,
            /spoke\s*to/,
            /talked\s*to/,
            /answered/,
            /promise\s*to\s*pay/
        ];

        const detectIntent = (note) => {
            const text = normalizeText(note);

            if (CONNECTED_PATTERNS.some(r => r.test(text))) return "CONNECTED";
            if (NOT_CONNECTED_PATTERNS.some(r => r.test(text))) return "NOT_CONNECTED";
            return "UNKNOWN";
        };

        const intents = updatedLoan.internalNotes.map(n => detectIntent(n.note));
        const lastIntent = intents[intents.length - 1];
        const lastThree = intents.slice(-3);

        let communicationStatusToUpdate = null;

        // ✅ Rule 1: Single CONNECTED note
        if (lastIntent === "CONNECTED") {
            communicationStatusToUpdate = "CONNECTED";
        }

        // ❌ Rule 2: 3 continuous NOT_CONNECTED
        else if (
            lastThree.length === 3 &&
            lastThree.every(i => i === "NOT_CONNECTED")
        ) {
            communicationStatusToUpdate = "NOT_CONNECTED";
        }

        // Update loan if needed
        if (communicationStatusToUpdate) {
            await LoanModel.updateOne(
                { _id: loanId },
                {
                    $set: {
                        communicationStatus: communicationStatusToUpdate,
                        lastContactedAt: new Date()
                    }
                }
            );
        }

        return res.status(200).json({
            success: true,
            message: "Notes added successfully",
            data: {
                loanId: updatedLoan._id,
                communicationStatus: communicationStatusToUpdate || updatedLoan.communicationStatus
            }
        });

    } catch (error) {
        console.error("❌ Error updating loan notes:", error);
        return res.status(500).json({
            success: false,
            message: "Server error while updating loan notes"
        });
    }
};



export const getLoanCalculations = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;

        const filters = { isDeleted: { $ne: true } };
        if (role === "CUSTOMER") filters.customerId = userId;

        const statuses = ["ACTIVE", "OVERDUE", "NPA", "CLOSED", "WRITTEN_OFF", "PENDING"];

        const results = await LoanModel.aggregate([
            { $match: filters },
            {
                $group: {
                    _id: "$status",
                    totalLoanAmount: { $sum: { $ifNull: ["$principalAmount", 0] } },
                    totalInterest: { $sum: { $ifNull: ["$totalInterest", 0] } },
                    principalOutstanding: { $sum: { $ifNull: ["$principalOutstanding", 0] } },
                    interestOutstanding: { $sum: { $ifNull: ["$interestOutstanding", 0] } },
                    lateChargesOutstanding: { $sum: { $ifNull: ["$lateChargesOutstanding", 0] } },
                    totalOutstanding: { $sum: { $ifNull: ["$totalOutstanding", 0] } },
                    totalCount: { $sum: 1 },
                },
            },
        ]);

        // Build summary with all statuses included
        const summary = {};
        for (const status of statuses) {
            const found = results.find(r => r._id === status);
            summary[status] = {
                totalLoanAmount: found?.totalLoanAmount || 0,
                totalInterest: found?.totalInterest || 0,
                totalCount: found?.totalCount || 0,
                totalOutstanding: found?.totalOutstanding || 0,
                principalOutstanding: found?.principalOutstanding || 0,
                interestOutstanding: found?.interestOutstanding || 0,
                lateChargesOutstanding: found?.lateChargesOutstanding || 0,
            };
        }

        return res.status(200).json({
            success: true,
            message: "Loan calculation fetched successfully",
            data: summary,
        });
    } catch (error) {
        console.error("❌ Error in getLoanCalculations:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message,
        });
    }
};



const generateEMISchedule = (loanAmount, interestRate, tenure, disbursementDate) => {
    const monthlyRate = interestRate / (12 * 100);
    const emiAmount = (loanAmount * monthlyRate * Math.pow(1 + monthlyRate, tenure)) /
        (Math.pow(1 + monthlyRate, tenure) - 1);

    const schedule = [];
    let balance = loanAmount;
    let currentDate = new Date(disbursementDate);

    for (let i = 1; i <= tenure; i++) {
        currentDate.setMonth(currentDate.getMonth() + 1);

        const interest = balance * monthlyRate;
        const principal = emiAmount - interest;
        balance = Math.max(0, balance - principal);

        schedule.push({
            installmentNo: i,
            dueDate: new Date(currentDate),
            emiAmount: Math.round(emiAmount),
            principal: Math.round(principal),
            interest: Math.round(interest),
            totalDue: Math.round(emiAmount),
            balance: Math.round(balance),
            status: "Pending",
            paidAmount: 0,
            lateCharges: 0
        });
    }

    return { schedule, emiAmount: Math.round(emiAmount) };
};

export const createLoanFromApplication = async (req, res) => {
    try {
        const { _id: userId } = req.user;
        const {
            applicationId,
            disbursementAmount,
            interestRate,
            processingFee = 0,
            disbursementMode = "NEFT",
            disbursementTransactionId,
            disbursementUTR
        } = req.body;

        const application = await ApplicationModel.findById(applicationId)
            .populate('customerId', 'fullName status mobile email loanAmount');

        if (!application) {
            return res.status(404).json({
                success: false,
                message: "Application not found"
            });
        }

        if (application.status !== "APPROVED") {
            return res.status(400).json({
                success: false,
                message: "Application must be approved before loan creation"
            });
        }


        const existingLoan = await LoanModel.findOne({ applicationId });
        if (existingLoan) {
            return res.status(400).json({
                success: false,
                message: "Loan already exists for this application"
            });
        }

        const currentYear = new Date().getFullYear();
        const loanNumber = `LN${currentYear}${Date.now()}`;

        const finalDisbursementAmount = disbursementAmount || application?.approvedLoanAmount || application?.requestedLoanAmount;
        const finalInterestRate = interestRate || 18;
        const tenure = application.tenure;

        const { schedule, emiAmount } = generateEMISchedule(
            finalDisbursementAmount,
            finalInterestRate,
            tenure,
            new Date()
        );

        const totalRepayment = emiAmount * tenure;
        const netDisbursement = finalDisbursementAmount - processingFee;

        const loanData = {
            loanNumber,
            applicationId: application._id,
            customerId: application.customerId,
            productName: application.productName || "Personal Loan",
            principalAmount: finalDisbursementAmount,
            interestRate: finalInterestRate,
            tenure: tenure,
            tenureUnit: "months",
            emiAmount: emiAmount,
            numberOfEMIs: tenure,
            repaymentType: "MONTHLY",
            totalRepayment: totalRepayment,
            disbursementAmount: netDisbursement,
            disbursementDate: new Date(),
            disbursementMode,
            disbursementTransactionId,
            disbursementUTR,
            maturityDate: schedule[schedule.length - 1].dueDate,
            firstDueDate: schedule[0].dueDate,
            nextDueDate: schedule[0].dueDate,
            principalOutstanding: finalDisbursementAmount,
            interestOutstanding: totalRepayment - finalDisbursementAmount,
            totalOutstanding: totalRepayment,
            status: "ACTIVE",
            dpd: 0,
            dpdBucket: "0",
            schedule: schedule,
            paymentBehavior: {
                totalEMIsPaid: 0,
                totalEMIsMissed: 0,
                onTimePayments: 0,
                latePayments: 0,
                bounceCount: 0,
                partialPaymentCount: 0
            },
            createdBy: userId,
            branch: application.branch || "HEAD_OFFICE",
            isSubmit: true
        };

        const loan = await LoanModel.create(loanData);

        // ADDED - Increment activeLoanCount in CustomerModel
        const foundCustomer = await CustomerModel.findByIdAndUpdate(
            application.customerId,
            { $inc: { activeLoanCount: 1 } }
        );

        const updatedApplication = await ApplicationModel.findByIdAndUpdate(applicationId, {
            status: "DISBURSED",
            disbursementDate: new Date(),
            disbursementAmount: netDisbursement,
            disbursementTransactionId,
            disbursementUTR,
            lastModifiedBy: userId
        });

        // Send notifications for loan activation
        try {
            // Send loan active notification (Email + WhatsApp)
            await sendLoanStatusNotification(loan._id, 'Active', {
                disbursementAmount: netDisbursement
            });
        } catch (notifError) {
            console.error("[LoanController] Notification error:", notifError.message);
        }

        return res.status(201).json({
            success: true,
            message: "Loan created successfully and disbursement completed",
            data: {
                loanId: loan._id,
                loanNumber: loan.loanNumber,
                customerId: loan.customerId,
                principalAmount: loan.principalAmount,
                interestRate: loan.interestRate,
                tenure: loan.tenure,
                emiAmount: loan.emiAmount,
                totalRepayment: loan.totalRepayment,
                disbursementAmount: loan.disbursementAmount,
                firstDueDate: loan.firstDueDate,
                maturityDate: loan.maturityDate,
                status: loan.status,
                totalEMIs: loan.numberOfEMIs
            }
        });

    } catch (error) {
        console.error("❌ Error creating loan:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};


export const recordEMIPayment = async (req, res) => {
    try {
        const { _id: userId } = req.user;
        const {
            loanId,
            amount,
            paymentMode,
            transactionId,
            paymentDate,
            utrNumber,
            chequeNumber,
            chequeDate,
            remarks
        } = req.body;

        // Validate loan exists
        const loan = await LoanModel.findById(loanId)
            .populate('customerId', 'fullName mobile email');

        if (!loan) {
            return res.status(404).json({
                success: false,
                message: "Loan not found"
            });
        }

        if (loan.status === "CLOSED") {
            return res.status(400).json({
                success: false,
                message: "Cannot record payment for closed loan"
            });
        }

        // Generate payment ID
        const paymentId = `PAY${Date.now()}${Math.floor(Math.random() * 1000)}`;

        // Calculate allocation (FIFO: Late Charges > Interest > Principal)
        const allocation = {
            lateCharges: 0,
            interest: 0,
            principal: 0,
            otherCharges: 0
        };

        let remainingAmount = amount;
        let totalLateCharges = 0;

        // Calculate total late charges from overdue EMIs
        loan.schedule.forEach(emi => {
            if (emi.status === "Overdue") {
                totalLateCharges += emi.lateCharges || 0;
            }
        });

        // Allocate payment
        if (totalLateCharges > 0 && remainingAmount > 0) {
            allocation.lateCharges = Math.min(remainingAmount, totalLateCharges);
            remainingAmount -= allocation.lateCharges;
        }

        if (remainingAmount > 0) {
            allocation.interest = Math.min(remainingAmount, loan.interestOutstanding);
            remainingAmount -= allocation.interest;
        }

        if (remainingAmount > 0) {
            allocation.principal = Math.min(remainingAmount, loan.principalOutstanding);
            remainingAmount -= allocation.principal;
        }

        // Create payment record
        const payment = await PaymentModel.create({
            paymentId,
            loanId: loan._id,
            customerId: loan.customerId,
            applicationId: loan.applicationId,
            paymentDate: paymentDate ? new Date(paymentDate) : new Date(),
            amount: amount,
            paymentMode,
            paymentType: "EMI",
            transactionId,
            utrNumber,
            chequeNumber,
            chequeDate: chequeDate ? new Date(chequeDate) : undefined,
            allocation,
            recordedBy: userId,
            branch: loan.branch,
            remarks,
            status: "Success"
        });

        let updatedSchedule = [...loan.schedule];
        let paidAmount = amount;

        // Update EMI schedule
        for (let i = 0; i < updatedSchedule.length && paidAmount > 0; i++) {
            let emi = updatedSchedule[i];

            if (emi.status === "Pending" || emi.status === "Partially Paid" || emi.status === "Overdue") {
                const emiDue = emi.totalDue - emi.paidAmount;
                const payForThisEMI = Math.min(paidAmount, emiDue);

                emi.paidAmount += payForThisEMI;
                paidAmount -= payForThisEMI;

                if (emi.paidAmount >= emi.totalDue) {
                    emi.status = "Paid";
                    emi.paidDate = new Date();
                } else {
                    emi.status = "Partially Paid";
                }
            }
        }

        // Calculate new outstanding amounts
        const newPrincipalOutstanding = Math.max(0, loan.principalOutstanding - allocation.principal);
        const newInterestOutstanding = Math.max(0, loan.interestOutstanding - allocation.interest);
        const newTotalOutstanding = newPrincipalOutstanding + newInterestOutstanding;

        // Find next due date
        const nextPendingEMI = updatedSchedule.find(emi =>
            emi.status === "Pending" || emi.status === "Partially Paid"
        );

        // Check if loan is fully paid
        const isFullyPaid = newTotalOutstanding <= 0;
        const loanStatus = isFullyPaid ? "CLOSED" :
            loan.dpd > 90 ? "NPA" :
                loan.dpd > 0 ? "OVERDUE" : "ACTIVE";

        // Update loan record - ensure all outstandings are 0 when closed
        const updateData = {
            schedule: updatedSchedule,
            principalOutstanding: isFullyPaid ? 0 : newPrincipalOutstanding,
            interestOutstanding: isFullyPaid ? 0 : newInterestOutstanding,
            lateChargesOutstanding: isFullyPaid ? 0 : loan.lateChargesOutstanding,
            totalOutstanding: isFullyPaid ? 0 : newTotalOutstanding,
            lastPaymentDate: new Date(),
            nextDueDate: isFullyPaid ? null : (nextPendingEMI ? nextPendingEMI.dueDate : null),
            status: loanStatus,
            $inc: {
                'paymentBehavior.totalEMIsPaid': 1,
                'paymentBehavior.onTimePayments': loan.dpd === 0 ? 1 : 0,
                'paymentBehavior.latePayments': loan.dpd > 0 ? 1 : 0
            }
        };

        // Add closure date only when loan is fully paid
        if (isFullyPaid) {
            updateData.closureDate = new Date();

            // Decrement activeLoanCount when loan is closed
            await CustomerModel.findByIdAndUpdate(
                loan.customerId._id,
                {
                    $inc: { activeLoanCount: -1 },
                    $set: {
                        "reapply.isEligible": true,
                        "reapply.lastLoanClosedAt": new Date(),
                        "reapply.lastLoanId": loan._id
                    }
                }
            );
        }

        const foundLoan = await LoanModel.findByIdAndUpdate(loanId, updateData);

        // Send loan closure notification (Email + WhatsApp)
        if (foundLoan && foundLoan.status === "CLOSED") {
            try {
                await sendLoanStatusNotification(loanId, 'CLOSED', {
                    totalPaid: payment.amount + (loan.totalRepayment - loan.totalOutstanding)
                });
            } catch (notifError) {
                console.error("[LoanController] Closure notification error:", notifError.message);
            }
        }

        return res.status(200).json({
            success: true,
            message: "Payment recorded successfully",
            data: {
                paymentId: payment.paymentId,
                loanNumber: loan.loanNumber,
                amount: payment.amount,
                allocation,
                newOutstanding: newTotalOutstanding,
                loanStatus,
                isFullyPaid,
                paymentDate: payment.paymentDate,
                transactionId: payment.transactionId
            }
        });

    } catch (error) {
        console.error("❌ Error recording payment:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const lmsDashboard = async (req, res) => {
    try {
        const DPD_BUCKETS = ["0", "1-30", "31-60", "61-90", "90+"];

        const [overview, dpdStats] = await Promise.all([

            //OVERALL LOAN STATS + NPA RATIO
            LoanModel.aggregate([
                {
                    $match: { isDeleted: { $ne: true } }
                },
                {
                    $group: {
                        _id: null,
                        totalPrincipalAmount: { $sum: "$principalAmount" },
                        totalLoans: { $sum: 1 }, // total loan count

                        totalActiveLoans: {
                            $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] }
                        },

                        totalOverdueLoans: {
                            $sum: { $cond: [{ $eq: ["$status", "OVERDUE"] }, 1, 0] }
                        },

                        // NPA count: status NPA or DPD 90+
                        totalNPALoans: {
                            $sum: {
                                $cond: [
                                    {
                                        $or: [
                                            { $eq: ["$status", "NPA"] },
                                            // { $eq: ["$dpdBucket", "90+"] }
                                        ]
                                    },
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
                        totalPrincipalAmount: 1,
                        totalActiveLoans: 1,
                        totalOverdueLoans: 1,
                        totalLoans: 1,
                        totalNPALoans: 1,

                        //NPA Ratio = (NPA loans / total loans) * 100
                        npaRatio: {
                            $cond: [
                                { $eq: ["$totalLoans", 0] },
                                0,
                                {
                                    $multiply: [
                                        { $divide: ["$totalNPALoans", "$totalLoans"] },
                                        100
                                    ]
                                }
                            ]
                        },

                        // For now static
                        collectionRate: { $literal: 0 }
                    }
                }
            ]),

            // DPD Stats
            LoanModel.aggregate([
                {
                    $match: { isDeleted: { $ne: true } }
                },
                {
                    $group: {
                        _id: "$dpdBucket",
                        totalCount: { $sum: 1 },
                        totalAmount: { $sum: "$emiAmount" }
                    }
                },
                {
                    $project: {
                        _id: 0,
                        dpdBucket: "$_id",
                        totalCount: 1,
                        totalAmount: 1
                    }
                }
            ])
        ]);

        // 📌 Default DPD Summary (ensure all buckets exist)
        const dpdSummary = DPD_BUCKETS.map(bucket => {
            const found = dpdStats.find(item => item.dpdBucket === bucket);
            return {
                dpdBucket: bucket,
                totalCount: found ? found.totalCount : 0,
                totalAmount: found ? found.totalAmount : 0
            };
        });

        // If no loans exist
        const stats = overview?.[0] || {
            totalPrincipalAmount: 0,
            totalActiveLoans: 0,
            totalOverdueLoans: 0,
            totalLoans: 0,
            totalNPALoans: 0,
            npaRatio: 0
        };

        return res.status(200).json({
            success: true,
            message: "LMS Dashboard data fetched successfully.",
            data: {
                cartDetails: stats,
                dpdSummary
            }
        });

    } catch (error) {
        console.error("Error fetching LMS Dashboard:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch LMS Dashboard.",
            error: error.message
        });
    }
};




export const getLoansByDPD = async (req, res) => {
    try {
        // Fetch only loans that have DPD > 0
        const loans = await LoanModel.find({
            dpd: { $exists: true, $ne: null, $gt: 0 }
        })
            //   .select("loanId principalAmount dpd dpdBucket status dueDate customerId")
            .populate({
                path: "customerId",
                select: "fullName mobile email panCard"
            })
            .sort({ dpd: -1 })
            .lean();

        if (!loans.length) {
            return res.status(404).json({
                success: false,
                message: "No loans found with DPD greater than 0."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Loans with DPD > 0 fetched successfully (high to low).",
            totalLoans: loans.length,
            data: loans
        });
    } catch (error) {
        console.error("Error fetching DPD loans:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch loans by DPD.",
            error: error.message
        });
    }
};


// export const dashboardDetails = async (req, res) => {
//     try {

//         //  APPLICATION STATS
//         const [applicationStats] = await ApplicationModel.aggregate([
//             { $match: { isDeleted: false } },

//             {
//                 $group: {
//                     _id: null,
//                     totalApplications: { $sum: 1 },
//                     totalApplicationAmount: { $sum: { $ifNull: ["$loanAmount", 0] } },

//                     // Portfolio health = how many disbursed applications
//                     portfolioHealth: {
//                         $sum: { $cond: [{ $eq: ["$status", "DISBURSED"] }, 1, 0] },
//                     },
//                     portfolioAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "DISBURSED"] },
//                                 { $ifNull: ["$netDisbursalAmount", 0] },
//                                 0
//                             ]
//                         }
//                     },
//                 },
//             },
//             {
//                 $project: {
//                     _id: 0,
//                     totalApplications: 1,
//                     totalApplicationAmount: 1,
//                     portfolioHealth: 1,
//                     portfolioAmount: 1
//                 },
//             },
//         ]);


//         //  LOAN STATS
//         const [loanStats] = await LoanModel.aggregate([
//             { $match: { isDeleted: false } },

//             {
//                 $group: {
//                     _id: null,


//                     totalActiveLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] },
//                     },
//                     totalActiveLoanAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "ACTIVE"] },
//                                 { $ifNull: ["$principalAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },


//                     totalOverdueLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "OVERDUE"] }, 1, 0] },
//                     },
//                     totalOverdueLoanAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "OVERDUE"] },
//                                 { $ifNull: ["$principalAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },


//                     totalNpaLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "NPA"] }, 1, 0] },
//                     },
//                     totalNpaLoanAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "NPA"] },
//                                 { $ifNull: ["$principalAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },


//                     totalClosedLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0] },
//                     },
//                     totalClosedLoanAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "CLOSED"] },
//                                 { $ifNull: ["$principalAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },


//                     totalWriteOffLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "WRITTEN_OFF"] }, 1, 0] },
//                     },
//                     totalWriteOffAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "WRITTEN_OFF"] },
//                                 { $ifNull: ["$writeOffAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },

//                     totalSettledLoan: {
//                         $sum: { $cond: [{ $eq: ["$status", "SETTLED"] }, 1, 0] },
//                     },
//                     totalSettledAmount: {
//                         $sum: {
//                             $cond: [
//                                 { $eq: ["$status", "SETTLED"] },
//                                 { $ifNull: ["$settlementAmount", 0] },
//                                 0,
//                             ],
//                         },
//                     },
//                 },
//             },

//             {
//                 $project: {
//                     _id: 0,
//                     totalActiveLoan: 1,
//                     totalActiveLoanAmount: 1,
//                     totalOverdueLoan: 1,
//                     totalOverdueLoanAmount: 1,
//                     totalNpaLoan: 1,
//                     totalNpaLoanAmount: 1,
//                     totalClosedLoan: 1,
//                     totalClosedLoanAmount: 1,
//                     totalWriteOffLoan: 1,
//                     totalWriteOffAmount: 1,
//                     totalSettledLoan: 1,
//                     totalSettledAmount: 1
//                 },
//             },
//         ]);

//         // -------------------------------------
//         // COMBINE RESULTS
//         // -------------------------------------
//         const dashboardStats = {
//             totalApplications: applicationStats?.totalApplications || 0,
//             totalApplicationAmount: applicationStats?.totalApplicationAmount || 0,
//             portfolioHealth: applicationStats?.portfolioHealth || 0,
//             portfolioHealth: applicationStats?.portfolioAmount || 0,


//             totalActiveLoan: loanStats?.totalActiveLoan || 0,
//             totalActiveLoanAmount: loanStats?.totalActiveLoanAmount || 0,

//             totalOverdueLoan: loanStats?.totalOverdueLoan || 0,
//             totalOverdueLoanAmount: loanStats?.totalOverdueLoanAmount || 0,

//             totalNpaLoan: loanStats?.totalNpaLoan || 0,
//             totalNpaLoanAmount: loanStats?.totalNpaLoanAmount || 0,

//             totalClosedLoan: loanStats?.totalClosedLoan || 0,
//             totalClosedLoanAmount: loanStats?.totalClosedLoanAmount || 0,

//             totalWriteOffLoan: loanStats?.totalWriteOffLoan || 0,
//             totalWriteOffAmount: loanStats?.totalWriteOffAmount || 0,

//             totalSettledLoan: loanStats?.totalSettledLoan || 0,
//             totalSettledAmount: loanStats?.totalSettledAmount || 0,
//         };

//         return res.status(200).json({
//             success: true,
//             message: "Dashboard stats fetched successfully",
//             data: dashboardStats,
//         });

//     } catch (error) {
//         console.error("❌ Error fetching dashboard stats:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Server error fetching dashboard stats",
//             error: error.message,
//         });
//     }
// };


export const dashboardDetails = async (req, res) => {
    try {
        // =========================
        // PARALLEL EXECUTION - Run both aggregations concurrently
        // =========================
        const [applicationResult, loanResult] = await Promise.all([
            // APPLICATION STATS - Optimized with status-based grouping
            ApplicationModel.aggregate([
                { $match: { isDeleted: false } },
                {
                    $group: {
                        _id: "$status",
                        count: { $sum: 1 },
                        totalAmount: { $sum: { $ifNull: ["$approvedLoanAmount", 0] } },
                        disbursalAmount: { $sum: { $ifNull: ["$netDisbursalAmount", 0] } }
                    }
                }
            ]).allowDiskUse(true),

            // LOAN STATS - Optimized with status-based grouping
            LoanModel.aggregate([
                { $match: { isDeleted: false } },
                {
                    $group: {
                        _id: "$status",
                        count: { $sum: 1 },
                        principalSum: { $sum: { $ifNull: ["$principalAmount", 0] } },
                        writeOffSum: { $sum: { $ifNull: ["$writeOffAmount", 0] } },
                        settlementSum: { $sum: { $ifNull: ["$settlementAmount", 0] } }
                    }
                }
            ]).allowDiskUse(true)
        ]);

        // Process application results
        let totalApplications = 0, totalApplicationAmount = 0, portfolioHealth = 0, portfolioAmount = 0;
        for (const item of applicationResult) {
            totalApplications += item.count;
            totalApplicationAmount += item.totalAmount;
            if (item._id === "DISBURSED") {
                portfolioHealth = item.count;
                portfolioAmount = item.disbursalAmount;
            }
        }
        const applicationStats = { totalApplications, totalApplicationAmount, portfolioHealth, portfolioAmount };

        // Process loan results into a map
        const loanMap = {};
        for (const item of loanResult) {
            loanMap[item._id] = item;
        }
        const loanStats = {
            totalActiveLoan: loanMap["ACTIVE"]?.count || 0,
            totalActiveLoanAmount: loanMap["ACTIVE"]?.principalSum || 0,
            totalOverdueLoan: loanMap["OVERDUE"]?.count || 0,
            totalOverdueLoanAmount: loanMap["OVERDUE"]?.principalSum || 0,
            totalNpaLoan: loanMap["NPA"]?.count || 0,
            totalNpaLoanAmount: loanMap["NPA"]?.principalSum || 0,
            totalClosedLoan: loanMap["CLOSED"]?.count || 0,
            totalClosedLoanAmount: loanMap["CLOSED"]?.principalSum || 0,
            totalWriteOffLoan: loanMap["WRITTEN_OFF"]?.count || 0,
            totalWriteOffAmount: loanMap["WRITTEN_OFF"]?.writeOffSum || 0,
            totalSettledLoan: loanMap["SETTLED"]?.count || 0,
            totalSettledAmount: loanMap["SETTLED"]?.settlementSum || 0
        };

        // =========================
        // FINAL RESPONSE
        // =========================
        return res.status(200).json({
            success: true,
            message: "Dashboard stats fetched successfully",
            data: {
                totalApplications: applicationStats.totalApplications || 0,
                totalApplicationAmount: applicationStats.totalApplicationAmount || 0,
                portfolioHealth: applicationStats.portfolioHealth || 0,
                portfolioAmount: applicationStats.portfolioAmount || 0,

                totalActiveLoan: loanStats.totalActiveLoan || 0,
                totalActiveLoanAmount: loanStats.totalActiveLoanAmount || 0,

                totalOverdueLoan: loanStats.totalOverdueLoan || 0,
                totalOverdueLoanAmount: loanStats.totalOverdueLoanAmount || 0,

                totalNpaLoan: loanStats.totalNpaLoan || 0,
                totalNpaLoanAmount: loanStats.totalNpaLoanAmount || 0,

                totalClosedLoan: loanStats.totalClosedLoan || 0,
                totalClosedLoanAmount: loanStats.totalClosedLoanAmount || 0,

                totalWriteOffLoan: loanStats.totalWriteOffLoan || 0,
                totalWriteOffAmount: loanStats.totalWriteOffAmount || 0,

                totalSettledLoan: loanStats.totalSettledLoan || 0,
                totalSettledAmount: loanStats.totalSettledAmount || 0
            }
        });

    } catch (error) {
        console.error("❌ Error fetching dashboard stats:", error);
        return res.status(500).json({
            success: false,
            message: "Server error fetching dashboard stats",
            error: error.message
        });
    }
};

export const last7DaysDisbursedAmount = async (req, res) => {
    try {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        const sevenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);

        const aggregation = await LoanModel.aggregate([
            {
                $match: {
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
                    disbursementDate: {
                        $gte: sevenDaysAgo,
                        $lte: today,
                    },
                    isDeleted: false
                },
            },
            {
                $group: {
                    _id: { $dayOfWeek: "$disbursementDate" },
                    totalAmount: { $sum: { $ifNull: ["$disbursementAmount", 0] } }
                },
            },
            {
                $addFields: {
                    dayName: {
                        $arrayElemAt: [
                            [
                                "",
                                "Sunday",
                                "Monday",
                                "Tuesday",
                                "Wednesday",
                                "Thursday",
                                "Friday",
                                "Saturday",
                            ],
                            "$_id",
                        ],
                    },
                },
            },
            {
                $project: { _id: 0, dayName: 1, totalAmount: 1 },
            },
        ]);

        // --- Create base list for last 7 days ---
        const dayNames = [
            "Sunday",
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
        ];

        const last7Days = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setDate(today.getDate() - i);
            last7Days.push(dayNames[date.getDay()]);
        }

        // Reduce aggregation to map
        const resultMap = aggregation.reduce((acc, item) => {
            acc[item.dayName] = item.totalAmount;
            return acc;
        }, {});

        // --- Final Output (ensure all 7 days exist) ---
        const finalData = last7Days.map((day) => ({
            dayName: day,
            totalAmount: resultMap[day] || 0,
        }));

        return res.status(200).json({
            success: true,
            message: "Last 7 days disbursed amounts fetched successfully",
            data: finalData,
        });
    } catch (error) {
        console.error("❌ Error fetching disbursed data:", error);
        return res.status(500).json({
            success: false,
            message: "Server error fetching disbursed amounts",
            error: error.message,
        });
    }
};


// Last 7 days ACTUAL collections from PaymentModel
export const last7DaysCollectedAmount = async (req, res) => {
    try {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        const sevenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);

        const aggregation = await PaymentModel.aggregate([
            {
                $match: {
                    status: 'SUCCESS',
                    isDeleted: { $ne: true },
                    // Exclude disbursements
                    $and: [
                        { $or: [{ type: { $exists: false } }, { type: { $nin: ['DISBURSEMENT'] } }] },
                        { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ['DISBURSEMENT'] } }] }
                    ],
                    $or: [
                        { paymentDate: { $gte: sevenDaysAgo, $lte: today } },
                        { createdAt: { $gte: sevenDaysAgo, $lte: today } }
                    ]
                }
            },
            {
                $addFields: {
                    payDate: { $ifNull: ["$paymentDate", "$createdAt"] }
                }
            },
            {
                $group: {
                    _id: { $dayOfWeek: "$payDate" },
                    totalAmount: { $sum: { $ifNull: ["$amount", 0] } }
                }
            },
            {
                $addFields: {
                    dayName: {
                        $arrayElemAt: [
                            ["", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
                            "$_id"
                        ]
                    }
                }
            },
            {
                $project: { _id: 0, dayName: 1, totalAmount: 1 }
            }
        ]);

        // Create base list for last 7 days
        const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const todayReset = new Date();
        const last7Days = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setDate(todayReset.getDate() - i);
            last7Days.push(dayNames[date.getDay()]);
        }

        // Reduce aggregation to map
        const resultMap = aggregation.reduce((acc, item) => {
            acc[item.dayName] = item.totalAmount;
            return acc;
        }, {});

        // Final Output (ensure all 7 days exist)
        const finalData = last7Days.map((day) => ({
            dayName: day,
            totalAmount: resultMap[day] || 0
        }));

        // Calculate total
        const totalCollected = finalData.reduce((sum, d) => sum + d.totalAmount, 0);

        return res.status(200).json({
            success: true,
            message: "Last 7 days collection amounts fetched successfully",
            data: finalData,
            total: totalCollected
        });
    } catch (error) {
        console.error("❌ Error fetching collection data:", error);
        return res.status(500).json({
            success: false,
            message: "Server error fetching collection amounts",
            error: error.message
        });
    }
};

//Delinquency Tracker
export const delinquencyCart = async (req, res) => {
    try {

        /* ================= Count OVERDUE & NPA loans ================= */
        // const loanCounts = await LoanModel.aggregate([
        //     {
        //         $match: {
        //             status: { $in: ["OVERDUE", "NPA"] }
        //         }
        //     },
        //     {
        //         $group: {
        //             _id: "$status",
        //             count: { $sum: 1 }
        //         }
        //     }
        // ]);

        /* ================= Total Overdue Amount ================= */
        // const overdueAmount = await LoanModel.aggregate([
        //     { $unwind: "$schedule" },
        //     {
        //         $match: {
        //             "schedule.status": "OVERDUE"
        //         }
        //     },
        //     {
        //         $group: {
        //             _id: null,
        //             totalOverdueAmount: {
        //                 $sum: {
        //                     $subtract: [
        //                         "$schedule.totalDue",
        //                         { $ifNull: ["$schedule.paidAmount", 0] }
        //                     ]
        //                 }
        //             }
        //         }
        //     }
        // ]);

        /* ================= Total NPA Amount ================= */
        // const npaAmount = await LoanModel.aggregate([
        //     { $match: { status: "NPA" } },
        //     { $unwind: "$schedule" },
        //     {
        //         $match: {
        //             "schedule.status": { $in: ["OVERDUE", "PENDING"] }
        //         }
        //     },
        //     {
        //         $group: {
        //             _id: null,
        //             totalNpaAmount: {
        //                 $sum: {
        //                     $subtract: [
        //                         "$schedule.totalDue",
        //                         { $ifNull: ["$schedule.paidAmount", 0] }
        //                     ]
        //                 }
        //             }
        //         }
        //     }
        // ]);

        const [result] = await LoanModel.aggregate([
            {
                $facet: {
                    loanCounts: [
                        {
                            $match: {
                                status: { $in: ["OVERDUE", "NPA"] },
                            },
                        },
                        {
                            $group: {
                                _id: "$status",
                                count: { $sum: 1 },
                            },
                        },
                    ],
                    overdueAmount: [
                        { $unwind: "$schedule" },
                        {
                            $match: {
                                "schedule.status": "OVERDUE",
                            },
                        },
                        {
                            $group: {
                                _id: null,
                                totalOverdueAmount: {
                                    $sum: {
                                        $subtract: [
                                            "$schedule.totalDue",
                                            { $ifNull: ["$schedule.paidAmount", 0] },
                                        ],
                                    },
                                },
                            },
                        },
                    ],
                    npaAmount: [{ $match: { status: "NPA" } },
                    { $unwind: "$schedule" },
                    {
                        $match: {
                            "schedule.status": { $in: ["OVERDUE", "PENDING"] }
                        }
                    },
                    {
                        $group: {
                            _id: null,
                            totalNpaAmount: {
                                $sum: {
                                    $subtract: [
                                        "$schedule.totalDue",
                                        { $ifNull: ["$schedule.paidAmount", 0] }
                                    ]
                                }
                            }
                        }
                    }]
                },
            },
        ]);

        const loanCounts = result?.loanCounts || [];
        const overdueAmount = result?.overdueAmount || [];
        const npaAmount = result?.npaAmount || [];


        /* ================= Extract loan counts ================= */
        let totalOverdueAccount = 0;
        let totalNpaAccount = 0;

        loanCounts.forEach(r => {
            if (r._id === "OVERDUE") totalOverdueAccount = r.count;
            if (r._id === "NPA") totalNpaAccount = r.count;
        });

        /* ================= Overdue amount ================= */
        const totalOverdueAmount =
            overdueAmount.length > 0
                ? overdueAmount[0].totalOverdueAmount
                : 0;

        /* ================= NPA amount ================= */
        const totalNpaAmount =
            npaAmount.length > 0
                ? npaAmount[0].totalNpaAmount
                : 0;

        return res.status(200).json({
            success: true,
            message: "Loan summary fetched successfully",
            data: {
                totalOverdueAccount,
                totalNpaAccount,
                totalOverdueAmount,
                totalNpaAmount,
            },
            try: {
                loanCounts,
                overdueAmount,
                npaAmount,
            },
        });

    } catch (error) {
        console.error("Error fetching loan summary:", error);
        return res.status(500).json({
            success: false,
            message: "Server error",
            error: error.message,
        });
    }
};


//dpdBucketDistribution
// export const dpdBucketDistribution = async (req, res) => {
//     try {
//         const dpdBuckets = [
//             { label: "0 Days", range: [0, 0], key: "0" },
//             { label: "1-7 Days", range: [1, 7], key: "1-7" },
//             { label: "8-15 Days", range: [8, 15], key: "8-15" },
//             { label: "16-30 Days", range: [16, 30], key: "16-30" },
//             { label: "31-60 Days", range: [31, 60], key: "31-60" },
//             { label: "61-90 Days", range: [61, 90], key: "61-90" },
//             { label: "90+ Days", range: [91, 9999], key: "90+" },
//         ];

//         // Fetch all active loans ONLY once
//         const loans = await LoanModel.find(
//             { status: { $in: ["ACTIVE", "OVERDUE", "NPA"] } },
//             {
//                 loanNumber: 1,
//                 dpd: 1,
//                 dpdBucket: 1,
//                 totalOutstanding: 1,
//                 customerId: 1,
//             }
//         ).populate("customerId", "fullName").lean();

//         const totalPortfolio = loans.reduce(
//             (sum, l) => sum + (l.totalOutstanding || 0),
//             0
//         );

//         let bucketResult = [];

//         for (const bucket of dpdBuckets) {
//             const bucketLoans = loans.filter(
//                 (ln) => ln.dpd >= bucket.range[0] && ln.dpd <= bucket.range[1]
//             );

//             const bucketAmount = bucketLoans.reduce(
//                 (sum, ln) => sum + (ln.totalOutstanding || 0),
//                 0
//             );

//             // Prepare list of top accounts
//             const topAccounts = bucketLoans
//                 .sort((a, b) => (b.totalOutstanding || 0) - (a.totalOutstanding || 0))
//                 .map((ln) => ({
//                     customerName: ln.customerId?.fullName || "Unknown",
//                     loanNumber: ln.loanNumber,
//                     amount: ln.totalOutstanding,
//                     dpd: ln.dpd,
//                 }));

//             bucketResult.push({
//                 bucket: bucket.label,
//                 accountCount: bucketLoans.length,
//                 amount: bucketAmount,
//                 portfolioPct: totalPortfolio
//                     ? ((bucketAmount / totalPortfolio) * 100).toFixed(2)
//                     : "0.00",
//                 topAccounts,
//             });
//         }

//         return res.status(200).json({
//             success: true,
//             message: "DPD bucket distribution fetched",
//             data: bucketResult,
//             totalPortfolio,
//         });
//     } catch (error) {
//         console.error("DPD bucket error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Server error",
//             error: error.message,
//         });
//     }
// };

export const dpdBucketDistribution = async (req, res) => {
    try {
        const result = await LoanModel.aggregate([
            { $match: { status: { $in: ["ACTIVE", "OVERDUE", "NPA"] } } },
            {
                $addFields: {
                    bucket: {
                        $switch: {
                            branches: [
                                { case: { $eq: ["$dpd", 0] }, then: "0 Days" },
                                { case: { $lte: ["$dpd", 7] }, then: "1-7 Days" },
                                { case: { $lte: ["$dpd", 15] }, then: "8-15 Days" },
                                { case: { $lte: ["$dpd", 30] }, then: "16-30 Days" },
                                { case: { $lte: ["$dpd", 60] }, then: "31-60 Days" },
                                { case: { $lte: ["$dpd", 90] }, then: "61-90 Days" },
                            ],
                            default: "90+ Days"
                        }
                    }
                }
            },
            {
                $facet: {
                    totalPortfolio: [
                        { $group: { _id: null, total: { $sum: "$totalOutstanding" } } }
                    ],
                    buckets: [
                        {
                            $group: {
                                _id: "$bucket",
                                count: { $sum: 1 },
                                amount: { $sum: "$totalOutstanding" },
                                topAccounts: {
                                    $topN: {
                                        n: 5,
                                        sortBy: { totalOutstanding: -1 },
                                        output: {
                                            loanNumber: "$loanNumber",
                                            dpd: "$dpd",
                                            outstanding: "$totalOutstanding",
                                            customerId: "$customerId"
                                        }
                                    }
                                }
                            }
                        },
                        { $sort: { _id: 1 } }
                    ]
                }
            }
        ]).allowDiskUse(true);

        const totalPortfolio = result[0]?.totalPortfolio[0]?.total || 0;

        return res.status(200).json({
            success: true,
            data: {
                totalPortfolio,
                buckets: result[0]?.buckets || []
            }
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};


export const getHighRiskAccounts = async (req, res) => {
    try {
        const { search, page = 1, limit = 25, mandate } = req.query;
        const pageNum = Math.max(1, parseInt(page));
        const limitNum = Math.min(100, Math.max(1, parseInt(limit)));
        const skip = (pageNum - 1) * limitNum;

        let searchFilters = {};

        if (search) {
            const searchRegex = new RegExp(search, "i");

            // Find customerIds matching search
            const matchedCustomers = await CustomerModel.find({
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                ]
            }).select("_id").lean();

            const customerIds = matchedCustomers.map(c => c._id);

            searchFilters = {
                $or: [
                    { customerId: { $in: customerIds } },
                    { loanNumber: searchRegex },
                    { applicationNumber: searchRegex },
                    { purpose: searchRegex }
                ]
            };
        }

        // Base match - include ACTIVE overdue loans too
        const baseMatch = {
            $or: [
                { status: { $in: ["OVERDUE", "NPA"] }, dpd: { $gt: 0 } },
                { status: "ACTIVE", maturityDate: { $lt: new Date() } }
            ],
            ...(search ? searchFilters : {})
        };

        // Mandate filter from query
        if (mandate === 'Cancelled') {
            baseMatch.emandateCancelled = true;
        } else if (mandate === 'Active') {
            baseMatch.emandateCancelled = { $ne: true };
            baseMatch.subscriptionStatus = { $in: ["active", "authenticated"] };
        } else if (mandate === 'Manual') {
            baseMatch.collectionMode = "MANUAL";
        }

        // Count total matching documents first
        const countPipeline = [
            { $match: baseMatch },
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customer"
                }
            },
            { $unwind: "$customer" },
            { $count: "total" }
        ];

        const countResult = await LoanModel.aggregate(countPipeline);
        const total = countResult[0]?.total || 0;

        const loans = await LoanModel.aggregate([
            // BASE FILTER + SEARCH FILTERS
            { $match: baseMatch },

            // JOIN CUSTOMER
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customer"
                }
            },
            { $unwind: "$customer" },

            // JOIN COLLECTION AGENT
            {
                $lookup: {
                    from: "users",
                    localField: "collectionAgent",
                    foreignField: "_id",
                    as: "agentInfo"
                }
            },

            // SORT HIGH DPD FIRST
            { $sort: { dpd: -1 } },

            // PAGINATION
            { $skip: skip },
            { $limit: limitNum },

            // FINAL PROJECTION
            {
                $project: {
                    loanNumber: 1,
                    dpd: 1,
                    status: 1,
                    principalAmount: 1,
                    totalOutstanding: 1,
                    emiAmount: 1,
                    nextDueDate: 1,
                    maturityDate: 1,
                    disbursementDate: 1,
                    collectionPriority: 1,
                    lastContactDate: 1,
                    nextContactDate: 1,
                    // Mandate fields
                    emandateCancelled: 1,
                    subscriptionStatus: 1,
                    collectionMode: 1,
                    razorpaySubscriptionId: 1,
                    lastMandateSyncAt: 1,
                    customer: {
                        fullName: 1,
                        mobile: 1
                    },
                    collectionAgent: {
                        $cond: {
                            if: { $gt: [{ $size: "$agentInfo" }, 0] },
                            then: { $arrayElemAt: ["$agentInfo.name", 0] },
                            else: null
                        }
                    }
                }
            }
        ]);

        return res.status(200).json({
            success: true,
            message: "High risk accounts fetched successfully",
            data: loans,
            pagination: {
                total,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(total / limitNum)
            }
        });

    } catch (error) {
        console.error("Error fetching high risk accounts", error);
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const restructuringSummary = async (req, res) => {
    try {
        const summary = await LoanModel.aggregate([
            // Unwind restructuringHistory safely
            {
                $unwind: {
                    path: "$restructuringHistory",
                    preserveNullAndEmptyArrays: true
                }
            },

            // Extract latest restructure
            {
                $sort: { "restructuringHistory.restructuredOn": -1 }
            },

            {
                $group: {
                    _id: "$_id",
                    status: { $first: "$status" },
                    isRestructured: { $first: "$isRestructured" },
                    latestRestructure: { $first: "$restructuringHistory" }
                }
            },

            {
                $facet: {
                    pending: [
                        { $match: { status: "PENDING" } },
                        { $count: "count" }
                    ],

                    active: [
                        { $match: { status: "ACTIVE" } },
                        { $count: "count" }
                    ],

                    restructuringStats: [
                        { $match: { isRestructured: true } },

                        {
                            $group: {
                                _id: null,

                                totalRestructured: { $sum: 1 },

                                totalEmiReduction: {
                                    $sum: {
                                        $cond: [
                                            {
                                                $and: [
                                                    "$latestRestructure.oldEMI",
                                                    "$latestRestructure.newEMI"
                                                ]
                                            },
                                            {
                                                $subtract: [
                                                    "$latestRestructure.oldEMI",
                                                    "$latestRestructure.newEMI"
                                                ]
                                            },
                                            0
                                        ]
                                    }
                                },

                                successfulLoans: {
                                    $sum: {
                                        $cond: [
                                            {
                                                $gt: [
                                                    {
                                                        $subtract: [
                                                            "$latestRestructure.oldEMI",
                                                            "$latestRestructure.newEMI"
                                                        ]
                                                    },
                                                    0
                                                ]
                                            },
                                            1,
                                            0
                                        ]
                                    }
                                }
                            }
                        }
                    ]
                }
            },

            {
                $project: {
                    pendingLoans: { $ifNull: [{ $arrayElemAt: ["$pending.count", 0] }, 0] },
                    activeLoans: { $ifNull: [{ $arrayElemAt: ["$active.count", 0] }, 0] },

                    avgEmiReduction: {
                        $cond: [
                            { $gt: [{ $arrayElemAt: ["$restructuringStats.totalRestructured", 0] }, 0] },
                            {
                                $divide: [
                                    { $arrayElemAt: ["$restructuringStats.totalEmiReduction", 0] },
                                    { $arrayElemAt: ["$restructuringStats.totalRestructured", 0] }
                                ]
                            },
                            0
                        ]
                    },

                    successRate: {
                        $cond: [
                            { $gt: [{ $arrayElemAt: ["$restructuringStats.totalRestructured", 0] }, 0] },
                            {
                                $multiply: [
                                    {
                                        $divide: [
                                            { $arrayElemAt: ["$restructuringStats.successfulLoans", 0] },
                                            { $arrayElemAt: ["$restructuringStats.totalRestructured", 0] }
                                        ]
                                    },
                                    100
                                ]
                            },
                            0
                        ]
                    }
                }
            }
        ]);

        return res.status(200).json({
            success: true,
            message: "Restructuring dashboard summary fetched successfully",
            data: summary[0]
        });

    } catch (error) {
        console.error("Error:", error);
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

export const allRestructuredRecords = async (req, res) => {
    try {
        const loans = await LoanModel.aggregate([
            // Only restructured loans
            {
                $match: { isRestructured: true }
            },

            // Lookup customer
            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customer"
                }
            },
            { $unwind: "$customer" },

            // Unwind restructuringHistory to pick latest one
            {
                $unwind: {
                    path: "$restructuringHistory",
                    preserveNullAndEmptyArrays: true
                }
            },

            // Sort by latest restructure
            {
                $sort: {
                    "restructuringHistory.restructuredOn": -1
                }
            },

            // Group again to keep only latest restructure entry
            {
                $group: {
                    _id: "$_id",
                    loanId: { $first: "$_id" },
                    loanNumber: { $first: "$loanNumber" },
                    status: { $first: "$status" },
                    customer: { $first: "$customer" },
                    latestRestructure: { $first: "$restructuringHistory" }
                }
            },

            // Final response formatting
            {
                $project: {
                    _id: 0,
                    loanId: 1,
                    loanNumber: 1,
                    status: 1,

                    customer: {
                        _id: 1,
                        fullName: 1,
                        mobile: 1,
                        email: 1
                    },

                    latestRestructure: {
                        restructuredOn: 1,
                        type: 1,
                        oldEMI: 1,
                        newEMI: 1,
                        oldTenure: 1,
                        newTenure: 1,
                        reason: 1
                    }
                }
            },

            // Sort by recent restructuring first
            { $sort: { "latestRestructure.restructuredOn": -1 } }
        ]);

        return res.status(200).json({
            success: true,
            message: "All restructured loan records fetched successfully",
            data: loans
        });

    } catch (error) {
        console.error("Error fetching restructured records:", error);
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
};


export const softDeleteLoan = async (req, res) => {
    try {
        const { loanId } = req.params;
        const user = req.user;

        const loan = await LoanModel.findById(loanId);

        if (!loan) {
            return res.status(404).json({
                success: false,
                message: "Loan not found",
            });
        }

        if (loan.isDeleted) {
            return res.status(400).json({
                success: false,
                message: "Loan already deleted",
            });
        }

        // Soft delete
        loan.isDeleted = true;
        loan.deletedAt = new Date();
        loan.deletedBy = user._id;

        await loan.save();

        return res.status(200).json({
            success: true,
            message: "Loan soft deleted successfully",
        });

    } catch (error) {
        console.error("Soft delete error:", error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};




// only for customer
export const getActiveLoansOfCustomer = async (req, res) => {
    try {
        const { _id: customerId } = req.user;
        const { loanNumber } = req.params;

        if (!loanNumber) {
            return res.status(400).json({
                success: false,
                message: "loan number is missing."
            });
        }

        // FILTER
        const filter = {
            customerId,
            loanNumber,
            status: { $in: ["ACTIVE", "OVERDUE", "NPA"] },
            isDeleted: { $ne: true }
        };

        // FIND LATEST ACTIVE LOAN
        const loanDetails = await LoanModel
            .findOne(filter)
            .select(
                "loanNumber overdueCount emiAmount tenure paymentBehavior.totalEMIsPaid tenureUnit npaDate status nextDueDate schedule applicationId disbursementDate maturityDate firstDueDate createdAt lateChargeInterest lateCharges"
            )
            .populate({
                path: "applicationId",
                select: "createdAt applicationNumber"
            })
            .sort({ createdAt: -1 })
            .limit(1);

        if (!loanDetails) {
            return res.status(404).json({
                success: false,
                message: "No active loan found."
            });
        }

        let loanObj = loanDetails.toObject();
        const installment = loanDetails.schedule?.length || 0;

        // Extract application date
        const appliedDate = loanDetails.applicationId?.createdAt || null;
        const applicationNumber = loanDetails.applicationId?.applicationNumber || null;

        delete loanObj.paymentBehavior;
        delete loanObj.schedule;
        delete loanObj.applicationId;

        return res.status(200).json({
            success: true,
            message: "Loan fetched successfully.",
            data: {
                ...loanObj,
                isSettlement: loanObj?.settlementId ? true : false,
                installment,
                lateCharges: loanDetails.schedule?.[0]?.lateCharges || 0,
                lateChargeInterest: loanDetails.lateChargeInterestOutstanding || loanDetails.lateChargeInterest || 0,
                paidAmount: loanDetails.schedule?.[0]?.paidAmount || 0,
                totalEMIsPaid: loanDetails.paymentBehavior?.totalEMIsPaid || 0,
                appliedDate,
                applicationNumber,
                disbursementDate: loanDetails.disbursementDate,
                loanCreatedDate: loanDetails.createdAt,
                maturityDate: loanDetails.maturityDate,
                firstDueDate: loanDetails.firstDueDate
            }
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error.",
            error: error.message
        });
    }
};


// export const exportLoans = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         let { search, status, collectionPriority, customerId, startDate, endDate, dpd } = req.query;

//         // ===== Filters =====
//         let filters = { isDeleted: { $ne: true } };

//         if (role === "CUSTOMER") {
//             filters.customerId = userId;
//         }

//         if (status) filters.status = status.toUpperCase();
//         if (customerId) filters.customerId = customerId;
//         if (collectionPriority) filters.collectionPriority = collectionPriority.toUpperCase();

//         // Date range filter (Frontend sends IST dates, DB stores UTC)
//         if (startDate || endDate) {
//             filters.nextDueDate = {};
//             if (startDate) {
//                 // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
//                 const startUTC = new Date(startDate + "T00:00:00+05:30");
//                 filters.nextDueDate.$gte = startUTC;
//             }
//             if (endDate) {
//                 // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
//                 const endUTC = new Date(endDate + "T23:59:59.999+05:30");
//                 filters.nextDueDate.$lte = endUTC;
//             }
//         }

//         // DPD filter
//         if (dpd) {
//             filters.dpd = { $gt: 0 };
//         }

//         // ===== Search =====
//         if (search) {
//             const searchRegex = new RegExp(search, "i");

//             const matchedCustomers = await CustomerModel.find({
//                 $or: [
//                     { fullName: searchRegex },
//                     { mobile: searchRegex },
//                     { email: searchRegex },
//                     { customerUniqueId: searchRegex },
//                 ],
//             }).select("_id").lean();

//             const customerIds = matchedCustomers.map((c) => c._id);

//             filters.$or = [
//                 { loanNumber: searchRegex },
//                 { customerId: { $in: customerIds } },
//             ];
//         }

//         // ===== Fetch ALL Loans (no pagination) =====
//         const loans = await LoanModel.find(filters)
//             .sort({ createdAt: -1 })
//             .populate({
//                 path: "customerId",
//                 select: "fullName email mobile customerUniqueId",
//             })
//             .populate({
//                 path: "collectionAgent",
//                 select: "fullName email mobile",
//             })
//             .lean();

//         if (loans.length === 0) {
//             return res.status(200).json({
//                 success: false,
//                 message: "No data to export",
//             });
//         }

//         // ===== Format data for export =====
//         const exportData = loans.map(loan => ({
//             "Loan Number": loan.loanNumber || "",
//             "Customer Name": loan.customerId?.fullName || "",
//             // "Customer Email": loan.customerId?.email || "",
//             "Customer Mobile": loan.customerId?.mobile || "",
//             // "Customer ID": loan.customerId?.customerUniqueId || "",
//             "Principal Amount": loan.principalAmount || 0,
//             "Interest Rate": loan.interestRate || 0,
//             "Tenure": loan.tenure || 0,
//             "Tenure Unit": loan.tenureUnit || "",
//             // "EMI Amount": loan.emiAmount || 0,
//             "Total Repayment": loan.totalRepayment || 0,
//             "Disbursement Amount": loan.disbursementAmount || 0,
//             "Principal Outstanding": loan.principalOutstanding || 0,
//             "Interest Outstanding": loan.interestOutstanding || 0,
//             "Total Outstanding": loan.totalOutstanding || 0,
//             "Status": loan.status || "",
//             "DPD": loan.dpd || 0,
//             "DPD Bucket": loan.dpdBucket || "",
//             // "Collection Priority": loan.collectionPriority || "",
//             // "Collection Agent": loan.collectionAgent?.fullName || "",
//             // "EMIs Paid": loan.paymentBehavior?.totalEMIsPaid || 0,
//             // "EMIs Missed": loan.paymentBehavior?.totalEMIsMissed || 0,
//             "Disbursement Date": loan.disbursementDate ? new Date(loan.disbursementDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             // "First Due Date": loan.firstDueDate ? new Date(loan.firstDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             "Due Date": loan.nextDueDate ? new Date(loan.nextDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             // "Maturity Date": loan.maturityDate ? new Date(loan.maturityDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             "Created At": loan.createdAt ? new Date(loan.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//         }));

//         // ===== Generate CSV =====
//         const headers = Object.keys(exportData[0]);
//         const csvRows = [
//             headers.join(","),
//             ...exportData.map(row =>
//                 headers.map(header => {
//                     const value = row[header];
//                     if (typeof value === "string" && (value.includes(",") || value.includes('"') || value.includes("\n"))) {
//                         return `"${value.replace(/"/g, '""')}"`;
//                     }
//                     return value;
//                 }).join(",")
//             )
//         ];

//         const csvContent = csvRows.join("\n");
//         const filename = `loans_export_${new Date().toISOString().split("T")[0]}.csv`;

//         // ===== Set headers for file download =====
//         res.setHeader("Content-Type", "text/csv; charset=utf-8");
//         res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
//         res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

//         return res.status(200).send(csvContent);

//     } catch (error) {
//         console.error("Error exporting loans:", error);
//         return res.status(500).json({
//             success: false,
//             message: error.message || "Internal server error",
//         });
//     }
// }


// export const exportLoans = async (req, res) => {
//     try {
//         const { role, _id: userId } = req.user;
//         let { search, status, collectionPriority, customerId, startDate, endDate, dpd } = req.query;

//         // ===== Filters =====
//         let filters = { isDeleted: { $ne: true } };

//         if (role === "CUSTOMER") {
//             filters.customerId = userId;
//         }

//         if (status) filters.status = status.toUpperCase();
//         if (customerId) filters.customerId = customerId;
//         if (collectionPriority) filters.collectionPriority = collectionPriority.toUpperCase();

//         // Date range filter (Frontend sends IST dates, DB stores UTC)
//         if (startDate || endDate) {
//             filters.nextDueDate = {};
//             if (startDate) {
//                 // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
//                 const startUTC = new Date(startDate + "T00:00:00+05:30");
//                 filters.nextDueDate.$gte = startUTC;
//             }
//             if (endDate) {
//                 // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
//                 const endUTC = new Date(endDate + "T23:59:59.999+05:30");
//                 filters.nextDueDate.$lte = endUTC;
//             }
//         }

//         // DPD filter
//         if (dpd) {
//             filters.dpd = { $gt: 0 };
//         }

//         // ===== Search =====
//         if (search) {
//             const searchRegex = new RegExp(search, "i");

//             const matchedCustomers = await CustomerModel.find({
//                 $or: [
//                     { fullName: searchRegex },
//                     { mobile: searchRegex },
//                     { email: searchRegex },
//                     { customerUniqueId: searchRegex },
//                 ],
//             }).select("_id").lean();

//             const customerIds = matchedCustomers.map((c) => c._id);

//             filters.$or = [
//                 { loanNumber: searchRegex },
//                 { customerId: { $in: customerIds } },
//             ];
//         }

//         // ===== Fetch ALL Loans (no pagination) =====
//         const loans = await LoanModel.find(filters)
//             .sort({ createdAt: -1 })
//             .populate({
//                 path: "customerId",
//                 select: "fullName email mobile customerUniqueId",
//             })
//             .populate({
//                 path: "collectionAgent",
//                 select: "fullName email mobile",
//             })
//             .lean();

//         if (loans.length === 0) {
//             return res.status(200).json({
//                 success: false,
//                 message: "No data to export",
//             });
//         }

//         // ===== Format data for export =====
//         const exportData = loans.map(loan => ({
//             "Loan Number": loan.loanNumber || "",
//             "Customer Name": loan.customerId?.fullName || "",
//             // "Customer Email": loan.customerId?.email || "",
//             "Customer Mobile": loan.customerId?.mobile || "",
//             // "Customer ID": loan.customerId?.customerUniqueId || "",
//             "Principal Amount": loan.principalAmount || 0,
//             "Interest Rate": loan.interestRate || 0,
//             "Tenure": loan.tenure || 0,
//             "Tenure Unit": loan.tenureUnit || "",
//             // "EMI Amount": loan.emiAmount || 0,
//             "Total Repayment": loan.totalRepayment || 0,
//             "Disbursement Amount": loan.disbursementAmount || 0,
//             "Principal Outstanding": loan.principalOutstanding || 0,
//             "Interest Outstanding": loan.interestOutstanding || 0,
//             "Total Outstanding": loan.totalOutstanding || 0,
//             "Status": loan.status || "",
//             "DPD": loan.dpd || 0,
//             "DPD Bucket": loan.dpdBucket || "",
//             // "Collection Priority": loan.collectionPriority || "",
//             // "Collection Agent": loan.collectionAgent?.fullName || "",
//             // "EMIs Paid": loan.paymentBehavior?.totalEMIsPaid || 0,
//             // "EMIs Missed": loan.paymentBehavior?.totalEMIsMissed || 0,
//             "Disbursement Date": loan.disbursementDate ? new Date(loan.disbursementDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             // "First Due Date": loan.firstDueDate ? new Date(loan.firstDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             "Due Date": loan.nextDueDate ? new Date(loan.nextDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             // "Maturity Date": loan.maturityDate ? new Date(loan.maturityDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//             "Created At": loan.createdAt ? new Date(loan.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
//         }));

//         // ===== Generate CSV =====
//         const headers = Object.keys(exportData[0]);
//         const csvRows = [
//             headers.join(","),
//             ...exportData.map(row =>
//                 headers.map(header => {
//                     const value = row[header];
//                     if (typeof value === "string" && (value.includes(",") || value.includes('"') || value.includes("\n"))) {
//                         return `"${value.replace(/"/g, '""')}"`;
//                     }
//                     return value;
//                 }).join(",")
//             )
//         ];

//         const csvContent = csvRows.join("\n");
//         const filename = `loans_export_${new Date().toISOString().split("T")[0]}.csv`;

//         // ===== Set headers for file download =====
//         res.setHeader("Content-Type", "text/csv; charset=utf-8");
//         res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
//         res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

//         return res.status(200).send(csvContent);

//     } catch (error) {
//         console.error("Error exporting loans:", error);
//         return res.status(500).json({
//             success: false,
//             message: error.message || "Internal server error",
//         });
//     }
// }


export const exportLoans = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        let { search, status, collectionPriority, customerId, startDate, endDate, dpd } = req.query;

        // ===== Filters =====
        let filters = { isDeleted: { $ne: true } };

        if (role === "CUSTOMER") {
            filters.customerId = userId;
        }

        if (status) filters.status = status.toUpperCase();
        if (customerId) filters.customerId = customerId;
        if (collectionPriority) filters.collectionPriority = collectionPriority.toUpperCase();

        // ===== Date Filter =====
        // ===== Date Filter =====
        if (startDate || endDate) {
            filters.nextDueDate = {};


            if (startDate) {
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                filters.nextDueDate.$gte = startUTC;
            }


            if (endDate) {
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                filters.nextDueDate.$lte = endUTC;
            }
        }

        // ===== DPD Filter =====
        // ===== DPD Filter =====
        if (dpd) {
            filters.dpd = { $gt: 0 };
        }

        // ===== Search =====
        if (search) {
            const searchRegex = new RegExp(search, "i");

            const matchedCustomers = await CustomerModel.find({
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                    { email: searchRegex },
                    { customerUniqueId: searchRegex },
                ],
            }).select("_id").lean();

            const customerIds = matchedCustomers.map(c => c._id);


            filters.$or = [
                { loanNumber: searchRegex },
                { customerId: { $in: customerIds } },
            ];
        }

        // ===== Fetch Loans =====
        // ===== Fetch Loans =====
        const loans = await LoanModel.find(filters)
            .sort({ createdAt: -1 })
            .populate({
                path: "customerId",
                select: "fullName email mobile customerUniqueId",
            })
            .lean();

        if (!loans.length) {
            if (!loans.length) {
                return res.status(200).json({
                    success: false,
                    message: "No data to export",
                });
            }

            let exportData;

            // ===== COLLECTION AGENT EXPORT (LIMITED FIELDS) =====
            if (role === "COLLECTION_AGENT") {
                exportData = loans.map(loan => ({
                    "Name": loan.customerId?.fullName || "",
                    "Phone Number": loan.customerId?.mobile || "",
                    "Principal": loan.principalAmount || 0,
                    "Total Repayment": loan.totalRepayment || 0,
                    "Disbursement Amount": loan.disbursementAmount || 0,
                    "Disbursement UTR": loan.disbursementUTR || "",
                    "Disbursement Date": loan.disbursementDate
                        ? new Date(loan.disbursementDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" })
                        : "",
                    "Due Date": loan.nextDueDate
                        ? new Date(loan.nextDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" })
                        : "",
                    "DPD": loan.dpd || 0,
                }));
            }

            // ===== OTHER ROLES EXPORT (FULL DATA) =====
            else {
                exportData = loans.map(loan => ({
                    "Loan Number": loan.loanNumber || "",
                    "Customer Name": loan.customerId?.fullName || "",
                    "Customer Mobile": loan.customerId?.mobile || "",
                    "Principal Amount": loan.principalAmount || 0,
                    "Interest Rate": loan.interestRate || 0,
                    "Tenure": loan.tenure || 0,
                    "Tenure Unit": loan.tenureUnit || "",
                    "Total Repayment": loan.totalRepayment || 0,
                    "Disbursement Amount": loan.disbursementAmount || 0,
                    "Principal Outstanding": loan.principalOutstanding || 0,
                    "Interest Outstanding": loan.interestOutstanding || 0,
                    "Total Outstanding": loan.totalOutstanding || 0,
                    "Status": loan.status || "",
                    "DPD": loan.dpd || 0,
                    "DPD Bucket": loan.dpdBucket || "",
                    "Disbursement Date": loan.disbursementDate
                        ? new Date(loan.disbursementDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" })
                        : "",
                    "Due Date": loan.nextDueDate
                        ? new Date(loan.nextDueDate).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" })
                        : "",
                    "Created At": loan.createdAt
                        ? new Date(loan.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" })
                        : "",
                }));
            }

            // ===== Generate CSV =====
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
            const filename = `loans_export_${new Date().toISOString().split("T")[0]}.csv`;

            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

            return res.status(200).send(csvContent);

        }
    } catch (error) {
        console.error("Error exporting loans:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error",
        });
    }
}

export const exportLoansPhonebook = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        let { search, status, startDate, endDate, dpd } = req.query;

        // ===== Filters =====
        let filters = { isDeleted: { $ne: true } };

        if (role === "CUSTOMER") {
            filters.customerId = userId;
        }
        if (status) filters.status = status.toUpperCase();
        if (startDate || endDate) {
            filters.nextDueDate = {};
            if (startDate) filters.nextDueDate.$gte = new Date(startDate + "T00:00:00+05:30");
            if (endDate) filters.nextDueDate.$lte = new Date(endDate + "T23:59:59.999+05:30");
        }
        if (dpd) filters.dpd = { $gt: 0 };

        if (search) {
            const searchRegex = new RegExp(search, "i");
            const matchedCustomers = await CustomerModel.find({
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                    { email: searchRegex },
                ],
            }).select("_id");
            const customerIds = matchedCustomers.map(c => c._id);
            filters.$or = [
                { loanNumber: searchRegex },
                { customerId: { $in: customerIds } },
            ];
        }

        // ===== Fetch loans with full customer data =====
        const loans = await LoanModel.find(filters)
            .sort({ createdAt: -1 })
            .populate({
                path: "customerId",
                select: "fullName email mobile alternateMobile currentAddress permanentAddress",
            })
            .lean();

        if (!loans.length) {
            return res.status(200).json({ success: false, message: "No data to export" });
        }

        const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";

        const splitName = (fullName) => {
            if (!fullName) return { first: "", last: "" };
            const parts = fullName.trim().split(/\s+/);
            return { first: parts[0] || "", last: parts.slice(1).join(" ") || "" };
        };

        const buildAddress = (addr) => {
            if (!addr) return "";
            return [addr.line1, addr.line2, addr.city, addr.state, addr.pincode]
                .filter(Boolean).join(", ");
        };

        // ===== Map to phonebook format =====
        const headers = [
            "first_name", "last_name", "email", "priority", "skill_name",
            "contact_info:name", "contact_info:loan_id", "contact_info:email",
            "contact_info:city", "contact_info:loan_amount", "contact_info:due_date_repay_amount",
            "contact_info:repay_amount", "contact_info:disbursed_date", "contact_info:repay_date",
            "contact_info:roi", "contact_info:address", "contact_info:numeric", "contact_info:alt_numeric"
        ];

        const rows = loans.map(loan => {
            const cust = loan.customerId || {};
            const { first, last } = splitName(cust.fullName);
            const addr = cust.currentAddress || cust.permanentAddress || {};

            return [
                first,
                last,
                cust.email || "",
                loan.collectionPriority || loan.status || "",
                loan.productName || "PayDay Loan",
                cust.fullName || "",
                loan.loanNumber || "",
                cust.email || "",
                addr.city || "",
                loan.principalAmount || 0,
                loan.totalOutstanding || loan.totalRepayment || 0,
                loan.totalRepayment || 0,
                fmtDate(loan.disbursementDate),
                fmtDate(loan.nextDueDate || loan.maturityDate),
                loan.interestRate || 0,
                buildAddress(addr),
                cust.mobile || "",
                cust.alternateMobile || "",
            ];
        });

        // ===== Generate CSV =====
        const escapeCSV = (val) => {
            const str = String(val ?? "");
            if (str.includes(",") || str.includes('"') || str.includes("\n")) {
                return `"${str.replace(/"/g, '""')}"`;
            }
            return str;
        };

        const csvContent = [
            headers.join(","),
            ...rows.map(row => row.map(escapeCSV).join(","))
        ].join("\n");

        const filename = `loans_phonebook_export_${new Date().toISOString().split("T")[0]}.csv`;

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

        return res.status(200).send(csvContent);

    } catch (error) {
        console.error("Error exporting phonebook:", error);
        return res.status(500).json({ success: false, message: error.message || "Internal server error" });
    }
};

export const currentDayPayableAmount = async (req, res) => {
    try {
        const { loanId } = req.query;

        if (!loanId) {
            return res.status(400).json({ success: false, message: "Loan ID is required" });
        }

        const loan = await LoanModel.findById(loanId).lean();
        if (!loan) {
            return res.status(404).json({ success: false, message: "Loan not found" });
        }

        if (loan.status === "CLOSED") {
            return res.status(400).json({
                success: false,
                message: "Loan is already closed/paid",
            });
        }

        const {
            principalAmount,
            interestRate,
            tenure,
            disbursementDate,
            lateChargesPerDay = 50,
        } = loan;

        if (!disbursementDate) {
            return res.status(400).json({
                success: false,
                message: "Disbursement date missing",
            });
        }

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const disbursement = new Date(disbursementDate);
        disbursement.setHours(0, 0, 0, 0);

        if (today.getTime() < disbursement.getTime()) {
            return res.status(400).json({
                success: false,
                message: "Loan not yet disbursed",
            });
        }

        const currentDay = Math.floor((today.getTime() - disbursement.getTime()) / (1000 * 60 * 60 * 24)) + 1;

        const interestPerDay = (principalAmount * interestRate) / 100;

        const interestDays = Math.min(currentDay, tenure);
        const interestTill = interestPerDay * interestDays;

        const lateDays = Math.max(0, currentDay - tenure);
        const lateCharges = lateDays * lateChargesPerDay;

        const totalAmount = principalAmount + interestTill + lateCharges;

        return res.json({
            success: true,
            message: "Fetched current day payable amount",
            data: {
                principalAmount,
                tenure,
                disbursementDate,
                currentDay,

                interestPerDay: Number(interestPerDay.toFixed(2)),
                interestTill: Number(interestTill.toFixed(2)),

                lateDays,
                lateCharges,

                payableAmount: Number(totalAmount.toFixed(2)),
                isOverdue: lateDays > 0,
            },
        });
    } catch (error) {
        console.error(error);
        return res.status(500).json({
            success: false,
            message: "Server error",
        });
    }
};


// =====================================================
// E-MANDATE / SUBSCRIPTION SYNC ENDPOINTS
// =====================================================

/**
 * Sync mandate status for a single loan from Razorpay
 * POST /api/loans/:loanId/sync-mandate
 *
 * @access Admin, CEO, Collection Agent, Credit Manager
 */
export const syncMandateStatus = async (req, res) => {
    try {
        const { loanId } = req.params;

        if (!loanId) {
            return res.status(400).json({
                success: false,
                message: "Loan ID is required"
            });
        }

        console.log(`[MandateSync] Syncing mandate for loan: ${loanId}`);

        const result = await subscriptionSyncService.syncSingleSubscription(loanId);

        if (!result.success) {
            return res.status(400).json({
                success: false,
                message: result.error || "Failed to sync mandate status"
            });
        }

        return res.status(200).json({
            success: true,
            message: result.changed
                ? `Mandate status updated: ${result.previousStatus} → ${result.currentStatus}`
                : `Mandate status unchanged: ${result.currentStatus || 'No subscription'}`,
            data: {
                loanId: result.loan._id,
                loanNumber: result.loan.loanNumber,
                previousStatus: result.previousStatus,
                currentStatus: result.currentStatus,
                changed: result.changed,
                isCancelled: result.isCancelled,
                collectionMode: result.collectionMode
            }
        });

    } catch (error) {
        console.error("[MandateSync] Error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};


/**
 * Bulk sync all mandate statuses from Razorpay
 * POST /api/loans/bulk-sync-mandates
 *
 * @access Admin, CEO only (heavy operation)
 */
export const bulkSyncMandates = async (req, res) => {
    try {
        const { batchSize = 50, delayMs = 200 } = req.body;

        console.log(`[MandateSync] Starting bulk sync with batchSize=${batchSize}, delayMs=${delayMs}`);

        const result = await subscriptionSyncService.bulkSyncAllSubscriptions({
            batchSize,
            delayMs
        });

        if (!result.success) {
            return res.status(500).json({
                success: false,
                message: result.error || "Bulk sync failed"
            });
        }

        return res.status(200).json({
            success: true,
            message: `Bulk sync completed: ${result.synced} synced, ${result.cancelled} cancelled mandates found`,
            data: {
                total: result.total,
                synced: result.synced,
                failed: result.failed,
                cancelled: result.cancelled,
                active: result.active,
                noSubscription: result.noSubscription,
                errors: result.errors?.slice(0, 10) // Only return first 10 errors
            }
        });

    } catch (error) {
        console.error("[MandateSync] Bulk sync error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};


/**
 * Sync mandate data from Applications to Loans (no Razorpay API calls)
 * POST /api/loans/sync-mandates-from-apps
 *
 * This is faster than bulkSyncMandates as it doesn't call Razorpay API
 * It copies existing emandateCancelled data from applications to their loans
 *
 * @access Admin, CEO only
 */
export const syncMandatesFromApplications = async (req, res) => {
    try {
        console.log('[MandateSync] Starting sync from applications...');

        const result = await subscriptionSyncService.syncFromApplications();

        if (!result.success) {
            return res.status(500).json({
                success: false,
                message: result.error || "Sync failed"
            });
        }

        return res.status(200).json({
            success: true,
            message: `Sync completed: ${result.synced} loans updated`,
            data: result
        });

    } catch (error) {
        console.error("[MandateSync] Sync from applications error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/**
 * Get all loans with cancelled mandates
 * GET /api/loans/mandates/cancelled
 *
 * Query params: status, minOutstanding, dpdBucket, page, limit, sortBy, sortOrder
 *
 * @access Admin, CEO, Collection Agent
 */
export const getCancelledMandateLoans = async (req, res) => {
    try {
        const {
            status,
            minOutstanding,
            dpdBucket,
            collectionAgent,
            page = 1,
            limit = 50,
            sortBy = 'totalOutstanding',
            sortOrder = -1
        } = req.query;

        const result = await subscriptionSyncService.getLoansWithCancelledMandates({
            status,
            minOutstanding: minOutstanding ? parseFloat(minOutstanding) : 0,
            dpdBucket,
            collectionAgent,
            page: parseInt(page),
            limit: parseInt(limit),
            sortBy,
            sortOrder: parseInt(sortOrder)
        });

        if (!result.success) {
            return res.status(500).json({
                success: false,
                message: result.error || "Failed to fetch cancelled mandate loans"
            });
        }

        return res.status(200).json({
            success: true,
            message: `Found ${result.pagination.total} loans with cancelled/manual collection mandates`,
            data: result.data,
            pagination: result.pagination,
            summary: result.summary
        });

    } catch (error) {
        console.error("[MandateSync] Error fetching cancelled mandates:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};


/**
 * Get mandate statistics for dashboard
 * GET /api/loans/mandates/stats
 *
 * @access Admin, CEO
 */
export const getMandateStats = async (req, res) => {
    try {
        const result = await subscriptionSyncService.getMandateStats();

        if (!result.success) {
            return res.status(500).json({
                success: false,
                message: result.error || "Failed to fetch mandate stats"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Mandate statistics fetched successfully",
            data: result.data
        });

    } catch (error) {
        console.error("[MandateSync] Error fetching mandate stats:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};


/**
 * Mark a loan for manual collection (without Razorpay sync)
 * POST /api/loans/:loanId/mark-manual-collection
 *
 * @access Admin, CEO, Credit Manager
 */
export const markLoanForManualCollection = async (req, res) => {
    try {
        const { loanId } = req.params;
        const { reason = 'Mandate cancelled by customer' } = req.body;

        if (!loanId) {
            return res.status(400).json({
                success: false,
                message: "Loan ID is required"
            });
        }

        const result = await subscriptionSyncService.markForManualCollection(loanId, reason);

        if (!result.success) {
            return res.status(400).json({
                success: false,
                message: result.error || "Failed to mark for manual collection"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Loan marked for manual collection",
            data: {
                loanId: result.loan._id,
                loanNumber: result.loan.loanNumber,
                collectionMode: result.loan.collectionMode,
                reason
            }
        });

    } catch (error) {
        console.error("[MandateSync] Error marking manual collection:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/**
 * Get Loans by Communication Status
 * GET /api/loan/not-connected
 *
 * Returns loans where communicationStatus is NOT_CONNECTED
 */
export const getNotConnectedLoans = async (req, res) => {
    try {
        const { role, _id: userId } = req.user;
        const { page = 1, limit = 20, search, status, startDate, endDate } = req.query;

        // Authorization check
        if (!["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER", "COLLECTION_AGENT"].includes(role)) {
            return res.status(403).json({
                success: false,
                message: "Not authorized"
            });
        }

        const pageNumber = parseInt(page);
        const limitNumber = parseInt(limit);
        const skip = (pageNumber - 1) * limitNumber;

        // Build filter
        const filter = {
            communicationStatus: "NOT_CONNECTED",
            isDeleted: { $ne: true }
        };

        // Loan status filter
        if (status) {
            filter.status = status;
        }

        // Date range filter (Frontend sends IST dates, DB stores UTC)
        if (startDate || endDate) {
            filter.createdAt = {};
            if (startDate && startDate !== "undefined" && startDate !== "null") {
                const startUTC = new Date(startDate + "T00:00:00+05:30");
                if (!isNaN(startUTC.getTime())) {
                    filter.createdAt.$gte = startUTC;
                }
            }
            if (endDate && endDate !== "undefined" && endDate !== "null") {
                const endUTC = new Date(endDate + "T23:59:59.999+05:30");
                if (!isNaN(endUTC.getTime())) {
                    filter.createdAt.$lte = endUTC;
                }
            }
            if (Object.keys(filter.createdAt).length === 0) {
                delete filter.createdAt;
            }
        }

        // Search by loan number, customer name, or mobile
        if (search) {
            const searchRegex = new RegExp(search, "i");

            // Find matching customers
            const matchedCustomers = await CustomerModel.find({
                $or: [
                    { fullName: searchRegex },
                    { mobile: searchRegex },
                    { email: searchRegex }
                ]
            }).select("_id").lean();

            const customerIds = matchedCustomers.map(c => c._id);

            filter.$or = [
                { loanNumber: searchRegex },
                { customerId: { $in: customerIds } }
            ];
        }

        const [loans, total] = await Promise.all([
            LoanModel.find(filter)
                .populate("customerId", "fullName mobile email customerUniqueId")
                .select("loanNumber customerId principalAmount totalOutstanding status dpd communicationStatus nextDueDate internalNotes createdAt updatedAt")
                .sort({ updatedAt: -1 })
                .skip(skip)
                .limit(limitNumber)
                .lean(),
            LoanModel.countDocuments(filter)
        ]);

        // Get all unique addedBy IDs from last notes to populate user details
        const addedByIds = loans
            .filter(loan => loan.internalNotes?.length > 0)
            .map(loan => loan.internalNotes[loan.internalNotes.length - 1]?.addedBy)
            .filter(id => id && mongoose.Types.ObjectId.isValid(id));

        // Fetch user details for addedBy
        const users = addedByIds.length > 0
            ? await UserModel.find({ _id: { $in: addedByIds } })
                .select("_id fullName email mobile")
                .lean()
            : [];

        // Create user map for quick lookup
        const userMap = {};
        users.forEach(user => {
            userMap[user._id.toString()] = user;
        });

        // Format response
        const formattedData = loans.map(loan => {
            const lastNote = loan.internalNotes?.length > 0
                ? loan.internalNotes[loan.internalNotes.length - 1]
                : null;

            // Populate addedBy with user details
            let addedByDetails = null;
            if (lastNote?.addedBy) {
                const user = userMap[lastNote.addedBy.toString()];
                addedByDetails = user ? {
                    _id: user._id,
                    fullName: user.fullName,
                    email: user.email,
                    mobile: user.mobile
                } : { _id: lastNote.addedBy };
            }

            return {
                _id: loan._id,
                loanNumber: loan.loanNumber,
                customerId: loan.customerId?._id,
                customerName: loan.customerId?.fullName,
                customerMobile: loan.customerId?.mobile,
                customerEmail: loan.customerId?.email,
                principalAmount: loan.principalAmount,
                totalOutstanding: loan.totalOutstanding,
                status: loan.status,
                dpd: loan.dpd,
                communicationStatus: loan.communicationStatus,
                nextDueDate: loan.nextDueDate,
                lastNote: lastNote ? {
                    note: lastNote.note,
                    addedBy: addedByDetails,
                    addedAt: lastNote.addedAt
                } : null,
                totalNotes: loan.internalNotes?.length || 0,
                createdAt: loan.createdAt,
                updatedAt: loan.updatedAt
            };
        });

        return res.status(200).json({
            success: true,
            message: "Not connected loans fetched successfully",
            pagination: {
                total,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(total / limitNumber)
            },
            data: formattedData
        });

    } catch (error) {
        console.error("[GetNotConnectedLoans] Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch not connected loans",
            error: error.message
        });
    }
};




/**
 * Financial Metrics Dashboard
 * GET /api/loans/financialMetrics
 *
 * Returns financial figures with date filters:
 * - Net Disbursed (actual amount sent to customers)
 * - Net Disbursed + Processing Fees (before GST)
 * - Net Disbursed + Processing Fees + GST (Principal Amount)
 * - Total with Interest + GST (Total Repayment)
 * - Total Collection (payments received)
 * - Day-wise trends for charts
 * - Previous period comparison
 *
 * Query params: period (today, week, month, custom), startDate, endDate
 */
// export const financialMetrics = async (req, res) => {
//     try {
//         const { period = 'month', startDate, endDate } = req.query;

//         // Calculate date range based on period
//         let dateFilter = {};
//         let previousDateFilter = {};
//         const now = new Date();
//         let periodStartDate, periodEndDate, prevPeriodStartDate, prevPeriodEndDate;

//         if (period === 'today') {
//             periodStartDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
//             periodEndDate = new Date(periodStartDate);
//             periodEndDate.setDate(periodEndDate.getDate() + 1);
//             // Previous period = yesterday
//             prevPeriodStartDate = new Date(periodStartDate);
//             prevPeriodStartDate.setDate(prevPeriodStartDate.getDate() - 1);
//             prevPeriodEndDate = new Date(periodStartDate);
//             dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
//             previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
//         } else if (period === 'week') {
//             periodStartDate = new Date(now);
//             periodStartDate.setDate(now.getDate() - now.getDay()); // Start of week (Sunday)
//             periodStartDate.setHours(0, 0, 0, 0);
//             periodEndDate = new Date(periodStartDate);
//             periodEndDate.setDate(periodEndDate.getDate() + 7);
//             // Previous period = last week
//             prevPeriodStartDate = new Date(periodStartDate);
//             prevPeriodStartDate.setDate(prevPeriodStartDate.getDate() - 7);
//             prevPeriodEndDate = new Date(periodStartDate);
//             dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
//             previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
//         } else if (period === 'month') {
//             periodStartDate = new Date(now.getFullYear(), now.getMonth(), 1);
//             periodEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
//             // Previous period = last month
//             prevPeriodStartDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
//             prevPeriodEndDate = new Date(periodStartDate);
//             dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
//             previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
//         } else if (period === 'custom' && startDate && endDate) {
//             periodStartDate = new Date(startDate);
//             periodEndDate = new Date(new Date(endDate).setHours(23, 59, 59, 999));
//             // Previous period = same duration before start date
//             const durationMs = periodEndDate - periodStartDate;
//             prevPeriodEndDate = new Date(periodStartDate);
//             prevPeriodStartDate = new Date(periodStartDate.getTime() - durationMs);
//             dateFilter = { $gte: periodStartDate, $lte: periodEndDate };
//             previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
//         } else {
//             // Default to all time if no valid period
//             dateFilter = null;
//             previousDateFilter = null;
//         }

//         // Build match conditions
//         const loanMatchCondition = { isDeleted: { $ne: true } };
//         const prevLoanMatchCondition = { isDeleted: { $ne: true } };
//         if (dateFilter) {
//             loanMatchCondition.disbursementDate = dateFilter;
//             prevLoanMatchCondition.disbursementDate = previousDateFilter;
//         }

//         const paymentMatchCondition = {
//             status: "SUCCESS",
//             paymentType: { $nin: ["DISBURSEMENT"] }
//         };
//         const prevPaymentMatchCondition = {
//             status: "SUCCESS",
//             paymentType: { $nin: ["DISBURSEMENT"] }
//         };
//         if (dateFilter) {
//             paymentMatchCondition.paymentDate = dateFilter;
//             prevPaymentMatchCondition.paymentDate = previousDateFilter;
//         }

//         // Run all aggregations in parallel
//         const [
//             loanMetrics,
//             collectionMetrics,
//             prevLoanMetrics,
//             prevCollectionMetrics,
//             dailyDisbursements,
//             dailyCollections
//         ] = await Promise.all([
//             // Current period - Loan metrics
//             LoanModel.aggregate([
//                 { $match: loanMatchCondition },
//                 {
//                     $group: {
//                         _id: null,
//                         netDisbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
//                         totalPrincipal: { $sum: { $ifNull: ["$principalAmount", 0] } },
//                         totalProcessingFees: { $sum: { $ifNull: ["$processingFee", 0] } },
//                         totalGST: { $sum: { $ifNull: ["$gstOnProcessingFee", 0] } },
//                         totalInterest: { $sum: { $ifNull: ["$totalInterest", 0] } },
//                         totalRepayment: { $sum: { $ifNull: ["$totalRepayment", 0] } },
//                         loanCount: { $sum: 1 }
//                     }
//                 }
//             ]).allowDiskUse(true),

//             // Current period - Collection metrics
//             PaymentModel.aggregate([
//                 { $match: paymentMatchCondition },
//                 {
//                     $group: {
//                         _id: null,
//                         totalCollection: { $sum: { $ifNull: ["$amount", 0] } },
//                         principalCollected: { $sum: { $ifNull: ["$allocation.principal", 0] } },
//                         interestCollected: { $sum: { $ifNull: ["$allocation.interest", 0] } },
//                         lateChargesCollected: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } },
//                         bounceChargesCollected: { $sum: { $ifNull: ["$allocation.bounceCharges", 0] } },
//                         otherChargesCollected: { $sum: { $ifNull: ["$allocation.otherCharges", 0] } },
//                         paymentCount: { $sum: 1 }
//                     }
//                 }
//             ]).allowDiskUse(true),

//             // Previous period - Loan metrics (for comparison)
//             previousDateFilter ? LoanModel.aggregate([
//                 { $match: prevLoanMatchCondition },
//                 {
//                     $group: {
//                         _id: null,
//                         netDisbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
//                         totalPrincipal: { $sum: { $ifNull: ["$principalAmount", 0] } },
//                         totalProcessingFees: { $sum: { $ifNull: ["$processingFee", 0] } },
//                         totalRepayment: { $sum: { $ifNull: ["$totalRepayment", 0] } },
//                         loanCount: { $sum: 1 }
//                     }
//                 }
//             ]).allowDiskUse(true) : Promise.resolve([]),

//             // Previous period - Collection metrics (for comparison)
//             previousDateFilter ? PaymentModel.aggregate([
//                 { $match: prevPaymentMatchCondition },
//                 {
//                     $group: {
//                         _id: null,
//                         totalCollection: { $sum: { $ifNull: ["$amount", 0] } },
//                         paymentCount: { $sum: 1 }
//                     }
//                 }
//             ]).allowDiskUse(true) : Promise.resolve([]),

//             // Day-wise disbursements (for trends chart)
//             dateFilter ? LoanModel.aggregate([
//                 { $match: loanMatchCondition },
//                 {
//                     $group: {
//                         _id: {
//                             $dateToString: { format: "%Y-%m-%d", date: "$disbursementDate" }
//                         },
//                         disbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
//                         principal: { $sum: { $ifNull: ["$principalAmount", 0] } },
//                         fees: { $sum: { $ifNull: ["$processingFee", 0] } },
//                         gst: { $sum: { $ifNull: ["$gstOnProcessingFee", 0] } },
//                         interest: { $sum: { $ifNull: ["$totalInterest", 0] } },
//                         repayable: { $sum: { $ifNull: ["$totalRepayment", 0] } },
//                         count: { $sum: 1 }
//                     }
//                 },
//                 { $sort: { _id: 1 } }
//             ]).allowDiskUse(true) : Promise.resolve([]),

//             // Day-wise collections (for trends chart)
//             dateFilter ? PaymentModel.aggregate([
//                 { $match: paymentMatchCondition },
//                 {
//                     $group: {
//                         _id: {
//                             $dateToString: { format: "%Y-%m-%d", date: "$paymentDate" }
//                         },
//                         collected: { $sum: { $ifNull: ["$amount", 0] } },
//                         principal: { $sum: { $ifNull: ["$allocation.principal", 0] } },
//                         interest: { $sum: { $ifNull: ["$allocation.interest", 0] } },
//                         lateCharges: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } },
//                         count: { $sum: 1 }
//                     }
//                 },
//                 { $sort: { _id: 1 } }
//             ]).allowDiskUse(true) : Promise.resolve([])
//         ]);

//         // Extract current period results
//         const loans = loanMetrics[0] || {
//             netDisbursed: 0, totalPrincipal: 0, totalProcessingFees: 0,
//             totalGST: 0, totalInterest: 0, totalRepayment: 0, loanCount: 0
//         };

//         const collections = collectionMetrics[0] || {
//             totalCollection: 0, principalCollected: 0, interestCollected: 0,
//             lateChargesCollected: 0, bounceChargesCollected: 0, otherChargesCollected: 0, paymentCount: 0
//         };

//         // Extract previous period results
//         const prevLoans = prevLoanMetrics[0] || {
//             netDisbursed: 0, totalPrincipal: 0, totalProcessingFees: 0, totalRepayment: 0, loanCount: 0
//         };
//         const prevCollections = prevCollectionMetrics[0] || { totalCollection: 0, paymentCount: 0 };

//         // Calculate derived metrics
//         const netDisbursedWithFees = loans.netDisbursed + loans.totalProcessingFees;
//         const netDisbursedWithFeesAndGST = loans.totalPrincipal;
//         const totalWithGSTAndInterest = loans.totalRepayment;

//         // Calculate percentage changes
//         const calcChange = (current, previous) => {
//             if (previous === 0) return current > 0 ? 100 : 0;
//             return ((current - previous) / previous) * 100;
//         };

//         // Merge daily data for trends (combine disbursements and collections by date)
//         const dailyDataMap = new Map();

//         dailyDisbursements.forEach(d => {
//             dailyDataMap.set(d._id, {
//                 date: d._id,
//                 disbursed: d.disbursed,
//                 principal: d.principal,
//                 fees: d.fees,
//                 gst: d.gst,
//                 interestExpected: d.interest,
//                 repayable: d.repayable,
//                 loansCount: d.count,
//                 collected: 0,
//                 principalCollected: 0,
//                 interestCollected: 0,
//                 lateChargesCollected: 0,
//                 paymentsCount: 0
//             });
//         });

//         dailyCollections.forEach(c => {
//             if (dailyDataMap.has(c._id)) {
//                 const existing = dailyDataMap.get(c._id);
//                 existing.collected = c.collected;
//                 existing.principalCollected = c.principal;
//                 existing.interestCollected = c.interest;
//                 existing.lateChargesCollected = c.lateCharges;
//                 existing.paymentsCount = c.count;
//             } else {
//                 dailyDataMap.set(c._id, {
//                     date: c._id,
//                     disbursed: 0,
//                     principal: 0,
//                     fees: 0,
//                     gst: 0,
//                     interestExpected: 0,
//                     repayable: 0,
//                     loansCount: 0,
//                     collected: c.collected,
//                     principalCollected: c.principal,
//                     interestCollected: c.interest,
//                     lateChargesCollected: c.lateCharges,
//                     paymentsCount: c.count
//                 });
//             }
//         });

//         // Sort by date
//         const dailyTrends = Array.from(dailyDataMap.values()).sort((a, b) =>
//             new Date(a.date) - new Date(b.date)
//         );

//         return res.status(200).json({
//             success: true,
//             message: "Financial metrics fetched successfully",
//             data: {
//                 period,
//                 dateRange: dateFilter ? {
//                     startDate: periodStartDate,
//                     endDate: periodEndDate
//                 } : null,

//                 // Disbursement Metrics
//                 disbursement: {
//                     netDisbursed: loans.netDisbursed,
//                     netDisbursedWithFees: netDisbursedWithFees,
//                     netDisbursedWithFeesAndGST: netDisbursedWithFeesAndGST,
//                     totalWithGSTAndInterest: totalWithGSTAndInterest,
//                     loanCount: loans.loanCount,
//                     breakdown: {
//                         processingFees: loans.totalProcessingFees,
//                         gstOnFees: loans.totalGST,
//                         totalInterest: loans.totalInterest
//                     }
//                 },

//                 // Collection Metrics
//                 collection: {
//                     totalCollection: collections.totalCollection,
//                     paymentCount: collections.paymentCount,
//                     breakdown: {
//                         principal: collections.principalCollected,
//                         interest: collections.interestCollected,
//                         lateCharges: collections.lateChargesCollected,
//                         bounceCharges: collections.bounceChargesCollected,
//                         otherCharges: collections.otherChargesCollected
//                     }
//                 },

//                 // Summary
//                 summary: {
//                     netDisbursed: loans.netDisbursed,
//                     principalAmount: netDisbursedWithFeesAndGST,
//                     totalRepayable: totalWithGSTAndInterest,
//                     totalCollected: collections.totalCollection,
//                     outstandingExpected: totalWithGSTAndInterest - collections.totalCollection
//                 },

//                 // Day-wise trends for charts
//                 trends: {
//                     daily: dailyTrends
//                 },

//                 // Previous period comparison
//                 comparison: {
//                     previousPeriod: {
//                         dateRange: previousDateFilter ? {
//                             startDate: prevPeriodStartDate,
//                             endDate: prevPeriodEndDate
//                         } : null,
//                         netDisbursed: prevLoans.netDisbursed,
//                         totalRepayable: prevLoans.totalRepayment,
//                         totalCollected: prevCollections.totalCollection,
//                         loanCount: prevLoans.loanCount,
//                         paymentCount: prevCollections.paymentCount
//                     },
//                     percentChange: {
//                         netDisbursed: calcChange(loans.netDisbursed, prevLoans.netDisbursed),
//                         totalRepayable: calcChange(loans.totalRepayment, prevLoans.totalRepayment),
//                         totalCollected: calcChange(collections.totalCollection, prevCollections.totalCollection),
//                         loanCount: calcChange(loans.loanCount, prevLoans.loanCount),
//                         paymentCount: calcChange(collections.paymentCount, prevCollections.paymentCount)
//                     }
//                 }
//             }
//         });

//     } catch (error) {
//         console.error("[FinancialMetrics] Error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch financial metrics",
//             error: error.message
//         });
//     }
// };


export const financialMetrics = async (req, res) => {
    try {
        const { period = 'month', startDate, endDate } = req.query;

        // IST is UTC+5:30 (330 minutes ahead of UTC)
        const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // 19800000 ms

        // Helper: get current time in IST as a Date object (still UTC internally, but represents IST wall clock)
        const nowUTC = new Date();
        const nowIST = new Date(nowUTC.getTime() + IST_OFFSET_MS);

        // Helper: get IST midnight for a given IST date, returned as UTC Date
        // e.g. IST midnight 2026-02-06 00:00:00 IST = 2026-02-05 18:30:00 UTC
        const getISTMidnightAsUTC = (year, month, day) => {
            // Create IST midnight, then subtract offset to get UTC
            const istMidnight = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
            return new Date(istMidnight.getTime() - IST_OFFSET_MS);
        };

        // IST "now" components (year, month, day, dayOfWeek in IST)
        const istYear = nowIST.getUTCFullYear();
        const istMonth = nowIST.getUTCMonth();
        const istDay = nowIST.getUTCDate();
        const istDayOfWeek = nowIST.getUTCDay(); // 0=Sunday

        // Calculate date range based on period
        let dateFilter = {};
        let previousDateFilter = {};
        let periodStartDate, periodEndDate, prevPeriodStartDate, prevPeriodEndDate;

        if (period === '1h') {
            // Last 1 hour from current IST time (relative, no midnight needed)
            periodStartDate = new Date(nowUTC.getTime() - 1 * 60 * 60 * 1000);
            periodEndDate = new Date(nowUTC);
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 1 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lte: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === '6h') {
            periodStartDate = new Date(nowUTC.getTime() - 6 * 60 * 60 * 1000);
            periodEndDate = new Date(nowUTC);
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 6 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lte: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === '12h') {
            periodStartDate = new Date(nowUTC.getTime() - 12 * 60 * 60 * 1000);
            periodEndDate = new Date(nowUTC);
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 12 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lte: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === '24h') {
            periodStartDate = new Date(nowUTC.getTime() - 24 * 60 * 60 * 1000);
            periodEndDate = new Date(nowUTC);
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 24 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lte: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === 'today') {
            // Today in IST: midnight IST → next midnight IST (stored as UTC)
            periodStartDate = getISTMidnightAsUTC(istYear, istMonth, istDay);
            periodEndDate = new Date(periodStartDate.getTime() + 24 * 60 * 60 * 1000);
            // Previous period = yesterday in IST
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 24 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === 'week') {
            // Start of week (Sunday) in IST
            const sundayDay = istDay - istDayOfWeek; // may go negative, that's fine for Date.UTC
            periodStartDate = getISTMidnightAsUTC(istYear, istMonth, sundayDay);
            periodEndDate = new Date(periodStartDate.getTime() + 7 * 24 * 60 * 60 * 1000);
            // Previous period = last week in IST
            prevPeriodStartDate = new Date(periodStartDate.getTime() - 7 * 24 * 60 * 60 * 1000);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === 'month') {
            // 1st of current month in IST → 1st of next month in IST
            periodStartDate = getISTMidnightAsUTC(istYear, istMonth, 1);
            periodEndDate = getISTMidnightAsUTC(istYear, istMonth + 1, 1);
            // Previous period = last month in IST
            prevPeriodStartDate = getISTMidnightAsUTC(istYear, istMonth - 1, 1);
            prevPeriodEndDate = new Date(periodStartDate);
            dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else if (period === 'custom' && startDate && endDate) {
            // Custom dates are assumed to be in IST (YYYY-MM-DD from the frontend)
            // Start: beginning of startDate in IST, End: end of endDate in IST
            const [sy, sm, sd] = startDate.split('-').map(Number);
            const [ey, em, ed] = endDate.split('-').map(Number);
            periodStartDate = getISTMidnightAsUTC(sy, sm - 1, sd);
            // End of endDate in IST = midnight of next day in IST
            periodEndDate = getISTMidnightAsUTC(ey, em - 1, ed + 1);
            // Previous period = same duration before start date
            const durationMs = periodEndDate.getTime() - periodStartDate.getTime();
            prevPeriodEndDate = new Date(periodStartDate);
            prevPeriodStartDate = new Date(periodStartDate.getTime() - durationMs);
            dateFilter = { $gte: periodStartDate, $lt: periodEndDate };
            previousDateFilter = { $gte: prevPeriodStartDate, $lt: prevPeriodEndDate };
        } else {
            // Default to all time if no valid period
            dateFilter = null;
            previousDateFilter = null;
        }

        // Build match conditions
        const loanMatchCondition = { isDeleted: { $ne: true } };
        const prevLoanMatchCondition = { isDeleted: { $ne: true } };
        if (dateFilter) {
            loanMatchCondition.disbursementDate = dateFilter;
            prevLoanMatchCondition.disbursementDate = previousDateFilter;
        }

        const paymentMatchCondition = {
            status: "SUCCESS",
            paymentType: { $nin: ["DISBURSEMENT"] }
        };
        const prevPaymentMatchCondition = {
            status: "SUCCESS",
            paymentType: { $nin: ["DISBURSEMENT"] }
        };
        if (dateFilter) {
            paymentMatchCondition.paymentDate = dateFilter;
            prevPaymentMatchCondition.paymentDate = previousDateFilter;
        }

        // Run all aggregations in parallel
        const [
            loanMetrics,
            collectionMetrics,
            prevLoanMetrics,
            prevCollectionMetrics,
            dailyDisbursements,
            dailyCollections
        ] = await Promise.all([
            // Current period - Loan metrics
            LoanModel.aggregate([
                { $match: loanMatchCondition },
                {
                    $group: {
                        _id: null,
                        netDisbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
                        totalPrincipal: { $sum: { $ifNull: ["$principalAmount", 0] } },
                        totalProcessingFees: { $sum: { $ifNull: ["$processingFee", 0] } },
                        totalGST: { $sum: { $ifNull: ["$gstOnProcessingFee", 0] } },
                        totalInterest: { $sum: { $ifNull: ["$totalInterest", 0] } },
                        totalRepayment: { $sum: { $ifNull: ["$totalRepayment", 0] } },
                        loanCount: { $sum: 1 }
                    }
                }
            ]).allowDiskUse(true),

            // Current period - Collection metrics
            PaymentModel.aggregate([
                { $match: paymentMatchCondition },
                {
                    $group: {
                        _id: null,
                        totalCollection: { $sum: { $ifNull: ["$amount", 0] } },
                        principalCollected: { $sum: { $ifNull: ["$allocation.principal", 0] } },
                        interestCollected: { $sum: { $ifNull: ["$allocation.interest", 0] } },
                        lateChargesCollected: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } },
                        bounceChargesCollected: { $sum: { $ifNull: ["$allocation.bounceCharges", 0] } },
                        otherChargesCollected: { $sum: { $ifNull: ["$allocation.otherCharges", 0] } },
                        paymentCount: { $sum: 1 }
                    }
                }
            ]).allowDiskUse(true),

            // Previous period - Loan metrics (for comparison)
            previousDateFilter ? LoanModel.aggregate([
                { $match: prevLoanMatchCondition },
                {
                    $group: {
                        _id: null,
                        netDisbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
                        totalPrincipal: { $sum: { $ifNull: ["$principalAmount", 0] } },
                        totalProcessingFees: { $sum: { $ifNull: ["$processingFee", 0] } },
                        totalRepayment: { $sum: { $ifNull: ["$totalRepayment", 0] } },
                        loanCount: { $sum: 1 }
                    }
                }
            ]).allowDiskUse(true) : Promise.resolve([]),

            // Previous period - Collection metrics (for comparison)
            previousDateFilter ? PaymentModel.aggregate([
                { $match: prevPaymentMatchCondition },
                {
                    $group: {
                        _id: null,
                        totalCollection: { $sum: { $ifNull: ["$amount", 0] } },
                        paymentCount: { $sum: 1 }
                    }
                }
            ]).allowDiskUse(true) : Promise.resolve([]),

            // Day-wise disbursements (for trends chart) — grouped by IST date
            dateFilter ? LoanModel.aggregate([
                { $match: loanMatchCondition },
                {
                    $group: {
                        _id: {
                            $dateToString: { format: "%Y-%m-%d", date: "$disbursementDate", timezone: "+05:30" }
                        },
                        disbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
                        principal: { $sum: { $ifNull: ["$principalAmount", 0] } },
                        fees: { $sum: { $ifNull: ["$processingFee", 0] } },
                        gst: { $sum: { $ifNull: ["$gstOnProcessingFee", 0] } },
                        interest: { $sum: { $ifNull: ["$totalInterest", 0] } },
                        repayable: { $sum: { $ifNull: ["$totalRepayment", 0] } },
                        count: { $sum: 1 }
                    }
                },
                { $sort: { _id: 1 } }
            ]).allowDiskUse(true) : Promise.resolve([]),

            // Day-wise collections (for trends chart) — grouped by IST date
            dateFilter ? PaymentModel.aggregate([
                { $match: paymentMatchCondition },
                {
                    $group: {
                        _id: {
                            $dateToString: { format: "%Y-%m-%d", date: "$paymentDate", timezone: "+05:30" }
                        },
                        collected: { $sum: { $ifNull: ["$amount", 0] } },
                        principal: { $sum: { $ifNull: ["$allocation.principal", 0] } },
                        interest: { $sum: { $ifNull: ["$allocation.interest", 0] } },
                        lateCharges: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } },
                        count: { $sum: 1 }
                    }
                },
                { $sort: { _id: 1 } }
            ]).allowDiskUse(true) : Promise.resolve([])
        ]);

        // Extract current period results
        const loans = loanMetrics[0] || {
            netDisbursed: 0, totalPrincipal: 0, totalProcessingFees: 0,
            totalGST: 0, totalInterest: 0, totalRepayment: 0, loanCount: 0
        };

        const collections = collectionMetrics[0] || {
            totalCollection: 0, principalCollected: 0, interestCollected: 0,
            lateChargesCollected: 0, bounceChargesCollected: 0, otherChargesCollected: 0, paymentCount: 0
        };

        // Extract previous period results
        const prevLoans = prevLoanMetrics[0] || {
            netDisbursed: 0, totalPrincipal: 0, totalProcessingFees: 0, totalRepayment: 0, loanCount: 0
        };
        const prevCollections = prevCollectionMetrics[0] || { totalCollection: 0, paymentCount: 0 };

        // Calculate derived metrics
        const netDisbursedWithFees = loans.netDisbursed + loans.totalProcessingFees;
        const netDisbursedWithFeesAndGST = loans.totalPrincipal;
        const totalWithGSTAndInterest = loans.totalRepayment;

        // Calculate percentage changes
        const calcChange = (current, previous) => {
            if (previous === 0) return current > 0 ? 100 : 0;
            return ((current - previous) / previous) * 100;
        };

        // Merge daily data for trends (combine disbursements and collections by date)
        const dailyDataMap = new Map();

        dailyDisbursements.forEach(d => {
            dailyDataMap.set(d._id, {
                date: d._id,
                disbursed: d.disbursed,
                principal: d.principal,
                fees: d.fees,
                gst: d.gst,
                interestExpected: d.interest,
                repayable: d.repayable,
                loansCount: d.count,
                collected: 0,
                principalCollected: 0,
                interestCollected: 0,
                lateChargesCollected: 0,
                paymentsCount: 0
            });
        });

        dailyCollections.forEach(c => {
            if (dailyDataMap.has(c._id)) {
                const existing = dailyDataMap.get(c._id);
                existing.collected = c.collected;
                existing.principalCollected = c.principal;
                existing.interestCollected = c.interest;
                existing.lateChargesCollected = c.lateCharges;
                existing.paymentsCount = c.count;
            } else {
                dailyDataMap.set(c._id, {
                    date: c._id,
                    disbursed: 0,
                    principal: 0,
                    fees: 0,
                    gst: 0,
                    interestExpected: 0,
                    repayable: 0,
                    loansCount: 0,
                    collected: c.collected,
                    principalCollected: c.principal,
                    interestCollected: c.interest,
                    lateChargesCollected: c.lateCharges,
                    paymentsCount: c.count
                });
            }
        });

        // Sort by date
        const dailyTrends = Array.from(dailyDataMap.values()).sort((a, b) =>
            new Date(a.date) - new Date(b.date)
        );

        return res.status(200).json({
            success: true,
            message: "Financial metrics fetched successfully",
            data: {
                period,
                dateRange: dateFilter ? {
                    startDate: periodStartDate,
                    endDate: periodEndDate
                } : null,

                // Disbursement Metrics
                disbursement: {
                    netDisbursed: loans.netDisbursed,
                    netDisbursedWithFees: netDisbursedWithFees,
                    netDisbursedWithFeesAndGST: netDisbursedWithFeesAndGST,
                    totalWithGSTAndInterest: totalWithGSTAndInterest,
                    loanCount: loans.loanCount,
                    breakdown: {
                        processingFees: loans.totalProcessingFees,
                        gstOnFees: loans.totalGST,
                        totalInterest: loans.totalInterest
                    }
                },

                // Collection Metrics
                collection: {
                    totalCollection: collections.totalCollection,
                    paymentCount: collections.paymentCount,
                    breakdown: {
                        principal: collections.principalCollected,
                        interest: collections.interestCollected,
                        lateCharges: collections.lateChargesCollected,
                        bounceCharges: collections.bounceChargesCollected,
                        otherCharges: collections.otherChargesCollected
                    }
                },

                // Summary
                summary: {
                    netDisbursed: loans.netDisbursed,
                    principalAmount: netDisbursedWithFeesAndGST,
                    totalRepayable: totalWithGSTAndInterest,
                    totalCollected: collections.totalCollection,
                    outstandingExpected: totalWithGSTAndInterest - collections.totalCollection
                },

                // Day-wise trends for charts
                trends: {
                    daily: dailyTrends
                },

                // Previous period comparison
                comparison: {
                    previousPeriod: {
                        dateRange: previousDateFilter ? {
                            startDate: prevPeriodStartDate,
                            endDate: prevPeriodEndDate
                        } : null,
                        netDisbursed: prevLoans.netDisbursed,
                        totalRepayable: prevLoans.totalRepayment,
                        totalCollected: prevCollections.totalCollection,
                        loanCount: prevLoans.loanCount,
                        paymentCount: prevCollections.paymentCount
                    },
                    percentChange: {
                        netDisbursed: calcChange(loans.netDisbursed, prevLoans.netDisbursed),
                        totalRepayable: calcChange(loans.totalRepayment, prevLoans.totalRepayment),
                        totalCollected: calcChange(collections.totalCollection, prevCollections.totalCollection),
                        loanCount: calcChange(loans.loanCount, prevLoans.loanCount),
                        paymentCount: calcChange(collections.paymentCount, prevCollections.paymentCount)
                    }
                }
            }
        });

    } catch (error) {
        console.error('Error in financialMetrics:', error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch financial metrics",
            error: error.message
        });
    }
};

//updated code
export const loanUpdate = async (req, res) => {
    try {
        const { loanId, data } = req.body;

        if (!loanId || !mongoose.Types.ObjectId.isValid(loanId)) {
            return res.status(400).json({ success: false, message: "Invalid loanId" });
        }

        if (!data || typeof data !== "object") {
            return res.status(400).json({ success: false, message: "Invalid data" });
        }

        // 🔥 clean data
        delete data._id;
        delete data.createdAt;
        delete data.updatedAt;

        Object.keys(data).forEach(
            key => data[key] === undefined && delete data[key]
        );

        const loan = await LoanModel.findByIdAndUpdate(
            loanId,
            { $set: data },
            { new: true } // runValidators hatao
        );

        if (!loan) {
            return res.status(404).json({ success: false, message: "Loan not found" });
        }

        return res.status(200).json({
            success: true,
            message: "Loan updated successfully"
        });

    } catch (error) {
        console.error("loanUpdate error =>", {
            name: error.name,
            message: error.message,
            code: error.code,
            stack: error.stack,
            errors: error.errors
        });

        return res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: {
                name: error.name,
                message: error.message,
                code: error.code || null,
                errors: error.errors || null
            }
        });
    }
};

//correct code 
// export const loanUpdate = async (req, res) => {
//     try {
//         const { loanId, data } = req.body;

//         /* ---------- Validation ---------- */
//         if (!loanId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "loanId is required"
//             });
//         }

//         if (!mongoose.Types.ObjectId.isValid(loanId)) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Invalid loanId format"
//             });
//         }

//         if (!data || typeof data !== "object" || Object.keys(data).length === 0) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Valid update data is required"
//             });
//         }

//         /* ---------- Update ---------- */
//         const loan = await LoanModel.findByIdAndUpdate(
//             loanId,
//             { $set: data },
//             {
//                 new: true,
//                 runValidators: true
//             }
//         ).lean();

//         if (!loan) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Loan not found"
//             });
//         }

//         return res.status(200).json({
//             success: true,
//             message: "Loan updated successfully",
//             // data: loan
//         });

//     } catch (error) {
//         console.error("loanUpdate error:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Internal server error"
//         });
//     }


// }

// export const getLoanInfo = async (req, res) => {
//     const { loanNumbers } = req.body;

//     if (!loanNumbers || !Array.isArray(loanNumbers)) {
//         return res.status(400).json({
//             success: false,
//             message: "loanNumbers array is required",
//         });
//     }

//     try {
//         const loans = await LoanModel.find({
//             loanNumber: { $in: loanNumbers },
//         })
//             .select("loanNumber disbursementDate closureDate customerId")
//             .populate({
//                 path: "customerId",
//                 select: "fullName aadhaarNumber panCard mobile currentAddress permanentAddress",
//             })
//             .lean();

//         // const formattedData = loans.map((loan) => ({
//         //     "Full Name": loan.customerId.fullName || "",
//         //     "Account Number": loan.loanNumber || "",
//         //     "Aadhar Number": loan.customerId.aadhaarNumber || "",
//         //     "PH-NO": loan.customerId?.mobile || "",
//         //     "PAN-NO": loan.customerId?.panCard || "",
//         //     "ADDRESS":
//         //         loan.customerId?.currentAddress ||
//         //         loan.customerId?.permanentAddress ||
//         //         "",
//         //     "DOD": loan.disbursementDate
//         //         ? new Date(loan.disbursementDate).toISOString().split("T")[0]
//         //         : "",
//         //     "DOC": loan.closureDate
//         //         ? new Date(loan.closureDate).toISOString().split("T")[0]
//         //         : "",
//         // }));

//         const formattedData = loans.map((loan) => ({
//             fullName: loan.customerId?.fullName || "",
//             accountNumber: loan.loanNumber || "",
//             aadharNumber: loan.customerId?.aadhaarNumber || "",
//             accountNumber: loan.loanNumber,
//             phNo: loan.customerId?.mobile || "",
//             panNo: loan.customerId?.panCard || "",
//             address:
//                 loan.customerId?.currentAddress?.fullAddress ||
//                 loan.customerId?.permanentAddress?.fullAddress ||
//                 "",
//             dod: loan.disbursementDate || "",
//             doc: loan.closureDate || "",
//         }));

//         if (!formattedData.length) {
//             return res.status(200).send("No data found");
//         }

//         // // Generate CSV (same logic as reference code)
//         // const headers = Object.keys(exportData[0]);

//         // const csvRows = [
//         //     headers.join(","),
//         //     ...exportData.map(row =>
//         //         headers.map(header => {
//         //             const value = row[header];
//         //             if (
//         //                 typeof value === "string" &&
//         //                 (value.includes(",") || value.includes('"') || value.includes("\n"))
//         //             ) {
//         //                 return `"${value.replace(/"/g, '""')}"`;
//         //             }
//         //             return value;
//         //         }).join(",")
//         //     ),
//         // ];

//         // const csvContent = csvRows.join("\n");
//         // const filename = `loan_export_${new Date().toISOString().split("T")[0]}.csv`;

//         // res.setHeader("Content-Type", "text/csv; charset=utf-8");
//         // res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
//         // res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

//         return res.status(200).json({
//             success: true,
//             loanInfo: formattedData
//         })
//     } catch (error) {
//         return res.status(500).json({
//             success: false,
//             message: "Unable to fetch loan details of the customer"
//         });
//     }
// };

export const getLoanInfo = async (req, res) => {
    const { loanNumbers } = req.body;

    if (!loanNumbers || !Array.isArray(loanNumbers)) {
        return res.status(400).json({
            success: false,
            message: "loanNumbers array is required",
        });
    }

    try {
        const loans = await LoanModel.find({
            loanNumber: { $in: loanNumbers },
        })
            .select("loanNumber disbursementDate closureDate customerId")
            .populate({
                path: "customerId",
                select: "fullName aadhaarNumber panCard mobile currentAddress permanentAddress",
            })
            .lean();

        const formattedData = loans.map((loan) => ({
            fullName: loan.customerId?.fullName || "",
            accountNumber: loan.loanNumber || "",
            aadharNumber: loan.customerId?.aadhaarNumber || "",
            phNo: loan.customerId?.mobile || "",
            panNo: loan.customerId?.panCard || "",
            address:
                loan.customerId?.currentAddress?.fullAddress ||
                loan.customerId?.permanentAddress?.fullAddress ||
                "",
            dod: loan.disbursementDate
                ? new Date(loan.disbursementDate).toISOString().split("T")[0]
                : "",
            doc: loan.closureDate
                ? new Date(loan.closureDate).toISOString().split("T")[0]
                : "",
        }));

        if (!formattedData.length) {
            return res.status(200).send("No data found");
        }

        /* ---------- CSV GENERATION ---------- */
        const headers = Object.keys(formattedData[0]);

        const csvRows = [
            headers.join(","),
            ...formattedData.map(row =>
                headers.map(header => {
                    const value = row[header] ?? "";
                    if (
                        typeof value === "string" &&
                        (value.includes(",") || value.includes('"') || value.includes("\n"))
                    ) {
                        return `"${value.replace(/"/g, '""')}"`;
                    }
                    return value;
                }).join(",")
            ),
        ];

        const csvContent = csvRows.join("\n");
        const filename = `loan_export_${new Date().toISOString().split("T")[0]}.csv`;

        /* ---------- RESPONSE AS CSV ---------- */
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

        return res.status(200).send(csvContent);

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Unable to fetch loan details of the customer",
        });
    }

};

export const getLoanFullDetails = async (req, res) => {
    try {
        const { loanNumbers } = req.body;

        /* ===============================
           0️⃣ VALIDATION
        =============================== */
        if (!Array.isArray(loanNumbers) || loanNumbers.length === 0) {
            return res.status(400).json({
                success: false,
                message: "loanNumbers must be a non-empty array"
            });
        }
        /* ===============================
           0️⃣ VALIDATION
        =============================== */
        if (!Array.isArray(loanNumbers) || loanNumbers.length === 0) {
            return res.status(400).json({
                success: false,
                message: "loanNumbers must be a non-empty array"
            });
        }

        if (loanNumbers.length > 500) {
            return res.status(400).json({
                success: false,
                message: "Maximum 500 loan numbers allowed per request"
            });
        }

        /* ===============================
           1️⃣ FETCH LOANS
        =============================== */
        const loans = await LoanModel.find({
            loanNumber: { $in: loanNumbers },
            isDeleted: { $ne: true }
        }).lean();

        if (!loans.length) {
            return res.status(404).json({
                success: false,
                message: "No loans found"
            });
        }

        /* ===============================
           2️⃣ FETCH APPLICATIONS
        =============================== */
        const applicationIds = [
            ...new Set(loans.map(l => l.applicationId).filter(Boolean).map(String))
        ];

        const applications = applicationIds.length
            ? await ApplicationModel.find({ _id: { $in: applicationIds } }).lean()
            : [];

        const applicationMap = Object.fromEntries(
            applications.map(a => [String(a._id), a])
        );

        /* ===============================
           3️⃣ FETCH CUSTOMERS
        =============================== */
        const customerIds = [
            ...new Set(loans.map(l => l.customerId).filter(Boolean).map(String))
        ];

        const customers = customerIds.length
            ? await CustomerModel.find({ _id: { $in: customerIds } }).lean()
            : [];

        const customerMap = Object.fromEntries(
            customers.map(c => [String(c._id), c])
        );

        /* ===============================
           4️⃣ HELPERS
        =============================== */
        const getPrimaryBank = (banks = []) =>
            banks.find(b => b.isPrimary === true) || banks[0] || null;

        const formatDate = (date) => {
            if (!date) return "";
            const d = new Date(date);
            return `${String(d.getDate()).padStart(2, "0")}${String(
                d.getMonth() + 1
            ).padStart(2, "0")}${d.getFullYear()}`;
        };

        const calculateAge = (dob) => {
            if (!dob) return "";
            const diff = Date.now() - new Date(dob).getTime();
            return Math.floor(diff / (1000 * 60 * 60 * 24 * 365.25));
        };

        const csvEscape = (val) => {
            if (val === null || val === undefined) return "";
            const str = String(val);
            return /[,"\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
        };

        /* ===============================
           5️⃣ MERGE + FORMAT
        =============================== */
        const rows = loans.map(loan => {
            const application = applicationMap[String(loan.applicationId)] || {};
            const customer = customerMap[String(loan.customerId)] || {};
            const primaryBank = getPrimaryBank(customer.banks);
            const age = calculateAge(customer.dateOfBirth);

            return {
                /* ========== MEMBER ========== */
                "Segment Identifier": "",
                "Member Identifier": customer.customerUniqueId?.toString() || "",
                "Branch Identifier": "",
                "Kendra/Centre Identifier": "",
                "Group Identifier": "",

                "Member Name 1": customer.fullName || "",
                "Member Name 2": "",
                "Member Name 3": "",
                "Alternate Name of Member": "",

                "Member Birth Date": formatDate(customer.dateOfBirth),
                "Member Age": age || "",
                "Member's age as on date": age || "",
                "Member Gender Type": customer.gender || "",
                "Marital Status Type": customer.maritalStatus || "",

                "Key Person's name": "",
                "Key Person's relationship": "",

                "Member relationship Name 1": "",
                "Member relationship Type 1": "",
                "Member relationship Name 2": "",
                "Member relationship Type 2": "",
                "Member relationship Name 3": "",
                "Member relationship Type 3": "",
                "Member relationship Name 4": "",
                "Member relationship Type 4": "",

                "Nominee Name": "",
                "Nominee relationship": "",
                "Nominee Age": "",

                "Voter's ID": "",
                "UID": customer.aadhaarNumber || "",
                "PAN": customer.panCard || "",
                "Ration Card": "",

                "Member Other ID 1 Type description": "AADHAAR",
                "Member Other ID 1": customer.aadhaarNumber || "",
                "Member Other ID 2 Type description": "",
                "Member Other ID 2": "",
                "Other ID 3 Type": "",
                "Other ID 3 Value": "",

                "Telephone Number 1 type Indicator": "MOBILE",
                "Member Telephone Number 1": customer.mobile || "",
                "Telephone Number 2 type Indicator": "",
                "Member Telephone Number 2": "",

                "Poverty Index": "",
                "Asset ownership indicator": "",
                "Number of Dependents": "",

                /* ========== BANK ========== */
                "Bank Account - Bank Name": primaryBank?.bankName || "",
                "Bank Account - Branch Name": "",
                "Bank Account - Account Number": primaryBank?.accountNumber || "",

                /* ========== OCCUPATION ========== */
                "Occupation": customer.employmentType || "",
                "Total Monthly Family Income": customer.monthlyIncome || 0,
                "Monthly Family Expenses": "",
                "Member's Religion": "",
                "Member's Caste": "",

                "Group Leader indicator": "",
                "Center Leader indicator": "",
                "Dummy - Member": "",

                /* ========== PERMANENT ADDRESS ========== */
                "Permanent Address Section": "PERMANENT",
                "Segment Identifier - Permanent Address": "PA",
                "Member's Permanent Address": customer.permanentAddress?.line1 || "",
                "State Code (Permanent Address)": customer.permanentAddress?.state || "",
                "Pin Code (Permanent Address)": customer.permanentAddress?.pincode || "",

                /* ========== CURRENT ADDRESS ========== */
                "Current Address Section": "CURRENT",
                "Member's Current Address": customer.currentAddress?.fullAddress || "",
                "State Code (Current Address)": customer.currentAddress?.state || "",
                "Pin Code (Current Address)": customer.currentAddress?.pincode || "",
                "Dummy - Address": "",

                /* ========== LOAN ========== */
                "Loan / Account Section": "LOAN",
                "Segment Identifier - Loan": "LA",
                "Unique Account Reference number": loan.loanNumber || "",
                "Account Number": loan.loanNumber || "",
                "Branch Identifier - Loan": "",
                "Kendra/Centre Identifier - Loan": "",
                "Loan Officer for Originating the loan": "",

                "Date of Account Information": formatDate(loan.createdAt),
                "Loan Category": loan.productName || "",
                "Group Identifier - Loan": "",
                "Loan Cycle-id": "",
                "Loan Purpose": application.purpose || "",
                "Account Status": loan.status || "",

                /* ========== DATES ========== */
                "Application date": formatDate(application.appliedDate),
                "Sanctioned Date": formatDate(application.approvalDate),
                "Date Opened/Disbursed": formatDate(loan.disbursementDate),
                "Date Closed (if closed)": formatDate(loan.closureDate),
                "Date of last payment": "",

                /* ========== AMOUNTS ========== */
                "Applied For amount": application.requestedLoanAmount || 0,
                "Loan amount Sanctioned": loan.principalAmount || 0,
                "Total Amount Disbursed (Rupees)": loan.disbursementAmount || 0,
                "Number of Installments": loan.numberOfEMIs || "",
                "Repayment Frequency": loan.repaymentType || "",
                "Minimum Amt Due / Instalment Amount": loan.emiAmount || 0,
                "Current Balance (Rupees)": loan.totalOutstanding || 0,
                "Amount Overdue (Rupees)": loan.dpd > 0 ? loan.totalOutstanding : 0,
                "DPD (Days past due)": loan.dpd || 0,

                /* ========== WRITE OFF ========== */
                "Write Off Amount (Rupees)": loan.writeOffAmount || "",
                "Date Write-Off (if written-off)": formatDate(loan.writeOffDate),
                "Write-off reason (if written off)": loan.writeOffReason || "",

                /* ========== MEETING ========== */
                "No. of meetings held": "",
                "No. of meetings missed": "",

                /* ========== INSURANCE ========== */
                "Insurance Indicator": "",
                "Type of Insurance": "",
                "Sum Assured / Coverage": "",

                /* ========== MEETING PREFERENCE ========== */
                "Agreed meeting day of the week": "",
                "Agreed Meeting time of the day": ""
            };
        });

        /* ===============================
           6️⃣ CSV GENERATION
        =============================== */
        const headers = Object.keys(rows[0]);
        const csv = [
            headers.map(csvEscape).join(","),
            ...rows.map(r => headers.map(h => csvEscape(r[h])).join(","))
        ].join("\n");

        const filename = `loan_details_export_${formatDate(new Date())}.csv`;

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Content-Length", Buffer.byteLength(csv, "utf8"));

        return res.status(200).send(csv);

    } catch (err) {
        console.error("CSV Export Error:", err);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
}




// export const getOverdueLoans = async (req, res) => {
//   try {
//     const {
//       page = 1,
//       limit = 10,
//       state,
//       district,
//     } = req.query;

//     const skip = (Number(page) - 1) * Number(limit);

//     /* ===============================
//     CUSTOMER LOCATION FILTER
//     =============================== */
//     const customerMatch = {
//     "customer.isDeleted": false,
//     };

//     // 👉 Prefer district over state
//     if (district) {
//     customerMatch.$or = [
//         { "customer.currentAddress.city": { $regex: district, $options: "i" } },

//         // Digilocker XML
//         { "customer.aadhaarResponse.aadhaar_xml_data.address.dist": { $regex: district, $options: "i" } },

//         // Sandbox OKYC
//         { "customer.aadhaarResponse.response.address.district": { $regex: district, $options: "i" } },
//     ];
//     }
//     else if (state) {
//         customerMatch.$or = [
//         { "customer.currentAddress.state": { $regex: state, $options: "i" } },

//         // Digilocker XML
//         { "customer.aadhaarResponse.aadhaar_xml_data.address.state": { $regex: state, $options: "i" } },

//         // Sandbox OKYC
//         { "customer.aadhaarResponse.response.address.state": { $regex: state, $options: "i" } },
//     ];
//     }
//     console.log("Customer Match:", JSON.stringify(customerMatch, null, 2));
//     /* ===============================
//        AGGREGATION PIPELINE
//     =============================== */
//     const pipeline = [
//       {
//         $match: {
//           isDeleted: false,
//           dpdBucket: { $ne: "0" }, // ❗ overdue loans only
//         },
//       },

//       {
//         $lookup: {
//           from: "customers",
//           localField: "customerId",
//           foreignField: "_id",
//           as: "customer",
//         },
//       },

//       { $unwind: "$customer" },

//       {
//         $match: customerMatch,
//       },

//       {
//         $project: {
//             // Loan fields
//             loanNumber: 1,
//             loanStatus: "$status",
//             dpd: 1,
//             dpdBucket: 1,
//             principalAmount: 1,
//             totalOutstanding: 1,
//             disbursementDate: 1,
//             nextDueDate: 1,
//             maturityDate: 1,

//             // Customer fields (FLATTENED)
//             customerId: "$customer._id",
//             customerUniqueId: "$customer.customerUniqueId",
//             customerName: "$customer.fullName",
//             customerMobile: "$customer.mobile",
//             customerEmail: "$customer.email",

//             customerCity: "$customer.currentAddress.city",
//             customerState: "$customer.currentAddress.state",
//             customerPincode: "$customer.currentAddress.pincode",

//             kycStatus: "$customer.kycStatus",
//             riskCategory: "$customer.riskCategory",
//         }
//       },

//       { $sort: { dpd: -1, totalOutstanding: -1 } },

//       {
//         $facet: {
//           data: [
//             { $skip: skip },
//             { $limit: Number(limit) },
//           ],
//           totalCount: [
//             { $count: "count" },
//           ],
//         },
//       },
//     ];

//     const result = await LoanModel.aggregate(pipeline);

//     const loans = result[0]?.data || [];
//     const total = result[0]?.totalCount[0]?.count || 0;

//     return res.status(200).json({
//       success: true,
//       message: "Overdue loans fetched successfully",
//       pagination: {
//         page: Number(page),
//         limit: Number(limit),
//         total,
//         totalPages: Math.ceil(total / limit),
//       },
//       data: loans,
//     });
//   } catch (error) {
//     console.error("Get overdue loans error:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Failed to fetch overdue loans",
//     });
//   }
// };


export const getOverdueLoans = async (req, res) => {
  try {
    const { state, district, startDate, endDate } = req.query;

    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const customerMatch = {
      "customer.isDeleted": { $ne: true },
    };

    if (district) {
      const safeDistrict = escapeRegex(district);
      customerMatch.$or = [
        { "customer.currentAddress.city": { $regex: safeDistrict, $options: "i" } },
        { "customer.aadhaarResponse.aadhaar_xml_data.address.dist": { $regex: safeDistrict, $options: "i" } },
        { "customer.aadhaarResponse.response.address.district": { $regex: safeDistrict, $options: "i" } },
      ];
    } else if (state) {
      const safeState = escapeRegex(state);
      customerMatch.$or = [
        { "customer.currentAddress.state": { $regex: safeState, $options: "i" } },
        { "customer.aadhaarResponse.aadhaar_xml_data.address.state": { $regex: safeState, $options: "i" } },
        { "customer.aadhaarResponse.response.address.state": { $regex: safeState, $options: "i" } },
      ];
    }

    const loanMatch = {
      isDeleted: false,
      status: "OVERDUE",
    };

    if (startDate || endDate) {
      loanMatch.disbursementDate = {};
      if (startDate) loanMatch.disbursementDate.$gte = new Date(startDate + "T00:00:00+05:30");
      if (endDate) loanMatch.disbursementDate.$lte = new Date(endDate + "T23:59:59.999+05:30");
    }

    const basePipeline = [
      {
        $match: loanMatch,
      },

      { $sort: { dpd: -1, totalOutstanding: -1 } },

      {
        $lookup: {
          from: "customers",
          localField: "customerId",
          foreignField: "_id",
          as: "customer",
        },
      },

      { $unwind: "$customer" },

      { $match: customerMatch },

      {
        $project: {
          loanNumber: 1,
          loanStatus: "$status",
          dpd: 1,
          dpdBucket: 1,
          principalAmount: 1,
          totalOutstanding: 1,
          disbursementDate: 1,
          nextDueDate: 1,
          maturityDate: 1,

          customerId: "$customer._id",
          customerUniqueId: "$customer.customerUniqueId",
          customerName: "$customer.fullName",
          customerMobile: "$customer.mobile",
          customerEmail: "$customer.email",

          customerFullAddress: "$customer.currentAddress.fullAddress",
          customerCity: "$customer.currentAddress.city",
          customerState: "$customer.currentAddress.state",
          customerPincode: "$customer.currentAddress.pincode",

          kycStatus: "$customer.kycStatus",
          riskCategory: "$customer.riskCategory",
        },
      },
    ];

    // ===== CSV EXPORT =====
    const loans = await LoanModel.aggregate(basePipeline).allowDiskUse(true);

    if (!loans.length) {
      return res.status(200).json({
        success: false,
        message: "No overdue data to export",
      });
    }

    const formatDate = (date) => {
      if (!date) return "";
      return new Date(date).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" });
    };

    const exportData = loans.map((loan) => ({
      "Loan Number": loan.loanNumber || "",
      "Customer ID": loan.customerUniqueId || "",
      "Customer Name": loan.customerName || "",
      "Mobile": loan.customerMobile || "",
      "Email": loan.customerEmail || "",
      "Full Address": loan.customerFullAddress || "",
      "City": loan.customerCity || "",
      "State": loan.customerState || "",
      "Pincode": loan.customerPincode || "",
      "Loan Status": loan.loanStatus || "",
      "DPD": loan.dpd || 0,
      "DPD Bucket": loan.dpdBucket || "",
      "Principal Amount": loan.principalAmount || 0,
      "Total Outstanding": loan.totalOutstanding || 0,
      "Disbursement Date": formatDate(loan.disbursementDate),
      "Next Due Date": formatDate(loan.nextDueDate),
      "Maturity Date": formatDate(loan.maturityDate),
      "KYC Status": loan.kycStatus || "",
      "Risk Category": loan.riskCategory || "",
    }));

    const headers = Object.keys(exportData[0]);

    const csvRows = [
      headers.join(","),
      ...exportData.map((row) =>
        headers
          .map((header) => {
            const value = row[header];
            if (typeof value === "string" && (value.includes(",") || value.includes('"') || value.includes("\n"))) {
              return `"${value.replace(/"/g, '""')}"`;
            }
            return value;
          })
          .join(",")
      ),
    ];

    const csvContent = csvRows.join("\n");
    const filename = `overdue_loans_export_${new Date().toISOString().split("T")[0]}.csv`;

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    return res.status(200).send(csvContent);
  } catch (error) {
    console.error("Get overdue loans error:", error?.message, error?.code, error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch overdue loans",
      error: error?.message || "Internal server error",
    });
  }
};


