import { UserJourneyModel } from "../model/userJourneyModel.js";
import { AgentTrackingModel } from "../model/agentTrackingModel.js";
import FraudCheckModel from "../model/fraud_checkModel.js";
import { lookupIP } from "./ipCheckController.js";
import mongoose from "mongoose";

// Helper: Validate MongoDB ObjectId
const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// Helper: Parse User Agent (basic parsing without external lib)
const parseUserAgent = (userAgent) => {
    if (!userAgent) return {};

    const isMobile = /Mobile|Android|iP(hone|od|ad)|webOS|BlackBerry|IEMobile|Opera Mini/i.test(userAgent);

    let browser = 'Unknown';
    let os = 'Unknown';

    // Browser detection
    if (userAgent.includes('Chrome')) browser = 'Chrome';
    else if (userAgent.includes('Safari')) browser = 'Safari';
    else if (userAgent.includes('Firefox')) browser = 'Firefox';
    else if (userAgent.includes('Edge')) browser = 'Edge';
    else if (userAgent.includes('MSIE') || userAgent.includes('Trident')) browser = 'IE';

    // OS detection
    if (userAgent.includes('Windows')) os = 'Windows';
    else if (userAgent.includes('Mac OS')) os = 'macOS';
    else if (userAgent.includes('Linux')) os = 'Linux';
    else if (userAgent.includes('Android')) os = 'Android';
    else if (userAgent.includes('iOS') || userAgent.includes('iPhone') || userAgent.includes('iPad')) os = 'iOS';

    return {
        browser,
        os,
        platform: isMobile ? 'mobile' : 'desktop',
        isMobile,
        userAgent
    };
};

// Helper: Get location from IP (enriched with city/state via ipapi.co)
const getLocationFromIP = async (ip) => {
    if (!ip || ip === '127.0.0.1' || ip === '::1') return {};
    const ipData = await lookupIP(ip);
    if (ipData) {
        return { ip, city: ipData.city, state: ipData.state, pincode: ipData.pincode, country: ipData.country };
    }
    return { ip };
};

// Helper: Calculate engagement score
const calculateEngagementScore = (journey) => {
    let score = 0;

    // Step progress (40 points max)
    score += (journey.highestStepReached || 1) * 10;

    // KYC completions (30 points max)
    if (journey.kycProgress?.panVerified) score += 8;
    if (journey.kycProgress?.aadhaarVerified) score += 8;
    if (journey.kycProgress?.bankVerified) score += 8;
    if (journey.kycProgress?.esignCompleted) score += 6;

    // Time spent (20 points max)
    const timeSpent = journey.totalTimeSpent || 0;
    if (timeSpent > 300) score += 20; // > 5 min
    else if (timeSpent > 180) score += 15; // > 3 min
    else if (timeSpent > 60) score += 10; // > 1 min
    else if (timeSpent > 30) score += 5; // > 30 sec

    // Multiple sessions (10 points max)
    if (journey.totalSessions > 1) score += Math.min(journey.totalSessions * 2, 10);

    return Math.min(score, 100);
};

// ============================================
// TRACKING ENDPOINTS
// ============================================

/**
 * Initialize or get existing journey
 * POST /api/tracking/init
 */
export const initJourney = async (req, res) => {
    try {
        const {
            visitorId,
            sessionId,
            utm,
            referrer,
            landingPage,
            entrySource,
            deviceInfo,
            mobile,
            email
        } = req.body;

        if (!visitorId) {
            return res.status(400).json({ success: false, message: "visitorId is required" });
        }

        const clientIP = req.headers['x-forwarded-for']?.split(',')[0] || req.ip;
        const userAgent = req.headers['user-agent'];
        const parsedUA = parseUserAgent(userAgent);
        const location = await getLocationFromIP(clientIP);

        // Find existing journey or create new
        let journey = await UserJourneyModel.findOne({ visitorId });

        if (journey) {
            // Update existing journey with new session
            const newSession = {
                sessionId: sessionId || `sess_${Date.now()}`,
                startTime: new Date(),
                deviceInfo: { ...parsedUA, ...deviceInfo, userAgent },
                location,
                events: []
            };

            journey.sessions.push(newSession);
            journey.totalSessions += 1;
            journey.lastActivityAt = new Date();

            // Update UTM if provided (first touch attribution)
            if (utm && !journey.utm?.source) {
                journey.utm = utm;
            }

            await journey.save();
        } else {
            // Create new journey
            journey = await UserJourneyModel.create({
                visitorId,
                mobile,
                email,
                utm,
                referrer,
                landingPage,
                entrySource: entrySource || 'DIRECT',
                sessions: [{
                    sessionId: sessionId || `sess_${Date.now()}`,
                    startTime: new Date(),
                    deviceInfo: { ...parsedUA, ...deviceInfo, userAgent },
                    location,
                    events: []
                }],
                totalSessions: 1
            });
        }

        res.status(200).json({
            success: true,
            message: "Journey initialized successfully",
            journeyId: journey._id,
            isNewJourney: !journey.createdAt || journey.totalSessions === 1
        });

    } catch (error) {
        console.error("Error in initJourney:", error);
        res.status(500).json({ success: false, message: "Failed to initialize journey" });
    }
};

/**
 * Track an event
 * POST /api/tracking/event
 */
export const trackEvent = async (req, res) => {
    try {
        const {
            visitorId,
            sessionId,
            eventType,
            eventData,
            stepNumber,
            stepName,
            timeSpentSeconds,
            errorMessage,
            errorCode
        } = req.body;

        if (!visitorId || !eventType) {
            return res.status(400).json({
                success: false,
                message: "visitorId and eventType are required"
            });
        }

        const journey = await UserJourneyModel.findOne({ visitorId });

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Journey not found. Call /init first."
            });
        }

        // Find current session
        const currentSessionIndex = journey.sessions.findIndex(s => s.sessionId === sessionId);
        const sessionIdx = currentSessionIndex !== -1 ? currentSessionIndex : journey.sessions.length - 1;

        // Create event
        const event = {
            eventType,
            eventData,
            timestamp: new Date(),
            stepNumber,
            stepName,
            timeSpentSeconds,
            errorMessage,
            errorCode
        };

        // Add event to session
        if (journey.sessions[sessionIdx]) {
            journey.sessions[sessionIdx].events.push(event);
            journey.sessions[sessionIdx].lastStep = stepNumber || journey.sessions[sessionIdx].lastStep;
        }

        // Update journey based on event type
        journey.lastActivityAt = new Date();

        switch (eventType) {
            case 'STEP_VIEWED':
                journey.currentStep = stepNumber;
                if (stepNumber > journey.highestStepReached) {
                    journey.highestStepReached = stepNumber;
                }
                journey.journeyStatus = 'IN_PROGRESS';
                break;

            case 'STEP_COMPLETED':
                journey.stepsCompleted.push({
                    step: stepNumber,
                    stepName,
                    completedAt: new Date(),
                    timeSpentSeconds
                });
                if (stepNumber && timeSpentSeconds) {
                    journey.timePerStep[`step${stepNumber}`] = (journey.timePerStep[`step${stepNumber}`] || 0) + timeSpentSeconds;
                    journey.totalTimeSpent = (journey.totalTimeSpent || 0) + timeSpentSeconds;
                }
                break;

            case 'STEP_ABANDONED':
                journey.dropOffStep = stepNumber;
                journey.lastInteractedField = eventData?.lastField;
                journey.journeyStatus = 'ABANDONED';
                break;

            case 'PAN_VERIFICATION_ATTEMPT':
                journey.kycProgress.panAttempts = (journey.kycProgress.panAttempts || 0) + 1;
                break;

            case 'PAN_VERIFICATION_SUCCESS':
                journey.kycProgress.panVerified = true;
                journey.kycProgress.panVerifiedAt = new Date();
                break;

            case 'AADHAAR_OTP_SENT':
                journey.kycProgress.aadhaarOtpSentAt = new Date();
                journey.kycProgress.aadhaarAttempts = (journey.kycProgress.aadhaarAttempts || 0) + 1;
                break;

            case 'AADHAAR_VERIFICATION_SUCCESS':
                journey.kycProgress.aadhaarVerified = true;
                journey.kycProgress.aadhaarVerifiedAt = new Date();
                break;

            case 'SELFIE_CAPTURE_SUCCESS':
                journey.kycProgress.selfieVerified = true;
                journey.kycProgress.selfieVerifiedAt = new Date();
                break;

            case 'SELFIE_CAPTURE_STARTED':
                journey.kycProgress.selfieAttempts = (journey.kycProgress.selfieAttempts || 0) + 1;
                break;

            case 'BANK_VERIFICATION_ATTEMPT':
                journey.kycProgress.bankAttempts = (journey.kycProgress.bankAttempts || 0) + 1;
                break;

            case 'BANK_VERIFICATION_SUCCESS':
                journey.kycProgress.bankVerified = true;
                journey.kycProgress.bankVerifiedAt = new Date();
                break;

            case 'ESIGN_SUCCESS':
                journey.kycProgress.esignCompleted = true;
                journey.kycProgress.esignCompletedAt = new Date();
                break;

            case 'APPLICATION_SUBMITTED':
                journey.applicationId = eventData?.applicationId;
                journey.loanAmount = eventData?.loanAmount;
                journey.isConverted = true;
                journey.conversionType = 'APPLICATION';
                journey.conversionAt = new Date();
                journey.journeyStatus = 'CONVERTED';
                break;

            case 'APPLICATION_APPROVED':
                journey.approvedAmount = eventData?.approvedAmount;
                journey.conversionType = 'APPROVAL';
                break;

            case 'API_ERROR':
            case 'CLIENT_ERROR':
                journey.errors.push({
                    errorType: eventType,
                    errorMessage,
                    errorCode,
                    step: stepNumber,
                    timestamp: new Date(),
                    context: eventData
                });
                journey.totalErrors = (journey.totalErrors || 0) + 1;
                break;

            case 'FIELD_INTERACTION':
                const fieldName = eventData?.fieldName;
                if (fieldName) {
                    const currentCount = journey.fieldInteractions.get(fieldName) || 0;
                    journey.fieldInteractions.set(fieldName, currentCount + 1);
                }
                break;

            case 'BUTTON_CLICK':
                const buttonName = eventData?.buttonName;
                if (buttonName) {
                    const currentCount = journey.buttonClicks.get(buttonName) || 0;
                    journey.buttonClicks.set(buttonName, currentCount + 1);
                }
                break;
        }

        // Update engagement score
        journey.engagementScore = calculateEngagementScore(journey);

        await journey.save();

        res.status(200).json({ success: true, message: "Event tracked successfully" });

    } catch (error) {
        console.error("Error in trackEvent:", error);
        res.status(500).json({ success: false, message: "Failed to track event" });
    }
};

/**
 * Batch track multiple events
 * POST /api/tracking/events/batch
 */
export const trackEventsBatch = async (req, res) => {
    try {
        const { visitorId, sessionId, events } = req.body;

        if (!visitorId || !events || !Array.isArray(events)) {
            return res.status(400).json({
                success: false,
                message: "visitorId and events array are required"
            });
        }

        const journey = await UserJourneyModel.findOne({ visitorId });

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Journey not found"
            });
        }

        const currentSessionIndex = journey.sessions.findIndex(s => s.sessionId === sessionId);
        const sessionIdx = currentSessionIndex !== -1 ? currentSessionIndex : journey.sessions.length - 1;

        // Add all events
        events.forEach(event => {
            if (journey.sessions[sessionIdx]) {
                journey.sessions[sessionIdx].events.push({
                    ...event,
                    timestamp: event.timestamp || new Date()
                });
            }
        });

        journey.lastActivityAt = new Date();
        journey.engagementScore = calculateEngagementScore(journey);

        await journey.save();

        res.status(200).json({ success: true, message: `${events.length} events tracked successfully`, eventsTracked: events.length });

    } catch (error) {
        console.error("Error in trackEventsBatch:", error);
        res.status(500).json({ success: false, message: "Failed to track batch events" });
    }
};

/**
 * Link journey to customer/user
 * POST /api/tracking/link
 */
export const linkJourney = async (req, res) => {
    try {
        const { visitorId, customerId, userId, applicationId, mobile, email } = req.body;

        if (!visitorId) {
            return res.status(400).json({
                success: false,
                message: "visitorId is required"
            });
        }

        if (customerId && !isValidObjectId(customerId)) {
            return res.status(400).json({ success: false, message: "Invalid customerId format" });
        }
        if (applicationId && !isValidObjectId(applicationId)) {
            return res.status(400).json({ success: false, message: "Invalid applicationId format" });
        }
        if (userId && !isValidObjectId(userId)) {
            return res.status(400).json({ success: false, message: "Invalid userId format" });
        }

        const journey = await UserJourneyModel.findOne({ visitorId });

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Journey not found"
            });
        }

        if (customerId) journey.customerId = customerId;
        if (userId) journey.userId = userId;
        if (applicationId) journey.applicationId = applicationId;
        if (mobile) journey.mobile = mobile;
        if (email) journey.email = email;

        await journey.save();

        res.status(200).json({ success: true, message: "Journey linked successfully" });

    } catch (error) {
        console.error("Error in linkJourney:", error);
        res.status(500).json({ success: false, message: "Failed to link journey" });
    }
};

/**
 * End session
 * POST /api/tracking/session/end
 */
