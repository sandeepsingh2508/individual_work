import { ApplicationModel } from "../model/applicationModel.js";
import { CustomerModel } from "../model/customerModel.js";
import mongoose from "mongoose";
import { LoanModel } from "../model/loanModel.js";
import { uploadToS3, s3Client, getAuthenticatedUrl } from "../services/s3BucketService.js";
import { PaymentModel } from "../model/paymentModel.js";
import { sanitizeCustomer } from "../utils/sanitizePII.js";
import { PayinModel } from "../model/payinModel.js";

//  Update Customer
export const updateCustomer = async (req, res) => {
  try {
    const { id } = req.params;

    // Validate MongoDB ObjectId
    if (!id?.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({ success: false, message: "Invalid customer ID" });
    }

    // Allowed fields for update
    const allowedFields = [
      "firstName", "lastName", "fullName", "dateOfBirth", "age", "gender", "maritalStatus",
      "mobile", "isMobileVerified", "mobileVerifiedAt", "mobileOTP", "mobileOTPExpiry",
      "alternateMobile", "email", "whatsappNumber",
      "panCard", "aadhaarNumber", "drivingLicense", "voterId", "passport",
      "currentAddress", "permanentAddress",
      "employmentType", "companyName", "designation", "monthlyIncome", "salaryMode",
      "salaryCreditDate", "workExperienceYears", "officeAddress", "previousEmployers",
      "banks", "cibilScore", "cibilLastPulledAt", "cibilHistory", "bureauDefaults",
      "totalCreditAccounts", "totalOutstanding", "references", "riskCategory", "riskScore",
      "riskFactors", "fraudScore", "fraudFlags", "kycStatus", "kycCompletedAt",
      "kycVerifiedBy", "faceMatchScore", "totalApplications", "totalLoans", "totalDisbursed",
      "totalRepaid", "activeLoans", "closedLoans", "defaultedLoans", "customerTier",
      "lifetimeValue", "preferredLanguage", "preferredContactTime", "communicationPreferences",
      "isActive", "isBlocked", "blockReason", "blockedAt", "blockedBy", "branch", "utm", "isVerificationDetailsFilled", "isEmploymentDetailsFilled", "isBasicDetailsFilled"
    ];

    // Filter data - MongoDB validator handle karega enum validation
    const filteredData = {};
    for (const field of allowedFields) {
      if (req.body.hasOwnProperty(field)) {
        filteredData[field] = req.body[field];
      }
    }

    // Prevent updating protected fields
    delete filteredData.customerUniqueId;
    delete filteredData._id;
    delete filteredData.createdAt;
    delete filteredData.createdBy;
    delete filteredData.refreshToken;

    // Auto-set kycCompletedAt when kycStatus is updated
    if (filteredData.kycStatus) {
      filteredData.kycCompletedAt = new Date();
    }

    // Update customer
    const customer = await CustomerModel.findByIdAndUpdate(
      id,
      { $set: filteredData },
      { new: true, runValidators: true }
    );

    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer not found" });
    }

    res.status(200).json({
      success: true,
      message: "Customer updated successfully",
      data: customer
    });

  } catch (error) {
    console.error("Error updating customer:", error);
    res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message
    });
  }
};


//  Soft Delete Customer
export const softDeleteCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    console.log("Soft delete request for customer ID:", id);

    // 1️⃣ Validate ID
    if (!id?.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({
        success: false,
        message: "Invalid customer ID",
      });
    }

    // 2️⃣ Find existing customer
    let customer = await CustomerModel.findById(id);

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    customer = sanitizeCustomer(customer);


    // 3️⃣ Check if already soft deleted
    if (customer.isBlocked || customer.isActive === false) {
      return res.status(400).json({
        success: false,
        message: "Customer is already soft deleted or blocked.",
      });
    }

    // 4️⃣ Soft delete logic
    const blockedBy = req.user ? req.user._id : null;

    customer.isActive = false;
    customer.isBlocked = true;
    customer.blockReason = reason || "Soft deleted by admin";
    customer.blockedAt = new Date();
    customer.blockedBy = blockedBy;

    await customer.save();

    // 5️⃣ Success response
    return res.status(200).json({
      success: true,
      message: "Customer soft deleted successfully.",
      data: customer,
    });
  } catch (error) {
    console.error("Error in softDeleteCustomer:", error);
    return res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message,
    });
  }
};


// export const getCustomerById = async (req, res) => {
//   try {
//     const { id } = req.params;

//     // Validate ID
//     if (!id) {
//       return res.status(400).json({
//         success: false,
//         message: "Customer ID is required.",
//       });
//     }

//     let query = { isBlocked: { $ne: true } };

//     if (mongoose.Types.ObjectId.isValid(id)) {
//       query.$or = [{ _id: id }, { customerUniqueId: id }];
//     } else {
//       query.customerUniqueId = id;
//     }

//     // Fetch customer details
//     const customer = await CustomerModel.findOne(query)
//       .select("-password -refreshToken")
//       .lean();

//     if (!customer) {
//       return res.status(404).json({
//         success: false,
//         message: "Customer not found.",
//       });
//     }

//     return res.status(200).json({
//       success: true,
//       message: "Customer details fetched successfully.",
//       data: customer,
//     });
//   } catch (error) {
//     console.error("Error fetching customer details:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Failed to fetch customer details.",
//       error: error.message,
//     });
//   }
// };

