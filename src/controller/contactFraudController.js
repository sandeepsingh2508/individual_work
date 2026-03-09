import { analyzeContactFraud, checkBlacklistSignals, getContactNetwork } from "../services/contactFraudService.js";
import { ContactFraudModel } from "../model/contactFraudModel.js";

/**
 * Contact Fraud Controller
 * CRUD for fraud checks accessible from CRM dashboard.
 */

// POST /check — run fraud analysis on contacts
export const checkContactFraud = async (req, res) => {
  try {
    const { customerId, applicationId, contacts } = req.body;

    if (!customerId || !contacts || !Array.isArray(contacts) || contacts.length === 0) {
      return res.status(400).json({
        success: false,
        message: "customerId and non-empty contacts[] required",
      });
    }

    const result = await analyzeContactFraud({ customerId, applicationId, contacts });

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error("[ContactFraud] Check error:", error.message);
    return res.status(500).json({ success: false, message: error.message || "Internal error" });
  }
};

// GET /network/:customerId — get fraud network for a customer
export const getNetwork = async (req, res) => {
  try {
    const { customerId } = req.params;
    const network = await getContactNetwork(customerId);

    if (!network) {
      return res.status(404).json({ success: false, message: "No fraud analysis found" });
    }

    return res.status(200).json({ success: true, data: network });
  } catch (error) {
    console.error("[ContactFraud] Network error:", error.message);
    return res.status(500).json({ success: false, message: "Internal error" });
  }
};

// GET /flags/:customerId — get all flags for a customer's contacts
export const getFlags = async (req, res) => {
  try {
    const { customerId } = req.params;
    const fraud = await ContactFraudModel.findOne({ customerId })
      .sort({ createdAt: -1 })
      .lean();

    if (!fraud) {
      return res.status(404).json({ success: false, message: "No fraud analysis found" });
    }

    const allFlags = fraud.contacts?.flatMap((c) =>
      c.flags.map((f) => ({ ...f, contactName: c.name, contactPhone: c.phone }))
    ) || [];

    return res.status(200).json({
      success: true,
      data: {
        customerId,
        riskScore: fraud.overallRiskScore,
        riskLevel: fraud.riskLevel,
        totalFlags: allFlags.length,
        flags: allFlags,
      },
    });
  } catch (error) {
    console.error("[ContactFraud] Flags error:", error.message);
    return res.status(500).json({ success: false, message: "Internal error" });
  }
};

// GET /stats — aggregate fraud statistics
export const getFraudStats = async (req, res) => {
  try {
    const [total, byLevel, recentCritical] = await Promise.all([
      ContactFraudModel.countDocuments(),
      ContactFraudModel.aggregate([
        { $group: { _id: "$riskLevel", count: { $sum: 1 }, avgScore: { $avg: "$overallRiskScore" } } },
        { $sort: { avgScore: -1 } },
      ]),
      ContactFraudModel.find({ riskLevel: { $in: ["CRITICAL", "HIGH"] } })
        .sort({ createdAt: -1 })
        .limit(20)
        .populate("customerId", "fullName mobile")
        .select("customerId overallRiskScore riskLevel networkAnalysis checkedAt")
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        totalChecks: total,
        byRiskLevel: byLevel,
        recentHighRisk: recentCritical,
      },
    });
  } catch (error) {
    console.error("[ContactFraud] Stats error:", error.message);
    return res.status(500).json({ success: false, message: "Internal error" });
  }
};

// POST /blacklist-check — check if customer's identifiers are blacklisted
export const checkBlacklist = async (req, res) => {
  try {
    const { customerId } = req.body;
    if (!customerId) {
      return res.status(400).json({ success: false, message: "customerId required" });
    }

    const result = await checkBlacklistSignals(customerId);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    console.error("[ContactFraud] Blacklist check error:", error.message);
    return res.status(500).json({ success: false, message: "Internal error" });
  }
};


