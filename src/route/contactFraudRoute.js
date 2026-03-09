import express from "express";
import {
  checkContactFraud,
  getNetwork,
  getFlags,
  getFraudStats,
  checkBlacklist,
  getAllContactFraud,
  getContactFraudById,
  getContactFraudReport,
} from "../controller/contactFraudController.js";
import { authorization } from "../middleware/authorization.js";

const contactFraudRoutes = express.Router();

// Run fraud check on contacts
contactFraudRoutes.post(
  "/check",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]),
  checkContactFraud
);

// Get fraud network for a customer
contactFraudRoutes.get(
  "/network/:customerId",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]),
  getNetwork
);

// Get all flags for a customer
contactFraudRoutes.get(
  "/flags/:customerId",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]),
  getFlags
);

// Aggregate fraud statistics
contactFraudRoutes.get(
  "/stats",
  authorization(["ADMIN", "CEO"]),
  getFraudStats
);

// Blacklist check
contactFraudRoutes.post(
  "/blacklist-check",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
  checkBlacklist
);


// Get all contact fraud records (paginated with filters)
contactFraudRoutes.get(
  "/get",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]),
  getAllContactFraud
);

// Get single contact fraud record by ID
contactFraudRoutes.get(
  "/get/:id",
  authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]),
  getContactFraudById
);

// Aggregated fraud report
contactFraudRoutes.get(
  "/report",
  authorization(["ADMIN", "CEO"]),
  getContactFraudReport
);


export default contactFraudRoutes;
