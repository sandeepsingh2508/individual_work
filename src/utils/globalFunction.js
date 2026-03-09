import axios from "axios";
import { CustomerModel } from "../model/customerModel.js";
import { thirdPartyApiManagement } from "../model/thirdPartyApiManagementModel.js";
import { sandboxAuthToken } from "./sandbox-token.js";
import FormData from "form-data";
import dotenv from "dotenv";
import https from "https";
import { referrerPolicy } from "helmet";
import { logApiUsage } from "../middleware/apiCounter.js";
import { digitapAuthToken } from "./digitapAuthToken.js";
dotenv.config();




/* ----------------------------------
  Axios Instance (IMPORTANT)
----------------------------------- */
const surepassAxios = axios.create({
  timeout: 30000, // ✅ 30s timeout for image uploads (face liveness, etc.)
  httpsAgent: new https.Agent({
    keepAlive: false, // ✅ prevents stale socket reset
  }),
  headers: {
    "Content-Type": "application/json",
  },
});

/* ----------------------------------
  Retry Helper (network only)
----------------------------------- */
const RETRYABLE_ERRORS = ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNABORTED"];

const callWithRetry = async (fn, retries = 5) => {
  try {
    return await fn();
  } catch (err) {
    if (retries > 0 && RETRYABLE_ERRORS.includes(err.code)) {
      await new Promise(r => setTimeout(r, 1000));
      return callWithRetry(fn, retries - 1);
    }
    throw err;
  }
};



export const globalPANVerification = async (panNumber, name = "", dob = "") => {
  try {
    if (!panNumber) {
      return { success: false, message: "PAN number is required" };
    }

    console.log("payload", { panNumber, name, dob })


    const foundthirdPartyApiManagement = await thirdPartyApiManagement.findOne({ serviceName: "PAN_VERIFICATION" }).lean();


    const providers = foundthirdPartyApiManagement.providers
      .filter(p => p.isActive)
      .sort((a, b) => a.priority - b.priority)
      .map(p => ({ name: p.name }));

    // 🔁 Provider priority order
    // const providers = [
    //   // { name: "SUREPASS" },
    //   { name: "SANDBOX" }
    // ];

    console.log("PAN providers to try:", providers);




    for (const provider of providers) {
      console.log(`Trying PAN provider: ${provider.name}`);

      /* ----------------------------------
         PROVIDER: SUREPASS
      ----------------------------------- */

      if (provider.name === "SUREPASS") {
        try {
          const token = process.env.SUREPASS_ACCESS_TOKEN;
          const baseUrl = process.env.SUREPASS_URL;

          if (!token || !baseUrl) {
            console.warn("Surepass config missing, skipping...");
            continue;
          }

          const url = `${baseUrl}/pan/pan-comprehensive`;

          const apiResponse = await callWithRetry(() =>
            surepassAxios.post(
              url,
              { id_number: panNumber },
              {
                headers: {
                  Authorization: `Bearer ${token}`,
                },
              }
            )
          );
          const response = apiResponse?.data;

          if (response?.success === true || response?.status_code === 200) {
            //api call count
            await logApiUsage({ provider: "SUREPASS", serviceName: "PAN_VERIFICATION", endpoint: url, success: true, statusCode: response?.status_code })
            return {
              success: true,
              message: "PAN verification successful",
              data: {
                provider: "SUREPASS",
                panNumber: response?.data?.pan_number,
                fullName: response?.data?.full_name,
                dateOfBirth: response?.data?.dob,
                mobile: response?.data?.phone_number,
                aadhaar: response?.data?.masked_aadhaar,
                address: response?.data?.address,
                gender: response?.data?.gender,
                url: url,
                response,
              },
            };
          }

          if (response?.status_code === 422 || response?.success === false) {
            await logApiUsage({ provider: "SUREPASS", serviceName: "PAN_VERIFICATION", endpoint: url, success: false, statusCode: response?.status_code })

            return {
              success: false,
              message: response?.message || "Invalid PAN details",
              data: {
                provider: "SUREPASS",
                url: url,
                panNumber,
                response,
              },
            };
          }
        } catch (error) {
          console.error("Surepass PAN Error:", error.message);
          continue; // 🔁 try next provider
        }
      }

      /* ----------------------------------
         PROVIDER: SANDBOX
      ----------------------------------- */
      else if (provider.name === "SANDBOX") {
        try {
          if (!name || !dob) {
            return {
              success: false,
              message: "Name and DOB are required for Sandbox PAN verification",
            };
          }



          const date = new Date(dob);

          const day = String(date.getUTCDate()).padStart(2, "0");
          const month = String(date.getUTCMonth() + 1).padStart(2, "0");
          const year = date.getUTCFullYear();

          const formatedDOM = `${day}/${month}/${year}`;


          const AUTH_TOKEN = await sandboxAuthToken();
          if (!AUTH_TOKEN) {
            console.warn("Sandbox token missing, skipping...");
            continue;
          }

          const verifyUrl = `${process.env.SANDBOX_URL}/kyc/pan/verify`;

          const verifyBody = {
            "@entity": "in.co.sandbox.kyc.pan_verification.request",
            pan: panNumber,
            name_as_per_pan: name,
            date_of_birth: formatedDOM,
            consent: "Y",
            reason: "For KYC",
          };

          const verifyHeaders = {
            authorization: AUTH_TOKEN,
            "x-api-key": process.env.SANDBOX_API_KEY,
            "x-api-version": "2.0",
            accept: "application/json",
            "Content-Type": "application/json",
          };

          const apiResponse = await axios.post(verifyUrl, verifyBody, {
            headers: verifyHeaders,
          });

          const response = apiResponse?.data;


          console.log("Sandbox PAN Response:", response);

          if (response?.code === 200 && response?.data?.status === "valid") {
            await logApiUsage({ provider: "SANDBOX", serviceName: "PAN_VERIFICATION", endpoint: verifyUrl, success: true, statusCode: response?.code })
            return {
              success: true,
              message: "PAN verification successful",
              data: {
                provider: "SANDBOX",
                panNumber,
                status: response?.data?.status,
                fullNameMatch: response?.data?.name_as_per_pan_match,
                dobMatch: response?.data?.date_of_birth_match,
                response,
              },
            };
          }
          if (response?.code === 200 && response?.data?.status === "invalid") {
            await logApiUsage({ provider: "SANDBOX", serviceName: "PAN_VERIFICATION", endpoint: verifyUrl, success: false, statusCode: response?.code })

          }
          return {
            success: false,
            message: response?.message || "Invalid PAN details",
            data: {
              provider: "SANDBOX",
              panNumber,
              response,
            },
          };
        } catch (error) {
          console.error(
            "Sandbox PAN Error:",
            error.response?.data || error.message
          );
          continue; // 🔁 try next provider
        }
      }
    }

    return {
      success: false,
      message: "All PAN providers failed",
      data: {},
    };
  } catch (error) {
    console.error("GLOBAL PAN ERROR:", error.message);
    return {
      success: false,
      message: "PAN verification failed",
    };
  }
};


