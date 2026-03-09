import { ApplicationModel } from "../model/applicationModel.js";
import { LoanModel } from "../model/loanModel.js";
import { PaymentModel } from "../model/paymentModel.js";

// ============================================
// HELPERS
// ============================================

const SCORE_BUCKETS = [
    { label: "300-549", min: 300, max: 549 },
    { label: "550-649", min: 550, max: 649 },
    { label: "650-749", min: 650, max: 749 },
    { label: "750-900", min: 750, max: 900 },
];

/**
 * Parse date range from query params
 * Supports: startDate, endDate, range (last_7_days, last_30_days, last_quarter, last_year)
 */
const parseDateRange = (query) => {
    const { startDate, endDate, range } = query;

    if (startDate && endDate) {
        return {
            from: new Date(startDate),
            to: new Date(endDate),
        };
    }

    const now = new Date();
    let from;

    switch (range) {
        case "last_7_days":
            from = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
            break;
        case "last_30_days":
            from = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            break;
        case "last_quarter":
            from = new Date(new Date().setMonth(now.getMonth() - 3));
            break;
        case "last_year":
            from = new Date(new Date().setFullYear(now.getFullYear() - 1));
            break;
        default:
            from = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    }

    return { from, to: new Date() };
};

/**
 * Build the base match filter for applications with bureau checks
 */
const buildBaseMatch = (dateRange) => {
    return {
        "verificationChecklist.creditBureauCheck.bureauPulled": true,
        "verificationChecklist.creditBureauCheck.bureauScore": { $gt: 0 },
        isDeleted: { $ne: true },
        ...(dateRange && {
            "verificationChecklist.creditBureauCheck.requestedAt": {
                $gte: dateRange.from,
                $lte: dateRange.to,
            },
        }),
    };
};

/**
 * Build the previous period date range for percentage change calculation
 */
const getPreviousPeriodRange = (dateRange) => {
    const duration = dateRange.to.getTime() - dateRange.from.getTime();
    return {
        from: new Date(dateRange.from.getTime() - duration),
        to: new Date(dateRange.from.getTime()),
    };
};

// ============================================
// 1. GET /api/reports/credit-bureau/summary
// ============================================
/**
 * Top Summary Cards:
 * - Total Hits, CIBIL Hits, Experian Hits, Equifax Hits
 * - Percentage change vs previous period
 *
 * Query Params: startDate, endDate, range
 */
export const getCreditBureauSummary = async (req, res) => {
    try {
        const dateRange = parseDateRange(req.query);
        const previousRange = getPreviousPeriodRange(dateRange);

        const baseMatch = {
            "verificationChecklist.creditBureauCheck.bureauPulled": true,
            isDeleted: { $ne: true },
        };

        const currentDateFilter = {
            "verificationChecklist.creditBureauCheck.requestedAt": {
                $gte: dateRange.from,
                $lte: dateRange.to,
            },
        };

        const previousDateFilter = {
            "verificationChecklist.creditBureauCheck.requestedAt": {
                $gte: previousRange.from,
                $lte: previousRange.to,
            },
        };

        // Run current and previous period aggregations in parallel
        const [currentStats, previousStats] = await Promise.all([
            // Current period
            ApplicationModel.aggregate([
                { $match: { ...baseMatch, ...currentDateFilter } },
                {
                    $group: {
                        _id: null,
                        totalHits: { $sum: 1 },
                        cibil: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "CredBeauro"] },
                                    1, 0
                                ],
                            },
                        },
                        experian: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "CredBeauro-Reprocess"] },
                                    1, 0
                                ],
                            },
                        },
                        // experian: {
                        //     $sum: {
                        //         $cond: [
                        //             { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "EXPERIAN"] },
                        //             1, 0
                        //         ],
                        //     },
                        // },
                        equifax: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "EQUIFAX"] },
                                    1, 0
                                ],
                            },
                        },
                    },
                },
            ]),

            // Previous period (for percentage change)
            ApplicationModel.aggregate([
                { $match: { ...baseMatch, ...previousDateFilter } },
                {
                    $group: {
                        _id: null,
                        totalHits: { $sum: 1 },
                        cibil: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "CredBeauro"] },
                                    1, 0
                                ],
                            },
                        },
                        experian: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "CredBeauro-Reprocess"] },
                                    1, 0
                                ],
                            },
                        },
                        // experian: {
                        //     $sum: {
                        //         $cond: [
                        //             { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "EXPERIAN"] },
                        //             1, 0
                        //         ],
                        //     },
                        // },
                        equifax: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$verificationChecklist.creditBureauCheck.bureauSource", "EQUIFAX"] },
                                    1, 0
                                ],
                            },
                        },
                    },
                },
            ]),
        ]);

        const current = currentStats[0] || {
            totalHits: 0, CredBeauro: 0, CredBeauroReprocess: 0, equifax: 0
        };
        const previous = previousStats[0] || {
            totalHits: 0, CredBeauro: 0, CredBeauroReprocess: 0, equifax: 0
        };

        // Calculate percentage change
        const calcChange = (curr, prev) => {
            if (prev === 0) return curr > 0 ? 100 : 0;
            return parseFloat((((curr - prev) / prev) * 100).toFixed(2));
        };

        return res.status(200).json({
            success: true,
            message: "Credit bureau summary fetched successfully.",
            data: {
                totalHits: current.totalHits,
                bureauWiseHits: {
                    CredBeauro: current.cibil,
                    CredBeauroReprocess: current.experian,
                    equifax: current.equifax,
                },
                percentageChange: {
                    totalHits: calcChange(current.totalHits, previous.totalHits),
                    CredBeauro: calcChange(current.cibil, previous.cibil),
                    CredBeauroReprocess: calcChange(current.experian, previous.experian),
                    equifax: calcChange(current.equifax, previous.equifax),
                },
                period: {
                    from: dateRange.from,
                    to: dateRange.to,
                },
            },
        });
    } catch (error) {
        console.error("Error fetching credit bureau summary:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch credit bureau summary.",
            error: error.message,
        });
    }
};