export const getCustomerById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({
        success: false,
        message: "Customer ID is required.",
      });
    }

    let query = { isBlocked: { $ne: true } };

    if (mongoose.Types.ObjectId.isValid(id)) {
      query.$or = [{ _id: id }, { customerUniqueId: id }];
    } else {
      query.customerUniqueId = id;
    }

    // ---------------- CUSTOMER ----------------
    let customer = await CustomerModel.findOne(query)
      .select("-password -refreshToken")
      .lean();

    customer = sanitizeCustomer(customer);

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found.",
      });
    }

    const customerId = customer._id;

    // ---------------- TOTAL APPLICATIONS ----------------
    const totalApplications = await ApplicationModel.countDocuments({
      customerId,
      isDeleted: { $ne: true }
    });

    // ---------------- LOAN AGGREGATION ----------------
    const loanStats = await LoanModel.aggregate([
      {
        $match: {
          customerId
        }
      },
      {
        $unwind: {
          path: "$schedule",
          preserveNullAndEmptyArrays: true
        }
      },
      {
        $group: {
          _id: "$customerId",

          // ACTIVE loans count
          activeLoanCount: {
            $sum: {
              $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0]
            }
          },

          // Total outstanding (ALL loans)
          totalOutstanding: {
            $sum: { $ifNull: ["$totalOutstanding", 0] }
          },

          // ✅ NEW: Total disbursement amount (ALL loans)
          totalDisbursementAmount: {
            $sum: { $ifNull: ["$disbursementAmount", 0] }
          },

          // ✅ TOTAL PAID AMOUNT (from schedule)
          totalPaidAmount: {
            $sum: { $ifNull: ["$schedule.paidAmount", 0] }
          }
        }
      }
    ]);

    const loanData = loanStats[0] || {
      activeLoanCount: 0,
      totalOutstanding: 0,
      totalDisbursementAmount: 0,
      totalPaidAmount: 0
    };


    // ---------------- ATTACH TO CUSTOMER ----------------
    customer.totalApplications = totalApplications;
    customer.activeLoanCount = loanData.activeLoanCount;
    customer.totalOutstanding = loanData.totalOutstanding;
    customer.totalDisbursementAmount = loanData.totalDisbursementAmount; // ✅
    customer.paidAmount = loanData.totalPaidAmount; // ✅ FINAL REQUIRED FIELD

    return res.status(200).json({
      success: true,
      message: "Customer details fetched successfully.",
      data: customer,
    });
  } catch (error) {
    console.error("Error fetching customer details:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch customer details.",
      error: error.message,
    });
  }
};


export const getCustomerByToken = async (req, res) => {
  try {
    const { _id: customerId } = req.user;

    if (!customerId) {
      return res.status(400).json({
        success: false,
        message: "Customer ID is required.",
      });
    }

    /* ---------------- FETCH CUSTOMER ---------------- */
    let customer = await CustomerModel.findOne({
      _id: customerId,
      isBlocked: { $ne: true },
    })
      .select(
        "-password -refreshToken -eSign -banks.pennyDropRes -riskFactors -previousEmployers -fraudFlags -officeAddress -permanentAddress.coordinates -currentAddress.coordinates -panResponse -aadhaarResponse -cibilHistory -externalApiResponse -externalApiResponseErr -finfactor"
      )
      .populate({
        path: "profile",
        select: "documentType s3Key status",
      })
      .lean();

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found.",
      });
    }

    customer = sanitizeCustomer(customer);

    /* ---------------- REMOVE FLAGS FROM CUSTOMER ---------------- */
    delete customer.brePulled;
    delete customer.bsaInitiated;

    /* ---------------- PROFILE IMAGE SIGNED URL ---------------- */
    if (customer.profile?.s3Key) {
      try {
        customer.profile.s3URL = await getAuthenticatedUrl(
          customer.profile.s3Key
        );
      } catch (err) {
        console.error("Presigned URL error:", err);
      }
    }

    /* ---------------- FETCH APPLICATION FLAGS ---------------- */
    const application = await ApplicationModel.findOne({
      customerId,
      status: { $ne: "DISBURSED" },
      isDeleted: { $ne: true }
    })
      .sort({ createdAt: -1 })
      .lean();

    const brePulled = application?.breHistory?.brePulled ?? false;
    const bsaInitiated = application?.breHistory?.bsaInitiated ?? false;




    // const upiAutoPayStatus = application?.upiAutoPayDetails?.status ?? false;

    console.log("application?.autopayStatus:", application?.autopayStatus);

    console.log("application?.autopayStatus:", application?.autopayStatus);

    console.log("application?.autopayStatus:", application?.autopayStatus);


    let upiAutoPayStatus = false;
    if (application?.autopayStatus === "active" || application?.autopayStatus === "authenticated") {
      upiAutoPayStatus = true

    }


    /* ---------------- FINAL RESPONSE ---------------- */
    return res.status(200).json({
      success: true,
      message: "Customer details fetched successfully.",
      data: {
        ...customer,
        brePulled,
        bsaInitiated,
        upiAutoPayStatus,

      },
    });
  } catch (error) {
    console.error("Error fetching customer details:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch customer details.",
      error: error.message,
    });
  }
};

// export const getCustomerByToken = async (req, res) => {
//   try {
//     const { role, _id: customerId } = req.user

//     if (!customerId) {
//       return res.status(400).json({
//         success: false,
//         message: "Customer ID is required.",
//       });
//     }

//     // Fetch customer details
//     const customer = await CustomerModel.findOne({
//       _id: customerId,
//       isBlocked: { $ne: true }
//     })
//       .select("-password -refreshToken -eSign -banks.pennyDropRes -riskFactors -references -previousEmployers -fraudFlags -officeAddress -permanentAddress.coordinates -currentAddress.coordinates -panResponse -aadhaarResponse -cibilHistory -externalApiResponse -finfactor")
//       .populate({ path: "profile", select: "documentType s3Key status" })
//       .lean();

//     if (!customer) {
//       return res.status(404).json({
//         success: false,
//         message: "Customer not found.",
//       });
//     }

//     // Generate presigned URL for profile image if exists
//     if (customer.profile && customer.profile.s3Key) {
//       try {
//         customer.profile.s3URL = await getAuthenticatedUrl(customer.profile.s3Key);
//       } catch (err) {
//         console.error("Error generating presigned URL for profile:", err);
//       }
//     }


//     return res.status(200).json({
//       success: true,
//       message: "Customer details fetched successfully.",
//       data: customer,
//     });
//   } catch (error) {
//     console.error("Error fetching customer details:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Failed to fetch customer details.",
//       error: error.message,
//     });
//   }
// };


