import { CustomerModel } from "../model/customerModel.js";
import SupportTicket from "../model/supportTicketModel.js";
import mongoose from "mongoose";
import { UserModel } from "../model/userModel.js";
// AI Support disabled - using manual human support
// import aiSupportService from "../services/aiSupportService.js";
import { sendSupportEmail, sendAdminEmail } from "../services/nodemailer.js";
import { sendSupportReplyMail, newSupportTicketAdminNotification } from "../services/mailTemplate.js";
// import { logEmail } from "../utils/logEmail.js";
import { documentsUpload } from "../utils/documentUpload.js";
import { getAuthenticatedUrl } from "../services/s3BucketService.js";

//  Generate incremental ticket number
let ticketCounter = 1000;

// Helper: Refresh expired S3 pre-signed URLs in ticket attachments
const refreshS3Urls = async (tickets) => {
    const ticketArray = Array.isArray(tickets) ? tickets : [tickets];
    for (const ticket of ticketArray) {
        if (ticket.chatDetails) {
            for (const chat of ticket.chatDetails) {
                if (chat.attachments) {
                    for (const att of chat.attachments) {
                        if (att.s3Key) {
                            att.s3URL = await getAuthenticatedUrl(att.s3Key);
                        }
                    }
                }
            }
        }
    }
};

// AI Support disabled - using manual human support only

// Helper function to send support email notification
const sendSupportEmailNotification = async (customer, ticketNumber, subject, message, status = "IN_PROGRESS") => {
    try {
        if (!customer?.email) {
            console.log(`[Support Email] No email for customer, skipping notification`);
            return;
        }

        const emailData = sendSupportReplyMail({
            to: customer.email,
            name: customer.fullName || customer.firstName || "Valued Customer",
            message: message,
            ticketId: ticketNumber,
            subject: subject,
            status: status
        });

        const result = await sendSupportEmail(emailData);
        console.log(`[Support Email] Sent to ${customer.email} for ticket ${ticketNumber}:`, result.success ? "Success" : "Failed");
        return result;
    } catch (error) {
        console.error(`[Support Email] Error sending email for ticket ${ticketNumber}:`, error.message);
    }
};



// export const createSupportTicket = async (req, res) => {
//     try {
//         const { category, subject, description } = req.body;
//         const customerId = req.user?._id || req.user?.id;
//         const createdBy = req.user?._id || req.user?.id;

//         if (!customerId) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Customer ID missing",
//             });
//         }

//         if (!category || !subject || !description) {
//             return res.status(400).json({
//                 success: false,
//                 message: "All fields are required",
//             });
//         }

//         // ===== Find all active support agents =====
//         const activeAgents = await UserModel.find({ role: "SUPPORT", isActive: true, isDeleted: false }).sort({ _id: 1 }).lean();
//         if (!activeAgents.length) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No active support agents available",
//             });
//         }

//         // console.log("Active Support Agents:", activeAgents);
//         // ===== Find least recently assigned agent =====
//         const lastAssignments = await SupportTicket.aggregate([
//             { $unwind: "$assignedDetails" },
//             {
//                 $match: {
//                     "assignedDetails.assignedTo": { $ne: null },
//                 },
//             },
//             {
//                 $group: {
//                     _id: "$assignedDetails.assignedTo",
//                     lastAssignedAt: { $max: "$assignedDetails.assignedAt" },
//                 },
//             },
//         ]);

//         //Convert results into a fast lookup map
//         const assignmentMap = new Map(
//             lastAssignments.map((a) => [a._id.toString(), a.lastAssignedAt])
//         );

//         //Find least recently assigned agent
//         let leastRecentlyAssigned = null;
//         let oldestDate = null;

//         for (const agent of activeAgents) {
//             const assignedAt = assignmentMap.get(agent._id.toString());

//             // Case 1: Agent has never been assigned → pick immediately
//             if (!assignedAt) {
//                 leastRecentlyAssigned = agent;
//                 break;
//             }

//             // Case 2: Find agent with oldest lastAssignedAt
//             if (!oldestDate || new Date(assignedAt) < new Date(oldestDate)) {
//                 oldestDate = assignedAt;
//                 leastRecentlyAssigned = agent;
//             }
//         }

//         const assignedAgent = leastRecentlyAssigned;

//         if (!assignedAgent) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No eligible agent found for assignment",
//             });
//         }


//         // ===== Generate unique ticket number =====
//         const ticketNumber = `TCKT-${Date.now()}`;

//         // ===== Create Ticket =====
//         const ticket = await SupportTicket.create({
//             ticketNumber,
//             customerId,
//             category,
//             subject,

//             // status: "IN_PROGRESS",
//             chatDetails: [
//                 {
//                     message: description,
//                     addedBy: customerId,
//                     addedAt: new Date(),
//                     addedByModel: "Customer"

//                 },
//             ],
//             createdBy,
//         });

//         // ===== SEND ADMIN NOTIFICATION =====
//         // Notify admin/support team about new ticket
//         try {
//             const customerForNotification = await CustomerModel.findById(customerId).lean();
//             const adminNotification = newSupportTicketAdminNotification({
//                 ticketNumber,
//                 customerName: customerForNotification?.fullName || customerForNotification?.firstName || 'Unknown',
//                 customerEmail: customerForNotification?.email,
//                 customerMobile: customerForNotification?.mobile,
//                 category,
//                 subject,

//                 description,
//             });

//             const emailResponse = sendAdminEmail(adminNotification)
//                 .then(result => {
//                     if (result.success) {
//                         console.log(`[Support Ticket] Admin notification sent for ticket ${ticketNumber}`);
//                     } else {
//                         console.error(`[Support Ticket] Admin notification failed for ticket ${ticketNumber}:`, result.error);
//                     }
//                 })
//                 .catch(err => console.error(`[Support Ticket] Admin notification error:`, err.message));
//             if (emailResponse && emailResponse.success === true && customerForNotification?._id) {
//                 await logEmail({
//                     recipientEmail: customerForNotification?.email,
//                     recipientName: customerForNotification?.fullName || "",
//                     emailType: "NEW_SUPPORT_TICKET_ADMIN_NOTIFICATION",
//                     subject: "New Support Ticket Created",
//                     content: "",
//                     relatedCustomerId: customerForNotification?._id,
//                     status: "SENT",
//                 });
//             }