export const globalAadhaarVerification = async ({ aadhaarNumber, customerId, type }) => {
  try {
    if (!aadhaarNumber || !customerId) {
      return {
        success: false,
        message: "Aadhaar number and customerId are required",
      };
    }

    /* ------------------------------
       Fetch Customer
    ------------------------------- */
    const foundCustomer = await CustomerModel
      .findById(customerId)
      .select("email mobile fullName");

    if (!foundCustomer) {
      return {
        success: false,
        message: "Customer not found",
      };
    }



    const foundthirdPartyApiManagement = await thirdPartyApiManagement.findOne({ serviceName: "AADHAAR_VERIFICATION" }).lean();


    const providers = foundthirdPartyApiManagement.providers
      .filter(p => p.isActive)
      .sort((a, b) => a.priority - b.priority)
      .map(p => ({ name: p.name }));



    console.log("Aadhar providers to try:", providers);


    for (const provider of providers) {
      console.log(`Trying Aadhaar provider: ${provider.name}`);

      /* ------------------------------
         PROVIDER: SUREPASS
      ------------------------------- */
      if (provider.name === "SUREPASS") {
        const token = process.env.SUREPASS_ACCESS_TOKEN;
        const baseUrl = process.env.SUREPASS_URL;
        const frontendUrl = process.env.FRONTEND_URL;

        if (!token || !baseUrl || !frontendUrl) {
          return {
            success: false,
            message: "Surepass / Frontend configuration missing",
          };
        }

        const url = `${baseUrl}/digilocker/initialize`;

        const payload = {
          data: {
            signup_flow: true,
            skip_main_screen: true,
            redirect_url: type === "v2" ? `${frontendUrl}/apply/quick?verified=true` : `${frontendUrl}/apply/quick?verified=true`,
            // redirect_url: `${frontendUrl}/apply/quick?verified=true`,
          },
        };

        try {
          const apiResponse = await callWithRetry(() =>
            surepassAxios.post(url, payload, {
              headers: {
                Authorization: `Bearer ${token}`,
              },
            })
          );

          const response = apiResponse?.data;

          if (response?.success === true || response?.status_code === 200) {
            //api call count
            await logApiUsage({ provider: provider.name, serviceName: "AADHAAR_VERIFICATION", endpoint: url, success: true, statusCode: response?.status_code })

            return {
              success: true,
              message: "Aadhaar verification initiated successfully",
              data: {
                provider: provider.name,
                aadhaarNumber,
                client_id: response?.data?.client_id,
                url: response?.data?.url,
                response,
              },
            };
          }

          return {
            success: false,
            message:
              response?.message ||
              "Failed to initiate Aadhaar verification",
            data: {
              provider: provider.name,
              response: response,
              referenceId: response?.data?.data?.reference_id || null
            },
          };

        } catch (error) {
          console.error(
            "Surepass Aadhaar Network Error:",
            error.code || error.message
          );
          continue;
        }
      }

      /* ------------------------------
         PROVIDER: SANDBOX
      ------------------------------- */
      else if (provider.name === "SANDBOX") {


        console.log("Sandbox Aadhaar verification called")
        try {
          const AUTH_TOKEN = await sandboxAuthToken();

          if (!AUTH_TOKEN) {
            return {
              success: false,
              message: "Failed to retrieve Sandbox access token",
            };
          }

          const verifyUrl = `${process.env.SANDBOX_URL}/kyc/aadhaar/okyc/otp`;

          const verifyBody = {
            "@entity": "in.co.sandbox.kyc.aadhaar.okyc.otp.request",
            aadhaar_number: aadhaarNumber,
            consent: "Y",
            reason: "For KYC",
          };

          const verifyHeaders = {
            authorization: AUTH_TOKEN,
            "x-api-key": process.env.SANDBOX_API_KEY,
            "x-api-version": "2.0",
            accept: "application/json",
            "Content-Type": "application/json",
          };

          const apiResponse = await axios.post(verifyUrl, verifyBody, {
            headers: verifyHeaders,
          });

          const response = apiResponse?.data;

          if (response?.code === 200 && response?.data?.message === 'Invalid Aadhaar Card') {
            await logApiUsage({ provider: provider.name, serviceName: "AADHAAR_VERIFICATION", endpoint: verifyUrl, success: false, statusCode: response?.code })
            return {
              success: false,
              message: "Invalid Aadhaar Card",
              data: {
                provider: provider.name,
                aadhaarNumber,
                reference_id: response?.data?.reference_id || null,
                response,
              },
            };
          }

          if (response?.code === 200) {
            await logApiUsage({ provider: provider.name, serviceName: "AADHAAR_VERIFICATION", endpoint: verifyUrl, success: true, statusCode: response?.code })

            return {
              success: true,
              message: "Aadhaar verification initiated successfully",
              data: {
                provider: provider.name,
                aadhaarNumber,
                reference_id: response?.data?.reference_id || null,
                response,
              },
            };
          }

          return {
            success: false,
            message:
              response?.message ||
              "Failed to initiate Aadhaar verification",
            data: {
              provider: provider.name,
              response: response,
              referenceId: response?.data?.reference_id || null
            },
          };

        } catch (error) {
          console.error(
            "Sandbox Aadhaar Network Error:",
            error.response?.data || error.message
          );
          continue;
        }
      } else if (provider.name === "DIGITAP") {
        //digitap token
        const basicAuthToken = digitapAuthToken();
        function generateTimeBasedId(prefix = "UA") {
          const timestamp = Date.now();
          const random = Math.floor(Math.random() * 1000);
          return `${prefix}${timestamp}${random}`;
        }

        const uid = generateTimeBasedId();

        const baseUrl = process.env.DIGITAP_BASE_URL;

        if (!baseUrl) {
          return {
            success: false,
            message: "Digitap configuration missing",
          };
        }

        const url = `${baseUrl}/ent/v1/kyc/generate-url`;

        const payload = {
          serviceId: "4",
          uid: uid,
        };

        try {

          const apiResponse = await callWithRetry(() =>
            axios.post(url, payload, {
              headers: {
                Authorization: `Basic ${basicAuthToken}`,
                "Content-Type": "application/json"
              },
              timeout: 10000
            })
          );

          const response = apiResponse?.data;

          if (response?.code === "200") {

            // ✅ log api usage
            await logApiUsage({
              provider: provider.name,
              serviceName: "AADHAAR_VERIFICATION",
              endpoint: url,
              success: true,
              statusCode: 200
            });


            return {
              success: true,
              message: "Aadhaar verification initiated successfully",
              data: {
                provider: provider.name,
                aadhaarNumber,
                client_id: response?.model?.transactionId,
                url: response?.model?.kycUrl,
                response,
              },
            };
          }


          return {
            success: false,
            message:
              response?.message ||
              "Failed to initiate Aadhaar verification",
            data: {
              provider: provider.name,
              response: response,
              referenceId: null
            },
          }

        } catch (error) {
          console.error(
            "Digitap KYC Error:",
            error.response?.data || error.message
          );

          await logApiUsage({
            provider: provider.name,
            serviceName: "AADHAAR_VERIFICATION",
            endpoint: url,
            success: false,
            statusCode: error.response?.status || 500
          });

          continue;
        }
      }

    }

    return {
      success: false,
      message: "All Aadhaar providers failed",
      data: {},
    };

  } catch (error) {
    console.error("GLOBAL AADHAAR ERROR:", error.message);
    return {
      success: false,
      message: "Aadhaar verification failed",
    };
  }
};