export const getAllCustomers = async (req, res) => {
  try {
    const { search, riskCategory, kycStatus, page = "1", limit = "10", startDate, endDate, isBlocked } = req.query;

    const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
    const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
    const skip = (pageNumber - 1) * limitNumber;

    const query = { isActive: true };

    // isBlocked filter: "true" = blocked only, "false" = unblocked only, undefined = all
    if (isBlocked !== undefined) {
      query.isBlocked = isBlocked === "true";
    }

    //Search filter
    if (search) {
      const regex = new RegExp(search, "i"); //"i" = case-insensitive
      query.$or = [
        { fullName: regex },
        { mobile: regex },
        { panCard: regex },
        { aadhaarNumber: regex },
        { customerUniqueId: regex },
      ];
    }

    //Filter
    if (kycStatus) query.kycStatus = kycStatus

    if (riskCategory) query.riskCategory = riskCategory

    // Date range filter (Frontend sends IST dates, DB stores UTC)
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) {
        // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
        const startUTC = new Date(startDate + "T00:00:00+05:30");
        query.createdAt.$gte = startUTC;
      }
      if (endDate) {
        // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
        const endUTC = new Date(endDate + "T23:59:59.999+05:30");
        query.createdAt.$lte = endUTC;
      }
    }

    // Count total customers
    const totalCustomers = await CustomerModel.countDocuments(query);

    // Fetch customers
    const customers = await CustomerModel.find(query)
      // .select("customerUniqueId mobile panCard customerSince totalApplications cibilScore riskCategory kycStatus activeLoans")
      // .select("loan")
      .select("-refreshToken -__v")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNumber)
      .lean()


    const customerIds = customers.map((c) => c._id);

    const loans = await LoanModel.aggregate([
      {
        $match: {
          customerId: { $in: customerIds },
          // status: "ACTIVE",
        },
      },
      {
        $group: {
          _id: "$customerId",

          activeLoanCount: {
            $sum: {
              $cond: [{ $eq: ["$status", "ACTIVE"] }, 1, 0]
            }
          },

          //  totalOutstanding (ACTIVE + OVERDUE + CLOSED)
          totalOutstanding: {
            $sum: { $ifNull: ["$totalOutstanding", 0] }
          }
        },
      },
    ]);

    // Convert to map for fast lookup
    const loanCountMap = {};
    loans.forEach((item) => {
      loanCountMap[item._id.toString()] = {
        activeLoanCount: item.activeLoanCount || 0,
        totalOutstanding: item.totalOutstanding || 0
      };
    });

    //  Attach activeLoanCount to customers array 
    customers.forEach((customer) => {
      const loanData = loanCountMap[customer._id.toString()] || {
        activeLoanCount: 0,
        totalOutstanding: 0
      };

      customer.activeLoanCount = loanData.activeLoanCount;
      customer.totalOutstanding = loanData.totalOutstanding;
    });

    return res.status(200).json({
      success: true,
      message: "Customers fetched successfully.",
      pagination: {
        total: totalCustomers,
        page: pageNumber,
        limit: limitNumber,
        totalPages: Math.ceil(totalCustomers / limitNumber),
      },
      data: customers,
    });
  } catch (error) {
    console.error("Error fetching customers:", error);
    return res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message,
    });
  }
};


// export const customerOverview = async (req, res) => {
//   try {

//     // ⭐ Real active loan count from LoanModel
//     const activeLoans = await LoanModel.countDocuments({ status: "ACTIVE" });

//     const [stats] = await CustomerModel.aggregate([
//       {
//         $match: {
//           $or: [
//             { isBlocked: false },
//             { isBlocked: { $exists: false } }
//           ]
//         }
//       },
//       {
//         $group: {
//           _id: null,
//           totalCustomers: {
//             $sum: {
//               $cond: [
//                 { $and: [{ $eq: ["$isBlocked", false] }, { $eq: ["$isActive", true] }] },
//                 1,
//                 0
//               ]
//             }
//           },
//           totalKYCVerified: {
//             $sum: {
//               $cond: [{ $eq: ["$kycStatus", "SUCCESS"] }, 1, 0]
//             }
//           },

//           // removed totalBorrowers aggregation (no format change)

//           avgCibilScore: {
//             $avg: {
//               $cond: [{ $ifNull: ["$cibilScore", false] }, "$cibilScore", null]
//             }
//           },
//           totalHighRisk: {
//             $sum: {
//               $cond: [{ $eq: ["$riskCategory", "HIGH"] }, 1, 0]
//             }
//           }
//         }
//       },
//       {
//         $project: {
//           _id: 0,
//           totalCustomers: 1,
//           totalKYCVerified: 1,
//           // totalBorrowers removed but format unchanged
//           avgCibilScore: { $round: ["$avgCibilScore", 2] },
//           totalHighRisk: 1
//         }
//       }
//     ]);

//     res.status(200).json({
//       success: true,
//       message: "Customer overview statistics fetched successfully.",
//       data: stats
//         ? {
//           ...stats,
//           totalBorrowers: activeLoans  // ⭐ Added without changing format
//         }
//         : {
//           totalCustomers: 0,
//           totalKYCVerified: 0,
//           totalBorrowers: activeLoans,
//           avgCibilScore: 0,
//           totalHighRisk: 0
//         }
//     });

//   } catch (error) {
//     console.error("Error fetching customer overview:", error);
//     res.status(500).json({
//       success: false,
//       message: "Failed to fetch customer overview statistics.",
//       error: error.message
//     });
//   }
// };