export const endSession = async (req, res) => {
    try {
        const { visitorId, sessionId, totalTimeSpent } = req.body;

        if (!visitorId) {
            return res.status(400).json({
                success: false,
                message: "visitorId is required"
            });
        }

        const journey = await UserJourneyModel.findOne({ visitorId });

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Journey not found"
            });
        }

        const sessionIdx = journey.sessions.findIndex(s => s.sessionId === sessionId);
        if (sessionIdx !== -1) {
            journey.sessions[sessionIdx].endTime = new Date();
            journey.sessions[sessionIdx].totalDuration = totalTimeSpent ||
                Math.round((new Date() - journey.sessions[sessionIdx].startTime) / 1000);
            journey.sessions[sessionIdx].isCompleted = true;
        }

        if (totalTimeSpent) {
            journey.totalTimeSpent = (journey.totalTimeSpent || 0) + totalTimeSpent;
        }

        journey.lastActivityAt = new Date();
        journey.engagementScore = calculateEngagementScore(journey);

        // Mark incomplete journeys as ABANDONED for drop-off analysis
        if (!journey.isConverted && journey.journeyStatus !== 'COMPLETED' && journey.journeyStatus !== 'ABANDONED') {
            journey.journeyStatus = 'ABANDONED';
            journey.dropOffStep = journey.currentStep || journey.highestStepReached || 1;
            journey.outcomeDetails = {
                ...journey.outcomeDetails,
                finalStatus: 'ABANDONED',
                abandonmentReason: 'USER_CANCELLED',
                timeToOutcomeMinutes: Math.round((journey.totalTimeSpent || 0) / 60)
            };
        }

        await journey.save();

        res.status(200).json({ success: true, message: "Session ended successfully" });

    } catch (error) {
        console.error("Error in endSession:", error);
        res.status(500).json({ success: false, message: "Failed to end session" });
    }
};

/**
 * Get journey analytics - COMPREHENSIVE DATA
 * GET /api/tracking/journey/:visitorId
 * Returns EVERYTHING captured about this user's journey
 */
export const getJourney = async (req, res) => {
    try {
        const { visitorId } = req.params;

        const journey = await UserJourneyModel.findOne({ visitorId })
            .populate('customerId', 'name mobile email panNumber aadhaarNumber')
            .populate('applicationId', 'applicationNumber status requestedLoanAmount approvedAmount')
            .lean();

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Journey not found"
            });
        }

        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];
        const latestSession = journey.sessions?.[journey.sessions.length - 1];

        // Build comprehensive journey data (same structure as getSessionById)
        const journeyData = {
            // ========== IDENTIFICATION ==========
            identification: {
                visitorId: journey.visitorId,
                customerId: journey.customerId,
                userId: journey.userId,
                applicationId: journey.applicationId,
                mobile: journey.mobile,
                email: journey.email,
                totalSessions: journey.totalSessions || 0
            },

            // ========== TIMING ==========
            timing: {
                firstVisitAt: journey.firstVisitAt,
                lastActivityAt: journey.lastActivityAt,
                completedAt: journey.completedAt,
                totalTimeSpent: journey.totalTimeSpent || 0,
                timePerStep: {
                    step1_basicDetails: journey.timePerStep?.step1 || 0,
                    step2_kycVerification: journey.timePerStep?.step2 || 0,
                    step3_bankDetails: journey.timePerStep?.step3 || 0,
                    step4_esignSubmit: journey.timePerStep?.step4 || 0
                }
            },

            // ========== LOCATION & DEVICE (from latest session) ==========
            location: {
                ip: latestSession?.location?.ip,
                country: latestSession?.location?.country,
                state: latestSession?.location?.state,
                city: latestSession?.location?.city,
                latitude: latestSession?.location?.latitude,
                longitude: latestSession?.location?.longitude
            },

            device: {
                userAgent: latestSession?.deviceInfo?.userAgent,
                browser: latestSession?.deviceInfo?.browser,
                browserVersion: latestSession?.deviceInfo?.browserVersion,
                os: latestSession?.deviceInfo?.os,
                osVersion: latestSession?.deviceInfo?.osVersion,
                platform: latestSession?.deviceInfo?.platform,
                screenResolution: latestSession?.deviceInfo?.screenResolution,
                isMobile: latestSession?.deviceInfo?.isMobile
            },

            // ========== UTM & ATTRIBUTION ==========
            attribution: {
                utm: {
                    source: journey.utm?.source,
                    medium: journey.utm?.medium,
                    campaign: journey.utm?.campaign,
                    content: journey.utm?.content,
                    term: journey.utm?.term
                },
                referrer: journey.referrer,
                landingPage: journey.landingPage,
                entrySource: journey.entrySource
            },

            // ========== JOURNEY PROGRESS ==========
            progress: {
                journeyStatus: journey.journeyStatus,
                currentStep: journey.currentStep,
                currentStepName: stepNames[journey.currentStep] || 'Unknown',
                highestStepReached: journey.highestStepReached,
                highestStepName: stepNames[journey.highestStepReached] || 'Unknown',
                stepsCompleted: journey.stepsCompleted?.map(s => ({
                    step: s.step,
                    stepName: s.stepName || stepNames[s.step],
                    completedAt: s.completedAt,
                    timeSpentSeconds: s.timeSpentSeconds
                })) || []
            },

            // ========== KYC VERIFICATION STATUS ==========
            kycProgress: {
                pan: {
                    verified: journey.kycProgress?.panVerified || false,
                    attempts: journey.kycProgress?.panAttempts || 0,
                    verifiedAt: journey.kycProgress?.panVerifiedAt,
                    verificationTime: journey.verificationFriction?.panVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.panRetriesBeforeSuccess || 0
                },
                aadhaar: {
                    verified: journey.kycProgress?.aadhaarVerified || false,
                    attempts: journey.kycProgress?.aadhaarAttempts || 0,
                    otpSentAt: journey.kycProgress?.aadhaarOtpSentAt,
                    verifiedAt: journey.kycProgress?.aadhaarVerifiedAt,
                    otpWaitTime: journey.verificationFriction?.aadhaarOtpWaitTime,
                    verificationTime: journey.verificationFriction?.aadhaarVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.aadhaarRetriesBeforeSuccess || 0,
                    otpResendCount: journey.verificationFriction?.aadhaarOtpResendCount || 0,
                    otpExpiredCount: journey.verificationFriction?.aadhaarOtpExpiredCount || 0
                },
                selfie: {
                    verified: journey.kycProgress?.selfieVerified || false,
                    attempts: journey.kycProgress?.selfieAttempts || 0,
                    verifiedAt: journey.kycProgress?.selfieVerifiedAt
                },
                bank: {
                    verified: journey.kycProgress?.bankVerified || false,
                    attempts: journey.kycProgress?.bankAttempts || 0,
                    verifiedAt: journey.kycProgress?.bankVerifiedAt,
                    verificationTime: journey.verificationFriction?.bankVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.bankRetriesBeforeSuccess || 0
                },
                esign: {
                    completed: journey.kycProgress?.esignCompleted || false,
                    attempts: journey.kycProgress?.esignAttempts || 0,
                    completedAt: journey.kycProgress?.esignCompletedAt,
                    completionTime: journey.verificationFriction?.esignTime
                }
            },

            // ========== FORM BEHAVIOR ANALYSIS ==========
            formBehavior: {
                loanAmountChanges: journey.formBehavior?.loanAmountChanges || 0,
                previousAmountsEntered: journey.formBehavior?.previousAmounts || [],
                fieldCorrections: journey.formBehavior?.fieldCorrections || {},
                copyPasteDetected: {
                    pan: journey.formBehavior?.pasteDetected?.pan || false,
                    aadhaar: journey.formBehavior?.pasteDetected?.aadhaar || false,
                    accountNumber: journey.formBehavior?.pasteDetected?.accountNumber || false,
                    ifsc: journey.formBehavior?.pasteDetected?.ifsc || false
                },
                autoFillDetected: journey.formBehavior?.autoFillDetected || false,
                avgTypingSpeedCharsPerMin: journey.formBehavior?.avgTypingSpeed,
                tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,
                totalTimeAwaySeconds: journey.formBehavior?.totalTimeAwaySeconds || 0
            },

            // ========== HESITATION ANALYSIS ==========
            hesitationPoints: journey.hesitationPoints?.map(h => ({
                step: h.step,
                stepName: stepNames[h.step] || `Step ${h.step}`,
                field: h.field,
                hesitationSeconds: h.hesitationSeconds,
                timestamp: h.timestamp
            })) || [],

            // ========== SCROLL BEHAVIOR ==========
            scrollBehavior: {
                maxScrollDepthPercent: journey.scrollBehavior?.maxScrollDepth || 0,
                scrollBackCount: journey.scrollBehavior?.scrollBackCount || 0,
                termsAndConditionsScrolled: journey.scrollBehavior?.termsScrolled || false,
                termsTimeSpentSeconds: journey.scrollBehavior?.termsTimeSpent || 0
            },

            // ========== RAGE CLICKS (FRUSTRATION) ==========
            rageClicks: {
                total: journey.totalRageClicks || 0,
                details: journey.rageClicks?.map(r => ({
                    element: r.element,
                    clickCount: r.count,
                    timestamp: r.timestamp
                })) || []
            },

            // ========== ERROR TRACKING ==========
            errors: {
                totalErrors: journey.totalErrors || 0,
                errorRecovery: {
                    totalErrors: journey.errorRecovery?.totalErrors || 0,
                    recoveredErrors: journey.errorRecovery?.recoveredErrors || 0,
                    abandonedAfterError: journey.errorRecovery?.abandonedAfterError || false,
                    mostCommonError: journey.errorRecovery?.mostCommonError
                },
                errorList: journey.errors?.map(e => ({
                    type: e.errorType,
                    message: e.errorMessage,
                    code: e.errorCode,
                    step: e.step,
                    stepName: stepNames[e.step] || `Step ${e.step}`,
                    timestamp: e.timestamp,
                    context: e.context
                })) || []
            },

            // ========== DECISION PATTERNS ==========
            decisionPatterns: {
                usedEmiCalculator: journey.decisionPatterns?.usedEmiCalculator || false,
                calculatorAmount: journey.decisionPatterns?.calculatorAmount,
                calculatorTenure: journey.decisionPatterns?.calculatorTenure,
                usedEligibilityChecker: journey.decisionPatterns?.usedEligibilityChecker || false,
                visitedFaqs: journey.decisionPatterns?.visitedFaqs || false,
                faqsViewed: journey.decisionPatterns?.faqsViewed || [],
                viewedMultipleProducts: journey.decisionPatterns?.viewedMultipleProducts || false,
                productsViewed: journey.decisionPatterns?.productsViewed || [],
                timeToDecisionMinutes: journey.decisionPatterns?.timeToDecisionMinutes
            },

            // ========== TRUST SIGNALS INTERACTION ==========
            trustInteractions: {
                clickedRbiLogo: journey.trustInteractions?.clickedRbiLogo || false,
                clickedSecurityBadge: journey.trustInteractions?.clickedSecurityBadge || false,
                viewedPrivacyPolicy: journey.trustInteractions?.viewedPrivacyPolicy || false,
                viewedTermsAndConditions: journey.trustInteractions?.viewedTerms || false,
                expandedFaq: journey.trustInteractions?.expandedFaq || false
            },

            // ========== LOAN SELECTION BEHAVIOR ==========
            loanBehavior: {
                initialRequestedAmount: journey.loanBehavior?.initialRequestedAmount,
                finalRequestedAmount: journey.loanBehavior?.finalRequestedAmount,
                amountReducedAfterRejection: journey.loanBehavior?.amountReducedAfterRejection || false,
                selectedTenure: journey.loanBehavior?.selectedTenure,
                tenureChanges: journey.loanBehavior?.tenureChanges || 0,
                viewedEmiBreakdown: journey.loanBehavior?.viewedEmiBreakdown || false
            },

            // ========== TECHNICAL ISSUES ==========
            technicalIssues: {
                slowNetworkDetected: journey.technicalIssues?.slowNetworkDetected || false,
                avgApiResponseTimeMs: journey.technicalIssues?.avgApiResponseTime,
                apiTimeouts: journey.technicalIssues?.apiTimeouts || 0,
                pageLoadTimeMs: journey.technicalIssues?.pageLoadTime,
                jsErrors: journey.technicalIssues?.jsErrors?.map(e => ({
                    message: e.message,
                    stack: e.stack,
                    timestamp: e.timestamp
                })) || []
            },

            // ========== COMEBACK ANALYSIS ==========
            comebackPattern: {
                totalVisits: journey.comebackPattern?.totalVisits || journey.totalSessions || 1,
                daysBetweenFirstAndConversion: journey.comebackPattern?.daysBetweenFirstAndConversion,
                visitDates: journey.comebackPattern?.visitDates || [],
                lastAbandonStep: journey.comebackPattern?.lastAbandonStep,
                resumedFromStep: journey.comebackPattern?.resumedFromStep,
                comebackSource: journey.comebackPattern?.comebackSource
            },

            // ========== CONVERSION DATA ==========
            conversion: {
                isConverted: journey.isConverted || false,
                conversionType: journey.conversionType,
                conversionAt: journey.conversionAt,
                loanAmountRequested: journey.loanAmount,
                approvedAmount: journey.approvedAmount
            },

            // ========== DROP-OFF ANALYSIS ==========
            dropOff: {
                dropOffStep: journey.dropOffStep,
                dropOffStepName: journey.dropOffStep ? stepNames[journey.dropOffStep] : null,
                dropOffReason: journey.dropOffReason,
                lastInteractedField: journey.lastInteractedField
            },

            // ========== OUTCOME DETAILS ==========
            outcome: {
                finalStatus: journey.outcomeDetails?.finalStatus,
                rejectionReason: journey.outcomeDetails?.rejectionReason,
                rejectionCategory: journey.outcomeDetails?.rejectionCategory,
                abandonmentReason: journey.outcomeDetails?.abandonmentReason,
                timeToOutcomeMinutes: journey.outcomeDetails?.timeToOutcomeMinutes
            },

            // ========== ENGAGEMENT METRICS ==========
            engagement: {
                engagementScore: journey.engagementScore || 0,
                fieldInteractions: Object.fromEntries(journey.fieldInteractions || new Map()),
                buttonClicks: Object.fromEntries(journey.buttonClicks || new Map())
            },

            // ========== FRAUD SIGNALS ==========
            fraudSignals: {
                isBot: journey.isBot || false,
                isSuspicious: journey.isSuspicious || false,
                suspiciousReason: journey.suspiciousReason,
                copyPasteOnSensitiveFields: (journey.formBehavior?.pasteDetected?.pan ||
                    journey.formBehavior?.pasteDetected?.aadhaar ||
                    journey.formBehavior?.pasteDetected?.accountNumber) || false,
                unusualTypingSpeed: journey.formBehavior?.avgTypingSpeed > 500,
                multipleTabSwitches: (journey.formBehavior?.tabSwitchCount || 0) > 10
            },

            // ========== ALL SESSIONS ==========
            sessions: journey.sessions?.map(s => ({
                sessionId: s.sessionId,
                startTime: s.startTime,
                endTime: s.endTime,
                duration: s.totalDuration || 0,
                isCompleted: s.isCompleted || false,
                lastStep: s.lastStep,
                device: s.deviceInfo?.platform,
                browser: s.deviceInfo?.browser,
                location: {
                    ip: s.location?.ip,
                    city: s.location?.city,
                    country: s.location?.country
                },
                eventsCount: s.events?.length || 0
            })) || [],

            // ========== COMPLETE EVENT TIMELINE (ALL SESSIONS) ==========
            eventTimeline: journey.sessions?.flatMap(s =>
                (s.events || []).map(e => ({
                    sessionId: s.sessionId,
                    eventType: e.eventType,
                    timestamp: e.timestamp,
                    step: e.stepNumber,
                    stepName: e.stepName || stepNames[e.stepNumber] || null,
                    timeSpentSeconds: e.timeSpentSeconds,
                    errorMessage: e.errorMessage,
                    errorCode: e.errorCode,
                    data: e.eventData
                }))
            ).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp)) || [],

            // ========== RAW DATA (for debugging) ==========
            _raw: {
                journeyId: journey._id,
                createdAt: journey.createdAt,
                updatedAt: journey.updatedAt
            }
        };

        res.status(200).json({ success: true, message: "Journey fetched successfully", data: journeyData });

    } catch (error) {
        console.error("Error in getJourney:", error);
        res.status(500).json({ success: false, message: "Failed to fetch journey" });
    }
};

