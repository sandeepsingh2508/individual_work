import { CustomerModel } from "../model/customerModel.js";
import { BlacklistModel } from "../model/blacklistModel.js";
import { LoanModel } from "../model/loanModel.js";
import { ContactFraudModel } from "../model/contactFraudModel.js";

/**
 * Contact Fraud Detection Service — 9 Checks
 *
 * 1. SELF_REFERENCE: Reference mobile = borrower's own mobile/alternate
 * 2. CROSS_BORROWER_REFERENCE: Same reference mobile used by another borrower's references
 * 3. REFERENCE_IS_BORROWER: Reference mobile is another borrower's PRIMARY mobile
 * 4. FRAUD_RING_DETECTED: Circular references (2-level BFS)
 * 5. BLACKLIST_MATCH: Reference mobile in blacklist
 * 6. HIGH_VOLUME_REFERENCE: Same mobile as reference for 3+ different borrowers
 * 7. NAME_MISMATCH: Same phone, different names across borrowers
 * 8. DEFAULTER_REFERENCE: Reference is an existing defaulted borrower
 * 9. DUPLICATE_REFERENCE: Same mobile twice in one submission
 */

// Normalize phone: strip +91, spaces, dashes, take last 10 digits
function normalizePhone(phone) {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function getRiskLevel(score) {
  if (score >= 76) return "CRITICAL";
  if (score >= 51) return "HIGH";
  if (score >= 26) return "MEDIUM";
  return "LOW";
}

/**
 * Run all 9 fraud checks on a set of contacts for a customer.
 */
export async function analyzeContactFraud({
  customerId,
  applicationId,
  contacts, // [{ name, phone, relationship }]
}) {
  if (!contacts || contacts.length === 0) {
    return { overallRiskScore: 0, riskLevel: "LOW", contacts: [], networkAnalysis: {} };
  }

  // Fetch the customer
  const customer = await CustomerModel.findById(customerId).select(
    "mobile alternateMobile references fullName"
  );
  if (!customer) throw new Error("Customer not found");

  const customerMobile = normalizePhone(customer.mobile);
  const customerAlt = normalizePhone(customer.alternateMobile);

  // Normalize all submitted contacts
  const normalizedContacts = contacts.map((c) => ({
    name: c.name || "",
    phone: normalizePhone(c.phone),
    relationship: c.relationship || "",
    riskScore: 0,
    flags: [],
  }));

  const allPhones = normalizedContacts.map((c) => c.phone).filter(Boolean);

  // ============================
  // BATCH QUERIES (parallel)
  // ============================

  const [
    blacklistEntries,
    otherCustomersWithRefs,
    customersWithThesePhones,
    loansForThesePhones,
  ] = await Promise.all([
    // Check 5: Blacklist
    BlacklistModel.find({
      type: "MOBILE",
      value: { $in: allPhones },
      isActive: true,
    })
      .select("value reason")
      .lean(),

    // Check 2, 6, 7: Other customers who have these phones in their references
    CustomerModel.find({
      _id: { $ne: customerId },
      "references.mobile": { $in: allPhones.map((p) => new RegExp(p.slice(-10) + "$")) },
    })
      .select("_id fullName mobile references")
      .lean(),

    // Check 3: These phones belong to other borrowers as PRIMARY mobile
    CustomerModel.find({
      _id: { $ne: customerId },
      $or: [
        { mobile: { $in: allPhones.map((p) => new RegExp(p.slice(-10) + "$")) } },
      ],
    })
      .select("_id fullName mobile")
      .lean(),

    // Check 8: Defaulted loans where the borrower's mobile matches a reference
    LoanModel.find({
      status: { $in: ["DEFAULTED", "WRITTEN_OFF", "NPA"] },
    })
      .select("customerId status dpdDays")
      .populate("customerId", "mobile fullName")
      .lean(),
  ]);

  // Build lookup maps
  const blacklistSet = new Set(blacklistEntries.map((b) => normalizePhone(b.value)));

  // Map: phone -> list of other customers who have this phone in references
  const refPhoneToCustomers = new Map();
  for (const cust of otherCustomersWithRefs) {
    for (const ref of cust.references || []) {
      const rPhone = normalizePhone(ref.mobile);
      if (allPhones.includes(rPhone)) {
        if (!refPhoneToCustomers.has(rPhone)) refPhoneToCustomers.set(rPhone, []);
        refPhoneToCustomers.get(rPhone).push({ customerId: cust._id, name: ref.name, customerName: cust.fullName });
      }
    }
  }

  // Map: phone -> borrower (primary mobile match)
  const phoneToBorrower = new Map();
  for (const cust of customersWithThesePhones) {
    const cPhone = normalizePhone(cust.mobile);
    if (allPhones.includes(cPhone)) {
      phoneToBorrower.set(cPhone, { customerId: cust._id, name: cust.fullName });
    }
  }

  // Set of defaulted borrower mobiles
  const defaulterMobiles = new Map();
  for (const loan of loansForThesePhones) {
    if (loan.customerId?.mobile) {
      const dm = normalizePhone(loan.customerId.mobile);
      if (allPhones.includes(dm)) {
        defaulterMobiles.set(dm, {
          customerId: loan.customerId._id,
          name: loan.customerId.fullName,
          dpdDays: loan.dpdDays,
        });
      }
    }
  }

  // ============================
  // RUN 9 CHECKS PER CONTACT
  // ============================

  const seenPhones = new Set();
  let networkConnectedBorrowers = new Set();
  let networkSharedContacts = 0;
  let networkDefaulterConnections = 0;

  for (const contact of normalizedContacts) {
    const phone = contact.phone;
    if (!phone) continue;

    // CHECK 9: Duplicate Reference
    if (seenPhones.has(phone)) {
      contact.flags.push({
        type: "DUPLICATE_REFERENCE",
        severity: "LOW",
        score: 5,
        description: `Phone ${phone} submitted more than once`,
      });
    }
    seenPhones.add(phone);

    // CHECK 1: Self-Reference
    if (phone === customerMobile || phone === customerAlt) {
      contact.flags.push({
        type: "SELF_REFERENCE",
        severity: "CRITICAL",
        score: 40,
        description: `Reference phone matches borrower's own ${phone === customerMobile ? "primary" : "alternate"} mobile`,
      });
    }

    // CHECK 5: Blacklist
    if (blacklistSet.has(phone)) {
      contact.flags.push({
        type: "BLACKLIST_MATCH",
        severity: "CRITICAL",
        score: 40,
        description: `Phone ${phone} is blacklisted`,
        relatedPhone: phone,
      });
    }

    // CHECK 3: Reference Is Borrower
    const borrower = phoneToBorrower.get(phone);
    if (borrower) {
      // Check if this borrower has defaulted (higher severity)
      const isDefaulter = defaulterMobiles.has(phone);
      contact.flags.push({
        type: "REFERENCE_IS_BORROWER",
        severity: isDefaulter ? "HIGH" : "MEDIUM",
        score: isDefaulter ? 30 : 15,
        description: `Reference is an existing borrower: ${borrower.name}${isDefaulter ? " (DEFAULTED)" : ""}`,
        relatedCustomerId: borrower.customerId,
        relatedPhone: phone,
      });
      networkConnectedBorrowers.add(borrower.customerId.toString());
    }

    // CHECK 2: Cross-Borrower Reference
    const crossRefs = refPhoneToCustomers.get(phone) || [];
    if (crossRefs.length > 0) {
      contact.flags.push({
        type: "CROSS_BORROWER_REFERENCE",
        severity: "HIGH",
        score: 25,
        description: `Phone ${phone} also used as reference by ${crossRefs.length} other borrower(s)`,
        relatedCustomerId: crossRefs[0].customerId,
      });
      networkSharedContacts++;
      for (const cr of crossRefs) {
        networkConnectedBorrowers.add(cr.customerId.toString());
      }
    }

    // CHECK 6: Volume Check
    const totalUsageCount = crossRefs.length + (borrower ? 1 : 0);
    if (totalUsageCount >= 3) {
      contact.flags.push({
        type: "HIGH_VOLUME_REFERENCE",
        severity: "HIGH",
        score: 20,
        description: `Phone ${phone} appears across ${totalUsageCount} different borrower records`,
      });
    }

    // CHECK 7: Name Mismatch
    if (contact.name && crossRefs.length > 0) {
      const contactNameLower = contact.name.toLowerCase().trim();
      for (const cr of crossRefs) {
        if (cr.name && cr.name.toLowerCase().trim() !== contactNameLower) {
          contact.flags.push({
            type: "NAME_MISMATCH",
            severity: "MEDIUM",
            score: 15,
            description: `Same phone ${phone}, different names: "${contact.name}" vs "${cr.name}" (borrower: ${cr.customerName})`,
            relatedCustomerId: cr.customerId,
          });
          break; // One mismatch is enough
        }
      }
    }

    // CHECK 8: Defaulter Reference
    const defaulter = defaulterMobiles.get(phone);
    if (defaulter) {
      contact.flags.push({
        type: "DEFAULTER_REFERENCE",
        severity: "CRITICAL",
        score: 35,
        description: `Reference ${contact.name || phone} is a defaulted borrower (DPD: ${defaulter.dpdDays || "N/A"})`,
        relatedCustomerId: defaulter.customerId,
      });
      networkDefaulterConnections++;
    }

    // Calculate per-contact score (cap at 100)
    contact.riskScore = Math.min(
      contact.flags.reduce((sum, f) => sum + f.score, 0),
      100
    );
  }

  // ============================
  // CHECK 4: FRAUD RING (2-level BFS)
  // ============================

  let ringDetected = false;
  let ringPath = [];

  try {
    const ringResult = await detectFraudRing(customerId, normalizedContacts);
    ringDetected = ringResult.detected;
    ringPath = ringResult.path;

    if (ringDetected) {
      // Add flag to the first contact involved
      const firstInvolved = normalizedContacts.find((c) =>
        ringResult.involvedPhones?.includes(c.phone)
      );
      if (firstInvolved) {
        firstInvolved.flags.push({
          type: "FRAUD_RING_DETECTED",
          severity: "CRITICAL",
          score: 50,
          description: `Circular reference chain detected: ${ringPath.join(" → ")}`,
        });
        firstInvolved.riskScore = Math.min(firstInvolved.riskScore + 50, 100);
      }
    }
  } catch (err) {
    console.error("[ContactFraud] Ring detection error:", err.message);
  }

  // ============================
  // OVERALL SCORE
  // ============================

  const maxContactScore = Math.max(...normalizedContacts.map((c) => c.riskScore), 0);
  const networkBonus = ringDetected ? 10 : 0;
  const overallRiskScore = Math.min(maxContactScore + networkBonus, 100);
  const riskLevel = getRiskLevel(overallRiskScore);

  // Save result
  const result = await ContactFraudModel.findOneAndUpdate(
    { customerId, applicationId },
    {
      customerId,
      applicationId,
      overallRiskScore,
      riskLevel,
      contacts: normalizedContacts,
      networkAnalysis: {
        connectedBorrowers: networkConnectedBorrowers.size,
        ringDetected,
        ringPath,
        sharedContacts: networkSharedContacts,
        defaulterConnections: networkDefaulterConnections,
      },
      checkedAt: new Date(),
    },
    { upsert: true, new: true }
  );

  return result;
}

/**
 * 2-Level BFS Fraud Ring Detection
 *
 * Checks if: Current borrower → references → those people reference back → current borrower
 * This catches A→B→A, A→B→C→A patterns up to depth 2.
 */
async function detectFraudRing(customerId, normalizedContacts) {
  const result = { detected: false, path: [], involvedPhones: [] };
  const contactPhones = normalizedContacts.map((c) => c.phone).filter(Boolean);
  if (contactPhones.length === 0) return result;

  // Level 1: Find all customers whose primary mobile matches our references
  const level1Customers = await CustomerModel.find({
    _id: { $ne: customerId },
    $or: [
      { mobile: { $in: contactPhones.map((p) => new RegExp(p.slice(-10) + "$")) } },
    ],
  })
    .select("_id mobile references fullName")
    .lean();

  if (level1Customers.length === 0) return result;

  // Get our customer's mobile
  const customer = await CustomerModel.findById(customerId).select("mobile fullName").lean();
  if (!customer) return result;
  const ourMobile = normalizePhone(customer.mobile);

  // Check Level 1: Do any of these customers reference back to us?
  for (const l1 of level1Customers) {
    for (const ref of l1.references || []) {
      if (normalizePhone(ref.mobile) === ourMobile) {
        result.detected = true;
        result.path = [customer.fullName || customerId.toString(), l1.fullName || l1._id.toString(), customer.fullName || customerId.toString()];
        result.involvedPhones = [normalizePhone(l1.mobile)];
        return result;
      }
    }
  }

  // Level 2: Check references of level-1 customers
  const level1Ids = level1Customers.map((c) => c._id);
  const level1RefPhones = [];
  for (const l1 of level1Customers) {
    for (const ref of l1.references || []) {
      const rp = normalizePhone(ref.mobile);
      if (rp && rp !== ourMobile) level1RefPhones.push(rp);
    }
  }

  if (level1RefPhones.length === 0) return result;

  // Find level-2 customers
  const level2Customers = await CustomerModel.find({
    _id: { $nin: [...level1Ids, customerId] },
    mobile: { $in: level1RefPhones.map((p) => new RegExp(p.slice(-10) + "$")) },
  })
    .select("_id mobile references fullName")
    .lean();

  // Check Level 2: Do any of these reference back to us?
  for (const l2 of level2Customers) {
    for (const ref of l2.references || []) {
      if (normalizePhone(ref.mobile) === ourMobile) {
        // Find which L1 customer connects to this L2
        const connector = level1Customers.find((l1) =>
          (l1.references || []).some((r) => normalizePhone(r.mobile) === normalizePhone(l2.mobile))
        );
        result.detected = true;
        result.path = [
          customer.fullName || customerId.toString(),
          connector?.fullName || "?",
          l2.fullName || l2._id.toString(),
          customer.fullName || customerId.toString(),
        ];
        result.involvedPhones = [
          normalizePhone(connector?.mobile),
          normalizePhone(l2.mobile),
        ].filter(Boolean);
        return result;
      }
    }
  }

  return result;
}

/**
 * Quick check: is the customer's mobile/references blacklisted?
 */
export async function checkBlacklistSignals(customerId) {
  const customer = await CustomerModel.findById(customerId).select(
    "mobile alternateMobile email panCard aadhaarNumber"
  );
  if (!customer) return { blacklisted: false, matches: [] };

  const checks = [];
  if (customer.mobile) checks.push({ type: "MOBILE", value: normalizePhone(customer.mobile) });
  if (customer.alternateMobile) checks.push({ type: "MOBILE", value: normalizePhone(customer.alternateMobile) });
  if (customer.email) checks.push({ type: "EMAIL", value: customer.email.toLowerCase() });
  if (customer.panCard) checks.push({ type: "PAN", value: customer.panCard.toUpperCase() });
  if (customer.aadhaarNumber) checks.push({ type: "AADHAAR", value: customer.aadhaarNumber });

  if (checks.length === 0) return { blacklisted: false, matches: [] };

  const orConditions = checks.map((c) => ({ type: c.type, value: c.value }));

  const matches = await BlacklistModel.find({
    $or: orConditions,
    isActive: true,
  }).lean();

  return {
    blacklisted: matches.length > 0,
    matches: matches.map((m) => ({
      type: m.type,
      value: m.value,
      reason: m.reason,
      source: m.source,
    })),
  };
}

/**
 * Get fraud network for a customer (for CRM dashboard).
 */
export async function getContactNetwork(customerId) {
  const fraud = await ContactFraudModel.findOne({ customerId })
    .sort({ createdAt: -1 })
    .lean();

  if (!fraud) return null;
  return {
    riskScore: fraud.overallRiskScore,
    riskLevel: fraud.riskLevel,
    contacts: fraud.contacts,
    network: fraud.networkAnalysis,
    checkedAt: fraud.checkedAt,
  };
}