export const customerOverview = async (req, res) => {
  try {
    // ⭐ Active loan count
    const activeLoans = await LoanModel.countDocuments({ status: "ACTIVE" });

    const result = await CustomerModel.aggregate([
      {
        $match: {
          $or: [
            { isBlocked: false },
            { isBlocked: { $exists: false } }
          ]
        }
      },
      {
        $group: {
          _id: null,

          totalCustomers: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$isBlocked", false] },
                    { $eq: ["$isActive", true] }
                  ]
                },
                1,
                0
              ]
            }
          },

          totalKYCVerified: {
            $sum: {
              $cond: [{ $eq: ["$kycStatus", "SUCCESS"] }, 1, 0]
            }
          },

          // ⚠️ $round remove kiya (DocumentDB unsupported)
          avgCibilScore: {
            $avg: "$cibilScore"
          },

          totalHighRisk: {
            $sum: {
              $cond: [{ $eq: ["$riskCategory", "HIGH"] }, 1, 0]
            }
          }
        }
      },
      {
        $project: {
          _id: 0,
          totalCustomers: 1,
          totalKYCVerified: 1,
          avgCibilScore: 1,
          totalHighRisk: 1
        }
      }
    ]);

    const stats = result[0] || {};

    res.status(200).json({
      success: true,
      message: "Customer overview statistics fetched successfully.",
      data: {
        totalCustomers: stats.totalCustomers || 0,
        totalKYCVerified: stats.totalKYCVerified || 0,
        totalBorrowers: activeLoans,

        // ✅ JS level rounding (safe)
        avgCibilScore: stats.avgCibilScore
          ? Number(stats.avgCibilScore.toFixed(2))
          : 0,

        totalHighRisk: stats.totalHighRisk || 0
      }
    });

  } catch (error) {
    console.error("Error fetching customer overview:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch customer overview statistics.",
      error: error.message
    });
  }
};


export const blockToken = async (req, res) => {
  try {
    const { refreshToken } = req.body; // token user ne bheja

    if (!refreshToken) {
      return res.status(400).json({ success: false, message: "Refresh token is required" });
    }

    // Check if this token exists for any user
    const user = await CustomerModel.findOne({ refreshToken });

    if (!user) {
      return res.status(404).json({ success: false, message: "Token not found or already blocked" });
    }

    // Block it by clearing from DB
    user.refreshToken = null;
    user.tokenBlockedAt = new Date();
    await user.save();

    res.status(200).json({
      success: true,
      message: "Token has been blocked successfully",
    });
  } catch (error) {
    console.error("Error blocking token:", error);
    res.status(500).json({ success: false, message: "Internal Server Error", error: error.message });
  }
};

//don't delete thi function
// export const customerDashboard = async (req, res) => {
//   try {
//     const { _id: customerId, role } = req.user;

//     // Select only relevant boolean fields
//     const customerSelect = "isBasicDetailsFilled isEmploymentDetailsFilled isVerificationDetailsFilled";
//     const applicationSelect = `
//       isSubmit
//       verificationChecklist.identityVerification.panVerified
//       verificationChecklist.identityVerification.aadhaarVerified
//       verificationChecklist.identityVerification.bankAccountVerified
//       verificationChecklist.identityVerification.agreementSigned
//       verificationChecklist.identityVerification.pdcChequesCollected
//       verificationChecklist.identityVerification.insuranceOpted
//       verificationChecklist.identityVerification.nachMandateRegistered
//       verificationChecklist.identityVerification.faceMatchDone
//     `;

//     // Fetch latest (non-submitted) application and customer data
//     const [application, customer] = await Promise.all([
//       ApplicationModel.findOne({ customerId, isSubmit: false }).select(applicationSelect).sort({ createdAt: -1 }),
//       CustomerModel.findById(customerId).select(customerSelect)
//     ]);

//     if (!customer && !application) {
//       return res.status(404).json({
//         success: false,
//         message: "No data found for this customer.",
//       });
//     }

//     // --------------------------
//     // ✅ Combine all boolean fields
//     // --------------------------
//     const booleanData = {
//       customerDetails: {
//         isBasicDetailsFilled: customer?.isBasicDetailsFilled || false,
//         isEmploymentDetailsFilled: customer?.isEmploymentDetailsFilled || false,
//         isVerificationDetailsFilled: customer?.isVerificationDetailsFilled || false,
//       },
//       identityVerification: {
//         panVerified: application?.verificationChecklist?.identityVerification?.panVerified || false,
//         aadhaarVerified: application?.verificationChecklist?.identityVerification?.aadhaarVerified || false,
//         bankAccountVerified: application?.verificationChecklist?.identityVerification?.bankAccountVerified || false,
//         agreementSigned: application?.verificationChecklist?.identityVerification?.agreementSigned || false,
//         pdcChequesCollected: application?.verificationChecklist?.identityVerification?.pdcChequesCollected || false,
//         insuranceOpted: application?.verificationChecklist?.identityVerification?.insuranceOpted || false,
//         nachMandateRegistered: application?.verificationChecklist?.identityVerification?.nachMandateRegistered || false,
//         faceMatchDone: application?.verificationChecklist?.identityVerification?.faceMatchDone || false,
//       },
//       isSubmit: application?.isSubmit || false,
//     };

//     // --------------------------
//     // ✅ Calculate percentages
//     // --------------------------

//     // Customer progress
//     const customerBooleans = Object.values(booleanData.customerDetails);
//     const customerCompleted = customerBooleans.filter(Boolean).length;
//     const customerPercentage = Math.round((customerCompleted / customerBooleans.length) * 100);

//     // Application verification progress
//     const appBooleans = Object.values(booleanData.identityVerification);
//     const appCompleted = appBooleans.filter(Boolean).length;
//     const appPercentage = Math.round((appCompleted / appBooleans.length) * 100);

//     // Overall progress (customer + application)
//     const totalBooleans = [...customerBooleans, ...appBooleans];
//     const totalCompleted = totalBooleans.filter(Boolean).length;
//     const totalPercentage = Math.round((totalCompleted / totalBooleans.length) * 100);

