import { LoanModel } from "../model/loanModel.js";
import { UserModel } from "../model/userModel.js";

import { LoanProductModel } from "../model/loan_productModel.js";
import ComplianceModel from "../model/complianceModel.js";
import BranchModel from "../model/brancheModel.js";
import mongoose from "mongoose";

import { PaymentModel } from "../model/paymentModel.js";

import { CollectionActivityModel } from "../model/collectionActivityModel.js";
import { CollectionCaseModel } from "../model/collectionCaseModel.js";
import CollectionQueue from "../model/collectionQueueModel.js";


export const dashboardOverview = async (req, res) => {
    try {
        const { range = "" } = req.query;

        const now = new Date();
        let fromDate;

        switch (range) {
            case "last_7_days":
                fromDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
                break;

            case "last_30_days":
                fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
                break;

            case "last_quarter":
                fromDate = new Date(now.setMonth(now.getMonth() - 3));
                break;

            case "last_year":
                fromDate = new Date(now.setFullYear(now.getFullYear() - 1));
                break;

            default:
                fromDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        }

        // Get ACTUAL collections from payments (excluding disbursements)
        const collectionsResult = await PaymentModel.aggregate([
            {
                $match: {
                    status: 'SUCCESS',
                    isDeleted: { $ne: true },
                    // Exclude disbursements - check both 'type' and 'paymentType' fields
                    $and: [
                        { $or: [{ type: { $exists: false } }, { type: { $nin: ['DISBURSEMENT'] } }] },
                        { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ['DISBURSEMENT'] } }] }
                    ],
                    $or: [
                        { paymentDate: { $gte: fromDate } },
                        { createdAt: { $gte: fromDate } }
                    ]
                }
            },
            {
                $group: {
                    _id: null,
                    totalCollected: { $sum: "$amount" }
                }
            }
        ]);

        const actualCollections = collectionsResult[0]?.totalCollected || 0;

        const result = await LoanModel.aggregate([
            {
                $match: {
                    disbursementDate: { $gte: fromDate },
                    isDeleted: { $ne: true }
                }
            },
            {
                $group: {
                    _id: null,

                    totalDisbursed: { $sum: "$disbursementAmount" },

                    activeLoans: {
                        $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] }
                    },

                    portfolioValue: { $sum: "$totalOutstanding" },

                    totalNPA: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "NPA"] }, "$totalOutstanding", 0]
                        }
                    },

                    /* --------------------- RANGE-WISE LOAN AMOUNT --------------------- */
                    less50K_loans: {
                        $sum: {
                            $cond: [{ $lt: ["$disbursementAmount", 50000] }, 1, 0]
                        }
                    },
                    less50K_amount: {
                        $sum: {
                            $cond: [{ $lt: ["$disbursementAmount", 50000] }, "$disbursementAmount", 0]
                        }
                    },

                    range50Kto1L_loans: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 50000] }, { $lt: ["$disbursementAmount", 100000] }] },
                                1,
                                0
                            ]
                        }
                    },
                    range50Kto1L_amount: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 50000] }, { $lt: ["$disbursementAmount", 100000] }] },
                                "$disbursementAmount",
                                0
                            ]
                        }
                    },

                    range1Lto3L_loans: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 100000] }, { $lt: ["$disbursementAmount", 300000] }] },
                                1,
                                0
                            ]
                        }
                    },
                    range1Lto3L_amount: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 100000] }, { $lt: ["$disbursementAmount", 300000] }] },
                                "$disbursementAmount",
                                0
                            ]
                        }
                    },

                    range3Lto5L_loans: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 300000] }, { $lt: ["$disbursementAmount", 500000] }] },
                                1,
                                0
                            ]
                        }
                    },
                    range3Lto5L_amount: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$disbursementAmount", 300000] }, { $lt: ["$disbursementAmount", 500000] }] },
                                "$disbursementAmount",
                                0
                            ]
                        }
                    },

                    greater5L_loans: {
                        $sum: {
                            $cond: [{ $gte: ["$disbursementAmount", 500000] }, 1, 0]
                        }
                    },
                    greater5L_amount: {
                        $sum: {
                            $cond: [{ $gte: ["$disbursementAmount", 500000] }, "$disbursementAmount", 0]
                        }
                    },

                    /* --------------------- DPD BUCKET WISE AMOUNT ---------------------- */
                    dpd_0_amount: {
                        $sum: {
                            $cond: [{ $eq: ["$dpdBucket", "0"] }, "$totalOutstanding", 0]
                        }
                    },
                    dpd_1_30_amount: {
                        $sum: {
                            $cond: [{ $eq: ["$dpdBucket", "1-30"] }, "$totalOutstanding", 0]
                        }
                    },
                    dpd_31_60_amount: {
                        $sum: {
                            $cond: [{ $eq: ["$dpdBucket", "31-60"] }, "$totalOutstanding", 0]
                        }
                    },
                    dpd_61_90_amount: {
                        $sum: {
                            $cond: [{ $eq: ["$dpdBucket", "61-90"] }, "$totalOutstanding", 0]
                        }
                    },
                    dpd_90_plus_amount: {
                        $sum: {
                            $cond: [{ $eq: ["$dpdBucket", "90+"] }, "$totalOutstanding", 0]
                        }
                    }
                }
            }
        ]);

        const data = result[0] || {};

        // Portfolio value should represent ALL active loans, not just date-filtered
        const portfolioData = await LoanModel.aggregate([
            { $match: { isDeleted: { $ne: true }, status: { $in: ["ACTIVE", "OVERDUE", "NPA"] } } },
            { $group: { _id: null, portfolioValue: { $sum: "$totalOutstanding" }, activeCount: { $sum: 1 } } }
        ]);
        const portfolioValue = portfolioData[0]?.portfolioValue || 0;
        const activeLoansCount = portfolioData[0]?.activeCount || 0;

        const npaRatio =
            data.portfolioValue > 0
                ? Number(((data.totalNPA / data.portfolioValue) * 100).toFixed(2))
                : 0;

        /* -------- DPD Percent Calculation -------- */
        // Use unfiltered portfolioValue (all active loans) for consistent percentages
        const pv = portfolioValue || 1;

        const dpdBuckets = {
            "0": {
                totalAmount: data.dpd_0_amount || 0,
                percent: Number(((data.dpd_0_amount / pv) * 100).toFixed(2))
            },
            "1-30": {
                totalAmount: data.dpd_1_30_amount || 0,
                percent: Number(((data.dpd_1_30_amount / pv) * 100).toFixed(2))
            },
            "31-60": {
                totalAmount: data.dpd_31_60_amount || 0,
                percent: Number(((data.dpd_31_60_amount / pv) * 100).toFixed(2))
            },
            "61-90": {
                totalAmount: data.dpd_61_90_amount || 0,
                percent: Number(((data.dpd_61_90_amount / pv) * 100).toFixed(2))
            },
            "90+": {
                totalAmount: data.dpd_90_plus_amount || 0,
                percent: Number(((data.dpd_90_plus_amount / pv) * 100).toFixed(2))
            }
        };
        const to2 = (num) => Number(Number(num || 0).toFixed(2));


        return res.status(200).json({
            success: true,
            message: "Data fetched successfully",
            range,
            data: {
                totalDisbursed: to2(data.totalDisbursed),
                totalCollected: to2(actualCollections), // From actual payments, not schedule
                activeLoans: activeLoansCount,
                portfolioValue: to2(portfolioValue),
                npaRatio: to2(npaRatio),

                amountRanges: {
                    "<50K": {
                        totalLoans: to2(data.less50K_loans),
                        totalAmount: to2(data.less50K_amount)
                    },
                    "50K-1L": {
                        totalLoans: to2(data.range50Kto1L_loans),
                        totalAmount: to2(data.range50Kto1L_amount)
                    },
                    "1L-3L": {
                        totalLoans: to2(data.range1Lto3L_loans),
                        totalAmount: to2(data.range1Lto3L_amount)
                    },
                    "3L-5L": {
                        totalLoans: to2(data.range3Lto5L_loans),
                        totalAmount: to2(data.range3Lto5L_amount)
                    },
                    ">5L": {
                        totalLoans: to2(data.greater5L_loans),
                        totalAmount: to2(data.greater5L_amount)
                    }
                },

                dpdBucketSummary: dpdBuckets

                // dpdBucketSummary: {
                //     "0": {
                //         totalAmount: to2(data.dpd_0_amount),
                //         percent: to2((data.dpd_0_amount / pv) * 100)
                //     },
                //     "1-30": {
                //         totalAmount: to2(data.dpd_1_30_amount),
                //         percent: to2((data.dpd_1_30_amount / pv) * 100)
                //     },
                //     "31-60": {
                //         totalAmount: to2(data.dpd_31_60_amount),
                //         percent: to2((data.dpd_31_60_amount / pv) * 100)
                //     },
                //     "61-90": {
                //         totalAmount: to2(data.dpd_61_90_amount),
                //         percent: to2((data.dpd_61_90_amount / pv) * 100)
                //     },
                //     "90+": {
                //         totalAmount: to2(data.dpd_90_plus_amount),
                //         percent: to2((data.dpd_90_plus_amount / pv) * 100)
                //     }
                // }
            }
        });


    } catch (error) {
        console.error("Overview API Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

//dashboard portfolio
export const dashboardPortfolio = async (req, res) => {
    try {
        const { range = "" } = req.query;

        let dateFilter = {};

        if (range) {
            const now = new Date();
            let fromDate;

            switch (range) {
                case "last_7_days":
                    fromDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
                    break;

                case "last_30_days":
                    fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
                    break;

                case "last_quarter": {
                    const temp = new Date();
                    temp.setMonth(temp.getMonth() - 3);
                    fromDate = temp;
                    break;
                }

                case "last_year": {
                    const temp = new Date();
                    temp.setFullYear(temp.getFullYear() - 1);
                    fromDate = temp;
                    break;
                }

                default:
                    fromDate = null;
            }

            // Apply filter only if fromDate was computed
            if (fromDate) {
                dateFilter = { disbursementDate: { $gte: fromDate } };
            }
        }

        // ------------------------------
        //   AGGREGATION PIPELINE
        // ------------------------------
        const loans = await LoanModel.aggregate([
            { $match: { ...dateFilter, isDeleted: { $ne: true } } },

            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customer"
                }
            },
            {
                $lookup: {
                    from: "loan_products",
                    localField: "productId",
                    foreignField: "_id",
                    as: "product"
                }
            },
            {
                $addFields: {
                    customerName: { $first: "$customer.fullName" },
                    customerType: { $first: "$customer.customerType" },
                    productCategory: { $first: "$product.category" }
                }
            },
            {
                $project: {
                    loanNumber: 1,
                    dpd: 1,
                    previousDPD: 1,
                    totalOutstanding: 1,
                    disbursementAmount: 1,
                    disbursementDate: 1,
                    npaDate: 1,
                    branch: 1,
                    productName: 1,
                    legalStatus: 1,
                    lastRecoveryDate: 1,
                    principalOutstanding: 1,
                    interestOutstanding: 1,
                    customerName: 1,
                    customerType: 1,
                    productCategory: 1
                }
            }
        ]);

        // ------------------------------
        //  NPA CLASSIFICATION HELPERS
        // ------------------------------
        const classifyNPA = (l) => {
            const dpd = Number(l.dpd || 0);

            if (dpd >= 90 && dpd < 365) return "Sub-Standard";
            if (dpd >= 365 && dpd < 730) return "Doubtful 1";
            if (dpd >= 730 && dpd < 1095) return "Doubtful 2";
            if (dpd >= 1095) return "Loss";

            return null;
        };

        const getLegalStatus = (l) => {
            switch (l.legalStatus) {
                case "FILED": return "Filed";
                case "IN_PROGRESS": return "In Progress";
                case "DECREE": return "Decree Obtained";
                default: return "Not Filed";
            }
        };

        // ------------------------------
        //  NPA BUCKET CONFIG
        // ------------------------------
        const npaBuckets = {
            "Sub-Standard": { accounts: 0, outstanding: 0, provision: 0, coverage: 15 },
            "Doubtful 1": { accounts: 0, outstanding: 0, provision: 0, coverage: 25 },
            "Doubtful 2": { accounts: 0, outstanding: 0, provision: 0, coverage: 40 },
            "Loss": { accounts: 0, outstanding: 0, provision: 0, coverage: 100 },
        };

        let totalRecovery = 0;

        // ------------------------------
        //  PROCESS EACH LOAN
        // ------------------------------
        const loanDetails = loans
            .map(l => {
                const cls = classifyNPA(l);
                if (!cls) return null;

                const outstanding = Number(l.totalOutstanding || 0);
                const disbursed = Number(l.disbursementAmount || 0);

                const recoveryAmount = Math.max(disbursed - outstanding, 0);
                totalRecovery += recoveryAmount;

                const principalAmount = Number(l.principalOutstanding || 0);
                const interestAmount = Number(l.interestOutstanding || 0);

                // Collateral rules
                const collateralAmount =
                    l.productCategory === "Home Loan" ? disbursed * 0.80 :
                        l.productCategory === "Business Loan" ? disbursed * 0.50 : 0;

                const coverage = npaBuckets[cls].coverage;
                const provision = outstanding * (coverage / 100);
                const netExposure = outstanding - provision;

                // Accumulate in summary buckets
                npaBuckets[cls].accounts++;
                npaBuckets[cls].outstanding += outstanding;
                npaBuckets[cls].provision += provision;

                return {
                    loanNumber: l.loanNumber,
                    dpd: l.dpd,
                    productName: l.productName,
                    customerName: l.customerName,
                    customerType: l.customerType,
                    branch: l.branch,
                    productType: l.productCategory,
                    classification: cls,
                    outstanding,
                    principalAmount,
                    interestAmount,
                    collateralAmount,
                    coverage,
                    provision,
                    netExposure,
                    legalStatus: getLegalStatus(l),
                    npaDate: l.npaDate,
                    recoveryAmount,
                    lastRecoveryDate: l.lastRecoveryDate
                };
            })
            .filter(Boolean);

        // ------------------------------
        //  SUMMARY FORMAT
        // ------------------------------
        const summary = Object.keys(npaBuckets).map(key => ({
            classification: key,
            accounts: npaBuckets[key].accounts,
            outstanding: npaBuckets[key].outstanding,
            provision: npaBuckets[key].provision,
            coverage: npaBuckets[key].coverage
        }));


        const grossNPA = summary.reduce((a, b) => a + b.outstanding, 0);
        const provisionTotal = summary.reduce((a, b) => a + b.provision, 0);
        const netNPA = grossNPA - provisionTotal;

        // ------------------------------
        //  ROLE RATE
        // ------------------------------
        const improved = loans.filter((l) => l.previousDPD > l.dpd).length || 0;
        const stable = loans.filter((l) => l.previousDPD === l.dpd).length || 0;
        const deteriorated = loans.filter((l) => l.previousDPD < l.dpd).length || 0

        const rollRate = { improved, stable, deteriorated };

        // ------------------------------
        //  DPD BUCKET
        // ------------------------------
        const bucketGroups = {
            "1-30": [],
            "31-60": [],
            "61-90": [],
            "90+": []
        };

        loans.forEach((l) => {
            const dpd = Number(l.dpd || 0);

            let bucket = null;
            if (dpd >= 1 && dpd <= 30) bucket = "1-30";
            else if (dpd >= 31 && dpd <= 60) bucket = "31-60";
            else if (dpd >= 61 && dpd <= 90) bucket = "61-90";
            else if (dpd > 90) bucket = "90+";

            if (bucket) {
                bucketGroups[bucket].push({
                    ...l,
                    penalty: Number(Number(l.lateChargesOutstanding || 0).toFixed(2))
                });
            }
        });

        // Prepare final bucket-wise summary
        const bucketWise = Object.keys(bucketGroups).map((bucket) => {
            const items = bucketGroups[bucket];

            return {
                bucket,
                count: items.length,
                overdue: Number(
                    items.reduce((sum, l) => sum + (Number(l.totalOutstanding) || 0), 0).toFixed(2)
                ),
                penalty: Number(
                    items.reduce((sum, l) => sum + (Number(l.penalty) || 0), 0).toFixed(2)
                ),
                risk: items.reduce((sum, l) => sum + (Number(l.dpd) || 0), 0)
            };
        });


        return res.status(200).json({
            success: true,
            message: "Data fetched successfully",
            grossNPA,
            provisionTotal,
            netNPA,
            totalRecovery,
            rollRate,
            bucketWise,
            summary,
            loanDetails
        });

    } catch (error) {
        console.error("NPA Summary Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to calculate NPA summary",
            error: error.message
        });
    }
};

export const dashboardPerformance = async (req, res) => {
    try {
        const { range = "" } = req.query;

        let dateFilter = {};

        if (range) {
            let fromDate;
            switch (range) {
                case "last_7_days":
                    fromDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
                    break;
                case "last_30_days":
                    fromDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
                    break;
                case "last_quarter":
                    fromDate = new Date();
                    fromDate.setMonth(fromDate.getMonth() - 3);
                    break;
                case "last_year":
                    fromDate = new Date();
                    fromDate.setFullYear(fromDate.getFullYear() - 1);
                    break;
                default:
                    fromDate = null;
            }

            if (fromDate) {
                dateFilter.disbursementDate = { $gte: fromDate };
            }
        }

        // FILTER
        const matchStage = { isDeleted: { $ne: true }, ...dateFilter };

        // FETCH LOANS
        const loans = await LoanModel.find(matchStage)
            .populate("customerId", "fullName mobile")
            .populate("collectionAgent", "fullName email mobile")
            .lean();

        let totalCollected = 0;
        let totalPenalty = 0;
        let totalDue = 0;
        let fullCollections = 0;

        const agentPerformance = {};

        // PROCESS LOANS
        loans.forEach((loan) => {
            const collected = loan.schedule?.reduce((a, s) => a + (s.paidAmount || 0), 0) || 0;
            const penalty = loan.schedule?.reduce((a, s) => a + (s.lateCharges || 0), 0) || 0;
            const due = loan.totalOutstanding || 0;

            totalCollected += collected;
            totalPenalty += penalty;
            totalDue += due;
            if (due === 0) fullCollections++;

            const agentKey = loan.collectionAgent?._id?.toString() || "Unassigned";

            if (!agentPerformance[agentKey]) {
                agentPerformance[agentKey] = {
                    agentId: loan.collectionAgent?._id || null,
                    agentName: loan.collectionAgent?.fullName || "Unassigned",
                    accounts: new Set(),
                    collected: 0,
                    penalty: 0,
                    due: 0,
                };
            }

            agentPerformance[agentKey].accounts.add(loan._id.toString());
            agentPerformance[agentKey].collected += collected;
            agentPerformance[agentKey].penalty += penalty;
            agentPerformance[agentKey].due += due;
        });

        // FINAL AGENT LIST
        let agents = Object.values(agentPerformance).map((a) => {
            const efficiency =
                a.due === 0 ? 0 : Number(((a.collected / a.due) * 100).toFixed(2));

            // STATUS
            let status = "Poor";
            if (efficiency >= 90) status = "Excellent";
            else if (efficiency >= 70) status = "Good";
            else if (efficiency >= 50) status = "Moderate";
            else if (efficiency >= 30) status = "Low";
            else status = "Critical";

            return {
                agentId: a.agentId,
                agentName: a.agentName,
                accounts: a.accounts.size,
                collected: Number(a.collected.toFixed(2)),
                penalty: a.penalty,
                efficiency,
                status,
            };
        });

        // SORT BY EFFICIENCY DESCENDING (Leaderboard)
        agents.sort((a, b) => b.efficiency - a.efficiency);

        // ADD RANK
        agents = agents.map((a, i) => ({ ...a, rank: i + 1 }));

        // TOP PERFORMER
        const topPerformer = agents.length > 0 ? agents[0] : null;

        // EFFICIENCY DISTRIBUTION
        const efficiencyDistribution = {
            "90-100": agents.filter((a) => a.efficiency >= 90).length,
            "70-89": agents.filter((a) => a.efficiency >= 70 && a.efficiency < 90).length,
            "50-69": agents.filter((a) => a.efficiency >= 50 && a.efficiency < 70).length,
            "30-49": agents.filter((a) => a.efficiency >= 30 && a.efficiency < 50).length,
            "<30": agents.filter((a) => a.efficiency < 30).length,
        };

        return res.json({
            success: true,
            message: "Dashboard loaded successfully",

            summary: {
                totalAgents: agents.length,
                avgEfficiency:
                    agents.length === 0
                        ? 0
                        : Number(
                            (
                                agents.reduce((a, c) => a + c.efficiency, 0) /
                                agents.length
                            ).toFixed(2)
                        ),
                topPerformer,
                totalCollected: Number(totalCollected.toFixed(2)),
                totalPenalty,
                outstanding: totalDue,
            },

            topPerformers: agents.slice(0, 3), // Top 3 for UI

            efficiencyDistribution,

            agentPerformance: agents,
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false,
            message: "Error loading dashboard",
            error: err.message,
        });
    }
};