//         } catch (notifyError) {
//             console.error(`[Support Ticket] Admin notification error for ${ticketNumber}:`, notifyError.message);
//         }

//         // ===== Assign to human support agent =====
//         const ticketDetails = await SupportTicket.findByIdAndUpdate(
//             ticket._id,
//             {
//                 $push: {
//                     assignedDetails: {
//                         assignedTo: assignedAgent._id,
//                         assignedAt: new Date(),
//                     },
//                 },
//             },
//             { new: true }
//         )
//             .populate("customerId", "fullName email mobile")
//             .populate("chatDetails.addedBy", "fullName email role")
//             .populate("assignedDetails.assignedTo", "fullName email")
//             .lean();

//         // Remove addedByModel and agentName from chatDetails response
//         if (ticketDetails?.chatDetails) {
//             ticketDetails.chatDetails.forEach(chat => {
//                 delete chat.addedByModel;
//                 delete chat.agentName;
//             });
//         }

//         return res.status(201).json({
//             success: true,
//             message: "Ticket created successfully. Our support team will assist you shortly.",
//             data: ticketDetails
//         });
//     } catch (error) {
//         console.error("❌ Error creating ticket:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Failed to create support ticket",
//             error: error.message,
//         });
//     }
// };

export const createSupportTicket = async (req, res) => {
    try {
        const { category, subject, description } = req.body;
        const customerId = req.user?._id || req.user?.id;
        const createdBy = req.user?._id || req.user?.id;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "Customer ID missing",
            });
        }

        if (!category || !subject || !description) {
            return res.status(400).json({
                success: false,
                message: "All fields are required",
            });
        }

        // ===== Find all active support agents =====
        const activeAgents = await UserModel.find({ role: "SUPPORT", isActive: true, isDeleted: false }).sort({ _id: 1 }).lean();
        if (!activeAgents.length) {
            return res.status(400).json({
                success: false,
                message: "No active support agents available",
            });
        }

        // console.log("Active Support Agents:", activeAgents);
        // ===== Find least recently assigned agent =====
        const lastAssignments = await SupportTicket.aggregate([
            { $unwind: "$assignedDetails" },
            {
                $match: {
                    "assignedDetails.assignedTo": { $ne: null },
                },
            },
            {
                $group: {
                    _id: "$assignedDetails.assignedTo",
                    lastAssignedAt: { $max: "$assignedDetails.assignedAt" },
                },
            },
        ]);

        //Convert results into a fast lookup map
        const assignmentMap = new Map(
            lastAssignments.map((a) => [a._id.toString(), a.lastAssignedAt])
        );

        //Find least recently assigned agent
        let leastRecentlyAssigned = null;
        let oldestDate = null;

        for (const agent of activeAgents) {
            const assignedAt = assignmentMap.get(agent._id.toString());

            // Case 1: Agent has never been assigned → pick immediately
            if (!assignedAt) {
                leastRecentlyAssigned = agent;
                break;
            }

            // Case 2: Find agent with oldest lastAssignedAt
            if (!oldestDate || new Date(assignedAt) < new Date(oldestDate)) {
                oldestDate = assignedAt;
                leastRecentlyAssigned = agent;
            }
        }

        const assignedAgent = leastRecentlyAssigned;

        if (!assignedAgent) {
            return res.status(400).json({
                success: false,
                message: "No eligible agent found for assignment",
            });
        }


        // ===== Generate unique ticket number =====
        const ticketNumber = `TCKT-${Date.now()}`;

        // ===== Upload attachments to S3 if any =====
        let attachments = [];
        const files = req.files?.photo || [];
        if (files.length > 0) {
            for (const file of files) {
                const uploadResult = await documentsUpload({
                    applicationId: customerId,
                    customerId,
                    file,
                    type: "PHOTO",
                });

                if (uploadResult.success) {
                    attachments.push({
                        s3Key: uploadResult.data.documentKey,
                        s3URL: uploadResult.data.documentUrl,
                        originalName: file.originalname,
                        mimeType: file.mimetype,
                        size: file.size,
                        uploadedAt: new Date(),
                    });
                }
            }
        }

        // ===== Create Ticket =====
        const ticket = await SupportTicket.create({
            ticketNumber,
            customerId,
            category,
            subject,

            // status: "IN_PROGRESS",
            chatDetails: [
                {
                    message: description,
                    attachments,
                    addedBy: customerId,
                    addedAt: new Date(),
                    addedByModel: "Customer"

                },
            ],
            createdBy,
        });

        // ===== SEND ADMIN NOTIFICATION =====
        // Notify admin/support team about new ticket
        try {
            const customerForNotification = await CustomerModel.findById(customerId).lean();
            const adminNotification = newSupportTicketAdminNotification({
                ticketNumber,
                customerName: customerForNotification?.fullName || customerForNotification?.firstName || 'Unknown',
                customerEmail: customerForNotification?.email,
                customerMobile: customerForNotification?.mobile,
                category,
                subject,

                description,
            });

            const emailResponse = sendAdminEmail(adminNotification)
                .then(result => {
                    if (result.success) {
                        console.log(`[Support Ticket] Admin notification sent for ticket ${ticketNumber}`);
                    } else {
                        console.error(`[Support Ticket] Admin notification failed for ticket ${ticketNumber}:`, result.error);
                    }
                })
                .catch(err => console.error(`[Support Ticket] Admin notification error:`, err.message));
            if (emailResponse && emailResponse.success === true && customerForNotification?._id) {
                await logEmail({
                    recipientEmail: customerForNotification?.email,
                    recipientName: customerForNotification?.fullName || "",
                    emailType: "NEW_SUPPORT_TICKET_ADMIN_NOTIFICATION",
                    subject: "New Support Ticket Created",
                    content: "",
                    relatedCustomerId: customerForNotification?._id,
                    status: "SENT",
                });
            }

        } catch (notifyError) {
            console.error(`[Support Ticket] Admin notification error for ${ticketNumber}:`, notifyError.message);
        }

        // ===== Assign to human support agent =====
        const ticketDetails = await SupportTicket.findByIdAndUpdate(
            ticket._id,
            {
                $push: {
                    assignedDetails: {
                        assignedTo: assignedAgent._id,
                        assignedAt: new Date(),
                    },
                },
            },
            { new: true }
        )
            .populate("customerId", "fullName email mobile")
            .populate("chatDetails.addedBy", "fullName email role")
            .populate("assignedDetails.assignedTo", "fullName email")
            .lean();

        // Remove addedByModel and agentName from chatDetails response
        if (ticketDetails?.chatDetails) {
            ticketDetails.chatDetails.forEach(chat => {
                delete chat.addedByModel;
                delete chat.agentName;
            });
        }

        return res.status(201).json({
            success: true,
            message: "Ticket created successfully. Our support team will assist you shortly.",
            data: ticketDetails
        });
    } catch (error) {
        console.error("❌ Error creating ticket:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create support ticket",
            error: error.message,
        });
    }
};






