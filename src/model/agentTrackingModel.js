import mongoose from "mongoose";

const agentTrackingSchema = new mongoose.Schema(
  {
    deviceId: { type: String, required: true, index: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", index: true, default: null },
    visitorId: { type: String, index: true },
    fingerprintId: { type: String },

    type: {
      type: String,
      enum: ["heartbeat", "snapshot", "pageclose"],
      default: "heartbeat",
    },

    location: {
      latitude: Number,
      longitude: Number,
      accuracy: Number,
      altitude: Number,
      speed: Number,
      heading: Number,
      source: { type: String, enum: ["gps", "ip", "cached", "unavailable"] },
      vpnDetected: { type: Boolean, default: false },
      webrtcIPs: [String],
    },

    behavioral: {
      typing: {
        avgKeyInterval: Number,
        keyIntervalStdDev: Number,
        avgDwellTime: Number,
        sampleSize: Number,
      },
      mouse: {
        avgSpeed: Number,
        avgAcceleration: Number,
        straightness: Number,
        clickCount: Number,
        rightClickCount: Number,
        sampleSize: Number,
      },
      scroll: {
        totalScrollDistance: Number,
        avgScrollSpeed: Number,
        directionChanges: Number,
        maxScrollDepth: Number,
      },
      form: {
        pasteDetected: Boolean,
        pasteFields: [String],
        hesitationCount: Number,
        correctionRate: Number,
        tabSwitchCount: Number,
        focusLostCount: Number,
        totalFieldTime: Number,
      },
    },

    battery: {
      charging: Boolean,
      level: Number,
    },

    network: {
      connectionType: String,
      effectiveType: String,
      onLine: Boolean,
    },

    page: String,
    permissions: {
      location: String,
      notifications: String,
      camera: String,
      contacts: String,
    },

    ipAddress: String,
  },
  {
    timestamps: true,
    // TTL: auto-delete after 180 days
    expireAfterSeconds: 180 * 24 * 60 * 60,
  }
);

// Compound indexes for efficient querying
agentTrackingSchema.index({ deviceId: 1, createdAt: -1 });
agentTrackingSchema.index({ customerId: 1, createdAt: -1 });
agentTrackingSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

export const AgentTrackingModel = mongoose.model("AgentTracking", agentTrackingSchema);
