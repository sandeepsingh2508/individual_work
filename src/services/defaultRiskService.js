import { CustomerModel } from "../model/customerModel.js";
import { ContactFraudModel } from "../model/contactFraudModel.js";
import { AgentTrackingModel } from "../model/agentTrackingModel.js";
import { LoanModel } from "../model/loanModel.js";
import FraudCheckModel from "../model/fraud_checkModel.js";

/**
 * Default Risk Service
 * Consolidated risk scoring: device (15%) + behavioral (15%) + contact fraud (25%)
 * + location (10%) + visit patterns (10%) + credit/financial (25%)
 *
 * Runs as a daily cron job.
 */

function weightedScore(scores) {
  const weights = {
    device: 0.15,
    behavioral: 0.15,
    contactFraud: 0.25,
    location: 0.10,
    visitPatterns: 0.10,
    creditFinancial: 0.25,
  };

  let total = 0;
  let totalWeight = 0;

  for (const [key, value] of Object.entries(scores)) {
    if (value !== null && value !== undefined && weights[key]) {
      total += value * weights[key];
      totalWeight += weights[key];
    }
  }

  // Normalize if not all scores available
  return totalWeight > 0 ? Math.round(total / totalWeight) : 0;
}

function getRiskLevel(score) {
  if (score >= 76) return "CRITICAL";
  if (score >= 51) return "HIGH";
  if (score >= 26) return "MEDIUM";
  return "LOW";
}

/**
 * Calculate risk score for a single customer.
 */