//     // --------------------------
//     // ✅ Final response structure
//     // --------------------------
//     return res.status(200).json({
//       success: true,
//       message: "Customer dashboard data fetched successfully.",
//       data: {
//         customerId,
//         isSubmit: booleanData.isSubmit,
//         // booleans: booleanData,
//         ...booleanData,
//         progress: {
//           customerDetailsPercentage: customerPercentage,
//           applicationVerificationPercentage: appPercentage,
//           totalCompletionPercentage: totalPercentage,
//         },
//       },
//     });
//   } catch (error) {
//     console.error("❌ Error in customerDashboard:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Internal server error.",
//       error: error.message,
//     });
//   }
// };


// export const customerDashboard = async (req, res) => {
//   try {
//     const { _id: customerId, role } = req.user;

//     // Select only relevant boolean fields
//     const customerSelect = "isBasicDetailsFilled isEmploymentDetailsFilled isVerificationDetailsFilled";
//     const applicationSelect = `
//       isSubmit
//       applicationNumber
//       verificationChecklist.identityVerification.panVerified
//       verificationChecklist.identityVerification.aadhaarVerified
//       verificationChecklist.identityVerification.bankAccountVerified
//       verificationChecklist.identityVerification.agreementSigned
//       verificationChecklist.identityVerification.pdcChequesCollected
//       verificationChecklist.identityVerification.insuranceOpted
//       verificationChecklist.identityVerification.nachMandateRegistered
//       verificationChecklist.identityVerification.faceMatchDone
//     `;

//     // Fetch latest (non-submitted) application and customer data
//     const [application, customer] = await Promise.all([
//       ApplicationModel.findOne({ customerId, isSubmit: false })
//         .select(applicationSelect)
//         .sort({ createdAt: -1 }),
//       CustomerModel.findById(customerId).select(customerSelect),
//     ]);

//     if (!customer && !application) {
//       return res.status(404).json({
//         success: false,
//         message: "No data found for this customer.",
//       });
//     }

//     // --------------------------
//     // ✅ Determine old application status
//     // --------------------------
//     let oldApplication = false;
//     let oldApplicationNumber = null;

//     if (application) {
//       oldApplication = true;
//       oldApplicationNumber = application.applicationNumber || null;
//     }

//     // --------------------------
//     // ✅ Combine all boolean fields
//     // --------------------------
//     const booleanData = {
//       customerDetails: {
//         isBasicDetailsFilled: customer?.isBasicDetailsFilled || false,
//         isEmploymentDetailsFilled: customer?.isEmploymentDetailsFilled || false,
//         isVerificationDetailsFilled: customer?.isVerificationDetailsFilled || false,
//       },
//       identityVerification: {
//         panVerified: application?.verificationChecklist?.identityVerification?.panVerified || false,
//         aadhaarVerified: application?.verificationChecklist?.identityVerification?.aadhaarVerified || false,
//         bankAccountVerified: application?.verificationChecklist?.identityVerification?.bankAccountVerified || false,
//         agreementSigned: application?.verificationChecklist?.identityVerification?.agreementSigned || false,
//         pdcChequesCollected: application?.verificationChecklist?.identityVerification?.pdcChequesCollected || false,
//         insuranceOpted: application?.verificationChecklist?.identityVerification?.insuranceOpted || false,
//         nachMandateRegistered: application?.verificationChecklist?.identityVerification?.nachMandateRegistered || false,
//         faceMatchDone: application?.verificationChecklist?.identityVerification?.faceMatchDone || false,
//       },
//       isSubmit: application?.isSubmit || false,
//     };

//     // --------------------------
//     // ✅ Calculate percentages
//     // --------------------------
//     const customerBooleans = Object.values(booleanData.customerDetails);
//     const customerCompleted = customerBooleans.filter(Boolean).length;
//     const customerPercentage = Math.round((customerCompleted / customerBooleans.length) * 100);

//     const appBooleans = Object.values(booleanData.identityVerification);
//     const appCompleted = appBooleans.filter(Boolean).length;
//     const appPercentage = Math.round((appCompleted / appBooleans.length) * 100);

//     const totalBooleans = [...customerBooleans, ...appBooleans];
//     const totalCompleted = totalBooleans.filter(Boolean).length;
//     const totalPercentage = Math.round((totalCompleted / totalBooleans.length) * 100);

//     // --------------------------
//     // ✅ Final response structure
//     // --------------------------
//     return res.status(200).json({
//       success: true,
//       message: "Customer dashboard data fetched successfully.",
//       data: {
//         customerId,
//         oldApplication,
//         oldApplicationNumber,
//         isSubmit: booleanData.isSubmit,
//         ...booleanData,
//         progress: {
//           customerDetailsPercentage: customerPercentage,
//           applicationVerificationPercentage: appPercentage,
//           totalCompletionPercentage: totalPercentage,
//         },
//       },
//     });
//   } catch (error) {
//     console.error("❌ Error in customerDashboard:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Internal server error.",
//       error: error.message,
//     });
//   }
// };



// export const customerDashboard = async (req, res) => {
//   try {
//     const { _id: customerId } = req.user;

//     const customerSelect =
//       "isBasicDetailsFilled isEmploymentDetailsFilled isVerificationDetailsFilled";
//     const applicationSelect = "isSubmit applicationNumber createdAt";

//     // Find latest non-submitted application + customer details
//     const [application, customer] = await Promise.all([
//       ApplicationModel.findOne({ customerId, isSubmit: false })
//         .select(applicationSelect)
//         .sort({ createdAt: -1 }),
//       CustomerModel.findById(customerId).select(customerSelect),
//     ]);

//     if (!customer && !application) {
//       return res.status(404).json({
//         success: false,
//         message: "No data found for this customer.",
//       });
//     }


//     // ✅ Determine old application status
//     const oldApplication = !!application;
//     const oldApplicationNumber = application?.applicationNumber || null;
//     const oldApplicationDate = application?.createdAt || null;

