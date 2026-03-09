import mongoose, { Schema } from "mongoose";



const manualPanVerifySchema = new Schema(
    {
        panNumber: { type: String },
        isVerified: { type: Boolean, default: false },
        panDoc: { type: Schema.Types.ObjectId, ref: "Document" },
        verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        verifiedAt: { type: Date },
        reason: { type: String },

    },
    { _id: false }
);


const manualAadhaarVerifySchema = new Schema(
    {
        aadhaarNumber: { type: String },
        isVerified: { type: Boolean, default: false },
        verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        verifiedAt: { type: Date },
        reason: { type: String },
        aadhaarFrontDoc: { type: Schema.Types.ObjectId, ref: "Document" },
        aadhaarBackDoc: { type: Schema.Types.ObjectId, ref: "Document" },
    },
    {
        _id: false
    }
)


const manualFaceVerifySchema = new Schema(
    {
        isVerified: { type: Boolean, default: false },
        verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        verifiedAt: { type: Date },
        reason: { type: String },
        faceDoc: { type: Schema.Types.ObjectId, ref: "Document" },
    },
    {
        _id: false
    }
);

const manualBankVerifySchema = new Schema(
    {
        bankName: { type: String },
        accountNumber: { type: String },
        ifscCode: { type: String },
        accountHolderName: { type: String },
        isVerified: { type: Boolean, default: false },
        verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        verifiedAt: { type: Date },
        reason: { type: String },
        bankDoc: { type: Schema.Types.ObjectId, ref: "Document" },
    },
    {
        _id: false
    }
);