export const globalBankVerification = async ({ ifsc, account_number }) => {
  try {
    if (!ifsc || !account_number) {
      return { success: false, message: "Missing required fields." };
    }


    const foundthirdPartyApiManagement = await thirdPartyApiManagement.findOne({ serviceName: "BANK_ACCOUNT_VERIFICATION" }).lean();


    console.log("foundthirdPartyApiManagement", foundthirdPartyApiManagement)

    const providers = foundthirdPartyApiManagement.providers
      .filter(p => p.isActive)
      .sort((a, b) => a.priority - b.priority)
      .map(p => ({ name: p.name }));

    console.log("BANK PROVIDERS:", providers, foundthirdPartyApiManagement.providers.length)



    for (const provider of providers) {
      console.log(`Trying provider: ${provider.name}`);

      try {
        /* ----------------------------------------------------
           PROVIDER: SUREPASS
        ---------------------------------------------------- */
        if (provider.name.toUpperCase() === "SUREPASS") {
          try {
            const token = process.env.SUREPASS_ACCESS_TOKEN;
            const url = `${process.env.SUREPASS_URL}/bank-verification/`;

            const payload = {
              id_number: account_number,
              ifsc,
              ifsc_details: true,
            };

            const apiResponse = await callWithRetry(() =>
              surepassAxios.post(url, payload, {
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
              })
            );

            console.log("Surepass Response:", apiResponse.data);

            if (apiResponse?.data?.success === true) {
              await logApiUsage({ provider: provider.name, serviceName: "BANK_ACCOUNT_VERIFICATION", endpoint: url, success: true, statusCode: apiResponse?.status_code })

              return {
                success: true,
                message: "Bank verification successful",
                data: {
                  provider: provider.name,
                  accountExist: apiResponse?.data?.data?.account_exists,
                  bankName: apiResponse?.data?.data?.ifsc_details?.bank_code,
                  accountHolderName: apiResponse?.data?.data?.full_name,
                  response: apiResponse?.data,
                },
              };
            }
            else if (apiResponse?.data?.success === false) {
              await logApiUsage({ provider: provider.name, serviceName: "BANK_ACCOUNT_VERIFICATION", endpoint: url, success: false, statusCode: apiResponse?.status_code })
              return {
                success: false,
                message: "Bank verification failed",
                data: {
                  provider: provider.name,
                  accountHolderName: apiResponse?.data?.data?.full_name,
                  response: apiResponse.data,
                },
              };
            }
          } catch (error) {
            console.log("Surepass bank verification error", error);
            console.error(
              "Surepass Bank error:",
              error.code || error.message
            );
            continue;
          }
        }

        /* ----------------------------------------------------
           PROVIDER: SANDBOX
        ---------------------------------------------------- */
        else if (provider.name.toUpperCase() === "SANDBOX") {
          try {
            const AUTH_TOKEN = await sandboxAuthToken();
            if (!AUTH_TOKEN) {
              return {
                success: false,
                message: "Failed to retrieve sandbox access token",
              };
            }

            const url = `${process.env.SANDBOX_URL}/bank/${ifsc}/accounts/${account_number}/verify`;

            const apiResponse = await axios.get(url, {
              headers: {
                authorization: AUTH_TOKEN,
                "x-api-key": process.env.SANDBOX_API_KEY,
                "x-api-version": "2.0",
                "x-accept-cache": "false",
                accept: "application/json",
              },
              timeout: 30000,
            });

            console.log("Sandbox Response:", apiResponse.data);

            if (
              apiResponse?.data?.code === 200 &&
              apiResponse?.data?.data?.account_exists === true
            ) {
              await logApiUsage({ provider: provider.name, serviceName: "BANK_ACCOUNT_VERIFICATION", endpoint: url, success: true, statusCode: apiResponse?.data?.code })

              return {
                success: true,
                message:
                  apiResponse?.data?.message ||
                  "Bank verification successful",
                data: {
                  provider: provider.name,
                  accountExist: apiResponse?.data?.data?.account_exists,
                  bankName: "",
                  accountHolderName:
                    apiResponse?.data?.data?.name_at_bank,
                  response: apiResponse.data,
                },
              };
            }
            else if (apiResponse?.data?.code === 200 || apiResponse?.data?.data?.account_exists === false) {
              await logApiUsage({ provider: provider.name, serviceName: "BANK_ACCOUNT_VERIFICATION", endpoint: url, success: failed, statusCode: apiResponse?.data?.code })
              return {
                success: false,
                message: "Bank verification failed",
                data: {
                  provider: provider.name,
                  accountHolderName:
                    apiResponse?.data?.data?.name_at_bank || "",
                  response: apiResponse.data,
                },
              };
            }
          } catch (error) {
            console.log("Sandbox bank verification error", error);
            continue;
          }
        }

        /* ----------------------------------------------------
           UNSUPPORTED PROVIDER
        ---------------------------------------------------- */
        else {
          return {
            success: false,
            message: `Provider ${provider.name} not supported`,
            data: {},
          };
        }
      } catch (innerErr) {
        console.log(`${provider.name} failed to verify bank details`);
        continue;
      }
    }

    return {
      success: false,
      message: "All bank providers failed",
      data: {},
    };

  } catch (error) {
    console.error("GLOBAL BANK ERROR:", error);
    return {
      success: false,
      message: error.message,
    };
  }
};



