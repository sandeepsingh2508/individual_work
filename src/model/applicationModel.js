import mongoose from "mongoose";

const { Schema, model } = mongoose;

// ===== Subschemas =====

// Status History
const statusHistorySchema = new Schema(
  {
    status: String,
    timestamp: Date,
    changedBy: { type: Schema.Types.ObjectId, ref: "User" },
    remarks: String,
  },
  { _id: false },
);

// Document
const documentSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, ref: "Document" },
    documentType: String,
    documentName: String,
    uploadedAt: Date,
    verified: Boolean,
    verifiedAt: Date,
  },
  { _id: false },
);

// Internal Notes
const internalNoteSchema = new Schema(
  {
    note: String,
    addedBy: { type: Schema.Types.ObjectId, ref: "User" },
    addedAt: Date,
  },
  { _id: false },
);

// Verification Subschemas
const identityVerificationSchema = new Schema(
  {
    status: String,
    panVerified: { type: Boolean, default: false },
    aadhaarVerified: { type: Boolean, default: false },
    bankAccountVerified: { type: Boolean, default: false },
    agreementSigned: { type: Boolean, default: false },
    faceMatchDone: { type: Boolean, default: false },
    faceMatchScore: { type: Number }, // Face match confidence score (0-100)
    faceMatchVerifiedAt: { type: Date }, // When face match was verified
    brePulled: { type: Boolean, default: false },
    bsaPulled: { type: Boolean, default: false },
    bsaToBrePulled: { type: Boolean, default: false },
    manualBrePulled: { type: Boolean, default: false },

    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
    remarks: String,
  },
  { _id: false },
);

const addressVerificationSchema = new Schema(
  {
    status: String,
    currentAddressVerified: { type: Boolean, default: false },
    permanentAddressVerified: { type: Boolean, default: false },
    verificationMethod: String,
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
  },
  { _id: false },
);

const employmentVerificationSchema = new Schema(
  {
    status: String,
    employerVerified: { type: Boolean, default: false },
    salarySlipVerified: { type: Boolean, default: false },
    bankStatementVerified: { type: Boolean, default: false },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
  },
  { _id: false },
);

const bankVerificationSchema = new Schema(
  {
    status: String,
    pennyDropDone: { type: Boolean, default: false },
    pennyDropStatus: String,
    accountActive: { type: Boolean, default: false },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
  },
  { _id: false },
);

const creditBureauCheckSchema = new Schema(
  {
    status: { type: String },
    bureauPulled: { type: Boolean, default: false },
    bureauSource: { type: String },
    bureauScore: { type: Number, default: 0 }, //credit score
    bureauReportId: { type: String },
    bureauResponse: { type: Object },
    requestedAt: { type: Date },
    requestedBy: { type: Schema.Types.ObjectId, ref: "User" },
    respondedAt: { type: Date },
    cost: { type: Number, default: 0 },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: { type: Date },
  },
  { _id: false },
);

const referenceVerificationSchema = new Schema(
  {
    status: { type: String },
    totalReferences: { type: Number, default: 0 },
    verifiedReferences: { type: Number, default: 0 },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
  },
  { _id: false },
);

// Verification Checklist
const verificationChecklistSchema = new Schema(
  {
    identityVerification: identityVerificationSchema,
    addressVerification: addressVerificationSchema,
    employmentVerification: employmentVerificationSchema,
    bankVerification: bankVerificationSchema,
    creditBureauCheck: creditBureauCheckSchema,
    referenceVerification: referenceVerificationSchema,
  },
  { _id: false },
);

// Disbursement Bank Account
const disbursementBankAccountSchema = new Schema(
  {
    bankName: { type: String },
    accountNumber: { type: String },
    ifscCode: { type: String },
    accountHolderName: { type: String },
    status: { type: String, enum: ["PENDING", "VERIFIED"] },
  },
  { _id: false },
);

// UTM Tracking
const utmSchema = new Schema(
  {
    source: { type: String },
    medium: { type: String },
    campaign: { type: String },
    content: { type: String },
    term: { type: String },
  },
  { _id: false },
);