/**
 * Get funnel analytics (Admin)
 * GET /api/tracking/analytics/funnel
 * Returns detailed step-by-step funnel data with conversion rates, drop-offs, and time metrics
 */
export const getFunnelAnalytics = async (req, res) => {
    try {
        const { startDate, endDate, dateFrom, dateTo, source, campaign, utmSource, device } = req.query;

        // Support multiple param naming conventions
        const start = startDate || dateFrom;
        const end = endDate || dateTo;
        const utmSourceFilter = source || utmSource;

        const matchStage = {};

        if (start || end) {
            matchStage.createdAt = {};
            if (start) matchStage.createdAt.$gte = new Date(start);
            if (end) matchStage.createdAt.$lte = new Date(end);
        }

        if (utmSourceFilter) matchStage['utm.source'] = utmSourceFilter;
        if (campaign) matchStage['utm.campaign'] = campaign;
        if (device) matchStage['sessions.deviceInfo.platform'] = device;

        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        // Get detailed step-by-step metrics
        const stepMetrics = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: null,
                    totalVisitors: { $sum: 1 },

                    // Step reach counts
                    step1Visitors: { $sum: { $cond: [{ $gte: ['$highestStepReached', 1] }, 1, 0] } },
                    step2Visitors: { $sum: { $cond: [{ $gte: ['$highestStepReached', 2] }, 1, 0] } },
                    step3Visitors: { $sum: { $cond: [{ $gte: ['$highestStepReached', 3] }, 1, 0] } },
                    step4Visitors: { $sum: { $cond: [{ $gte: ['$highestStepReached', 4] }, 1, 0] } },

                    // Conversions (completed applications)
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } },

                    // Time spent per step
                    step1Time: { $avg: '$timePerStep.step1' },
                    step2Time: { $avg: '$timePerStep.step2' },
                    step3Time: { $avg: '$timePerStep.step3' },
                    step4Time: { $avg: '$timePerStep.step4' },
                    totalAvgTime: { $avg: '$totalTimeSpent' },

                    // KYC metrics
                    panAttempts: { $sum: '$kycProgress.panAttempts' },
                    panVerified: { $sum: { $cond: ['$kycProgress.panVerified', 1, 0] } },
                    aadhaarAttempts: { $sum: '$kycProgress.aadhaarAttempts' },
                    aadhaarVerified: { $sum: { $cond: ['$kycProgress.aadhaarVerified', 1, 0] } },
                    bankAttempts: { $sum: '$kycProgress.bankAttempts' },
                    bankVerified: { $sum: { $cond: ['$kycProgress.bankVerified', 1, 0] } },
                    esignAttempts: { $sum: '$kycProgress.esignAttempts' },
                    esignCompleted: { $sum: { $cond: ['$kycProgress.esignCompleted', 1, 0] } },

                    // Engagement
                    avgEngagementScore: { $avg: '$engagementScore' },
                    totalErrors: { $sum: '$totalErrors' },

                    // Loan amounts
                    totalLoanAmount: { $sum: { $cond: ['$isConverted', '$loanAmount', 0] } },
                    avgLoanAmount: { $avg: { $cond: ['$isConverted', '$loanAmount', null] } },

                    // Device breakdown
                    mobileUsers: { $sum: { $cond: [{ $eq: [{ $arrayElemAt: ['$sessions.deviceInfo.platform', 0] }, 'mobile'] }, 1, 0] } },
                    desktopUsers: { $sum: { $cond: [{ $eq: [{ $arrayElemAt: ['$sessions.deviceInfo.platform', 0] }, 'desktop'] }, 1, 0] } }
                }
            }
        ]);

        // Get drop-off by step
        const dropOffByStep = await UserJourneyModel.aggregate([
            { $match: { ...matchStage, journeyStatus: 'ABANDONED' } },
            {
                $group: {
                    _id: '$dropOffStep',
                    count: { $sum: 1 },
                    avgTimeBeforeDropOff: { $avg: '$totalTimeSpent' }
                }
            },
            { $sort: { _id: 1 } }
        ]);

        // Get hourly distribution
        const hourlyDistribution = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: { $hour: '$createdAt' },
                    visitors: { $sum: 1 },
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } }
                }
            },
            { $sort: { _id: 1 } }
        ]);

        // Get daily trend (last 30 days)
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        const dailyTrend = await UserJourneyModel.aggregate([
            { $match: { ...matchStage, createdAt: { $gte: thirtyDaysAgo } } },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
                    visitors: { $sum: 1 },
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } },
                    dropOffs: { $sum: { $cond: [{ $eq: ['$journeyStatus', 'ABANDONED'] }, 1, 0] } }
                }
            },
            { $sort: { _id: 1 } }
        ]);

        // Get UTM source breakdown
        const sourceBreakdown = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: { $ifNull: ['$utm.source', 'direct'] },
                    visitors: { $sum: 1 },
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } },
                    avgEngagement: { $avg: '$engagementScore' },
                    avgTimeSpent: { $avg: '$totalTimeSpent' },
                    totalRevenue: { $sum: { $cond: ['$isConverted', '$loanAmount', 0] } }
                }
            },
            { $sort: { visitors: -1 } },
            { $limit: 10 }
        ]);

        // Get entry source breakdown
        const entrySourceBreakdown = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: '$entrySource',
                    visitors: { $sum: 1 },
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } }
                }
            },
            { $sort: { visitors: -1 } }
        ]);

        const metrics = stepMetrics[0] || {
            totalVisitors: 0,
            step1Visitors: 0,
            step2Visitors: 0,
            step3Visitors: 0,
            step4Visitors: 0,
            conversions: 0
        };

        // Build step-by-step funnel array (CRM expected format)
        const stepVisitors = [
            metrics.totalVisitors,
            metrics.step1Visitors,
            metrics.step2Visitors,
            metrics.step3Visitors,
            metrics.step4Visitors
        ];

        const stepTimes = [
            0,
            metrics.step1Time || 0,
            metrics.step2Time || 0,
            metrics.step3Time || 0,
            metrics.step4Time || 0
        ];

        // Create drop-off map
        const dropOffMap = {};
        dropOffByStep.forEach(d => { dropOffMap[d._id] = d.count; });

        const steps = [];
        for (let i = 1; i <= 4; i++) {
            const visitors = stepVisitors[i] || 0;
            const prevVisitors = stepVisitors[i - 1] || visitors;
            const nextVisitors = stepVisitors[i + 1] || (i === 4 ? metrics.conversions : 0);
            const dropOffs = dropOffMap[i] || (prevVisitors - visitors);

            steps.push({
                step: i,
                name: stepNames[i],
                visitors: visitors,
                conversions: i === 4 ? metrics.conversions : (stepVisitors[i + 1] || 0),
                dropOffs: dropOffs,
                dropOffRate: prevVisitors > 0 ? Math.round((dropOffs / prevVisitors) * 100) : 0,
                conversionRate: prevVisitors > 0 ? Math.round((visitors / prevVisitors) * 100) : 0,
                avgTimeSpent: Math.round(stepTimes[i] || 0)
            });
        }

        // Build comprehensive response
        const response = {
            // Summary metrics
            totalVisitors: metrics.totalVisitors,
            totalConversions: metrics.conversions,
            overallConversionRate: metrics.totalVisitors > 0
                ? Math.round((metrics.conversions / metrics.totalVisitors) * 100)
                : 0,

            // Step-by-step funnel (CRM expected format)
            steps,

            // Date range
            dateRange: {
                from: start || thirtyDaysAgo.toISOString(),
                to: end || new Date().toISOString()
            },

            // KYC funnel metrics
            kycFunnel: {
                panVerification: {
                    attempts: metrics.panAttempts || 0,
                    success: metrics.panVerified || 0,
                    successRate: metrics.panAttempts > 0
                        ? Math.round((metrics.panVerified / metrics.panAttempts) * 100)
                        : 0
                },
                aadhaarVerification: {
                    attempts: metrics.aadhaarAttempts || 0,
                    success: metrics.aadhaarVerified || 0,
                    successRate: metrics.aadhaarAttempts > 0
                        ? Math.round((metrics.aadhaarVerified / metrics.aadhaarAttempts) * 100)
                        : 0
                },
                bankVerification: {
                    attempts: metrics.bankAttempts || 0,
                    success: metrics.bankVerified || 0,
                    successRate: metrics.bankAttempts > 0
                        ? Math.round((metrics.bankVerified / metrics.bankAttempts) * 100)
                        : 0
                },
                esign: {
                    attempts: metrics.esignAttempts || 0,
                    success: metrics.esignCompleted || 0,
                    successRate: metrics.esignAttempts > 0
                        ? Math.round((metrics.esignCompleted / metrics.esignAttempts) * 100)
                        : 0
                }
            },

            // Time metrics
            timeMetrics: {
                avgTotalTime: Math.round(metrics.totalAvgTime || 0),
                avgTimePerStep: {
                    step1: Math.round(metrics.step1Time || 0),
                    step2: Math.round(metrics.step2Time || 0),
                    step3: Math.round(metrics.step3Time || 0),
                    step4: Math.round(metrics.step4Time || 0)
                }
            },

            // Engagement metrics
            engagement: {
                avgEngagementScore: Math.round(metrics.avgEngagementScore || 0),
                totalErrors: metrics.totalErrors || 0
            },

            // Revenue metrics
            revenue: {
                totalLoanAmount: metrics.totalLoanAmount || 0,
                avgLoanAmount: Math.round(metrics.avgLoanAmount || 0),
                avgRevenuePerVisitor: metrics.totalVisitors > 0
                    ? Math.round(metrics.totalLoanAmount / metrics.totalVisitors)
                    : 0
            },

            // Device breakdown
            deviceBreakdown: {
                mobile: metrics.mobileUsers || 0,
                desktop: metrics.desktopUsers || 0,
                mobilePercentage: metrics.totalVisitors > 0
                    ? Math.round((metrics.mobileUsers / metrics.totalVisitors) * 100)
                    : 0
            },

            // Drop-off analysis
            dropOffAnalysis: dropOffByStep.map(d => ({
                step: d._id,
                stepName: stepNames[d._id] || `Step ${d._id}`,
                count: d.count,
                avgTimeBeforeDropOff: Math.round(d.avgTimeBeforeDropOff || 0)
            })),

            // Hourly distribution
            hourlyDistribution: hourlyDistribution.map(h => ({
                hour: h._id,
                visitors: h.visitors,
                conversions: h.conversions,
                conversionRate: h.visitors > 0 ? Math.round((h.conversions / h.visitors) * 100) : 0
            })),

            // Daily trend
            dailyTrend: dailyTrend.map(d => ({
                date: d._id,
                visitors: d.visitors,
                conversions: d.conversions,
                dropOffs: d.dropOffs,
                conversionRate: d.visitors > 0 ? Math.round((d.conversions / d.visitors) * 100) : 0
            })),

            // Source breakdown
            sourceBreakdown: sourceBreakdown.map(s => ({
                source: s._id,
                visitors: s.visitors,
                conversions: s.conversions,
                conversionRate: s.visitors > 0 ? Math.round((s.conversions / s.visitors) * 100) : 0,
                avgEngagement: Math.round(s.avgEngagement || 0),
                avgTimeSpent: Math.round(s.avgTimeSpent || 0),
                revenue: s.totalRevenue || 0
            })),

            // Entry source breakdown
            entrySourceBreakdown: entrySourceBreakdown.map(e => ({
                source: e._id || 'unknown',
                visitors: e.visitors,
                conversions: e.conversions,
                conversionRate: e.visitors > 0 ? Math.round((e.conversions / e.visitors) * 100) : 0
            }))
        };

        res.status(200).json({
            success: true,
            message: "Funnel analytics fetched successfully",
            data: response
        });

    } catch (error) {
        console.error("Error in getFunnelAnalytics:", error);
        res.status(500).json({ success: false, message: "Failed to fetch funnel analytics" });
    }
};