// ============================================
// 2. GET /api/reports/credit-bureau/score-distribution
// ============================================
/**
 * Score Distribution Chart:
 * Buckets: 300-549, 550-649, 650-749, 750-900
 * Returns: scoreRange, totalLoans, percentage
 *
 * Query Params: startDate, endDate, range
 */
export const getScoreDistribution = async (req, res) => {
    try {
        const dateRange = parseDateRange(req.query);
        const baseMatch = buildBaseMatch(dateRange);

        const result = await ApplicationModel.aggregate([
            { $match: baseMatch },

            // 🔗 Join with Loan
            {
                $lookup: {
                    from: "loans",
                    localField: "loanId",
                    foreignField: "_id",
                    as: "loan",
                },
            },
            { $unwind: { path: "$loan", preserveNullAndEmptyArrays: false } },

            // 🚫 Exclude deleted loans
            {
                $match: {
                    "loan.isDeleted": { $ne: true },
                },
            },

            // 📊 Group Distribution
            {
                $group: {
                    _id: null,
                    total: { $sum: 1 },

                    range_300_549: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 300] },
                                        { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 549] },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },

                    range_550_649: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 550] },
                                        { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 649] },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },

                    range_650_749: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] },
                                        { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 749] },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },

                    range_750_900: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] },
                                        { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 900] },
                                    ],
                                },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
        ]);

        const stats = result[0] || {
            total: 0,
            range_300_549: 0,
            range_550_649: 0,
            range_650_749: 0,
            range_750_900: 0,
        };

        const total = stats.total || 1; // avoid division by zero

        const distribution = [
            {
                scoreRange: "300-549",
                totalLoans: stats.range_300_549,
                percentage: parseFloat(((stats.range_300_549 / total) * 100).toFixed(2)),
            },
            {
                scoreRange: "550-649",
                totalLoans: stats.range_550_649,
                percentage: parseFloat(((stats.range_550_649 / total) * 100).toFixed(2)),
            },
            {
                scoreRange: "650-749",
                totalLoans: stats.range_650_749,
                percentage: parseFloat(((stats.range_650_749 / total) * 100).toFixed(2)),
            },
            {
                scoreRange: "750-900",
                totalLoans: stats.range_750_900,
                percentage: parseFloat(((stats.range_750_900 / total) * 100).toFixed(2)),
            },
        ];

        return res.status(200).json({
            success: true,
            message: "Score distribution fetched successfully.",
            data: {
                totalLoans: stats.total,
                distribution,
                period: {
                    from: dateRange.from,
                    to: dateRange.to,
                },
            },
        });
    } catch (error) {
        console.error("❌ Error fetching score distribution:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch score distribution.",
            error: error.message,
        });
    }
};


// ============================================
// 3. GET /api/reports/credit-bureau/performance
// ============================================
/**
 * Performance by Score Range (chart/table):
 * Per bucket: loans, totalDisbursedAmount, totalCollectedAmount, collectionRate, npaPercentage
 *
 * Query Params: startDate, endDate, range
 */