export const globalFaceLiveness = async (file) => {
  try {
    if (!file || !file.buffer) {
      return {
        success: false,
        message: "Face image file is required",
      };
    }

    const providers = [{ name: "SUREPASS" }];

    for (const provider of providers) {
      console.log(`Trying Face Liveness provider: ${provider.name}`);

      /* ----------------------------------
         PROVIDER: SUREPASS
      ----------------------------------- */
      if (provider.name === "SUREPASS") {
        const token = process.env.SUREPASS_ACCESS_TOKEN;
        const baseUrl = process.env.SUREPASS_URL;

        if (!token || !baseUrl) {
          return {
            success: false,
            message: "Surepass configuration missing",
          };
        }

        const url = `${baseUrl}/face/face-liveness`;

        /* ---------- FormData ---------- */
        const formData = new FormData();
        formData.append("file", file.buffer, {
          filename: file.originalname || "face.png",
          contentType: file.mimetype || "image/png",
        });

        try {

          const apiResponse = await callWithRetry(() =>
            surepassAxios.post(url, formData, {
              headers: {
                ...formData.getHeaders(),
                Authorization: `Bearer ${token}`,
              },
              maxBodyLength: Infinity,
              maxContentLength: Infinity,
            })
          );




























          const response = apiResponse?.data;

          /* ---------- SUCCESS ---------- */
          if (response?.success === true) {
            //api count
            await logApiUsage({ provider: "SUREPASS", serviceName: "FACE_LIVENESS", endpoint: url, success: true, statusCode: response?.status_code })
            return {
              success: true,
              message: "Face liveness verified successfully",
              data: {
                provider: provider.name,
                livenessStatus: response?.data?.live,
                confidence: response?.data?.confidence,
                rawResponse: response,
              },
            };
          }

          /* ---------- FAILURE ---------- */
          if (response?.success === false) {
            await logApiUsage({ provider: "SUREPASS", serviceName: "FACE_LIVENESS", endpoint: url, success: false, statusCode: response?.status_code })
          }
          return {
            success: false,
            message:
              response?.message || "Face liveness verification failed",
            data: {
              provider: provider.name,
              response: response,
            },
          };

        } catch (error) {
          console.error(
            "Surepass Face Liveness Network Error:",
            error.code || error.message
          );
          continue; // Try next provider if added later
        }
      }
    }

    return {
      success: false,
      message: "All face liveness providers failed",
      data: {},
    };

  } catch (error) {
    console.error("GLOBAL FACE LIVENESS ERROR:", error.message);
    return {
      success: false,
      message: "Face liveness verification failed",
    };
  }
};