/**
 * Get drop-off analysis (Admin)
 * GET /api/tracking/analytics/dropoff
 * GET /api/tracking/drop-off (alias)
 */
export const getDropOffAnalysis = async (req, res) => {
    try {
        const { startDate, endDate, dateFrom, dateTo } = req.query;

        // Support both param naming conventions
        const start = startDate || dateFrom;
        const end = endDate || dateTo;

        const matchStage = { journeyStatus: 'ABANDONED' };

        if (start || end) {
            matchStage.createdAt = {};
            if (start) matchStage.createdAt.$gte = new Date(start);
            if (end) matchStage.createdAt.$lte = new Date(end);
        }

        const dropOffByStep = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: '$dropOffStep',
                    count: { $sum: 1 },
                    avgTimeOnStep: { $avg: '$totalTimeSpent' },
                    commonLastFields: { $push: '$lastInteractedField' },
                    bySource: { $push: '$utm.source' }
                }
            },
            { $sort: { _id: 1 } }
        ]);

        // Get total for percentage calculation
        const totalDropOffs = dropOffByStep.reduce((sum, s) => sum + s.count, 0);

        // Process drop-off data with reasons and UTM breakdown
        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        const processedDropOff = dropOffByStep.map(step => {
            // Count last interacted fields
            const fieldCounts = {};
            step.commonLastFields.filter(f => f).forEach(field => {
                fieldCounts[field] = (fieldCounts[field] || 0) + 1;
            });
            const topReasons = Object.entries(fieldCounts)
                .sort(([, a], [, b]) => b - a)
                .slice(0, 5)
                .map(([reason, count]) => ({
                    reason,
                    count,
                    percentage: Math.round((count / step.count) * 100)
                }));

            // Count UTM sources
            const sourceCounts = {};
            step.bySource.filter(s => s).forEach(source => {
                sourceCounts[source] = (sourceCounts[source] || 0) + 1;
            });
            const byUTMSource = Object.entries(sourceCounts)
                .sort(([, a], [, b]) => b - a)
                .slice(0, 5)
                .map(([source, count]) => ({
                    source,
                    count,
                    percentage: Math.round((count / step.count) * 100)
                }));

            return {
                step: step._id,
                stepName: stepNames[step._id] || `Step ${step._id}`,
                dropOffCount: step.count,
                dropOffRate: totalDropOffs > 0 ? Math.round((step.count / totalDropOffs) * 100) : 0,
                topReasons,
                byUTMSource,
                avgTimeBeforeDropOff: Math.round(step.avgTimeOnStep || 0),
                byTimeOfDay: [] // Would need hourly aggregation
            };
        });

        res.status(200).json({
            success: true,
            message: "Drop-off analysis fetched successfully",
            data: processedDropOff
        });

    } catch (error) {
        console.error("Error in getDropOffAnalysis:", error);
        res.status(500).json({ success: false, message: "Failed to fetch drop-off analysis" });
    }
};

/**
 * Get paginated sessions list - DETAILED DATA
 * GET /api/tracking/sessions
 * Returns comprehensive session summaries with all key metrics
 */
export const getSessions = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 20,
            dateFrom,
            dateTo,
            isConverted,
            step,
            utmSource,
            status,
            device
        } = req.query;

        const matchStage = {};

        if (dateFrom || dateTo) {
            matchStage.createdAt = {};
            if (dateFrom) matchStage.createdAt.$gte = new Date(dateFrom);
            if (dateTo) matchStage.createdAt.$lte = new Date(dateTo);
        }

        if (isConverted !== undefined) {
            matchStage.isConverted = isConverted === 'true';
        }

        if (step) {
            matchStage.highestStepReached = parseInt(step);
        }

        if (utmSource) {
            matchStage['utm.source'] = utmSource;
        }

        if (status) {
            matchStage.journeyStatus = status;
        }

        const skip = (parseInt(page) - 1) * parseInt(limit);
        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        const [journeys, total] = await Promise.all([
            UserJourneyModel.find(matchStage)
                .populate('customerId', 'name mobile')
                .populate('applicationId', 'applicationNumber status')
                .sort({ lastActivityAt: -1 })
                .skip(skip)
                .limit(parseInt(limit))
                .lean(),
            UserJourneyModel.countDocuments(matchStage)
        ]);

        // Transform to detailed session summaries
        const sessionSummaries = journeys.map(journey => {
            const latestSession = journey.sessions?.[journey.sessions.length - 1];

            return {
                // Identification
                visitorId: journey.visitorId,
                sessionId: latestSession?.sessionId,
                customerId: journey.customerId?._id,
                customerName: journey.customerId?.name,
                customerMobile: journey.customerId?.mobile || journey.mobile,
                applicationId: journey.applicationId?._id,
                applicationNumber: journey.applicationId?.applicationNumber,

                // Status & Progress
                journeyStatus: journey.journeyStatus,
                currentStep: journey.currentStep,
                currentStepName: stepNames[journey.currentStep] || 'Unknown',
                highestStepReached: journey.highestStepReached,
                highestStepName: stepNames[journey.highestStepReached] || 'Unknown',
                isConverted: journey.isConverted || false,
                conversionType: journey.conversionType,

                // Timing
                startTime: journey.firstVisitAt,
                lastActivity: journey.lastActivityAt,
                totalDuration: journey.totalTimeSpent || 0,
                sessionDuration: latestSession?.totalDuration || 0,
                totalSessions: journey.totalSessions || 1,

                // Attribution
                utmSource: journey.utm?.source,
                utmMedium: journey.utm?.medium,
                utmCampaign: journey.utm?.campaign,
                entrySource: journey.entrySource,
                referrer: journey.referrer,

                // Device & Location
                device: latestSession?.deviceInfo?.platform || 'unknown',
                browser: latestSession?.deviceInfo?.browser,
                os: latestSession?.deviceInfo?.os,
                isMobile: latestSession?.deviceInfo?.isMobile || false,
                location: {
                    ip: latestSession?.location?.ip,
                    city: latestSession?.location?.city,
                    state: latestSession?.location?.state,
                    country: latestSession?.location?.country
                },

                // KYC Progress Summary
                kycStatus: {
                    panVerified: journey.kycProgress?.panVerified || false,
                    aadhaarVerified: journey.kycProgress?.aadhaarVerified || false,
                    bankVerified: journey.kycProgress?.bankVerified || false,
                    esignCompleted: journey.kycProgress?.esignCompleted || false
                },

                // Engagement Metrics
                engagementScore: journey.engagementScore || 0,
                totalErrors: journey.totalErrors || 0,
                totalRageClicks: journey.totalRageClicks || 0,
                tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,

                // Drop-off Info (if abandoned)
                dropOffStep: journey.dropOffStep,
                dropOffStepName: journey.dropOffStep ? stepNames[journey.dropOffStep] : null,
                lastInteractedField: journey.lastInteractedField,

                // Loan Info (if converted)
                loanAmount: journey.loanAmount,
                approvedAmount: journey.approvedAmount,

                // Fraud Signals
                isBot: journey.isBot || false,
                isSuspicious: journey.isSuspicious || false,

                // Event Counts
                eventsCount: journey.sessions?.reduce((sum, s) => sum + (s.events?.length || 0), 0) || 0,

                // Timestamps
                createdAt: journey.createdAt,
                updatedAt: journey.updatedAt
            };
        });

        // Apply device filter after transformation if needed
        let filteredSessions = sessionSummaries;
        if (device) {
            filteredSessions = sessionSummaries.filter(s => s.device === device);
        }

        res.status(200).json({
            success: true,
            message: "Sessions fetched successfully",
            data: filteredSessions,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / parseInt(limit))
            },
            summary: {
                totalJourneys: total,
                converted: journeys.filter(j => j.isConverted).length,
                abandoned: journeys.filter(j => j.journeyStatus === 'ABANDONED').length,
                inProgress: journeys.filter(j => j.journeyStatus === 'IN_PROGRESS').length
            }
        });

    } catch (error) {
        console.error("Error in getSessions:", error);
        res.status(500).json({ success: false, message: "Failed to fetch sessions" });
    }
};

/**
 * Get live/active sessions (last 15 minutes) - DETAILED DATA
 * GET /api/tracking/sessions/live
 * Returns comprehensive real-time session data with all behavior metrics
 */
export const getLiveSessions = async (req, res) => {
    try {
        const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        const activeSessions = await UserJourneyModel.find({
            lastActivityAt: { $gte: fifteenMinutesAgo },
            journeyStatus: { $in: ['STARTED', 'IN_PROGRESS'] }
        })
            .populate('customerId', 'name mobile')
            .sort({ lastActivityAt: -1 })
            .limit(100)
            .lean();

        const liveSessions = activeSessions.map(journey => {
            const lastSession = journey.sessions?.[journey.sessions.length - 1];
            const lastEvent = lastSession?.events?.[lastSession.events.length - 1];
            const isVeryActive = new Date(journey.lastActivityAt) >= fiveMinutesAgo;

            // Calculate time on current step
            const stepEvents = lastSession?.events?.filter(e => e.stepNumber === journey.currentStep) || [];
            const firstStepEvent = stepEvents[0];
            const timeOnCurrentStep = firstStepEvent
                ? Math.round((new Date() - new Date(firstStepEvent.timestamp)) / 1000)
                : 0;

            return {
                // Identification
                sessionId: lastSession?.sessionId,
                visitorId: journey.visitorId,
                customerId: journey.customerId?._id,
                customerName: journey.customerId?.name,
                customerMobile: journey.customerId?.mobile || journey.mobile,

                // Current Status
                currentStep: journey.currentStep,
                stepName: stepNames[journey.currentStep] || `Step ${journey.currentStep}`,
                highestStepReached: journey.highestStepReached,
                journeyStatus: journey.journeyStatus,

                // Activity Status
                isActive: true,
                isVeryActive, // Active in last 5 mins
                activityLevel: isVeryActive ? 'high' : 'medium',

                // Timing
                startTime: journey.firstVisitAt,
                sessionStartTime: lastSession?.startTime,
                lastActivity: journey.lastActivityAt,
                secondsAgo: Math.round((Date.now() - new Date(journey.lastActivityAt)) / 1000),
                timeOnCurrentStep,
                totalTimeSpent: journey.totalTimeSpent || 0,
                totalSessions: journey.totalSessions || 1,

                // Attribution
                utmSource: journey.utm?.source,
                utmMedium: journey.utm?.medium,
                utmCampaign: journey.utm?.campaign,
                entrySource: journey.entrySource,

                // Device & Location
                device: lastSession?.deviceInfo?.platform || 'unknown',
                browser: lastSession?.deviceInfo?.browser,
                os: lastSession?.deviceInfo?.os,
                isMobile: lastSession?.deviceInfo?.isMobile || false,
                location: {
                    ip: lastSession?.location?.ip,
                    city: lastSession?.location?.city,
                    state: lastSession?.location?.state,
                    country: lastSession?.location?.country
                },

                // KYC Progress
                kycStatus: {
                    panVerified: journey.kycProgress?.panVerified || false,
                    panAttempts: journey.kycProgress?.panAttempts || 0,
                    aadhaarVerified: journey.kycProgress?.aadhaarVerified || false,
                    aadhaarAttempts: journey.kycProgress?.aadhaarAttempts || 0,
                    bankVerified: journey.kycProgress?.bankVerified || false,
                    esignCompleted: journey.kycProgress?.esignCompleted || false
                },

                // Behavior Signals
                engagementScore: journey.engagementScore || 0,
                totalErrors: journey.totalErrors || 0,
                totalRageClicks: journey.totalRageClicks || 0,
                tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,
                hesitationCount: journey.hesitationPoints?.length || 0,

                // Last Activity
                lastEventType: lastEvent?.eventType,
                lastEventTimestamp: lastEvent?.timestamp,
                lastEventStep: lastEvent?.stepNumber,

                // Fraud Signals
                isBot: journey.isBot || false,
                isSuspicious: journey.isSuspicious || false,

                // Events in this session
                sessionEventsCount: lastSession?.events?.length || 0,

                // Recent events (last 5)
                recentEvents: (lastSession?.events || []).slice(-5).map(e => ({
                    type: e.eventType,
                    step: e.stepNumber,
                    timestamp: e.timestamp
                })).reverse()
            };
        });

        // Summary stats
        const summary = {
            totalActive: liveSessions.length,
            veryActive: liveSessions.filter(s => s.isVeryActive).length,
            byStep: {
                step1: liveSessions.filter(s => s.currentStep === 1).length,
                step2: liveSessions.filter(s => s.currentStep === 2).length,
                step3: liveSessions.filter(s => s.currentStep === 3).length,
                step4: liveSessions.filter(s => s.currentStep === 4).length
            },
            byDevice: {
                mobile: liveSessions.filter(s => s.isMobile).length,
                desktop: liveSessions.filter(s => !s.isMobile).length
            },
            avgEngagementScore: liveSessions.length > 0
                ? Math.round(liveSessions.reduce((sum, s) => sum + s.engagementScore, 0) / liveSessions.length)
                : 0
        };

        res.status(200).json({
            success: true,
            message: "Live sessions fetched successfully",
            data: liveSessions,
            summary,
            timestamp: new Date().toISOString()
        });

    } catch (error) {
        console.error("Error in getLiveSessions:", error);
        res.status(500).json({ success: false, message: "Failed to fetch live sessions" });
    }
};