//for current year only
export const monthlySummary = async (req, res) => {
    try {

        const now = new Date();
        const currentYear = now.getFullYear();

        // Month names
        const monthNames = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];

        const result = await LoanModel.aggregate([
            {
                $match: {
                    disbursementDate: {
                        $gte: new Date(`${currentYear}-01-01T00:00:00Z`),
                        $lte: new Date(`${currentYear}-12-31T23:59:59Z`)
                    },
                    isDeleted: { $ne: true }
                }
            },

            {
                $project: {
                    month: { $month: "$disbursementDate" },
                    disbursementAmount: 1,
                    collectionAmount: { $sum: "$schedule.paidAmount" }
                }
            },

            {
                $group: {
                    _id: "$month",
                    totalDisbursement: { $sum: "$disbursementAmount" },
                    totalCollection: { $sum: "$collectionAmount" }
                }
            },

            { $sort: { _id: 1 } }
        ]);

        // STEP 2 → Prepare final 12-month output (fill missing months)
        let finalData = [];

        for (let i = 1; i <= 12; i++) {
            const monthData = result.find(m => m._id === i);

            finalData.push({
                monthName: monthNames[i - 1],
                totalDisbursement: Number((monthData?.totalDisbursement || 0).toFixed(2)),
                totalCollection: Number((monthData?.totalCollection || 0).toFixed(2))
            });
        }

        return res.status(200).json({
            success: true,
            message: "Month-wise summary for current year fetched",
            data: finalData
        });

    } catch (error) {
        console.error("Month-wise summary error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};




export const disbursementReport = async (req, res) => {
    try {
        const {
            fromDate,
            toDate,
            branch,
            product,
            status,
            search,
            page = 1,
            limit = 10
        } = req.query;
        console.log("req.query", req.query)

        const pageNum = Number(page);
        const limitNum = Number(limit);
        const skip = (pageNum - 1) * limitNum;

        // -----------------------------
        // FILTER QUERY
        // -----------------------------
        const query = { isDeleted: false };
        const andConditions = [];

        if (fromDate && toDate) {
            andConditions.push({
                disbursementDate: {
                    $gte: new Date(fromDate),
                    $lte: new Date(new Date(toDate).setHours(23, 59, 59, 999))
                }
            });
        }

        if (branch && branch !== "All Branches") andConditions.push({ branch: branch });

        if (product && product !== "All Products") {
            andConditions.push({ productId: new mongoose.Types.ObjectId(product) });
        }


        console.log("andConditions", andConditions)

        if (status && status !== "All Status") {
            andConditions.push({ status });
        }

        if (andConditions.length) query.$and = andConditions;

        // -----------------------------
        // SEARCH LOGIC
        // -----------------------------
        let fullLoanList = [];

        if (search) {
            // ----- AGGREGATION SEARCH -----
            fullLoanList = await LoanModel.aggregate([
                { $match: query },

                // CUSTOMER
                {
                    $lookup: {
                        from: "customers",
                        localField: "customerId",
                        foreignField: "_id",
                        as: "customer"
                    }
                },
                { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },

                // AGENT
                {
                    $lookup: {
                        from: "users",
                        localField: "collectionAgent",
                        foreignField: "_id",
                        as: "agent"
                    }
                },
                { $unwind: { path: "$agent", preserveNullAndEmptyArrays: true } },

                // PRODUCT
                {
                    $lookup: {
                        from: "loan_products",
                        localField: "productId",
                        foreignField: "_id",
                        as: "product"
                    }
                },
                { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },

                // SEARCH FILTER
                {
                    $match: {
                        $or: [
                            { loanNumber: { $regex: search, $options: "i" } },
                            { "customer.fullName": { $regex: search, $options: "i" } }
                        ]
                    }
                },

                // PROJECT SAME STRUCTURE AS POPULATE
                {
                    $project: {
                        loanNumber: 1,
                        disbursementDate: 1,
                        disbursementAmount: 1,
                        status: 1,
                        referenceNumber: 1,
                        amountTransferMode: 1,

                        customerId: {
                            _id: "$customer._id",
                            fullName: "$customer.fullName",
                            bankAccountNumber: "$customer.bankAccountNumber"
                        },

                        collectionAgent: {
                            _id: "$agent._id",
                            fullName: "$agent.fullName"
                        },

                        productId: {
                            _id: "$product._id",
                            productName: "$product.productName",
                            processingFee: "$product.processingFee"
                        },

                        // branchId: {
                        //     _id: "$branch._id",
                        //     branchName: "$branch.branchName"
                        // }
                    }
                }
            ]);
        } else {
            // ----- NORMAL QUERY + POPULATE -----
            fullLoanList = await LoanModel.find(query)
                .populate("customerId", "fullName bankAccountNumber")
                .populate("collectionAgent", "fullName")
                .populate("productId", "productName processingFee")
                .lean();
        }

        // -----------------------------
        // SUMMARY CALCULATIONS
        // -----------------------------
        const totalDisbursed = fullLoanList.reduce(
            (sum, l) => sum + (l.disbursementAmount || 0),
            0
        );

        const processingFeeTotal = fullLoanList.reduce((sum, l) => {
            const pf = l.productId?.processingFee || 10;
            return sum + (l.principalAmount || l.disbursementAmount || 0) * pf / 100;
        }, 0);
        const gstTotal = processingFeeTotal * 0.18;
        const netDisbursedTotal = totalDisbursed - (processingFeeTotal + gstTotal);

        const successfulLoans = fullLoanList.filter(l =>
            ["ACTIVE", "CLOSED"].includes(l.status)
        ).length;

        const successRate = fullLoanList.length
            ? Number(((successfulLoans / fullLoanList.length) * 100).toFixed(2))
            : 0;

        // -----------------------------
        // BRANCH REPORT
        // -----------------------------
        const branchMap = {};
        fullLoanList.forEach((l) => {
            const b = l.branch || "Unknown";
            if (!branchMap[b]) branchMap[b] = { branch: b, loans: 0, amount: 0 };

            branchMap[b].loans++;
            branchMap[b].amount += l.disbursementAmount || 0;
        });

        const branchWise = Object.values(branchMap).map(b => ({
            branch: b.branch,
            loans: b.loans,
            amount: Number(b.amount.toFixed(2))
        }));

        // -----------------------------
        // PRODUCT WISE
        // -----------------------------
        const productMap = {};
        fullLoanList.forEach(l => {
            const p = l.productId?.productName || "Unknown";
            if (!productMap[p]) productMap[p] = { product: p, loans: 0, amount: 0 };
            productMap[p].loans++;
            productMap[p].amount += l.disbursementAmount || 0;
        });

        const productWise = Object.values(productMap).map(p => ({
            product: p.product,
            loans: p.loans,
            amount: Number(p.amount.toFixed(2))
        }));

        // -----------------------------
        // FORMAT LOANS
        // -----------------------------
        const formattedLoans = fullLoanList.map(l => {
            const loanAmount = l.disbursementAmount || 0;
            // Safe processing fee fallback
            const processingFee = l.productId?.processingFee ?? 0;

            // Processing fee amount based on loan
            const pf = (loanAmount * processingFee) / 100;
            const gst = pf * 0.18;
            const net = loanAmount - (pf + gst);

            return {
                loanNumber: l.loanNumber,
                customerName: l.customerId?.fullName || "",
                agentName: l.collectionAgent?.fullName || "",
                productName: l.productId?.productName || "",
                branch: l.branch || "",
                loanAmount: Number(loanAmount.toFixed(2)),
                processingFee: Number(pf.toFixed(2)) || 0,
                gst: Number(gst.toFixed(2)),
                netDisbursedAmount: Number(net.toFixed(2)),
                disbursementDate: l.disbursementDate,
                amountTransferMode: l.disbursementMode || "",
                accountNumber: l.customerId?.bankAccountNumber || "",
                status: l.status,
                reference: l.referenceNumber || ""
            };
        });

        // -----------------------------
        // SORT DESCENDING
        // -----------------------------
        formattedLoans.sort(
            (a, b) => new Date(b.disbursementDate) - new Date(a.disbursementDate)
        );

        // -----------------------------
        //- PAGINATION
        // -----------------------------
        const paginatedLoans = formattedLoans.slice(skip, skip + limitNum);

        // -----------------------------
        // RESPONSE
        // -----------------------------
        res.json({
            success: true,
            message: "Data fetched successfully",
            summary: {
                totalDisbursed: Number(totalDisbursed.toFixed(2)),
                netDisbursed: Number(netDisbursedTotal.toFixed(2)),
                processingFee: Number(processingFeeTotal.toFixed(2)),
                gst: Number(gstTotal.toFixed(2)),
                successRate,
                totalLoans: fullLoanList.length,
                successfulLoans
            },
            branchWise,
            productWise,
            pagination: {
                total: fullLoanList.length,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(fullLoanList.length / limitNum)
            },
            loans: paginatedLoans
        });

    } catch (err) {
        console.error("Disbursement Report Error:", err);
        res.status(500).json({ error: "Server error" });
    }
};



// export const collectionSummary = async (req, res) => {
//     try {
//         const {
//             fromDate,
//             toDate,
//             branch,
//             agentId,
//             bucket,
//             search,
//             page = 1,
//             limit = 10
//         } = req.query;

//         const pageNum = Number(page);
//         const limitNum = Number(limit);
//         const skip = (pageNum - 1) * limitNum;

//         // MAIN FILTER
//         const matchStage = { isDeleted: { $ne: true } };

//         // DATE FILTER
//         if (fromDate && toDate) {
//             matchStage.disbursementDate = {
//                 $gte: new Date(fromDate),
//                 $lte: new Date(new Date(toDate).setHours(23, 59, 59, 999))
//             };
//         }

//         // BRANCH FILTER
//         if (branch && branch !== "ALL" && branch !== "All Branches") {
//             matchStage.branch = branch;
//         }

//         // AGENT FILTER
//         if (agentId && agentId !== "ALL" && agentId !== "All Agents") {
//             matchStage.collectionAgent = new mongoose.Types.ObjectId(agentId);
//         }

//         // BUCKET FILTER
//         const bucketMap = {
//             CURRENT: "0",
//             "DPD 1-30": "1-30",
//             "DPD 31-60": "31-60",
//             "DPD 61-90": "61-90",
//             "DPD 90+": "90+",
//         };

//         if (bucket && bucket !== "All Buckets" && bucketMap[bucket]) {
//             matchStage.dpdBucket = bucketMap[bucket];
//         }

//         // SEARCH FILTER
//         if (search && search.trim() !== "") {
//             matchStage.$or = [
//                 { loanNumber: new RegExp(search, "i") },
//                 { borrowerName: new RegExp(search, "i") }
//             ];
//         }

//         // FETCH LOANS + POPULATE
//         const loans = await LoanModel.find(matchStage)
//             .populate("customerId", "fullName mobile")
//             .populate("collectionAgent", "fullName email mobile") // agentName
//             .lean();

//         // Get ACTUAL payments grouped by loanId (excluding disbursements)
//         const paymentMatchFilter = {
//             status: 'SUCCESS',
//             isDeleted: { $ne: true },
//             $and: [
//                 { $or: [{ type: { $exists: false } }, { type: { $nin: ['DISBURSEMENT'] } }] },
//                 { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ['DISBURSEMENT'] } }] }
//             ]
//         };
//         if (fromDate && toDate) {
//             paymentMatchFilter.paymentDate = {
//                 $gte: new Date(fromDate),
//                 $lte: new Date(new Date(toDate).setHours(23, 59, 59, 999))
//             };
//         }
//         const paymentsByLoan = await PaymentModel.aggregate([
//             {
//                 $match: paymentMatchFilter
//             },
//             {
//                 $group: {
//                     _id: "$loanId",
//                     totalCollected: { $sum: "$amount" },
//                     totalPenalty: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } }
//                 }
//             }
//         ]);

//         // Create a map of loanId -> collected amount
//         const loanPaymentMap = {};
//         paymentsByLoan.forEach(p => {
//             if (p._id) {
//                 loanPaymentMap[p._id.toString()] = {
//                     collected: p.totalCollected || 0,
//                     penalty: p.totalPenalty || 0
//                 };
//             }
//         });

//         let totalCollected = 0;
//         let totalPenalty = 0;
//         let totalDue = 0;
//         let fullCollections = 0;

//         const bucketWise = {
//             CURRENT: { accounts: new Set(), collected: 0, due: 0 },
//             "DPD 1-30": { accounts: new Set(), collected: 0, due: 0 },
//             "DPD 31-60": { accounts: new Set(), collected: 0, due: 0 },
//             "DPD 61-90": { accounts: new Set(), collected: 0, due: 0 },
//             "DPD 90+": { accounts: new Set(), collected: 0, due: 0 },
//         };

//         const agentPerformance = {};
//         const collectionDetails = [];

//         // PROCESS LOANS
//         loans.forEach((loan) => {
//             // Use ACTUAL payments from PaymentModel instead of schedule
//             const loanIdStr = loan._id.toString();
//             const paymentData = loanPaymentMap[loanIdStr] || { collected: 0, penalty: 0 };
//             const collected = paymentData.collected;
//             const penalty = paymentData.penalty;
//             const due = loan.totalOutstanding || 0;

//             // Receipt Number → take last paid one
//             const receipt = loan.schedule?.find((s) => s.receiptNo)?.receiptNo || "NA";

//             // Outcome field (if missing show NA)
//             const outcome = loan.outcome || "NA";

//             totalCollected += collected;
//             totalPenalty += penalty;
//             totalDue += due;
//             if (due === 0) fullCollections++;

//             // Determine bucket name
//             const dpdBucket = loan.dpdBucket || "0";
//             const bucketName =
//                 Object.keys(bucketMap).find(key => bucketMap[key] === dpdBucket) || "CURRENT";

//             bucketWise[bucketName].accounts.add(loan._id.toString());
//             bucketWise[bucketName].collected += collected;
//             bucketWise[bucketName].due += due;

//             const agentKey = loan.collectionAgent?._id?.toString() || "Unassigned";

//             if (!agentPerformance[agentKey]) {
//                 agentPerformance[agentKey] = {
//                     agentId: loan.collectionAgent?._id || null,
//                     agentName: loan.collectionAgent?.fullName || "Unassigned",
//                     accounts: new Set(),
//                     collected: 0,
//                     penalty: 0
//                 };
//             }

//             agentPerformance[agentKey].accounts.add(loan._id.toString());
//             agentPerformance[agentKey].collected += collected;
//             agentPerformance[agentKey].penalty += penalty;

//             // PUSH DETAILS
//             collectionDetails.push({
//                 loanId: loan._id,
//                 loanNumber: loan.loanNumber,
//                 borrowerName: loan.borrowerName,
//                 mobile: loan.mobile,
//                 branch: loan.branch,
//                 customerId: loan.customerId,              // ✔ FULL CUSTOMER DATA
//                 agentId: loan.collectionAgent?._id || null,
//                 agentName: loan.collectionAgent?.fullName || "Unassigned",
//                 dpd: loan.dpd,
//                 dpdBucket: bucketName,
//                 collected,
//                 penalty,
//                 due,
//                 outstanding: due,
//                 disbursementDate: loan.disbursementDate,
//                 nextDueDate: loan.nextDueDate,
//                 emiAmount: loan.emi,
//                 outcome,                                  // ✔ NEW FIELD
//                 receiptNo: receipt                         // ✔ NEW FIELD
//             });
//         });

//         // SORT BY DISBURSEMENT DESC
//         collectionDetails.sort((a, b) => {
//             const dateA = a.disbursementDate ? new Date(a.disbursementDate) : 0;
//             const dateB = b.disbursementDate ? new Date(b.disbursementDate) : 0;
//             return dateB - dateA;
//         });

//         // PAGINATION
//         const paginatedCollections = collectionDetails.slice(skip, skip + limitNum);

//         // AGENT PERFORMANCE FINAL
//         const agentResult = Object.keys(agentPerformance).map((ag) => {
//             const a = agentPerformance[ag];
//             return {
//                 agentId: a.agentId,
//                 agentName: a.agentName,
//                 accounts: a.accounts.size,
//                 collected: Number(a.collected.toFixed(2)),
//                 penalty: a.penalty,
//                 efficiency:
//                     totalDue === 0
//                         ? 0
//                         : Number(((a.collected / totalDue) * 100).toFixed(2))
//             };
//         });

//         // BUCKETWISE FINAL
//         const bucketWiseResult =
//             bucket && bucket !== "All Buckets"
//                 ? [
//                     {
//                         bucket,
//                         accounts: bucketWise[bucket].accounts.size,
//                         collected: Number(bucketWise[bucket].collected.toFixed(2)),
//                         due: Number(bucketWise[bucket].due.toFixed(2)),
//                         efficiency:
//                             bucketWise[bucket].due === 0
//                                 ? 0
//                                 : Number(
//                                     ((bucketWise[bucket].collected / bucketWise[bucket].due) * 100).toFixed(1)
//                                 )
//                     }
//                 ]
//                 : Object.keys(bucketWise).map((b) => ({
//                     bucket: b,
//                     accounts: bucketWise[b].accounts.size,
//                     collected: Number(bucketWise[b].collected.toFixed(2)),
//                     due: Number(bucketWise[b].due.toFixed(2)),
//                     efficiency:
//                         bucketWise[b].due === 0
//                             ? 0
//                             : Number(
//                                 ((bucketWise[b].collected / bucketWise[b].due) * 100).toFixed(1)
//                             )
//                 }));

//         // FINAL RESPONSE
//         return res.json({
//             success: true,
//             message: "Data fetched successfully",
//             summary: {
//                 totalCollected: Number(totalCollected.toFixed(2)),
//                 collectionEfficiency:
//                     totalDue === 0
//                         ? 0
//                         : Number(((totalCollected / totalDue) * 100).toFixed(2)),
//                 penaltyCollected: totalPenalty,
//                 outstanding: Number(totalDue.toFixed(2)),
//                 fullCollections
//             },

//             bucketWise: bucketWiseResult,
//             agentPerformance: agentResult,

//             pagination: {
//                 total: collectionDetails.length,
//                 page: pageNum,
//                 limit: limitNum,
//                 totalPages: Math.ceil(collectionDetails.length / limitNum)
//             },

//             collectionDetails: paginatedCollections
//         });

//     } catch (err) {
//         console.error(err);
//         res.status(500).json({
//             message: "Error loading dashboard",
//             error: err.message
//         });
//     }
// };

// collection summary 


export const collectionSummary = async (req, res) => {
    try {

        const baseMatch = { isDeleted: { $ne: true } };

        const loans = await LoanModel.find(baseMatch).lean();

        const paymentsByLoan = await PaymentModel.aggregate([
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    $and: [
                        { $or: [{ type: { $exists: false } }, { type: { $nin: ["DISBURSEMENT"] } }] },
                        { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ["DISBURSEMENT"] } }] }
                    ]
                }
            },
            {
                $group: {
                    _id: "$loanId",
                    totalCollected: { $sum: "$amount" },
                    totalPenalty: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } }
                }
            }
        ]);

        const paymentMap = {};
        paymentsByLoan.forEach(p => {
            if (p._id) {
                paymentMap[p._id.toString()] = {
                    collected: p.totalCollected || 0,
                    penalty: p.totalPenalty || 0
                };
            }
        });

        let totalCollected = 0;
        let totalPenalty = 0;
        let totalDue = 0;
        let fullCollections = 0;

        loans.forEach(loan => {
            const payment = paymentMap[loan._id.toString()] || { collected: 0, penalty: 0 };

            totalCollected += payment.collected;
            totalPenalty += payment.penalty;
            totalDue += loan.totalOutstanding || 0;

            if ((loan.totalOutstanding || 0) === 0) fullCollections++;
        });

        return res.json({
            success: true,
            summary: {
                totalCollected: Number(totalCollected.toFixed(2)),
                penaltyCollected: totalPenalty,
                outstanding: Number(totalDue.toFixed(2)),
                fullCollections,
                collectionEfficiency:
                    totalDue === 0
                        ? 0
                        : Number(((totalCollected / totalDue) * 100).toFixed(2))
            }
        });

    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};


export const collectionPerformance = async (req, res) => {
    try {


        const matchStage = { isDeleted: { $ne: true } };

        // Bucket Mapping 
        const bucketMap = {
            CURRENT: "0",
            "DPD 1-30": "1-30",
            "DPD 31-60": "31-60",
            "DPD 61-90": "61-90",
            "DPD 90+": "90+",
        };


        const loans = await LoanModel.find(matchStage)
            .populate("collectionAgent", "fullName email mobile")
            .lean();


        const paymentsByLoan = await PaymentModel.aggregate([
            {
                $match: {
                    status: 'SUCCESS',
                    isDeleted: { $ne: true },
                    $and: [
                        { $or: [{ type: { $exists: false } }, { type: { $nin: ['DISBURSEMENT'] } }] },
                        { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ['DISBURSEMENT'] } }] }
                    ]
                }
            },
            {
                $group: {
                    _id: "$loanId",
                    totalCollected: { $sum: "$amount" },
                    totalPenalty: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } }
                }
            }
        ]);

        // Create Payment Map
        const loanPaymentMap = {};
        paymentsByLoan.forEach(p => {
            if (p._id) {
                loanPaymentMap[p._id.toString()] = {
                    collected: p.totalCollected || 0,
                    penalty: p.totalPenalty || 0
                };
            }
        });

        //  Initialize Structures
        const bucketWise = {
            CURRENT: { accounts: new Set(), collected: 0, due: 0 },
            "DPD 1-30": { accounts: new Set(), collected: 0, due: 0 },
            "DPD 31-60": { accounts: new Set(), collected: 0, due: 0 },
            "DPD 61-90": { accounts: new Set(), collected: 0, due: 0 },
            "DPD 90+": { accounts: new Set(), collected: 0, due: 0 },
        };

        const agentPerformance = {};

        let companyTotalDue = 0;

        // Process Loans
        loans.forEach((loan) => {

            const loanIdStr = loan._id.toString();
            const paymentData = loanPaymentMap[loanIdStr] || { collected: 0, penalty: 0 };

            const collected = paymentData.collected;
            const due = loan.totalOutstanding || 0;

            companyTotalDue += due;

            //  Bucket Identify
            const dpdBucket = loan.dpdBucket || "0";

            const bucketName =
                Object.keys(bucketMap).find(key => bucketMap[key] === dpdBucket) || "CURRENT";

            bucketWise[bucketName].accounts.add(loanIdStr);
            bucketWise[bucketName].collected += collected;
            bucketWise[bucketName].due += due;

            //  Agent Identify
            const agentKey = loan.collectionAgent?._id?.toString() || "Unassigned";

            if (!agentPerformance[agentKey]) {
                agentPerformance[agentKey] = {
                    agentId: loan.collectionAgent?._id || null,
                    agentName: loan.collectionAgent?.fullName || "Unassigned",
                    accounts: new Set(),
                    collected: 0,
                    due: 0
                };
            }

            agentPerformance[agentKey].accounts.add(loanIdStr);
            agentPerformance[agentKey].collected += collected;
            agentPerformance[agentKey].due += due;
        });

        //  Final Bucket Result
        const bucketWiseResult = Object.keys(bucketWise).map((b) => ({
            bucket: b,
            accounts: bucketWise[b].accounts.size,
            collected: Number(bucketWise[b].collected.toFixed(2)),
            due: Number(bucketWise[b].due.toFixed(2)),
            efficiency:
                bucketWise[b].due === 0
                    ? 0
                    : Number(
                        ((bucketWise[b].collected / bucketWise[b].due) * 100).toFixed(2)
                    )
        }));

        // Final Agent Performance Result
        let agentResult = Object.keys(agentPerformance).map((ag) => {
            const a = agentPerformance[ag];

            return {
                agentId: a.agentId,
                agentName: a.agentName,
                accounts: a.accounts.size,
                collected: Number(a.collected.toFixed(2)),
                due: Number(a.due.toFixed(2)),
                efficiency:
                    a.due === 0
                        ? 0
                        : Number(((a.collected / a.due) * 100).toFixed(2))
            };
        });

        //  Sort Agents by Efficiency (Top Performance First)
        agentResult.sort((a, b) => b.efficiency - a.efficiency);

        return res.json({
            success: true,
            message: "Bucket & Agent performance fetched successfully",
            bucketWise: bucketWiseResult,
            agentPerformance: agentResult
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false,
            message: "Error loading performance data",
            error: err.message
        });
    }
};



