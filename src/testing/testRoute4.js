
import express from 'express';
import axios from 'axios';
import { digitapAuthToken } from '../utils/digitapAuthToken.js';
import { upload } from '../services/multerService.js';
import FormData from "form-data";


const testRouter4 = express.Router();

const BASE_URL = process.env.SUREPASS_URL;
const AUTH_TOKEN = process.env.SUREPASS_ACCESS_TOKEN
const headers = {
    'Authorization': `Bearer ${AUTH_TOKEN}`,
    'Content-Type': 'application/json'
};

// ==================== API FUNCTIONS ====================

// 1. PAN Comprehensive
async function panComprehensive(pan) {
    try {
        const response = await axios.post(`${BASE_URL}/pan/pan-comprehensive`, {
            id_number: pan
        }, { headers });
        return { success: true, api: 'pan_comprehensive', data: response.data };
    } catch (error) {
        return { success: false, api: 'pan_comprehensive', error: error.response?.data || error.message };
    }
}

// 2. Credit Report CIBIL
async function creditReportCibil({ pan, mobile, name, gender }) {
    try {
        console.log("creditReportCibil", { pan, mobile, name, gender })
        const response = await axios.post(`${BASE_URL}/credit-report-cibil/fetch-report`, {
            pan, mobile, name, gender, consent: 'Y'
        }, { headers });
        return { success: true, api: 'credit_report_cibil', data: response.data };
    } catch (error) {
        return { success: false, api: 'credit_report_cibil', error: error.response?.data || error.message };
    }
}

// 3. CKYC Search
async function ckycSearch(pan) {
    try {
        const response = await axios.post(`${BASE_URL}/ckyc/search`, {
            id_number: pan, document_type: 'PAN'
        }, { headers });
        return { success: true, api: 'ckyc_search', data: response.data };
    } catch (error) {
        return { success: false, api: 'ckyc_search', error: error.response?.data || error.message };
    }
}

// 4. Telecom Verification
async function telecomVerification(mobile) {
    try {
        const response = await axios.post(`${BASE_URL}/telecom/telecom-verification`, {
            id_number: mobile
        }, { headers });
        return { success: true, api: 'telecom_verification', data: response.data };
    } catch (error) {
        return { success: false, api: 'telecom_verification', error: error.response?.data || error.message };
    }
}

// 5. Mule Score(fraud detection)
async function muleScore({ name, email, mobile }) {
    try {
        const response = await axios.post(`${BASE_URL}/mule-score/score`, {
            name, email_id: email, mobile_number: mobile
        }, { headers });
        return { success: true, api: 'mule_score', data: response.data };
    } catch (error) {
        return { success: false, api: 'mule_score', error: error.response?.data || error.message };
    }
}

// 6. Gas Connection Verify
async function gasConnectionVerify({ mobile, provider }) {
    try {
        const response = await axios.post(`${BASE_URL}/gas-connection/verify`, {
            mobile_number: mobile, provider_name: provider || 'indane'
        }, { headers });
        return { success: true, api: 'gas_connection', data: response.data };
    } catch (error) {
        return { success: false, api: 'gas_connection', error: error.response?.data || error.message };
    }
}

// 7. Driving License
async function drivingLicense({ dlNumber, dob }) {
    try {
        const response = await axios.post(`${BASE_URL}/driving-license/driving-license`, {
            id_number: dlNumber, dob
        }, { headers });
        return { success: true, api: 'driving_license', data: response.data };
    } catch (error) {
        return { success: false, api: 'driving_license', error: error.response?.data || error.message };
    }
}

// 8. Voter ID
async function voterIdVerify({ voterId }) {
    try {
        const response = await axios.post(`${BASE_URL}/voter-id/voter-id`, {
            id_number: voterId
        }, { headers });
        return { success: true, api: 'voter_id', data: response.data };
    } catch (error) {
        return { success: false, api: 'voter_id', error: error.response?.data || error.message };
    }
}

// 9. RC Full
async function rcFull({ rcNumber }) {
    try {
        const response = await axios.post(`${BASE_URL}/rc/rc-full`, {
            id_number: rcNumber
        }, { headers });
        return { success: true, api: 'rc_full', data: response.data };
    } catch (error) {
        return { success: false, api: 'rc_full', error: error.response?.data || error.message };
    }
}

// 10. FASTag Verification
async function fastagVerification({ rcNumber }) {
    try {
        const response = await axios.post(`${BASE_URL}/fastag/verification`, {
            rc_number: rcNumber
        }, { headers });
        return { success: true, api: 'fastag_verification', data: response.data };
    } catch (error) {
        return { success: false, api: 'fastag_verification', error: error.response?.data || error.message };
    }
}

// 11. eCourt CNR Search
async function ecourtCnrSearch({ cnrNumber }) {
    try {
        const response = await axios.post(`${BASE_URL}/ecourts/ecourt-cnr-search`, {
            cnr_number: cnrNumber
        }, { headers });
        return { success: true, api: 'ecourt_cnr_search', data: response.data };
    } catch (error) {
        return { success: false, api: 'ecourt_cnr_search', error: error.response?.data || error.message };
    }
}