/**
 * Get single session details - COMPREHENSIVE DATA
 * GET /api/tracking/session/:sessionId
 * Returns EVERYTHING captured about this session
 */
export const getSessionById = async (req, res) => {
    try {
        const { sessionId } = req.params;

        const journey = await UserJourneyModel.findOne({
            'sessions.sessionId': sessionId
        })
            .populate('customerId', 'name mobile email panNumber aadhaarNumber')
            .populate('applicationId', 'applicationNumber status requestedLoanAmount approvedAmount')
            .lean();

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "Session not found"
            });
        }

        const session = journey.sessions.find(s => s.sessionId === sessionId);
        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        // Build comprehensive session data
        const sessionData = {
            // ========== IDENTIFICATION ==========
            identification: {
                visitorId: journey.visitorId,
                sessionId: session.sessionId,
                customerId: journey.customerId,
                userId: journey.userId,
                applicationId: journey.applicationId,
                mobile: journey.mobile,
                email: journey.email
            },

            // ========== SESSION TIMING ==========
            timing: {
                sessionStart: session.startTime,
                sessionEnd: session.endTime,
                sessionDuration: session.totalDuration || 0,
                firstVisitAt: journey.firstVisitAt,
                lastActivityAt: journey.lastActivityAt,
                completedAt: journey.completedAt,
                totalTimeSpent: journey.totalTimeSpent || 0,
                timePerStep: {
                    step1_basicDetails: journey.timePerStep?.step1 || 0,
                    step2_kycVerification: journey.timePerStep?.step2 || 0,
                    step3_bankDetails: journey.timePerStep?.step3 || 0,
                    step4_esignSubmit: journey.timePerStep?.step4 || 0
                }
            },

            // ========== LOCATION & DEVICE ==========
            location: {
                ip: session.location?.ip,
                country: session.location?.country,
                state: session.location?.state,
                city: session.location?.city,
                latitude: session.location?.latitude,
                longitude: session.location?.longitude
            },

            device: {
                userAgent: session.deviceInfo?.userAgent,
                browser: session.deviceInfo?.browser,
                browserVersion: session.deviceInfo?.browserVersion,
                os: session.deviceInfo?.os,
                osVersion: session.deviceInfo?.osVersion,
                platform: session.deviceInfo?.platform,
                screenResolution: session.deviceInfo?.screenResolution,
                isMobile: session.deviceInfo?.isMobile
            },

            // ========== UTM & ATTRIBUTION ==========
            attribution: {
                utm: {
                    source: journey.utm?.source,
                    medium: journey.utm?.medium,
                    campaign: journey.utm?.campaign,
                    content: journey.utm?.content,
                    term: journey.utm?.term
                },
                referrer: journey.referrer,
                landingPage: journey.landingPage,
                entrySource: journey.entrySource
            },

            // ========== JOURNEY PROGRESS ==========
            progress: {
                journeyStatus: journey.journeyStatus,
                currentStep: journey.currentStep,
                currentStepName: stepNames[journey.currentStep] || 'Unknown',
                highestStepReached: journey.highestStepReached,
                highestStepName: stepNames[journey.highestStepReached] || 'Unknown',
                stepsCompleted: journey.stepsCompleted?.map(s => ({
                    step: s.step,
                    stepName: s.stepName || stepNames[s.step],
                    completedAt: s.completedAt,
                    timeSpentSeconds: s.timeSpentSeconds
                })) || []
            },

            // ========== KYC VERIFICATION STATUS ==========
            kycProgress: {
                pan: {
                    verified: journey.kycProgress?.panVerified || false,
                    attempts: journey.kycProgress?.panAttempts || 0,
                    verifiedAt: journey.kycProgress?.panVerifiedAt,
                    verificationTime: journey.verificationFriction?.panVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.panRetriesBeforeSuccess || 0
                },
                aadhaar: {
                    verified: journey.kycProgress?.aadhaarVerified || false,
                    attempts: journey.kycProgress?.aadhaarAttempts || 0,
                    otpSentAt: journey.kycProgress?.aadhaarOtpSentAt,
                    verifiedAt: journey.kycProgress?.aadhaarVerifiedAt,
                    otpWaitTime: journey.verificationFriction?.aadhaarOtpWaitTime,
                    verificationTime: journey.verificationFriction?.aadhaarVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.aadhaarRetriesBeforeSuccess || 0,
                    otpResendCount: journey.verificationFriction?.aadhaarOtpResendCount || 0,
                    otpExpiredCount: journey.verificationFriction?.aadhaarOtpExpiredCount || 0
                },
                selfie: {
                    verified: journey.kycProgress?.selfieVerified || false,
                    attempts: journey.kycProgress?.selfieAttempts || 0,
                    verifiedAt: journey.kycProgress?.selfieVerifiedAt
                },
                bank: {
                    verified: journey.kycProgress?.bankVerified || false,
                    attempts: journey.kycProgress?.bankAttempts || 0,
                    verifiedAt: journey.kycProgress?.bankVerifiedAt,
                    verificationTime: journey.verificationFriction?.bankVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.bankRetriesBeforeSuccess || 0
                },
                esign: {
                    completed: journey.kycProgress?.esignCompleted || false,
                    attempts: journey.kycProgress?.esignAttempts || 0,
                    completedAt: journey.kycProgress?.esignCompletedAt,
                    completionTime: journey.verificationFriction?.esignTime
                }
            },

            // ========== FORM BEHAVIOR ANALYSIS ==========
            formBehavior: {
                // Loan amount changes
                loanAmountChanges: journey.formBehavior?.loanAmountChanges || 0,
                previousAmountsEntered: journey.formBehavior?.previousAmounts || [],

                // Field corrections (user typed wrong then fixed)
                fieldCorrections: journey.formBehavior?.fieldCorrections || {},

                // Copy-paste detection (potential fraud signal)
                copyPasteDetected: {
                    pan: journey.formBehavior?.pasteDetected?.pan || false,
                    aadhaar: journey.formBehavior?.pasteDetected?.aadhaar || false,
                    accountNumber: journey.formBehavior?.pasteDetected?.accountNumber || false,
                    ifsc: journey.formBehavior?.pasteDetected?.ifsc || false
                },

                // Auto-fill detection
                autoFillDetected: journey.formBehavior?.autoFillDetected || false,

                // Typing speed analysis
                avgTypingSpeedCharsPerMin: journey.formBehavior?.avgTypingSpeed,

                // Tab switching (distraction/comparison indicator)
                tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,
                totalTimeAwaySeconds: journey.formBehavior?.totalTimeAwaySeconds || 0
            },

            // ========== HESITATION ANALYSIS ==========
            hesitationPoints: journey.hesitationPoints?.map(h => ({
                step: h.step,
                stepName: stepNames[h.step] || `Step ${h.step}`,
                field: h.field,
                hesitationSeconds: h.hesitationSeconds,
                timestamp: h.timestamp
            })) || [],

            // ========== SCROLL BEHAVIOR ==========
            scrollBehavior: {
                maxScrollDepthPercent: journey.scrollBehavior?.maxScrollDepth || 0,
                scrollBackCount: journey.scrollBehavior?.scrollBackCount || 0,
                termsAndConditionsScrolled: journey.scrollBehavior?.termsScrolled || false,
                termsTimeSpentSeconds: journey.scrollBehavior?.termsTimeSpent || 0
            },

            // ========== RAGE CLICKS (FRUSTRATION) ==========
            rageClicks: {
                total: journey.totalRageClicks || 0,
                details: journey.rageClicks?.map(r => ({
                    element: r.element,
                    clickCount: r.count,
                    timestamp: r.timestamp
                })) || []
            },

            // ========== ERROR TRACKING ==========
            errors: {
                totalErrors: journey.totalErrors || 0,
                errorRecovery: {
                    totalErrors: journey.errorRecovery?.totalErrors || 0,
                    recoveredErrors: journey.errorRecovery?.recoveredErrors || 0,
                    abandonedAfterError: journey.errorRecovery?.abandonedAfterError || false,
                    mostCommonError: journey.errorRecovery?.mostCommonError
                },
                errorList: journey.errors?.map(e => ({
                    type: e.errorType,
                    message: e.errorMessage,
                    code: e.errorCode,
                    step: e.step,
                    stepName: stepNames[e.step] || `Step ${e.step}`,
                    timestamp: e.timestamp,
                    context: e.context
                })) || []
            },

            // ========== DECISION PATTERNS ==========
            decisionPatterns: {
                usedEmiCalculator: journey.decisionPatterns?.usedEmiCalculator || false,
                calculatorAmount: journey.decisionPatterns?.calculatorAmount,
                calculatorTenure: journey.decisionPatterns?.calculatorTenure,
                usedEligibilityChecker: journey.decisionPatterns?.usedEligibilityChecker || false,
                visitedFaqs: journey.decisionPatterns?.visitedFaqs || false,
                faqsViewed: journey.decisionPatterns?.faqsViewed || [],
                viewedMultipleProducts: journey.decisionPatterns?.viewedMultipleProducts || false,
                productsViewed: journey.decisionPatterns?.productsViewed || [],
                timeToDecisionMinutes: journey.decisionPatterns?.timeToDecisionMinutes
            },

            // ========== TRUST SIGNALS INTERACTION ==========
            trustInteractions: {
                clickedRbiLogo: journey.trustInteractions?.clickedRbiLogo || false,
                clickedSecurityBadge: journey.trustInteractions?.clickedSecurityBadge || false,
                viewedPrivacyPolicy: journey.trustInteractions?.viewedPrivacyPolicy || false,
                viewedTermsAndConditions: journey.trustInteractions?.viewedTerms || false,
                expandedFaq: journey.trustInteractions?.expandedFaq || false
            },

            // ========== LOAN SELECTION BEHAVIOR ==========
            loanBehavior: {
                initialRequestedAmount: journey.loanBehavior?.initialRequestedAmount,
                finalRequestedAmount: journey.loanBehavior?.finalRequestedAmount,
                amountReducedAfterRejection: journey.loanBehavior?.amountReducedAfterRejection || false,
                selectedTenure: journey.loanBehavior?.selectedTenure,
                tenureChanges: journey.loanBehavior?.tenureChanges || 0,
                viewedEmiBreakdown: journey.loanBehavior?.viewedEmiBreakdown || false
            },

            // ========== TECHNICAL ISSUES ==========
            technicalIssues: {
                slowNetworkDetected: journey.technicalIssues?.slowNetworkDetected || false,
                avgApiResponseTimeMs: journey.technicalIssues?.avgApiResponseTime,
                apiTimeouts: journey.technicalIssues?.apiTimeouts || 0,
                pageLoadTimeMs: journey.technicalIssues?.pageLoadTime,
                jsErrors: journey.technicalIssues?.jsErrors?.map(e => ({
                    message: e.message,
                    stack: e.stack,
                    timestamp: e.timestamp
                })) || []
            },

            // ========== COMEBACK ANALYSIS ==========
            comebackPattern: {
                totalVisits: journey.comebackPattern?.totalVisits || journey.totalSessions || 1,
                daysBetweenFirstAndConversion: journey.comebackPattern?.daysBetweenFirstAndConversion,
                visitDates: journey.comebackPattern?.visitDates || [],
                lastAbandonStep: journey.comebackPattern?.lastAbandonStep,
                resumedFromStep: journey.comebackPattern?.resumedFromStep,
                comebackSource: journey.comebackPattern?.comebackSource
            },

            // ========== CONVERSION DATA ==========
            conversion: {
                isConverted: journey.isConverted || false,
                conversionType: journey.conversionType,
                conversionAt: journey.conversionAt,
                loanAmountRequested: journey.loanAmount,
                approvedAmount: journey.approvedAmount
            },

            // ========== DROP-OFF ANALYSIS ==========
            dropOff: {
                dropOffStep: journey.dropOffStep,
                dropOffStepName: journey.dropOffStep ? stepNames[journey.dropOffStep] : null,
                dropOffReason: journey.dropOffReason,
                lastInteractedField: journey.lastInteractedField
            },

            // ========== OUTCOME DETAILS ==========
            outcome: {
                finalStatus: journey.outcomeDetails?.finalStatus,
                rejectionReason: journey.outcomeDetails?.rejectionReason,
                rejectionCategory: journey.outcomeDetails?.rejectionCategory,
                abandonmentReason: journey.outcomeDetails?.abandonmentReason,
                timeToOutcomeMinutes: journey.outcomeDetails?.timeToOutcomeMinutes
            },

            // ========== ENGAGEMENT METRICS ==========
            engagement: {
                engagementScore: journey.engagementScore || 0,
                fieldInteractions: Object.fromEntries(journey.fieldInteractions || new Map()),
                buttonClicks: Object.fromEntries(journey.buttonClicks || new Map())
            },

            // ========== FRAUD SIGNALS ==========
            fraudSignals: {
                isBot: journey.isBot || false,
                isSuspicious: journey.isSuspicious || false,
                suspiciousReason: journey.suspiciousReason,
                copyPasteOnSensitiveFields: (journey.formBehavior?.pasteDetected?.pan ||
                    journey.formBehavior?.pasteDetected?.aadhaar ||
                    journey.formBehavior?.pasteDetected?.accountNumber) || false,
                unusualTypingSpeed: journey.formBehavior?.avgTypingSpeed > 500, // Too fast
                multipleTabSwitches: (journey.formBehavior?.tabSwitchCount || 0) > 10
            },

            // ========== ALL SESSION EVENTS (TIMELINE) ==========
            eventTimeline: session.events?.map(e => ({
                id: e._id,
                eventType: e.eventType,
                timestamp: e.timestamp,
                step: e.stepNumber,
                stepName: e.stepName || stepNames[e.stepNumber] || null,
                timeSpentSeconds: e.timeSpentSeconds,
                errorMessage: e.errorMessage,
                errorCode: e.errorCode,
                data: e.eventData
            })) || [],

            // ========== RAW DATA (for debugging) ==========
            _raw: {
                totalSessions: journey.totalSessions,
                allSessionIds: journey.sessions?.map(s => s.sessionId) || [],
                createdAt: journey.createdAt,
                updatedAt: journey.updatedAt
            }
        };

        res.status(200).json({
            success: true,
            message: "Session details fetched successfully",
            data: sessionData
        });

    } catch (error) {
        console.error("Error in getSessionById:", error);
        res.status(500).json({ success: false, message: "Failed to fetch session details" });
    }
};