// export const getAllTickets = async (req, res) => {
//     try {
//         const { id: userId, role } = req.user;
//         const { page = 1, limit = 10, search, status, priority, category, dateRange, startDate, endDate } = req.query;

//         const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
//         const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
//         const skip = (pageNumber - 1) * limitNumber;

//         // -----------------------
//         // Build Filters
//         // -----------------------
//         const filter = {};

//         // CUSTOMER → Only own tickets
//         if (role === "CUSTOMER") {
//             filter.customerId = userId;
//         }

//         // SUPPORT → Tickets assigned ONLY to that support agent
//         if (role === "SUPPORT") {
//             filter["assignedDetails.assignedTo"] = userId;
//         }

//         // ADMIN → No restriction (sees all)

//         // Search
//         if (search) {
//             const regex = new RegExp(search, "i");

//             filter.$or = [
//                 { ticketNumber: regex },
//                 { category: regex },
//                 { subject: regex },
//             ];
//         }

//         // Filters
//         if (status) filter.status = status;
//         if (priority) filter.priority = priority;
//         if (category) filter.category = category;

//         // Date Range Filter (IST to UTC conversion)
//         // Backend stores UTC, user searches in IST (+05:30)
//         if (dateRange || startDate || endDate) {
//             let dateFilter = {};

//             // Helper to get IST date string (YYYY-MM-DD)
//             const getISTDateString = (date) => {
//                 const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
//                 const istDate = new Date(date.getTime() + istOffset);
//                 return istDate.toISOString().split('T')[0];
//             };

//             // Helper to validate and parse date
//             const parseISTDate = (dateStr, isEndOfDay = false) => {
//                 if (!dateStr || typeof dateStr !== 'string') return null;
//                 // Validate date format (YYYY-MM-DD)
//                 const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
//                 if (!dateRegex.test(dateStr)) return null;

//                 const timeStr = isEndOfDay ? "T23:59:59.999+05:30" : "T00:00:00+05:30";
//                 const parsedDate = new Date(dateStr + timeStr);

//                 // Check if date is valid
//                 if (isNaN(parsedDate.getTime())) return null;
//                 return parsedDate;
//             };

//             const now = new Date();
//             const todayIST = getISTDateString(now);

//             switch (dateRange) {
//                 case "today":
//                     dateFilter = {
//                         $gte: new Date(todayIST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "yesterday":
//                     const yesterdayDate = new Date(now);
//                     yesterdayDate.setDate(yesterdayDate.getDate() - 1);
//                     const yesterdayIST = getISTDateString(yesterdayDate);
//                     dateFilter = {
//                         $gte: new Date(yesterdayIST + "T00:00:00+05:30"),
//                         $lte: new Date(yesterdayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "this_week":
//                     const weekStartDate = new Date(now);
//                     const dayOfWeek = weekStartDate.getDay();
//                     weekStartDate.setDate(weekStartDate.getDate() - dayOfWeek);
//                     const weekStartIST = getISTDateString(weekStartDate);
//                     dateFilter = {
//                         $gte: new Date(weekStartIST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "last_7_days":
//                     const last7Date = new Date(now);
//                     last7Date.setDate(last7Date.getDate() - 7);
//                     const last7IST = getISTDateString(last7Date);
//                     dateFilter = {
//                         $gte: new Date(last7IST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "this_month":
//                     const monthStartIST = todayIST.slice(0, 7) + "-01";
//                     dateFilter = {
//                         $gte: new Date(monthStartIST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "last_30_days":
//                     const last30Date = new Date(now);
//                     last30Date.setDate(last30Date.getDate() - 30);
//                     const last30IST = getISTDateString(last30Date);
//                     dateFilter = {
//                         $gte: new Date(last30IST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 case "this_year":
//                     const yearStartIST = todayIST.slice(0, 4) + "-01-01";
//                     dateFilter = {
//                         $gte: new Date(yearStartIST + "T00:00:00+05:30"),
//                         $lte: new Date(todayIST + "T23:59:59.999+05:30")
//                     };
//                     break;

//                 default:
//                     break;
//             }

//             // Custom date range with startDate and/or endDate
//             if (startDate) {
//                 const parsedStartDate = parseISTDate(startDate, false);
//                 if (parsedStartDate) {
//                     dateFilter.$gte = parsedStartDate;
//                 }
//             }
//             if (endDate) {
//                 const parsedEndDate = parseISTDate(endDate, true);
//                 if (parsedEndDate) {
//                     dateFilter.$lte = parsedEndDate;
//                 }
//             }

//             if (Object.keys(dateFilter).length > 0) {
//                 filter.createdAt = dateFilter;
//             }
//         }

//         // Fetch Data
//         const totalTickets = await SupportTicket.countDocuments(filter);