export const getPerformanceByScoreRange = async (req, res) => {
    try {
        const dateRange = parseDateRange(req.query);
        const baseMatch = buildBaseMatch(dateRange);

        // Step 1: Get applications with bureau scores and their linked loans
        const result = await ApplicationModel.aggregate([
            { $match: baseMatch },
            // Join with loans
            {
                $lookup: {
                    from: "loans",
                    localField: "loanId",
                    foreignField: "_id",
                    as: "loan",
                },
            },
            { $unwind: { path: "$loan", preserveNullAndEmptyArrays: false } },
            // Only count disbursed loans
            {
                $match: {
                    "loan.isDeleted": { $ne: true },
                },
            },
            // Classify by score bucket (nested $cond for DocumentDB compatibility)
            {
                $addFields: {
                    scoreBucket: {
                        $cond: [
                            {
                                $and: [
                                    { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 300] },
                                    { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 549] },
                                ],
                            },
                            "300-549",
                            {
                                $cond: [
                                    {
                                        $and: [
                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 550] },
                                            { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 649] },
                                        ],
                                    },
                                    "550-649",
                                    {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] },
                                                    { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 749] },
                                                ],
                                            },
                                            "650-749",
                                            {
                                                $cond: [
                                                    {
                                                        $and: [
                                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] },
                                                            { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 900] },
                                                        ],
                                                    },
                                                    "750-900",
                                                    "Unknown",
                                                ],
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                },
            },
            // Filter out unknown buckets
            { $match: { scoreBucket: { $ne: "Unknown" } } },
            // Group by score bucket
            {
                $group: {
                    _id: "$scoreBucket",
                    loans: { $sum: 1 },
                    totalDisbursedAmount: { $sum: { $ifNull: ["$loan.disbursementAmount", 0] } },
                    totalRepayment: { $sum: { $ifNull: ["$loan.totalRepayment", 0] } },
                    totalOutstanding: { $sum: { $ifNull: ["$loan.totalOutstanding", 0] } },
                    npaCount: {
                        $sum: {
                            $cond: [{ $eq: ["$loan.status", "NPA"] }, 1, 0],
                        },
                    },
                    loanIds: { $push: "$loan._id" },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        // Step 2: Get collected amounts from payments for each score bucket's loans
        const allLoanIds = result.reduce((acc, bucket) => [...acc, ...bucket.loanIds], []);

        let paymentsMap = {};
        if (allLoanIds.length > 0) {
            const payments = await PaymentModel.aggregate([
                {
                    $match: {
                        loanId: { $in: allLoanIds },
                        status: "SUCCESS",
                        isDeleted: { $ne: true },
                        $and: [
                            { $or: [{ type: { $exists: false } }, { type: { $nin: ["DISBURSEMENT"] } }] },
                            { $or: [{ paymentType: { $exists: false } }, { paymentType: { $nin: ["DISBURSEMENT"] } }] },
                        ],
                    },
                },
                {
                    $group: {
                        _id: "$loanId",
                        collected: { $sum: "$amount" },
                    },
                },
            ]);

            for (const p of payments) {
                paymentsMap[p._id.toString()] = p.collected;
            }
        }

        // Step 3: Build final response per bucket
        const performance = SCORE_BUCKETS.map((bucket) => {
            const bucketData = result.find((r) => r._id === bucket.label);

            if (!bucketData) {
                return {
                    scoreRange: bucket.label,
                    loans: 0,
                    totalDisbursedAmount: 0,
                    totalCollectedAmount: 0,
                    collectionRate: 0,
                    npaPercentage: 0,
                };
            }

            // Calculate total collected for this bucket
            const totalCollected = bucketData.loanIds.reduce((sum, loanId) => {
                return sum + (paymentsMap[loanId.toString()] || 0);
            }, 0);

            const collectionRate =
                bucketData.totalRepayment > 0
                    ? parseFloat(((totalCollected / bucketData.totalRepayment) * 100).toFixed(2))
                    : 0;

            const npaPercentage =
                bucketData.loans > 0
                    ? parseFloat(((bucketData.npaCount / bucketData.loans) * 100).toFixed(2))
                    : 0;

            return {
                scoreRange: bucket.label,
                loans: bucketData.loans,
                totalDisbursedAmount: bucketData.totalDisbursedAmount,
                totalCollectedAmount: totalCollected,
                collectionRate,
                npaPercentage,
            };
        });

        return res.status(200).json({
            success: true,
            message: "Performance by score range fetched successfully.",
            data: {
                performance,
                period: {
                    from: dateRange.from,
                    to: dateRange.to,
                },
            },
        });
    } catch (error) {
        console.error("Error fetching performance by score range:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch performance by score range.",
            error: error.message,
        });
    }
};

// ============================================
// 4. GET /api/reports/credit-bureau/detailed-analysis
// ============================================
/**
 * Detailed Analysis Table:
 * Columns: Score Range, Loans, Disbursed, Collected, Collection Rate, NPA %
 * Same data as performance but formatted for table + supports pagination & export
 */