export const collectionDetails = async (req, res) => {
    try {

        const {
            fromDate,
            toDate,
            branch,
            agentId,
            bucket,
            search,
            page = 1,
            limit = 10
        } = req.query;

        const pageNum = Number(page);
        const limitNum = Number(limit);
        const skip = (pageNum - 1) * limitNum;

        const matchStage = { isDeleted: { $ne: true } };

        // DATE FILTER (Loan level)
        if (fromDate && toDate) {
            matchStage.disbursementDate = {
                $gte: new Date(fromDate),
                $lte: new Date(new Date(toDate).setHours(23, 59, 59, 999))
            };
        }

        // BRANCH FILTER
        if (branch && branch !== "ALL" && branch !== "All Branches") {
            matchStage.branch = branch;
        }

        // AGENT FILTER
        if (agentId && agentId !== "ALL" && agentId !== "All Agents") {
            if (mongoose.Types.ObjectId.isValid(agentId)) {
                matchStage.collectionAgent = new mongoose.Types.ObjectId(agentId);
            }
        }

        // BUCKET FILTER
        const bucketMap = {
            CURRENT: "0",
            "DPD 1-30": "1-30",
            "DPD 31-60": "31-60",
            "DPD 61-90": "61-90",
            "DPD 90+": "90+",
        };

        if (bucket && bucket !== "All Buckets" && bucketMap[bucket]) {
            matchStage.dpdBucket = bucketMap[bucket];
        }

        // ✅ SEARCH FILTER
        if (search && search.trim() !== "") {
            matchStage.$or = [
                { loanNumber: new RegExp(search, "i") },
                { borrowerName: new RegExp(search, "i") }
            ];
        }

        // FILTERED LOANS
        const loans = await LoanModel.find(matchStage)
            .populate("customerId", "fullName mobile")
            .populate("collectionAgent", "fullName email mobile")
            .lean();

        // PAYMENT CALCULATION 

        const loanIds = loans.map(l => l._id);

        const paymentMatchFilter = {
            loanId: { $in: loanIds },
            status: 'SUCCESS',
            isDeleted: { $ne: true },
            $and: [
                { $or: [{ type: { $exists: false } }, { type: { $nin: ['DISBURSEMENT'] } }] },
                { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ['DISBURSEMENT'] } }] }
            ]
        };

        // DATE FILTER FOR PAYMENT
        if (fromDate && toDate) {
            paymentMatchFilter.paymentDate = {
                $gte: new Date(fromDate),
                $lte: new Date(new Date(toDate).setHours(23, 59, 59, 999))
            };
        }

        const paymentsByLoan = await PaymentModel.aggregate([
            { $match: paymentMatchFilter },
            {
                $group: {
                    _id: "$loanId",
                    totalCollected: { $sum: "$amount" },
                    totalPenalty: { $sum: { $ifNull: ["$allocation.lateCharges", 0] } }
                }
            }
        ]);

        const loanPaymentMap = {};
        paymentsByLoan.forEach(p => {
            if (p._id) {
                loanPaymentMap[p._id.toString()] = {
                    collected: p.totalCollected || 0,
                    penalty: p.totalPenalty || 0
                };
            }
        });


        // PREPARE COLLECTION DETAILS

        const collectionDetails = loans.map(loan => {

            const loanIdStr = loan._id.toString();
            const paymentData = loanPaymentMap[loanIdStr] || { collected: 0, penalty: 0 };

            const collected = paymentData.collected;
            const penalty = paymentData.penalty;
            const due = loan.totalOutstanding || 0;

            const receipt = loan.schedule?.find(s => s.receiptNo)?.receiptNo || "NA";
            const outcome = loan.outcome || "NA";

            const bucketName =
                Object.keys(bucketMap).find(key => bucketMap[key] === loan.dpdBucket)
                || "CURRENT";

            return {
                loanId: loan._id,
                loanNumber: loan.loanNumber,
                borrowerName: loan.borrowerName,
                mobile: loan.mobile,
                branch: loan.branch,
                customerId: loan.customerId,
                agentId: loan.collectionAgent?._id || null,
                agentName: loan.collectionAgent?.fullName || "Unassigned",
                dpd: loan.dpd,
                dpdBucket: bucketName,
                collected: Number(collected.toFixed(2)),
                penalty: Number(penalty.toFixed(2)),
                due: Number(due.toFixed(2)),
                outstanding: Number(due.toFixed(2)),
                disbursementDate: loan.disbursementDate,
                nextDueDate: loan.nextDueDate,
                emiAmount: loan.emi,
                outcome,
                receiptNo: receipt
            };
        });

        // SORT (Latest first)
        collectionDetails.sort((a, b) =>
            new Date(b.disbursementDate) - new Date(a.disbursementDate)
        );

        // PAGINATION
        const total = collectionDetails.length;
        const paginatedData = collectionDetails.slice(skip, skip + limitNum);

        return res.json({
            success: true,
            message: "Collection details fetched successfully",
            pagination: {
                total,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(total / limitNum)
            },
            collectionDetails: paginatedData
        });

    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false,
            message: "Error loading collection details",
            error: err.message
        });
    }
};


export const delinquencyReport = async (req, res) => {
    try {
        const { branch, bucket, product, search, page = 1,
            limit = 10 } = req.query;

        let filters = { isDeleted: false, status: { $in: ["OVERDUE", "NPA"] } };
        const pageNum = Number(page);
        const limitNum = Number(limit);
        const skip = (pageNum - 1) * limitNum;

        // BASIC FILTERS
        if (branch && branch !== "all") filters.branch = branch;
        if (bucket && bucket !== "all") filters.dpdBucket = bucket;
        if (product && product !== "all") {
            if (mongoose.Types.ObjectId.isValid(product)) {
                filters.productId = new mongoose.Types.ObjectId(product);
            } else {
                return res.status(400).json({
                    success: false,
                    message: "Invalid productId"
                });
            }
        }

        // FETCH LOANS (without search filtering here)
        let loans = await LoanModel.find(filters, {
            loanNumber: 1,
            productName: 1,
            branch: 1,
            dpd: 1,
            dpdBucket: 1,
            collectionPriority: 1,
            totalOutstanding: 1,
            lateChargesOutstanding: 1,
            lastPaymentDate: 1,
            contactCount: 1,
            riskScore: 1,
            status: 1,
            previousDPD: 1,
            disbursementDate: 1,
            customerId: 1,
            productId: 1,
        })
            .populate("customerId", "fullName mobile")
            .populate("productId", "productName category processingFee")
            .lean();

        // -------------------------
        // SEARCH AFTER POPULATION
        // Supports:
        // ✅ loanNumber
        // ✅ customer fullName
        // ✅ customer mobile
        // -------------------------
        if (search && search.trim() !== "") {

            const regex = new RegExp(search.trim(), "i");

            loans = loans.filter((l) => {
                const loanNumberMatch = regex.test(l.loanNumber || "");
                const customerNameMatch =
                    l.customerId && regex.test(l.customerId.fullName || "");
                const customerMobileMatch =
                    l.customerId && regex.test(l.customerId.mobile || "");

                return loanNumberMatch || customerNameMatch || customerMobileMatch;
            });
        }

        // (✅ Everything below remains unchanged)

        if (!loans.length) {
            return res.json({
                totalDelinquent: 0,
                totalOverdue: 0,
                totalPenalty: 0,
                averageDPD: 0,
                rollRate: { improved: 0, stable: 0, deteriorated: 0 },
                bucketWise: [],
                loans: [],
            });
        }

        const totalDelinquent = loans.length;

        const totalOverdue = Number(
            loans.reduce((sum, l) => sum + (Number(l.totalOutstanding) || 0), 0)
        ).toFixed(2);
        const totalHighRisk = loans.filter(
            (l) => l.collectionPriority && l.collectionPriority === "HIGH"
        ).length;

        const totalPenalty = loans.reduce(
            (sum, l) => sum + (Number(l.lateChargesOutstanding) || 0),
            0
        );

        const averageDPD =
            loans.reduce((sum, l) => sum + (l.dpd || 0), 0) / loans.length;

        const bucketGroups = {
            "0": [],
            "1-30": [],
            "31-60": [],
            "61-90": [],
            "90+": [],
        };

        loans.forEach((l) => {
            if (bucketGroups[l.dpdBucket]) {
                bucketGroups[l.dpdBucket].push(l);
            }
        });

        loans = loans.map(l => ({
            ...l,
            penalty: Number(Number(l.lateChargesOutstanding || 0).toFixed(2))
        }));

        const paginatedLoans = loans.slice(skip, skip + limitNum);


        const bucketWise = Object.keys(bucketGroups).map((bucket) => {
            const items = bucketGroups[bucket];

            return {
                bucket,
                count: items.length,
                overdue: Number(items.reduce((sum, l) => sum + (Number(l.totalOutstanding) || 0), 0).toFixed(2)),
                penalty: items.reduce(
                    (sum, l) => sum + (Number(l.lateChargesOutstanding) || 0),
                    0
                ),
                risk: items.reduce((sum, l) => sum + (l.dpd || 0), 0),
            };
        });

        const improved = loans.filter((l) => l.previousDPD > l.dpd).length;
        const stable = loans.filter((l) => l.previousDPD === l.dpd).length;
        const deteriorated = loans.filter((l) => l.previousDPD < l.dpd).length;

        const rollRate = { improved, stable, deteriorated };

        loans.sort(
            (a, b) =>
                new Date(b.disbursementDate || 0) -
                new Date(a.disbursementDate || 0)
        );

        res.json({
            success: true,
            message: "Data fetched successfully",
            totalDelinquent,
            totalOverdue: Number(totalOverdue),
            totalHighRisk: totalHighRisk,
            totalPenalty,
            averageDPD: Math.round(averageDPD),
            rollRate,
            bucketWise,
            pagination: {
                total: loans.length,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(loans.length / limitNum)
            },
            loans: paginatedLoans,
        });
    } catch (err) {
        console.error("Delinquency Error:", err);
        res.status(500).json({ error: "Internal Server Error" });
    }
};

export const delinquencySummary = async (req, res) => {
    try {

        const loans = await LoanModel.find({
            isDeleted: false,
            status: { $in: ["OVERDUE", "NPA"] }
        }).lean();

        if (!loans || loans.length === 0) {
            return res.json({
                success: true,
                message: "Delinquency summary fetched successfully",
                totalDelinquent: 0,
                totalOverdue: 0,
                totalPenalty: 0,
                totalHighRisk: 0,
                averageDPD: 0,
                rollRate: {
                    improved: 0,
                    stable: 0,
                    deteriorated: 0
                }
            });
        }

        // BASIC SUMMARY CALCULATIONS

        const totalDelinquent = loans.length;

        const totalOverdue = loans.reduce(
            (sum, loan) => sum + (Number(loan.totalOutstanding) || 0),
            0
        );

        const totalPenalty = loans.reduce(
            (sum, loan) => sum + (Number(loan.lateChargesOutstanding) || 0),
            0
        );

        const totalHighRisk = loans.filter(
            loan => loan.collectionPriority === "HIGH"
        ).length;

        const totalDPD = loans.reduce(
            (sum, loan) => sum + (Number(loan.dpd) || 0),
            0
        );

        const averageDPD = totalDPD / totalDelinquent;

        // ROLL RATE CALCULATION (%)

        let improvedCount = 0;
        let stableCount = 0;
        let deterioratedCount = 0;

        loans.forEach(loan => {

            const previous = Number(loan.previousDPD);
            const current = Number(loan.dpd);

            if (isNaN(previous) || isNaN(current)) return;

            if (previous > current) {
                improvedCount++;
            } else if (previous < current) {
                deterioratedCount++;
            } else {
                stableCount++;
            }
        });

        const totalForRoll = improvedCount + stableCount + deterioratedCount;

        const rollRate = totalForRoll === 0 ? {
            improved: 0,
            stable: 0,
            deteriorated: 0
        } : {
            improved: Number(((improvedCount / totalForRoll) * 100).toFixed(2)),
            stable: Number(((stableCount / totalForRoll) * 100).toFixed(2)),
            deteriorated: Number(((deterioratedCount / totalForRoll) * 100).toFixed(2))
        };


        return res.json({
            success: true,
            message: "Delinquency summary fetched successfully",
            totalDelinquent,
            totalOverdue: Number(totalOverdue.toFixed(2)),
            totalPenalty: Number(totalPenalty.toFixed(2)),
            totalHighRisk,
            averageDPD: Math.round(averageDPD),
            rollRate
        });

    } catch (error) {
        console.error("Delinquency Summary Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: error.message
        });
    }
};


export const delinquencyPerformance = async (req, res) => {
    try {

        const loans = await LoanModel.find({
            isDeleted: false,
            status: { $in: ["OVERDUE", "NPA"] }
        }).lean();

        if (!loans || loans.length === 0) {
            return res.json({
                success: true,
                message: "No delinquent records found",
                bucketWise: [],
                rollRate: {
                    improved: 0,
                    stable: 0,
                    deteriorated: 0
                }
            });
        }

        const bucketStructure = {
            "0": { count: 0, overdue: 0, penalty: 0 },
            "1-30": { count: 0, overdue: 0, penalty: 0 },
            "31-60": { count: 0, overdue: 0, penalty: 0 },
            "61-90": { count: 0, overdue: 0, penalty: 0 },
            "90+": { count: 0, overdue: 0, penalty: 0 }
        };


        // ROLL RATE COUNTERS

        let improvedCount = 0;
        let stableCount = 0;
        let deterioratedCount = 0;

        loans.forEach(loan => {

            const bucket = loan.dpdBucket || "0";

            //  Bucket Calculation
            if (bucketStructure[bucket]) {
                bucketStructure[bucket].count += 1;
                bucketStructure[bucket].overdue += Number(loan.totalOutstanding) || 0;
                bucketStructure[bucket].penalty += Number(loan.lateChargesOutstanding) || 0;
            }

            //  Roll Rate Calculation
            const previous = Number(loan.previousDPD);
            const current = Number(loan.dpd);

            if (!isNaN(previous) && !isNaN(current)) {

                if (previous > current) {
                    improvedCount++;
                } else if (previous < current) {
                    deterioratedCount++;
                } else {
                    stableCount++;
                }
            }

        });


        // BUCKET RESPONSE


        const bucketWise = Object.keys(bucketStructure).map(bucket => ({
            bucket,
            count: bucketStructure[bucket].count,
            overdue: Number(bucketStructure[bucket].overdue.toFixed(2)),
            penalty: Number(bucketStructure[bucket].penalty.toFixed(2))
        }));


        // ROLL RATE PERCENTAGE

        const totalRollLoans = improvedCount + stableCount + deterioratedCount;

        const rollRate = totalRollLoans === 0 ? {
            improved: 0,
            stable: 0,
            deteriorated: 0
        } : {
            improved: Number(((improvedCount / totalRollLoans) * 100).toFixed(2)),
            stable: Number(((stableCount / totalRollLoans) * 100).toFixed(2)),
            deteriorated: Number(((deterioratedCount / totalRollLoans) * 100).toFixed(2))
        };



        return res.json({
            success: true,
            message: "Bucket & roll rate fetched successfully",
            bucketWise,
            rollRate
        });

    } catch (err) {
        console.error("Delinquency Performance Error:", err);
        res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: err.message
        });
    }
};


export const delinquencyDetails = async (req, res) => {
    try {

        const {
            branch,
            bucket,
            product,
            customerId,
            search,
            page = 1,
            limit = 10
        } = req.query;


        let filters = {
            isDeleted: false,
            status: { $in: ["OVERDUE", "NPA"] }
        };

        const pageNum = Number(page) > 0 ? Number(page) : 1;
        const limitNum = Number(limit) > 0 ? Number(limit) : 10;
        const skip = (pageNum - 1) * limitNum;



        if (branch && branch !== "all") {
            filters.branch = branch;
        }

        if (bucket && bucket !== "all") {
            filters.dpdBucket = bucket;
        }

        if (customerId && mongoose.Types.ObjectId.isValid(customerId)) {
            filters.customerId = new mongoose.Types.ObjectId(customerId);
        }

        if (product && product !== "all") {
            if (mongoose.Types.ObjectId.isValid(product)) {
                filters.productId = new mongoose.Types.ObjectId(product);
            } else {
                return res.status(400).json({
                    success: false,
                    message: "Invalid productId"
                });
            }
        }


        let loans = await LoanModel.find(filters, {
            loanNumber: 1,
            branch: 1,
            dpd: 1,
            dpdBucket: 1,
            collectionPriority: 1,
            totalOutstanding: 1,
            lateChargesOutstanding: 1,
            lastPaymentDate: 1,
            status: 1,
            disbursementDate: 1,
            customerId: 1,
        })
            .populate("customerId", "fullName mobile")
            .lean();

        if (search && search.trim() !== "") {
            const regex = new RegExp(search.trim(), "i");

            loans = loans.filter((l) =>
                regex.test(l.loanNumber || "") ||
                (l.customerId && regex.test(l.customerId.fullName || "")) ||
                (l.customerId && regex.test(l.customerId.mobile || ""))
            );
        }


        loans.sort(
            (a, b) =>
                new Date(b.disbursementDate || 0) -
                new Date(a.disbursementDate || 0)
        );


        const formattedLoans = loans.map((l) => {

            const dpdValue = Number(l.dpd) || 0;

            const riskPercentage = Math.min(
                Number(((dpdValue / 90) * 100).toFixed(2)),
                100
            );

            return {
                _id: l._id,
                loanNumber: l.loanNumber || null,
                customerId: l.customerId?._id || null,
                customerName: l.customerId?.fullName || null,
                disbursementDate: l.disbursementDate || null,
                lateChargesOutstanding: Number(l.lateChargesOutstanding) || 0,
                totalOutstanding: Number(l.totalOutstanding) || 0,
                dpd: dpdValue,
                dpdBucket: l.dpdBucket || null,
                status: l.status || null,
                collectionPriority: l.collectionPriority || null,
                penalty: Number(l.lateChargesOutstanding) || 0,
                lastPayment: l.lastPaymentDate || null,
                contact: l.customerId?.mobile || null,
                riskPercentage,
                branch: l.branch || null
            };
        });


        const paginatedData = formattedLoans.slice(skip, skip + limitNum);

        return res.json({
            success: true,
            message: "Delinquent details fetched successfully",
            data: paginatedData,
            pagination: {
                total: formattedLoans.length,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(formattedLoans.length / limitNum)
            }
        });

    } catch (error) {
        console.error("Delinquent Details Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error"
        });
    }
};



export const npaReports = async (req, res) => {
    try {

        const {
            branch,
            classification,
            product,
            search
        } = req.query;

        const matchConditions = {};
        matchConditions.isDeleted = { $ne: true };
        matchConditions.status = { $in: ["ACTIVE", "OVERDUE", "NPA"] };

        if (branch) {
            matchConditions.branch = branch;
        }

        if (product) {
            matchConditions.productId = new mongoose.Types.ObjectId(product);
        }

        const loans = await LoanModel.aggregate([
            { $match: matchConditions },

            {
                $lookup: {
                    from: "customers",
                    localField: "customerId",
                    foreignField: "_id",
                    as: "customer"
                }
            },
            { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },

            {
                $lookup: {
                    from: "loan_products",
                    localField: "productId",
                    foreignField: "_id",
                    as: "product"
                }
            },
            { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },

            search ? {
                $match: {
                    $or: [
                        { loanNumber: { $regex: search, $options: "i" } },
                        { "customer.fullName": { $regex: search, $options: "i" } }
                    ]
                }
            } : { $match: {} },

            {
                $project: {
                    loanNumber: 1,
                    dpd: 1,
                    totalOutstanding: 1,
                    disbursementAmount: 1,
                    disbursementDate: 1,
                    npaDate: 1,
                    branch: 1,
                    productName: 1,
                    legalStatus: 1,
                    lastRecoveryDate: 1,
                    principalOutstanding: 1,
                    interestOutstanding: 1,
                    customerName: "$customer.fullName",
                    customerType: "$customer.customerType",
                    productCategory: "$product.category"
                }
            }
        ]);

        const classifyNPA = (l) => {
            const dpd = Number(l.dpd || 0);
            if (dpd >= 90 && dpd < 365) return "Sub-Standard";
            if (dpd >= 365 && dpd < 730) return "Doubtful 1";
            if (dpd >= 730 && dpd < 1095) return "Doubtful 2";
            if (dpd >= 1095) return "Loss";
            return null;
        };

        const getLegalStatus = (l) => {
            switch (l.legalStatus) {
                case "FILED": return "Filed";
                case "IN_PROGRESS": return "In Progress";
                case "DECREE": return "Decree Obtained";
                default: return "Not Filed";
            }
        };

        const npaBuckets = {
            "Sub-Standard": { accounts: 0, outstanding: 0, provision: 0, coverage: 15 },
            "Doubtful 1": { accounts: 0, outstanding: 0, provision: 0, coverage: 25 },
            "Doubtful 2": { accounts: 0, outstanding: 0, provision: 0, coverage: 40 },
            "Loss": { accounts: 0, outstanding: 0, provision: 0, coverage: 100 },
        };

        let totalRecovery = 0;

        const loanDetails = loans
            .map(l => {
                const cls = classifyNPA(l);
                if (!cls) return null;

                if (classification && classification !== cls) return null;

                const outstanding = Number(l.totalOutstanding || 0);
                const disbursed = Number(l.disbursementAmount || 0);

                const recoveryAmount = Math.max(disbursed - outstanding, 0);
                totalRecovery += recoveryAmount;

                const principalAmount = Number(l.principalOutstanding || 0);
                const interestAmount = Number(l.interestOutstanding || 0);

                // ✅ Collateral value based on product category rules
                const collateralAmount = (() => {
                    switch (l.productCategory) {
                        case "Home Loan": return disbursed * 0.80;
                        case "Business Loan": return disbursed * 0.50;
                        default: return 0;
                    }
                })();

                const coverage = npaBuckets[cls].coverage;
                const provision = outstanding * (coverage / 100);
                const netExposure = outstanding - provision;

                npaBuckets[cls].accounts++;
                npaBuckets[cls].outstanding += outstanding;
                npaBuckets[cls].provision += provision;

                return {
                    loanNumber: l.loanNumber,
                    dpd: l.dpd,
                    productName: l.productName,
                    customerName: l.customerName,
                    customerType: l.customerType,
                    branch: l.branch,
                    productType: l.productCategory,
                    classification: cls,
                    outstanding,
                    principalAmount,
                    interestAmount,
                    collateralAmount,
                    coverage,  // ✅ Loan-wise coverage added
                    provision,
                    netExposure,
                    legalStatus: getLegalStatus(l),
                    npaDate: l.npaDate,
                    recoveryAmount,
                    lastRecoveryDate: l.lastRecoveryDate
                };
            })
            .filter(Boolean);

        const summary = Object.keys(npaBuckets).map(key => ({
            classification: key,
            accounts: npaBuckets[key].accounts,
            outstanding: npaBuckets[key].outstanding,
            provision: npaBuckets[key].provision,
            coverage: npaBuckets[key].coverage
        }));

        const grossNPA = summary.reduce((sum, b) => sum + b.outstanding, 0);
        const provisionTotal = summary.reduce((sum, b) => sum + b.provision, 0);
        const netNPA = grossNPA - provisionTotal;

        return res.status(200).json({
            success: true,
            message: "Data fetched successfully",
            grossNPA,
            provisionTotal,
            netNPA,
            totalRecovery,
            summary,
            loanDetails
        });

    } catch (error) {
        console.error("NPA Summary Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to calculate NPA summary",
            error: error.message
        });
    }
};


