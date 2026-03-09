import { AgentTrackingModel } from "../model/agentTrackingModel.js";
import { analyzeContactFraud } from "../services/contactFraudService.js";
import { calculateCustomerRisk } from "../services/defaultRiskService.js";
import FraudCheckModel from "../model/fraud_checkModel.js";
import mongoose from "mongoose";

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

/**
 * Agent Tracking Controller
 * Handles heartbeat, snapshot, contacts, and risk endpoints.
 */

// POST /agent/heartbeat — called every 5 min from frontend
export const agentHeartbeat = async (req, res) => {
  try {
    const {
      deviceId, fingerprintId, visitorId, location, behavioral,
      battery, network, page, permissions, timestamp, customerId, type
    } = req.body;

    if (!deviceId) {
      return res.status(400).json({ success: false, message: "deviceId required" });
    }
    if (customerId && !isValidObjectId(customerId)) {
      return res.status(400).json({ success: false, message: "Invalid customerId format" });
    }

    const doc = await AgentTrackingModel.create({
      deviceId,
      fingerprintId,
      visitorId,
      customerId: customerId || null,
      type: type || "heartbeat",
      location,
      behavioral,
      battery,
      network,
      page,
      permissions,
      ipAddress: req.ip || req.headers["x-forwarded-for"]?.split(",")[0]?.trim(),
    });

    return res.status(200).json({ success: true, message: "Heartbeat recorded successfully", id: doc._id });
  } catch (error) {
    console.error("[AgentHeartbeat] Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to record heartbeat" });
  }
};

// POST /agent/snapshot — full snapshot (initial load, login, etc.)
export const agentSnapshot = async (req, res) => {
  try {
    const {
      deviceId, fingerprintId, visitorId, location, behavioral,
      battery, network, page, permissions, customerId
    } = req.body;

    if (!deviceId) {
      return res.status(400).json({ success: false, message: "deviceId required" });
    }
    if (customerId && !isValidObjectId(customerId)) {
      return res.status(400).json({ success: false, message: "Invalid customerId format" });
    }

    const doc = await AgentTrackingModel.create({
      deviceId,
      fingerprintId,
      visitorId,
      customerId: customerId || null,
      type: "snapshot",
      location,
      behavioral,
      battery,
      network,
      page,
      permissions,
      ipAddress: req.ip || req.headers["x-forwarded-for"]?.split(",")[0]?.trim(),
    });

    return res.status(200).json({ success: true, message: "Snapshot recorded successfully", id: doc._id });
  } catch (error) {
    console.error("[AgentSnapshot] Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to record snapshot" });
  }
};

// POST /agent/contacts — submit contacts for fraud check
export const agentContacts = async (req, res) => {
  try {
    const { customerId, contacts, deviceId } = req.body;

    if (!customerId || !contacts || !Array.isArray(contacts)) {
      return res.status(400).json({ success: false, message: "customerId and contacts[] required" });
    }
    if (!isValidObjectId(customerId)) {
      return res.status(400).json({ success: false, message: "Invalid customerId format" });
    }

    // Run fraud analysis
    const result = await analyzeContactFraud({
      customerId,
      applicationId: req.body.applicationId || null,
      contacts,
    });

    return res.status(200).json({
      success: true,
      message: "Contact fraud analysis completed successfully",
      riskScore: result.overallRiskScore,
      riskLevel: result.riskLevel,
      flags: result.contacts?.flatMap(c => c.flags) || [],
      networkAnalysis: result.networkAnalysis,
    });
  } catch (error) {
    console.error("[AgentContacts] Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to analyze contacts" });
  }
};

// GET /agent/risk/:customerId — get consolidated risk score
export const agentRisk = async (req, res) => {
  try {
    const { customerId } = req.params;
    if (!customerId) {
      return res.status(400).json({ success: false, message: "customerId required" });
    }
    if (!isValidObjectId(customerId)) {
      return res.status(400).json({ success: false, message: "Invalid customerId format" });
    }

    const result = await calculateCustomerRisk(customerId);

    return res.status(200).json({
      success: true,
      message: "Customer risk score fetched successfully",
      data: result,
    });
  } catch (error) {
    console.error("[AgentRisk] Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to fetch customer risk score" });
  }
};

// GET /agent/fraud-checks/:customerId — get all fraud check records for a customer
export const agentFraudChecks = async (req, res) => {
  try {
    const { customerId } = req.params;
    if (!customerId) {
      return res.status(400).json({ success: false, message: "customerId required" });
    }
    if (!isValidObjectId(customerId)) {
      return res.status(400).json({ success: false, message: "Invalid customerId format" });
    }

    const fraudChecks = await FraudCheckModel.find({ customerId })
      .sort({ checkedAt: -1 })
      .limit(10)
      .populate("applicationId", "applicationNumber status")
      .lean();

    if (!fraudChecks || fraudChecks.length === 0) {
      return res.status(200).json({
        success: true,
        message: "No fraud check records found for this customer",
        data: [],
      });
    }

    return res.status(200).json({
      success: true,
      message: "Fraud check records fetched successfully",
      count: fraudChecks.length,
      data: fraudChecks,
    });
  } catch (error) {
    console.error("[AgentFraudChecks] Error:", error.message);
    return res.status(500).json({ success: false, message: "Failed to fetch fraud check records" });
  }
};
