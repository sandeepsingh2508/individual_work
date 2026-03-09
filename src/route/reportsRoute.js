import express from "express";
import {
    collectionSummary,
    collectionPerformance,
    collectionDetails,
    dashboardOverview,
    disbursementReport,
    delinquencySummary,
    delinquencyPerformance,
    delinquencyDetails,
    monthlySummary,
    npaReports,
    portfolioPerformanceReport,
    vintageCohortReport,
    productWiseReport,
    branchRegionalSummary,
    profitabilityReport,
    cashflowDashboard,
    vintageDashboard,
    dashboardPortfolio,
    dashboardPerformance,
    agentPerformance,
    // agentLeaderboard,
    // roleWisePerformance,
    // New reporting functions
    getDueAnalysis,
    getRollRateAnalysis,
    getPARMetrics,
    getAdvancedVintageAnalysis,
    getCollectionBreakdown,
    getDisbursementSummary,
    getBranchProductAnalytics,
    getDisbursementDetails,
    getCashFlowDashboard,
    getMonthlyCashFlow,
    complianceSummary,
    complianceReport,
    delinquencyReport,
    getAllOverDueCustomer,
    getDueAnalysisNew,
    getDueAnalysisNew2,
} from "../controller/reportsController.js";
import { getDueDateReport } from "../controller/dueDateReportController.js";
import {
    generateBureauUpload,
    getBureauUploadHistory,
    getBureauUploadDetails,
    markBureauUploaded,
    getBureauStats,
    downloadBureauFile,
    deleteBureauUpload
} from "../controller/bureauUploadController.js";
import {
    getCreditBureauSummary,
    getScoreDistribution,
    getPerformanceByScoreRange,
    getDetailedAnalysis
} from "../controller/creditBureauReportController.js";
import { authorization } from "../middleware/authorization.js";

const reportRoutes = express.Router();

//dashboard
reportRoutes.get("/dashboard/overview", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), dashboardOverview);
reportRoutes.get("/dashboard/monthlySummary", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), monthlySummary);
reportRoutes.get("/dashboard/portfolio", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), dashboardPortfolio);
reportRoutes.get("/dashboard/performance", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), dashboardPerformance);



//disbursement report
reportRoutes.get("/disbursementReport", authorization(["ADMIN", "CEO", "CREDIT_MANAGER",]), disbursementReport);


//collection report
// reportRoutes.get("/collectionSummary", authorization(["ADMIN", "CEO", "COLLECTION_AGENT"]), collectionSummary);

// new collection report
reportRoutes.get("/collectionSummary", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]), collectionSummary);

reportRoutes.get("/collection-performance", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]), collectionPerformance);

reportRoutes.get("/collection-details", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "COLLECTION_AGENT"]), collectionDetails);

//delinquencyReport
reportRoutes.get("/delinquencyReport", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), delinquencyReport);


// new delinquencyReport
reportRoutes.get("/delinquency-summary", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), delinquencySummary);

reportRoutes.get("/delinquency-performance", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), delinquencyPerformance);

reportRoutes.get("/delinquency-details", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), delinquencyDetails);




//NPAReport
reportRoutes.get("/npaReports", authorization(["ADMIN", "CEO", "AUDITOR", "RISK_HEAD"]), npaReports);

//portfolioPerformanceReport
reportRoutes.get("/performanceReport", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), portfolioPerformanceReport);
reportRoutes.get("/vintageCohort", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), vintageCohortReport);

//productWiseReport
reportRoutes.get("/productWiseReport", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), productWiseReport);

//branch wise reports
reportRoutes.get("/branchWiseSummary", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), branchRegionalSummary);

//profitabilityReport
reportRoutes.get("/profitability", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), profitabilityReport);

//cashflowReports
reportRoutes.get("/cashflowReports", authorization(["ADMIN", "CEO"]), cashflowDashboard);

//VintageAnalysis
reportRoutes.get("/vintageDashboard", authorization(["ADMIN", "CEO"]), vintageDashboard);

//complianceReport
reportRoutes.get("/complianceSummary", authorization(["ADMIN", "CEO", "COMPLIANCE_OFFICER"]), complianceSummary);
reportRoutes.get("/complianceReport", authorization(["ADMIN", "CEO", "COMPLIANCE_OFFICER"]), complianceReport);