export const portfolioPerformanceReport = async (req, res) => {
    try {

        // Helper to format numbers to 2 decimals
        const fmt = (num) => Number(Number(num || 0).toFixed(2));

        // ---------------------------
        // FETCH ALL REQUIRED LOAN DATA
        // ---------------------------
        const loans = await LoanModel.aggregate([
            { $match: { status: "ACTIVE" } },
            {
                $project: {
                    loanNumber: 1,
                    productName: 1,
                    productCategory: 1,
                    dpd: 1,
                    totalOutstanding: 1,
                    disbursementAmount: 1,
                    interestRate: 1,
                    status: 1
                }
            }
        ]);

        if (!loans.length) {
            return res.status(200).json({
                success: true,
                message: "No data available",
                data: {}
            });
        }

        // ------------------------------------------------
        // TOP METRICS
        // ------------------------------------------------
        const totalOutstanding = fmt(
            loans.reduce((sum, l) => sum + (l.totalOutstanding || 0), 0)
        );

        const activeLoans = loans.length;

        const portfolioYield = fmt(
            loans.reduce((sum, l) =>
                sum + ((l.interestRate || 0) * (l.totalOutstanding || 0)), 0
            ) / totalOutstanding
        );

        const npaLoans = loans.filter(l => Number(l.dpd || 0) >= 90);

        const grossNPAOutstanding = fmt(
            npaLoans.reduce((sum, l) => sum + (l.totalOutstanding || 0), 0)
        );

        const grossNPApercent = fmt((grossNPAOutstanding / totalOutstanding) * 100);

        const netNPApercent = fmt(((grossNPAOutstanding * 0.60) / totalOutstanding) * 100);

        // CAR (Capital Adequacy Ratio) - Simplified calculation
        // Proper CAR = (Tier 1 + Tier 2 Capital) / Risk Weighted Assets
        // Since capital data isn't available, we use a proxy based on collection performance
        // This is an approximation, not a regulatory-compliant calculation
        const totalCollectedForCAR = loans.reduce((sum, l) => sum + (l.totalRepayment - l.totalOutstanding || 0), 0);
        const carProxy = totalOutstanding > 0
            ? fmt((Math.max(totalCollectedForCAR, 0) / totalOutstanding) * 100)
            : 0;

        // ------------------------------------------------
        // PRODUCT MIX CALCULATION
        // ------------------------------------------------
        const productGroups = {};

        loans.forEach(l => {
            const key = l.productName || "Unknown";

            if (!productGroups[key]) {
                productGroups[key] = {
                    loans: 0,
                    outstanding: 0,
                    avgTicket: 0,
                    npaCount: 0
                };
            }

            productGroups[key].loans++;
            productGroups[key].outstanding += Number(l.totalOutstanding || 0);
            if (Number(l.dpd || 0) >= 90) productGroups[key].npaCount++;
        });

        const productMix = Object.keys(productGroups).map(key => {
            const item = productGroups[key];
            return {
                productName: key,
                loans: item.loans,
                outstanding: fmt(item.outstanding),
                sharePercent: fmt((item.outstanding / totalOutstanding) * 100),
                avgTicket: fmt(item.outstanding / item.loans),
                npaPercent: fmt((item.npaCount / item.loans) * 100)
            };
        });

        // ------------------------------------------------
        // DPD BUCKET DISTRIBUTION
        // ------------------------------------------------
        const dpdBuckets = [
            { label: "Current", from: 0, to: 0 },
            { label: "DPD 1-30", from: 1, to: 30 },
            { label: "DPD 31-60", from: 31, to: 60 },
            { label: "DPD 61-90", from: 61, to: 90 },
            { label: "DPD 90+", from: 91, to: 99999 }
        ];

        const dpdDistribution = dpdBuckets.map(bucket => {
            const bucketLoans = loans.filter(
                l => Number(l.dpd || 0) >= bucket.from && Number(l.dpd || 0) <= bucket.to
            );

            const bucketOutstanding = bucketLoans.reduce(
                (sum, l) => sum + (l.totalOutstanding || 0), 0
            );

            return {
                label: bucket.label,
                loans: bucketLoans.length,
                percent: fmt((bucketOutstanding / totalOutstanding) * 100),
                outstanding: fmt(bucketOutstanding)
            };
        });

        // ------------------------------------------------
        // RESPONSE FORMAT
        // ------------------------------------------------
        return res.status(200).json({
            success: true,
            message: "Dashboard data fetched successfully",
            data: {
                topStats: {
                    totalOutstanding: fmt(totalOutstanding),
                    activeLoans,
                    portfolioYield: fmt(portfolioYield),
                    grossNPApercent: fmt(grossNPApercent),
                    netNPApercent: fmt(netNPApercent),
                    CAR: carProxy // Proxy calculation, not regulatory CAR
                },
                productMix,
                dpdDistribution
            }
        });

    } catch (error) {
        console.error("Dashboard API Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch dashboard data",
            error: error.message
        });
    }
};

export const vintageCohortReport = async (req, res) => {
    try {

        // ✅ Current Year
        const currentYear = new Date().getFullYear();

        // ✅ Generate fixed months list Jan → Dec
        const months = Array.from({ length: 12 }, (_, i) => {
            const d = new Date(currentYear, i, 1);
            return d.toLocaleString("en-US", { month: "short", year: "numeric" });
        });

        // ✅ Fetch loans ONLY for current year
        const loans = await LoanModel.aggregate([
            {
                $match: {
                    disbursementDate: {
                        $gte: new Date(`${currentYear}-01-01T00:00:00Z`),
                        $lte: new Date(`${currentYear}-12-31T23:59:59Z`)
                    }
                }
            },
            {
                $project: {
                    disbursementDate: 1,
                    totalOutstanding: 1,
                    disbursementAmount: 1,
                    dpd: 1,
                }
            }
        ]);

        // ✅ Initialize month buckets
        const cohorts = {};
        months.forEach(m => {
            cohorts[m] = {
                vintage: m,
                loans: 0,
                disbursedRaw: 0,
                outstandingRaw: 0,
                npaLoans: 0
            };
        });

        // ✅ Helper: extract month label
        const formatVintage = (date) => {
            const d = new Date(date);
            return d.toLocaleString("en-US", { month: "short", year: "numeric" });
        };

        // ✅ Fill buckets with loan data
        loans.forEach(l => {
            if (!l.disbursementDate) return;

            const vintage = formatVintage(l.disbursementDate);

            if (!cohorts[vintage]) return;

            cohorts[vintage].loans++;
            cohorts[vintage].disbursedRaw += Number(l.disbursementAmount || 0);
            cohorts[vintage].outstandingRaw += Number(l.totalOutstanding || 0);

            if (Number(l.dpd || 0) >= 90) {
                cohorts[vintage].npaLoans++;
            }
        });

        // ✅ Build Cohort Result
        const cohortResult = months.map(m => {
            const item = cohorts[m];

            // ✅ Never negative collected
            const collectedRaw = Math.max(item.disbursedRaw - item.outstandingRaw, 0);

            const collectionPercent =
                item.disbursedRaw > 0
                    ? (collectedRaw / item.disbursedRaw) * 100
                    : 0;

            const npaPercent =
                item.loans > 0
                    ? (item.npaLoans / item.loans) * 100
                    : 0;

            return {
                vintage: item.vintage,
                loans: item.loans,
                disbursed: Number((item.disbursedRaw).toFixed(2)), // Cr
                outstanding: Number((item.outstandingRaw).toFixed(2)),
                collected: Number((collectedRaw).toFixed(2)),
                collectionPercent: Number(collectionPercent.toFixed(1)),
                npaPercent: Number(npaPercent.toFixed(1))
            };
        });

        // ✅ Monthly Performance Trends
        let prevRawDisbursed = null;

        const monthlyPerformanceTrends = cohortResult.map((row, index) => {

            // Raw disbursed value before crore conversion used for growth
            const rawDisbursed = cohorts[row.vintage].disbursedRaw;

            let growth = 0;
            if (prevRawDisbursed !== null && prevRawDisbursed > 0) {
                growth = ((rawDisbursed - prevRawDisbursed) / prevRawDisbursed) * 100;
            }
            prevRawDisbursed = rawDisbursed;

            return {
                month: row.vintage,
                disbursed: row.disbursed,
                collected: row.collected,
                outstanding: row.outstanding,
                npaPercent: row.npaPercent,
                growth: Number(growth.toFixed(1))
            };
        });

        // ✅ Final Response
        return res.status(200).json({
            success: true,
            message: "Vintage cohort data fetched successfully",
            data: {
                cohorts: cohortResult,
                monthlyPerformanceTrends
            }
        });

    } catch (error) {
        console.error("Vintage Cohort API Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch vintage cohort data",
            error: error.message
        });
    }
};

export const productWiseReport = async (req, res) => {
    try {
        const products = await LoanProductModel.find(
            {},
            { _id: 1, category: 1, name: 1, processingFee: 1 }
        ).lean();

        const productMap = {};
        products.forEach((p) => {
            productMap[p._id.toString()] = {
                category: p.category || "Unknown",
                productName: p.name || "Unnamed",
                processingFee: p.processingFee ?? 0,
            };
        });

        const loans = await LoanModel.find(
            {
                isDeleted: false,
                status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
            },
            {
                productId: 1,
                disbursementAmount: 1,
                totalOutstanding: 1,
                interestOutstanding: 1,
                principalOutstanding: 1,
                lateChargesOutstanding: 1,
                totalRepayment: 1,
                principalAmount: 1,
                emiAmount: 1,
                numberOfEMIs: 1,
                schedule: 1,
                closureDate: 1,
                maturityDate: 1,
                dpd: 1,
                status: 1,
                tenure: 1,
                tenureUnit: 1,
                interestRate: 1,
            }
        ).lean();

        const categories = {};
        products.forEach((p) => {
            const key = p.category || "Unknown";
            if (!categories[key]) {
                categories[key] = {
                    category: key,
                    activeLoans: 0,
                    totalDisbursed: 0,
                    totalOutstanding: 0,
                    interestEarned: 0,
                    processingFee: 0,
                    tenureTotal: 0,
                    loanCount: 0,
                    defaultLoans: 0,
                    prepaidLoans: 0,
                    npaLoans: 0,
                };
            }
        });

        const n = (v) => (v == null || Number.isNaN(Number(v)) ? 0 : Number(v));

        loans.forEach((l) => {
            const pid = l.productId?.toString?.() ?? null;
            const prod = pid ? productMap[pid] : null;
            if (!prod) return;

            const cat = categories[prod.category];
            if (!cat) return;

            cat.loanCount += 1;

            const disbursed = n(l.disbursementAmount);
            const totalOutstanding = n(l.totalOutstanding);
            const dbInterestOutstanding = l.interestOutstanding != null ? n(l.interestOutstanding) : 0;
            const dbPrincipalOutstanding = l.principalOutstanding != null ? n(l.principalOutstanding) : null;
            const lateChargesOutstanding = n(l.lateChargesOutstanding);
            const principalAmount = n(l.principalAmount);

            const principalOutstanding =
                dbPrincipalOutstanding ??
                Math.max(totalOutstanding - dbInterestOutstanding - lateChargesOutstanding, 0);

            const interestOutstanding = Math.max(dbInterestOutstanding, 0);

            const principalRecovered = Math.max(principalAmount - principalOutstanding, 0);

            const collected = Math.max(disbursed - totalOutstanding, 0);

            let totalInterestCharged = 0;

            if (Array.isArray(l.schedule) && l.schedule.length > 0) {
                totalInterestCharged = l.schedule.reduce((s, it) => s + n(it.interest), 0);
            } else if (l.totalRepayment != null && principalAmount > 0) {
                totalInterestCharged = Math.max(n(l.totalRepayment) - principalAmount, 0);
            } else if (l.emiAmount != null && l.numberOfEMIs != null && principalAmount > 0) {
                totalInterestCharged = Math.max(n(l.emiAmount) * n(l.numberOfEMIs) - principalAmount, 0);
            } else {
                totalInterestCharged = Math.max(collected - principalRecovered, 0);
            }

            let interestEarned = Math.max(totalInterestCharged - interestOutstanding, 0);
            interestEarned = Math.min(interestEarned, collected);

            interestEarned = Number.isFinite(interestEarned) ? Math.max(0, interestEarned) : 0;

            const processingFee = prod.processingFee > 0 ? prod.processingFee : disbursed * 0.01;

            if (["ACTIVE", "OVERDUE"].includes(l.status)) {
                cat.activeLoans += 1;
            }

            if (l.status === "NPA" || (l.dpd != null && l.dpd >= 90)) {
                cat.npaLoans += 1;
                cat.defaultLoans += 1;
            }

            if (l.closureDate && l.maturityDate && new Date(l.closureDate) < new Date(l.maturityDate)) {
                cat.prepaidLoans += 1;
            }

            cat.totalDisbursed += disbursed;
            cat.totalOutstanding += totalOutstanding;
            cat.interestEarned += interestEarned;
            cat.processingFee += processingFee;

            let tenureMonths = 0;
            if (l.tenure != null && l.tenureUnit) {
                tenureMonths = l.tenureUnit === "days" ? l.tenure / 30 : l.tenure;
            }
            cat.tenureTotal += n(tenureMonths);
        });

        const result = Object.values(categories).map((cat) => {
            const collected = Math.max(cat.totalDisbursed - cat.totalOutstanding, 0);

            return {
                category: cat.category,
                activeLoans: cat.activeLoans,
                avgTicket: cat.loanCount > 0 ? Math.round(cat.totalDisbursed / cat.loanCount) : 0,
                avgTenure: cat.loanCount > 0 ? Number((cat.tenureTotal / cat.loanCount).toFixed(1)) : 0,
                totalDisbursed: cat.totalDisbursed,
                totalOutstanding: cat.totalOutstanding,
                interestEarned: cat.interestEarned,
                processingFee: cat.processingFee,
                collectionRate:
                    cat.totalDisbursed > 0 ? Number(((collected / cat.totalDisbursed) * 100).toFixed(1)) : 0,
                yield:
                    cat.totalDisbursed > 0 ? Number(((cat.interestEarned / cat.totalDisbursed) * 100).toFixed(1)) : 0,
                defaultRate:
                    cat.loanCount > 0 ? Number(((cat.defaultLoans / cat.loanCount) * 100).toFixed(1)) : 0,
                prepaymentRate:
                    cat.loanCount > 0 ? Number(((cat.prepaidLoans / cat.loanCount) * 100).toFixed(1)) : 0,
                npaPercent: cat.loanCount > 0 ? Number(((cat.npaLoans / cat.loanCount) * 100).toFixed(1)) : 0,
            };
        });

        // ==== NEW TOTAL CARD ====
        const totals = {
            totalDisbursed: result.reduce((s, x) => s + x.totalDisbursed, 0),
            totalOutstanding: result.reduce((s, x) => s + x.totalOutstanding, 0),
            interestEarned: result.reduce((s, x) => s + x.interestEarned, 0),
            processingFee: result.reduce((s, x) => s + x.processingFee, 0),
        };

        const totalOutstandingRaw = totals.totalOutstanding;

        const comparative = Object.values(categories).map((cat) => {
            const collected = Math.max(cat.totalDisbursed - cat.totalOutstanding, 0);
            const revenueRaw = cat.interestEarned + cat.processingFee;

            return {
                category: cat.category,
                portfolioPercent:
                    totalOutstandingRaw > 0 ? Number(((cat.totalOutstanding / totalOutstandingRaw) * 100).toFixed(1)) : 0,
                revenue: revenueRaw,
                collectionPercent:
                    cat.totalDisbursed > 0 ? Number(((collected / cat.totalDisbursed) * 100).toFixed(1)) : 0,
                npaPercent: cat.loanCount > 0 ? Number(((cat.npaLoans / cat.loanCount) * 100).toFixed(1)) : 0,
            };
        });

        return res.status(200).json({
            success: true,
            message: "Product-wise report generated successfully",
            data: {
                totals,     // 👈 NEW CARD
                report: result,
                comparative,
            },
        });
    } catch (error) {
        console.error("Product Wise Report Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to generate product-wise report",
            error: error.message,
        });
    }
};


export const branchRegionalSummary = async (req, res) => {
    try {

        const { region } = req.query;

        const branchFilter = {
            isDeleted: false,
            ...(region && { region })
        };
        const branches = await BranchModel.find(branchFilter)
            .select("_id branchName region staffing branchManager")
            .lean();

        if (!branches.length) {
            return res.status(200).json({
                success: true,
                data: {
                    overall: {
                        totalDisbursed: 0,
                        totalCollected: 0,
                        totalPortfolio: 0,
                        totalProfit: 0
                    },
                    regions: [],
                    branchPerformance: []
                }
            });
        }

        const branchIds = branches.map(b => b._id);

        // Loan aggregation including NPA & loan count
        const loanAggregation = await LoanModel.aggregate([
            {
                $match: {
                    branchId: { $in: branchIds },
                    isDeleted: false
                }
            },
            {
                $group: {
                    _id: "$branchId",
                    totalDisbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },
                    totalCollected: { $sum: { $reduce: { input: "$schedule", initialValue: 0, in: { $add: ["$$value", { $ifNull: ["$$this.paidAmount", 0] }] } } } },
                    portfolioValue: { $sum: { $ifNull: ["$totalOutstanding", 0] } },
                    loanCount: { $sum: 1 },
                    npaAmount: {
                        $sum: {
                            $cond: [
                                { $gt: ["$dpd", 90] },
                                "$totalOutstanding",
                                0
                            ]
                        }
                    }
                }
            }
        ]);

        // ✅ Build branch performance list (shown in SS)
        const branchPerformance = branches.map(branch => {
            const stats = loanAggregation.find(l => String(l._id) === String(branch._id));

            const disbursed = stats?.totalDisbursed || 0;
            const collected = stats?.totalCollected || 0;
            const portfolio = stats?.portfolioValue || 0;
            const loanCount = stats?.loanCount || 0;
            const npaAmount = stats?.npaAmount || 0;

            const npaPercent = portfolio > 0 ? ((npaAmount / portfolio) * 100) : 0;
            const collectionEfficiency = disbursed > 0 ? ((collected / disbursed) * 100) : 0;

            const profit = collected - disbursed;

            return {
                branchId: branch._id,
                branchName: branch.branchName,
                region: branch.region,
                manager: branch.branchManager?.name || null,
                staffing: branch.staffing || 0,
                loanCount,
                disbursement: disbursed,
                collection: collected,
                portfolio,
                npaPercent,
                collectionEfficiency,
                profit
            };
        });

        // ✅ Existing region calculation logic (unchanged)
        const regionMap = {};
        branches.forEach(branch => {
            const loanStats = loanAggregation.find(l => String(l._id) === String(branch._id));

            if (!regionMap[branch.region]) {
                regionMap[branch.region] = {
                    region: branch.region,
                    branches: 0,
                    totalDisbursed: 0,
                    totalCollected: 0,
                    totalPortfolio: 0
                };
            }

            regionMap[branch.region].branches += 1;
            regionMap[branch.region].totalDisbursed += loanStats?.totalDisbursed || 0;
            regionMap[branch.region].totalCollected += loanStats?.totalCollected || 0;
            regionMap[branch.region].totalPortfolio += loanStats?.portfolioValue || 0;
        });

        const regionsArray = Object.values(regionMap);

        // ✅ Correct totalProfit calculation
        const totalProfit = branchPerformance.reduce((a, b) => a + b.profit, 0);

        // ✅ Overall totals including profit
        const overallTotals = {
            totalDisbursed: regionsArray.reduce((a, b) => a + b.totalDisbursed, 0),
            totalCollected: regionsArray.reduce((a, b) => a + b.totalCollected, 0),
            totalPortfolio: regionsArray.reduce((a, b) => a + b.totalPortfolio, 0),
            totalProfit // ✅ FIXED
        };

        return res.status(200).json({
            success: true,
            data: {
                overall: overallTotals,
                regions: regionsArray,
                branchPerformance
            }
        });

    } catch (error) {
        console.error("Regional Summary Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: error.message
        });
    }
};