// ===== Main Application Schema =====
const applicationSchema = new Schema(
  {
    applicationNumber: { type: String, unique: true },

    // Customer & Product
    customerId: { type: Schema.Types.ObjectId, ref: "Customer" },
    productId: { type: Schema.Types.ObjectId, ref: "loan_products" },
    loanId: { type: Schema.Types.ObjectId, ref: "Loan" },

    // manullyExtractedBankStatementFlag: { type: Boolean, default: false },

    // manullyExtractedBankStatement: { type: Object },
    // manullyExtractedBankStatementBy: { type: Schema.Types.ObjectId, ref: "User" },

    productName: { type: String },
    isSubmit: { type: Boolean, default: false },

    // Application Details
    requestedLoanAmount: { type: Number, default: 0 },
    breApprovedLoanAmount: { type: Number, default: 0 },
    approvedLoanAmount: { type: Number, default: 0 },

    tenure: { type: Number, default: 0 },
    tenureUnit: { type: String, enum: ["Days", "Months"] },

    purpose: { type: String },
    priority: {
      type: String,
      enum: ["HIGH", "LOW", "MEDIUM"],
      set: (v) => v?.toUpperCase(),
    },

    // Calculated Fields
    interestRate: { type: Number, default: 0 },
    emiAmount: { type: Number, default: 0 },
    interestRateType: { type: String },
    processingFee: { type: Number, default: 0 },
    processingPercent: { type: Number, index: true },

    gstOnProcessingFee: { type: Number, default: 0 },
    gstOnProcessingPercent: { type: Number, index: true },

    processingFeeType: { type: String },

    // Calculated Amounts
    totalInterest: { type: Number, default: 0 },
    totalRepayment: { type: Number, default: 0 },
    netDisbursalAmount: { type: Number, default: 0 },

    //payment Details
    paymentStatus: { type: String },
    paymentDetails: [{ type: Schema.Types.ObjectId, ref: "Payments" }],

    // Status Workflow
    status: {
      type: String,
      enum: [
        "PENDING",
        "PROCESSING",
        "PENDING_APPLICATION",
        "APPROVED",
        "REJECTED",
        "PENDING_DISBURSED",
        "DISBURSED",
        "HOLD",
        "CLOSED",
        "PROCEED TO BANK",
      ],
      default: "PENDING",
      set: (v) => v?.toUpperCase(),
    },
    closedAt: { type: Date },
    closureReason: { type: String },
    statusHistory: [statusHistorySchema],

    // Application Dates
    appliedDate: { type: Date },
    submittedDate: { type: Date },
    verificationStartDate: { type: Date },
    approvalDate: { type: Date },
    disbursementDate: { type: Date },
    rejectionDate: { type: Date },

    // Verification Checklist
    verificationChecklist: verificationChecklistSchema,

    // Credit Assessment
    cibilScore: { type: Number, default: 0 },
    cibilReportId: { type: String },
    riskScore: { type: Number, default: 0 },
    riskCategory: { type: String },
    fraudScore: { type: Number, default: 0 },
    incomeScore: { type: Number, default: 0 },

    // Decisioning
    autoDecision: { type: String },
    autoDecisionReason: { type: String },
    autoDecisionScore: { type: Number, default: 0 },
    manualReviewRequired: Boolean,
    manualReviewReason: { type: String },

    // Approval
    approvalStatus: { type: String },
    approvedBy: { type: Schema.Types.ObjectId, ref: "User" },
    approvedAt: Date,
    approvalRemarks: { type: String },
    approvedAmount: { type: Number },
    approvedTenure: { type: Number },
    dueDate: { type: Date },

    // Rejection
    rejectionReason: String,
    rejectedBy: { type: Schema.Types.ObjectId, ref: "User" },
    rejectedAt: Date,

    // Documents
    documents: [documentSchema],

    // Assignment
    assignedTo: { type: Schema.Types.ObjectId, ref: "User" },
    assignedAt: Date,
    assignedBy: { type: Schema.Types.ObjectId, ref: "User" },
    currentQueue: String,

    // Disbursement
    disbursementStatus: {
      type: String,
      enum: [
        "NOT_PAYMENT",
        "PENDING",
        "PROSESSING",
        "PROCESSING",
        "SUCCESS",
        "COMPLETED",
        "FAILED",
        "VERIFICATION_FAILED",
        "LOAN_CREATION_FAILED",
        "REVERSED",
      ],
      default: "NOT_PAYMENT",
    },
    disbursementMethod: String,
    disbursementBankAccount: disbursementBankAccountSchema,
    disbursementTransactionId: String,
    disbursementOrderId: String,
    disbursementUTR: String,
    disbursementInitiatedAt: Date,
    disbursementCompletedAt: Date,

    // E-NACH / E-Mandate (Razorpay Subscription/Autopay)
    razorpayPlanId: { type: String },
    razorpaySubscriptionId: { type: String },
    autopayStatus: {
      type: String,
      enum: [
        "created",
        "authenticated",
        "active",
        "pending",
        "halted",
        "cancelled",
        "paused",
        "expired",
        "completed",
        null,
      ],
      default: null,
    },
    autopayAuthUrl: { type: String }, // Razorpay short_url for mandate authorization
    autopaySetupDate: { type: Date },
    autopayAuthenticatedDate: { type: Date },
    autopaySetupBy: { type: Schema.Types.ObjectId, ref: "User" },
    autopayNotificationsSent: [
      {
        channel: {
          type: String,
          enum: ["SMS", "EMAIL", "WHATSAPP", "WEBHOOK"],
        },
        sentAt: { type: Date },
        status: { type: String },
      },
    ],

    //block
    isBlocked: { type: Boolean, default: false, index: true },
    blockReason: { type: String },
    blockedAt: { type: Date },
    blockedBy: { type: Schema.Types.ObjectId, ref: "User" },

    // E-Mandate cancellation tracking
    emandateCancelled: { type: Boolean, default: false },
    emandateCancelledAt: { type: Date },
    emandateCancelledReason: {
      type: String,
      enum: ["HALTED", "CANCELLED_BY_CUSTOMER", "EXPIRED", "BANK_REJECTED"],
    },

    // Collection retry tracking
    collectionRetryCount: { type: Number, default: 0 },
    collectionFirstRetryAt: { type: Date },
    lastCollectionRetryAt: { type: Date },
    lastCollectionRetryResult: { type: String, enum: ["SUCCESS", "FAILED"] },

    // Co-applicant
    hasCoApplicant: Boolean,
    coApplicant: Schema.Types.Mixed,

    // UTM & Source
    utm: utmSchema,
    referralCode: String,
    referredBy: { type: Schema.Types.ObjectId, ref: "User" },

    // Branch & Region
    branch: String,
    branchId: { type: Schema.Types.ObjectId, ref: "Branch" },
    region: String,

    // Metadata
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    lastModifiedBy: { type: Schema.Types.ObjectId, ref: "User" },

    // Flags
    isRushApplication: Boolean,
    isRisky: Boolean,
    requiresManagerApproval: Boolean,

    // Integration Logs
    kycVerificationLogId: Schema.Types.ObjectId,
    fraudCheckLogId: Schema.Types.ObjectId,
    incomeVerificationLogId: Schema.Types.ObjectId,

    // Lifecycle Metrics
    timeToVerify: Number,
    timeToApprove: Number,
    timeToDisburse: Number,
    totalProcessingTime: Number,

    // Customer Behavior
    deviceFingerprint: String,
    ipAddress: String,
    applicationSource: String,

    // Reapply Reference (for REAPPLY applications)
    previousLoanNumber: String,
    previousLoanId: { type: Schema.Types.ObjectId, ref: "Loan" },

    // Notes
    internalNotes: [internalNoteSchema],

    // SLA
    slaStatus: String,
    slaDeadline: Date,
    slaTat: Number,
    // breHistory: {
    //     brePulled: { type: Boolean, default: false },
    //     bsaBrePulled: { type: Boolean, default: false },
    //     status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED', "PROCEED TO BANK"], default: 'PENDING' },
    //     BsaBrestatus: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED', "PROCEED TO BANK"], default: 'PENDING' },
    //     pulledAt: { type: Date },
    //     BsaBrepulledAt: { type: Date },
    //     response: { type: Object },
    //     bsaResponse: { type: Object },
    //     manullyProcessedBankBRE: { type: Object },
    //     manullyProcessedBankBREPull: { type: Boolean, default: false },
    //     manullyProcessedBankBREPulledAt: { type: Date },
    //     error: { type: String },
    // },

    //surepass
    surepassAA: {
      clientId: { type: String },
      initiated: { type: Boolean, default: false },
      initiatedAt: { type: Date },

      fetchedStatus: { type: Boolean, default: false },
      transactions: [],
    },

    //salary transation
    salaryTransaction: {
      type: Array,
      default: [],
    },

    salaryDueDate: {
      type: Object,
      default: {},
    },

    salaryDateFlag: { type: Boolean, default: false },



    breHistory: {
      brePulled: { type: Boolean, default: false },
      brePulledAt: { type: Date },
      breStatus: {
        type: String,
        enum: [
          "PENDING",
          "INITIATED",
          "APPROVED",
          "REJECTED",
          "PROCEED TO BANK",
        ],
        default: "PENDING",
      },

      bsaInitiated: { type: Boolean, default: false },
      bsaInitiatedAt: { type: Date },
      bsaStatus: {
        type: String,
        enum: [
          "PENDING",
          "INITIATED",
          "CONSENT",
          "FIREQUEST",
          "CALLBACK",
          "PROCESSING",
          "COMPLETED",
        ],
        default: "PENDING",
      },

      bsaBrePulled: { type: Boolean, default: false },
      bsaBrePulledAt: { type: Date },
      bsaBreStatus: {
        type: String,
        enum: [
          "PENDING",
          "INITIATED",
          "APPROVED",
          "REJECTED",
          "PROCEED TO BANK",
        ],
        default: "PENDING",
      },

      manullyExtractedBankStatementFlag: { type: Boolean, default: false },
      manullyExtractedBankStatementAt: { type: Date },
      manullyExtractedBankStatementBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
      // manullyExtractedBankStatement: { type: Object },

      manullyProcessedBankBREPull: { type: Boolean, default: false },
      manullyProcessedBankBREPulledAt: { type: Date },
      manuallyBreStatus: {
        type: String,
        enum: [
          "PENDING",
          "INITIATED",
          "APPROVED",
          "REJECTED",
          "PROCEED TO BANK",
        ],
        default: "PENDING",
      },
    },

    finfactor: {
      custId: String,
      consentHandleId: String,
      fiInitiatedAt: Date,

      consentId: String,
      dateTimeRangeFrom: String,
      dateTimeRangeTo: String,
      consentRequestedAt: Date,

      sessionId: String,
      fiRequestedAt: Date,

      transactions: [],
      fiFetchedAt: Date,
    },

    externalApiResponse: { type: Object },
    externalApiResponseErr: { type: Object },

    // Auto-Disbursement Tracking
    autoDisbursement: {
      triggered: { type: Boolean, default: false },
      triggeredBy: { type: String }, // "BRE_AUTO", "BRE_REPROCESS", "SYSTEM"
      triggeredAt: { type: Date },
      verificationResult: { type: Schema.Types.Mixed }, // Full dual-verify result
      error: { type: String },
    },

    //delete
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

// ===== Indexes =====

// 1. Main list query optimization (MOST IMPORTANT)
applicationSchema.index({
  isDeleted: 1,
  customerId: 1,
  status: 1,
  createdAt: -1,
});

// 2. Search optimization - exact matches (HIGH PRIORITY)
applicationSchema.index({ loanNumber: 1, isDeleted: 1 });
applicationSchema.index({ applicationNumber: 1, isDeleted: 1 });

// 3. Customer filtering (ESSENTIAL)
applicationSchema.index({ customerId: 1, isDeleted: 1, createdAt: -1 });

// 4. Status-based filtering with sort
applicationSchema.index({ isDeleted: 1, status: 1, createdAt: -1 });

// 5. Priority filtering with sort
applicationSchema.index({ isDeleted: 1, priority: 1, createdAt: -1 });

// 6. Date range filtering
applicationSchema.index({ isDeleted: 1, createdAt: -1 });

// ============ KEEP THESE USEFUL ONES ============

// Assignment queries (keep as-is)
applicationSchema.index({ assignedTo: 1, status: 1, createdAt: -1 });

// Risk-based (useful for other features)
applicationSchema.index({ cibilScore: -1, status: 1 });
applicationSchema.index({ riskCategory: 1, status: 1 });

// Disbursement (useful for other features)
applicationSchema.index({ disbursementStatus: 1, status: 1 });
applicationSchema.index({ disbursementDate: -1 });

// Replace existing text search with this:
applicationSchema.index(
  {
    loanNumber: "text",
    applicationNumber: "text",
  },
  {
    weights: {
      loanNumber: 10,
      applicationNumber: 8,
    },
  },
);

export const ApplicationModel = model("Application", applicationSchema);