//     // ✅ Final minimal response
//     return res.status(200).json({
//       success: true,
//       message: "Customer dashboard data fetched successfully.",
//       data: {
//         customerId,
//         oldApplication,
//         oldApplicationNumber,
//         oldApplicationDate,
//         isBasicDetailsFilled: customer?.isBasicDetailsFilled || false,
//         isEmploymentDetailsFilled: customer?.isEmploymentDetailsFilled || false,
//         isVerificationDetailsFilled: customer?.isVerificationDetailsFilled || false,
//       },
//     });
//   } catch (error) {
//     console.error("❌ Error in customerDashboard:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Internal server error.",
//       error: error.message,
//     });
//   }
// };


// export const customerDashboard = async (req, res) => {
//   try {
//     const { _id: customerId } = req.user;

//     const customerSelect =
//       "isBasicDetailsFilled isEmploymentDetailsFilled isVerificationDetailsFilled";
//     const applicationSelect = "isSubmit applicationNumber createdAt";

//     // Fetch application, customer & latest active loan
//     const [application, customer, loan] = await Promise.all([
//       ApplicationModel.findOne({ customerId, isSubmit: false })
//         .select(applicationSelect)
//         .sort({ createdAt: -1 }),

//       CustomerModel.findById(customerId).select(customerSelect),

//       LoanModel.findOne({
//         customerId,
//         status: { $in: ["ACTIVE", "OVERDUE", "NPA"] }
//       }).select("loanNumber overdueCount emiAmount tenure paymentBehavior.totalEMIsPaid tenureUnit npaDate status firstDueDate nextDueDate schedule maturityDate").sort({ createdAt: -1 })
//     ]);

//     if (!customer && !application) {
//       return res.status(404).json({
//         success: false,
//         message: "No data found for this customer.",
//       });
//     }

//     // ------- OLD APPLICATION DETAILS -------
//     const oldApplication = !!application;
//     const oldApplicationNumber = application?.applicationNumber || null;
//     const oldApplicationDate = application?.createdAt || null;

//     let activeLoan = !!loan;
//     let loanDetails = {};

//     if (loan) {
//       let loanObj = loan.toObject();
//       const installment = loan.schedule.length;

//       loanDetails = {
//         ...loanObj,
//         installment,
//         lateCharges: loan.schedule[0].lateCharges || 0,
//         paidAmount: loan.schedule[0].paidAmount || 0,
//         totalEMIsPaid: loanObj.paymentBehavior?.totalEMIsPaid || 0
//       };

//       delete loanDetails.paymentBehavior;
//       delete loanDetails.schedule;

//     }


//     // ----------- FINAL RESPONSE -----------
//     return res.status(200).json({
//       success: true,
//       message: "Customer dashboard data fetched successfully.",
//       data: {
//         customerId,
//         oldApplication,
//         oldApplicationNumber,
//         oldApplicationDate,

//         isBasicDetailsFilled: customer?.isBasicDetailsFilled || false,
//         isEmploymentDetailsFilled: customer?.isEmploymentDetailsFilled || false,
//         isVerificationDetailsFilled: customer?.isVerificationDetailsFilled || false,

//         activeLoan,
//         loanDetails
//       },
//     });
//   } catch (error) {
//     console.error("❌ Error in customerDashboard:", error);
//     return res.status(500).json({
//       success: false,
//       message: "Internal server error.",
//       error: error.message,
//     });
//   }
// };




export const customerDashboard = async (req, res) => {
  try {
    const { _id: customerId } = req.user;

    const customerSelect = "-_id isBasicDetailsFilled isKycDetailsFilled isBankDetailsFilled isSubmit breRejectPullAfter";
    const applicationSelect = "isSubmit applicationNumber createdAt";

    // Fetch application, customer & latest active loan
    const [application, customer, loansList] = await Promise.all([
      ApplicationModel.findOne({ customerId, isSubmit: false, isDeleted: { $ne: true } })
        .select(applicationSelect)
        .sort({ createdAt: -1 }).lean(),

      CustomerModel.findById(customerId).select(customerSelect).lean(),

      LoanModel.find({
        customerId,
        status: { $in: ["ACTIVE", "OVERDUE", "NPA"] },
        isDeleted: { $ne: true }
      }).select("loanNumber productName principalAmount").sort({ createdAt: -1 }).lean()
    ]);

    if (!customer && !application) {
      return res.status(404).json({
        success: false,
        message: "No data found for this customer.",
      });
    }

    // ------- OLD APPLICATION DETAILS -------
    // const oldApplication = !!application 
    let oldApplication = false
    if (!!application) oldApplication = true;
    if (!customer?.isSubmit && !customer?.breRejectPullAfter) oldApplication = true;


    const oldApplicationNumber = application?.applicationNumber || null;
    const oldApplicationDate = application?.createdAt || null;

    // Check if customer has active loans
    const activeLoan = loansList.length > 0;
    const loans = loansList;

    return res.status(200).json({
      success: true,
      message: "Customer dashboard data fetched successfully.",
      data: {
        customerId,
        oldApplication,
        oldApplicationNumber,
        oldApplicationDate,

        ...customer,

        activeLoan,  // Now returns true if customer has active loans
        loans        // Now returns the loans array
      },
    });
  } catch (error) {
    console.error("❌ Error in customerDashboard:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error.",
      error: error.message,
    });
  }
};

export const updateProfile = async (req, res) => {
  try {
    const { id: userId } = req.user;
    const files = req.files;

    if (!files?.profileImage?.length) {
      return res.status(400).json({
        success: false,
        message: "Profile image is required",
      });
    }

    // Check if customer exists
    const customer = await CustomerModel.findById(userId);
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    // Upload to S3
    const uploadedImage = await uploadToS3(
      files.profileImage[0],
      "PROFILE_IMAGE",
      userId
    );

    // Save to DB
    customer.profileImage = {
      url: uploadedImage.url,
      key: uploadedImage.key,
    };

    customer.updatedAt = new Date();
    await customer.save();

    return res.status(200).json({
      success: true,
      message: "Profile image updated successfully",
      data: customer.profileImage,
    });

  } catch (err) {
    console.error("Profile update error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Profile image update failed",
    });
  }
};