// Define customer schema
const CustomerSchema = new Schema(
    {
        // _id: { type: Schema.Types.ObjectId, auto: true },
        customerUniqueId: { type: String, sparse: true, index: true, trim: true }, // e.g., "CUST2024000001"


        //razorpayCustomerId
        razorpayCustomerId: { type: String },
        // Personal Information
        firstName: {
            type: String,
            set: v => v?.toLowerCase()
        },
        lastName: {
            type: String,
            set: v => v?.toLowerCase()
        },
        fullName: {
            type: String,
            set: v => v?.toLowerCase()
        },
        dateOfBirth: { type: Date, },
        age: { type: Number, },
        gender: {
            type: String,
            enum: ["MALE", "FEMALE", "OTHER"],
            set: v => v?.toUpperCase()
        },
        state: {
            type: String,
            set: v => v?.toLowerCase()
        },
        maritalStatus: {
            type: String,
            enum: ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"],
            set: v => v?.toUpperCase()
        },




        googleId: { type: String },
        gmailProfileImage: { type: String },
        truecallerId: { type: String },  // Truecaller user ID
        truecallerRequestId: { type: String, index: true },  // For verify API lookup
        authProvider: { type: String, default: "byOTP", enum: ["byOTP", "google", "truecaller"] },

        role: { type: String, default: "CUSTOMER" },
        // Contact Information
        mobile: {
            type: String,
            unique: true,
            sparse: true,
            index: true,
            // validate: {
            //     validator: function (v) {
            //         // Must be exactly 10 digits, only 0–9 allowed  
            //         return /^[0-9]{10}$/.test(v);
            //     },
            //     message: "Mobile number must be 10 digits (0–9 only)."
            // }
        },
        profile: { type: Schema.Types.ObjectId, ref: "Document" },
        isMobileVerified: { type: Boolean, default: false },
        mobileVerifiedAt: { type: Date },
        mobileOTP: { type: String },
        mobileOTPExpiry: { type: Date },
        mobileOTPAttempts: { type: Number, default: 0 },      // Security: Track OTP verification attempts
        mobileOTPLockedUntil: { type: Date },                 // Security: Lock OTP after too many failures
        points: { type: Number, default: 0 },
        requestedLoanAmount: { type: Number, default: 0 },
        alternateMobile: String,
        email: {
            type: String, sparse: true, index: true,
            set: v => v?.toLowerCase()
        },
        isEmailVerified: { type: Boolean, default: false },
        emailVerifiedAt: { type: Date },
        emailOTP: { type: String },
        emailOTPExpiry: { type: Date },
        emailOTPAttempts: { type: Number, default: 0 },       // Security: Track OTP verification attempts
        emailOTPLockedUntil: { type: Date },                  // Security: Lock OTP after too many failures
        // loan :{ type: Schema.Types.ObjectId, ref: "Loan" },
        whatsappNumber: String,

        // Identity Documents
        panCard: { type: String, unique: true, sparse: true, },
        isPanVerify: { type: Boolean, default: false },
        panResponse: { type: Object },

        aadhaarNumber: { type: String, unique: true, sparse: true, },
        isAadhaarVerify: { type: Boolean, default: false },
        aadhaarResponse: { type: Object },
        aadhaarImage: { type: String },
        aadhaarReferenceId: String,


        drivingLicense: String,
        voterId: String,
        passport: String,


        // Address
        currentAddress: {
            line1: { type: String, default: "" },
            line2: { type: String, default: "" },
            city: { type: String, default: "" },
            country: { type: String, default: "" },
            state: { type: String, default: "" },
            pincode: { type: String, default: "" },
            landmark: { type: String, default: "" },
            yearsAtAddress: { type: Number, default: 0 },
            fullAddress: { type: String, default: "" },
            residenceType: {
                type: String,
                enum: ["OWNED", "RENTED", "PARENTAL"],
                set: v => v?.toUpperCase()
            },
            coordinates: {
                type: { type: String, enum: ["Point"], default: "Point" },
                coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
            },
        },
        permanentAddress: {
            line1: { type: String, default: "" },
            line2: { type: String, default: "" },
            city: { type: String, default: "" },
            state: { type: String, default: "" },
            pincode: { type: String, default: "" },
            landmark: { type: String, default: "" },
            yearsAtAddress: { type: Number, default: 0 },
            residenceType: { type: String, enum: ["Owned", "Rented", "Parental"] },
            coordinates: {
                type: { type: String, enum: ["Point"], default: "Point" },
                coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
            },
        }, // Same structure as currentAddress

        // Employment Information
        employmentType: {
            type: String,
            enum: ["SALARIED", "SELF-EMPLOYED", "UNEMPLOYED", "STUDENT", "RETIRED"],
            set: v => v?.toUpperCase()
        },
        companyName: {
            type: String,
            set: v => v?.toLowerCase()
        },
        designation: { type: String, },
        monthlyIncome: { type: Number, },
        salaryMode: {
            type: String,
            enum: ["CASH", "BANK_TRANSFER", "CHEQUE"],
            set: v => v?.toUpperCase()
        }, // 'Cash' | 'Bank Transfer' | 'Cheque'
        salaryCreditDate: { type: Number },
        // workExperienceMonths: { type: Number },
        workExperienceYears: { type: Number },
        officeAddress: {
            line1: String,
            line2: String,
            city: { type: String, },
            state: { type: String, },
            pincode: { type: String, },
            landmark: String,
            yearsAtAddress: Number,
            residenceType: {
                type: String,
                enum: ["OWNED", "RENTED", "PARENTAL"],
                set: v => v?.toUpperCase()
            },
            coordinates: {
                type: { type: String, enum: ["Point"], default: "Point" },
                coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
            },
        }, // Same structure as currentAddress
        previousEmployers: [
            {
                companyName: String,
                designation: String,
                from: Date,
                to: Date,
                reasonForLeaving: String,
            },
        ],

        // Banking Information
        banks: [
            {
                bankName: String,
                accountNumber: String,
                ifscCode: String,
                accountHolderName: String,
                accountType: String,
                isPrimary: Boolean,
                pennyDropStatus: {
                    type: String,
                    enum: ["PENDING", "VERIFIED", "FAILED"],
                    default: "PENDING"
                },
                pennyDropDate: Date,
                pennyDropRes: { type: Object },
                manualVerify: { type: Boolean, default: false },
                documentId: { type: Schema.Types.ObjectId, ref: "Document" },
                // Razorpay Payout fields
                razorpayContactId: { type: String },
                razorpayFundAccountId: { type: String },
                razorpayFundAccountStatus: {
                    type: String,
                    enum: ["PENDING", "CREATED", "FAILED"],
                    default: "PENDING"
                },
                razorpayFundAccountCreatedAt: { type: Date },
            },
        ],

        manualPanVerify: manualPanVerifySchema,
        manualAadhaarVerify: manualAadhaarVerifySchema,
        manualFaceVerify: manualFaceVerifySchema,
        manualBankVerify: manualBankVerifySchema,

        // Credit Information
        cibilScore: { type: Number, index: true },
        cibilLastPulledAt: Date,
        cibilHistory: [
            {
                score: Number,
                pulledAt: Date,
                reportId: String,
                source: String, // 'CIBIL' | 'EXPERIAN' | 'EQUIFAX' | 'CRIF'
            },
        ],
        bureauDefaults: Number,
        totalCreditAccounts: Number,
        totalOutstanding: Number,

        // brePulled: { type: Boolean, default: false },
        // finFactorPulled: { type: Boolean, default: false },
        breRejectPullAfter: { type: Date },
        breLastPulledAt: { type: Date },

        // References
        references: [
            {
                name: {
                    type: String,
                    set: v => v?.toLowerCase()
                },
                mobile: String,
                relationship: String, // 'Friend' | 'Family' | 'Colleague' | 'Relative'
                verified: { type: Boolean, default: false },
                verifiedAt: Date,
            },
        ],

        // Risk Assessment
        riskCategory: { type: String, enum: ["LOW", "MEDIUM", "HIGH"], default: "LOW", index: true },
        riskScore: { type: Number, index: true },
        riskFactors: [
            {
                factor: String,
                severity: String,
                score: Number,
                note: {}

            },
        ],
        fraudScore: Number,
        fraudFlags: [String],

        // KYC Status
        kycStatus: { type: String, enum: ["PENDING", "SUCCESS"], default: "PENDING", index: true },
        kycCompletedAt: Date,
        kycVerifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        faceMatchScore: Number,                   // Face match confidence score (0-100)
        faceMatchVerifiedAt: Date,                // When face match was verified

        // Relationship with NBFC
        customerSince: Date,
        totalApplications: { type: Number, index: true },
        totalLoans: { type: Number, index: true },
        totalDisbursed: Number,
        totalRepaid: Number,
        activeLoanCount: {
            type: Number,
            default: 0,
        },
        closedLoans: Number,
        defaultedLoans: Number,
        customerTier: String, // 'New' | 'Silver' | 'Gold' | 'Platinum'
        lifetimeValue: Number,

        // brecheck: {
        //     brePulled: { type: Boolean, default: false },
        //     brePulledAt: { type: Date },
        //     bsaToBrePulled: { type: Boolean, default: false },
        //     bsaToBrePulledAt: { type: Date },
        //     breStatus: { type: String },
        //     breRejectPullAfter: { type: Date },
        //     bspToBrePulled: { type: Boolean, default: false },
        //     bspToBrePulledAt: { type: Date },
        // },
        //E-sign details
        eSign: {
            client_id: { type: String },
            url: { type: String },
            documentUrl: { type: String },
            signDocument: {
                bucket: String,
                key: String
            },
            status: {
                type: String,
                enum: ["PENDING", "PROCESSING", "SUCCESS"],
                default: "PENDING"
            },
            initializeRes: { type: Object },
            uploadRes: { type: Object },
            callbackRes: { type: Object },
            signRes: { type: Object }

        },
        //finfactor
        bsaStatus: {
            type: String,
            enum: ["PENDING", "INITIATED", "PROCESSED", "COMPLETED", "REJECTED", "FAILED"],
            // default: "PENDING"
        },
        bankStatementPdf: {
            isUploaded: { type: Boolean, default: false },
            pdfKey: { type: String },
        },
        bsaStatusUpdatedAt: Date,
        // bsaInitiated: { type: Boolean, default: false },
        // finfactor: {
        //     custId: String,
        //     consentHandleId: String,
        //     fiInitiatedAt: Date,

        //     consentId: String,
        //     dateTimeRangeFrom: String,
        //     dateTimeRangeTo: String,
        //     consentRequestedAt: Date,

        //     sessionId: String,
        //     fiRequestedAt: Date,

        //     transactions: [],
        //     fiFetchedAt: Date,

        //     status: { type: String, enum: ["PENDING", "INITIATED", "CONSENT", "FIREQUEST", "CALLBACK", "PROCESSING", "COMPLETED"], default: "PENDING" }

        //     // consentRequest: Object,
        //     // fiFetchedStatus: String,
        //     // finfactorResponse: Object,
        //     // consentCreatedAt: Date,
        //     // fiFetchedAt: Date,
        //     // fiData: Object,
        //     // error: { type: Object },
        // },

        // Preferences
        preferredLanguage: String,
        preferredContactTime: String,
        communicationPreferences: {
            sms: Boolean,
            email: Boolean,
            whatsapp: Boolean,
            call: Boolean,
        },
        digilocker_client_id: { type: String },
        digilocker_request_id: { type: String },
        digilocker_auth_status: { type: String, enum: ["PENDING", "COMPLETED", "FAILED", "EXPIRED"] },
        digilocker_auth_initiated_at: { type: Date },
        digilocker_verified_at: { type: Date },
        digilocker_provider: { type: String },

        // Contact Validation Fields (Aadhaar Hash Comparison) - Phase 1
        aadhaarMobile: { type: String }, // Aadhaar-registered mobile (if different from primary)
        aadhaarEmail: { type: String }, // Aadhaar-registered email (if different from primary)
        aadhaarMobileVerified: { type: Boolean, default: false },
        aadhaarEmailVerified: { type: Boolean, default: false },
        contactMatchesAadhaar: { type: Boolean }, // true if mobile matches Aadhaar hash
        contactVerificationStatus: {
            type: String,
            enum: ["PENDING", "VERIFIED", "VERIFIED_WITH_ADDITIONAL_DETAILS", "MISMATCH_PENDING_DETAILS", "MISMATCH_UNRESOLVED", "MISMATCH_DETECTED"],
            default: "PENDING"
        },
        contactMismatchReason: { type: String }, // Why mobile doesn't match
        contactMismatchReasonDetails: { type: String }, // Additional explanation
        // aadhaarResponse: {
        //     mobile_hash: { type: String }, // SHA256 hash from Aadhaar API
        //     email_hash: { type: String }   // SHA256 hash from Aadhaar API
        // },

        // Photo Validation Fields - Phase 2
        aadhaarPhotoUrl: { type: String }, // S3 URL of extracted Aadhaar photo
        faceMatchScore: { type: Number }, // Face match score (0-100)
        faceMatchVerifiedAt: { type: Date }, // When face match was performed

        // Address Validation Fields - Phase 3
        aadhaarAddress: {
            house: { type: String },
            street: { type: String },
            landmark: { type: String },
            district: { type: String },
            state: { type: String },
            pincode: { type: Number },
            vtc: { type: String }, // Village/Town/City
            postOffice: { type: String },
            subdistrict: { type: String },
            country: { type: String }
        },
        addressMatchesAadhaar: { type: Boolean }, // Does current address match Aadhaar
        pincodeServiceable: { type: Boolean }, // Is Aadhaar pincode serviceable

        // Tracking & Audit Fields - Phase 4
        aadhaarReferenceId: { type: String }, // Reference ID from KYC API
        aadhaarShareCode: { type: String }, // Aadhaar share code
        aadhaarCareOf: { type: String }, // Father's/Husband's name from Aadhaar
        aadhaarVerificationDate: { type: Date }, // When Aadhaar was verified
        aadhaarApiProvider: { type: String, enum: ["SANDBOX", "DIGILOCKER", "SUREPASS"] }, // Which API was used
        isDuplicateAadhaar: { type: Boolean, default: false }, // Flag if Aadhaar used by multiple customers
        duplicateAadhaarCustomerIds: [{ type: Schema.Types.ObjectId, ref: "Customer" }], // IDs of other customers with same Aadhaar

        refreshToken: { type: String },
        tokenBlockedAt: { type: Date },
        // Status
        isActive: { type: Boolean, default: true, index: true },
        isBlocked: { type: Boolean, default: false, index: true },
        blockReason: { type: String },
        blockedAt: { type: Date },
        blockedBy: { type: Schema.Types.ObjectId, ref: "User" },

        // Metadata
        createdAt: { type: Date, index: true },
        updatedAt: Date,
        createdBy: { type: Schema.Types.ObjectId, ref: "User" },
        branch: { type: String, index: true },
        utm: {
            source: String,
            medium: String,
            campaign: String,
            referrer: String,
        },
        ipAddress: String,
        deviceFingerprint: String,
        razorpayCallbackData: { type: Object },
        razorpayCallbackReceivedAt: { type: Date },
        isBasicDetailsFilled: { type: Boolean, default: false },
        isKycDetailsFilled: { type: Boolean, default: false },
        isBankDetailsFilled: { type: Boolean, default: false },
        isSubmit: { type: Boolean, default: false },
        // isEmploymentDetailsFilled: { type: Boolean, default: false },
        // isVerificationDetailsFilled: { type: Boolean, default: false },
        bankAggregatorCallbackData: { type: Object },
        bankAggregatorCallbackReceivedAt: { type: Date },
        eSignCallback: { type: Object },

        externalApiResponse: { type: Object },
        externalApiResponseErr: { type: Object },
        remark: { type: String },

        // Reapply Eligibility - For customers who have completed a loan and want to apply again
        reapply: {
            isEligible: { type: Boolean, default: false },
            approvedBy: { type: Schema.Types.ObjectId, ref: "User" },
            approvedAt: { type: Date },
            approvalRemarks: { type: String },
            approvalType: {
                type: String,
                enum: ["AUTO", "ADMIN", "CREDIT_MANAGER"],
                default: null
            },
            lastLoanClosedAt: { type: Date },
            lastLoanId: { type: Schema.Types.ObjectId, ref: "Loan" },
            totalLoansCompleted: { type: Number, default: 0 },
            reapplyRequestedAt: { type: Date },
            reapplyCount: { type: Number, default: 0 },


            //delete
            isDeleted: { type: Boolean, default: false, index: true },
            deletedAt: { type: Date },
            deletedBy: { type: Schema.Types.ObjectId, ref: "User" },
        },
        isDummy: { type: Boolean, default: false },

        //delete
        isDeleted: { type: Boolean, default: false, index: true },
        deletedAt: { type: Date },
        deletedBy: { type: Schema.Types.ObjectId, ref: "User" },


    },
    { timestamps: true }
);