// Security: Face match confidence threshold
// Minimum 70% confidence required for face match verification
// This prevents accepting low-confidence matches that could be fraudulent
const FACE_MATCH_CONFIDENCE_THRESHOLD = 70;

export const globalAadharToFaceVerify = async (formData) => {
  try {
    if (!formData) {
      return { success: false, message: "File is required." };
    }

    const providers = [{ name: "SUREPASS" }];

    for (const provider of providers) {
      console.log(`Trying provider: ${provider.name}`);

      try {
        /* ----------------------------------------------------
           PROVIDER: SUREPASS
        ---------------------------------------------------- */
        if (provider.name.toUpperCase() === "SUREPASS") {
          try {
            const token = process.env.SUREPASS_ACCESS_TOKEN;
            const url = `${process.env.SUREPASS_URL}/face/face-match`;

            const apiResponse = await callWithRetry(() =>
              axios.post(url, formData, {
                headers: {
                  ...formData.getHeaders(),
                  Authorization: `Bearer ${token}`,
                },
                timeout: 30000
              })
            );

            console.log("Surepass Response:", apiResponse.data);

            const responseData = apiResponse?.data?.data;
            const matchStatus = responseData?.match_status;
            // SurePass returns confidence as a percentage (0-100)
            const confidence = responseData?.match_percentage ||
              responseData?.confidence ||
              responseData?.score ||
              0;

            // Log face match attempt for security audit
            console.log(`[FaceMatch] Provider: ${provider.name}, Match: ${matchStatus}, Confidence: ${confidence}%`);

            if (apiResponse?.data?.success === true && matchStatus === true) {
              // Security: Verify confidence threshold
              if (confidence < FACE_MATCH_CONFIDENCE_THRESHOLD) {
                console.warn(`[FaceMatch] REJECTED - Confidence ${confidence}% below threshold ${FACE_MATCH_CONFIDENCE_THRESHOLD}%`);
                return {
                  success: false,
                  message: `Face match confidence too low (${confidence}%). Minimum required: ${FACE_MATCH_CONFIDENCE_THRESHOLD}%`,
                  data: {
                    provider: provider.name,
                    match_status: matchStatus,
                    confidence: confidence,
                    threshold: FACE_MATCH_CONFIDENCE_THRESHOLD,
                    reason: "LOW_CONFIDENCE",
                    response: apiResponse.data
                  }
                };
              }

              console.log(`[FaceMatch] APPROVED - Confidence ${confidence}% meets threshold`);
              return {
                success: true,
                message: "Face match verified successfully",
                data: {
                  provider: provider.name,
                  match_status: matchStatus,
                  confidence: confidence,
                  threshold: FACE_MATCH_CONFIDENCE_THRESHOLD,
                  response: apiResponse.data
                }
              };
            }
            else if (apiResponse?.data?.success === false) {
              await logApiUsage({ provider: "SUREPASS", serviceName: "FACE_MATCH", endpoint: url, success: false, statusCode: apiResponse?.data?.status_code })

              return {
                success: false,
                message: "Face match verification failed",
                data: {
                  provider: provider.name,
                  match_status: matchStatus,
                  confidence: confidence,
                  response: apiResponse.data
                }
              };
            }
          } catch (error) {
            console.log("Surepass face match error", error?.message || error);
            continue;
          }
        }

        /* ----------------------------------------------------
           UNSUPPORTED PROVIDER
        ---------------------------------------------------- */
        else {
          return {
            success: false,
            message: `Provider ${provider.name} not supported`,
            data: {}
          };
        }
      } catch (innerErr) {
        console.log(`${provider.name} failed to verify face match`);
        continue;
      }
    }

    return {
      success: false,
      message: "All face match providers failed",
      data: {}
    };

  } catch (error) {
    console.error("GLOBAL FACE MATCH ERROR:", error);
    return {
      success: false,
      message: error.message
    };
  }
};