// Export customers - exports as CSV file (same filters as getAllCustomers)
export const exportCustomers = async (req, res) => {
  try {
    let { search, riskCategory, kycStatus, startDate, endDate } = req.query;

    const query = { isBlocked: false, isActive: true };

    // Search filter
    if (search) {
      const regex = new RegExp(search, "i");
      query.$or = [
        { fullName: regex },
        { mobile: regex },
        { panCard: regex },
        { aadhaarNumber: regex },
        { customerUniqueId: regex },
        { email: regex },
      ];
    }

    // KYC Status filter
    if (kycStatus) query.kycStatus = kycStatus;

    // Risk Category filter
    if (riskCategory) query.riskCategory = riskCategory;

    // Date range filter (Frontend sends IST dates, DB stores UTC)
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) {
        // Convert IST start of day to UTC (IST 00:00 = UTC -5:30)
        const startUTC = new Date(startDate + "T00:00:00+05:30");
        query.createdAt.$gte = startUTC;
      }
      if (endDate) {
        // Convert IST end of day to UTC (IST 23:59:59 = UTC -5:30)
        const endUTC = new Date(endDate + "T23:59:59.999+05:30");
        query.createdAt.$lte = endUTC;
      }
    }

    // Fetch ALL matching customers (no pagination)
    const customers = await CustomerModel.find(query)
      .select("-refreshToken -password -__v")
      .sort({ createdAt: -1 })
      .lean();

    if (customers.length === 0) {
      return res.status(200).json({
        success: false,
        message: "No data to export",
      });
    }

    // Format data for export with readable headers
    const exportData = customers.map(customer => ({
      "Customer ID": customer.customerUniqueId || "",
      "Full Name": customer.fullName || "",
      "Mobile": customer.mobile || "",
      "Email": customer.email || "",
      "Date of Birth": customer.dateOfBirth ? new Date(customer.dateOfBirth).toISOString().split("T")[0] : "",
      "Gender": customer.gender || "",
      "PAN Card": customer.panCard || "",
      "Aadhaar Number": customer.aadhaarNumber || "",
      "KYC Status": customer.kycStatus || "",
      "CIBIL Score": customer.cibilScore || 0,
      "Risk Category": customer.riskCategory || "",
      "Employment Type": customer.employmentType || "",
      "Company Name": customer.companyName || "",
      "Monthly Income": customer.monthlyIncome || 0,
      "Current Address": customer.currentAddress?.fullAddress || "",
      "City": customer.currentAddress?.city || "",
      "State": customer.currentAddress?.state || "",
      "Pincode": customer.currentAddress?.pincode || "",
      "Total Applications": customer.totalApplications || 0,
      "Total Loans": customer.totalLoans || 0,
      "Active Loans": customer.activeLoans || 0,
      "Is Active": customer.isActive ? "Yes" : "No",
      "Created At": customer.createdAt ? new Date(customer.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "medium" }) : "",
    }));

    // Generate CSV content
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
    const filename = `customers_export_${new Date().toISOString().split("T")[0]}.csv`;

    // Set headers for file download
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", Buffer.byteLength(csvContent, "utf8"));

    return res.status(200).send(csvContent);

  } catch (error) {
    console.error("Error exporting customers:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Internal server error",
    });
  }
};