// 1. Essential exact search indexes (HIGHEST PRIORITY)
CustomerSchema.index({ mobile: 1 }); // For mobile number search
// CustomerSchema.index({ email: 1 }); // For email search  
CustomerSchema.index({ customerUniqueId: 1 }); // If you have this field
CustomerSchema.index({ applicationNumber: 1 }); // If you have this field
// CustomerSchema.index({ fullName: 1 }); // For name search
// CustomerSchema.index({ firstName: 1 }); // For exact first name search
// CustomerSchema.index({ lastName: 1 }); // For exact last name search



// 2. Identity verification (HIGH PRIORITY)
CustomerSchema.index({ panCard: 1 });
CustomerSchema.index({ aadhaarNumber: 1 });

// ============ KEEP THESE BUSINESS-CRITICAL INDEXES ============

// KYC and status management
CustomerSchema.index({ isActive: 1, kycStatus: 1, cibilScore: -1 });
CustomerSchema.index({ kycStatus: 1, createdAt: -1 });

// Risk and credit assessment
CustomerSchema.index({ riskCategory: 1, cibilScore: -1 });
CustomerSchema.index({ employmentType: 1, monthlyIncome: -1 });

// Location-based queries
CustomerSchema.index({ "currentAddress.state": 1, "currentAddress.city": 1 });
CustomerSchema.index({ "currentAddress.coordinates": "2dsphere" });