// 12. Bank Verification
async function bankVerification({ accountNumber, ifsc }) {
    try {
        const response = await axios.post(`${BASE_URL}/bank-verification`, {
            id_number: accountNumber, ifsc, ifsc_details: true
        }, { headers });
        return { success: true, api: 'bank_verification', data: response.data };
    } catch (error) {
        return { success: false, api: 'bank_verification', error: error.response?.data || error.message };
    }
}

// 13. Ration Card Verify
async function rationCardVerify({ rationCardNumber, statePortal }) {
    try {
        const response = await axios.post(`${BASE_URL}/ration-card/verify`, {
            id_number: rationCardNumber, state_portal: statePortal || 'central'
        }, { headers });
        return { success: true, api: 'ration_card', data: response.data };
    } catch (error) {
        return { success: false, api: 'ration_card', error: error.response?.data || error.message };
    }
}

// 14. Death Verification
async function deathVerification({ serialNumber, stateName }) {
    try {
        const response = await axios.post(`${BASE_URL}/death/verification`, {
            serial_number: serialNumber, state_name: stateName
        }, { headers });
        return { success: true, api: 'death_verification', data: response.data };
    } catch (error) {
        return { success: false, api: 'death_verification', error: error.response?.data || error.message };
    }
}

//15. aadhaar_to_uan
async function aadhaarToUan({ aadhaarNumber }) {
    try {
        console.log("aadhaarToUan request:", { aadhaarNumber });

        const response = await axios.post(
            `${BASE_URL}/income/epfo/aadhaar-to-uan`,
            {
                aadhaar_number: aadhaarNumber
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.SUREPASS_TOKEN}`,
                    "Content-Type": "application/json"
                },
                timeout: 15000
            }
        );

        return {
            success: true,
            api: "aadhaar_to_uan",
            data: response.data
        };

    } catch (error) {
        return {
            success: false,
            api: "aadhaar_to_uan",
            error: error.response?.data || error.message
        };
    }
}
//16. mobile-to-uan
async function mobileToUan({ mobile }) {
    try {
        console.log("findUanByMobile request:", { mobile });

        const response = await axios.post(
            `${BASE_URL}/income/epfo/find-uan`,
            {
                mobile_number: mobile
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.SUREPASS_TOKEN}`,
                    "Content-Type": "application/json"
                },
                timeout: 15000
            }
        );

        return {
            success: true,
            api: "find_uan",
            data: response.data
        };

    } catch (error) {
        return {
            success: false,
            api: "find_uan",
            error: error.response?.data || error.message
        };
    }
}


// ==================== HELPER ====================

/**
 * CHAIN 1: PAN Number → Full Investigation
 * PAN → PAN Comprehensive → gets name, phone, gender
 *     → CIBIL (PAN + phone + name + gender) → gets email, all phones, addresses, financial history
 *     → CKYC (PAN) → gets father name, CKYC ID
 *     → Telecom (phone from PAN/CIBIL) → gets operator, circle
 *     → Mule Score (name + email + phone from CIBIL) → gets UPI, employment, digital footprint
 *     → Gas Connection (phone) → gets consumer address
 */
