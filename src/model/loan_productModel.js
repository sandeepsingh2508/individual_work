import mongoose, { Schema } from "mongoose";

const LoanProductSchema = new Schema(
    {
        productId: { type: String, unique: true },
        // productName: { type: String, required: true },
         productName: {
            type: String,
            enum: ["15_DAYS_LOAN","SALARIED_LOAN"],
           required: true
        },

        productCode: { type: String },
        description: String,
        category: {
            type: String,
            enum: ["Personal Loan", "Emergency Loan", "Business Loan", "Education Loan", "Medical Loan", "Home Loan"],
            required: true,
        },
        status: {
            type: String,
            enum: ["DRAFT", "ACTIVE", "INACTIVE"],
            default: "DRAFT",
        },

        // Interest & Fee Config

        dailyInterestRate: { type: Number, required: true }, // %
        processingFee: { type: Number, required: true }, // %
        gst: { type: Number, required: true }, // %
        prepaymentCharges: { type: Number, default: 0 }, // %


        // Loan Amount Configuration

        minAmount: { type: Number, required: true },
        maxAmount: { type: Number, required: true },


        // Tenure Configuration

        minTenure: { type: Number, required: true }, // in days
        maxTenure: { type: Number, required: true },
        allowedTenures: [{ type: Number, required: true }], // e.g. [7,15,30,60,90]


        // Eligibility Criteria

        minCreditScore: { type: Number, required: true },
        minMonthlyIncome: { type: Number, required: true },
        minAge: { type: Number, required: true },
        maxAge: { type: Number, required: true },

        // Other Settings

        allowPrepayment: { type: Boolean, default: false },
        allowLoanRestructuring: { type: Boolean, default: false },
        enableAutoApproval: { type: Boolean, default: false },
        autoApprovalLimit: { type: Number, default: 0 },


        isActive: { type: Boolean, index: true, default: true },

        // deleted
        isDeleted: { type: Boolean, default: false, index: true },
        deleltedAt: { type: Date },
        deletedBy: { type: Schema.Types.ObjectId, ref: "User" },
 
        // productType: {
        //     type: String,
        //     enum: ["Payday", "Personal", "Business", "Credit Line"],
        //     required: true,
        // },


        // Status
        // priority: Number,

        // Loan Amount
        // minAmount: Number,
        // maxAmount: Number,
        // amountMultiple: Number,

        // // Tenure Configuration
        // tenureType: { type: String, enum: ["days", "months", "years"] },
        // allowedTenures: [Number],
        // defaultTenure: Number,
        // minTenure: Number,
        // maxTenure: Number,

        // Interest Model
        // interestModel: InterestModelSchema,

        // // Processing Fee
        // processingFee: ProcessingFeeSchema,

        // // GST
        // gst: GstSchema,

        // // Other Charges
        // otherCharges: [OtherChargeSchema],

        // // Late Payment Charges
        // latePaymentCharges: LatePaymentChargesSchema,

        // // Bounce Charges
        // bounceCharges: BounceChargesSchema,

        // // Foreclosure
        // foreclosure: ForeclosureSchema,

        // // EMI Configuration
        // emiConfiguration: EmiConfigurationSchema,

        // // Eligibility Criteria
        // eligibility: EligibilitySchema,

        // // Documents Required
        // documentsRequired: [DocumentRequiredSchema],

        // // Disbursement Configuration
        // disbursement: DisbursementSchema,

        // // Business Rules
        // businessRules: BusinessRulesSchema,

        // // Partner Configuration
        // partnerConfig: PartnerConfigSchema,

        // Audit
        createdBy: { type: Schema.Types.ObjectId, ref: "User" },
        updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    { timestamps: true }
);

// ============================
// Pre-save Middleware
// ============================
// LoanProductSchema.pre("save", function (next) {
//     const product = this;

//     const model = product.interestModel;
//     if (!model || !model.rateType) return next();

//     if (model.rateType === "DAILY" && model.dailyRate) {
//         model.effectiveDailyRate = model.dailyRate;
//         model.effectiveMonthlyRate = model.dailyRate * 30;
//         model.effectiveAnnualRate = model.dailyRate * 365;
//     } else if (model.rateType === "MONTHLY" && model.monthlyRate) {
//         model.effectiveMonthlyRate = model.monthlyRate;
//         model.effectiveDailyRate = model.monthlyRate / 30;
//         model.effectiveAnnualRate = model.monthlyRate * 12;
//     } else if (model.rateType === "ANNUAL" && model.annualRate) {
//         model.effectiveAnnualRate = model.annualRate;
//         model.effectiveMonthlyRate = model.annualRate / 12;
//         model.effectiveDailyRate = model.annualRate / 365;
//     }

//     next();
// });

/* ------------------------------------------------------------------
   AUTO-GENERATE PRODUCT ID (NO DEFAULT FIELD)
------------------------------------------------------------------ */

LoanProductSchema.pre("save", function (next) {
    if (!this.productId) {
        const prefix = "PRD";
        const date = new Date();

        const formatted =
            date.getFullYear() +
            String(date.getMonth() + 1).padStart(2, "0") +
            String(date.getDate()).padStart(2, "0");

        const random = Math.floor(10000 + Math.random() * 90000);

        this.productId = `${prefix}-${formatted}-${random}`;
    }
    next();
});

// ============================
// Indexes
// ============================
// LoanProductSchema.index({ productId: 1 }, { unique: true });
// LoanProductSchema.index({ isActive: 1, priority: 1 });
// LoanProductSchema.index({ "interestModel.rateType": 1 });
// LoanProductSchema.index({ productType: 1, minAmount: 1, maxAmount: 1 });

export const LoanProductModel = mongoose.model("loan_products", LoanProductSchema);
