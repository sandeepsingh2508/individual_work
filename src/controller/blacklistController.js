import { BlacklistModel } from "../model/blacklistModel.js";
import { CustomerModel } from "../model/customerModel.js";
import { ApplicationModel } from "../model/applicationModel.js";

//unblocked
export const toggleBlacklistStatus = async (req, res) => {
    try {
        const { id: customerId } = req.params;

        if (!customerId) {
            return res.status(400).json({
                success: false,
                message: "customerId is required",
            });
        }

        // --- Fetch customer ---
        const customer = await CustomerModel.findById(customerId)
            .select("panCard aadhaarNumber mobile email")
            .lean();

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: "Customer not found",
            });
        }

        // --- Build blacklist match conditions from customer's identifiers ---
        const blacklistConditions = [];
        if (customer.panCard) blacklistConditions.push({ type: "PAN", value: customer.panCard.trim().toUpperCase() });
        if (customer.aadhaarNumber) blacklistConditions.push({ type: "AADHAAR", value: customer.aadhaarNumber.trim() });
        if (customer.mobile) blacklistConditions.push({ type: "MOBILE", value: customer.mobile.trim() });
        if (customer.email) blacklistConditions.push({ type: "EMAIL", value: customer.email.trim().toLowerCase() });

        let blacklistDeactivated = 0;

        // --- Deactivate all matching blacklist entries one by one ---
        // Using individual updates to avoid unique index (type+value+isActive) conflicts
        if (blacklistConditions.length > 0) {
            const activeEntries = await BlacklistModel.find({
                $or: blacklistConditions,
                isActive: true,
            }).lean();

            for (const entry of activeEntries) {
                await BlacklistModel.findByIdAndUpdate(entry._id, { $set: { isActive: false } });
                blacklistDeactivated++;
            }
        }

        // --- Unblock customer ---
        const customerResult = await CustomerModel.findByIdAndUpdate(
            customerId,
            {
                $set: { isBlocked: false },
                $unset: { blockReason: "", blockedAt: "" },
            },
            { new: true }
        );

        // --- Unblock related applications ---
        const appResult = await ApplicationModel.updateMany(
            { customerId, isDeleted: false },
            {
                $set: { isBlocked: false },
                $unset: { blockReason: "", blockedAt: "" },
            }
        );

        return res.status(200).json({
            success: true,
            message: "Customer unblocked — blacklist entries deactivated",
            data: {
                customerId,
                customerUnblocked: customerResult?.isBlocked === false,
                applicationsUnblocked: appResult.modifiedCount,
                blacklistEntriesDeactivated: blacklistDeactivated,
            },
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Error updating blacklist status",
            error: error.message,
        });
    }
};

export const getAllBlacklist = async (req, res) => {
    try {
        let {
            page = 1,
            limit = 10,
            search = "",
            type,
            source,
            isActive,
            pan,
            aadhaar,
            email,
            mobile,
        } = req.query;

        page = Number(page);
        limit = Number(limit);

        let filter = {};

        // Build identifier filters
        const identifierFilters = [];
        if (pan) identifierFilters.push({ type: "PAN", value: { $regex: pan, $options: "i" } });
        if (aadhaar) identifierFilters.push({ type: "AADHAAR", value: { $regex: aadhaar, $options: "i" } });
        if (email) identifierFilters.push({ type: "EMAIL", value: { $regex: email, $options: "i" } });
        if (mobile) identifierFilters.push({ type: "MOBILE", value: { $regex: mobile, $options: "i" } });

        if (identifierFilters.length === 1) {
            filter.type = identifierFilters[0].type;
            filter.value = identifierFilters[0].value;
        } else if (identifierFilters.length > 1) {
            filter.$or = identifierFilters;
        }

        // Type filter (only if no identifier filters are set)
        if (type && identifierFilters.length === 0) {
            filter.type = type.toUpperCase();
        }

        // Source filter
        if (source) {
            filter.source = source.toUpperCase();
        }

        // isActive filter
        if (isActive !== undefined) {
            filter.isActive = isActive === "true";
        }

        // Search across value and reason
        if (search) {
            const searchFilter = [
                { value: { $regex: search, $options: "i" } },
                { reason: { $regex: search, $options: "i" } },
            ];
            if (filter.$or) {
                filter.$and = [{ $or: filter.$or }, { $or: searchFilter }];
                delete filter.$or;
            } else {
                filter.$or = searchFilter;
            }
        }

        const total = await BlacklistModel.countDocuments(filter);

        const data = await BlacklistModel.find(filter)
            .select("type isActive value metadata reason source")
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean();

        return res.status(200).json({
            success: true,
            message: "Blacklist data fetched successfully",
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
            data,
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Error fetching blacklist data",
            error: error.message,
        });
    }
};
