/**
 * Reapply Routes
 * Handles loan reapplication flow for returning customers
 */

import express from "express";
import { authorization } from "../middleware/authorization.js";
import {
    checkReapplyEligibility,
    approveReapply,
    revokeReapply,
    reapplyForLoan,
    getPendingReapplyApprovals,
    getApprovedReapplyCustomers,
    getReapplyDashboardStats,
} from "../controller/reapplyController.js";

const reapplyRoute = express.Router();

// Check reapply eligibility - Customer can check their own, Admin/Staff can check any
reapplyRoute.get(
    "/eligibility",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER", "CUSTOMER"]),
    checkReapplyEligibility
);

reapplyRoute.get(
    "/eligibility/:customerId",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER", "CUSTOMER"]),
    checkReapplyEligibility
);

// Approve customer for reapplication - Admin/Credit Manager only
reapplyRoute.post(
    "/approve/:customerId",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    approveReapply
);

// Revoke reapply approval - Admin only
reapplyRoute.post(
    "/revoke/:customerId",
    authorization(["ADMIN", "CEO"]),
    revokeReapply
);

// Submit reapplication - Customer or Admin on behalf
reapplyRoute.post(
    "/apply",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER", "CUSTOMER"]),
    reapplyForLoan
);

// Get customers pending reapply approval - Admin/Credit Manager
reapplyRoute.get(
    "/pending-approvals",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]),
    getPendingReapplyApprovals
);

// Get customers who are approved for reapply but haven't applied
reapplyRoute.get(
    "/approved-list",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER"]),
    getApprovedReapplyCustomers
);


// Get dashboard stats for reapply management
reapplyRoute.get(
    "/dashboard-stats",
    authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER"]),
    getReapplyDashboardStats
);
export default reapplyRoute;
