import {
    RekognitionClient,
    CreateFaceLivenessSessionCommand,
    GetFaceLivenessSessionResultsCommand,
    CompareFacesCommand,
    DetectFacesCommand,
} from "@aws-sdk/client-rekognition";
import { logApiUsage } from "../middleware/apiCounter.js";
import dotenv from "dotenv";
dotenv.config();

/* ─── Rekognition Client Configuration ─── */
const rekognitionConfig = {
    region: process.env.AWS_REGION || "ap-south-1",
};

// Use explicit credentials for local/VPS, IAM role for ECS
if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    rekognitionConfig.credentials = {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
}

const rekognitionClient = new RekognitionClient(rekognitionConfig);

// Minimum thresholds
const FACE_CONFIDENCE_THRESHOLD = 90; // Rekognition face detection confidence
const FACE_MATCH_SIMILARITY_THRESHOLD = 70; // CompareFaces similarity threshold
const LIVENESS_QUALITY_THRESHOLD = 0.5; // Image quality threshold

/* ──────────────────────────────────────────────
   1. DetectFaces — Image-based liveness check
   Analyses a single selfie for face quality,
   eyes-open, sharpness (anti-spoofing heuristic)
────────────────────────────────────────────── */
export const detectFaceLiveness = async (imageBuffer) => {
    try {
        const command = new DetectFacesCommand({
            Image: { Bytes: imageBuffer },
            Attributes: ["ALL"],
        });

        const response = await rekognitionClient.send(command);

        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "DETECT_FACES",
            endpoint: "rekognition:DetectFaces",
            success: true,
            statusCode: 200,
        });

        if (!response.FaceDetails || response.FaceDetails.length === 0) {
            return {
                success: false,
                livenessStatus: false,
                message: "No face detected in the image",
            };
        }

        if (response.FaceDetails.length > 1) {
            return {
                success: false,
                livenessStatus: false,
                message: "Multiple faces detected. Please ensure only your face is in the frame",
            };
        }

        const face = response.FaceDetails[0];

        // Liveness heuristics from DetectFaces
        const checks = {
            faceConfidence: face.Confidence >= FACE_CONFIDENCE_THRESHOLD,
            eyesOpen: face.EyesOpen?.Value === true && face.EyesOpen?.Confidence >= 80,
            goodSharpness: (face.Quality?.Sharpness || 0) >= LIVENESS_QUALITY_THRESHOLD * 100,
            goodBrightness: (face.Quality?.Brightness || 0) >= LIVENESS_QUALITY_THRESHOLD * 100,
            frontalPose: Math.abs(face.Pose?.Yaw || 0) < 30 && Math.abs(face.Pose?.Pitch || 0) < 30,
        };

        const passedChecks = Object.values(checks).filter(Boolean).length;
        const totalChecks = Object.keys(checks).length;
        const livenessScore = Math.round((passedChecks / totalChecks) * 100);

        // Need at least 4 out of 5 checks to pass
        const livenessStatus = passedChecks >= 4;

        console.log(`[Rekognition:DetectFaces] Confidence: ${face.Confidence?.toFixed(1)}%, Eyes: ${checks.eyesOpen}, Sharpness: ${face.Quality?.Sharpness?.toFixed(1)}, Brightness: ${face.Quality?.Brightness?.toFixed(1)}, Pose: yaw=${face.Pose?.Yaw?.toFixed(1)} pitch=${face.Pose?.Pitch?.toFixed(1)}, Score: ${livenessScore}, Pass: ${livenessStatus}`);

        return {
            success: true,
            livenessStatus,
            livenessScore,
            confidence: face.Confidence,
            checks,
            details: {
                eyesOpen: face.EyesOpen,
                mouthOpen: face.MouthOpen,
                smile: face.Smile,
                quality: face.Quality,
                pose: face.Pose,
                ageRange: face.AgeRange,
            },
        };
    } catch (error) {
        console.error("[Rekognition:DetectFaces] Error:", error.message);
        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "DETECT_FACES",
            endpoint: "rekognition:DetectFaces",
            success: false,
            statusCode: error.$metadata?.httpStatusCode || 500,
        });
        throw error;
    }
};

