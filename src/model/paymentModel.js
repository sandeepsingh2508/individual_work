import mongoose, { Schema } from "mongoose";

const PaymentSchema = new Schema(
    {
        paymentNumber: { type: String, unique: true, sparse: true, index: true },
        loanId: { type: Schema.Types.ObjectId, ref: "Loan" },
        applicationId: { type: Schema.Types.ObjectId, ref: "Application" },
        customerId: { type: Schema.Types.ObjectId, ref: "Customer", index: true, },

        // Payment Details
        paymentDate: {
            type: Date,
            index: true,
            required: true,
        },

        amount: {
            type: Number,
            index: true,
            required: true,
        },

        paymentMode: {
            type: String,
            enum: [
                "CASH",
                "CHEQUE",
                "NEFT",
                "RTGS",
                "IMPS",
                "UPI",
                "ONLINE",
                "ADJUSTMENT",
                "BANK_TRANSFER",
            ],
            index: true,
            set: v => v?.toUpperCase()
        },

        paymentType: {
            type: String,
            enum: [
                "DISBURSEMENT",
                "EMI",
                "PART_PAYMENT",
                "FORECLOSURE",
                "LATE_CHARGES",
                "BOUNCE_CHARGES",
                "SETTLEMENT"
            ],
            set: v => v?.toUpperCase()
        },
        // Transaction Details
        transactionId: {
            type: String,
            unique: true,
            sparse: true,
            index: true,
        },

        orderId: {
            type: String,
            unique: true,
            sparse: true,
            index: true,
        },

        utrNumber: {
            type: String,
            unique: true,
            sparse: true,  // Allow null but enforce uniqueness for non-null values
            index: true
        },
        bankReferenceNo: {
            type: String,
            index: true
        },

        chequeNumber: String,
        chequeDate: Date,
        chequeClearanceDate: Date,

        chequeStatus: {
            type: String,
            enum: ["PRESENTED", "CLEARED", "BOUNCED"],
            set: v => v?.toUpperCase()
        },

        bounceReason: String,
        bounceCharges: Number,

        // Allocation
        allocation: {
            lateCharges: { type: Number, default: 0 },
            interest: { type: Number, default: 0 },
            principal: { type: Number, default: 0 },
            bounceCharges: { type: Number, default: 0 },
            otherCharges: { type: Number, default: 0 },
        },

        // Receipt
        receiptNumber: {
            type: String,
            unique: true,
            sparse: true,
            index: true,
        },

        receiptGenerated: { type: Boolean, default: false },
        receiptGeneratedAt: Date,
        receiptSent: { type: Boolean, default: false },
        receiptSentAt: Date,
        receiptURL: String,

        // Recording Details
        recordedBy: { type: Schema.Types.ObjectId, ref: "users" },
        recordedAt: { type: Date, default: Date.now },
        branch: { type: String, index: true },
        customerPresent: { type: Boolean, default: false },
        remarks: String,

        // Status
        status: {
            type: String,
            enum: ["SUCCESS", "PROCESSING", "FAILED", "PENDING", "REVERSED"],
            index: true,
            default: "PENDING",
            set: v => v?.toUpperCase()
        },

        failureReason: String,

        // Reconciliation
        reconciled: { type: Boolean, index: true, default: false },
        reconciledDate: Date,
        reconciledBy: { type: Schema.Types.ObjectId, ref: "users" },
        reconciledWith: String, // Bank statement reference
        paymentRes: { type: Object },
        isDeleted: { type: Boolean, default: false, index: true },
    },
    { timestamps: true }
);

// Indexes
// PaymentSchema.index({ paymentId: 1 }, { unique: true });
PaymentSchema.index({ loanId: 1, paymentDate: -1 });
PaymentSchema.index({ customerId: 1, paymentDate: -1 });
// PaymentSchema.index({ transactionId: 1 }, { unique: true, sparse: true });
PaymentSchema.index({ paymentDate: -1 });
PaymentSchema.index({ status: 1, reconciled: 1 });
// PaymentSchema.index({ receiptNumber: 1 });
PaymentSchema.index({ paymentMode: 1, paymentDate: -1 });
PaymentSchema.index({ branch: 1, paymentDate: -1 });

// Payment type and status queries (consolidated)
PaymentSchema.index({ paymentType: 1, status: 1, paymentDate: -1 });

// Dashboard queries
PaymentSchema.index({ status: 1, paymentDate: -1 });

// Reconciliation queries
PaymentSchema.index({ reconciled: 1, paymentDate: -1 });

// Cheque status queries
PaymentSchema.index({ chequeStatus: 1, chequeDate: -1 });

// Loan compound queries
PaymentSchema.index({ loanId: 1, paymentType: 1, status: 1 });

// Collection report queries
PaymentSchema.index({ branch: 1, status: 1, paymentDate: -1 });

// createdAt for sorting
PaymentSchema.index({ createdAt: -1 });

// Payment search optimization
PaymentSchema.index({ loanId: 1, status: 1, createdAt: -1 });
PaymentSchema.index({ customerId: 1, createdAt: -1 });
PaymentSchema.index({ utrNumber: 1 }, { unique: true, sparse: true });

export const PaymentModel = mongoose.model("Payments", PaymentSchema);