export const profitabilityReport = async (req, res) => {
    try {
        const F = (n) => Number((n || 0).toFixed(2));
        const { fromDate, toDate } = req.query;

        /* ------------------------------------------------
           STEP 1: PAYMENTS (ACTUAL CASH INFLOW)
           Only SUCCESS + Non-DISBURSEMENT
        -------------------------------------------------*/
        const paymentMatch = {
            status: "SUCCESS",
            isDeleted: false,
            paymentType: { $ne: "DISBURSEMENT" }
        };

        if (fromDate || toDate) {
            paymentMatch.paymentDate = {};
            if (fromDate) paymentMatch.paymentDate.$gte = new Date(fromDate);
            if (toDate) {
                paymentMatch.paymentDate.$lte = new Date(
                    new Date(toDate).setHours(23, 59, 59, 999)
                );
            }
        }

        const paymentAgg = await PaymentModel.aggregate([
            { $match: paymentMatch },
            {
                $group: {
                    _id: "$loanId",
                    interestRecovered: { $sum: "$allocation.interest" },
                    lateChargesRecovered: { $sum: "$allocation.lateCharges" },
                    bounceChargesRecovered: { $sum: "$allocation.bounceCharges" },
                    otherChargesRecovered: { $sum: "$allocation.otherCharges" }
                }
            }
        ]);

        const paymentMap = {};
        paymentAgg.forEach(p => {
            if (p?._id)
                paymentMap[p._id.toString()] = p;
        });

        /* ------------------------------------------------
           STEP 2: LOANS (MONEY OUT + STATUS)
        -------------------------------------------------*/
        const loans = await LoanModel.find({ isDeleted: false })
            .populate("productId", "productName")
            .select(`
                disbursementAmount
                gstOnProcessingFee
                processingFee
                totalOutstanding
                settlementAmount
                status
                productId
            `)
            .lean();

        /* ------------------------------------------------
           GLOBAL TOTALS
        -------------------------------------------------*/
        let totalRevenue = 0;
        let interestIncome = 0;
        let penaltyCharges = 0;
        let processingFees = 0;
        let totalLosses = 0;
        let totalOutstanding = 0;
        let moneyOut = 0;

        const productWise = {};

        /* ------------------------------------------------
           STEP 3: CALCULATIONS (LOAN-WISE)
        -------------------------------------------------*/
        loans.forEach(loan => {
            const loanId = loan._id.toString();
            const payment = paymentMap[loanId];
            if (!payment) return;

            const interest = payment.interestRecovered || 0;
            const penalties =
                (payment.lateChargesRecovered || 0) +
                (payment.bounceChargesRecovered || 0) +
                (payment.otherChargesRecovered || 0);

            const processingFee = loan.processingFee || 0;

            /* -------- REVENUE -------- */
            const revenue =
                interest +
                penalties +
                processingFee;

            /* -------- COST (MONEY OUT) -------- */
            const loanCost =
                (loan.disbursementAmount || 0) +
                (loan.gstOnProcessingFee || 0);

            /* -------- LOSSES -------- */
            let loss = 0;
            if (loan.status === "WRITTEN_OFF") {
                loss = loan.totalOutstanding || 0;
            }
            if (loan.status === "SETTLED") {
                loss =
                    (loan.totalOutstanding || 0) -
                    (loan.settlementAmount || 0);
            }

            /* -------- GLOBAL TOTALS -------- */
            moneyOut += loanCost;
            totalRevenue += revenue;
            interestIncome += interest;
            penaltyCharges += penalties;
            processingFees += processingFee;
            totalLosses += loss;
            totalOutstanding += loan.totalOutstanding || 0;

            /* -------- PRODUCT WISE -------- */
            const product = loan.productId;
            if (product?._id) {
                const pid = product._id.toString();

                if (!productWise[pid]) {
                    productWise[pid] = {
                        productId: product._id,
                        productName: product.productName,
                        interestIncome: 0,
                        processingFees: 0,
                        penaltyCharges: 0,
                        totalRevenue: 0,
                        cost: 0
                    };
                }

                productWise[pid].interestIncome += interest;
                productWise[pid].processingFees += processingFee;
                productWise[pid].penaltyCharges += penalties;
                productWise[pid].totalRevenue += revenue;
                productWise[pid].cost += loanCost;
            }
        });

        /* ------------------------------------------------
           STEP 4: FINAL METRICS
        -------------------------------------------------*/
        const netProfit = totalRevenue - totalLosses;

        const roi =
            moneyOut > 0
                ? (netProfit / moneyOut) * 100
                : 0;

        const totalExpenses = 0; // TODO: integrate expense module

        const costIncome =
            totalRevenue > 0
                ? (totalExpenses / totalRevenue) * 100
                : 0;

        const nim =
            totalOutstanding > 0
                ? (interestIncome / totalOutstanding) * 100
                : 0;

        /* ------------------------------------------------
           PRODUCT SUMMARY
        -------------------------------------------------*/
        const productWiseSummary = Object.values(productWise).map(p => {
            const profit = p.totalRevenue - p.cost;
            const margin =
                p.totalRevenue > 0
                    ? (profit / p.totalRevenue) * 100
                    : 0;

            return {
                productId: p.productId,
                productName: p.productName,
                interestIncome: F(p.interestIncome),
                processingFees: F(p.processingFees),
                penaltyCharges: F(p.penaltyCharges),
                totalRevenue: F(p.totalRevenue),
                cost: F(p.cost),
                profit: F(profit),
                margin: F(margin)
            };
        });

        /* ------------------------------------------------
           RESPONSE
        -------------------------------------------------*/
        return res.status(200).json({
            success: true,
            message: "Profitability report fetched successfully.",
            data: {
                topCards: {
                    netProfit: F(netProfit),
                    roi: F(roi),
                    nim: F(nim),
                    roe: null,
                    costIncome: F(costIncome)
                },
                expenseBreakdown: {
                    interestExpense: 0,
                    staffSalaries: 0,
                    operatingExpenses: 0,
                    provisionExpenses: 0,
                    marketing: 0,
                    technology: 0,
                    otherExpenses: 0,
                    totalExpenses: 0
                    // TODO: integrate expense module
                },
                revenueBreakdown: {
                    interestIncome: F(interestIncome),
                    processingFees: F(processingFees),
                    penaltyCharges: F(penaltyCharges),
                    otherIncome: 0,
                    totalRevenue: F(totalRevenue)
                },
                productWiseSummary
            }
        });

    } catch (error) {
        console.error("Profitability Report Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal Server Error",
            error: error.message
        });
    }
};

export const cashflowDashboard = async (req, res) => {
    try {
        const monthNames = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];
        const currentYear = new Date().getFullYear();

        // Prepare monthwise object
        const monthlyData = Object.fromEntries(
            monthNames.map(m => [m, { inflows: 0, outflows: 0, netCashFlow: 0 }])
        );

        // -------------------------
        // GET ACTUAL PAYMENTS (not from schedule)
        // -------------------------
        const payments = await PaymentModel.find({
            status: 'SUCCESS',
            isDeleted: { $ne: true }
        }).lean();

        let emiCollections = 0;
        let principalCollected = 0;
        let interestCollected = 0;
        let penaltyCharges = 0;
        let prepayments = 0;
        let processingFees = 0;
        let otherIncome = 0;
        let loanDisbursements = 0;

        // Process actual payments
        for (const payment of payments) {
            const amount = payment.amount || 0;
            const paymentType = (payment.paymentType || payment.type || '').toUpperCase();
            const paymentDate = payment.paymentDate || payment.createdAt;
            const paidDate = paymentDate ? new Date(paymentDate) : null;

            if (paymentType === 'DISBURSEMENT') {
                // Outflow - money going out
                loanDisbursements += amount;
                if (paidDate && paidDate.getFullYear() === currentYear) {
                    const m = monthNames[paidDate.getMonth()];
                    monthlyData[m].outflows += amount;
                }
            } else {
                // Inflow - money coming in (EMI, FORECLOSURE, SETTLEMENT, REPAYMENT, etc.)
                emiCollections += amount;

                // Breakdown from allocation if available
                if (payment.allocation) {
                    principalCollected += payment.allocation.principal || 0;
                    interestCollected += payment.allocation.interest || 0;
                    penaltyCharges += payment.allocation.lateCharges || 0;
                }

                // Count prepayments (FORECLOSURE, SETTLEMENT)
                if (['FORECLOSURE', 'SETTLEMENT', 'PREPAYMENT'].includes(paymentType)) {
                    prepayments += amount;
                }

                if (paidDate && paidDate.getFullYear() === currentYear) {
                    const m = monthNames[paidDate.getMonth()];
                    monthlyData[m].inflows += amount;
                }
            }
        }

        // -------------------------
        // TOTALS
        // -------------------------
        const totalInflows = emiCollections;
        const totalOutflows = loanDisbursements;
        const netCashFlow = totalInflows - totalOutflows;

        const F = (n) => Number(n.toFixed(2));

        // -------------------------
        // MONTHWISE NET CASH FLOW
        // -------------------------
        for (const m of monthNames) {
            monthlyData[m].netCashFlow = monthlyData[m].inflows - monthlyData[m].outflows;
        }

        // -------------------------
        // FINAL RESPONSE
        // -------------------------
        return res.status(200).json({
            success: true,
            message: "Cashflow dashboard data fetched successfully",
            data: {
                topCards: {
                    totalInflows: F(totalInflows),
                    totalOutflows: F(totalOutflows),
                    netCashFlow: F(netCashFlow)
                },

                inflowSources: {
                    emiCollections: F(emiCollections),
                    processingFees: F(processingFees),
                    penaltyCharges: F(penaltyCharges),
                    prepayments: F(prepayments),
                    otherIncome: F(otherIncome)
                },

                outflowUses: {
                    loanDisbursements: F(loanDisbursements)
                },

                monthlySummary: monthNames.map(m => ({
                    month: m,
                    inflows: F(monthlyData[m].inflows),
                    outflows: F(monthlyData[m].outflows),
                    netCashFlow: F(monthlyData[m].netCashFlow)
                }))
            }
        });

    } catch (error) {
        console.error("❌ Error in cashflowDashboard:", error);

        return res.status(500).json({
            success: false,
            message: "Server error generating cashflow dashboard",
            error: error.message
        });
    }
};


export const vintageDashboard = async (req, res) => {
    try {
        const now = new Date();
        const currentYear = now.getFullYear();
        let { year } = req.query;

        let matchStage = {
            isDeleted: false,
            disbursementDate: { $ne: null }
        };

        // ✅ Default = current year
        if (!year) {
            year = currentYear;
        }

        // ✅ If not "all", apply year filter
        if (year !== "all") {
            const start = new Date(`${year}-01-01T00:00:00.000Z`);
            const end = new Date(`${year}-12-31T23:59:59.999Z`);

            matchStage.disbursementDate = {
                $gte: start,
                $lte: end
            };
        }

        const aggregation = await LoanModel.aggregate([
            { $match: matchStage },

            {
                $addFields: {
                    vintageDate: {
                        $dateFromParts: {
                            year: { $year: "$disbursementDate" },
                            month: { $month: "$disbursementDate" },
                            day: 1
                        }
                    }
                }
            },

            {
                $group: {
                    _id: "$vintageDate",

                    disbursed: { $sum: { $ifNull: ["$disbursementAmount", 0] } },

                    current: {
                        $sum: {
                            $cond: [{ $eq: ["$dpd", 0] }, "$totalOutstanding", 0]
                        }
                    },

                    dpd_1_30: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gt: ["$dpd", 0] }, { $lte: ["$dpd", 30] }] },
                                "$totalOutstanding",
                                0
                            ]
                        }
                    },

                    dpd_31_60: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$dpd", 31] }, { $lte: ["$dpd", 60] }] },
                                "$totalOutstanding",
                                0
                            ]
                        }
                    },

                    dpd_61_90: {
                        $sum: {
                            $cond: [
                                { $and: [{ $gte: ["$dpd", 61] }, { $lte: ["$dpd", 90] }] },
                                "$totalOutstanding",
                                0
                            ]
                        }
                    },

                    dpd_90_plus: {
                        $sum: {
                            $cond: [{ $gt: ["$dpd", 90] }, "$totalOutstanding", 0]
                        }
                    },

                    npaOutstanding: {
                        $sum: {
                            $cond: [{ $gt: ["$dpd", 90] }, "$totalOutstanding", 0]
                        }
                    }
                }
            },

            { $sort: { _id: -1 } }
        ]);

        if (!aggregation.length) {
            return res.json({
                success: true,
                message: "No loan data found",
                data: {
                    vintageTable: [],
                    npaEvolution: [],
                    collectionEfficiency: [],
                    summary: {}
                }
            });
        }

        let totalDisbursedAll = 0;
        let totalOutstandingAll = 0;
        let totalNPAAll = 0;

        const vintageTable = aggregation.map(item => {
            const vintageDate = new Date(item._id);

            const mob =
                (now.getFullYear() - vintageDate.getFullYear()) * 12 +
                (now.getMonth() - vintageDate.getMonth()) + 1;

            const disbursed = item.disbursed || 0;

            const totalOutstanding =
                (item.current || 0) +
                (item.dpd_1_30 || 0) +
                (item.dpd_31_60 || 0) +
                (item.dpd_61_90 || 0) +
                (item.dpd_90_plus || 0);

            const npaOutstanding = item.npaOutstanding || 0;

            const npaPercent =
                disbursed > 0
                    ? Number(((npaOutstanding / disbursed) * 100).toFixed(2))
                    : 0;

            totalDisbursedAll += disbursed;
            totalOutstandingAll += totalOutstanding;
            totalNPAAll += npaOutstanding;

            return {
                vintage: vintageDate.toLocaleString("en-US", {
                    month: "short",
                    year: "numeric"
                }),
                mob,
                disbursed: Number(disbursed.toFixed(2)),
                current: Number((item.current || 0).toFixed(2)),
                dpd_1_30: Number((item.dpd_1_30 || 0).toFixed(2)),
                dpd_31_60: Number((item.dpd_31_60 || 0).toFixed(2)),
                dpd_61_90: Number((item.dpd_61_90 || 0).toFixed(2)),
                dpd_90_plus: Number((item.dpd_90_plus || 0).toFixed(2)),
                npaPercent
            };
        });

        const npaEvolution = vintageTable.map(v => ({
            vintage: v.vintage,
            mob: v.mob,
            npaPercent: v.npaPercent
        }));

        const collectionEfficiency = vintageTable.map(v => {
            const totalOutstanding =
                v.current +
                v.dpd_1_30 +
                v.dpd_31_60 +
                v.dpd_61_90 +
                v.dpd_90_plus;

            const totalRecovered = Math.max(0, v.disbursed - totalOutstanding);

            const ce =
                v.disbursed > 0
                    ? Number(((totalRecovered / v.disbursed) * 100).toFixed(2))
                    : 0;

            return {
                vintage: v.vintage,
                collectionEfficiency: ce
            };
        });

        const summary = {
            totalDisbursed: Number(totalDisbursedAll.toFixed(2)),
            totalOutstanding: Number(totalOutstandingAll.toFixed(2)),
            totalRecovered: Number(
                Math.max(0, totalDisbursedAll - totalOutstandingAll).toFixed(2)
            ),
            totalNPAOutstanding: Number(totalNPAAll.toFixed(2)),
            overallNpaPercent:
                totalDisbursedAll > 0
                    ? Number(
                        ((totalNPAAll / totalDisbursedAll) * 100).toFixed(2)
                    )
                    : 0,
            overallCollectionEfficiency:
                totalDisbursedAll > 0
                    ? Number(
                        (
                            ((totalDisbursedAll - totalOutstandingAll) /
                                totalDisbursedAll) *
                            100
                        ).toFixed(2)
                    )
                    : 0
        };

        return res.json({
            success: true,
            message: "Vintage dashboard data fetched successfully",
            data: {
                year: year === "all" ? "All Time" : Number(year),
                summary,
                vintageTable,
                npaEvolution,
                collectionEfficiency
            }
        });

    } catch (error) {
        console.error("Error in vintageDashboard:", error);
        return res.status(500).json({
            success: false,
            message: "Server error",
            error: error.message
        });
    }
};