export const customerDeatilsPdf = async (req, res) => {
  try {
    const { mobile } = req.params;

    /* ---------- Mobile Validation ---------- */
    if (!mobile || !/^\d{10}$/.test(mobile)) {
      return res.status(400).json({
        success: false,
        message: "Valid 10-digit mobile number is required",
      });
    }

    /* ---------- Fetch Customer ---------- */
    const customer = await CustomerModel.findOne({ mobile })
      .select("-password -__v -externalApiResponseErr -aadhaarResponse.photo")
      .lean();

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    const customerId = customer._id;

    /* ---------- Fetch Applications / Loans / Payments ---------- */
    const [applications, loans, payments] = await Promise.all([
      ApplicationModel.find({ customerId })
        .select(`
          applicationId
          productId
          status
          createdAt
          netDisbursalAmount
          disbursementStatus
          disbursementTransactionId
          disbursementDate
          externalApiResponse
        `)
        .sort({ createdAt: -1 })
        .lean(),

      LoanModel.find({ customerId })
        .select("-__v -paymentBehavior -paymentHistory -schedule -documents")
        .sort({ createdAt: -1 })
        .lean(),

      PaymentModel.find({ customerId })
        .select("-__v -allocation")
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    /* ---------- CLEAN externalApiResponse (MULTIPLE REMOVE) ---------- */
    applications.forEach((app) => {
      const ext = app.externalApiResponse;
      if (!ext) return;

      // remove top-level heavy responses
      delete ext.finfactorUrl;
      delete ext.consent;
      delete ext.fiRequest;

      // remove complete bsaTobre if not required
      if (ext.bsaTobre) {
        // remove deep fetched_data safely
        if (
          ext.bsaTobre?.response?.output_data?.ecm?.accountgator?.fetched_data
        ) {
          delete ext.breResponse.response.engine_history;
          delete ext.bsaTobre.response.engine_history;
          delete ext.fiFetch.response.body[0].fiObjects[0].Transactions.Transaction;
          // delete ext.breResponse.response.output_data.ecm.equifax.fetched_data.EncodedPdf;
          delete ext.breResponse.response.output_data.ecm;
          delete ext.breResponse.response.output_data.features;

          delete ext.bsaTobre.response.output_data.ecm;
          delete ext.bsaTobre.response.output_data.features;
          // delete ext.bsaTobre.response.output_data.ecm.accountgator
          //   .fetched_data;
        }

        // OPTIONAL: agar bsaTobre ka sirf summary chahiye
        // delete ext.bsaTobre.response.output_data;
      }
    });


    loans.forEach((app) => {
      delete app.internalNotes;
    });



    /* ---------- Customer Basic Details ---------- */
    const basicDetails = {
      _id: customer._id,
      customerUniqueId: customer.customerUniqueId,
      firstName: customer.firstName,
      lastName: customer.lastName,
      fullName: customer.fullName,
      email: customer.email,
      mobile: customer.mobile,
      dateOfBirth: customer.dateOfBirth,
      aadhaarNumber: customer.aadhaarNumber,
      address: customer.currentAddress,
      employmentDetails: customer.employmentDetails,
      kycStatus: customer.kycStatus,
      createdAt: customer.createdAt,
    };

    /* ---------- Final Response ---------- */
    return res.status(200).json({
      success: true,
      message: "Customer details fetched successfully",
      data: {
        basicDetails,
        bankAccounts: customer.banks ?? [],
        aadhaarRes: customer.aadhaarResponse ?? {},
        panRes: customer.panResponse ?? {},
        applications: applications ?? [],
        loans: loans ?? [],
        payments: payments ?? [],
      },
    });
  } catch (error) {
    console.error("Error fetching customer details:", error);
    return res.status(500).json({
      success: false,
      message:
        error.message ||
        "Internal server error while fetching customer details",
    });
  }
}


// delete beta customer deatils by pan number 
export const deleteCustomerAndOtherDataByPan = async (req, res) => {
  try {
    const { panNumber } = req.body;

    if (!panNumber) {
      return res.status(400).json({
        success: false,
        message: "panNumber is required"
      });
    }

    const pan = panNumber.toUpperCase().trim();

    // ✅ PAN FORMAT VALIDATION
    const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    if (!PAN_REGEX.test(pan)) {
      return res.status(400).json({
        success: false,
        message: "Invalid PAN format"
      });
    }

    // 🚫 PAN NOT IN ALLOWED LIST
    const ALLOWED_PANS = [
      "EMPPR8764F", // sankalp
      "PZBPS1574L", // rushan
      "EAVPP5700B", // shree
      "LTOPS5951E", // sandeep
      "JKIPK2483L", // tarun
      "HONPM1399C", // sweta
      "ITQPM9510L",  // mansab
      "JIVPD3569R" // Deepak
    ];

    if (!ALLOWED_PANS.includes(pan)) {
      return res.status(403).json({
        success: false,
        message: "PAN is not allowed for deletion",
        panNumber: pan
      });
    }

    // 🔍 Find customer by PAN
    const customer = await CustomerModel.findOne({ panCard: pan });

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: `Customer not found for PAN ${pan}`
      });
    }

    const customerId = customer._id;

    // 🚨 DELETE EVERYTHING
    const [
      customerResult,
      applicationResult,
      loanResult,
      payinResult,
      paymentResult
    ] = await Promise.all([
      CustomerModel.findByIdAndDelete(customerId),
      ApplicationModel.deleteMany({ customerId }),
      LoanModel.deleteMany({ customerId }),
      PayinModel.deleteMany({ customerId }),
      PaymentModel.deleteMany({ customerId })
    ]);

    return res.status(200).json({
      success: true,
      message: "All customer data deleted successfully using PAN",
      panNumber: pan,
      deletedCounts: {
        customer: customerResult ? 1 : 0,
        applications: applicationResult.deletedCount,
        loans: loanResult.deletedCount,
        payins: payinResult.deletedCount,
        payments: paymentResult.deletedCount
      }
    });

  } catch (error) {
    console.error("Delete by PAN error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
}

// Hard delete customer and all related data by customer ID
export const hardDeleteCustomer = async (req, res) => {
  try {
    const { id } = req.params;

    // Validate MongoDB ObjectId
    if (!id?.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({
        success: false,
        message: "Invalid customer ID",
      });
    }

    // Check customer exists
    const customer = await CustomerModel.findById(id);
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    const customerId = customer._id;

    // Delete customer and all related data
    const [
      customerResult,
      applicationResult,
      loanResult,
      payinResult,
      paymentResult
    ] = await Promise.all([
      CustomerModel.findByIdAndDelete(customerId),
      ApplicationModel.deleteMany({ customerId }),
      LoanModel.deleteMany({ customerId }),
      PayinModel.deleteMany({ customerId }),
      PaymentModel.deleteMany({ customerId })
    ]);

    return res.status(200).json({
      success: true,
      message: "All customer data deleted successfully",
      deletedCounts: {
        customer: customerResult ? 1 : 0,
        applications: applicationResult.deletedCount,
        loans: loanResult.deletedCount,
        payins: payinResult.deletedCount,
        payments: paymentResult.deletedCount
      }
    });
  } catch (error) {
    console.error("Error in hardDeleteCustomer:", error);
    return res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message,
    });
  }
};

// Get OTP by mobile number
export const getOtpByMobile = async (req, res) => {
  try {
    const { mobile } = req.params;

    if (!mobile) {
      return res.status(400).json({
        success: false,
        message: "Mobile number is required"
      });
    }

    const customer = await CustomerModel.findOne({ mobile }).select("mobile fullName mobileOTP mobileOTPExpiry emailOTP emailOTPExpiry");

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found with this mobile number"
      });
    }

    const now = new Date();

    const getExpiryStatus = (expiry) => {
      if (!expiry) return "No expiry set";
      return new Date(expiry) > now ? "Valid" : "Expired";
    };

    return res.status(200).json({
      success: true,
      message: "OTP details fetched successfully",
      data: {
        mobile: customer.mobile,
        fullName: customer.fullName,
        mobileOTP: customer.mobileOTP || null,
        mobileOTPStatus: customer.mobileOTP ? "Available" : "No mobile OTP found",
        mobileOTPExpiryStatus: customer.mobileOTP ? getExpiryStatus(customer.mobileOTPExpiry) : "No mobile OTP found",
        emailOTP: customer.emailOTP || null,
        emailOTPStatus: customer.emailOTP ? "Available" : "No email OTP found",
        emailOTPExpiryStatus: customer.emailOTP ? getExpiryStatus(customer.emailOTPExpiry) : "No email OTP found"
      }
    });

  } catch (error) {
    console.error("Get OTP Error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
      error: error.message
    });
  }
};



