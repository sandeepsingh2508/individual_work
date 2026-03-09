import mongoose from "mongoose";

const contactFlagSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
      enum: [
        "SELF_REFERENCE",
        "CROSS_BORROWER_REFERENCE",
        "REFERENCE_IS_BORROWER",
        "FRAUD_RING_DETECTED",
        "BLACKLIST_MATCH",
        "HIGH_VOLUME_REFERENCE",
        "NAME_MISMATCH",
        "DEFAULTER_REFERENCE",
        "DUPLICATE_REFERENCE",
      ],
    },
    severity: {
      type: String,
      enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
      required: true,
    },
    score: { type: Number, required: true },
    description: String,
    relatedCustomerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer" },
    relatedPhone: String,
  },
  { _id: false }
);

const analyzedContactSchema = new mongoose.Schema(
  {
    name: String,
    phone: { type: String, required: true },
    relationship: String,
    riskScore: { type: Number, default: 0 },
    flags: [contactFlagSchema],
  },
  { _id: false }
);

const contactFraudSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Application",
      index: true,
    },

    overallRiskScore: { type: Number, default: 0, min: 0, max: 100 },
    riskLevel: {
      type: String,
      enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
      default: "LOW",
    },

    contacts: [analyzedContactSchema],

    networkAnalysis: {
      connectedBorrowers: { type: Number, default: 0 },
      ringDetected: { type: Boolean, default: false },
      ringPath: [String], // customer IDs in the ring
      sharedContacts: { type: Number, default: 0 },
      defaulterConnections: { type: Number, default: 0 },
    },

    checkedAt: { type: Date, default: Date.now },
    checkedBy: { type: String, default: "system" },
  },
  { timestamps: true }
);

contactFraudSchema.index({ customerId: 1, createdAt: -1 });
contactFraudSchema.index({ overallRiskScore: -1 });
contactFraudSchema.index({ riskLevel: 1 });

export const ContactFraudModel = mongoose.model("ContactFraud", contactFraudSchema);
