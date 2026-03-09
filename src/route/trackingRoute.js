import express from "express";
import {
    initJourney,
    trackEvent,
    trackEventsBatch,
    linkJourney,
    endSession,
    getJourney,
    getFunnelAnalytics,
    getDropOffAnalysis,
    getSessions,
    getLiveSessions,
    getSessionById,
    getJourneyByCustomerId,
    getJourneyByApplicationId,
    getUTMPerformance,
    getKYCFrictionMetrics,
    getRealTimeStats,
    getAllTracking,
    getTrackingByCustomerId,
    getTrackingById,
    getAgentTrackingReport
} from "../controller/trackingController.js";

import {
    agentHeartbeat,
    agentSnapshot,
    agentContacts,
    agentRisk,
    agentFraudChecks,
} from "../controller/agentTrackingController.js";
import { authorization } from "../middleware/authorization.js";
import rateLimit from "express-rate-limit";

const trackingRoutes = express.Router();

// Rate limiter for tracking endpoints (more permissive)
const trackingLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 100, // 100 requests per minute per IP
    message: { success: false, message: "Too many tracking requests" }
});

// ============================================
// PUBLIC TRACKING ENDPOINTS (No auth required)
// ============================================

// Initialize journey - called on page load
trackingRoutes.post("/init", trackingLimiter, initJourney);

// Track single event
trackingRoutes.post("/event", trackingLimiter, trackEvent);

// Track batch events (for sending queued events)
trackingRoutes.post("/events/batch", trackingLimiter, trackEventsBatch);

// Link journey to customer/application
trackingRoutes.post("/link", trackingLimiter, linkJourney);

// End session (called on page unload)
trackingRoutes.post("/session/end", trackingLimiter, endSession);


// ============================================
// AGENT ENDPOINTS (QuikkredAgent — public, rate-limited)
// ============================================

// Agent heartbeat (every 5 min from frontend)
trackingRoutes.post("/agent/heartbeat", trackingLimiter, agentHeartbeat);

// Agent full snapshot (on init, login, notification click)
trackingRoutes.post("/agent/snapshot", trackingLimiter, agentSnapshot);

// Agent contacts submission (for fraud analysis)
trackingRoutes.post("/agent/contacts", trackingLimiter, agentContacts);

// Agent risk score (auth required)
trackingRoutes.get(
    "/agent/risk/:customerId",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    agentRisk
);

// Agent fraud checks — all fraud check records for a customer (auth required)
trackingRoutes.get(
    "/agent/fraud-checks/:customerId",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    agentFraudChecks
);

// ============================================
// ADMIN ANALYTICS ENDPOINTS (Auth required)
// ============================================

// ----- Funnel Analytics -----
// Primary route
trackingRoutes.get(
    "/analytics/funnel",
    authorization(["ADMIN", "CEO"]),
    getFunnelAnalytics
);
// Alias for CRM compatibility
trackingRoutes.get(
    "/funnel",
    authorization(["ADMIN", "CEO"]),
    getFunnelAnalytics
);

// ----- Drop-off Analysis -----
// Primary route
trackingRoutes.get(
    "/analytics/dropoff",
    authorization(["ADMIN", "CEO"]),
    getDropOffAnalysis
);
// Alias for CRM compatibility
trackingRoutes.get(
    "/drop-off",
    authorization(["ADMIN", "CEO"]),
    getDropOffAnalysis
);

// ----- Sessions -----
// Get paginated sessions list
trackingRoutes.get(
    "/sessions",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getSessions
);

// Get live/active sessions
trackingRoutes.get(
    "/sessions/live",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getLiveSessions
);

// Get single session details
trackingRoutes.get(
    "/session/:sessionId",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getSessionById
);

// ----- Journey by Visitor -----
// Primary route
trackingRoutes.get(
    "/journey/:visitorId",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getJourney
);
// Alias for CRM compatibility
trackingRoutes.get(
    "/journey/visitor/:visitorId",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getJourney
);

// ----- Journey by Customer -----
trackingRoutes.get(
    "/journey/customer/:customerId",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getJourneyByCustomerId
);

// ----- Journey by Application -----
trackingRoutes.get(
    "/journey/application/:applicationId",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getJourneyByApplicationId
);

// ----- UTM Performance -----
trackingRoutes.get(
    "/utm-performance",
    authorization(["ADMIN", "CEO"]),
    getUTMPerformance
);

// ----- KYC Friction Metrics -----
trackingRoutes.get(
    "/kyc-friction",
    authorization(["ADMIN", "CEO"]),
    getKYCFrictionMetrics
);

// ----- Real-time Stats -----
trackingRoutes.get(
    "/realtime-stats",
    authorization(["ADMIN", "CEO", "MANAGER"]),
    getRealTimeStats
);




// Get all agent tracking records (paginated, with filters)
trackingRoutes.get(
    "/agent/all",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    getAllTracking
);

// Get all tracking records for a specific customer
trackingRoutes.get(
    "/agent/:customerId",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    getTrackingByCustomerId
);

// Get single tracking record by ID
trackingRoutes.get(
    "/agent/:id",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    getTrackingById
);

trackingRoutes.get(
    "/agent/report",
    authorization(["ADMIN", "CEO"]),
    getAgentTrackingReport
);


export default trackingRoutes;