export const credBeauroGlobalFunction = async (customerId) => {
  try {
    if (!customerId) {
      return { success: false, message: "Missing required fields" };
    }

    // Fetch customer
    const customer = await CustomerModel.findById(customerId)
      .select("fullName gender mobile panCard");

    if (!customer) {
      return { success: false, message: "Customer not found" };
    }

    // Fetch provider config
    const config = await thirdPartyApiManagement.findOne({
      serviceName: "CREDIT_BUREAU"
    }).lean();

    if (!config || !config.providers || config.providers.length === 0) {
      return { success: false, message: "Credit Bureau providers not configured" };
    }

    // Sort providers by priority
    const providers = config.providers
      .filter(p => p.isActive !== false)
      .sort((a, b) => a.priority - b.priority);

    console.log("CREDIT BUREAU PROVIDERS:", providers);

    // Prepare payload
    const payload = {
      mobile: customer.mobile,
      pan: customer.panCard,
      name: customer.fullName,
      gender: "male",
      consent: "Y"
    };

    /* ===================================================
       TRY PROVIDERS ONE BY ONE
    =================================================== */
    for (const provider of providers) {
      console.log(`Trying provider: ${provider.name}`);

      let apiResponse = null;

      try {

        /* ----------------------------------------------------
           PROVIDER: SUREPASS CIBIL
        ---------------------------------------------------- */
        if (provider.name.toUpperCase() === "SUREPASS_CIBIL") {
          try {
            const url = `${process.env.SUREPASS_URL}/credit-report-cibil/fetch-report`;
            const token = process.env.SUREPASS_ACCESS_TOKEN;

            apiResponse = await axios.post(url, payload, {
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              }
            });

            console.log("Surepass CIBIL Response:", apiResponse.data);

            if (apiResponse?.data?.success === true) {
              return {
                success: true,
                message: "CIBIL report fetched successfully",
                data: {
                  provider: provider.name,
                  score: apiResponse.data.data?.credit_score,
                  pan: apiResponse.data.data?.pan,
                  mobile: apiResponse.data.data?.mobile,
                  response: apiResponse.data
                }

              };
            } else if (apiResponse?.data?.success === false) {
              return {
                success: false,
                message: "CIBIL verification failed",
                data: {
                  provider: provider.name,
                  response: apiResponse.data
                }

              };
            }
          } catch (error) {
            console.log(`${provider.name} failed to get CIBIL details`);
            continue;
          }
        }

        /* ----------------------------------------------------
           PROVIDER: SUREPASS EXPERIAN
        ---------------------------------------------------- */
        else if (provider.name.toUpperCase() === "SUREPASS_EXPERIAN") {
          try {

            const url = `${process.env.SUREPASS_URL}/credit-report-cibil/fetch-report`;
            const token = process.env.SUREPASS_ACCESS_TOKEN;

            apiResponse = await axios.post(url, payload, {
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              }
            });

            console.log("Surepass Experian Response:", apiResponse.data);

            if (apiResponse?.data?.status === true) {
              return {
                success: true,
                message: "Experian report fetched successfully",
                data: {
                  provider: provider.name,
                  score: apiResponse.data.data?.credit_score,
                  pan: apiResponse.data.data?.pan,
                  mobile: apiResponse.data.data?.mobile,
                  response: apiResponse.data
                }

              };
            } else if (apiResponse?.data?.status === false) {
              return {
                success: false,
                message: "Experian verification failed",
                data: {
                  provider: provider.name,
                  response: apiResponse.data
                }

              };
            }
          } catch (error) {
            console.log(`${provider.name} failed to get experian details`);
            continue;
          }
        }

        /* ----------------------------------------------------
           UNSUPPORTED PROVIDER
        ---------------------------------------------------- */
        else {
          return {
            success: false,
            message: `Provider ${provider.name} not supported`,
            data: {}
          };
        }

      } catch (innerErr) {
        console.log(`${provider.name} failed to fetch credit report`, innerErr.message);
        continue; // proceed to next provider
      }
    }

    // All providers failed
    return {
      success: false,
      message: "All Credit Bureau providers failed",
      data: {}
    };

  } catch (error) {
    console.error("GLOBAL CREDIT BUREAU ERROR:", error);
    return {
      success: false,
      message: error.message
    };
  }
};