export const complianceSummary = async (req, res) => {
    try {
        const total = await ComplianceModel.countDocuments({ isDeleted: false });
        const compliant = await ComplianceModel.countDocuments({ status: "COMPLIANT", isDeleted: false });
        const partial = await ComplianceModel.countDocuments({ status: "PARTIAL", isDeleted: false });
        const nonCompliant = await ComplianceModel.countDocuments({ status: "NON_COMPLIANT", isDeleted: false });
        const overdue = await ComplianceModel.countDocuments({
            nextReviewDate: { $lt: new Date() },
            isDeleted: false
        });


        res.json({
            success: true,
            summary: {
                total,
                compliant,
                partial,
                nonCompliant,
                overdue,
            },
            message: "Compliance summary fetched successfully"
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};


export const complianceReport = async (req, res) => {
    try {
        // ---------------- QUERY PARAMS ----------------
        const {
            category,
            status,
            priority,
            dueBefore,
            page = 1,
            limit = 10
        } = req.query;

        // ---------------- MATCH STAGE (DEFAULT = ALL) ----------------
        const matchStage = {};

        if (category) matchStage.category = category;
        if (status) matchStage.status = status;
        if (priority) matchStage.priority = priority;

        if (dueBefore) {
            matchStage.nextReviewDate = { $lte: new Date(dueBefore) };
        }

        // ---------------- AGGREGATION PIPELINE ----------------
        const pipeline = [
            { $match: matchStage },

            // Only fields required for TABLE UI
            {
                $project: {
                    _id: 0,
                    category: 1,
                    requirement: "$title",
                    status: 1,
                    dueDate: "$nextReviewDate",
                    priority: 1
                }
            },

            { $sort: { nextReviewDate: 1 } },
            { $skip: (page - 1) * limit },
            { $limit: Number(limit) }
        ];

        const data = await ComplianceModel.aggregate(pipeline);

        res.json({
            success: true,
            count: data.length,
            data,
            message: "Compliance table data fetched successfully"
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
};


export const agentPerformance = async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        /* ================================
           1. Date Filter
        ================================= */
        let dateFilter = {};
        if (startDate && endDate) {
            dateFilter.createdAt = {
                $gte: new Date(startDate),
                $lte: new Date(endDate),
            };
        }

        /* ================================
           2. Get Agents
        ================================= */
        const agents = await CollectionActivityModel.aggregate([
            {
                $match: {
                    agentId: { $ne: null },
                    ...dateFilter,
                },
            },
            {
                $group: {
                    _id: "$agentId",
                    agentName: { $first: "$agentName" },
                    agentMobile: { $first: "$agentMobile" },
                },
            },
        ]);

        if (!agents.length) {
            return res.json({
                success: true,
                summary: {
                    totalAgents: 0,
                    collectionAchievement: 0,
                    collectionTargetMet: 0,
                    avgEfficiency: 0,
                    totalCommission: 0,
                    period: "All Time",
                    topPerformer: null,
                },
            });
        }

        const agentIds = agents.map((a) => a._id);

        /* ================================
           3. Case Stats
        ================================= */
        const caseAgg = await CollectionCaseModel.aggregate([
            {
                $match: {
                    assignedPartner: { $in: agentIds },
                    ...dateFilter,
                },
            },
            {
                $group: {
                    _id: "$assignedPartner",
                    assignedCases: { $sum: 1 },
                    completedCases: {
                        $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
                    },
                    collected: { $sum: "$visit.amountCollected" },
                    commission: { $sum: "$partnerCommission.amount" },
                },
            },
        ]);

        /* ================================
           4. Queue Stats
        ================================= */
        const queueAgg = await CollectionQueue.aggregate([
            {
                $match: {
                    assignedTo: { $in: agentIds },
                    ...dateFilter,
                },
            },
            {
                $group: {
                    _id: "$assignedTo",
                    totalDue: { $sum: "$dueAmount" },
                    queueCollected: { $sum: "$collectedAmount" },
                },
            },
        ]);

        /* ================================
           5. Maps
        ================================= */
        const caseMap = new Map(caseAgg.map((c) => [String(c._id), c]));
        const queueMap = new Map(queueAgg.map((q) => [String(q._id), q]));

        /* ================================
           6. Calculate Summary
        ================================= */
        let totalDueAll = 0;
        let totalCollectedAll = 0;
        let totalCommission = 0;
        let totalEfficiency = 0;
        let collectionTargetMet = 0;

        let topPerformer = null;
        let bestAchievement = -1;

        agents.forEach((agent) => {
            const id = String(agent._id);
            const caseData = caseMap.get(id) || {};
            const queueData = queueMap.get(id) || {};

            const totalDue = queueData.totalDue || 0;
            const totalCollected =
                (caseData.collected || 0) + (queueData.queueCollected || 0);

            const achievement = totalDue
                ? Math.round((totalCollected / totalDue) * 100)
                : 0;

            const efficiency = caseData.assignedCases
                ? Math.round(
                    (caseData.completedCases / caseData.assignedCases) * 100
                )
                : 0;

            totalDueAll += totalDue;
            totalCollectedAll += totalCollected;
            totalCommission += caseData.commission || 0;
            totalEfficiency += efficiency;

            if (achievement >= 100) collectionTargetMet++;

            if (achievement > bestAchievement) {
                bestAchievement = achievement;
                topPerformer = {
                    agentId: agent._id,
                    agentName: agent.agentName,
                    agentMobile: agent.agentMobile,
                    achievement,
                    efficiency,
                    totalCollected,
                    totalDue,
                    commission: caseData.commission || 0,
                };
            }
        });

        const totalAgents = agents.length;

        const collectionAchievement = totalDueAll
            ? ((totalCollectedAll / totalDueAll) * 100).toFixed(1)
            : 0;

        const avgEfficiency = totalAgents
            ? (totalEfficiency / totalAgents).toFixed(1)
            : 0;

        const period =
            startDate && endDate ? `${startDate} to ${endDate}` : "All Time";

        /* ================================
           7. Response (Summary Only)
        ================================= */
        res.json({
            success: true,
            message: "Agent performance summary loaded",

            summary: {
                totalAgents,
                collectionAchievement: Number(collectionAchievement),
                collectionTargetMet,
                avgEfficiency: Number(avgEfficiency),
                totalCommission,
                period,
                topPerformer,
            },
        });
    } catch (err) {
        console.error("Performance Error:", err);

        res.status(500).json({
            success: false,
            message: "Failed to load agent performance",
            error: err.message,
        });
    }
};


/**
 * Monthly Due Analysis API
 * Provides detailed analysis of dues for a specific month
 *
 * Query params:
 * - month (1-12)
 * - year (2024, 2025, etc.)
 * - groupBy ("day" | "week" | "status" | "dpdBucket")
 */

export const getDueAnalysis = async (req, res) => {
    try {
        const { month, year, groupBy = "day" } = req.query;

        // Validate required params
        const monthNum = parseInt(month);
        const yearNum = parseInt(year);

        if (!monthNum || monthNum < 1 || monthNum > 12) {
            return res.status(400).json({
                success: false,
                message: "Valid month (1-12) is required"
            });
        }

        if (!yearNum || yearNum < 2020 || yearNum > 2050) {
            return res.status(400).json({
                success: false,
                message: "Valid year is required"
            });
        }

        // Build date range for the month
        const startDate = new Date(yearNum, monthNum - 1, 1);
        const endDate = new Date(yearNum, monthNum, 0, 23, 59, 59, 999);

        // Get previous month for comparison
        const prevStartDate = new Date(yearNum, monthNum - 2, 1);
        const prevEndDate = new Date(yearNum, monthNum - 1, 0, 23, 59, 59, 999);

        const monthNames = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];

        // Day-wise aggregation pipeline
        const dayWisePipeline = [
            {
                $match: {
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
                    isDeleted: { $ne: true }
                }
            },
            { $unwind: "$schedule" },
            {
                $match: {
                    "schedule.dueDate": { $gte: startDate, $lte: endDate }
                }
            },
            {
                $group: {
                    _id: { $dayOfMonth: "$schedule.dueDate" },
                    date: { $first: "$schedule.dueDate" },
                    dueAmount: { $sum: "$schedule.emiAmount" },
                    principalDue: { $sum: "$schedule.principal" },
                    interestDue: { $sum: "$schedule.interest" },
                    lateChargesDue: { $sum: "$schedule.lateCharges" },
                    totalDue: { $sum: "$schedule.totalDue" },
                    loansCount: { $addToSet: "$_id" },
                    collected: {
                        $sum: {
                            $cond: [
                                { $eq: ["$schedule.status", "PAID"] },
                                { $min: ["$schedule.paidAmount", "$schedule.emiAmount"] },
                                0
                            ]
                        }
                    },
                    partiallyPaid: {
                        $sum: {
                            $cond: [
                                { $eq: ["$schedule.status", "PARTIALLY_PAID"] },
                                { $min: ["$schedule.paidAmount", "$schedule.emiAmount"] },
                                0
                            ]
                        }
                    },
                    pendingCount: {
                        $sum: {
                            $cond: [
                                { $in: ["$schedule.status", ["PENDING", "OVERDUE"]] },
                                1,
                                0
                            ]
                        }
                    },
                    paidCount: {
                        $sum: {
                            $cond: [{ $eq: ["$schedule.status", "PAID"] }, 1, 0]
                        }
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    day: "$_id",
                    date: 1,
                    dueAmount: 1,
                    principalDue: 1,
                    interestDue: 1,
                    lateChargesDue: 1,
                    totalDue: 1,
                    loansCount: { $size: "$loansCount" },
                    collected: 1,
                    partiallyPaid: 1,
                    pendingCount: 1,
                    paidCount: 1,
                    collectionRate: {
                        $multiply: [
                            { $divide: [{ $add: ["$collected", "$partiallyPaid"] }, { $max: ["$dueAmount", 1] }] },
                            100
                        ]
                    }
                }
            },
            { $sort: { day: 1 } }
        ];

        // Summary aggregation
        const summaryPipeline = [
            {
                $match: {
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
                    isDeleted: { $ne: true }
                }
            },
            { $unwind: "$schedule" },
            {
                $match: {
                    "schedule.dueDate": { $gte: startDate, $lte: endDate }
                }
            },
            {
                $group: {
                    _id: null,
                    totalDueAmount: { $sum: "$schedule.emiAmount" },
                    totalPrincipalDue: { $sum: "$schedule.principal" },
                    totalInterestDue: { $sum: "$schedule.interest" },
                    totalLateChargesDue: { $sum: "$schedule.lateCharges" },
                    totalCollected: {
                        $sum: {
                            $cond: [
                                { $in: ["$schedule.status", ["PAID", "PARTIALLY_PAID"]] },
                                "$schedule.paidAmount",
                                0
                            ]
                        }
                    },
                    loans: { $addToSet: "$_id" },
                    customers: { $addToSet: "$customerId" },
                    totalDPD: { $sum: "$dpd" },
                    overdueEMIs: {
                        $sum: {
                            $cond: [{ $eq: ["$schedule.status", "OVERDUE"] }, 1, 0]
                        }
                    },
                    paidEMIs: {
                        $sum: {
                            $cond: [{ $eq: ["$schedule.status", "PAID"] }, 1, 0]
                        }
                    },
                    pendingEMIs: {
                        $sum: {
                            $cond: [{ $eq: ["$schedule.status", "PENDING"] }, 1, 0]
                        }
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    totalDueAmount: 1,
                    totalPrincipalDue: 1,
                    totalInterestDue: 1,
                    totalLateChargesDue: 1,
                    totalCollected: 1,
                    loansCount: { $size: "$loans" },
                    customersCount: { $size: "$customers" },
                    avgDPD: { $divide: ["$totalDPD", { $max: [{ $size: "$loans" }, 1] }] },
                    overdueEMIs: 1,
                    paidEMIs: 1,
                    pendingEMIs: 1
                }
            }
        ];

        // DPD bucket aggregation
        const dpdBucketPipeline = [
            {
                $match: {
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
                    isDeleted: { $ne: true }
                }
            },
            { $unwind: "$schedule" },
            {
                $match: {
                    "schedule.dueDate": { $gte: startDate, $lte: endDate }
                }
            },
            {
                $group: {
                    _id: "$dpdBucket",
                    amount: { $sum: "$schedule.emiAmount" },
                    count: { $addToSet: "$_id" },
                    collected: {
                        $sum: {
                            $cond: [
                                { $in: ["$schedule.status", ["PAID", "PARTIALLY_PAID"]] },
                                "$schedule.paidAmount",
                                0
                            ]
                        }
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    bucket: { $ifNull: ["$_id", "0"] },
                    amount: 1,
                    count: { $size: "$count" },
                    collected: 1
                }
            },
            { $sort: { bucket: 1 } }
        ];

        // Previous month summary for comparison
        const prevMonthPipeline = [
            {
                $match: {
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] },
                    isDeleted: { $ne: true }
                }
            },
            { $unwind: "$schedule" },
            {
                $match: {
                    "schedule.dueDate": { $gte: prevStartDate, $lte: prevEndDate }
                }
            },
            {
                $group: {
                    _id: null,
                    totalDue: { $sum: "$schedule.emiAmount" },
                    collected: {
                        $sum: {
                            $cond: [
                                { $in: ["$schedule.status", ["PAID", "PARTIALLY_PAID"]] },
                                "$schedule.paidAmount",
                                0
                            ]
                        }
                    }
                }
            }
        ];

        // ACTUAL collections from Payment model (the real source of truth)
        const actualCollectionsPipeline = [
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    paymentDate: { $gte: startDate, $lte: endDate }
                }
            },
            {
                $group: {
                    _id: null,
                    totalActualCollected: { $sum: "$amount" },
                    paymentCount: { $sum: 1 },
                    uniqueLoans: { $addToSet: "$loanId" },
                    uniqueCustomers: { $addToSet: "$customerId" }
                }
            },
            {
                $project: {
                    _id: 0,
                    totalActualCollected: 1,
                    paymentCount: 1,
                    loansWithPayments: { $size: "$uniqueLoans" },
                    customersWithPayments: { $size: "$uniqueCustomers" }
                }
            }
        ];

        // Day-wise actual collections from Payment model
        const dayWiseActualCollectionsPipeline = [
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    paymentDate: { $gte: startDate, $lte: endDate }
                }
            },
            {
                $group: {
                    _id: { $dayOfMonth: "$paymentDate" },
                    actualCollected: { $sum: "$amount" },
                    paymentCount: { $sum: 1 }
                }
            },
            {
                $project: {
                    _id: 0,
                    day: "$_id",
                    actualCollected: 1,
                    paymentCount: 1
                }
            },
            { $sort: { day: 1 } }
        ];

        // Previous month actual collections
        const prevMonthActualCollectionsPipeline = [
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    paymentDate: { $gte: prevStartDate, $lte: prevEndDate }
                }
            },
            {
                $group: {
                    _id: null,
                    totalActualCollected: { $sum: "$amount" },
                    paymentCount: { $sum: 1 }
                }
            }
        ];

        // Execute all pipelines in parallel
        const [dayWiseResults, summaryResults, dpdResults, prevMonthResults, actualCollections, dayWiseActualCollections, prevMonthActualCollections] = await Promise.all([
            LoanModel.aggregate(dayWisePipeline),
            LoanModel.aggregate(summaryPipeline),
            LoanModel.aggregate(dpdBucketPipeline),
            LoanModel.aggregate(prevMonthPipeline),
            PaymentModel.aggregate(actualCollectionsPipeline),
            PaymentModel.aggregate(dayWiseActualCollectionsPipeline),
            PaymentModel.aggregate(prevMonthActualCollectionsPipeline)
        ]);

        // Get actual collection totals
        const actualCollectionSummary = actualCollections[0] || {
            totalActualCollected: 0,
            paymentCount: 0,
            loansWithPayments: 0,
            customersWithPayments: 0
        };

        const prevMonthActual = prevMonthActualCollections[0] || { totalActualCollected: 0, paymentCount: 0 };

        // Create a map of day-wise actual collections
        const dayWiseActualMap = {};
        dayWiseActualCollections.forEach(d => {
            dayWiseActualMap[d.day] = d.actualCollected;
        });

        const summary = summaryResults[0] || {
            totalDueAmount: 0,
            totalPrincipalDue: 0,
            totalInterestDue: 0,
            totalLateChargesDue: 0,
            totalCollected: 0,
            loansCount: 0,
            customersCount: 0,
            avgDPD: 0,
            overdueEMIs: 0,
            paidEMIs: 0,
            pendingEMIs: 0
        };

        // Merge actual collections with day-wise due data
        const enrichedDayWiseResults = dayWiseResults.map(day => ({
            ...day,
            actualCollected: dayWiseActualMap[day.day] || 0,
            actualCollectionRate: day.dueAmount > 0
                ? Math.round(((dayWiseActualMap[day.day] || 0) / day.dueAmount) * 1000) / 10
                : 0
        }));

        // Format DPD buckets
        const dpdBuckets = {
            "0": { amount: 0, count: 0, collected: 0 },
            "1-30": { amount: 0, count: 0, collected: 0 },
            "31-60": { amount: 0, count: 0, collected: 0 },
            "61-90": { amount: 0, count: 0, collected: 0 },
            "90+": { amount: 0, count: 0, collected: 0 }
        };

        dpdResults.forEach(bucket => {
            if (dpdBuckets[bucket.bucket]) {
                dpdBuckets[bucket.bucket] = {
                    amount: bucket.amount,
                    count: bucket.count,
                    collected: bucket.collected
                };
            }
        });

        // Calculate comparison with ACTUAL collections
        const prevMonth = prevMonthResults[0] || { totalDue: 0, collected: 0 };
        const comparison = {
            previousMonth: {
                totalDue: Math.round(prevMonth.totalDue * 100) / 100,
                scheduledCollected: Math.round(prevMonth.collected * 100) / 100,
                actualCollected: Math.round(prevMonthActual.totalActualCollected * 100) / 100
            },
            percentChange: {
                dueAmount: prevMonth.totalDue > 0
                    ? Math.round(((summary.totalDueAmount - prevMonth.totalDue) / prevMonth.totalDue) * 1000) / 10
                    : 0,
                collection: prevMonthActual.totalActualCollected > 0
                    ? Math.round(((actualCollectionSummary.totalActualCollected - prevMonthActual.totalActualCollected) / prevMonthActual.totalActualCollected) * 1000) / 10
                    : 0
            }
        };

        // Collection efficiency - use schedule.paidAmount (collected against these specific dues)
        // NOT total payments in the month (which includes old dues, advance payments, etc.)
        // Cap at dueAmount to prevent >100% from data anomalies
        const collectedAgainstDues = Math.min(summary.totalCollected || 0, summary.totalDueAmount || 0);
        const collectionEfficiency = summary.totalDueAmount > 0
            ? Math.min(Math.round((collectedAgainstDues / summary.totalDueAmount) * 1000) / 10, 100)
            : 0;



        // Shortfall = Due - Collected against those dues
        const shortfall = Math.round((summary.totalDueAmount - collectedAgainstDues) * 100) / 100;

        // Round avgDPD properly
        const roundedAvgDPD = Math.round(summary.avgDPD || 0);

        // TODAY'S VIEW - Actionable breakdown for daily collections
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayEnd = new Date(today);
        todayEnd.setHours(23, 59, 59, 999);
        const todayDay = today.getDate();

        // Calculate overdue, today, and upcoming from day-wise data
        let overdueAmount = 0;
        let overdueCollected = 0;
        let overdueCount = 0;
        let todayDueAmount = 0;
        let todayCollected = 0;
        let todayCount = 0;
        let upcomingAmount = 0;
        let upcomingCount = 0;

        // Only calculate if we're viewing current month
        const isCurrentMonth = monthNum === (today.getMonth() + 1) && yearNum === today.getFullYear();

        if (isCurrentMonth) {
            enrichedDayWiseResults.forEach(day => {
                const collected = (day.collected || 0) + (day.partiallyPaid || 0);
                if (day.day < todayDay) {
                    // Past days = overdue (if not fully collected)
                    overdueAmount += day.dueAmount || 0;
                    overdueCollected += collected;
                    overdueCount += day.loansCount || 0;
                } else if (day.day === todayDay) {
                    // Today
                    todayDueAmount += day.dueAmount || 0;
                    todayCollected += collected;
                    todayCount += day.loansCount || 0;
                } else {
                    // Future days = upcoming
                    upcomingAmount += day.dueAmount || 0;
                    upcomingCount += day.loansCount || 0;
                }
            });
        }

        const todayView = isCurrentMonth ? {
            isCurrentMonth: true,
            today: {
                date: today.toISOString().split('T')[0],
                day: todayDay,
                dueAmount: Math.round(todayDueAmount * 100) / 100,
                collected: Math.round(todayCollected * 100) / 100,
                pending: Math.round((todayDueAmount - todayCollected) * 100) / 100,
                loansCount: todayCount
            },
            overdue: {
                dueAmount: Math.round(overdueAmount * 100) / 100,
                collected: Math.round(overdueCollected * 100) / 100,
                pending: Math.round((overdueAmount - overdueCollected) * 100) / 100,
                loansCount: overdueCount
            },
            upcoming: {
                dueAmount: Math.round(upcomingAmount * 100) / 100,
                loansCount: upcomingCount
            }
        } : {
            isCurrentMonth: false,
            message: "Today's view only available for current month"
        };

        return res.status(200).json({
            success: true,
            message: "Due analysis fetched successfully",
            data: {
                period: {
                    month: monthNum,
                    year: yearNum,
                    monthName: monthNames[monthNum - 1],
                    startDate: startDate.toISOString(),
                    endDate: endDate.toISOString()
                },
                // KEY METRICS - Answer to "Did I collect what was due this month?"
                keyMetrics: {
                    totalDue: Math.round(summary.totalDueAmount * 100) / 100,
                    collectedAgainstDues: Math.round(collectedAgainstDues * 100) / 100,
                    shortfall: shortfall > 0 ? shortfall : 0,
                    excessCollection: shortfall < 0 ? Math.abs(shortfall) : 0,
                    collectionEfficiency: collectionEfficiency,
                    // Cash flow metrics (all payments received this month, regardless of due date)
                    totalCashReceived: Math.round(actualCollectionSummary.totalActualCollected * 100) / 100,
                    paymentCount: actualCollectionSummary.paymentCount,
                    loansWithPayments: actualCollectionSummary.loansWithPayments,
                    customersWithPayments: actualCollectionSummary.customersWithPayments
                },
                summary: {
                    ...summary,
                    avgDPD: roundedAvgDPD,
                    collectedAgainstDues: collectedAgainstDues,
                    totalCashReceived: actualCollectionSummary.totalActualCollected,
                    collectionEfficiency: collectionEfficiency,
                    outstanding: shortfall > 0 ? shortfall : 0
                },
                byDay: enrichedDayWiseResults.map(day => {
                    // Cap collection at dueAmount to prevent >100% from data anomalies
                    const collectedCapped = Math.min(day.collected + day.partiallyPaid, day.dueAmount);
                    return {
                        ...day,
                        collectedAgainstDue: collectedCapped,
                        collectionRate: day.dueAmount > 0
                            ? Math.min(Math.round((collectedCapped / day.dueAmount) * 1000) / 10, 100)
                            : 0
                    };
                }),
                byDPDBucket: dpdBuckets,
                comparison,
                todayView
            }
        });

    } catch (error) {
        console.error("getDueAnalysis error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch due analysis",
            error: error.message
        });
    }
};

export const getDueAnalysisNew = async (req, res) => {
    try {
        const { month, year } = req.query;

        // ✅ Fix #5: parseInt me radix 10 add kiya
        const monthNum = parseInt(month, 10);
        const yearNum = parseInt(year, 10);

        if (!monthNum || monthNum < 1 || monthNum > 12 || !yearNum) {
            return res.status(400).json({
                success: false,
                message: "Valid month and year required"
            });
        }

        const startDate = new Date(yearNum, monthNum - 1, 1);
        const endDate = new Date(yearNum, monthNum, 0, 23, 59, 59, 999);

        const today = new Date();
        const todayStart = new Date(
            today.getFullYear(),
            today.getMonth(),
            today.getDate()
        );

        const monthNames = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];

        /* ==============================
           1️⃣ LOAN SUMMARY + LOANS FETCH (Single DB Call)
           ✅ Fix #1: Duplicate DB call hataya — sirf ek find query
           ✅ Fix #2: Projection me gstOnProcessingFee, processingFee add kiya
        ============================== */

        const monthLoans = await LoanModel.find(
            {
                isDeleted: { $ne: true },
                createdAt: { $gte: startDate, $lte: endDate }
            },
            {
                _id: 1,
                nextDueDate: 1,
                principalAmount: 1,
                totalInterest: 1,
                lateCharges: 1,
                lateChargeInterest: 1,
                gstOnProcessingFee: 1,
                processingFee: 1,
                applicationId: 1
            }
        ).lean();

        console.log("Month Loans Count:", monthLoans.length);

        // JS me aggregate — ek aur DB call bachaya
        let principal = 0,
            interest = 0,
            gst = 0,
            processingFee = 0,
            lateCharge = 0,
            lateChargeInterest = 0;

        monthLoans.forEach(l => {
            principal += l.principalAmount || 0;
            interest += l.totalInterest || 0;
            gst += l.gstOnProcessingFee || 0;
            processingFee += l.processingFee || 0;
            lateCharge += l.lateCharges || 0;
            lateChargeInterest += l.lateChargeInterest || 0;
        });

        const loanData = {
            loanCount: monthLoans.length,
            principal,
            interest,
            gst,
            processingFee,
            lateCharge,
            lateChargeInterest
        };

        const totalDisbursement =
            loanData.principal -
            loanData.gst -
            loanData.processingFee;

        const totalRepayment =
            loanData.principal +
            loanData.interest +
            loanData.lateCharge +
            loanData.lateChargeInterest;

        /* ==============================
           2️⃣ ALL PAYMENTS of these loans
        ============================== */

        const monthLoanIds = monthLoans.map(l => l._id);
        const monthApplicationIds = monthLoans.map(l => l.applicationId);

        const allPayments = await PaymentModel.find({
            paymentType: {
                $in: [
                    "DISBURSEMENT",
                    "EMI",
                    "PART_PAYMENT",
                    "FORECLOSURE",
                    "LATE_CHARGES",
                    "BOUNCE_CHARGES",
                    "SETTLEMENT"
                ]
            },
            $or: [
                {
                    loanId: { $in: monthLoanIds }
                },
                {
                    applicationId: { $in: monthApplicationIds }
                }
            ]
        }).lean();

        const paidLoanIds = new Set();
        const paidAmountMap = {};

        allPayments.forEach(p => {
            if (p.paymentType !== "DISBURSEMENT") {
                if (!p.loanId) return;
                const lid = p.loanId.toString();
                paidLoanIds.add(lid);
                paidAmountMap[lid] = (paidAmountMap[lid] || 0) + (p.amount || 0);
            }
        });

        /* ==============================
           3️⃣ PAYMENT SUMMARY
        ============================== */

        let receivedPayments = { count: 0, amount: 0 };
        let paymentOut = { count: 0, amount: 0 };

        allPayments.forEach(p => {
            if (p.paymentType === "DISBURSEMENT") {
                paymentOut.count += 1;
                paymentOut.amount += p.amount || 0;
            } else {
                receivedPayments.count += 1;
                receivedPayments.amount += p.amount || 0;
            }
        });

        /* ==============================
           4️⃣ DAILY CASH FLOW
        ============================== */

        const dailyCashFlow = {};

        // Helper function to create dateKey
        const getDateKey = (date) => {
            const d = new Date(date);
            return String(d.getDate()).padStart(2, "0") + "-" +
                String(d.getMonth() + 1).padStart(2, "0") + "-" +
                d.getFullYear();
        };

        // Helper function to initialize dailyCashFlow entry
        const initDateEntry = (dateKey) => {
            if (!dailyCashFlow[dateKey]) {
                dailyCashFlow[dateKey] = {
                    inflowCount: 0,
                    inflowAmount: 0,
                    outflowCount: 0,
                    outflowAmount: 0,
                    expectedCount: 0,
                    expectedAmount: 0
                };
            }
        };

        // STEP 1: INFLOW/OUTFLOW - Payment jo ho chuka hai (paymentDate se)
        // ✅ Fix #4: Sirf selected month ki dates dikhao
        allPayments.forEach(payment => {
            const effectiveDate = payment.paymentDate
                ? new Date(payment.paymentDate)
                : new Date(payment.createdAt);

            // Sirf selected month ki dates filter karo
            if (effectiveDate < startDate || effectiveDate > endDate) return;

            const dateKey = getDateKey(effectiveDate);
            initDateEntry(dateKey);

            if (payment.paymentType === "DISBURSEMENT") {
                dailyCashFlow[dateKey].outflowCount += 1;
                dailyCashFlow[dateKey].outflowAmount += payment.amount || 0;
            } else {
                dailyCashFlow[dateKey].inflowCount += 1;
                dailyCashFlow[dateKey].inflowAmount += payment.amount || 0;
            }
        });

        // STEP 2: EXPECTED - UNPAID loans ka nextDueDate
        // ✅ Fix #6: Past unpaid loans bhi expected me dikhao (overdue + upcoming dono)
        monthLoans.forEach(loan => {
            const loanId = loan._id.toString();

            // Skip if already PAID
            if (paidLoanIds.has(loanId)) return;

            // Skip if no nextDueDate
            if (!loan.nextDueDate) return;

            const dueDate = new Date(loan.nextDueDate);

            // Sirf selected month ki dates filter karo
            if (dueDate < startDate || dueDate > endDate) return;

            const receivable =
                (loan.principalAmount || 0) +
                (loan.totalInterest || 0) +
                (loan.lateCharges || 0) +
                (loan.lateChargeInterest || 0);

            const dateKey = getDateKey(dueDate);
            initDateEntry(dateKey);

            dailyCashFlow[dateKey].expectedCount += 1;
            dailyCashFlow[dateKey].expectedAmount += receivable;
        });

        // Sort dailyCashFlow by date
        const sortedDailyCashFlow = {};
        Object.keys(dailyCashFlow)
            .sort((a, b) => {
                const [dayA, monthA, yearA] = a.split("-").map(Number);
                const [dayB, monthB, yearB] = b.split("-").map(Number);
                return new Date(yearA, monthA - 1, dayA) - new Date(yearB, monthB - 1, dayB);
            })
            .forEach(key => {
                sortedDailyCashFlow[key] = dailyCashFlow[key];
            });

        /* ==============================
           5️⃣ EMI PERFORMANCE
        ============================== */

        let receivedCount = 0,
            receivedAmount = 0,
            expectedCount = 0,
            expectedAmount = 0,
            notReceivedCount = 0,
            notReceivedAmount = 0,
            upcomingCount = 0,
            upcomingAmount = 0;

        for (const loan of monthLoans) {
            if (!loan.nextDueDate) continue;

            const loanId = loan._id.toString();
            const isPaid = paidLoanIds.has(loanId);

            const nextDueDate = new Date(loan.nextDueDate);
            const nextDueNorm = new Date(
                nextDueDate.getFullYear(),
                nextDueDate.getMonth(),
                nextDueDate.getDate()
            );

            const netReceivable =
                (loan.principalAmount || 0) +
                (loan.totalInterest || 0) +
                (loan.lateCharges || 0) +
                (loan.lateChargeInterest || 0);

            // ✅ Fix #3: RECEIVED - Actual payment amount use karo
            if (isPaid) {
                receivedCount++;
                receivedAmount += paidAmountMap[loanId] || 0;
            }

            // EXPECTED - Past due dates (should have been received by now)
            if (nextDueNorm < todayStart) {
                expectedCount++;
                expectedAmount += netReceivable;

                // NOT RECEIVED - Past due but not paid
                if (!isPaid) {
                    notReceivedCount++;
                    notReceivedAmount += netReceivable;
                }
            }

            // UPCOMING - Future due dates and not yet paid
            if (nextDueNorm >= todayStart && !isPaid) {
                upcomingCount++;
                upcomingAmount += netReceivable;
            }
        }

        /* ==============================
           ✅ FINAL RESPONSE
        ============================== */

        return res.status(200).json({
            success: true,
            message: "Monthly financial dashboard fetched successfully",
            data: {
                period: {
                    month: monthNum,
                    year: yearNum,
                    monthName: monthNames[monthNum - 1],
                    startDate: startDate.toISOString().split("T")[0],
                    endDate: endDate.toISOString().split("T")[0]
                },
                portfolioSummary: {
                    totalLoans: loanData.loanCount,
                    principal: loanData.principal,
                    interest: loanData.interest,
                    gst: loanData.gst,
                    processingFee: loanData.processingFee,
                    lateCharge: loanData.lateCharge,
                    lateChargeInterest: loanData.lateChargeInterest,
                    netDisbursement: totalDisbursement,
                    totalReceivable: totalRepayment
                },
                cashFlow: {
                    inflow: receivedPayments,
                    outflow: paymentOut,
                    netCashFlow: receivedPayments.amount - paymentOut.amount
                },
                dailyCashFlow: sortedDailyCashFlow,
                emiPerformance: {
                    received: { count: receivedCount, amount: receivedAmount },
                    expected: { count: expectedCount, amount: expectedAmount },
                    notReceived: { count: notReceivedCount, amount: notReceivedAmount },
                    upcoming: { count: upcomingCount, amount: upcomingAmount }
                }
            }
        });

    } catch (error) {
        console.error("getDueAnalysis error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch analysis",
            error: error.message
        });
    }
};