//         const tickets = await SupportTicket.find(filter)
//             .select("-__v -remarks.addedBy")
//             .populate({
//                 path: "customerId",
//                 select: "fullName email mobile",
//                 match: search
//                     ? { fullName: { $regex: search, $options: "i" } }
//                     : {},
//             })
//             .populate("chatDetails.addedBy", "fullName email role")
//             .populate("assignedDetails.assignedTo", "fullName email")
//             .populate({
//                 path: "assignedBy",
//                 select: "fullName email",
//             })
//             .skip(skip)
//             .limit(limitNumber)
//             .sort({ createdAt: -1 })
//             .lean();


//         return res.status(200).json({
//             success: true,
//             message: "Support tickets fetched successfully.",
//             pagination: {
//                 total: totalTickets,
//                 page: pageNumber,
//                 limit: limitNumber,
//                 totalPages: Math.ceil(totalTickets / limitNumber),
//             },
//             data: tickets,
//         });
//     } catch (error) {
//         console.error("❌ Error fetching tickets:", error);
//         return res.status(500).json({
//             success: false,
//             message: "An error occurred while fetching support tickets.",
//             error: error.message,
//         });
//     }
// };


export const getAllTickets = async (req, res) => {
    try {
        const { id: userId, role } = req.user;
        const { page = 1, limit = 10, search, status, /* priority, */ category, dateRange, startDate, endDate, assignedTo } = req.query;

        const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
        const limitNumber = Math.max(parseInt(limit, 10) || 10, 1);
        const skip = (pageNumber - 1) * limitNumber;

        // -----------------------
        // Build Filters
        // -----------------------
        const filter = {
            deleted: { $ne: true }  // Include deleted:false and documents without deleted field
        };

        // CUSTOMER → Only own tickets
        if (role === "CUSTOMER") {
            filter.customerId = userId;
        }

        // SUPPORT → Only assigned tickets
        if (role === "SUPPORT") {
            filter["assignedDetails.assignedTo"] = userId;
        }

        // ADMIN & CEO → See all tickets (no filter needed)

        // Filter by specific support agent (for ADMIN/CEO to see particular support's tickets)
        if (assignedTo && (role === "ADMIN" || role === "CEO")) {
            filter["assignedDetails.assignedTo"] = new mongoose.Types.ObjectId(assignedTo);
        }

        // Search
        if (search) {
            const regex = new RegExp(search, "i");

            filter.$or = [
                { ticketNumber: regex },
                { category: regex },
                { subject: regex },
            ];
        }

        // Filters
        if (status) filter.status = status;
        // if (priority) filter.priority = priority;
        if (category) filter.category = category;

        // Date Range Filter (IST to UTC conversion)
        // Backend stores UTC, user searches in IST (+05:30)
        if (dateRange || startDate || endDate) {
            let dateFilter = {};

            // Helper to get IST date string (YYYY-MM-DD)
            const getISTDateString = (date) => {
                const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
                const istDate = new Date(date.getTime() + istOffset);
                return istDate.toISOString().split('T')[0];
            };

            // Helper to validate and parse date
            const parseISTDate = (dateStr, isEndOfDay = false) => {
                if (!dateStr || typeof dateStr !== 'string') return null;
                // Validate date format (YYYY-MM-DD)
                const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
                if (!dateRegex.test(dateStr)) return null;

                const timeStr = isEndOfDay ? "T23:59:59.999+05:30" : "T00:00:00+05:30";
                const parsedDate = new Date(dateStr + timeStr);

                // Check if date is valid
                if (isNaN(parsedDate.getTime())) return null;
                return parsedDate;
            };

            const now = new Date();
            const todayIST = getISTDateString(now);

            switch (dateRange) {
                case "today":
                    dateFilter = {
                        $gte: new Date(todayIST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "yesterday":
                    const yesterdayDate = new Date(now);
                    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
                    const yesterdayIST = getISTDateString(yesterdayDate);
                    dateFilter = {
                        $gte: new Date(yesterdayIST + "T00:00:00+05:30"),
                        $lte: new Date(yesterdayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "this_week":
                    const weekStartDate = new Date(now);
                    const dayOfWeek = weekStartDate.getDay();
                    weekStartDate.setDate(weekStartDate.getDate() - dayOfWeek);
                    const weekStartIST = getISTDateString(weekStartDate);
                    dateFilter = {
                        $gte: new Date(weekStartIST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "last_7_days":
                    const last7Date = new Date(now);
                    last7Date.setDate(last7Date.getDate() - 7);
                    const last7IST = getISTDateString(last7Date);
                    dateFilter = {
                        $gte: new Date(last7IST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "this_month":
                    const monthStartIST = todayIST.slice(0, 7) + "-01";
                    dateFilter = {
                        $gte: new Date(monthStartIST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "last_30_days":
                    const last30Date = new Date(now);
                    last30Date.setDate(last30Date.getDate() - 30);
                    const last30IST = getISTDateString(last30Date);
                    dateFilter = {
                        $gte: new Date(last30IST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                case "this_year":
                    const yearStartIST = todayIST.slice(0, 4) + "-01-01";
                    dateFilter = {
                        $gte: new Date(yearStartIST + "T00:00:00+05:30"),
                        $lte: new Date(todayIST + "T23:59:59.999+05:30")
                    };
                    break;

                default:
                    break;
            }

            // Custom date range with startDate and/or endDate
            if (startDate) {
                const parsedStartDate = parseISTDate(startDate, false);
                if (parsedStartDate) {
                    dateFilter.$gte = parsedStartDate;
                }
            }
            if (endDate) {
                const parsedEndDate = parseISTDate(endDate, true);
                if (parsedEndDate) {
                    dateFilter.$lte = parsedEndDate;
                }
            }

            if (Object.keys(dateFilter).length > 0) {
                filter.createdAt = dateFilter;
            }
        }

        // Fetch Data
        const totalTickets = await SupportTicket.countDocuments(filter);

        const tickets = await SupportTicket.find(filter)
            .select("-__v -remarks.addedBy")
            .populate({
                path: "customerId",
                select: "fullName email mobile",
                match: search
                    ? { fullName: { $regex: search, $options: "i" } }
                    : {},
            })
            .populate("chatDetails.addedBy", "fullName email role mobile")
            .populate("assignedDetails.assignedTo", "fullName email")
            .populate({
                path: "assignedBy",
                select: "fullName email",
            })
            .skip(skip)
            .limit(limitNumber)
            .sort({ createdAt: -1 })
            .lean();

        // Add customerRaisedAt and supportRepliedAt, remove chatDetails from response
        tickets.forEach(ticket => {
            // customerRaisedAt = when ticket was created
            ticket.customerRaisedAt = ticket.createdAt;

            // supportRepliedAt = first reply from support/admin (User model)
            ticket.supportRepliedAt = null;
            if (ticket.chatDetails && ticket.chatDetails.length > 0) {
                // Find first message from User (Support/Admin)
                const supportReply = ticket.chatDetails.find(chat => {
                    // Check if addedBy has role (populated) or check addedByModel
                    return chat.addedBy?.role === "SUPPORT" ||
                        chat.addedBy?.role === "ADMIN" ||
                        chat.addedByModel === "User";
                });
                if (supportReply) {
                    ticket.supportRepliedAt = supportReply.addedAt;
                }
            }

            // Remove chatDetails from response (not needed in list view)
            // delete ticket.chatDetails;
        });


        // Refresh expired S3 pre-signed URLs
        await refreshS3Urls(tickets);

        return res.status(200).json({
            success: true,
            message: "Support tickets fetched successfully.",
            pagination: {
                total: totalTickets,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(totalTickets / limitNumber),
            },
            data: tickets,
        });
    } catch (error) {
        console.error("❌ Error fetching tickets:", error);
        return res.status(500).json({
            success: false,
            message: "An error occurred while fetching support tickets.",
            error: error.message,
        });
    }
};





// Get user’s own tickets
export const getUserTickets = async (req, res) => {
    try {
        const { id } = req.params;
        const tickets = await SupportTicket.find({ _id: id }).lean()
            .populate('chatDetails.addedBy', 'fullName email role mobile')
            .sort({ createdAt: -1 });

        // Refresh expired S3 pre-signed URLs
        await refreshS3Urls(tickets);

        res.json({ success: true, data: tickets });
    } catch (error) {
        res.status(500).json({ success: false, message: "Server error", error: error.message });
    }
};


export const updateTicket = async (req, res) => {
    try {
        const { _id: userId, role } = req.user;
        const { id } = req.params;
        const { description, status, ...rest } = req.body;

        // ===== Validate Ticket =====
        const existing = await SupportTicket.findById(id);
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Ticket not found",
            });
        }

        const updateObj = {};
        const setData = { ...rest };

        // ===================== CUSTOMER REOPEN TICKET =======================
        // Customer can only reopen a CLOSED ticket (without message)
        if (role === "CUSTOMER" && status === "REOPENED") {
            if (existing.status !== "CLOSED") {
                return res.status(400).json({
                    success: false,
                    message: "Only closed tickets can be reopened.",
                });
            }
            setData.status = "REOPENED";
        }

        // ===================== ADD CHAT MESSAGE =======================
        if (description && typeof description === "string" && description.trim() !== "") {

            // ❌ BLOCK: Customer cannot reply on CLOSED ticket
            if (role === "CUSTOMER" && existing.status === "CLOSED") {
                return res.status(403).json({
                    success: false,
                    message: "Cannot reply on a closed ticket. Please reopen the ticket first.",
                });
            }

            const addedByModel = role === "CUSTOMER" ? "Customer" : "User";

            // ✅ AUTO STATUS CYCLE BASED ON WHO REPLIES
            // SUPPORT/ADMIN replies → CLOSED (on OPEN or REOPENED ticket)
            let newStatus = existing.status;

            if (role === "SUPPORT" || role === "ADMIN") {
                // Support/Admin reply closes the ticket
                newStatus = "CLOSED";
                setData.status = "CLOSED";
            }

            updateObj.$push = {
                chatDetails: {
                    message: description.trim(),
                    addedBy: userId,
                    addedByModel,
                    addedAt: new Date(),
                    statusAtReply: newStatus,
                },
            };
        }

        // =============== MANUAL STATUS UPDATE (for non-customer roles) =================
        if (status && !setData.status && role !== "CUSTOMER") {
            setData.status = status;
        }

        // =============== APPLY SET DATA =================
        if (Object.keys(setData).length > 0) {
            updateObj.$set = setData;
        }

        // =============== NO VALID UPDATE =================
        if (!updateObj.$push && !updateObj.$set) {
            return res.status(400).json({
                success: false,
                message: "No valid fields provided to update.",
            });
        }

        // =============== PERFORM UPDATE ===================
        const updatedTicket = await SupportTicket.findByIdAndUpdate(
            id,
            updateObj,
            { new: true }
        )
            .populate("customerId", "fullName email mobile")
            .populate("chatDetails.addedBy", "fullName email role")
            .populate("assignedDetails.assignedTo", "fullName email")
            .lean();

        // Remove addedByModel and agentName from chatDetails response
        if (updatedTicket?.chatDetails) {
            updatedTicket.chatDetails.forEach(chat => {
                delete chat.addedByModel;
                delete chat.agentName;
            });
        }

        // Refresh expired S3 pre-signed URLs
        await refreshS3Urls(updatedTicket);

        return res.status(200).json({
            success: true,
            message: "Ticket updated successfully.",
            data: updatedTicket,
        });

    } catch (error) {
        console.error("Error updating ticket:", error);
        return res.status(500).json({
            success: false,
            message: "Server error.",
            error: error.message,
        });
    }
};



// export const updateTicket = async (req, res) => {
//     try {
//         const { _id: userId, role } = req.user;   // USER / CUSTOMER / ADMIN
//         const { id } = req.params;
//         const { description, status, ...rest } = req.body;

//         // ===== Validate Ticket =====
//         const existing = await SupportTicket.findById(id);
//         if (!existing) {
//             return res.status(404).json({
//                 success: false,
//                 message: "Ticket not found",
//             });
//         }

//         const updateObj = {};
//         const setData = { ...rest };

//         // ===================== ADD CHAT MESSAGE =======================
//         if (description && typeof description === "string" && description.trim() !== "") {
//             const addedByModel = role === "CUSTOMER" ? "Customer" : "User";

//             // ✅ AUTO STATUS CYCLE BASED ON WHO REPLIES
//             // SUPPORT/ADMIN replies → CLOSED
//             // CUSTOMER replies to CLOSED → REOPENED
//             let newStatus = existing.status; // Default: keep current status

//             if (role === "SUPPORT" || role === "ADMIN") {
//                 // Support/Admin reply always closes the ticket
//                 newStatus = "CLOSED";
//                 setData.status = "CLOSED";
//             } else if (role === "CUSTOMER") {
//                 // Customer reply to CLOSED ticket → REOPENED
//                 if (existing.status === "CLOSED") {
//                     newStatus = "REOPENED";
//                     setData.status = "REOPENED";
//                 }
//                 // Customer reply to OPEN ticket → stays OPEN (no change needed)
//             }

//             updateObj.$push = {
//                 chatDetails: {
//                     message: description.trim(),
//                     addedBy: userId,
//                     addedByModel,
//                     addedAt: new Date(),
//                     statusAtReply: newStatus,
//                 },
//             };
//         }

//         // =============== MANUAL STATUS UPDATE (only if no auto status set) =================
//         if (status && !setData.status) {
//             setData.status = status;
//         }

//         // =============== APPLY SET DATA =================
//         if (Object.keys(setData).length > 0) {
//             updateObj.$set = setData;
//         }

//         // =============== NO VALID UPDATE =================
//         if (!updateObj.$push && !updateObj.$set) {
//             return res.status(400).json({
//                 success: false,
//                 message: "No valid fields provided to update.",
//             });
//         }

//         // =============== PERFORM UPDATE ===================
//         const updatedTicket = await SupportTicket.findByIdAndUpdate(
//             id,
//             updateObj,
//             { new: true }
//         )
//             .populate("customerId", "fullName email mobile")
//             .populate("chatDetails.addedBy", "fullName email role")
//             .populate("assignedDetails.assignedTo", "fullName email")
//             .lean();

//         // Remove addedByModel and agentName from chatDetails
//         if (updatedTicket?.chatDetails) {
//             updatedTicket.chatDetails.forEach(chat => {
//                 delete chat.addedByModel;
//                 delete chat.agentName;
//             });
//         }

//         return res.status(200).json({
//             success: true,
//             message: "Ticket updated successfully.",
//             data: updatedTicket,
//         });

//     } catch (error) {
//         console.error("Error updating ticket:", error);
//         return res.status(500).json({
//             success: false,
//             message: "Server error.",
//             error: error.message,
//         });
//     }
// };


export const softDeleteTicket = async (req, res) => {
    try {
        const { id } = req.params;
        const deletedBy = req.user?.id;

        const ticket = await SupportTicket.findById(id);
        if (!ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found" });
        }

        if (ticket.deleted) {
            return res.status(400).json({ success: false, message: "Ticket already deleted" });
        }

        ticket.deleted = true;
        ticket.deletedAt = new Date();
        ticket.deletedBy = deletedBy;

        await ticket.save();

        return res.json({
            success: true,
            message: "Support ticket deleted successfully"
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Server error",
            error: error.message,
        });
    }
};


export const assignTicket = async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { assignedTo } = req.body;
        const assignedBy = req.user?.id; // jo assign kar raha hai (admin/user)

        //  Check if ticket exists
        const ticket = await SupportTicket.findById(ticketId);
        if (!ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found" });
        }

        //  Check if assigned user exists
        const user = await UserModel.findById(assignedTo);
        if (!user) {
            return res.status(404).json({ success: false, message: "Assigned user not found" });
        }

        //  Update ticket
        // ticket.assignedTo = assignedTo;
        // ticket.assignedBy = assignedBy;
        // ticket.assignedAt = new Date();
        // ticket.status = "IN_PROGRESS";
        // await ticket.save();
        const updatedTicket = await SupportTicket.findByIdAndUpdate(
            ticket._id,
            {
                $set: {
                    assignedBy,
                    status: "IN_PROGRESS",
                },
                $push: {
                    assignedDetails: {
                        assignedTo: assignedTo,
                        assignedAt: new Date(),
                    },
                },
            },
            { new: true }
        );
        res.status(200).json({
            success: true,
            message: "Ticket assigned successfully",
            updatedTicket
        });
    } catch (error) {
        console.error("Error assigning ticket:", error);
        res.status(500).json({ success: false, message: "Server error", error: error.message });
    }
};


export const ticketSummary = async (req, res) => {
    try {
        const { id: userId, role } = req.user;

        // 🔥 Role based match condition
        const matchCondition = {
            deleted: { $ne: true }  // Include deleted:false and documents without deleted field
        };

        // -----------------------
        // Role based filtering
        // -----------------------
        // CUSTOMER → Only own tickets
        if (role === "CUSTOMER") {
            matchCondition.customerId = new mongoose.Types.ObjectId(userId);
        }

        // SUPPORT → Only assigned tickets
        if (role === "SUPPORT") {
            matchCondition.assignedDetails = {
                $elemMatch: {
                    assignedTo: new mongoose.Types.ObjectId(userId)
                }
            };
        }

        // ADMIN & CEO → See all tickets (no filter needed)


        // Get today's date range (start and end of day)
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const todayEnd = new Date();
        todayEnd.setHours(23, 59, 59, 999);

        const summary = await SupportTicket.aggregate([
            {
                $match: matchCondition
            },
            {
                $group: {
                    _id: null,

                    totalTickets: { $sum: 1 },

                    todayTickets: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $gte: ["$createdAt", todayStart] },
                                        { $lte: ["$createdAt", todayEnd] }
                                    ]
                                },
                                1,
                                0
                            ]
                        }
                    },

                    totalOpen: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "OPEN"] }, 1, 0]
                        }
                    },

                    totalClosed: {
                        $sum: {
                            $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0]
                        }
                    },

                    // totalReopened: {
                    //     $sum: {
                    //         $cond: [{ $eq: ["$status", "REOPENED"] }, 1, 0]
                    //     }
                    // },

                    // totalUrgent: {
                    //     $sum: {
                    //         $cond: [{ $eq: ["$priority", "URGENT"] }, 1, 0]
                    //     }
                    // }
                }
            },
            {
                $project: {
                    _id: 0,
                    totalTickets: 1,
                    todayTickets: 1,
                    totalOpen: 1,
                    totalClosed: 1,
                    // totalReopened: 1,
                    // totalUrgent: 1
                }
            }
        ]);

        const result = summary[0] || {
            totalTickets: 0,
            todayTickets: 0,
            totalOpen: 0,
            totalClosed: 0,
            // totalReopened: 0,
            // totalUrgent: 0
        };

        return res.status(200).json({
            success: true,
            message: "Ticket summary fetched successfully",
            summary: result
        });

    } catch (error) {
        console.error("Error fetching ticket summary:", error);
        return res.status(500).json({
            success: false,
            message: "An error occurred while fetching ticket summary",
            error: error.message
        });
    }
};