/**
 * Get journey by customer ID - COMPREHENSIVE DATA
 * GET /api/tracking/journey/customer/:customerId
 * Returns all journeys for a customer with full detailed data
 */
export const getJourneyByCustomerId = async (req, res) => {
    try {
        const { customerId } = req.params;

        if (!isValidObjectId(customerId)) {
            return res.status(400).json({ success: false, message: "Invalid customerId format" });
        }

        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        const journeys = await UserJourneyModel.find({ customerId })
            .populate('applicationId', 'applicationNumber status requestedLoanAmount approvedAmount')
            .sort({ createdAt: -1 })
            .lean();

        if (!journeys.length) {
            return res.status(404).json({
                success: false,
                message: "No journeys found for this customer"
            });
        }

        // Transform each journey to comprehensive format
        const transformedJourneys = journeys.map(journey => {
            const latestSession = journey.sessions?.[journey.sessions.length - 1];

            return {
                // Identification
                identification: {
                    visitorId: journey.visitorId,
                    customerId: journey.customerId,
                    applicationId: journey.applicationId,
                    mobile: journey.mobile,
                    email: journey.email,
                    totalSessions: journey.totalSessions || 0
                },

                // Timing
                timing: {
                    firstVisitAt: journey.firstVisitAt,
                    lastActivityAt: journey.lastActivityAt,
                    completedAt: journey.completedAt,
                    totalTimeSpent: journey.totalTimeSpent || 0,
                    timePerStep: journey.timePerStep
                },

                // Location & Device
                location: latestSession?.location || {},
                device: latestSession?.deviceInfo || {},

                // Attribution
                attribution: {
                    utm: journey.utm || {},
                    referrer: journey.referrer,
                    landingPage: journey.landingPage,
                    entrySource: journey.entrySource
                },

                // Progress
                progress: {
                    journeyStatus: journey.journeyStatus,
                    currentStep: journey.currentStep,
                    currentStepName: stepNames[journey.currentStep] || 'Unknown',
                    highestStepReached: journey.highestStepReached,
                    highestStepName: stepNames[journey.highestStepReached] || 'Unknown',
                    stepsCompleted: journey.stepsCompleted || []
                },

                // KYC Progress
                kycProgress: {
                    pan: {
                        verified: journey.kycProgress?.panVerified || false,
                        attempts: journey.kycProgress?.panAttempts || 0,
                        verifiedAt: journey.kycProgress?.panVerifiedAt
                    },
                    aadhaar: {
                        verified: journey.kycProgress?.aadhaarVerified || false,
                        attempts: journey.kycProgress?.aadhaarAttempts || 0,
                        verifiedAt: journey.kycProgress?.aadhaarVerifiedAt
                    },
                    selfie: {
                        verified: journey.kycProgress?.selfieVerified || false,
                        attempts: journey.kycProgress?.selfieAttempts || 0
                    },
                    bank: {
                        verified: journey.kycProgress?.bankVerified || false,
                        attempts: journey.kycProgress?.bankAttempts || 0,
                        verifiedAt: journey.kycProgress?.bankVerifiedAt
                    },
                    esign: {
                        completed: journey.kycProgress?.esignCompleted || false,
                        attempts: journey.kycProgress?.esignAttempts || 0
                    }
                },

                // Form Behavior
                formBehavior: {
                    loanAmountChanges: journey.formBehavior?.loanAmountChanges || 0,
                    fieldCorrections: journey.formBehavior?.fieldCorrections || {},
                    copyPasteDetected: journey.formBehavior?.pasteDetected || {},
                    autoFillDetected: journey.formBehavior?.autoFillDetected || false,
                    avgTypingSpeed: journey.formBehavior?.avgTypingSpeed,
                    tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,
                    totalTimeAway: journey.formBehavior?.totalTimeAwaySeconds || 0
                },

                // Behavior Analysis
                hesitationPoints: journey.hesitationPoints || [],
                scrollBehavior: journey.scrollBehavior || {},
                rageClicks: {
                    total: journey.totalRageClicks || 0,
                    details: journey.rageClicks || []
                },

                // Errors
                errors: {
                    total: journey.totalErrors || 0,
                    list: journey.errors || [],
                    recovery: journey.errorRecovery || {}
                },

                // Decision Patterns
                decisionPatterns: journey.decisionPatterns || {},
                trustInteractions: journey.trustInteractions || {},
                loanBehavior: journey.loanBehavior || {},

                // Technical
                technicalIssues: journey.technicalIssues || {},
                comebackPattern: journey.comebackPattern || {},

                // Conversion
                conversion: {
                    isConverted: journey.isConverted || false,
                    conversionType: journey.conversionType,
                    conversionAt: journey.conversionAt,
                    loanAmount: journey.loanAmount,
                    approvedAmount: journey.approvedAmount
                },

                // Drop-off
                dropOff: {
                    step: journey.dropOffStep,
                    stepName: journey.dropOffStep ? stepNames[journey.dropOffStep] : null,
                    reason: journey.dropOffReason,
                    lastField: journey.lastInteractedField
                },

                // Outcome
                outcome: journey.outcomeDetails || {},

                // Engagement
                engagement: {
                    score: journey.engagementScore || 0,
                    fieldInteractions: Object.fromEntries(journey.fieldInteractions || new Map()),
                    buttonClicks: Object.fromEntries(journey.buttonClicks || new Map())
                },

                // Fraud Signals
                fraudSignals: {
                    isBot: journey.isBot || false,
                    isSuspicious: journey.isSuspicious || false,
                    suspiciousReason: journey.suspiciousReason
                },

                // Sessions Summary
                sessions: journey.sessions?.map(s => ({
                    sessionId: s.sessionId,
                    startTime: s.startTime,
                    endTime: s.endTime,
                    duration: s.totalDuration,
                    eventsCount: s.events?.length || 0
                })) || [],

                // Event Timeline (all sessions)
                eventTimeline: journey.sessions?.flatMap(s =>
                    (s.events || []).map(e => ({
                        sessionId: s.sessionId,
                        eventType: e.eventType,
                        timestamp: e.timestamp,
                        step: e.stepNumber,
                        data: e.eventData
                    }))
                ).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp)) || [],

                // Metadata
                _meta: {
                    journeyId: journey._id,
                    createdAt: journey.createdAt,
                    updatedAt: journey.updatedAt
                }
            };
        });

        // Summary for this customer
        const summary = {
            totalJourneys: journeys.length,
            convertedJourneys: journeys.filter(j => j.isConverted).length,
            abandonedJourneys: journeys.filter(j => j.journeyStatus === 'ABANDONED').length,
            totalTimeSpent: journeys.reduce((sum, j) => sum + (j.totalTimeSpent || 0), 0),
            totalSessions: journeys.reduce((sum, j) => sum + (j.totalSessions || 0), 0),
            firstVisit: journeys[journeys.length - 1]?.firstVisitAt,
            lastVisit: journeys[0]?.lastActivityAt
        };

        res.status(200).json({
            success: true,
            message: "Customer journeys fetched successfully",
            data: transformedJourneys,
            summary
        });

    } catch (error) {
        console.error("Error in getJourneyByCustomerId:", error);
        res.status(500).json({ success: false, message: "Failed to fetch customer journeys" });
    }
};

/**
 * Get journey by application ID - COMPREHENSIVE DATA
 * GET /api/tracking/journey/application/:applicationId
 * Returns full journey data for a loan application
 */