export async function calculateCustomerRisk(customerId) {
  const scores = {
    device: null,
    behavioral: null,
    contactFraud: null,
    location: null,
    visitPatterns: null,
    creditFinancial: null,
  };

  // 1. Device Risk (from recent agent tracking)
  const recentTracking = await AgentTrackingModel.find({ customerId })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

  if (recentTracking.length > 0) {
    let deviceScore = 0;
    const vpnCount = recentTracking.filter((t) => t.location?.vpnDetected).length;
    if (vpnCount > 0) deviceScore += 30;

    // Multiple devices
    const uniqueDevices = new Set(recentTracking.map((t) => t.deviceId));
    if (uniqueDevices.size > 3) deviceScore += 20;

    // Check for suspicious behavioral patterns
    const pasteDetections = recentTracking.filter((t) => t.behavioral?.form?.pasteDetected);
    if (pasteDetections.length > recentTracking.length * 0.5) deviceScore += 15;

    scores.device = Math.min(deviceScore, 100);
  }

  // 2. Behavioral Risk
  if (recentTracking.length > 0) {
    let behaviorScore = 0;
    const latest = recentTracking[0];

    if (latest.behavioral?.form) {
      // High paste rate on sensitive fields
      if (latest.behavioral.form.pasteDetected) behaviorScore += 10;
      // Many tab switches during form fill
      if (latest.behavioral.form.tabSwitchCount > 10) behaviorScore += 15;
      // Very fast form completion (possibly automated)
      if (latest.behavioral.form.totalFieldTime > 0 && latest.behavioral.form.totalFieldTime < 5000) behaviorScore += 25;
    }

    if (latest.behavioral?.typing) {
      // Very consistent typing (possibly automated)
      if (latest.behavioral.typing.keyIntervalStdDev < 10 && latest.behavioral.typing.sampleSize > 20) behaviorScore += 20;
    }

    if (latest.behavioral?.mouse) {
      // Very straight mouse movements (possibly automated)
      if (latest.behavioral.mouse.straightness > 0.95 && latest.behavioral.mouse.sampleSize > 20) behaviorScore += 15;
    }

    scores.behavioral = Math.min(behaviorScore, 100);
  }

  // 3. Contact Fraud Risk
  const contactFraud = await ContactFraudModel.findOne({ customerId })
    .sort({ createdAt: -1 })
    .lean();

  if (contactFraud) {
    scores.contactFraud = contactFraud.overallRiskScore;
  }

  // 4. Location Risk
  if (recentTracking.length >= 2) {
    let locationScore = 0;

    // Check for large location jumps in short time
    for (let i = 1; i < recentTracking.length; i++) {
      const prev = recentTracking[i];
      const curr = recentTracking[i - 1];
      if (prev.location?.latitude && curr.location?.latitude) {
        const timeDiff = (new Date(curr.createdAt) - new Date(prev.createdAt)) / (1000 * 60); // minutes
        const dist = haversineDistance(
          prev.location.latitude, prev.location.longitude,
          curr.location.latitude, curr.location.longitude
        );
        // More than 100km in less than 30 minutes
        if (dist > 100 && timeDiff < 30) {
          locationScore += 40;
          break;
        }
      }
    }

    scores.location = Math.min(locationScore, 100);
  }

  // 5. Visit Patterns
  if (recentTracking.length > 0) {
    let visitScore = 0;
    // Unusual hours (2 AM - 5 AM IST)
    const lateNightVisits = recentTracking.filter((t) => {
      const hour = new Date(t.createdAt).getUTCHours() + 5.5; // IST offset
      const istHour = Math.floor(hour % 24);
      return istHour >= 2 && istHour <= 5;
    });
    if (lateNightVisits.length > recentTracking.length * 0.5) visitScore += 20;

    scores.visitPatterns = Math.min(visitScore, 100);
  }

  // 6. Credit/Financial Risk
  const loans = await LoanModel.find({ customerId }).select("status dpdDays").lean();
  if (loans.length > 0) {
    let creditScore = 0;
    const hasDefault = loans.some((l) => ["DEFAULTED", "WRITTEN_OFF", "NPA"].includes(l.status));
    if (hasDefault) creditScore += 60;

    const maxDPD = Math.max(...loans.map((l) => l.dpdDays || 0));
    if (maxDPD > 90) creditScore += 30;
    else if (maxDPD > 30) creditScore += 15;

    scores.creditFinancial = Math.min(creditScore, 100);
  }

  const overallScore = weightedScore(scores);
  const riskLevel = getRiskLevel(overallScore);

  // Save to FraudCheck model
  const checkId = `RSK_${customerId}_${Date.now()}`;
  await FraudCheckModel.findOneAndUpdate(
    { customerId, checkId },
    {
      checkId,
      customerId,
      applicationId: null,
      fraudScore: overallScore,
      riskLevel: riskLevel.toLowerCase(),
      flags: Object.entries(scores)
        .filter(([, v]) => v !== null && v > 25)
        .map(([key, value]) => ({
          flagType: `${key.toUpperCase()}_RISK`,
          severity: getRiskLevel(value).toLowerCase(),
          score: value,
          description: `${key} risk score: ${value}/100`,
        })),
      checks: {
        deviceFingerprint: { passed: (scores.device || 0) < 50, score: scores.device || 0 },
        ipReputation: { passed: (scores.location || 0) < 50, score: scores.location || 0 },
        velocityCheck: { passed: (scores.visitPatterns || 0) < 50, score: scores.visitPatterns || 0 },
        documentVerification: { passed: true, score: 0 },
        phoneVerification: { passed: true, score: 0 },
      },
      checkedAt: new Date(),
      checkedBy: "daily_risk_cron",
    },
    { upsert: true, new: true }
  );

  return { customerId, overallScore, riskLevel, scores };
}

/**
 * Daily cron: recalculate risk for active customers.
 */
export async function dailyRiskScoring() {
  console.log("[DailyRisk] Starting risk scoring...");
  const startTime = Date.now();

  // Get customers with active loans or recent applications
  const activeLoans = await LoanModel.find({
    status: { $in: ["ACTIVE", "OVERDUE", "DISBURSED"] },
  })
    .select("customerId")
    .lean();

  const customerIds = [...new Set(activeLoans.map((l) => l.customerId.toString()))];
  console.log(`[DailyRisk] Processing ${customerIds.length} customers...`);

  let processed = 0;
  let errors = 0;

  for (const cid of customerIds) {
    try {
      await calculateCustomerRisk(cid);
      processed++;
    } catch (err) {
      errors++;
      if (errors < 5) console.error(`[DailyRisk] Error for ${cid}:`, err.message);
    }
  }

  const duration = Date.now() - startTime;
  console.log(`[DailyRisk] Done. Processed: ${processed}, Errors: ${errors}, Duration: ${duration}ms`);
}

// Haversine distance in km
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) *
    Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
