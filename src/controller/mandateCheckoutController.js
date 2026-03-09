/**
 * Mandate Checkout Controller
 *
 * API endpoints for custom eMandate & UPI Autopay checkout
 * Uses Razorpay Checkout.js instead of hosted pages
 */

import crypto from 'crypto';
import MandateModel from '../model/mandateModel.js';
import { LoanModel } from '../model/loanModel.js';
import { CustomerModel } from '../model/customerModel.js';

import { getRazorpayInstance } from '../services/razorpay.js';

/**
 * Generate a unique token for mandate authorization link
 */
function generateMandateToken(loanId, customerId) {
    const data = `${loanId}-${customerId}-${Date.now()}`;
    return crypto.createHash('sha256').update(data).digest('hex').substring(0, 32);
}

/**
 * POST /api/mandate-checkout/generate-link
 * Generate authorization link for a loan
 */
export const generateMandateLink = async (req, res) => {
    try {
        const { loanId } = req.body;

        const loan = await LoanModel.findById(loanId).populate('customerId');
        if (!loan) {
            return res.status(404).json({ success: false, message: 'Loan not found' });
        }

        const customer = loan.customerId;
        const token = generateMandateToken(loanId, customer._id);
        const amount = loan.totalRepayment || loan.emiAmount || loan.disbursementAmount;

        // Create or update mandate record with token
        let mandate = await MandateModel.findOne({ loanId, status: 'created' });

        if (!mandate) {
            mandate = await MandateModel.create({
                customerId: customer._id,
                loanId: loan._id,
                authType: 'pending', // Will be set when customer chooses
                maxAmount: amount,
                status: 'created',
                expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
                razorpayResponse: { token }
            });
        } else {
            mandate.razorpayResponse = { ...mandate.razorpayResponse, token };
            await mandate.save();
        }

        const baseUrl = process.env.FRONTEND_URL || 'https://quikkred.in';
        const authUrl = `${baseUrl}/authorize-mandate?token=${token}&loan=${loanId}`;

        return res.status(200).json({
            success: true,
            data: {
                token,
                authUrl,
                loanNumber: loan.loanNumber,
                customerName: customer.fullName,
                amount,
                expiresAt: mandate.expireAt
            }
        });

    } catch (error) {
        console.error('[MANDATE] Generate link error:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * GET /api/mandate-checkout/details
 * Get mandate details for checkout page
 */
export const getMandateDetails = async (req, res) => {
    try {
        const { token, loan: loanId } = req.query;

        if (!token && !loanId) {
            return res.status(400).json({ success: false, message: 'Token or loan ID required' });
        }

        let loan, mandate;

        if (loanId) {
            loan = await LoanModel.findById(loanId).populate('customerId');
            if (loan) {
                mandate = await MandateModel.findOne({ loanId: loan._id, status: { $in: ['created', 'pending'] } });
            }
        }

        if (!loan) {
            // Try to find by token in mandate
            mandate = await MandateModel.findOne({
                'razorpayResponse.token': token,
                status: { $in: ['created', 'pending'] }
            }).populate('loanId').populate('customerId');

            if (mandate) {
                loan = mandate.loanId;
            }
        }

        if (!loan) {
            return res.status(404).json({ success: false, message: 'Invalid or expired link' });
        }

        const customer = loan.customerId || await CustomerModel.findById(loan.customerId);
        const amount = loan.totalRepayment || loan.emiAmount || loan.disbursementAmount;

        // Calculate due date
        let dueDate = loan.dueDate;
        if (!dueDate && loan.disbursedAt && loan.tenure) {
            dueDate = new Date(loan.disbursedAt);
            dueDate.setDate(dueDate.getDate() + loan.tenure);
        }

        return res.status(200).json({
            success: true,
            data: {
                loanId: loan._id,
                loanNumber: loan.loanNumber,
                customerId: customer._id,
                customerName: customer.fullName || customer.customerName,
                customerEmail: customer.email,
                customerMobile: customer.mobile,
                principalAmount: loan.principalAmount || loan.disbursementAmount,
                amount: amount,
                maxAmount: amount * 1.5, // 1.5x for buffer
                tenure: loan.tenure,
                dueDate: dueDate,
                keyId: process.env.RAZORPAY_KEY_ID,
                bankAccount: customer.banks?.[0] ? {
                    accountNumber: customer.banks[0].accountNumber,
                    ifscCode: customer.banks[0].ifscCode,
                    bankName: customer.banks[0].bankName,
                    beneficiaryName: customer.fullName
                } : null
            }
        });

    } catch (error) {
        console.error('[MANDATE] Get details error:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * POST /api/mandate-checkout/create-order
 * Create Razorpay order for eMandate or UPI Autopay
 */
// export const createMandateOrder = async (req, res) => {
//     try {
//         const { loanId, method } = req.body; // method: 'upi' or 'emandate'

//         if (!loanId || !method) {
//             return res.status(400).json({ success: false, message: 'Loan ID and method required' });
//         }

//         const loan = await LoanModel.findById(loanId).populate('customerId');
//         if (!loan) {
//             return res.status(404).json({ success: false, message: 'Loan not found' });
//         }

//         const customer = loan.customerId;
//         const amount = loan.totalRepayment || loan.emiAmount || loan.disbursedAmount;
//         const maxAmount = Math.round(amount * 1.5); // 1.5x buffer

//         // Calculate dates
//         let dueDate = loan.dueDate ? new Date(loan.dueDate) : new Date();
//         if (!loan.dueDate && loan.tenure) {
//             dueDate.setDate(dueDate.getDate() + loan.tenure);
//         }

//         const expireAt = new Date();
//         expireAt.setFullYear(expireAt.getFullYear() + 1); // 1 year validity

//         // Create or get Razorpay customer
//         let rzpCustomerId = customer.razorpayCustomerId;
//         if (!rzpCustomerId) {
//             const rzpCustomer = await getRazorpayInstance().customers.create({
//                 name: customer.fullName || 'Customer',
//                 email: customer.email || `${customer.mobile}@quikkred.in`,
//                 contact: customer.mobile,
//                 notes: { quikkred_id: customer._id.toString() }
//             });
//             rzpCustomerId = rzpCustomer.id;

//             // Save to customer
//             await CustomerModel.findByIdAndUpdate(customer._id, { razorpayCustomerId: rzpCustomerId });
//         }

//         let order;

//         if (method === 'upi') {
//             // Create UPI Autopay order
//             order = await getRazorpayInstance().orders.create({
//                 amount: 0, // ₹0 for mandate registration
//                 currency: 'INR',
//                 method: 'upi',
//                 customer_id: rzpCustomerId,
//                 receipt: `mandate_upi_${loan.loanNumber}_${Date.now()}`,
//                 token: {
//                     max_amount: maxAmount * 100, // in paise
//                     expire_at: Math.floor(expireAt.getTime() / 1000),
//                     frequency: 'as_presented'
//                 },
//                 notes: {
//                     loan_id: loan._id.toString(),
//                     loan_number: loan.loanNumber,
//                     customer_id: customer._id.toString(),
//                     mandate_type: 'UPI_AUTOPAY',
//                     amount: amount
//                 }
//             });
//         } else if (method === 'emandate') {
//             // Create eMandate/NACH order
//             const bankAccount = customer.banks?.[0];

//             if (!bankAccount) {
//                 return res.status(400).json({
//                     success: false,
//                     message: 'Bank account details required for eMandate'
//                 });
//             }

//             order = await getRazorpayInstance().orders.create({
//                 amount: 0,
//                 currency: 'INR',
//                 method: 'emandate',
//                 customer_id: rzpCustomerId,
//                 receipt: `mandate_nach_${loan.loanNumber}_${Date.now()}`,
//                 token: {
//                     auth_type: 'netbanking',
//                     max_amount: maxAmount * 100,
//                     expire_at: Math.floor(expireAt.getTime() / 1000),
//                     frequency: 'as_presented',
//                     bank_account: {
//                         beneficiary_name: customer.fullName,
//                         account_number: bankAccount.accountNumber,
//                         account_type: bankAccount.accountType || 'savings',
//                         ifsc_code: bankAccount.ifscCode
//                     }
//                 },
//                 notes: {
//                     loan_id: loan._id.toString(),
//                     loan_number: loan.loanNumber,
//                     customer_id: customer._id.toString(),
//                     mandate_type: 'EMANDATE_NACH',
//                     amount: amount
//                 }
//             });
//         } else {
//             return res.status(400).json({ success: false, message: 'Invalid method. Use "upi" or "emandate"' });
//         }

//         // Update mandate record
//         await MandateModel.findOneAndUpdate(
//             { loanId: loan._id, status: 'created' },
//             {
//                 razorpayCustomerId: rzpCustomerId,
//                 razorpayOrderId: order.id,
//                 authType: method === 'upi' ? 'upi' : 'emandate',
//                 maxAmount: maxAmount,
//                 status: 'pending'
//             },
//             { upsert: true, new: true }
//         );

//         return res.status(200).json({
//             success: true,
//             data: {
//                 orderId: order.id,
//                 amount: order.amount,
//                 currency: order.currency,
//                 method: method,
//                 keyId: process.env.RAZORPAY_KEY_ID,
//                 customerId: rzpCustomerId,
//                 customerName: customer.fullName,
//                 customerEmail: customer.email,
//                 customerMobile: customer.mobile
//             }
//         });

//     } catch (error) {
//         console.error('[MANDATE] Create order error:', error);
//         return res.status(500).json({
//             success: false,
//             message: error.error?.description || error.message
//         });
//     }
// };

export const createMandateOrder = async (req, res) => {
    try {
        const { loanId, method } = req.body; // method: 'upi' | 'emandate'

        if (!loanId || !method) {
            return res.status(400).json({
                success: false,
                message: 'Loan ID and method are required'
            });
        }

        const loan = await LoanModel.findById(loanId).populate('customerId');
        if (!loan) {
            return res.status(404).json({
                success: false,
                message: 'Loan not found'
            });
        }

        const customer = loan.customerId;
        const amount = loan.totalRepayment || loan.emiAmount || loan.disbursementAmount;
        const maxAmount = Math.round(amount * 1.5);

        // ---------- DATES ----------
        let dueDate = loan.dueDate ? new Date(loan.dueDate) : new Date();
        if (!loan.dueDate && loan.tenure) {
            dueDate.setDate(dueDate.getDate() + loan.tenure);
        }

        const expireAt = new Date();
        expireAt.setFullYear(expireAt.getFullYear() + 1);

        // ---------- GET / CREATE RAZORPAY CUSTOMER ----------
        let rzpCustomerId = customer.razorpayCustomerId;

        if (!rzpCustomerId) {
            try {
                const rzpCustomer = await getRazorpayInstance().customers.create({
                    name: customer.fullName || 'Customer',
                    email: customer.email || `${customer.mobile}@quikkred.in`,
                    contact: customer.mobile,
                    notes: {
                        quikkred_customer_id: customer._id.toString()
                    }
                });

                rzpCustomerId = rzpCustomer.id;

                await CustomerModel.findByIdAndUpdate(
                    customer._id,
                    { razorpayCustomerId: rzpCustomerId }
                );

            } catch (err) {
                // 🔥 HANDLE DUPLICATE CUSTOMER
                if (
                    err?.error?.description ===
                    'Customer already exists for the merchant'
                ) {
                    const customers = await getRazorpayInstance().customers.all({ count: 10 });

                    const existingCustomer = customers.items.find(
                        c =>
                            c.email === customer.email ||
                            c.contact === customer.mobile
                    );

                    if (!existingCustomer) {
                        throw err;
                    }

                    rzpCustomerId = existingCustomer.id;

                    await CustomerModel.findByIdAndUpdate(
                        customer._id,
                        { razorpayCustomerId: rzpCustomerId }
                    );
                } else {
                    throw err;
                }
            }
        }

        // ---------- CREATE MANDATE ORDER ----------
        let order;

        if (method === 'upi') {
            // 🔹 UPI AUTOPAY
            order = await getRazorpayInstance().orders.create({
                amount: 0,
                currency: 'INR',
                method: 'upi',
                customer_id: rzpCustomerId,
                receipt: `mandate_upi_${loan.loanNumber}_${Date.now()}`,
                token: {
                    max_amount: maxAmount * 100,
                    expire_at: Math.floor(expireAt.getTime() / 1000),
                    frequency: 'as_presented'
                },
                notes: {
                    loan_id: loan._id.toString(),
                    loan_number: loan.loanNumber,
                    mandate_type: 'UPI_AUTOPAY',
                    amount
                }
            });

        } else if (method === 'emandate') {
            // 🔹 eNACH / eMandate
            const bankAccount = customer.banks?.[0];

            if (!bankAccount) {
                return res.status(400).json({
                    success: false,
                    message: 'Bank account details required for eMandate'
                });
            }

            order = await getRazorpayInstance().orders.create({
                amount: 0,
                currency: 'INR',
                method: 'emandate',
                customer_id: rzpCustomerId,
                receipt: `mandate_nach_${loan.loanNumber}_${Date.now()}`,
                token: {
                    auth_type: 'netbanking',
                    max_amount: maxAmount * 100,
                    expire_at: Math.floor(expireAt.getTime() / 1000),
                    frequency: 'as_presented',
                    bank_account: {
                        beneficiary_name: customer.fullName,
                        account_number: bankAccount.accountNumber,
                        account_type: bankAccount.accountType || 'savings',
                        ifsc_code: bankAccount.ifscCode
                    }
                },
                notes: {
                    loan_id: loan._id.toString(),
                    loan_number: loan.loanNumber,
                    mandate_type: 'EMANDATE_NACH',
                    amount
                }
            });
        } else {
            return res.status(400).json({
                success: false,
                message: 'Invalid method. Use "upi" or "emandate"'
            });
        }

        // ---------- SAVE / UPDATE MANDATE ----------
        await MandateModel.findOneAndUpdate(
            { loanId: loan._id },
            {
                loanId: loan._id,
                razorpayCustomerId: rzpCustomerId,
                razorpayOrderId: order.id,
                authType: method,
                maxAmount,
                status: 'pending'
            },
            { upsert: true, new: true }
        );

        // ---------- RESPONSE ----------
        return res.status(200).json({
            success: true,
            data: {
                orderId: order.id,
                method,
                amount: order.amount,
                currency: order.currency,
                keyId: process.env.RAZORPAY_KEY_ID,
                customerId: rzpCustomerId,
                customerName: customer.fullName,
                customerEmail: customer.email,
                customerMobile: customer.mobile
            }
        });

    } catch (error) {
        console.error('[MANDATE] Create order error:', error);
        return res.status(500).json({
            success: false,
            message: error?.error?.description || error.message
        });
    }
};

/**
 * POST /api/mandate-checkout/verify
 * Verify mandate authorization
 */
export const verifyMandate = async (req, res) => {
    try {
        const {
            razorpay_payment_id,
            razorpay_order_id,
            razorpay_signature,
            method
        } = req.body;

        // Verify signature
        const expectedSignature = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest('hex');

        if (expectedSignature !== razorpay_signature) {
            return res.status(400).json({ success: false, message: 'Invalid signature' });
        }

        // Fetch payment to get token
        const payment = await getRazorpayInstance().payments.fetch(razorpay_payment_id);

        if (!payment.token_id) {
            return res.status(400).json({ success: false, message: 'No token created' });
        }

        // Update mandate
        const mandate = await MandateModel.findOneAndUpdate(
            { razorpayOrderId: razorpay_order_id },
            {
                razorpayPaymentId: razorpay_payment_id,
                razorpayTokenId: payment.token_id,
                status: 'active',
                activatedAt: new Date(),
                authType: method || (payment.method === 'upi' ? 'upi' : 'emandate'),
                upiId: payment.vpa || null,
                razorpayResponse: payment
            },
            { new: true }
        );

        if (!mandate) {
            return res.status(404).json({ success: false, message: 'Mandate not found' });
        }

        // Get loan details for response
        const loan = await LoanModel.findById(mandate.loanId);

        return res.status(200).json({
            success: true,
            message: 'Mandate authorized successfully',
            data: {
                mandateId: mandate._id,
                tokenId: payment.token_id,
                method: mandate.authType,
                loanNumber: loan?.loanNumber,
                maxAmount: mandate.maxAmount,
                status: 'active'
            }
        });

    } catch (error) {
        console.error('[MANDATE] Verify error:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * POST /api/mandate-checkout/execute-debit
 * Execute a debit using the mandate token
 */
export const executeDebit = async (req, res) => {
    try {
        const { mandateId, amount, description } = req.body;

        const mandate = await MandateModel.findById(mandateId).populate('loanId');

        if (!mandate || mandate.status !== 'active') {
            return res.status(400).json({ success: false, message: 'Invalid or inactive mandate' });
        }

        if (!mandate.razorpayTokenId) {
            return res.status(400).json({ success: false, message: 'No token available for debit' });
        }

        // Create recurring payment
        const payment = await getRazorpayInstance().payments.createRecurringPayment({
            email: mandate.loanId?.customerId?.email || 'customer@quikkred.in',
            contact: mandate.loanId?.customerId?.mobile || '9999999999',
            amount: amount * 100, // in paise
            currency: 'INR',
            order_id: null, // Will be auto-created
            customer_id: mandate.razorpayCustomerId,
            token: mandate.razorpayTokenId,
            recurring: '1',
            description: description || `Loan EMI - ${mandate.loanId?.loanNumber}`,
            notes: {
                loan_id: mandate.loanId?._id?.toString(),
                mandate_id: mandate._id.toString()
            }
        });

        // Record debit attempt
        await mandate.recordDebit({
            amount,
            razorpayPaymentId: payment.id,
            status: payment.status === 'captured' ? 'success' : 'pending'
        });

        return res.status(200).json({
            success: true,
            data: {
                paymentId: payment.id,
                status: payment.status,
                amount: amount
            }
        });

    } catch (error) {
        console.error('[MANDATE] Execute debit error:', error);
        return res.status(500).json({
            success: false,
            message: error.error?.description || error.message
        });
    }
};

export default {
    generateMandateLink,
    getMandateDetails,
    createMandateOrder,
    verifyMandate,
    executeDebit
};