export const globalESignInitialize = async ({ customerId }) => {
  try {
    if (!customerId) {
      return { success: false, message: "Customer Id is required" };
    }

    const providers = [{ name: "SUREPASS" }];

    const customerDetails = await CustomerModel
      .findById(customerId)
      .select("fullName mobile email");

    if (!customerDetails) {
      return {
        success: false,
        message: "Customer not found",
      };
    }

    if (
      !customerDetails.fullName ||
      !customerDetails.mobile ||
      !customerDetails.email
    ) {
      return {
        success: false,
        message:
          "Customer details are incomplete. Please update full name, mobile number, and email.",
      };
    }

    for (const provider of providers) {
      console.log(`Trying provider: ${provider.name}`);

      try {
        /* ------------------------------------------
           PROVIDER: SUREPASS
        ------------------------------------------ */
        if (provider.name.toUpperCase() === "SUREPASS") {
          try {
            const token = process.env.SUREPASS_ACCESS_TOKEN;
            const url = `${process.env.SUREPASS_URL}/esign/initialize`;

            const payload = {
              pdf_pre_uploaded: true,
              redirect_url: `${process.env.FRONTEND_URL}/apply/quick?isSigned=true`,
              callback_url: `${process.env.BACKEND_URL}/api/callback/eSign`,
              config: {
                accept_selfie: false,
                allow_selfie_upload: false,
                accept_virtual_sign: false,
                track_location: false,
                auth_mode: "1",
                reason: "Contract",
                positions: {
                  "2": [{ x: 90, y: 430 }],
                },
              },
              prefill_options: {
                full_name: customerDetails.fullName,
                mobile_number: customerDetails.mobile,
                user_email: customerDetails.email,
              },
            };

            const apiResponse = await callWithRetry(() =>
              surepassAxios.post(url, payload, {
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
              })
            );

            if (
              apiResponse?.data?.success === true ||
              apiResponse?.data?.status_code === 200
            ) {
              return {
                success: true,
                message: "E-sign initialize successful",
                data: {
                  provider: provider.name,
                  client_id: apiResponse?.data?.data?.client_id,
                  url: apiResponse?.data?.data?.url,
                  response: apiResponse.data,
                },
              };
            }
            else if (apiResponse?.data?.success === false) {
              return {
                success: false,
                message: "E-sign initialize failed",
                data: {
                  provider: provider.name,
                  client_id: apiResponse?.data?.data?.client_id,
                  url: apiResponse?.data?.data?.url,
                  response: apiResponse.data,
                },
              };
            }

          } catch (error) {
            console.error(
              "Surepass eSign error:",
              error.code || error.message
            );
            continue;
          }
        }
        else {
          return {
            success: false,
            message: "e-sign verification failed",
            data: {},
          };
        }
      } catch (innerErr) {
        console.log("something wrong in e-sign verification provider");
        continue;
      }
    }

    return {
      success: false,
      message: "e-sign verification failed",
      data: {},
    };

  } catch (error) {
    console.error("GLOBAL e-sign ERROR:", error);
    return {
      success: false,
      message: error.message,
    };
  }
};