export const getDetailedAnalysis = async (req, res) => {
    try {
        const { page = "1", limit = "10"} = req.query;

        const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
        const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
        const skip = (pageNumber - 1) * limitNumber;

        const dateRange = parseDateRange(req.query);
        const baseMatch = buildBaseMatch(dateRange);

        // =========================
        // Aggregation
        // =========================
        const result = await ApplicationModel.aggregate([
            { $match: baseMatch },
            {
                $lookup: {
                    from: "loans",
                    localField: "loanId",
                    foreignField: "_id",
                    as: "loan",
                },
            },
            { $unwind: { path: "$loan", preserveNullAndEmptyArrays: false } },
            { $match: { "loan.isDeleted": { $ne: true } } },
            {
                $addFields: {
                    scoreBucket: {
                        $cond: [
                            {
                                $and: [
                                    { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 300] },
                                    { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 549] },
                                ],
                            },
                            "300-549",
                            {
                                $cond: [
                                    {
                                        $and: [
                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 550] },
                                            { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 649] },
                                        ],
                                    },
                                    "550-649",
                                    {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 650] },
                                                    { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 749] },
                                                ],
                                            },
                                            "650-749",
                                            {
                                                $cond: [
                                                    {
                                                        $and: [
                                                            { $gte: ["$verificationChecklist.creditBureauCheck.bureauScore", 750] },
                                                            { $lte: ["$verificationChecklist.creditBureauCheck.bureauScore", 900] },
                                                        ],
                                                    },
                                                    "750-900",
                                                    "Unknown",
                                                ],
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                },
            },
            { $match: { scoreBucket: { $ne: "Unknown" } } },
            {
                $group: {
                    _id: "$scoreBucket",
                    loans: { $sum: 1 },
                    totalDisbursedAmount: { $sum: { $ifNull: ["$loan.disbursementAmount", 0] } },
                    totalOutstanding: { $sum: { $ifNull: ["$loan.totalOutstanding", 0] } },
                    npaCount: {
                        $sum: { $cond: [{ $eq: ["$loan.status", "NPA"] }, 1, 0] },
                    },
                    activeCount: {
                        $sum: { $cond: [{ $eq: ["$loan.status", "ACTIVE"] }, 1, 0] },
                    },
                    overdueCount: {
                        $sum: { $cond: [{ $eq: ["$loan.status", "OVERDUE"] }, 1, 0] },
                    },
                    closedCount: {
                        $sum: { $cond: [{ $eq: ["$loan.status", "CLOSED"] }, 1, 0] },
                    },
                    avgDPD: { $avg: { $ifNull: ["$loan.dpd", 0] } },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        // =========================
        // Format Data
        // =========================
        const tableData = result.map((bucket) => ({
            scoreRange: bucket._id,
            loans: bucket.loans,
            disbursed: bucket.totalDisbursedAmount,
            outstanding: bucket.totalOutstanding,
            activeLoans: bucket.activeCount,
            overdueLoans: bucket.overdueCount,
            npaLoans: bucket.npaCount,
            closedLoans: bucket.closedCount,
            avgDPD: parseFloat((bucket.avgDPD || 0).toFixed(1)),
        }));

        // =========================
        // Pagination on Final Data
        // =========================
        const totalRecords = tableData.length;
        const paginatedData = tableData.slice(skip, skip + limitNumber);

        // =========================
        // Totals Calculation
        // =========================
        const totals = tableData.reduce(
            (acc, row) => {
                acc.loans += row.loans;
                acc.disbursed += row.disbursed;
                acc.outstanding += row.outstanding;
                acc.npaLoans += row.npaLoans;
                return acc;
            },
            { loans: 0, disbursed: 0, outstanding: 0, npaLoans: 0 }
        );

        totals.npaPercentage =
            totals.loans > 0
                ? parseFloat(((totals.npaLoans / totals.loans) * 100).toFixed(2))
                : 0;

        // =========================
        // Response
        // =========================
        return res.status(200).json({
            success: true,
            message: "Detailed analysis fetched successfully.",
            pagination: {
                total: totalRecords,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(totalRecords / limitNumber),
            },
            data: paginatedData,
            totals: {
                scoreRange: "Total",
                loans: totals.loans,
                disbursed: totals.disbursed,
                outstanding: totals.outstanding,
                npaPercentage: totals.npaPercentage,
            },
            period: {
                from: dateRange.from,
                to: dateRange.to,
            },
        });
    } catch (error) {
        console.error("❌ Error fetching detailed analysis:", error);
        return res.status(500).json({
            success: false,
            message: "An error occurred while fetching detailed analysis.",
            error: error.message,
        });
    }
};