// Support Dashboard Summary API - with date range filter and support agent specific data
export const supportDashboardSummary = async (req, res) => {
    try {
        const { id: userId, role } = req.user;
        const { dateRange, supportId } = req.query;

        // Helper to get IST date string (YYYY-MM-DD)
        const getISTDateString = (date) => {
            const istOffset = 5.5 * 60 * 60 * 1000;
            const istDate = new Date(date.getTime() + istOffset);
            return istDate.toISOString().split('T')[0];
        };

        const now = new Date();
        const todayIST = getISTDateString(now);

        // Default: No date filter (show all data)
        let dateFilter = null;

        // Apply date range filter only if provided
        switch (dateRange) {
            case "all":
                // No date filter - show all data
                dateFilter = null;
                break;
            case "today":
                dateFilter = {
                    $gte: new Date(todayIST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;
            case "yesterday":
                const yesterdayDate = new Date(now);
                yesterdayDate.setDate(yesterdayDate.getDate() - 1);
                const yesterdayIST = getISTDateString(yesterdayDate);
                dateFilter = {
                    $gte: new Date(yesterdayIST + "T00:00:00+05:30"),
                    $lte: new Date(yesterdayIST + "T23:59:59.999+05:30")
                };
                break;

            case "this_week":
                const weekStartDate = new Date(now);
                const dayOfWeek = weekStartDate.getDay();
                weekStartDate.setDate(weekStartDate.getDate() - dayOfWeek);
                const weekStartIST = getISTDateString(weekStartDate);
                dateFilter = {
                    $gte: new Date(weekStartIST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;

            case "last_7_days":
                const last7Date = new Date(now);
                last7Date.setDate(last7Date.getDate() - 7);
                const last7IST = getISTDateString(last7Date);
                dateFilter = {
                    $gte: new Date(last7IST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;

            case "this_month":
                const monthStartIST = todayIST.slice(0, 7) + "-01";
                dateFilter = {
                    $gte: new Date(monthStartIST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;

            case "last_30_days":
                const last30Date = new Date(now);
                last30Date.setDate(last30Date.getDate() - 30);
                const last30IST = getISTDateString(last30Date);
                dateFilter = {
                    $gte: new Date(last30IST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;

            case "this_year":
                const yearStartIST = todayIST.slice(0, 4) + "-01-01";
                dateFilter = {
                    $gte: new Date(yearStartIST + "T00:00:00+05:30"),
                    $lte: new Date(todayIST + "T23:59:59.999+05:30")
                };
                break;

            default:
                // Default: today (already set)
                break;
        }

        // Build match condition
        const matchCondition = {
            deleted: { $ne: true }
        };

        // Add date filter only if provided
        if (dateFilter) {
            matchCondition.createdAt = dateFilter;
        }

        // Role based filtering
        if (role === "SUPPORT") {
            // Support sees only their own data
            matchCondition["assignedDetails.assignedTo"] = new mongoose.Types.ObjectId(userId);
        } else if ((role === "ADMIN" || role === "CEO") && supportId) {
            // Admin/CEO can filter by specific support agent
            matchCondition["assignedDetails.assignedTo"] = new mongoose.Types.ObjectId(supportId);
        }

        // Get summary based on dateRange filter
        const summaryMatchCondition = {
            deleted: { $ne: true }
        };

        // Add date filter only if provided
        if (dateFilter) {
            summaryMatchCondition.createdAt = dateFilter;
        }

        // 🔥 ADD THIS ROLE FILTER
        if (role === "SUPPORT") {
            summaryMatchCondition["assignedDetails.assignedTo"] =
                new mongoose.Types.ObjectId(userId);
        } else if ((role === "ADMIN" || role === "CEO") && supportId) {
            summaryMatchCondition["assignedDetails.assignedTo"] =
                new mongoose.Types.ObjectId(supportId);
        }

        const todaySummary = await SupportTicket.aggregate([
            {
                $match: summaryMatchCondition
            },
            {
                $group: {
                    _id: null,
                    totalTickets: { $sum: 1 },
                    totalOpen: {
                        $sum: { $cond: [{ $eq: ["$status", "OPEN"] }, 1, 0] }
                    },
                    totalClosed: {
                        $sum: { $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0] }
                    },
                    totalReopened: {
                        $sum: { $cond: [{ $eq: ["$status", "REOPENED"] }, 1, 0] }
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    totalTickets: 1,
                    totalOpen: 1,
                    totalClosed: 1,
                    totalReopened: 1
                }
            }
        ]);

        let summary = todaySummary[0] || {
            totalTickets: 0,
            totalOpen: 0,
            totalClosed: 0,
            totalReopened: 0
        };

        // For ADMIN/CEO: Get ALL support agents with their ticket counts
        // DocumentDB Compatible - Using separate queries instead of $lookup with pipeline
        let supportAgentsSummary = [];
        if ((role === "ADMIN" || role === "CEO") && !supportId) {
            // Step 1: Get all active support agents
            const supportAgents = await UserModel.find({
                role: "SUPPORT",
                isActive: true,
                isDeleted: false
            }).select('_id fullName').lean();

            // Step 2: Build ticket match condition (same as lookupMatchConditions logic)
            const ticketMatchCondition = {
                deleted: { $ne: true }
            };

            // Add date filter only if provided
            if (dateFilter) {
                ticketMatchCondition.createdAt = dateFilter;
            }

            // Step 3: Get ticket counts grouped by assignedTo using $unwind + $group
            const ticketsByAgent = await SupportTicket.aggregate([
                { $match: ticketMatchCondition },
                { $unwind: "$assignedDetails" },
                {
                    $group: {
                        _id: "$assignedDetails.assignedTo",
                        totalTickets: { $sum: 1 },
                        totalOpen: {
                            $sum: { $cond: [{ $eq: ["$status", "OPEN"] }, 1, 0] }
                        },
                        totalClosed: {
                            $sum: { $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0] }
                        },
                        totalReopened: {
                            $sum: { $cond: [{ $eq: ["$status", "REOPENED"] }, 1, 0] }
                        }
                    }
                }
            ]);

            // Step 4: Create a map of agent ticket counts
            const agentTicketMap = new Map();
            ticketsByAgent.forEach(item => {
                if (item._id) {
                    agentTicketMap.set(item._id.toString(), {
                        totalTickets: item.totalTickets,
                        totalOpen: item.totalOpen,
                        totalClosed: item.totalClosed,
                        totalReopened: item.totalReopened
                    });
                }
            });

            // Step 5: Merge support agents with their ticket counts
            supportAgentsSummary = supportAgents.map(agent => {
                const ticketData = agentTicketMap.get(agent._id.toString()) || {
                    totalTickets: 0,
                    totalOpen: 0,
                    totalClosed: 0,
                    totalReopened: 0
                };

                return {
                    supportName: agent.fullName,
                    totalTickets: ticketData.totalTickets,
                    totalOpen: ticketData.totalOpen,
                    totalClosed: ticketData.totalClosed,
                    totalReopened: ticketData.totalReopened
                };
            });

            // Sort by totalTickets descending
            supportAgentsSummary.sort((a, b) => b.totalTickets - a.totalTickets);
        }

        const response = {
            success: true,
            message: "Support dashboard summary fetched successfully",
            dateRange: dateRange || "all",
            summary: summary,
            supportAgentsSummary: supportAgentsSummary
        };

        return res.status(200).json(response);

    } catch (error) {
        console.error("Error fetching support dashboard summary:", error);
        return res.status(500).json({
            success: false,
            message: "An error occurred while fetching support dashboard summary",
            error: error.message
        });
    }
};


export const supportTrendByPeriod = async (req, res) => {
    try {
        const { filter } = req.query;
        const { role, _id: userId } = req.user;

        if (!filter || !["month", "week"].includes(filter)) {
            return res.status(400).json({
                success: false,
                message: "filter must be 'month' or 'week'"
            });
        }

        const now = new Date();

        // ===== IST helper =====
        const getISTDate = (date) => {
            return new Date(date.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        };

        const istNow = getISTDate(now);

        let startDate, endDate;

        // ================= MONTH =================
        if (filter === "month") {

            startDate = new Date(istNow.getFullYear(), istNow.getMonth(), 1);
            startDate.setHours(0, 0, 0, 0);

            endDate = new Date(istNow.getFullYear(), istNow.getMonth() + 1, 0);
            endDate.setHours(23, 59, 59, 999);
        }

        // ================= WEEK =================
        if (filter === "week") {

            const day = istNow.getDay(); // 0 = Sunday
            startDate = new Date(istNow);
            startDate.setDate(istNow.getDate() - day);
            startDate.setHours(0, 0, 0, 0);

            endDate = new Date(startDate);
            endDate.setDate(startDate.getDate() + 6);
            endDate.setHours(23, 59, 59, 999);
        }

        // Convert IST → UTC for DB match
        const startUTC = new Date(startDate.toISOString());
        const endUTC = new Date(endDate.toISOString());

        // ===== Base Match =====
        const matchStage = {
            createdAt: { $gte: startUTC, $lte: endUTC },
            deleted: { $ne: true }
        };

        const pipeline = [
            { $match: matchStage },
            { $unwind: "$assignedDetails" }
        ];

        // ✅ SUPPORT → only own tickets
        if (role === "SUPPORT") {
            pipeline.push({
                $match: {
                    "assignedDetails.assignedTo": new mongoose.Types.ObjectId(userId)
                }
            });
        }

        pipeline.push(
            {
                $lookup: {
                    from: "users",
                    localField: "assignedDetails.assignedTo",
                    foreignField: "_id",
                    as: "supportUser"
                }
            },
            { $unwind: "$supportUser" },
            {
                $group: {
                    _id: {
                        date: {
                            $dateToString: {
                                format: "%Y-%m-%d",
                                date: "$createdAt",
                                timezone: "Asia/Kolkata"
                            }
                        },
                        supportName: "$supportUser.fullName"
                    },
                    totalTickets: { $sum: 1 },
                    open: {
                        $sum: { $cond: [{ $eq: ["$status", "OPEN"] }, 1, 0] }
                    },
                    closed: {
                        $sum: { $cond: [{ $eq: ["$status", "CLOSED"] }, 1, 0] }
                    },
                    reopened: {
                        $sum: { $cond: [{ $eq: ["$status", "REOPENED"] }, 1, 0] }
                    }
                }
            }
        );

        const ticketData = await SupportTicket.aggregate(pipeline);

        const daily = ticketData
            .map(item => ({
                date: item._id.date,
                supportName: item._id.supportName,
                totalTickets: item.totalTickets,
                open: item.open,
                closed: item.closed,
                reopened: item.reopened
            }))
            .sort((a, b) => new Date(a.date) - new Date(b.date));

        return res.status(200).json({
            success: true,
            filter,
            trends: { daily }
        });

    } catch (error) {
        console.error("Support trend error:", error);
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
};