// Business workflow
CustomerSchema.index({ branch: 1, customerTier: 1 });
CustomerSchema.index({ bsaStatus: 1, createdAt: -1 });
CustomerSchema.index({ activeLoanCount: -1, isActive: 1 });

// Security and compliance
CustomerSchema.index({ isBlocked: 1, blockedAt: -1 });
CustomerSchema.index({ mobile: 1, mobileOTPExpiry: 1 });

// Application completion tracking
CustomerSchema.index({ isSubmit: 1, createdAt: -1 });
CustomerSchema.index({ isBasicDetailsFilled: 1, isKycDetailsFilled: 1, isBankDetailsFilled: 1 });

// Reapply functionality
CustomerSchema.index({ "reapply.isEligible": 1, "reapply.approvedAt": -1 });

// General sorting
CustomerSchema.index({ createdAt: -1 });

// ============ OPTIMIZED TEXT SEARCH ============

// CustomerSchema.index({
//     fullName: "text",
//     email: "text",
//     mobile: "text",
//     customerUniqueId: "text"
// }, {
//     weights: {
//         mobile: 10,
//         customerUniqueId: 8,
//         fullName: 6,
//         email: 4
//     },
//     name: "customer_text_search"
// });

CustomerSchema.index({
    // fullName: "text",
    // email: "text",
    mobile: "text",
    customerUniqueId: "text",
    applicationNumber: "text",
    // lastName: "text",
    // firstName: "text"
}, {
    weights: {
        mobile: 10,
        customerUniqueId: 8,
        applicationNumber: 9,
        // fullName: 7,
        // email: 8,
        // lastName: 9,
        // firstName: 10
    },
    name: "customer_text_search"
});

// Search optimization
CustomerSchema.index({ fullName: "text", mobile: "text", email: "text", customerUniqueId: "text" });


export const CustomerModel = mongoose.model("Customer", CustomerSchema);