export const getJourneyByApplicationId = async (req, res) => {
    try {
        const { applicationId } = req.params;

        if (!isValidObjectId(applicationId)) {
            return res.status(400).json({ success: false, message: "Invalid applicationId format" });
        }

        const stepNames = ['', 'Basic Details', 'KYC Verification', 'Bank Details', 'E-Sign & Submit'];

        const journey = await UserJourneyModel.findOne({ applicationId })
            .populate('customerId', 'name mobile email panNumber')
            .populate('applicationId', 'applicationNumber status requestedLoanAmount approvedAmount tenure')
            .lean();

        if (!journey) {
            return res.status(404).json({
                success: false,
                message: "No journey found for this application"
            });
        }

        const latestSession = journey.sessions?.[journey.sessions.length - 1];

        // Build comprehensive journey data (same structure as getJourney)
        const journeyData = {
            // Identification
            identification: {
                visitorId: journey.visitorId,
                customerId: journey.customerId,
                applicationId: journey.applicationId,
                mobile: journey.mobile,
                email: journey.email,
                totalSessions: journey.totalSessions || 0
            },

            // Timing
            timing: {
                firstVisitAt: journey.firstVisitAt,
                lastActivityAt: journey.lastActivityAt,
                completedAt: journey.completedAt,
                totalTimeSpent: journey.totalTimeSpent || 0,
                timePerStep: {
                    step1_basicDetails: journey.timePerStep?.step1 || 0,
                    step2_kycVerification: journey.timePerStep?.step2 || 0,
                    step3_bankDetails: journey.timePerStep?.step3 || 0,
                    step4_esignSubmit: journey.timePerStep?.step4 || 0
                }
            },

            // Location & Device
            location: {
                ip: latestSession?.location?.ip,
                country: latestSession?.location?.country,
                state: latestSession?.location?.state,
                city: latestSession?.location?.city,
                latitude: latestSession?.location?.latitude,
                longitude: latestSession?.location?.longitude
            },

            device: {
                userAgent: latestSession?.deviceInfo?.userAgent,
                browser: latestSession?.deviceInfo?.browser,
                browserVersion: latestSession?.deviceInfo?.browserVersion,
                os: latestSession?.deviceInfo?.os,
                osVersion: latestSession?.deviceInfo?.osVersion,
                platform: latestSession?.deviceInfo?.platform,
                screenResolution: latestSession?.deviceInfo?.screenResolution,
                isMobile: latestSession?.deviceInfo?.isMobile
            },

            // Attribution
            attribution: {
                utm: {
                    source: journey.utm?.source,
                    medium: journey.utm?.medium,
                    campaign: journey.utm?.campaign,
                    content: journey.utm?.content,
                    term: journey.utm?.term
                },
                referrer: journey.referrer,
                landingPage: journey.landingPage,
                entrySource: journey.entrySource
            },

            // Progress
            progress: {
                journeyStatus: journey.journeyStatus,
                currentStep: journey.currentStep,
                currentStepName: stepNames[journey.currentStep] || 'Unknown',
                highestStepReached: journey.highestStepReached,
                highestStepName: stepNames[journey.highestStepReached] || 'Unknown',
                stepsCompleted: journey.stepsCompleted?.map(s => ({
                    step: s.step,
                    stepName: s.stepName || stepNames[s.step],
                    completedAt: s.completedAt,
                    timeSpentSeconds: s.timeSpentSeconds
                })) || []
            },

            // KYC Progress (detailed)
            kycProgress: {
                pan: {
                    verified: journey.kycProgress?.panVerified || false,
                    attempts: journey.kycProgress?.panAttempts || 0,
                    verifiedAt: journey.kycProgress?.panVerifiedAt,
                    verificationTime: journey.verificationFriction?.panVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.panRetriesBeforeSuccess || 0
                },
                aadhaar: {
                    verified: journey.kycProgress?.aadhaarVerified || false,
                    attempts: journey.kycProgress?.aadhaarAttempts || 0,
                    otpSentAt: journey.kycProgress?.aadhaarOtpSentAt,
                    verifiedAt: journey.kycProgress?.aadhaarVerifiedAt,
                    otpWaitTime: journey.verificationFriction?.aadhaarOtpWaitTime,
                    verificationTime: journey.verificationFriction?.aadhaarVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.aadhaarRetriesBeforeSuccess || 0,
                    otpResendCount: journey.verificationFriction?.aadhaarOtpResendCount || 0,
                    otpExpiredCount: journey.verificationFriction?.aadhaarOtpExpiredCount || 0
                },
                selfie: {
                    verified: journey.kycProgress?.selfieVerified || false,
                    attempts: journey.kycProgress?.selfieAttempts || 0,
                    verifiedAt: journey.kycProgress?.selfieVerifiedAt
                },
                bank: {
                    verified: journey.kycProgress?.bankVerified || false,
                    attempts: journey.kycProgress?.bankAttempts || 0,
                    verifiedAt: journey.kycProgress?.bankVerifiedAt,
                    verificationTime: journey.verificationFriction?.bankVerificationTime,
                    retriesBeforeSuccess: journey.verificationFriction?.bankRetriesBeforeSuccess || 0
                },
                esign: {
                    completed: journey.kycProgress?.esignCompleted || false,
                    attempts: journey.kycProgress?.esignAttempts || 0,
                    completedAt: journey.kycProgress?.esignCompletedAt,
                    completionTime: journey.verificationFriction?.esignTime
                }
            },

            // Form Behavior
            formBehavior: {
                loanAmountChanges: journey.formBehavior?.loanAmountChanges || 0,
                previousAmountsEntered: journey.formBehavior?.previousAmounts || [],
                fieldCorrections: journey.formBehavior?.fieldCorrections || {},
                copyPasteDetected: {
                    pan: journey.formBehavior?.pasteDetected?.pan || false,
                    aadhaar: journey.formBehavior?.pasteDetected?.aadhaar || false,
                    accountNumber: journey.formBehavior?.pasteDetected?.accountNumber || false,
                    ifsc: journey.formBehavior?.pasteDetected?.ifsc || false
                },
                autoFillDetected: journey.formBehavior?.autoFillDetected || false,
                avgTypingSpeedCharsPerMin: journey.formBehavior?.avgTypingSpeed,
                tabSwitchCount: journey.formBehavior?.tabSwitchCount || 0,
                totalTimeAwaySeconds: journey.formBehavior?.totalTimeAwaySeconds || 0
            },

            // Behavior Analysis
            hesitationPoints: journey.hesitationPoints?.map(h => ({
                step: h.step,
                stepName: stepNames[h.step] || `Step ${h.step}`,
                field: h.field,
                hesitationSeconds: h.hesitationSeconds,
                timestamp: h.timestamp
            })) || [],

            scrollBehavior: {
                maxScrollDepthPercent: journey.scrollBehavior?.maxScrollDepth || 0,
                scrollBackCount: journey.scrollBehavior?.scrollBackCount || 0,
                termsAndConditionsScrolled: journey.scrollBehavior?.termsScrolled || false,
                termsTimeSpentSeconds: journey.scrollBehavior?.termsTimeSpent || 0
            },

            rageClicks: {
                total: journey.totalRageClicks || 0,
                details: journey.rageClicks?.map(r => ({
                    element: r.element,
                    clickCount: r.count,
                    timestamp: r.timestamp
                })) || []
            },

            // Errors
            errors: {
                totalErrors: journey.totalErrors || 0,
                errorRecovery: {
                    totalErrors: journey.errorRecovery?.totalErrors || 0,
                    recoveredErrors: journey.errorRecovery?.recoveredErrors || 0,
                    abandonedAfterError: journey.errorRecovery?.abandonedAfterError || false,
                    mostCommonError: journey.errorRecovery?.mostCommonError
                },
                errorList: journey.errors?.map(e => ({
                    type: e.errorType,
                    message: e.errorMessage,
                    code: e.errorCode,
                    step: e.step,
                    stepName: stepNames[e.step] || `Step ${e.step}`,
                    timestamp: e.timestamp,
                    context: e.context
                })) || []
            },

            // Decision Patterns
            decisionPatterns: {
                usedEmiCalculator: journey.decisionPatterns?.usedEmiCalculator || false,
                calculatorAmount: journey.decisionPatterns?.calculatorAmount,
                calculatorTenure: journey.decisionPatterns?.calculatorTenure,
                usedEligibilityChecker: journey.decisionPatterns?.usedEligibilityChecker || false,
                visitedFaqs: journey.decisionPatterns?.visitedFaqs || false,
                faqsViewed: journey.decisionPatterns?.faqsViewed || [],
                viewedMultipleProducts: journey.decisionPatterns?.viewedMultipleProducts || false,
                productsViewed: journey.decisionPatterns?.productsViewed || [],
                timeToDecisionMinutes: journey.decisionPatterns?.timeToDecisionMinutes
            },

            trustInteractions: {
                clickedRbiLogo: journey.trustInteractions?.clickedRbiLogo || false,
                clickedSecurityBadge: journey.trustInteractions?.clickedSecurityBadge || false,
                viewedPrivacyPolicy: journey.trustInteractions?.viewedPrivacyPolicy || false,
                viewedTermsAndConditions: journey.trustInteractions?.viewedTerms || false,
                expandedFaq: journey.trustInteractions?.expandedFaq || false
            },

            // Loan Behavior
            loanBehavior: {
                initialRequestedAmount: journey.loanBehavior?.initialRequestedAmount,
                finalRequestedAmount: journey.loanBehavior?.finalRequestedAmount,
                amountReducedAfterRejection: journey.loanBehavior?.amountReducedAfterRejection || false,
                selectedTenure: journey.loanBehavior?.selectedTenure,
                tenureChanges: journey.loanBehavior?.tenureChanges || 0,
                viewedEmiBreakdown: journey.loanBehavior?.viewedEmiBreakdown || false
            },

            // Technical Issues
            technicalIssues: {
                slowNetworkDetected: journey.technicalIssues?.slowNetworkDetected || false,
                avgApiResponseTimeMs: journey.technicalIssues?.avgApiResponseTime,
                apiTimeouts: journey.technicalIssues?.apiTimeouts || 0,
                pageLoadTimeMs: journey.technicalIssues?.pageLoadTime,
                jsErrors: journey.technicalIssues?.jsErrors || []
            },

            // Comeback Pattern
            comebackPattern: {
                totalVisits: journey.comebackPattern?.totalVisits || journey.totalSessions || 1,
                daysBetweenFirstAndConversion: journey.comebackPattern?.daysBetweenFirstAndConversion,
                visitDates: journey.comebackPattern?.visitDates || [],
                lastAbandonStep: journey.comebackPattern?.lastAbandonStep,
                resumedFromStep: journey.comebackPattern?.resumedFromStep,
                comebackSource: journey.comebackPattern?.comebackSource
            },

            // Conversion
            conversion: {
                isConverted: journey.isConverted || false,
                conversionType: journey.conversionType,
                conversionAt: journey.conversionAt,
                loanAmountRequested: journey.loanAmount,
                approvedAmount: journey.approvedAmount
            },

            // Drop-off
            dropOff: {
                dropOffStep: journey.dropOffStep,
                dropOffStepName: journey.dropOffStep ? stepNames[journey.dropOffStep] : null,
                dropOffReason: journey.dropOffReason,
                lastInteractedField: journey.lastInteractedField
            },

            // Outcome
            outcome: {
                finalStatus: journey.outcomeDetails?.finalStatus,
                rejectionReason: journey.outcomeDetails?.rejectionReason,
                rejectionCategory: journey.outcomeDetails?.rejectionCategory,
                abandonmentReason: journey.outcomeDetails?.abandonmentReason,
                timeToOutcomeMinutes: journey.outcomeDetails?.timeToOutcomeMinutes
            },

            // Engagement
            engagement: {
                engagementScore: journey.engagementScore || 0,
                fieldInteractions: Object.fromEntries(journey.fieldInteractions || new Map()),
                buttonClicks: Object.fromEntries(journey.buttonClicks || new Map())
            },

            // Fraud Signals
            fraudSignals: {
                isBot: journey.isBot || false,
                isSuspicious: journey.isSuspicious || false,
                suspiciousReason: journey.suspiciousReason,
                copyPasteOnSensitiveFields: (journey.formBehavior?.pasteDetected?.pan ||
                    journey.formBehavior?.pasteDetected?.aadhaar ||
                    journey.formBehavior?.pasteDetected?.accountNumber) || false,
                unusualTypingSpeed: journey.formBehavior?.avgTypingSpeed > 500,
                multipleTabSwitches: (journey.formBehavior?.tabSwitchCount || 0) > 10
            },

            // Sessions
            sessions: journey.sessions?.map(s => ({
                sessionId: s.sessionId,
                startTime: s.startTime,
                endTime: s.endTime,
                duration: s.totalDuration || 0,
                isCompleted: s.isCompleted || false,
                lastStep: s.lastStep,
                device: s.deviceInfo?.platform,
                browser: s.deviceInfo?.browser,
                location: {
                    ip: s.location?.ip,
                    city: s.location?.city,
                    country: s.location?.country
                },
                eventsCount: s.events?.length || 0
            })) || [],

            // Event Timeline (all sessions)
            eventTimeline: journey.sessions?.flatMap(s =>
                (s.events || []).map(e => ({
                    sessionId: s.sessionId,
                    eventType: e.eventType,
                    timestamp: e.timestamp,
                    step: e.stepNumber,
                    stepName: e.stepName || stepNames[e.stepNumber] || null,
                    timeSpentSeconds: e.timeSpentSeconds,
                    errorMessage: e.errorMessage,
                    errorCode: e.errorCode,
                    data: e.eventData
                }))
            ).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp)) || [],

            // Metadata
            _meta: {
                journeyId: journey._id,
                createdAt: journey.createdAt,
                updatedAt: journey.updatedAt
            }
        };

        res.status(200).json({
            success: true,
            message: "Application journey fetched successfully",
            data: journeyData
        });

    } catch (error) {
        console.error("Error in getJourneyByApplicationId:", error);
        res.status(500).json({ success: false, message: "Failed to fetch application journey" });
    }
};

/**
 * Get UTM performance metrics
 * GET /api/tracking/utm-performance
 */
export const getUTMPerformance = async (req, res) => {
    try {
        const { dateFrom, dateTo } = req.query;

        const matchStage = {};

        if (dateFrom || dateTo) {
            matchStage.createdAt = {};
            if (dateFrom) matchStage.createdAt.$gte = new Date(dateFrom);
            if (dateTo) matchStage.createdAt.$lte = new Date(dateTo);
        }

        const utmPerformance = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: {
                        source: { $ifNull: ['$utm.source', 'direct'] },
                        medium: { $ifNull: ['$utm.medium', 'none'] },
                        campaign: { $ifNull: ['$utm.campaign', 'none'] }
                    },
                    visitors: { $sum: 1 },
                    conversions: { $sum: { $cond: ['$isConverted', 1, 0] } },
                    totalTimeSpent: { $sum: '$totalTimeSpent' },
                    totalLoanAmount: { $sum: { $cond: ['$isConverted', '$loanAmount', 0] } },
                    dropOffs: { $sum: { $cond: [{ $eq: ['$journeyStatus', 'ABANDONED'] }, 1, 0] } }
                }
            },
            { $sort: { visitors: -1 } }
        ]);

        const performanceData = utmPerformance.map(item => ({
            source: item._id.source,
            medium: item._id.medium,
            campaign: item._id.campaign,
            visitors: item.visitors,
            conversions: item.conversions,
            conversionRate: item.visitors > 0 ? Math.round((item.conversions / item.visitors) * 100) : 0,
            avgTimeToConvert: item.conversions > 0 ? Math.round(item.totalTimeSpent / item.conversions) : 0,
            dropOffRate: item.visitors > 0 ? Math.round((item.dropOffs / item.visitors) * 100) : 0,
            revenue: item.totalLoanAmount,
            costPerAcquisition: null // Would need ad spend data
        }));

        res.status(200).json({
            success: true,
            message: "UTM performance data fetched successfully",
            data: performanceData
        });

    } catch (error) {
        console.error("Error in getUTMPerformance:", error);
        res.status(500).json({ success: false, message: "Failed to fetch UTM performance data" });
    }
};

/**
 * Get KYC friction metrics
 * GET /api/tracking/kyc-friction
 */
