import express from "express";
import { authorization } from "../middleware/authorization.js";
import {
  createLoanFromApplication,
  dashboardDetails,
  getAllLoans,
  delinquencyCart,
  getLoanCalculations,
  getLoanDetails,
  getLoansByDPD,
  last7DaysDisbursedAmount,
  last7DaysCollectedAmount,
  lmsDashboard,
  recordEMIPayment,
  dpdBucketDistribution,
  getHighRiskAccounts,
  restructuringSummary,
  allRestructuredRecords,
  softDeleteLoan,
  getActiveLoansOfCustomer,
  exportLoans,
  updateLoanNotes,
  getNotConnectedLoans,
  currentDayPayableAmount,
  syncMandateStatus,
  bulkSyncMandates,
  getCancelledMandateLoans,
  getMandateStats,
  markLoanForManualCollection,
  syncMandatesFromApplications,
  getMyLoans,
  findDuplicateLoans,
  loanUpdate,
  getLoanInfo,
  financialMetrics,
  getLoanFullDetails,
  getOverdueLoans,
  exportLoansPhonebook

} from "../controller/loanController.js";

import { createRateLimiter } from "../middleware/rateLimiter.js";
import { getUpcomingDues } from "../controller/loanApplication.js";
import { upload } from "../services/multerService.js";

const loansRoutes = express.Router();

loansRoutes.get("/get",
  authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "CUSTOMER", "SUPPORT", "RISK_HEAD", "COLLECTION_AGENT",]), getAllLoans);
loansRoutes.get("/my-loans", authorization(["CUSTOMER"]), getMyLoans);  // Customer's payable loans for landing page
loansRoutes.get("/duplicates", authorization(["ADMIN", "CEO"]), findDuplicateLoans);  // Find & cleanup duplicate loans
loansRoutes.get('/get/loanInfo', authorization(["ADMIN", "CEO", "AUDITOR", "COLLECTION_AGENT", "CUSTOMER", "SUPPORT", "CREDIT_MANAGER", "RISK_HEAD"]), getLoanInfo);
loansRoutes.get("/get/:loanId", authorization(["ADMIN", "CEO", "AUDITOR", "COLLECTION_AGENT", "CUSTOMER", "SUPPORT", "CREDIT_MANAGER", "RISK_HEAD"]), getLoanDetails);
loansRoutes.post("/emiSchedule", authorization(["ADMIN", "CUSTOMER"]), createLoanFromApplication);
loansRoutes.post("/emiPayment", authorization(["ADMIN", "CUSTOMER"]), recordEMIPayment);
loansRoutes.get("/calculation", authorization(["ADMIN", "CEO", "CUSTOMER"]), getLoanCalculations);
// To get Loan information


//loan notes update
loansRoutes.patch("/update/notes/:loanId", authorization(["ADMIN", "COLLECTION_AGENT", "CEO"]), updateLoanNotes)

//still can be more modifications
loansRoutes.get("/lmsDashboard", authorization(["ADMIN", "CEO", "AUDITOR"]), lmsDashboard);
loansRoutes.get("/getdpdloans", authorization(["ADMIN", "CEO",]), getLoansByDPD);

//dashboard
loansRoutes.get("/dashboardDetails", authorization(["ADMIN", "CEO", "AUDITOR", "SUPPORT", "CREDIT_MANAGER", "COLLECTION_AGENT", "RISK_HEAD", "LOAN_OFFICER", "VERIFIER"]), dashboardDetails);
loansRoutes.get("/disbursedAmount", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "SUPPORT", "COLLECTION_AGENT", "RISK_HEAD", "VERIFIER"]), last7DaysDisbursedAmount);
loansRoutes.get("/collectedAmount", authorization(["ADMIN", "CEO", "LOAN_OFFICER", "AUDITOR", "CREDIT_MANAGER", "SUPPORT", "COLLECTION_AGENT", "RISK_HEAD"]), last7DaysCollectedAmount);

// Financial Metrics Dashboard - Net Disbursed, Fees, GST, Interest, Collections with date filters
loansRoutes.get("/financialMetrics", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "RISK_HEAD"]), financialMetrics);

//Delinquency
loansRoutes.get("/delinquencyCart", authorization(["ADMIN", "CEO", "AUDITOR"]), delinquencyCart);
loansRoutes.get("/dpdDistribution", authorization(["ADMIN", "CEO", "AUDITOR"]), dpdBucketDistribution);
loansRoutes.get("/highRiskAccounts", authorization(["ADMIN", "CEO", "AUDITOR", "COLLECTION_AGENT",]), getHighRiskAccounts);

//restructuring
loansRoutes.get("/restructuringSummary", authorization(["ADMIN", "CEO", "CUSTOMER"]), restructuringSummary);
//still need to rework on this
loansRoutes.get("/restructuredRecords", authorization(["ADMIN", "CEO", "CUSTOMER"]), allRestructuredRecords);

loansRoutes.delete("/delete/:loanId", authorization(["ADMIN"]), softDeleteLoan);
loansRoutes.get("/active/:loanNumber", authorization(["CUSTOMER", "CEO"]), getActiveLoansOfCustomer);
loansRoutes.post("/updateLoan", authorization(["ADMIN", "CEO"]), loanUpdate);



loansRoutes.get("/export/portfolio", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER","COLLECTION_AGENT"]), exportLoans);
loansRoutes.get("/export/phonebook", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "LOAN_OFFICER", "COLLECTION_AGENT", "CUSTOMER"]), exportLoansPhonebook);

// Get loans with NOT_CONNECTED communication status
loansRoutes.get("/not-connected", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "LOAN_OFFICER", "COLLECTION_AGENT"]), getNotConnectedLoans);
loansRoutes.get("/upcomingDues", authorization(["ADMIN", "COLLECTION_AGENT"]), getUpcomingDues);
loansRoutes.get("/dayWisePayable", authorization(["ADMIN", "CUSTOMER"]), currentDayPayableAmount);

// =====================================================
// E-MANDATE / SUBSCRIPTION SYNC ROUTES
// =====================================================

// Sync single loan mandate status from Razorpay
loansRoutes.post("/:loanId/sync-mandate", authorization(["ADMIN", "CEO", "COLLECTION_AGENT", "CREDIT_MANAGER"]), syncMandateStatus);

// Bulk sync all mandates (heavy operation - Admin/CEO only)
loansRoutes.post("/bulk-sync-mandates", authorization(["ADMIN", "CEO"]), bulkSyncMandates);

// Sync mandate data from Applications to Loans (faster - no Razorpay API calls)
loansRoutes.post("/sync-mandates-from-apps", authorization(["ADMIN", "CEO"]), syncMandatesFromApplications);

// Get all loans with cancelled mandates
loansRoutes.get("/mandates/cancelled", authorization(["ADMIN", "CEO", "COLLECTION_AGENT", "CREDIT_MANAGER"]), getCancelledMandateLoans);

// Get mandate statistics for dashboard
loansRoutes.get("/mandates/stats", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), getMandateStats);

// Mark loan for manual collection (without Razorpay sync)
loansRoutes.post("/:loanId/mark-manual-collection", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), markLoanForManualCollection);


//getDetailsByLoanNumber
loansRoutes.post("/loanFullDetails", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), getLoanFullDetails);


// Get overdue loans for collection prioritization
loansRoutes.get("/overdue", authorization(["ADMIN", "CEO", "COLLECTION_AGENT", "CREDIT_MANAGER"]), getOverdueLoans);



export default loansRoutes;