/**
 * getDueAnalysisNew2 - Fixed version of getDueAnalysisNew
 *
 * Fixes applied:
 * 1. Payment query filtered by selected month + SUCCESS status + isDeleted check
 * 2. Removed broad $or (applicationId) — uses only loanId
 * 3. Uses emiAmount (per-EMI) instead of full loan receivable for expected/upcoming
 * 4. Handles partial payments separately
 * 5. cashFlow summary now matches dailyCashFlow (both month-filtered)
 * 6. dailyCashFlow returned as sorted array instead of object
 * 7. Removed console.log
 */
export const getDueAnalysisNew2 = async (req, res) => {
    try {
        const { month, year } = req.query;

        const monthNum = parseInt(month, 10);
        const yearNum = parseInt(year, 10);

        if (!monthNum || monthNum < 1 || monthNum > 12 || !yearNum) {
            return res.status(400).json({
                success: false,
                message: "Valid month and year required"
            });
        }

        const startDate = new Date(yearNum, monthNum - 1, 1);
        const endDate = new Date(yearNum, monthNum, 0, 23, 59, 59, 999);

        const today = new Date();
        const todayStart = new Date(
            today.getFullYear(),
            today.getMonth(),
            today.getDate()
        );

        const monthNames = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];

        /* ==============================
           1️⃣ LOAN SUMMARY + LOANS FETCH
        ============================== */

        const monthLoans = await LoanModel.find(
            {
                isDeleted: { $ne: true },
                createdAt: { $gte: startDate, $lte: endDate }
            },
            {
                _id: 1,
                nextDueDate: 1,
                principalAmount: 1,
                totalInterest: 1,
                lateCharges: 1,
                lateChargeInterest: 1,
                gstOnProcessingFee: 1,
                processingFee: 1,
                emiAmount: 1,
                numberOfEMIs: 1,
                status: 1,
                totalOutstanding: 1
            }
        ).lean();

        let principal = 0,
            interest = 0,
            gst = 0,
            processingFee = 0,
            lateCharge = 0,
            lateChargeInterest = 0;

        monthLoans.forEach(l => {
            principal += l.principalAmount || 0;
            interest += l.totalInterest || 0;
            gst += l.gstOnProcessingFee || 0;
            processingFee += l.processingFee || 0;
            lateCharge += l.lateCharges || 0;
            lateChargeInterest += l.lateChargeInterest || 0;
        });

        const loanData = {
            loanCount: monthLoans.length,
            principal,
            interest,
            gst,
            processingFee,
            lateCharge,
            lateChargeInterest
        };

        const totalDisbursement =
            loanData.principal -
            loanData.gst -
            loanData.processingFee;

        const totalRepayment =
            loanData.principal +
            loanData.interest +
            loanData.lateCharge +
            loanData.lateChargeInterest;

        /* ==============================
           2️⃣ PAYMENTS - Fix: only loanId, add SUCCESS + isDeleted filters
        ============================== */

        const monthLoanIds = monthLoans.map(l => l._id);

        const allPayments = await PaymentModel.find({
            loanId: { $in: monthLoanIds },
            isDeleted: { $ne: true },
            status: "SUCCESS",
            paymentType: {
                $in: [
                    "DISBURSEMENT",
                    "EMI",
                    "PART_PAYMENT",
                    "FORECLOSURE",
                    "LATE_CHARGES",
                    "BOUNCE_CHARGES",
                    "SETTLEMENT"
                ]
            }
        }).lean();

        // Separate: month-filtered payments vs all-time payments
        const monthPayments = allPayments.filter(p => {
            const pDate = p.paymentDate
                ? new Date(p.paymentDate)
                : new Date(p.createdAt);
            return pDate >= startDate && pDate <= endDate;
        });

        // All-time paid tracking (for EMI performance - loan fully/partially paid)
        const allTimePaidMap = {};
        const allTimePaidLoanIds = new Set();

        allPayments.forEach(p => {
            if (p.paymentType === "DISBURSEMENT" || !p.loanId) return;
            const lid = p.loanId.toString();
            allTimePaidLoanIds.add(lid);
            allTimePaidMap[lid] = (allTimePaidMap[lid] || 0) + (p.amount || 0);
        });

        /* ==============================
           3️⃣ PAYMENT SUMMARY - Fix: only selected month's payments
        ============================== */

        let receivedPayments = { count: 0, amount: 0 };
        let paymentOut = { count: 0, amount: 0 };

        monthPayments.forEach(p => {
            if (p.paymentType === "DISBURSEMENT") {
                paymentOut.count += 1;
                paymentOut.amount += p.amount || 0;
            } else {
                receivedPayments.count += 1;
                receivedPayments.amount += p.amount || 0;
            }
        });

        /* ==============================
           4️⃣ DAILY CASH FLOW - Fix: returned as sorted array
        ============================== */

        const dailyCashFlowMap = {};

        const getDateKey = (date) => {
            const d = new Date(date);
            return String(d.getDate()).padStart(2, "0") + "-" +
                String(d.getMonth() + 1).padStart(2, "0") + "-" +
                d.getFullYear();
        };

        const initDateEntry = (dateKey) => {
            if (!dailyCashFlowMap[dateKey]) {
                dailyCashFlowMap[dateKey] = {
                    date: dateKey,
                    inflowCount: 0,
                    inflowAmount: 0,
                    outflowCount: 0,
                    outflowAmount: 0,
                    expectedCount: 0,
                    expectedAmount: 0
                };
            }
        };

        // INFLOW/OUTFLOW — already month-filtered
        monthPayments.forEach(payment => {
            const effectiveDate = payment.paymentDate
                ? new Date(payment.paymentDate)
                : new Date(payment.createdAt);

            const dateKey = getDateKey(effectiveDate);
            initDateEntry(dateKey);

            if (payment.paymentType === "DISBURSEMENT") {
                dailyCashFlowMap[dateKey].outflowCount += 1;
                dailyCashFlowMap[dateKey].outflowAmount += payment.amount || 0;
            } else {
                dailyCashFlowMap[dateKey].inflowCount += 1;
                dailyCashFlowMap[dateKey].inflowAmount += payment.amount || 0;
            }
        });

        // EXPECTED — unpaid loans with nextDueDate in selected month
        // Fix: use emiAmount instead of full loan receivable
        monthLoans.forEach(loan => {
            const loanId = loan._id.toString();
            if (allTimePaidLoanIds.has(loanId)) return;
            if (!loan.nextDueDate) return;

            const dueDate = new Date(loan.nextDueDate);
            if (dueDate < startDate || dueDate > endDate) return;

            const expectedEmi =
                (loan.emiAmount || 0) +
                (loan.lateCharges || 0) +
                (loan.lateChargeInterest || 0);

            const dateKey = getDateKey(dueDate);
            initDateEntry(dateKey);

            dailyCashFlowMap[dateKey].expectedCount += 1;
            dailyCashFlowMap[dateKey].expectedAmount += expectedEmi;
        });

        // Convert to sorted array
        const dailyCashFlow = Object.values(dailyCashFlowMap).sort((a, b) => {
            const [dayA, monthA, yearA] = a.date.split("-").map(Number);
            const [dayB, monthB, yearB] = b.date.split("-").map(Number);
            return new Date(yearA, monthA - 1, dayA) - new Date(yearB, monthB - 1, dayB);
        });

        /* ==============================
           5️⃣ EMI PERFORMANCE - Fix: emiAmount + partial payment handling
        ============================== */

        let receivedCount = 0,
            receivedAmount = 0,
            expectedCount = 0,
            expectedAmount = 0,
            notReceivedCount = 0,
            notReceivedAmount = 0,
            partialCount = 0,
            partialAmount = 0,
            upcomingCount = 0,
            upcomingAmount = 0;

        for (const loan of monthLoans) {
            if (!loan.nextDueDate) continue;

            const loanId = loan._id.toString();
            const paidAmount = allTimePaidMap[loanId] || 0;
            const isPaid = allTimePaidLoanIds.has(loanId);

            const nextDueDate = new Date(loan.nextDueDate);
            const nextDueNorm = new Date(
                nextDueDate.getFullYear(),
                nextDueDate.getMonth(),
                nextDueDate.getDate()
            );

            // Fix: use emiAmount for per-EMI expected instead of total loan receivable
            const expectedEmi =
                (loan.emiAmount || 0) +
                (loan.lateCharges || 0) +
                (loan.lateChargeInterest || 0);

            // RECEIVED — fully paid (paidAmount >= expectedEmi)
            if (isPaid && paidAmount >= expectedEmi) {
                receivedCount++;
                receivedAmount += paidAmount;
            }

            // PARTIAL — paid but less than expected
            if (isPaid && paidAmount < expectedEmi) {
                partialCount++;
                partialAmount += paidAmount;
            }

            // EXPECTED — past due dates (should have been received by now)
            if (nextDueNorm < todayStart) {
                expectedCount++;
                expectedAmount += expectedEmi;

                // NOT RECEIVED — past due and not paid at all
                if (!isPaid) {
                    notReceivedCount++;
                    notReceivedAmount += expectedEmi;
                }
            }

            // UPCOMING — future due dates and not fully paid
            if (nextDueNorm >= todayStart && (!isPaid || paidAmount < expectedEmi)) {
                upcomingCount++;
                upcomingAmount += expectedEmi - paidAmount;
            }
        }

        /* ==============================
           ✅ FINAL RESPONSE
        ============================== */

        return res.status(200).json({
            success: true,
            message: "Monthly financial dashboard fetched successfully",
            data: {
                period: {
                    month: monthNum,
                    year: yearNum,
                    monthName: monthNames[monthNum - 1],
                    startDate: startDate.toISOString().split("T")[0],
                    endDate: endDate.toISOString().split("T")[0]
                },
                portfolioSummary: {
                    totalLoans: loanData.loanCount,
                    principal: loanData.principal,
                    interest: loanData.interest,
                    gst: loanData.gst,
                    processingFee: loanData.processingFee,
                    lateCharge: loanData.lateCharge,
                    lateChargeInterest: loanData.lateChargeInterest,
                    netDisbursement: totalDisbursement,
                    totalReceivable: totalRepayment
                },
                cashFlow: {
                    inflow: receivedPayments,
                    outflow: paymentOut,
                    netCashFlow: receivedPayments.amount - paymentOut.amount
                },
                dailyCashFlow,
                emiPerformance: {
                    received: { count: receivedCount, amount: receivedAmount },
                    expected: { count: expectedCount, amount: expectedAmount },
                    notReceived: { count: notReceivedCount, amount: notReceivedAmount },
                    partial: { count: partialCount, amount: partialAmount },
                    upcoming: { count: upcomingCount, amount: upcomingAmount }
                }
            }
        });

    } catch (error) {
        console.error("getDueAnalysisNew2 error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch analysis",
            error: error.message
        });
    }
};

/**
 * Roll Rate Analysis API
 * Tracks loan status migrations between periods (e.g., Active -> Overdue -> NPA)
 */
export const getRollRateAnalysis = async (req, res) => {
    try {
        const { startDate, endDate, period = "monthly" } = req.query;

        const start = startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 6));
        const end = endDate ? new Date(endDate) : new Date();

        // Get loans with status history (using audit logs or status changes)
        const rollRateData = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    disbursementDate: { $lte: end }
                }
            },
            {
                $group: {
                    _id: {
                        currentStatus: "$status",
                        dpdBucket: "$dpdBucket"
                    },
                    count: { $sum: 1 },
                    totalOutstanding: { $sum: "$totalOutstanding" },
                    avgDPD: { $avg: "$dpd" }
                }
            },
            {
                $project: {
                    _id: 0,
                    currentStatus: "$_id.currentStatus",
                    dpdBucket: "$_id.dpdBucket",
                    count: 1,
                    totalOutstanding: 1,
                    avgDPD: 1
                }
            },
            { $sort: { currentStatus: 1, dpdBucket: 1 } }
        ]);

        // DPD movement analysis
        const dpdMovement = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA"] }
                }
            },
            {
                $group: {
                    _id: "$dpdBucket",
                    loans: { $sum: 1 },
                    totalOutstanding: { $sum: "$totalOutstanding" },
                    avgDPD: { $avg: "$dpd" }
                }
            },
            {
                $project: {
                    _id: 0,
                    bucket: { $ifNull: ["$_id", "0"] },
                    loans: 1,
                    totalOutstanding: 1,
                    avgDPD: 1,
                    percentageOfPortfolio: 1
                }
            },
            { $sort: { bucket: 1 } }
        ]);

        // Calculate total for percentage
        const totalLoans = dpdMovement.reduce((sum, b) => sum + b.loans, 0);
        const totalOutstanding = dpdMovement.reduce((sum, b) => sum + b.totalOutstanding, 0);

        const dpdMovementWithPercentage = dpdMovement.map(bucket => ({
            ...bucket,
            loanPercentage: totalLoans > 0 ? Math.round((bucket.loans / totalLoans) * 1000) / 10 : 0,
            outstandingPercentage: totalOutstanding > 0 ? Math.round((bucket.totalOutstanding / totalOutstanding) * 1000) / 10 : 0
        }));

        return res.status(200).json({
            success: true,
            message: "Roll rate analysis fetched successfully",
            data: {
                period: { startDate: start, endDate: end },
                statusDistribution: rollRateData,
                dpdMovement: dpdMovementWithPercentage,
                summary: {
                    totalLoans,
                    totalOutstanding: Math.round(totalOutstanding * 100) / 100
                }
            }
        });

    } catch (error) {
        console.error("getRollRateAnalysis error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch roll rate analysis",
            error: error.message
        });
    }
};


/**
 * Portfolio at Risk (PAR) Metrics API
 * Calculates PAR30, PAR60, PAR90 and other risk metrics
 */
export const getPARMetrics = async (req, res) => {
    try {
        const { asOfDate } = req.query;
        const referenceDate = asOfDate ? new Date(asOfDate) : new Date();

        // Get total portfolio
        const totalPortfolio = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA"] }
                }
            },
            {
                $group: {
                    _id: null,
                    totalOutstanding: { $sum: "$totalOutstanding" },
                    totalLoans: { $sum: 1 },
                    totalPrincipalOutstanding: { $sum: "$principalOutstanding" }
                }
            }
        ]);

        const portfolio = totalPortfolio[0] || { totalOutstanding: 0, totalLoans: 0, totalPrincipalOutstanding: 0 };

        // PAR calculations by DPD threshold
        const parMetrics = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA"] },
                    dpd: { $gt: 0 }
                }
            },
            {
                $facet: {
                    par1: [
                        { $match: { dpd: { $gte: 1 } } },
                        { $group: { _id: null, amount: { $sum: "$totalOutstanding" }, count: { $sum: 1 } } }
                    ],
                    par30: [
                        { $match: { dpd: { $gte: 30 } } },
                        { $group: { _id: null, amount: { $sum: "$totalOutstanding" }, count: { $sum: 1 } } }
                    ],
                    par60: [
                        { $match: { dpd: { $gte: 60 } } },
                        { $group: { _id: null, amount: { $sum: "$totalOutstanding" }, count: { $sum: 1 } } }
                    ],
                    par90: [
                        { $match: { dpd: { $gte: 90 } } },
                        { $group: { _id: null, amount: { $sum: "$totalOutstanding" }, count: { $sum: 1 } } }
                    ],
                    npa: [
                        { $match: { status: "NPA" } },
                        { $group: { _id: null, amount: { $sum: "$totalOutstanding" }, count: { $sum: 1 } } }
                    ]
                }
            }
        ]);

        const metrics = parMetrics[0] || {};
        const totalOutstanding = portfolio.totalOutstanding || 1;

        const calculatePAR = (data) => {
            const result = data[0] || { amount: 0, count: 0 };
            return {
                amount: Math.round(result.amount * 100) / 100,
                count: result.count,
                percentage: Math.round((result.amount / totalOutstanding) * 1000) / 10
            };
        };

        return res.status(200).json({
            success: true,
            message: "PAR metrics fetched successfully",
            data: {
                asOfDate: referenceDate,
                portfolio: {
                    totalOutstanding: Math.round(portfolio.totalOutstanding * 100) / 100,
                    totalLoans: portfolio.totalLoans,
                    totalPrincipalOutstanding: Math.round(portfolio.totalPrincipalOutstanding * 100) / 100
                },
                parMetrics: {
                    par1: calculatePAR(metrics.par1),
                    par30: calculatePAR(metrics.par30),
                    par60: calculatePAR(metrics.par60),
                    par90: calculatePAR(metrics.par90),
                    npa: calculatePAR(metrics.npa)
                },
                riskIndicators: {
                    healthyLoans: {
                        count: portfolio.totalLoans - (metrics.par1?.[0]?.count || 0),
                        percentage: Math.round(((portfolio.totalLoans - (metrics.par1?.[0]?.count || 0)) / Math.max(portfolio.totalLoans, 1)) * 1000) / 10
                    }
                }
            }
        });

    } catch (error) {
        console.error("getPARMetrics error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch PAR metrics",
            error: error.message
        });
    }
};


/**
 * Advanced Vintage Analysis API
 * Analyzes loan performance by origination month/cohort
 */
