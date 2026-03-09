import SettlementModel from "../model/settlementModel.js";
import { LoanModel } from "../model/loanModel.js";
import { PaymentModel } from "../model/paymentModel.js";
import { CustomerModel } from "../model/customerModel.js";
import mongoose from "mongoose";
import { sendWhatsApp } from "../utils/sendWhatsApp.js";
import { sendLoanStatusNotification } from "../services/loanNotificationService.js";

export const createSettlement = async (req, res) => {
    try {
        const { id: userId } = req.user;
        const {
            loanId,
            settlementAmount,
            waiverAmount,
            waiverPercentage,
            waiverBreakup,
            settlementType,
            paymentSchedule,
            agreementDate,
            reason
        } = req.body;

        if (!loanId || !settlementAmount || !agreementDate) {
            return res.status(400).json({
                success: false,
                message: "Loan ID, settlement amount, and agreement date are required"
            });
        }


        const isSettlementExists = await SettlementModel.findOne({ loanId: loanId, status: { $in: ["DRAFT", "ACTIVE", "PENDING_APPROVAL"] } });
        if (isSettlementExists) {
            return res.status(400).json({
                success: false,
                message: "An active or pending settlement already exists for this loan"
            });
        }


        const loan = await LoanModel.findById(loanId).populate('customerId');
        if (!loan) {
            return res.status(400).json({
                success: false,
                message: "Loan not found"
            });
        }

        if (loan.dpd < 60) {
            return res.status(400).json({
                success: false,
                message: "Settlement can only be created for loans with DPD greater than 60"
            });
        }

        if (["CLOSED", "WRITTEN_OFF", "SETTLED"].includes(loan.status)) {
            return res.status(400).json({ success: false, message: `Cannot create settlement for ${loan.status} loan` });
        }


        console.log("settlement loan details", loan)
        console.log("loan status", loan.status)

        const currentYear = new Date().getFullYear();
        const settlementNumber = `STL${currentYear}${Date.now()}`;

        const remainingAmount = settlementType === "PARTIAL_PAYMENT" && paymentSchedule
            ? settlementAmount - (paymentSchedule.reduce((sum, p) => sum + p.amount, 0) || 0)
            : 0;

        const newSettlement = new SettlementModel({
            settlementNumber,
            loanId,
            loanNumber: loan.loanNumber,
            customerId: loan.customerId._id,
            customerName: loan.customerId.fullName,
            totalOutstanding: loan.totalOutstanding,
            settlementAmount,
            waiverAmount: waiverAmount || 0,
            waiverPercentage: waiverPercentage || 0,
            waiverBreakup: waiverBreakup || {},
            settlementType: settlementType || "ONE_TIME",
            paymentSchedule: paymentSchedule || [],
            remainingAmount,
            agreementDate,
            reason,
            createdBy: userId,
            status: "DRAFT"
        });

        const savedSettlement = await newSettlement.save();
        loan.settlementId = savedSettlement._id;
        await loan.save();

        //send message
        if (savedSettlement) {
            await sendWhatsApp(
                loan.customerId.mobile,
                "SETTLEMENT_OFFER_AVAILABLE",
                {
                    NAME: loan.customerId.fullName,
                    LOAN_NUMBER: loan.loanNumber
                }
            );
        }

        res.status(201).json({
            success: true,
            message: "Settlement created successfully",
            data: savedSettlement
        });

    } catch (error) {
        console.error("Error creating settlement:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const getAllSettlements = async (req, res) => {
    try {
        const { id: userId, role } = req.user;
        const { page = "1", limit = "10", search, status, loanId } = req.query;

        const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
        const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
        const skip = (pageNumber - 1) * limitNumber;

        const filter = { isDeleted: { $ne: true } };

        if (status && status !== "All") filter.status = status.toUpperCase();
        if (loanId) filter.loanId = loanId;

        if (search && search.trim() !== "") {
            const regex = new RegExp(search, "i");
            filter.$or = [
                { settlementNumber: regex },
                { loanNumber: regex },
                { customerName: regex }
            ];
        }

        const populateOptions = [
            {
                path: "loanId",
                select: "loanNumber totalOutstanding status"
            },
            {
                path: "customerId",
                select: "fullName email mobile"
            },
            {
                path: "createdBy",
                select: "name email"
            },
            {
                path: "approvedBy",
                select: "name email"
            }
        ];

        const [settlements, totalCount] = await Promise.all([
            SettlementModel.find(filter)
                .populate(populateOptions)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limitNumber)
                .lean(),
            SettlementModel.countDocuments(filter)
        ]);

        res.status(200).json({
            success: true,
            message: "Settlements fetched successfully",
            data: {
                settlements,
                pagination: {
                    currentPage: pageNumber,
                    totalPages: Math.ceil(totalCount / limitNumber),
                    totalItems: totalCount,
                    limit: limitNumber
                }
            }
        });

    } catch (error) {
        console.error("Error fetching settlements:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const getSettlementById = async (req, res) => {
    try {
        const { id } = req.params;

        const settlement = await SettlementModel.findById(id)
            .populate([
                {
                    path: "loanId",
                    select: "loanNumber totalOutstanding status principalAmount interestRate"
                },
                {
                    path: "customerId",
                    select: "fullName email mobile customerUniqueId"
                },
                {
                    path: "createdBy",
                    select: "name email"
                },
                {
                    path: "approvedBy",
                    select: "name email"
                }
            ]);

        if (!settlement) {
            return res.status(404).json({
                success: false,
                message: "Settlement not found"
            });
        }

        res.status(200).json({
            success: true,
            data: settlement
        });

    } catch (error) {
        console.error("Error fetching settlement:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const updateSettlement = async (req, res) => {
    try {
        const { id } = req.params;
        const { id: userId } = req.user;
        const allowedFields = ['settlementAmount', 'settlementType', 'waiverAmount', 'waiverPercentage', 'reason', 'remarks'];
        const updates = {};
        allowedFields.forEach(field => { if (req.body[field] !== undefined) updates[field] = req.body[field]; });

        const settlement = await SettlementModel.findById(id);
        if (!settlement) {
            return res.status(404).json({
                success: false,
                message: "Settlement not found"
            });
        }

        if (settlement.status === "COMPLETED") {
            return res.status(400).json({
                success: false,
                message: "Cannot update completed settlement"
            });
        }

        updates.lastUpdatedBy = userId;

        const updatedSettlement = await SettlementModel.findByIdAndUpdate(
            id,
            updates,
            { new: true, runValidators: true }
        ).populate([
            { path: "loanId", select: "loanNumber" },
            { path: "customerId", select: "fullName email mobile" }
        ]);

        res.status(200).json({
            success: true,
            message: "Settlement updated successfully",
            data: updatedSettlement
        });

    } catch (error) {
        console.error("Error updating settlement:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const approveSettlement = async (req, res) => {
    try {
        const { id } = req.params;
        const { id: userId } = req.user;

        const settlement = await SettlementModel.findById(id);
        if (!settlement) {
            return res.status(404).json({
                success: false,
                message: "Settlement not found"
            });
        }

        if (settlement.status !== "DRAFT" && settlement.status !== "PENDING_APPROVAL") {
            return res.status(400).json({
                success: false,
                message: "Settlement is not in a state that can be approved"
            });
        }

        settlement.status = "ACTIVE";
        settlement.approvedBy = userId;
        settlement.approvalDate = new Date();
        settlement.lastUpdatedBy = userId;

        await settlement.save();

        res.status(200).json({
            success: true,
            message: "Settlement approved successfully",
            data: settlement
        });

    } catch (error) {
        console.error("Error approving settlement:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const recordSettlementPayment = async (req, res) => {
    try {
        const { id } = req.params;
        const { id: userId } = req.user;
        const {
            installmentNumber,
            amount,
            paymentMode,
            transactionId,
            paymentDate
        } = req.body;

        let settlement = await SettlementModel.findById(id)
            .populate({
                path: "customerId",
                select: "fullName mobile"
            });

        console.log("Settlement fetched:", settlement);
        if (!settlement || settlement === null) {
            return res.status(404).json({
                success: false,
                message: "Settlement not found"
            });
        }

        console.log("Settlement status:", settlement.status);
        if (settlement.status !== "ACTIVE") {
            return res.status(400).json({
                success: false,
                message: "Settlement must be active to record payments"
            });
        }

        // Handle ONE_TIME settlement payments
        if (settlement.settlementType === "ONE_TIME") {
            if (!amount || !paymentMode) {
                return res.status(400).json({
                    success: false,
                    message: "Amount and payment mode are required"
                });
            }

            const newPaidAmount = settlement.totalPaidAmount + amount;

            console.log("New paid amount:", newPaidAmount, settlement.totalPaidAmount, amount);
            console.log("Settlement amount:", settlement.settlementAmount);

            if (newPaidAmount > settlement.settlementAmount) {
                return res.status(400).json({
                    success: false,
                    message: `Payment amount exceeds remaining balance. Maximum allowed: ${settlement.remainingAmount}`
                });
            }

            settlement.totalPaidAmount = newPaidAmount;
            settlement.remainingAmount = settlement.settlementAmount - newPaidAmount;

            if (settlement.remainingAmount <= 0) {
                settlement.status = "COMPLETED";
                settlement.completionDate = new Date();
                settlement.remainingAmount = 0;
            }

            settlement.lastUpdatedBy = userId;


            // Create payment record
            const paymentRecord = new PaymentModel({
                loanId: settlement.loanId,
                customerId: settlement.customerId,
                amount: amount,
                paymentDate: paymentDate || new Date(),
                paymentMode: paymentMode,
                paymentType: "SETTLEMENT",
                transactionId: transactionId,
                status: "SUCCESS",
                recordedBy: userId,
                remarks: `One-time settlement payment`
            });

            await paymentRecord.save();

            settlement.paymentId = paymentRecord._id;
            await settlement.save();

            if (settlement.status === "COMPLETED") {
                await LoanModel.findByIdAndUpdate(settlement.loanId, {
                    $set: { status: "SETTLED", totalOutstanding: 0, principalOutstanding: 0, interestOutstanding: 0, lateChargesOutstanding: 0 }
                });
            }

            return res.status(200).json({
                success: true,
                message: "One-time settlement payment recorded successfully",
                data: {
                    settlement,
                    paymentRecord
                }
            });
        }

        // Handle PARTIAL_PAYMENT settlement payments
        if (!installmentNumber || !amount || !paymentMode) {
            return res.status(400).json({
                success: false,
                message: "Installment number, amount, and payment mode are required for partial payments"
            });
        }

        const installment = settlement.paymentSchedule.find(
            p => p.installmentNumber === installmentNumber
        );

        if (!installment) {
            return res.status(404).json({
                success: false,
                message: "Installment not found"
            });
        }

        if (installment.status === "PAID") {
            return res.status(400).json({
                success: false,
                message: "Installment is already paid"
            });
        }

        const newPaidAmount = installment.paidAmount + amount;
        installment.paidAmount = newPaidAmount;
        installment.remainingAmount = installment.amount - newPaidAmount;
        installment.paymentDate = paymentDate || new Date();
        installment.paymentMode = paymentMode;
        installment.transactionId = transactionId;

        if (newPaidAmount >= installment.amount) {
            installment.status = "PAID";
            installment.remainingAmount = 0;
        } else {
            installment.status = "PARTIALLY_PAID";
        }

        settlement.totalPaidAmount = settlement.paymentSchedule.reduce(
            (sum, p) => sum + p.paidAmount, 0
        );

        settlement.remainingAmount = settlement.settlementAmount - settlement.totalPaidAmount;

        if (settlement.remainingAmount <= 0) {
            settlement.status = "COMPLETED";
            settlement.completionDate = new Date();
        }

        settlement.lastUpdatedBy = userId;
        await settlement.save();

        // Update loan when settlement is completed
        if (settlement.status === "COMPLETED") {
            await LoanModel.findByIdAndUpdate(settlement.loanId, {
                $set: { status: "SETTLED", totalOutstanding: 0, principalOutstanding: 0, interestOutstanding: 0, lateChargesOutstanding: 0 }
            });
        }

        // Send settlement completion notification (Email + WhatsApp)
        if (settlement.status === "COMPLETED") {
            try {
                await sendLoanStatusNotification(settlement.loanId, 'SETTLED', {
                    originalAmount: settlement.totalOutstanding,
                    settlementAmount: settlement.settlementAmount,
                    settlementDate: settlement.completionDate || new Date()
                });
            } catch (notifError) {
                console.error("[Settlement] Notification error:", notifError.message);
            }
        }

        const paymentRecord = new PaymentModel({
            loanId: settlement.loanId,
            customerId: settlement.customerId,
            amount: amount,
            paymentDate: paymentDate || new Date(),
            paymentMode: paymentMode,
            paymentType: "SETTLEMENT",
            transactionId: transactionId,
            status: "SUCCESS",
            recordedBy: userId,
            remarks: `Settlement payment for installment ${installmentNumber}`
        });

        await paymentRecord.save();

        res.status(200).json({
            success: true,
            message: "Settlement payment recorded successfully",
            data: {
                settlement,
                paymentRecord
            }
        });

    } catch (error) {
        console.error("Error recording settlement payment:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const getSettlementsByLoan = async (req, res) => {
    try {
        const { loanId } = req.params;

        const settlements = await SettlementModel.find({ loanId })
            .populate([
                { path: "customerId", select: "fullName email mobile" },
                { path: "createdBy", select: "name email" },
                { path: "approvedBy", select: "name email" }
            ])
            .sort({ createdAt: -1 })
            .lean();

        res.status(200).json({
            success: true,
            data: settlements
        });

    } catch (error) {
        console.error("Error fetching settlements by loan:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};

export const deleteSettlement = async (req, res) => {
    try {
        const { id } = req.params;

        const settlement = await SettlementModel.findById(id);
        if (!settlement) {
            return res.status(404).json({
                success: false,
                message: "Settlement not found"
            });
        }

        if (settlement.status === "COMPLETED") {
            return res.status(400).json({
                success: false,
                message: "Cannot delete completed settlement"
            });
        }

        if (settlement.status === "ACTIVE" && settlement.totalPaidAmount > 0) {
            return res.status(400).json({
                success: false,
                message: "Cannot delete settlement with recorded payments"
            });
        }

        await SettlementModel.findByIdAndUpdate(id, { $set: { isDeleted: true } }, { new: true });

        // Clear settlementId from loan if present
        if (settlement.loanId) {
            await LoanModel.findByIdAndUpdate(settlement.loanId, { $unset: { settlementId: "" } });
        }

        res.status(200).json({
            success: true,
            message: "Settlement deleted successfully"
        });

    } catch (error) {
        console.error("Error deleting settlement:", error);
        res.status(500).json({
            success: false,
            message: "Internal server error",
            error: error.message
        });
    }
};


export const getSettlementDashboard = async (req, res) => {
    try {

        const result = await SettlementModel.aggregate([
            {
                $match: {
                    isDeleted: false  
                }
            },
            {
                $group: {
                    _id: null,

                    totalSettlements: { $sum: 1 },

                    pendingApproval: {
                        $sum: {
                            $cond: [
                                { $eq: ["$status", "PENDING_APPROVAL"] },
                                1,
                                0
                            ]
                        }
                    },

                    approvedActive: {
                        $sum: {
                            $cond: [
                                { $eq: ["$status", "ACTIVE"] },
                                1,
                                0
                            ]
                        }
                    },

                    completed: {
                        $sum: {
                            $cond: [
                                { $eq: ["$status", "COMPLETED"] },
                                1,
                                0
                            ]
                        }
                    },

                    rejected: {
                        $sum: {
                            $cond: [
                                {
                                    $or: [
                                        { $eq: ["$status", "CANCELLED"] },
                                        { $eq: ["$status", "DEFAULTED"] }
                                    ]
                                },
                                1,
                                0
                            ]
                        }
                    },

                    totalWaiver: {
                        $sum: { $ifNull: ["$waiverAmount", 0] }
                    },

                    totalRecovered: {
                        $sum: { $ifNull: ["$totalPaidAmount", 0] }
                    },

                    avgWaiverPercentage: {
                        $avg: { $ifNull: ["$waiverPercentage", 0] }
                    },

                    totalSettlementAmount: {
                        $sum: { $ifNull: ["$settlementAmount", 0] }
                    }
                }
            }
        ]);

        const stats = result.length ? result[0] : null;

        const response = {
            pendingApproval: stats?.pendingApproval || 0,
            approvedActive: stats?.approvedActive || 0,
            completed: stats?.completed || 0,
            rejected: stats?.rejected || 0,
            totalWaiver: stats?.totalWaiver || 0,
            totalRecovered: stats?.totalRecovered || 0,
            avgWaiverPercentage: Number(
                (stats?.avgWaiverPercentage || 0).toFixed(2)
            ),
            recoveryRate: 0
        };

        // Recovery Rate Calculation
        if (stats?.totalSettlementAmount > 0) {
            response.recoveryRate = Number(
                (
                    (stats.totalRecovered / stats.totalSettlementAmount) *
                    100
                ).toFixed(2)
            );
        }

        return res.status(200).json({
            success: true,
            message: "Settlement dashboard data fetched successfully.",
            data: response
        });

    } catch (error) {
        console.error("Error fetching settlement dashboard:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch settlement dashboard data.",
            error: error.message
        });
    }
};