// GET /get — paginated list with filters
export const getAllContactFraud = async (req, res) => {
  try {
    const {
      search,
      riskLevel,
      customerId,
      page = "1",
      limit = "10",
      startDate,
      endDate,
    } = req.query;

    const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
    const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
    const skip = (pageNumber - 1) * limitNumber;

    const filter = {};

    if (riskLevel) filter.riskLevel = riskLevel;
    if (customerId) filter.customerId = customerId;

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
    }

    const populateFields = [
      { path: "customerId", select: "fullName mobile customerUniqueId" },
      { path: "applicationId", select: "applicationNumber" },
    ];

    const [data, totalCount] = await Promise.all([
      ContactFraudModel.find(filter)
        .populate(populateFields)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNumber)
        .lean(),
      ContactFraudModel.countDocuments(filter),
    ]);

    let results = data;
    if (search) {
      const regex = new RegExp(search, "i");
      results = data.filter(
        (item) =>
          regex.test(item.customerId?.fullName) ||
          regex.test(item.customerId?.mobile)
      );
    }

    return res.status(200).json({
      success: true,
      message: "Contact fraud records fetched successfully",
      pagination: {
        total: search ? results.length : totalCount,
        page: pageNumber,
        limit: limitNumber,
        totalPages: Math.ceil((search ? results.length : totalCount) / limitNumber),
      },
      data: results,
    });
  } catch (error) {
    console.error("[ContactFraud] GetAll error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch contact fraud records",
      error: error.message,
    });
  }
};

// GET /get/:id — single record lookup
export const getContactFraudById = async (req, res) => {
  try {
    const fraud = await ContactFraudModel.findById(req.params.id)
      .populate("customerId", "fullName mobile customerUniqueId")
      .populate("applicationId", "applicationNumber")
      .lean();

    if (!fraud) {
      return res.status(404).json({
        success: false,
        message: "Contact fraud record not found",
      });
    }

    return res.status(200).json({ success: true, data: fraud });
  } catch (error) {
    console.error("[ContactFraud] GetById error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch contact fraud record",
      error: error.message,
    });
  }
};

// GET /report — aggregated fraud report
export const getContactFraudReport = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    const dateFilter = {};
    if (startDate || endDate) {
      dateFilter.createdAt = {};
      if (startDate) dateFilter.createdAt.$gte = new Date(startDate);
      if (endDate) dateFilter.createdAt.$lte = new Date(endDate);
    }

    const matchStage = Object.keys(dateFilter).length
      ? { $match: dateFilter }
      : { $match: {} };

    const [totalResult, byRiskLevel, topFlagged, networkStats] =
      await Promise.all([
        ContactFraudModel.countDocuments(dateFilter),
        ContactFraudModel.aggregate([
          matchStage,
          {
            $group: {
              _id: "$riskLevel",
              count: { $sum: 1 },
              avgScore: { $avg: "$overallRiskScore" },
            },
          },
          { $sort: { avgScore: -1 } },
        ]),
        ContactFraudModel.aggregate([
          matchStage,
          { $unwind: "$contacts" },
          {
            $group: {
              _id: "$contacts.phone",
              name: { $first: "$contacts.name" },
              flagCount: { $sum: { $size: "$contacts.flags" } },
              avgRiskScore: { $avg: "$contacts.riskScore" },
            },
          },
          { $sort: { flagCount: -1 } },
          { $limit: 10 },
        ]),
        ContactFraudModel.aggregate([
          matchStage,
          {
            $group: {
              _id: null,
              ringsDetected: {
                $sum: {
                  $cond: ["$networkAnalysis.ringDetected", 1, 0],
                },
              },
              avgConnectedBorrowers: {
                $avg: "$networkAnalysis.connectedBorrowers",
              },
              totalSharedContacts: {
                $sum: "$networkAnalysis.sharedContacts",
              },
              totalDefaulterConnections: {
                $sum: "$networkAnalysis.defaulterConnections",
              },
            },
          },
        ]),
      ]);

    const network = networkStats[0] || {
      ringsDetected: 0,
      avgConnectedBorrowers: 0,
      totalSharedContacts: 0,
      totalDefaulterConnections: 0,
    };

    return res.status(200).json({
      success: true,
      message: "Fraud report generated successfully",
      data: {
        totalRecords: totalResult,
        byRiskLevel,
        topFlaggedContacts: topFlagged,
        networkStats: {
          ringsDetected: network.ringsDetected,
          avgConnectedBorrowers: Math.round((network.avgConnectedBorrowers || 0) * 100) / 100,
          totalSharedContacts: network.totalSharedContacts,
          totalDefaulterConnections: network.totalDefaulterConnections,
        },
      },
    });
  } catch (error) {
    console.error("[ContactFraud] Report error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to generate fraud report",
      error: error.message,
    });
  }
};
