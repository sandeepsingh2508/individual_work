import express from "express";
import { authorization } from "../middleware/authorization.js";

import {
  // Employee
  createEmployee,
  getAllEmployees,
  getEmployeeById,
  updateEmployee,
  deleteEmployee,
  // Attendance
  markAttendance,
  punchIn,
  punchOut,
  getAttendance,
  getAttendanceSummary,
  // Overtime
  createOvertime,
  getAllOvertime,
  approveOvertime,
  rejectOvertime,
  getOvertimeSummary,
  // Payslip
  generatePayslip,
  getAllPayslips,
  getPayslipById,
  approvePayslip,
  markPayslipPaid,
  // Dashboard
  getDashboardStats,
} from "../controller/hrController.js";

const router = express.Router();

// All HR routes require ADMIN, CEO, or HR_MANAGER role
const hrAuth = authorization(["ADMIN", "CEO", "HR_MANAGER"]);

// Dashboard
router.get("/dashboard/stats", hrAuth, getDashboardStats);

// Employee routes
router.post("/employees", hrAuth, createEmployee);
router.get("/employees", hrAuth, getAllEmployees);
router.get("/employees/:id", hrAuth, getEmployeeById);
router.put("/employees/:id",hrAuth, updateEmployee);
router.delete("/employees/:id",hrAuth, deleteEmployee);

// Attendance routes
router.post("/attendance",hrAuth, markAttendance);
router.post("/attendance/punch-in",hrAuth, punchIn);
router.post("/attendance/punch-out",hrAuth, punchOut);
router.get("/attendance",hrAuth, getAttendance);
router.get("/attendance/summary",hrAuth, getAttendanceSummary);

// Overtime routes
router.post("/overtime",hrAuth, createOvertime);
router.get("/overtime",hrAuth, getAllOvertime);
router.put("/overtime/:id/approve",hrAuth, approveOvertime);
router.put("/overtime/:id/reject",hrAuth, rejectOvertime);
router.get("/overtime/summary",hrAuth, getOvertimeSummary);

// Payslip routes
router.post("/payslips/generate",hrAuth, generatePayslip);
router.get("/payslips",hrAuth, getAllPayslips);
router.get("/payslips/:id",hrAuth, getPayslipById);
router.put("/payslips/:id/approve",hrAuth, approvePayslip);
router.put("/payslips/:id/paid",hrAuth, markPayslipPaid);

export default router;
