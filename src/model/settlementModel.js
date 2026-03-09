import mongoose from "mongoose";

const { Schema } = mongoose;

const waiverBreakupSchema = new Schema({
    principalWaiver: { type: Number, default: 0 },
    interestWaiver: { type: Number, default: 0 },
    lateChargesWaiver: { type: Number, default: 0 },
    bounceChargesWaiver: { type: Number, default: 0 }
});

const paymentScheduleSchema = new Schema({
    installmentNumber: { type: Number, required: true },
    dueDate: { type: Date, required: true },
    amount: { type: Number, required: true },
    paidAmount: { type: Number, default: 0 },
    remainingAmount: { type: Number, required: true },
    paymentDate: { type: Date },
    paymentMode: {
        type: String,
        enum: ["CASH", "CHEQUE", "NEFT", "RTGS", "IMPS", "UPI", "ONLINE"]
    },
    transactionId: { type: String },
    status: {
        type: String,
        enum: ["PENDING", "PAID", "PARTIALLY_PAID", "OVERDUE"],
        default: "PENDING",
        set: v => v?.toUpperCase()
    }
});

const settlementSchema = new Schema(
    {
        settlementNumber: { type: String, required: true, unique: true },
        loanId: { type: Schema.Types.ObjectId, ref: "Loan", required: true },
        loanNumber: { type: String, required: true },
        customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
        paymentId: { type: Schema.Types.ObjectId, ref: "Payments" },
        customerName: { type: String, required: true },

        totalOutstanding: { type: Number, required: true },
        settlementAmount: { type: Number, required: true },
        waiverAmount: { type: Number, required: true },
        waiverPercentage: { type: Number, required: true },

        waiverBreakup: waiverBreakupSchema,

        paymentSchedule: [paymentScheduleSchema],

        settlementType: {
            type: String,
            enum: ["ONE_TIME", "PARTIAL_PAYMENT"],
            default: "ONE_TIME",
            set: v => v?.toUpperCase()
        },

        totalPaidAmount: { type: Number, default: 0 },
        remainingAmount: { type: Number, required: true },

        agreementDate: { type: Date, required: true },
        agreementDocumentId: { type: Schema.Types.ObjectId, ref: "Document" },

        approvedBy: { type: Schema.Types.ObjectId, ref: "User" },
        approvalDate: { type: Date },

        customerAccepted: { type: Boolean, default: false },
        customerAcceptedDate: { type: Date, default: null },

        status: {
            type: String,
            enum: ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "COMPLETED", "DEFAULTED", "CANCELLED"],
            default: "DRAFT",
            set: v => v?.toUpperCase()
        },

        completionDate: { type: Date, default: null },
        reason: { type: String, default: null },

        createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
        lastUpdatedBy: { type: Schema.Types.ObjectId, ref: "User" },
        isDeleted: { type: Boolean, default: false },
    },
    {
        timestamps: true
    }
);

// Indexes
settlementSchema.index({ loanId: 1 });
settlementSchema.index({ status: 1 });
settlementSchema.index({ settlementNumber: 1 });
settlementSchema.index({ customerId: 1, status: 1 });
settlementSchema.index({ loanNumber: 1 });
settlementSchema.index({ status: 1, createdAt: -1 });
settlementSchema.index({ agreementDate: -1 });
settlementSchema.index({ approvedBy: 1, status: 1 });
settlementSchema.index({ createdBy: 1, createdAt: -1 });
settlementSchema.index({ settlementType: 1, status: 1 });
settlementSchema.index({ customerAccepted: 1, status: 1 });
settlementSchema.index({ completionDate: -1 });
settlementSchema.index({ waiverPercentage: -1 });
settlementSchema.index({ createdAt: -1 });

const SettlementModel = mongoose.model("Settlement", settlementSchema);

export default SettlementModel;