testRouter4.post('/pan', async (req, res) => {
    try {
        const { pan, mobile, aadhaarNumber, checkEmail, rcNumber, accountNumber, ifsc, dlNumber, voterId, rationCardNumber, serialNumber, stateName, cnrNumber } = req.body;

        /* ---------- Basic Validation ---------- */
        if (!pan) {
            return res.status(400).json({
                success: false,
                message: 'PAN is required'
            });
        }

        const results = {};
        const timeline = [];

        /* ---------- Step 1: PAN Comprehensive ---------- */
        const panResult = await panComprehensive(pan);
        results.pan_comprehensive = panResult;

        if (!panResult?.success) {
            return res.status(200).json({
                success: false,
                message: 'PAN comprehensive failed, further checks stopped',
                results,
                timeline
            });
        }

        /* ---------- Extract PAN Data Safely ---------- */
        const panData = panResult?.data?.data || {};

        const name = panData.full_name || '';
        const phone = panData.phone_number || mobile || '';
        const email = panData.email || checkEmail || '';
        const dob = panData.dob || dob || '';
        console.log("panData.address", panData)
        const state = panData.address.state || stateName || '';


        const gender =
            panData.gender === 'M'
                ? 'male'
                : panData.gender === 'F'
                    ? 'female'
                    : 'unknown';

        /* ---------- Parallel API Calls ---------- */
        const [
            cibilResult,
            ckycResult,
            telecomResult,
            gasResult,
            muleResult,
            bankResult,
        ] = await Promise.all([
            creditReportCibil({ pan, mobile: phone, name, gender }),
            ckycSearch(pan),
            phone ? telecomVerification(phone) : null,
            phone ? gasConnectionVerify({ mobile: phone }) : null,
            muleScore({ name, email, mobile: phone }),
        ]);

        /* ---------- Attach Results ---------- */
        results.cibil = cibilResult;
        results.ckyc = ckycResult;
        results.telecom = telecomResult;
        results.gas = gasResult;
        results.mule = muleResult;

        const bankVerificationResult = await bankVerification({ accountNumber, ifsc });
        results.bank = bankVerificationResult;

        const rcFullResult = await rcFull({ rcNumber });
        results.rc_full = rcFullResult;

        const fastagVerificationResult = await fastagVerification({ rcNumber });
        results.fastag_verification = fastagVerificationResult;


        const drivingLicenseResult = await drivingLicense({ dlNumber, dob });
        results.driving_license = drivingLicenseResult;

        const voterIdResult = await voterIdVerify({ voterId });
        results.voter_id = voterIdResult;

        const ecourtCnrResult = await ecourtCnrSearch({ cnrNumber });
        results.ecourt_cnr = ecourtCnrResult;

        const rationCardResult = await rationCardVerify({ rationCardNumber, statePortal: state });
        results.ration_card = rationCardResult;

        const deathVerificationResult = await deathVerification({ serialNumber, stateName: state });
        results.death_verification = deathVerificationResult;

        const getUANFromAadhaar = await aadhaarToUan({ aadhaarNumber });
        results.aadhaar_to_uan = getUANFromAadhaar;

        const getUANFromMobile = await mobileToUan({ mobile: phone });
        results.mobile_to_uan = getUANFromMobile;


        return res.status(200).json({
            success: true,
            message: 'PAN verification completed successfully',
            results
        });

    } catch (error) {
        console.error('PAN API Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
});



/**
 * CHAIN 2: Mobile Number → All mobile-linked data
 * Mobile → Telecom Verification → operator, circle
 *        → Gas Connection → consumer name, address
 *        → Mule Score (needs name + email too) → UPI, employment, digital footprint
 */
testRouter4.post('/mobile', async (req, res) => {
    try {
        const { mobile, name, email } = req.body;
        if (!mobile) return res.status(400).json({ error: 'mobile is required' });

        const results = {};
        const timeline = [];
        const log = (msg) => timeline.push({ step: msg, time: new Date().toISOString() });

        // Step 1: Telecom + Gas in parallel
        log('Running Telecom + Gas Connection in parallel');
        const [telecomResult, gasResult] = await Promise.allSettled([
            telecomVerification(mobile),
            gasConnectionVerify({ mobile })
        ]);

        results.telecom_verification = telecomResult.status === 'fulfilled' ? telecomResult.value : { success: false, api: 'telecom_verification', error: 'Promise rejected' };
        results.gas_connection = gasResult.status === 'fulfilled' ? gasResult.value : { success: false, api: 'gas_connection', error: 'Promise rejected' };

        // Step 2: Mule Score if name and email provided
        if (name && email) {
            log('Running Mule Score');
            results.mule_score = await muleScore({ name, email, mobile });
        } else {
            results.mule_score = { success: false, api: 'mule_score', error: 'name and email required for mule score' };
        }

        log('Mobile chain complete');

        const summary = {
            input: { mobile, name: name || null, email: email || null },
            extracted_data: {
                telecom_operator: results.telecom_verification?.data?.data?.operator || null,
                telecom_circle: results.telecom_verification?.data?.data?.circle || null,
                is_valid: results.telecom_verification?.data?.data?.is_valid || null,
                gas_consumer_name: results.gas_connection?.data?.data?.indane_gas?.consumer_name || null,
                gas_address: results.gas_connection?.data?.data?.indane_gas?.consumer_details?.consumer_address || null,
                mule_risk: results.mule_score?.data?.data?.mule_score?.risk_category || null,
                mule_score_value: results.mule_score?.data?.data?.mule_score?.score || null,
                upi_id: results.mule_score?.data?.data?.upi_details?.upi_id || null,
                employment_uan: results.mule_score?.data?.data?.employment_details?.uan || null,
                digital_footprint: results.mule_score?.data?.data?.digital_identity_score?.digital_footprint || null
            },
            apis_called: Object.keys(results).length,
            apis_succeeded: Object.values(results).filter(r => r.success).length,
            apis_failed: Object.values(results).filter(r => !r.success).length
        };

        return res.status(200).json({ summary, results, timeline });

    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});


/**
 * CHAIN 3: RC Number → Vehicle + FASTag
 * RC → RC Full → owner name, father name, address, insurance, financer
 *    → FASTag → bank name, tag status
 */
testRouter4.post('/rc', async (req, res) => {
    try {
        const { rc_number } = req.body;
        if (!rc_number) return res.status(400).json({ error: 'rc_number is required' });

        const results = {};
        const timeline = [];
        const log = (msg) => timeline.push({ step: msg, time: new Date().toISOString() });

        // RC Full + FASTag in parallel (both need RC number)
        log('Running RC Full + FASTag in parallel');
        const [rcResult, fastagResult] = await Promise.allSettled([
            rcFull(rc_number),
            fastagVerification(rc_number)
        ]);

        results.rc_full = rcResult.status === 'fulfilled' ? rcResult.value : { success: false, api: 'rc_full', error: 'Promise rejected' };
        results.fastag_verification = fastagResult.status === 'fulfilled' ? fastagResult.value : { success: false, api: 'fastag_verification', error: 'Promise rejected' };

        log('RC chain complete');

        const rcData = results.rc_full?.data?.data || {};

        const summary = {
            input: { rc_number },
            extracted_data: {
                owner_name: rcData.owner_name || null,
                father_name: rcData.father_name || null,
                present_address: rcData.present_address || null,
                permanent_address: rcData.permanent_address || null,
                mobile_number: rcData.mobile_number || null,
                vehicle_category: rcData.vehicle_category || null,
                maker_model: rcData.maker_model || null,
                fuel_type: rcData.fuel_type || null,
                insurance_company: rcData.insurance_company || null,
                insurance_upto: rcData.insurance_upto || null,
                financer: rcData.financer || null,
                financed: rcData.financed || null,
                fit_up_to: rcData.fit_up_to || null,
                fastag_status: results.fastag_verification?.data?.data?.status || null,
                fastag_bank: results.fastag_verification?.data?.data?.bank_name || null,
                fastag_tag_id: results.fastag_verification?.data?.data?.tag_id || null
            },
            apis_called: Object.keys(results).length,
            apis_succeeded: Object.values(results).filter(r => r.success).length,
            apis_failed: Object.values(results).filter(r => !r.success).length
        };

        return res.status(200).json({ summary, results, timeline });

    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});


/**
 * CHAIN 4: Full Investigation - PAN + Mobile + all optional IDs
 * Combines all chains: PAN chain + Mobile chain + RC + Voter + DL + Bank + Ration + eCourt + Death
 */

export function cleanPhone(phone) {
    if (!phone) return null;

    // Convert to string & trim
    let cleaned = String(phone).trim();

    // Remove spaces, hyphens, brackets
    cleaned = cleaned.replace(/[\s\-()]/g, "");

    // Remove country code +91 or 91
    if (cleaned.startsWith("+91")) {
        cleaned = cleaned.slice(3);
    } else if (cleaned.startsWith("91") && cleaned.length > 10) {
        cleaned = cleaned.slice(2);
    }

    // Keep only digits
    cleaned = cleaned.replace(/\D/g, "");

    // Validate Indian mobile number (10 digits, starts with 6–9)
    if (!/^[6-9]\d{9}$/.test(cleaned)) {
        return null;
    }

    return cleaned;
}

export function cleanEmail(email) {
    if (!email) return null;

    // Convert to string & trim
    let cleaned = String(email).trim().toLowerCase();

    // Remove surrounding spaces and illegal whitespace
    cleaned = cleaned.replace(/\s+/g, "");

    // Basic email validation
    const emailRegex =
        /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

    if (!emailRegex.test(cleaned)) {
        return null;
    }

    return cleaned;
}


testRouter4.post('/investigate', async (req, res) => {
    try {
        const {
            pan, mobile, name, gender, email,
            dl_number, dl_dob,
            voter_id,
            rc_number,
            account_number, ifsc,
            ration_card_number, state_portal,
            cnr_number,
            death_serial_number, death_state_name
        } = req.body;

        if (!pan) return res.status(400).json({ error: 'pan is required at minimum' });

        const results = {};
        const timeline = [];
        const log = (msg) => timeline.push({ step: msg, time: new Date().toISOString() });

        // ===== PHASE 1: PAN + CKYC (always available) =====
        log('Phase 1: PAN Comprehensive + CKYC');
        const [panResult, ckycResult] = await Promise.allSettled([
            panComprehensive(pan),
            ckycSearch(pan)
        ]);

        results.pan_comprehensive = panResult.status === 'fulfilled' ? panResult.value : { success: false, api: 'pan_comprehensive', error: 'Promise rejected' };
        results.ckyc_search = ckycResult.status === 'fulfilled' ? ckycResult.value : { success: false, api: 'ckyc_search', error: 'Promise rejected' };

        const panData = results.pan_comprehensive?.data?.data || {};
        const bestName = name || panData.full_name || '';
        const bestPhone = mobile || cleanPhone(panData.phone_number);
        console.log("bestPhone", bestPhone)
        const bestGender = gender || (panData.gender === 'M' ? 'male' : 'female');

        // ===== PHASE 2: CIBIL (needs PAN + phone + name + gender) =====
        if (bestPhone) {
            log('Phase 2: CIBIL Credit Report');
            results.credit_report_cibil = await creditReportCibil({
                pan, mobile: bestPhone, name: bestName, gender: bestGender
            });
        } else {
            results.credit_report_cibil = { success: false, api: 'credit_report_cibil', error: 'No phone available' };
        }

        const cibilData = results.credit_report_cibil?.data?.data || {};
        const creditReport = cibilData.credit_report?.[0] || {};
        const cibilEmail = creditReport.emails?.[0]?.emailID || null;
        const bestEmail = email || cleanEmail(panData.email) || cibilEmail;

        // ===== PHASE 3: All remaining APIs in parallel =====
        log('Phase 3: All remaining APIs in parallel');
        const phase3Calls = [];
        const phase3Keys = [];

        // Telecom (needs phone)
        if (bestPhone) {
            phase3Calls.push(telecomVerification(bestPhone));
            phase3Keys.push('telecom_verification');
        }

        // Gas Connection (needs phone)
        if (bestPhone) {
            phase3Calls.push(gasConnectionVerify({ mobile: bestPhone }));
            phase3Keys.push('gas_connection');
        }

        // Mule Score (needs name + email + phone)
        if (bestName && bestEmail && bestPhone) {
            phase3Calls.push(muleScore({ name: bestName, email: bestEmail, mobile: bestPhone }));
            phase3Keys.push('mule_score');
        }

        // Driving License (needs DL number + DOB)
        if (dl_number && dl_dob) {
            phase3Calls.push(drivingLicense({ dlNumber: dl_number, dob: dl_dob }));
            phase3Keys.push('driving_license');
        }

        // Voter ID
        if (voter_id) {
            phase3Calls.push(voterIdVerify(voter_id));
            phase3Keys.push('voter_id');
        }

        // RC + FASTag
        if (rc_number) {
            phase3Calls.push(rcFull(rc_number));
            phase3Keys.push('rc_full');
            phase3Calls.push(fastagVerification(rc_number));
            phase3Keys.push('fastag_verification');
        }

        // Bank Verification
        if (account_number && ifsc) {
            phase3Calls.push(bankVerification({ accountNumber: account_number, ifsc }));
            phase3Keys.push('bank_verification');
        }

        // Ration Card
        if (ration_card_number) {
            phase3Calls.push(rationCardVerify({ rationCardNumber: ration_card_number, statePortal: state_portal }));
            phase3Keys.push('ration_card');
        }

        // eCourt CNR
        if (cnr_number) {
            phase3Calls.push(ecourtCnrSearch(cnr_number));
            phase3Keys.push('ecourt_cnr_search');
        }

        // Death Verification
        if (death_serial_number && death_state_name) {
            phase3Calls.push(deathVerification({ serialNumber: death_serial_number, stateName: death_state_name }));
            phase3Keys.push('death_verification');
        }

        const phase3Results = await Promise.allSettled(phase3Calls);
        phase3Results.forEach((r, i) => {
            results[phase3Keys[i]] = r.status === 'fulfilled' ? r.value : { success: false, api: phase3Keys[i], error: 'Promise rejected' };
        });

        log('Full investigation complete');

        // ===== BUILD SUMMARY =====
        const rcData = results.rc_full?.data?.data || {};
        const dlData = results.driving_license?.data?.data || {};
        const voterData = results.voter_id?.data?.data || {};
        const bankData = results.bank_verification?.data?.data || {};
        const cibilPhones = (creditReport.telephones || []).map(t => t.telephoneNumber).filter(Boolean);

        const summary = {
            input: { pan, mobile: bestPhone },
            identity: {
                name: bestName,
                gender: bestGender,
                dob: creditReport.names?.[0]?.birthDate || panData.dob || dlData.dob || null,
                masked_aadhaar: panData.masked_aadhaar || null,
                father_name: results.ckyc_search?.data?.data?.ckyc_search_data?.fathers_name || dlData.father_or_husband_name || rcData.father_name || voterData.relation_name || null,
                ckyc_id: results.ckyc_search?.data?.data?.ckyc_search_data?.ckyc_id || null,
                pan_verified: results.pan_comprehensive?.success || false
            },
            contact: {
                all_phones: [...new Set([bestPhone, ...cibilPhones].filter(Boolean))],
                all_emails: [...new Set([bestEmail, cibilEmail, cleanEmail(panData.email)].filter(Boolean))],
                telecom_operator: results.telecom_verification?.data?.data?.operator || null,
                telecom_circle: results.telecom_verification?.data?.data?.circle || null
            },
            addresses: {
                pan_address: panData.address?.full || null,
                cibil_addresses: (creditReport.addresses || []).map(a => `${a.line1} ${a.line2 || ''} - ${a.pinCode}`),
                dl_address: dlData.permanent_address || null,
                rc_address: rcData.present_address || null,
                gas_address: results.gas_connection?.data?.data?.indane_gas?.consumer_details?.consumer_address || null
            },
            financial: {
                credit_score: cibilData.credit_score || null,
                loan_accounts: (creditReport.accounts || []).map(a => ({
                    type: a.accountType,
                    opened: a.dateOpened,
                    balance: a.currentBalance,
                    overdue: a.amountOverdue
                })),
                bank_account_holder: bankData.full_name || null,
                bank_name: bankData.ifsc_details?.bank_name || null
            },
            vehicle: rc_number ? {
                owner: rcData.owner_name || null,
                vehicle: rcData.maker_model || null,
                financer: rcData.financer || null,
                insurance: rcData.insurance_company || null,
                fastag_status: results.fastag_verification?.data?.data?.status || null
            } : null,
            fraud_risk: {
                mule_score: results.mule_score?.data?.data?.mule_score?.score || null,
                mule_risk: results.mule_score?.data?.data?.mule_score?.risk_category || null,
                upi_id: results.mule_score?.data?.data?.upi_details?.upi_id || null,
                employment_uan: results.mule_score?.data?.data?.employment_details?.uan || null,
                digital_footprint: results.mule_score?.data?.data?.digital_identity_score?.digital_footprint || null
            },
            family: {
                ration_card_members: (results.ration_card?.data?.data?.member_details_list || []).map(m => ({
                    name: m.member_name,
                    relation: m.relationship_name
                })),
                voter_father: voterData.relation_name || null
            },
            legal: cnr_number ? {
                case_type: results.ecourt_cnr_search?.data?.data?.cnr_details?.case_details?.case_type || null,
                case_stage: results.ecourt_cnr_search?.data?.data?.cnr_details?.case_status?.case_stage || null,
                petitioner: results.ecourt_cnr_search?.data?.data?.cnr_details?.petitioner_and_advocate_details?.petitioner || null
            } : null,
            death_check: (death_serial_number && death_state_name) ? {
                deceased_name: results.death_verification?.data?.data?.name_of_deceased || null,
                place_of_death: results.death_verification?.data?.data?.place_of_death || null
            } : null,
            stats: {
                total_apis_called: Object.keys(results).length,
                succeeded: Object.values(results).filter(r => r.success).length,
                failed: Object.values(results).filter(r => !r.success).length,
                failed_apis: Object.entries(results).filter(([, r]) => !r.success).map(([k]) => k)
            }
        };

        return res.status(200).json({ summary, results, timeline });

    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});


/**
 * Individual API test routes
 */
testRouter4.post('/dl', async (req, res) => {
    try {
        const { dl_number, dob } = req.body;
        if (!dl_number || !dob) return res.status(400).json({ error: 'dl_number and dob required' });
        const result = await drivingLicense({ dlNumber: dl_number, dob });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/voter', async (req, res) => {
    try {
        const { voter_id } = req.body;
        if (!voter_id) return res.status(400).json({ error: 'voter_id required' });
        const result = await voterIdVerify(voter_id);
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/cibil', async (req, res) => {
    try {
        const { pan, mobile, name, gender } = req.body;
        if (!pan || !mobile) return res.status(400).json({ error: 'pan and mobile required' });
        const result = await creditReportCibil({ pan, mobile, name, gender });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/bank', async (req, res) => {
    try {
        const { account_number, ifsc } = req.body;
        if (!account_number || !ifsc) return res.status(400).json({ error: 'account_number and ifsc required' });
        const result = await bankVerification({ accountNumber: account_number, ifsc });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/ecourt', async (req, res) => {
    try {
        const { cnr_number } = req.body;
        if (!cnr_number) return res.status(400).json({ error: 'cnr_number required' });
        const result = await ecourtCnrSearch(cnr_number);
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/ration', async (req, res) => {
    try {
        const { ration_card_number, state_portal } = req.body;
        if (!ration_card_number) return res.status(400).json({ error: 'ration_card_number required' });
        const result = await rationCardVerify({ rationCardNumber: ration_card_number, statePortal: state_portal });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/death', async (req, res) => {
    try {
        const { serial_number, state_name } = req.body;
        if (!serial_number || !state_name) return res.status(400).json({ error: 'serial_number and state_name required' });
        const result = await deathVerification({ serialNumber: serial_number, stateName: state_name });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

testRouter4.post('/digilocker-initiate', async (req, res) => {
    try {
        // const { firstName, lastName, mobile } = req.body

        //Create Basic Auth token
        const basicAuthToken = digitapAuthToken()
        function generateTimeBasedId(prefix = "UA") {
            const timestamp = Date.now();
            const random = Math.floor(Math.random() * 1000);
            return `${prefix}${timestamp}${random}`;
        }
        const uid = generateTimeBasedId()

        const requestBody = {
            serviceId: "4",
            uid: uid,
            //not required
            // firstName: firstName,
            // lastName: lastName,
            // mobile: mobile,
            // emailId: "john@gmail.com"
        };

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/ent/v1/kyc/generate-url`,
            requestBody,
            {
                headers: {
                    "Authorization": `Basic ${basicAuthToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 10000
            }
        );

        return res.status(200).json({
            success: true,
            message: "KYC URL generated successfully",
            data: response.data
        });

    } catch (error) {

        console.error("Digitap Error:", error.response?.data || error.message);

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "Failed to generate KYC URL",
            error: error.response?.data || error.message
        });
    }
});


testRouter4.post('/digilocker-details', async (req, res) => {
    try {
        const { transactionId } = req.body;

        if (!transactionId) {
            return res.status(400).json({
                success: false,
                message: "transactionId is required"
            });
        }

        //  Basic Auth Token (Base64 clientId:clientSecret)
        const basicAuthToken = digitapAuthToken();

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/ent/v1/kyc/get-digilocker-details`,
            {
                transactionId: transactionId
            },
            {
                headers: {
                    ent_authorization: basicAuthToken,  // ✅ As per curl
                    "Content-Type": "application/json"
                },
                timeout: 10000
            }
        );

        return res.status(200).json({
            success: true,
            message: "DigiLocker details fetched successfully",
            data: response.data
        });

    } catch (error) {
        console.error("Digitap Details Error:", error.response?.data || error.message);

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "Failed to fetch DigiLocker details",
            error: error.response?.data || error.message
        });
    }
});



testRouter4.post("/pan-ocr-test", upload.single("pan"), async (req, res) => {
    try {

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Photo file is required"
            });
        }

        //  Basic Auth Token
        const basicAuthToken = digitapAuthToken();

        const form = new FormData();

        // ✅ Use buffer from multer
        form.append("imageUrl", req.file.buffer, {
            filename: req.file.originalname,
            contentType: req.file.mimetype
        });

        form.append("clientRefId", "test");
        form.append("isBlackWhiteCheck", "yes");
        form.append("confidence", "yes");
        form.append("fraudCheck", "yes");

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/ocr/v1/pan`,
            form,
            {
                headers: {
                    Authorization: `Basic ${basicAuthToken}`,
                    ...form.getHeaders()
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                timeout: 15000
            }
        );

        return res.status(200).json({
            success: true,
            message: "PAN OCR successful",
            data: response.data
        });

    } catch (error) {
        console.error("PAN OCR Error:", error.response?.data || error.message);

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "PAN OCR failed",
            error: error.response?.data || error.message
        });
    }
}
);

testRouter4.post("/aadhaar-ocr-test", upload.single("aadhaarImageUrl"), async (req, res) => {
    try {

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "AADHAAR image file is required"
            });
        }

        // ✅ Generate Basic Auth Token (function must return string)
        const basicAuthToken = digitapAuthToken();

        const form = new FormData();

        // Append file (same key as curl → imageUrl)
        form.append("imageUrl", req.file.buffer, {
            filename: req.file.originalname,
            contentType: req.file.mimetype
        });

        // Append other required fields
        form.append("clientRefId", `PAN_${Date.now()}`);
        form.append("outputmaskedAadhaar", "no");
        form.append("isBlackWhiteCheck", "yes");
        form.append("maskAadhaarNumber", "no");
        form.append("confidence", "yes");
        form.append("fraudCheck", "yes");

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/ocr/v1/aadhaar`,
            form,
            {
                headers: {
                    Authorization: `Basic ${basicAuthToken}`,
                    ...form.getHeaders()
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                timeout: 20000
            }
        );

        return res.status(200).json({
            success: true,
            message: "AADHAAR OCR successful",
            data: response.data
        });

    } catch (error) {
        console.error("AADHAAR OCR Error:", error.response?.data || error.message);

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "AADHAAR OCR failed",
            error: error.response?.data || error.message
        });
    }
});

testRouter4.post("/bspb-ocr-test", upload.single("passbookImageUrl"), async (req, res) => {

    try {
        const { accountHolderName } = req.body

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Image file is required"
            });
        }

        const basicAuthToken = digitapAuthToken();

        const form = new FormData();


        form.append("imageUrl", req.file.buffer, {
            filename: req.file.originalname,
            contentType: req.file.mimetype
        });


        form.append("clientRefId", `BSPB_${Date.now()}`);
        form.append("accountHolderName", `${accountHolderName}`);

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/ocr/v1/bspb`,
            form,
            {
                headers: {
                    Authorization: `Basic ${basicAuthToken}`,
                    ...form.getHeaders()
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                timeout: 20000
            }
        );

        return res.status(200).json({
            success: true,
            message: "BSPB OCR successful",
            data: response.data
        });

    } catch (error) {

        console.error("BSPB OCR Error:", error.response?.data || error.message);

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "BSPB OCR failed",
            error: error.response?.data || error.message
        });
    }
}
);
testRouter4.post(
    "/test-face-match",
    upload.fields([
        { name: "person", maxCount: 1 },
        { name: "card", maxCount: 1 }
    ]),
    async (req, res) => {
        try {

            if (!req.files?.person || !req.files?.card) {
                return res.status(400).json({
                    success: false,
                    message: "Both person and card files are required"
                });
            }

            const basicAuthToken = digitapAuthToken();


            const form = new FormData();

            // ✅ Append person image (buffer)
            form.append(
                "person",
                req.files.person[0].buffer,
                {
                    filename: req.files.person[0].originalname,
                    contentType: req.files.person[0].mimetype
                }
            );

            // ✅ Append card image (buffer)
            form.append(
                "card",
                req.files.card[0].buffer,
                {
                    filename: req.files.card[0].originalname,
                    contentType: req.files.card[0].mimetype
                }
            );

            form.append("clientRefId", `FM_${Date.now()}`);

            const response = await axios.post(
                `${process.env.DIGITAP_BASE_URL}/fmfl/v2/face-match`,
                form,
                {
                    headers: {
                        Authorization: `Basic ${basicAuthToken}`,
                        ...form.getHeaders()
                    },
                    maxContentLength: Infinity,
                    maxBodyLength: Infinity,
                    timeout: 20000
                }
            );
            console.log(response)

            return res.status(200).json({
                success: true,
                message: "Face Match successful",
                data: response.data
            });

        } catch (error) {

            console.error(
                "Face Match Error:",
                error.response?.data || error.message
            );

            return res.status(error.response?.status || 500).json({
                success: false,
                message: "Face Match failed",
                error: error.response?.data || error.message
            });
        }
    }
);

testRouter4.post("/test-face-liveness", upload.single("person"), async (req, res) => {
    try {
        // ✅ Validate file
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Person image is required"
            });
        }

        const formData = new FormData();

        formData.append(
            "person",
            req.file.buffer,
            {
                filename: "file",
                contentType: req.file.mimetype
            }
        );
        const basicAuthToken = digitapAuthToken();

        formData.append("clientRefId", `FMFL_${Date.now()}`);

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/fmfl/v3/face-liveness`,
            formData,
            {
                headers: {
                    Authorization: `Basic ${basicAuthToken}`,
                    ...formData.getHeaders()
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                timeout: 20000
            }
        );

        return res.status(200).json({
            success: true,
            data: response.data
        });

    } catch (error) {

        console.error(
            "Face Liveness Error:",
            error.response?.data || error.message
        );

        return res.status(error.response?.status || 500).json({
            success: false,
            error: error.response?.data || error.message
        });
    }
}
);



testRouter4.post(
    "/test-cheque-ocr",
    upload.single("imageUrl"),
    async (req, res) => {
        try {

            // ✅ Validate file
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Image file is required"
                });
            }

            const { accountHolderName} = req.body;

            const formData = new FormData();

            // ✅ Same structure as face-liveness
            formData.append(
                "imageUrl",
                req.file.buffer,
                {
                    filename: "file",
                    contentType: req.file.mimetype
                }
            );

            // ✅ Append additional fields
            formData.append("clientRefId", `CHQ_${Date.now()}`);
            formData.append("accountHolderName", accountHolderName || "abc");
            formData.append("isCompleteImage", "yes");

            const basicAuthToken = digitapAuthToken();

            const response = await axios.post(
                `${process.env.DIGITAP_BASE_URL}/ocr/v1/cheque`,
                formData,
                {
                    headers: {
                        Authorization: `Basic ${basicAuthToken}`,
                        ...formData.getHeaders()
                    },
                    maxContentLength: Infinity,
                    maxBodyLength: Infinity,
                    timeout: 20000
                }
            );

            return res.status(200).json({
                success: true,
                message: "Cheque OCR successful",
                data: response.data
            });

        } catch (error) {

            console.error(
                "Cheque OCR Error:",
                error.response?.data || error.message
            );
            console.log(error)

            return res.status(error.response?.status || 500).json({
                success: false,
                message: "Cheque OCR failed",
                error: error.response?.data || error.message
            });
        }
    }
);


// upi-basic-without-name
testRouter4.post("/test-upi-basic", async (req, res) => {
    try {

        const { vpa } = req.body;

        // ✅ Validate required field
        if (!vpa) {
            return res.status(400).json({
                success: false,
                message: "vpa is required"
            });
        }

        const payload = {
            client_ref_num: `UPI_${Date.now()}`,
            vpa
        };

        const basicAuthToken = digitapAuthToken();

        const response = await axios.post(
            `${process.env.DIGITAP_BASE_URL}/validation/bank/v1/upi-basic`,
            payload,
            {
                headers: {
                    Authorization: `Basic ${basicAuthToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 20000
            }
        );

        return res.status(200).json({
            success: true,
            message: "UPI validation successful",
            data: response.data
        });

    } catch (error) {

        console.error(
            "UPI Validation Error:",
            error.response?.data || error.message
        );

        return res.status(error.response?.status || 500).json({
            success: false,
            message: "UPI validation failed",
            error: error.response?.data || error.message
        });
    }
});







export default testRouter4;