export const globalESignDocumentUpload = async ({ customerId }) => {
  try {
    if (!customerId) {
      return { success: false, message: "Customer Id is required" };
    }

    const providers = [{ name: "SUREPASS" }];

    const customerDetails = await CustomerModel
      .findById(customerId)
      .select("fullName mobile email eSign");

    if (!customerDetails) {
      return {
        success: false,
        message: "Customer not found",
      };
    }

    if (
      !customerDetails?.eSign?.client_id ||
      !customerDetails?.eSign?.documentUrl
    ) {
      return {
        success: false,
        message:
          "Customer details are incomplete. Please upload eSign and document url",
      };
    }

    for (const provider of providers) {
      console.log(`Trying provider: ${provider.name}`);

      try {
        /* ------------------------------------------
           PROVIDER: SUREPASS
        ------------------------------------------ */
        if (provider.name.toUpperCase() === "SUREPASS") {
          try {
            const token = process.env.SUREPASS_ACCESS_TOKEN;
            const url = `${process.env.SUREPASS_URL}/esign/upload-pdf`;

            const payload = {
              client_id: customerDetails?.eSign?.client_id,
              link: customerDetails?.eSign?.documentUrl,
            };

            const apiResponse = await callWithRetry(() =>
              surepassAxios.post(url, payload, {
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
              })
            );

            if (
              apiResponse?.data?.success === true ||
              apiResponse?.data?.status_code === 200
            ) {
              return {
                success: true,
                message: "E-sign upload successful",
                data: {
                  provider: provider.name,
                  url: customerDetails?.eSign?.url,
                  response: apiResponse.data,
                },
              };
            }
            else if (apiResponse?.data?.success === false) {
              return {
                success: false,
                message: "E-sign initialize failed",
                data: {
                  provider: provider.name,
                  url: customerDetails?.eSign?.url,
                  response: apiResponse.data,
                },
              };
            }

          } catch (error) {
            console.error(
              "Surepass eSign upload error:",
              error.code || error.message
            );
            continue;
          }
        }
        else {
          return {
            success: false,
            message: "e-sign upload failed",
            data: {},
          };
        }
      } catch (innerErr) {
        console.log("something wrong in upload e-sign provider");
        continue;
      }
    }

    return {
      success: false,
      message: "e-sign upload failed",
      data: {},
    };

  } catch (error) {
    console.error("GLOBAL e-sign upload ERROR:", error);
    return {
      success: false,
      message: error.message,
    };
  }
};