export const getKYCFrictionMetrics = async (req, res) => {
    try {
        const { dateFrom, dateTo } = req.query;

        const matchStage = {};

        if (dateFrom || dateTo) {
            matchStage.createdAt = {};
            if (dateFrom) matchStage.createdAt.$gte = new Date(dateFrom);
            if (dateTo) matchStage.createdAt.$lte = new Date(dateTo);
        }

        const kycMetrics = await UserJourneyModel.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: null,
                    // PAN metrics
                    panAttempts: { $sum: '$kycProgress.panAttempts' },
                    panVerified: { $sum: { $cond: ['$kycProgress.panVerified', 1, 0] } },
                    panTotalTime: { $sum: { $cond: ['$kycProgress.panVerified', '$verificationFriction.panVerificationTime', 0] } },
                    panRetries: { $sum: '$verificationFriction.panRetriesBeforeSuccess' },

                    // Aadhaar metrics
                    aadhaarAttempts: { $sum: '$kycProgress.aadhaarAttempts' },
                    aadhaarVerified: { $sum: { $cond: ['$kycProgress.aadhaarVerified', 1, 0] } },
                    aadhaarTotalTime: { $sum: { $cond: ['$kycProgress.aadhaarVerified', '$verificationFriction.aadhaarVerificationTime', 0] } },
                    aadhaarRetries: { $sum: '$verificationFriction.aadhaarRetriesBeforeSuccess' },
                    aadhaarOtpResends: { $sum: '$verificationFriction.aadhaarOtpResendCount' },

                    // Bank metrics
                    bankAttempts: { $sum: '$kycProgress.bankAttempts' },
                    bankVerified: { $sum: { $cond: ['$kycProgress.bankVerified', 1, 0] } },
                    bankTotalTime: { $sum: { $cond: ['$kycProgress.bankVerified', '$verificationFriction.bankVerificationTime', 0] } },
                    bankRetries: { $sum: '$verificationFriction.bankRetriesBeforeSuccess' },

                    // E-Sign metrics
                    esignAttempts: { $sum: '$kycProgress.esignAttempts' },
                    esignCompleted: { $sum: { $cond: ['$kycProgress.esignCompleted', 1, 0] } },
                    esignTotalTime: { $sum: { $cond: ['$kycProgress.esignCompleted', '$verificationFriction.esignTime', 0] } },

                    // Selfie metrics
                    selfieAttempts: { $sum: '$kycProgress.selfieAttempts' },
                    selfieVerified: { $sum: { $cond: ['$kycProgress.selfieVerified', 1, 0] } }
                }
            }
        ]);

        const metrics = kycMetrics[0] || {};

        // Build verification type breakdown
        const byVerificationType = [
            {
                type: 'PAN',
                attempts: metrics.panAttempts || 0,
                failures: (metrics.panAttempts || 0) - (metrics.panVerified || 0),
                successRate: metrics.panAttempts > 0 ? Math.round((metrics.panVerified / metrics.panAttempts) * 100) : 0,
                avgRetries: metrics.panVerified > 0 ? Math.round((metrics.panRetries || 0) / metrics.panVerified * 10) / 10 : 0,
                avgCompletionTime: metrics.panVerified > 0 ? Math.round(metrics.panTotalTime / metrics.panVerified) : 0,
                topFailureReasons: [
                    { reason: 'Invalid PAN format', count: 0, percentage: 0 },
                    { reason: 'PAN not found', count: 0, percentage: 0 }
                ]
            },
            {
                type: 'Aadhaar',
                attempts: metrics.aadhaarAttempts || 0,
                failures: (metrics.aadhaarAttempts || 0) - (metrics.aadhaarVerified || 0),
                successRate: metrics.aadhaarAttempts > 0 ? Math.round((metrics.aadhaarVerified / metrics.aadhaarAttempts) * 100) : 0,
                avgRetries: metrics.aadhaarVerified > 0 ? Math.round((metrics.aadhaarRetries || 0) / metrics.aadhaarVerified * 10) / 10 : 0,
                avgCompletionTime: metrics.aadhaarVerified > 0 ? Math.round(metrics.aadhaarTotalTime / metrics.aadhaarVerified) : 0,
                topFailureReasons: [
                    { reason: 'OTP expired', count: metrics.aadhaarOtpResends || 0, percentage: 0 },
                    { reason: 'Invalid OTP', count: 0, percentage: 0 }
                ]
            },
            {
                type: 'Bank Account',
                attempts: metrics.bankAttempts || 0,
                failures: (metrics.bankAttempts || 0) - (metrics.bankVerified || 0),
                successRate: metrics.bankAttempts > 0 ? Math.round((metrics.bankVerified / metrics.bankAttempts) * 100) : 0,
                avgRetries: metrics.bankVerified > 0 ? Math.round((metrics.bankRetries || 0) / metrics.bankVerified * 10) / 10 : 0,
                avgCompletionTime: metrics.bankVerified > 0 ? Math.round(metrics.bankTotalTime / metrics.bankVerified) : 0,
                topFailureReasons: [
                    { reason: 'Invalid IFSC', count: 0, percentage: 0 },
                    { reason: 'Account not found', count: 0, percentage: 0 }
                ]
            },
            {
                type: 'E-Sign',
                attempts: metrics.esignAttempts || 0,
                failures: (metrics.esignAttempts || 0) - (metrics.esignCompleted || 0),
                successRate: metrics.esignAttempts > 0 ? Math.round((metrics.esignCompleted / metrics.esignAttempts) * 100) : 0,
                avgRetries: 0,
                avgCompletionTime: metrics.esignCompleted > 0 ? Math.round(metrics.esignTotalTime / metrics.esignCompleted) : 0,
                topFailureReasons: [
                    { reason: 'Session timeout', count: 0, percentage: 0 }
                ]
            },
            {
                type: 'Selfie',
                attempts: metrics.selfieAttempts || 0,
                failures: (metrics.selfieAttempts || 0) - (metrics.selfieVerified || 0),
                successRate: metrics.selfieAttempts > 0 ? Math.round((metrics.selfieVerified / metrics.selfieAttempts) * 100) : 0,
                avgRetries: 0,
                avgCompletionTime: 0,
                topFailureReasons: [
                    { reason: 'Poor lighting', count: 0, percentage: 0 },
                    { reason: 'Face not detected', count: 0, percentage: 0 }
                ]
            }
        ];

        const totalAttempts = byVerificationType.reduce((sum, v) => sum + v.attempts, 0);
        const totalSuccesses = byVerificationType.reduce((sum, v) => sum + (v.attempts - v.failures), 0);

        res.status(200).json({
            success: true,
            message: "KYC friction metrics fetched successfully",
            data: {
                totalAttempts,
                successRate: totalAttempts > 0 ? Math.round((totalSuccesses / totalAttempts) * 100) : 0,
                failedAttempts: totalAttempts - totalSuccesses,
                avgCompletionTime: Math.round(byVerificationType.reduce((sum, v) => sum + v.avgCompletionTime, 0) / byVerificationType.length),
                byVerificationType
            }
        });

    } catch (error) {
        console.error("Error in getKYCFrictionMetrics:", error);
        res.status(500).json({ success: false, message: "Failed to fetch KYC friction metrics" });
    }
};

/**
 * Get real-time stats for dashboard widget
 * GET /api/tracking/realtime-stats
 */
export const getRealTimeStats = async (req, res) => {
    try {
        const now = new Date();
        const fifteenMinutesAgo = new Date(now - 15 * 60 * 1000);
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const [activeVisitors, todayStats] = await Promise.all([
            // Active visitors (last 15 min)
            UserJourneyModel.countDocuments({
                lastActivityAt: { $gte: fifteenMinutesAgo },
                journeyStatus: { $in: ['STARTED', 'IN_PROGRESS'] }
            }),

            // Today's stats
            UserJourneyModel.aggregate([
                { $match: { createdAt: { $gte: startOfToday } } },
                {
                    $group: {
                        _id: null,
                        todayVisitors: { $sum: 1 },
                        todayConversions: { $sum: { $cond: ['$isConverted', 1, 0] } },
                        todayDropOffs: { $sum: { $cond: [{ $eq: ['$journeyStatus', 'ABANDONED'] }, 1, 0] } },
                        totalSessionDuration: { $sum: '$totalTimeSpent' }
                    }
                }
            ])
        ]);

        const stats = todayStats[0] || {
            todayVisitors: 0,
            todayConversions: 0,
            todayDropOffs: 0,
            totalSessionDuration: 0
        };

        res.status(200).json({
            success: true,
            message: "Real-time stats fetched successfully",
            data: {
                activeVisitors,
                todayVisitors: stats.todayVisitors,
                todayConversions: stats.todayConversions,
                todayDropOffs: stats.todayDropOffs,
                conversionRate: stats.todayVisitors > 0
                    ? Math.round((stats.todayConversions / stats.todayVisitors) * 100)
                    : 0,
                avgSessionDuration: stats.todayVisitors > 0
                    ? Math.round(stats.totalSessionDuration / stats.todayVisitors)
                    : 0
            }
        });

    } catch (error) {
        console.error("Error in getRealTimeStats:", error);
        res.status(500).json({ success: false, message: "Failed to fetch real-time stats" });
    }
};





export const getAllTracking = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        const { customerId, deviceId, type, startDate, endDate } = req.query;

        const matchStage = {};
        if (customerId) {
            if (!isValidObjectId(customerId)) {
                return res.status(400).json({ success: false, message: "Invalid customerId format" });
            }
            matchStage.customerId = new mongoose.Types.ObjectId(customerId);
        }
        if (deviceId) matchStage.deviceId = deviceId;
        if (type) matchStage.type = type;
        if (startDate || endDate) {
            matchStage.createdAt = {};
            if (startDate) matchStage.createdAt.$gte = new Date(startDate);
            if (endDate) matchStage.createdAt.$lte = new Date(endDate);
        }

        const pipeline = [
            { $match: matchStage },
            { $sort: { createdAt: -1 } },
            {
                $group: {
                    _id: "$customerId",
                    latestRecord: { $first: "$$ROOT" },
                },
            },
            { $replaceRoot: { newRoot: "$latestRecord" } },
            { $sort: { createdAt: -1 } },
        ];

        const countPipeline = [...pipeline, { $count: "total" }];
        const dataPipeline = [...pipeline, { $skip: skip }, { $limit: limit }];

        const [countResult, records] = await Promise.all([
            AgentTrackingModel.aggregate(countPipeline),
            AgentTrackingModel.aggregate(dataPipeline),
        ]);

        const total = countResult[0]?.total || 0;

        // Populate customerId after aggregation
        await AgentTrackingModel.populate(records, {
            path: "customerId",
            select: "fullName mobile",
        });

        return res.status(200).json({
            success: true,
            message: "Agent tracking records fetched successfully",
            data: records,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error("[AgentTracking] GetAll error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to fetch agent tracking records" });
    }
};

// GET /agent/customer/:customerId — get all tracking records for a specific customer
export const getTrackingByCustomerId = async (req, res) => {
    try {
        const { customerId } = req.params;

        if (!isValidObjectId(customerId)) {
            return res.status(400).json({ success: false, message: "Invalid customerId format" });
        }

        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        const filter = { customerId: new mongoose.Types.ObjectId(customerId) };

        const { type, startDate, endDate } = req.query;
        if (type) filter.type = type;
        if (startDate || endDate) {
            filter.createdAt = {};
            if (startDate) filter.createdAt.$gte = new Date(startDate);
            if (endDate) filter.createdAt.$lte = new Date(endDate);
        }

        const [records, total] = await Promise.all([
            AgentTrackingModel.find(filter)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .populate("customerId", "fullName mobile")
                .lean(),
            AgentTrackingModel.countDocuments(filter),
        ]);

        return res.status(200).json({
            success: true,
            message: "Customer tracking records fetched successfully",
            data: records,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error("[AgentTracking] GetByCustomerId error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to fetch customer tracking records" });
    }
};

// GET /agent/:id — get single tracking record by ID
export const getTrackingById = async (req, res) => {
    try {
        const { id } = req.params;

        if (!isValidObjectId(id)) {
            return res.status(400).json({ success: false, message: "Invalid tracking record ID format" });
        }

        const record = await AgentTrackingModel.findById(id)
            .populate("customerId", "fullName mobile email")
            .lean();

        if (!record) {
            return res.status(404).json({ success: false, message: "Tracking record not found" });
        }

        return res.status(200).json({ success: true, message: "Tracking record fetched successfully", data: record });
    } catch (error) {
        console.error("[AgentTracking] GetById error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to fetch tracking record" });
    }
};


//get all fraud check records for a customer
export const agentFraudChecks = async (req, res) => {
    try {
        const { customerId } = req.params;
        if (!customerId) {
            return res.status(400).json({ success: false, message: "customerId required" });
        }
        if (!isValidObjectId(customerId)) {
            return res.status(400).json({ success: false, message: "Invalid customerId format" });
        }

        const fraudChecks = await FraudCheckModel.find({ customerId })
            .sort({ checkedAt: -1 })
            .limit(10)
            .populate("applicationId", "applicationNumber status")
            .lean();

        if (!fraudChecks || fraudChecks.length === 0) {
            return res.status(200).json({
                success: true,
                data: [],
                message: "No fraud check records found for this customer",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Fraud check records fetched successfully",
            count: fraudChecks.length,
            data: fraudChecks,
        });
    } catch (error) {
        console.error("[AgentFraudChecks] Error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to fetch fraud check records" });
    }
};

// GET /agent/report — aggregated agent tracking report
export const getAgentTrackingReport = async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        const dateFilter = {};
        if (startDate || endDate) {
            dateFilter.createdAt = {};
            if (startDate) dateFilter.createdAt.$gte = new Date(startDate);
            if (endDate) dateFilter.createdAt.$lte = new Date(endDate);
        }

        const matchStage = Object.keys(dateFilter).length
            ? { $match: dateFilter }
            : { $match: {} };

        const [
            totalRecords,
            byType,
            uniqueCounts,
            locationBreakdown,
            vpnDetections,
            behavioralAvg,
        ] = await Promise.all([
            // Total records
            AgentTrackingModel.countDocuments(dateFilter),

            // Breakdown by type
            AgentTrackingModel.aggregate([
                matchStage,
                { $group: { _id: "$type", count: { $sum: 1 } } },
                { $sort: { count: -1 } },
            ]),

            // Unique devices & customers
            AgentTrackingModel.aggregate([
                matchStage,
                {
                    $group: {
                        _id: null,
                        uniqueDevices: { $addToSet: "$deviceId" },
                        uniqueCustomers: { $addToSet: "$customerId" },
                    },
                },
                {
                    $project: {
                        _id: 0,
                        uniqueDevices: { $size: "$uniqueDevices" },
                        uniqueCustomers: {
                            $size: {
                                $filter: {
                                    input: "$uniqueCustomers",
                                    cond: { $ne: ["$$this", null] },
                                },
                            },
                        },
                    },
                },
            ]),

            // Location source breakdown + VPN detection count
            AgentTrackingModel.aggregate([
                matchStage,
                {
                    $group: {
                        _id: "$location.source",
                        count: { $sum: 1 },
                    },
                },
                { $sort: { count: -1 } },
            ]),

            // VPN detected count
            AgentTrackingModel.countDocuments({
                ...dateFilter,
                "location.vpnDetected": true,
            }),

            // Average behavioral metrics
            AgentTrackingModel.aggregate([
                matchStage,
                {
                    $group: {
                        _id: null,
                        avgTypingSpeed: { $avg: "$behavioral.typing.avgKeyInterval" },
                        avgMouseSpeed: { $avg: "$behavioral.mouse.avgSpeed" },
                        avgScrollDistance: { $avg: "$behavioral.scroll.totalScrollDistance" },
                        totalPasteDetected: {
                            $sum: { $cond: ["$behavioral.form.pasteDetected", 1, 0] },
                        },
                        avgTabSwitchCount: { $avg: "$behavioral.form.tabSwitchCount" },
                        avgFocusLostCount: { $avg: "$behavioral.form.focusLostCount" },
                    },
                },
                { $project: { _id: 0 } },
            ]),
        ]);

        const unique = uniqueCounts[0] || { uniqueDevices: 0, uniqueCustomers: 0 };
        const behavioral = behavioralAvg[0] || {};

        // Round averages to 2 decimal places
        for (const key of Object.keys(behavioral)) {
            if (typeof behavioral[key] === "number") {
                behavioral[key] = Math.round(behavioral[key] * 100) / 100;
            }
        }

        return res.status(200).json({
            success: true,
            message: "Agent tracking report generated successfully",
            data: {
                totalRecords,
                byType,
                uniqueDevices: unique.uniqueDevices,
                uniqueCustomers: unique.uniqueCustomers,
                locationSourceBreakdown: locationBreakdown,
                vpnDetections,
                behavioral,
            },
        });
    } catch (error) {
        console.error("[AgentTracking] Report error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to generate agent tracking report" });
    }
}