/* ──────────────────────────────────────────────
   2. CompareFaces — Aadhaar-to-Selfie matching
────────────────────────────────────────────── */
export const compareFacesWithAadhaar = async (selfieBuffer, aadhaarBuffer) => {
    try {
        const command = new CompareFacesCommand({
            SourceImage: { Bytes: selfieBuffer },
            TargetImage: { Bytes: aadhaarBuffer },
            SimilarityThreshold: FACE_MATCH_SIMILARITY_THRESHOLD,
        });

        const response = await rekognitionClient.send(command);

        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "COMPARE_FACES",
            endpoint: "rekognition:CompareFaces",
            success: true,
            statusCode: 200,
        });

        if (response.FaceMatches && response.FaceMatches.length > 0) {
            const bestMatch = response.FaceMatches[0];
            const similarity = bestMatch.Similarity;

            console.log(`[Rekognition:CompareFaces] Match: true, Similarity: ${similarity?.toFixed(1)}%`);

            return {
                success: true,
                matched: true,
                similarity,
                confidence: similarity,
                threshold: FACE_MATCH_SIMILARITY_THRESHOLD,
            };
        }

        // No match found
        console.log(`[Rekognition:CompareFaces] Match: false, UnmatchedFaces: ${response.UnmatchedFaces?.length || 0}`);

        return {
            success: false,
            matched: false,
            similarity: 0,
            threshold: FACE_MATCH_SIMILARITY_THRESHOLD,
            reason: "FACE_NOT_MATCHED",
            message: `Face does not match Aadhaar photo (threshold: ${FACE_MATCH_SIMILARITY_THRESHOLD}%)`,
        };
    } catch (error) {
        console.error("[Rekognition:CompareFaces] Error:", error.message);
        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "COMPARE_FACES",
            endpoint: "rekognition:CompareFaces",
            success: false,
            statusCode: error.$metadata?.httpStatusCode || 500,
        });
        throw error;
    }
};

/* ──────────────────────────────────────────────
   3. CreateFaceLivenessSession — Session-based
   (For use with AWS Amplify FaceLivenessDetector)
────────────────────────────────────────────── */
export const createLivenessSession = async () => {
    try {
        const command = new CreateFaceLivenessSessionCommand({});
        const response = await rekognitionClient.send(command);

        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "CREATE_LIVENESS_SESSION",
            endpoint: "rekognition:CreateFaceLivenessSession",
            success: true,
            statusCode: 200,
        });

        console.log(`[Rekognition:CreateSession] SessionId: ${response.SessionId}`);

        return {
            sessionId: response.SessionId,
        };
    } catch (error) {
        console.error("[Rekognition:CreateSession] Error:", error.message);
        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "CREATE_LIVENESS_SESSION",
            endpoint: "rekognition:CreateFaceLivenessSession",
            success: false,
            statusCode: error.$metadata?.httpStatusCode || 500,
        });
        throw error;
    }
};

/* ──────────────────────────────────────────────
   4. GetFaceLivenessSessionResults
   Returns confidence + reference image from session
────────────────────────────────────────────── */
export const getLivenessSessionResults = async (sessionId) => {
    try {
        const command = new GetFaceLivenessSessionResultsCommand({
            SessionId: sessionId,
        });
        const response = await rekognitionClient.send(command);

        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "GET_LIVENESS_RESULTS",
            endpoint: "rekognition:GetFaceLivenessSessionResults",
            success: true,
            statusCode: 200,
        });

        const isLive = response.Status === "SUCCEEDED" && (response.Confidence || 0) >= 85;

        console.log(`[Rekognition:GetResults] Status: ${response.Status}, Confidence: ${response.Confidence?.toFixed(1)}%, IsLive: ${isLive}`);

        return {
            status: response.Status,
            confidence: response.Confidence,
            isLive,
            referenceImage: response.ReferenceImage,
            auditImages: response.AuditImages,
        };
    } catch (error) {
        console.error("[Rekognition:GetResults] Error:", error.message);
        await logApiUsage({
            provider: "AWS_REKOGNITION",
            serviceName: "GET_LIVENESS_RESULTS",
            endpoint: "rekognition:GetFaceLivenessSessionResults",
            success: false,
            statusCode: error.$metadata?.httpStatusCode || 500,
        });
        throw error;
    }
};