export const getAdvancedVintageAnalysis = async (req, res) => {
    try {
        const { months = 12 } = req.query;
        const monthsBack = parseInt(months);

        const startDate = new Date();
        startDate.setMonth(startDate.getMonth() - monthsBack);
        startDate.setDate(1);
        startDate.setHours(0, 0, 0, 0);

        const vintageData = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    disbursementDate: { $gte: startDate }
                }
            },
            {
                $group: {
                    _id: {
                        year: { $year: "$disbursementDate" },
                        month: { $month: "$disbursementDate" }
                    },
                    disbursedCount: { $sum: 1 },
                    disbursedAmount: { $sum: "$disbursementAmount" },
                    principalAmount: { $sum: "$principalAmount" },
                    currentOutstanding: { $sum: "$totalOutstanding" },
                    collected: { $sum: { $subtract: ["$totalRepayment", "$totalOutstanding"] } },
                    activeCount: {
                        $sum: { $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0] }
                    },
                    overdueCount: {
                        $sum: { $cond: [{ $eq: ["$status", "OVERDUE"] }, 1, 0] }
                    },
                    npaCount: {
                        $sum: { $cond: [{ $eq: ["$status", "NPA"] }, 1, 0] }
                    },
                    closedCount: {
                        $sum: { $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0] }
                    },
                    avgDPD: { $avg: "$dpd" },
                    totalDPD: { $sum: "$dpd" }
                }
            },
            {
                $project: {
                    _id: 0,
                    cohort: {
                        $concat: [
                            { $toString: "$_id.year" },
                            "-",
                            {
                                $cond: [
                                    { $lt: ["$_id.month", 10] },
                                    { $concat: ["0", { $toString: "$_id.month" }] },
                                    { $toString: "$_id.month" }
                                ]
                            }
                        ]
                    },
                    year: "$_id.year",
                    month: "$_id.month",
                    disbursedCount: 1,
                    disbursedAmount: 1,
                    principalAmount: 1,
                    currentOutstanding: 1,
                    collected: { $max: ["$collected", 0] },
                    activeCount: 1,
                    overdueCount: 1,
                    npaCount: 1,
                    closedCount: 1,
                    avgDPD: 1,
                    delinquencyRate: {
                        $multiply: [
                            { $divide: [{ $add: ["$overdueCount", "$npaCount"] }, { $max: ["$disbursedCount", 1] }] },
                            100
                        ]
                    },
                    closureRate: {
                        $multiply: [
                            { $divide: ["$closedCount", { $max: ["$disbursedCount", 1] }] },
                            100
                        ]
                    }
                }
            },
            { $sort: { year: -1, month: -1 } }
        ]);

        // Calculate summary
        const summary = {
            totalDisbursed: vintageData.reduce((sum, v) => sum + v.disbursedAmount, 0),
            totalLoans: vintageData.reduce((sum, v) => sum + v.disbursedCount, 0),
            totalOutstanding: vintageData.reduce((sum, v) => sum + v.currentOutstanding, 0),
            totalCollected: vintageData.reduce((sum, v) => sum + v.collected, 0),
            avgDelinquencyRate: vintageData.length > 0
                ? Math.round((vintageData.reduce((sum, v) => sum + v.delinquencyRate, 0) / vintageData.length) * 10) / 10
                : 0
        };

        return res.status(200).json({
            success: true,
            message: "Vintage analysis fetched successfully",
            data: {
                period: {
                    startDate,
                    endDate: new Date(),
                    monthsAnalyzed: monthsBack
                },
                vintages: vintageData,
                summary
            }
        });

    } catch (error) {
        console.error("getAdvancedVintageAnalysis error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch vintage analysis",
            error: error.message
        });
    }
};


/**
 * Collection Breakdown API
 * Detailed analysis of collection performance
 */
export const getCollectionBreakdown = async (req, res) => {
    try {
        const { startDate, endDate, groupBy = "day" } = req.query;

        const start = startDate ? new Date(startDate) : new Date(new Date().setMonth(new Date().getMonth() - 1));
        const end = endDate ? new Date(endDate) : new Date();

        // Collection by payment mode
        const byPaymentMode = await PaymentModel.aggregate([
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    $or: [
                        { paymentDate: { $gte: start, $lte: end } },
                        { createdAt: { $gte: start, $lte: end } }
                    ]
                }
            },
            {
                $group: {
                    _id: "$paymentMode",
                    totalAmount: { $sum: "$amount" },
                    count: { $sum: 1 },
                    avgAmount: { $avg: "$amount" }
                }
            },
            {
                $project: {
                    _id: 0,
                    mode: { $ifNull: ["$_id", "OTHER"] },
                    totalAmount: 1,
                    count: 1,
                    avgAmount: 1
                }
            },
            { $sort: { totalAmount: -1 } }
        ]);

        // Daily collection trend
        const dailyTrend = await PaymentModel.aggregate([
            {
                $match: {
                    status: "SUCCESS",
                    isDeleted: { $ne: true },
                    $or: [
                        { paymentDate: { $gte: start, $lte: end } },
                        { createdAt: { $gte: start, $lte: end } }
                    ]
                }
            },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: "%Y-%m-%d",
                            date: { $ifNull: ["$paymentDate", "$createdAt"] }
                        }
                    },
                    amount: { $sum: "$amount" },
                    count: { $sum: 1 }
                }
            },
            {
                $project: {
                    _id: 0,
                    date: "$_id",
                    amount: 1,
                    count: 1
                }
            },
            { $sort: { date: 1 } }
        ]);

        // Collection efficiency by DPD bucket
        const byDPDBucket = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: { $ne: true },
                    status: { $in: ["ACTIVE", "OVERDUE", "NPA", "CLOSED"] }
                }
            },
            {
                $lookup: {
                    from: "payments",
                    let: { loanId: "$_id" },
                    pipeline: [
                        {
                            $match: {
                                $expr: { $eq: ["$loanId", "$$loanId"] },
                                status: "SUCCESS",
                                $or: [
                                    { paymentDate: { $gte: start, $lte: end } },
                                    { createdAt: { $gte: start, $lte: end } }
                                ]
                            }
                        }
                    ],
                    as: "payments"
                }
            },
            {
                $group: {
                    _id: "$dpdBucket",
                    totalDue: { $sum: "$totalOutstanding" },
                    collected: { $sum: { $sum: "$payments.amount" } },
                    loansCount: { $sum: 1 }
                }
            },
            {
                $project: {
                    _id: 0,
                    bucket: { $ifNull: ["$_id", "0"] },
                    totalDue: 1,
                    collected: 1,
                    loansCount: 1,
                    efficiency: {
                        $multiply: [
                            { $divide: ["$collected", { $max: ["$totalDue", 1] }] },
                            100
                        ]
                    }
                }
            },
            { $sort: { bucket: 1 } }
        ]);

        // Summary
        const totalCollected = byPaymentMode.reduce((sum, m) => sum + m.totalAmount, 0);
        const totalTransactions = byPaymentMode.reduce((sum, m) => sum + m.count, 0);

        return res.status(200).json({
            success: true,
            message: "Collection breakdown fetched successfully",
            data: {
                period: { startDate: start, endDate: end },
                summary: {
                    totalCollected: Math.round(totalCollected * 100) / 100,
                    totalTransactions,
                    avgTransactionAmount: totalTransactions > 0 ? Math.round((totalCollected / totalTransactions) * 100) / 100 : 0
                },
                byPaymentMode,
                dailyTrend,
                byDPDBucket
            }
        });

    } catch (error) {
        console.error("getCollectionBreakdown error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch collection breakdown",
            error: error.message
        });
    }
};

//disbursement report
export const getDisbursementSummary = async (req, res) => {
    try {
        const result = await LoanModel.aggregate([
            {
                $match: {
                    isDeleted: false, // exclude soft deleted loans
                    status: { $ne: "PENDING" } // (only disbursed loans)
                }
            },
            {
                $group: {
                    _id: null,
                    totalDisbursed: { $sum: "$principalAmount" },
                    totalNetDisbursed: { $sum: "$disbursementAmount" },
                    totalProcessingFee: { $sum: { $ifNull: ["$processingFee", 0] } },
                    totalGST: { $sum: { $ifNull: ["$gstOnProcessingFee", 0] } },
                    totalLoans: { $sum: 1 },
                    successLoans: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0]
                        }
                    }
                }
            }
        ]);

        const data = result[0] || {
            totalDisbursed: 0,
            totalNetDisbursed: 0,
            totalProcessingFee: 0,
            totalGST: 0,
            totalLoans: 0,
            successLoans: 0
        };

        const successRate =
            data.totalLoans > 0
                ? ((data.successLoans / data.totalLoans) * 100).toFixed(2)
                : 0;

        return res.json({
            success: true,
            message: "Summary details fetched successfully.",
            data: {
                totalDisbursed: data.totalDisbursed,
                netDisbursed: data.totalNetDisbursed,
                platformFee: data.totalProcessingFee,
                gstAmount: data.totalGST,
                successRate: Number(successRate),
                totalLoans: data.totalLoans,
            },
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// export const getBranchProductAnalytics = async (req, res) => {
//     try {
//         const baseMatch = {
//             isDeleted: false,
//             status: { $ne: "PENDING" },
//             // branch: { $exists: true, $ne: null },
//             productName: { $exists: true, $ne: null }

//         };


//         const branchWise = await LoanModel.aggregate([
//             { $match: baseMatch },
//             {
//                 $group: {
//                     _id: "$branch",
//                     totalDisbursed: { $sum: "$principalAmount" },
//                     totalLoans: { $sum: 1 },
//                 },
//             },
//             { $sort: { totalDisbursed: -1 } },
//             {
//                 $project: {
//                     _id: 0,
//                     branch: "$_id",
//                     totalDisbursed: 1,
//                     totalLoans: 1,
//                 },
//             },
//         ]);

//         console.log("Branch-wise analytics:", branchWise);

//         const productWise = await LoanModel.aggregate([
//             { $match: baseMatch },

//             {
//                 $group: {
//                     _id: "$productName",
//                     totalDisbursed: { $sum: "$principalAmount" },
//                     totalLoans: { $sum: 1 },
//                 },
//             },
//             { $sort: { totalDisbursed: -1 } },
//             {
//                 $project: {
//                     _id: 0,
//                     productName: "$_id",
//                     totalDisbursed: 1,
//                     totalLoans: 1,
//                 },
//             },
//         ]);

//         const branch =
//             branchWise.length > 0
//                 ? branchWise
//                 : [{  totalDisbursed: 0, totalLoans: 0 }];

//                 const product =
//             productWise.length > 0
//                 ? productWise
//                 : [{  totalDisbursed: 0, totalLoans: 0 }];


//         return res.status(200).json({
//             success: true,
//             message: "Branch & Product analytics fetched successfully.",
//             data: {
//                 product,
//                 branch,
//             },
//         });

//     } catch (error) {
//         return res.status(500).json({
//             success: false,
//             message: error.message,
//         });
//     }
// };



export const getBranchProductAnalytics = async (req, res) => {
    try {

        const commonMatch = {
            isDeleted: false,
            status: { $ne: "PENDING" }
        };

        //  Branch Wise
        const branchWise = await LoanModel.aggregate([
            {
                $match: {
                    ...commonMatch,
                    branch: { $exists: true, $ne: null }
                }
            },
            {
                $group: {
                    _id: "$branch",
                    totalDisbursed: { $sum: { $ifNull: ["$principalAmount", 0] } },
                    totalLoans: { $sum: 1 },
                },
            },
            { $sort: { totalDisbursed: -1 } },
            {
                $project: {
                    _id: 0,
                    branch: "$_id",
                    totalDisbursed: 1,
                    totalLoans: 1,
                },
            },
        ]);


        //  Product Wise
        const productWise = await LoanModel.aggregate([
            {
                $match: {
                    ...commonMatch,
                    productName: { $exists: true, $ne: null }
                }
            },
            {
                $group: {
                    _id: "$productName",
                    totalDisbursed: { $sum: { $ifNull: ["$principalAmount", 0] } },
                    totalLoans: { $sum: 1 },
                },
            },
            { $sort: { totalDisbursed: -1 } },
            {
                $project: {
                    _id: 0,
                    productName: "$_id",
                    totalDisbursed: 1,
                    totalLoans: 1,
                },
            },
        ]);

        const branch =
            branchWise.length > 0
                ? branchWise
                : [{ branch: "N/A", totalDisbursed: 0, totalLoans: 0 }];

        const product =
            productWise.length > 0
                ? productWise
                : [{ productName: "N/A", totalDisbursed: 0, totalLoans: 0 }];

        return res.status(200).json({
            success: true,
            message: "Branch & Product analytics fetched successfully.",
            data: {
                product,
                branch,
            },
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};


export const getDisbursementDetails = async (req, res) => {
    try {
        const { id: userId, role } = req.user;

        const {
            page = "1",
            limit = "10",
            startDate,
            endDate,
            branch,
            productName,
            status,
            search,
        } = req.query;

        const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
        const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
        const skip = (pageNumber - 1) * limitNumber;

        //  Build filter
        const filter = {
            isDeleted: false,
        };

        // Role Restriction
        if (role === "CEO" || role === "ADMIN") {
            // can see all
        } else {
            // other roles only see their branch loans
            filter.createdBy = userId;
            // OR if branch based restriction:
            // filter.branchId = req.user.branchId;
        }

        // Date Filter (IST to UTC)
        if (startDate || endDate) {
            filter.disbursedAt = {};

            if (startDate) {
                filter.disbursedAt.$gte = moment
                    .tz(startDate, "YYYY-MM-DD", "Asia/Kolkata")
                    .startOf("day")
                    .toDate();
            }

            if (endDate) {
                filter.disbursedAt.$lte = moment
                    .tz(endDate, "YYYY-MM-DD", "Asia/Kolkata")
                    .endOf("day")
                    .toDate();
            }
        }

        //  Branch Filter
        if (branch && branch !== "All Branches") {
            filter.branch = branch;
        }

        //  Product Filter
        if (productName && productName !== "All Products") {
            filter.productName = productName;
        }

        //  Status Filter
        if (status && status !== "All Status") {
            filter.status = status;
        }

        //  Search (Loan ID or Customer Name)
        if (search) {
            filter.$or = [
                { loanId: { $regex: search, $options: "i" } },
                { customerName: { $regex: search, $options: "i" } },
            ];
        }

        //  Total Count
        const totalRecords = await LoanModel.countDocuments(filter);

        //  Fetch Data
        const loans = await LoanModel.find(filter)
            .select(
                "loanNumber customerId product branch principalAmount disbursementAmount disbursementDate productName disbursementMode status"
            )
            .populate({
                path: "customerId",
                select: "fullName references"
            })
            .sort({ disbursementDate: -1 })
            .skip(skip)
            .limit(limitNumber)
            .lean();



        return res.status(200).json({
            success: true,
            message: "Disbursement details fetched successfully.",
            pagination: {
                total: totalRecords,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(totalRecords / limitNumber),
            },
            data: loans,
        });
    } catch (error) {
        console.error("❌ Error fetching disbursement details:", error);
        return res.status(500).json({
            success: false,
            message: "An error occurred while fetching disbursement details.",
            error: error.message,
        });
    }
};


export const getCashFlowDashboard = async (req, res) => {
    try {
        const { branch } = req.query;

        const matchStage = {
            status: "SUCCESS",
            isDeleted: false

        };

        if (branch) {
            matchStage.branch = branch;
        }


        const result = await PaymentModel.aggregate([
            { $match: matchStage },

            {
                $facet: {
                    // ================= INFLOWS =================
                    inflows: [
                        {
                            $match: {
                                paymentType: {
                                    $in: [
                                        "EMI",
                                        "PART_PAYMENT",
                                        "FORECLOSURE",
                                        "LATE_CHARGES",
                                        "BOUNCE_CHARGES",
                                        "SETTLEMENT",
                                    ],
                                },
                            },
                        },
                        {
                            $group: {
                                _id: "$paymentType",
                                total: { $sum: "$amount" },
                            },
                        },
                    ],

                    // ================= OUTFLOWS =================
                    outflows: [
                        {
                            $match: { paymentType: "DISBURSEMENT" },
                        },
                        {
                            $group: {
                                _id: "$paymentType",
                                total: { $sum: "$amount" },
                            },
                        },
                    ],

                    // ================= TOTAL INFLOW =================
                    totalInflow: [
                        {
                            $match: { paymentType: { $ne: "DISBURSEMENT" } },
                        },
                        {
                            $group: {
                                _id: null,
                                total: { $sum: "$amount" },
                            },
                        },
                    ],

                    // ================= TOTAL OUTFLOW =================
                    totalOutflow: [
                        {
                            $match: { paymentType: "DISBURSEMENT" },
                        },
                        {
                            $group: {
                                _id: null,
                                total: { $sum: "$amount" },
                            },
                        },
                    ],
                },
            },
        ]);

        const inflows = result[0].inflows || [];
        const totalInflow = result[0].totalInflow[0]?.total || 0;
        const totalOutflow = result[0].totalOutflow[0]?.total || 0;

        const netCashFlow = totalInflow - totalOutflow;

        const inflowMap = {
            EMI: 0,
            PART_PAYMENT: 0,
            FORECLOSURE: 0,
            LATE_CHARGES: 0,
            BOUNCE_CHARGES: 0,
            SETTLEMENT: 0,
        };

        inflows.forEach(item => {
            inflowMap[item._id] = item.total;
        });

        return res.status(200).json({
            success: true,
            message: "Successfully fetched cash flow details.",
            data: {
                summary: {
                    totalInflow,
                    totalOutflow,
                    netCashFlow,
                },
                inflowBreakdown: inflowMap,
                outflowBreakdown: {
                    DISBURSEMENT: totalOutflow,
                },
            },
        });
    } catch (error) {
        console.error("Dashboard Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch dashboard data",
        });
    }
};

export const getMonthlyCashFlow = async (req, res) => {
    try {
        const year = parseInt(req.query.year) || new Date().getFullYear();

        const startDate = new Date(`${year}-01-01`);
        const endDate = new Date(`${year}-12-31T23:59:59.999Z`);

        const result = await PaymentModel.aggregate([
            {
                $match: {
                    status: "SUCCESS",
                    paymentDate: { $gte: startDate, $lte: endDate },
                },
            },
            {
                $group: {
                    _id: { $month: "$paymentDate" },
                    inflow: {
                        $sum: {
                            $cond: [
                                { $ne: ["$paymentType", "DISBURSEMENT"] },
                                "$amount",
                                0,
                            ],
                        },
                    },
                    outflow: {
                        $sum: {
                            $cond: [
                                { $eq: ["$paymentType", "DISBURSEMENT"] },
                                "$amount",
                                0,
                            ],
                        },
                    },
                },
            },
            { $sort: { "_id": 1 } },
        ]);

        // Prepare 12 months structure
        const months = [
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        ];

        const monthlyData = months.map((month, index) => {
            const found = result.find(r => r._id === index + 1);

            const inflow = found?.inflow || 0;
            const outflow = found?.outflow || 0;
            const netCashFlow = inflow - outflow;

            return {
                month,
                inflow,
                outflow,
                netCashFlow,
                status: netCashFlow >= 0 ? "Surplus" : "Deficit",
            };
        });

        return res.status(200).json({
            success: true,
            message: "Monthly cash flow fetched successfully",
            data: monthlyData,
        });

    } catch (error) {
        console.error("Monthly Cash Flow Error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch monthly cash flow",
        });
    }
};





// export const getAllOverDueCustomer = async (req, res) => {
//     try {
//         const today = new Date();

//         // const overDueCustomers = await LoanModel.find({

//         // })
//         // .populate("customerId") // remove if not using ref
//         // .sort({ dueDate: 1 })
//         // .lean();


//      const loans = await LoanModel.find(
//     {},
//     {
//         firstDueDate: 1,
//         outstandingAmount: 1,
//         status: 1,
//         disbursementDate: 1,
//         applicationId: 1,
//         _id: 0
//     }
// )
// .populate({
//     path: "applicationId",
//     select: "status externalApiResponse.breResponse.response.user_id externalApiResponse.breResponse.response.reference_id -_id"
// })
// .lean();




//         return res.status(200).json({
//             success: true,
//             count: loans.length,
//             data: loans
//         });

//     } catch (error) {
//         console.error("Error fetching overdue customers:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch overdue customers",
//             error: error.message
//         });
//     }
// };





// export const getAllOverDueCustomer = async (req, res) => {
//     try {

//         const loans = await LoanModel.find(
//             {},
//             {
//                 firstDueDate: 1,
//                 outstandingAmount: 1,
//                 status: 1,
//                 disbursementDate: 1,
//                 applicationId: 1,
//                 _id: 0
//             }
//         )
//         .populate({
//             path: "applicationId",
//             select: "status externalApiResponse.breResponse.response.user_id externalApiResponse.breResponse.response.reference_id -_id"
//         })
//         .lean();

//         const today = new Date();

//         const formattedData = loans.map(loan => {

//             const isOverdue =
//                 loan.status === "ACTIVE" &&
//                 loan.firstDueDate &&
//                 new Date(loan.firstDueDate) < today &&
//                 loan.outstandingAmount > 0;

//             const paymentReceived =
//                 loan.status === "CLOSED" ? true : false;

//             return {
//                 firstDueDate: loan.firstDueDate,
//                 outstandingAmount: loan.outstandingAmount,
//                 disbursementDate: loan.disbursementDate,

//                 loanStatus: loan.status,
//                 isOverdue,

//                 paymentReceived,   // ✅ Added variable

//                 applicationStatus: loan.applicationId?.status || null,
//                 userId: loan.applicationId?.externalApiResponse?.breResponse?.response?.user_id || null,
//                 referenceId: loan.applicationId?.externalApiResponse?.breResponse?.response?.reference_id || null
//             };
//         });

//         return res.status(200).json({
//             success: true,
//             count: formattedData.length,
//             data: formattedData
//         });

//     } catch (error) {
//         console.error("Error fetching loans:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to fetch loans",
//             error: error.message
//         });
//     }
// };







export const getAllOverDueCustomer = async (req, res) => {
    try {

        const loans = await LoanModel.find(
            {},
            {
                disbursementAmount: 1,              // ✅ Added
                firstDueDate: 1,
                outstandingAmount: 1,
                status: 1,
                disbursementDate: 1,
                applicationId: 1,
                _id: 0
            }
        )
            .populate({
                path: "applicationId",
                select: "externalApiResponse.breResponse.response.user_id externalApiResponse.breResponse.response.reference_id -_id"
            })
            .lean();

        const today = new Date();

        const formattedData = loans.map(loan => {


            let paymentRec = false
            if (loan.status == "CLOSED") {
                paymentRec = true
            }

            return {
                loanAmount: loan.disbursementAmount,   // ✅ Added
                outstandingAmount: loan.outstandingAmount,
                DueDate: loan.firstDueDate,
                disbursementDate: loan.disbursementDate,


                paymentReceived: paymentRec,

                userId: loan.applicationId?.externalApiResponse?.breResponse?.response?.user_id || null,
                referenceId: loan.applicationId?.externalApiResponse?.breResponse?.response?.reference_id || null
            };
        });

        return res.status(200).json({
            success: true,
            count: formattedData.length,
            data: formattedData
        });

    } catch (error) {
        console.error("Error fetching loans:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch loans",
            error: error.message
        });
    }
};
















