//will be work on that after agent flow
//agentPerformance
reportRoutes.get("/agentPerformance", authorization(["ADMIN", "CEO"]), agentPerformance);
// reportRoutes.get("/agentLeaderboard", authorization(["ADMIN", "CEO"]), agentLeaderboard);
// reportRoutes.get("/roleWisePerformance", authorization(["ADMIN", "CEO"]), roleWisePerformance);


// ============================================
// NEW COMPREHENSIVE REPORTING ENDPOINTS
// ============================================

// Due Analysis - Monthly dues breakdown
reportRoutes.get("/due-analysis", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "COLLECTION_AGENT"]), getDueAnalysis);
reportRoutes.get("/due-analysis/new", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "COLLECTION_AGENT"]), getDueAnalysisNew);
reportRoutes.get("/due-analysis/new2", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "COLLECTION_AGENT"]), getDueAnalysisNew2);


// Due Date Report - Cross-month portfolio due date report
reportRoutes.get("/due-date-report", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "COLLECTION_AGENT"]), getDueDateReport);

// Due Date Report - Cross-month portfolio due date report
reportRoutes.get("/due-date-report", authorization(["ADMIN", "CEO", "AUDITOR", "CREDIT_MANAGER", "COLLECTION_AGENT"]), getDueDateReport);

// Advanced Analytics
reportRoutes.get("/roll-rate", authorization(["ADMIN", "CEO", "AUDITOR"]), getRollRateAnalysis);
reportRoutes.get("/par-metrics", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), getPARMetrics);
reportRoutes.get("/vintage-analysis", authorization(["ADMIN", "CEO"]), getAdvancedVintageAnalysis);
reportRoutes.get("/collection-breakdown", authorization(["ADMIN", "CEO", "CREDIT_MANAGER"]), getCollectionBreakdown);

// ============================================
// CREDIT BUREAU REPORT ENDPOINTS
// ============================================
reportRoutes.get("/credit-bureau/summary", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "RISK_HEAD"]), getCreditBureauSummary);
reportRoutes.get("/credit-bureau/score-distribution", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "RISK_HEAD"]), getScoreDistribution);
reportRoutes.get("/credit-bureau/performance", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "RISK_HEAD"]), getPerformanceByScoreRange);
reportRoutes.get("/credit-bureau/detailed-analysis", authorization(["ADMIN", "CEO", "CREDIT_MANAGER", "RISK_HEAD", "AUDITOR"]), getDetailedAnalysis);

// Bureau Upload Management
reportRoutes.post("/bureau-upload/generate", authorization(["ADMIN", "CEO"]), generateBureauUpload);
reportRoutes.get("/bureau-upload/history", authorization(["ADMIN", "CEO", "AUDITOR"]), getBureauUploadHistory);
reportRoutes.get("/bureau-upload/stats", authorization(["ADMIN", "CEO"]), getBureauStats);
reportRoutes.get("/bureau-upload/:id", authorization(["ADMIN", "CEO", "AUDITOR"]), getBureauUploadDetails);
reportRoutes.get("/bureau-upload/:id/download", authorization(["ADMIN", "CEO"]), downloadBureauFile);
reportRoutes.post("/bureau-upload/:id/mark-uploaded", authorization(["ADMIN"]), markBureauUploaded);
reportRoutes.delete("/bureau-upload/:id", authorization(["ADMIN"]), deleteBureauUpload);


//disbursement report
reportRoutes.get("/disbursementSummary", authorization(["ADMIN", "CEO"]), getDisbursementSummary);
reportRoutes.get("/branchProductAnalytics", authorization(["ADMIN", "CEO"]), getBranchProductAnalytics);
reportRoutes.get("/disbursementDetails", authorization(["ADMIN", "CEO"]), getDisbursementDetails);

//cashFlow
reportRoutes.get("/cashflow-dashboard", authorization(["ADMIN", "CEO"]), getCashFlowDashboard);
reportRoutes.get("/monthly-cashflow", authorization(["ADMIN", "CEO"]), getMonthlyCashFlow);




//get our due loan data
reportRoutes.get("/overdue-customer", getAllOverDueCustomer)













export default reportRoutes