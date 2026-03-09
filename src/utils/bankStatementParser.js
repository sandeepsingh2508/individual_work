import axios from "axios";
import { getISTDateKey } from "../utils/istDateFormat.js";
import { CustomerModel } from "../model/customerModel.js";
import { ApplicationModel } from "../model/applicationModel.js";

import { createRequire } from "module";
const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");



/* ================= PDF PARSER ================= */

export async function parsePDFStatement(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer)) {
    throw new Error("Invalid PDF buffer");
  }
  const pdf = await pdfParse(pdfBuffer);
  const text = pdf.text;
  const transactions = getTransactions(text);

  return {
    bankName: detectBank(text),
    accountInfo: extractAccountInfo(text),
    account_number: extractAccountNumber(text),
    account_holder_name: extractAccountHolderName(text),
    statementPeriod: extractStatementPeriod(text),
    transactions,
    text: text
  };
}

//global function
function getHeaderFooterScopes(text, headerLines = 150, footerLines = 150) {
  const lines = text.split(/\r?\n/);

  const normalize = t =>
    t.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();

  const header = normalize(lines.slice(0, headerLines).join(" "));
  const footer = normalize(lines.slice(-footerLines).join(" "));
  const full = `${header} ${footer}`;

  return { header, footer, full };
}

//To fetch reference
function extractReferenceFromNarration(narration) {
  if (!narration) return null;

  const text = narration.replace(/\s+/g, " ").toUpperCase();

  /* =========================
     1️⃣ STRONG BANK PATTERNS
  ========================= */
  const strongPatterns = [
    /UPI[\/\-]?(\d{12,18})/,
    /IMPS[\/\-]?(\d{12,18})/,
    /NEFT[\/\-]?([A-Z0-9]{10,20})/,
    /RTGS[\/\-]?([A-Z0-9]{10,20})/
  ];

  for (const p of strongPatterns) {
    const m = text.match(p);
    if (m) return m[1];
  }

  /* =========================
     2️⃣ GENERIC LONG NUMBERS
     (avoid phone numbers)
  ========================= */
  const numbers = text.match(/\b\d{10,22}\b/g);
  if (!numbers) return null;

  // Remove probable mobile numbers
  const filtered = numbers.filter(n =>
    !/^[6-9]\d{9}$/.test(n)
  );

  if (!filtered.length) return null;

  // Prefer longest
  filtered.sort((a, b) => b.length - a.length);

  return filtered[0];
}


/* ================= TRANSACTION PARSER ================= */

//BOB BANK
function getTransactionsBOB(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];

  // Balance + date line (balance decimals vary)
  const headerRegex =
    /^([\d,]+\.\d+)(\d{2}-\d{2}-\d{4})(\d{2}-\d{2}-\d{4}|Opening Balance--)?$/;

  // Amount line (debit or credit)
  const amountRegex =
    /^(-?[\d,]+\.\d{2})(-?)$/;

  let i = 0;

  while (i < lines.length) {
    const header = lines[i].match(headerRegex);

    if (!header) {
      i++;
      continue;
    }

    const balance = Number(header[1].replace(/,/g, ""));
    const txnDate = parseDate(header[2]);
    const valueDate = header[3] && header[3] !== "Opening Balance--"
      ? parseDate(header[3])
      : txnDate;

    // Skip opening balance
    if (lines[i].includes("Opening Balance")) {
      i++;
      continue;
    }

    i++;

    let narration = [];

    while (i < lines.length) {
      // Stop if next transaction starts
      if (headerRegex.test(lines[i])) break;

      const amt = lines[i].match(amountRegex);
      if (amt) {
        let amount = Number(amt[1].replace(/,/g, ""));
        let type = "DEBIT";

        // CREDIT case
        if (amount < 0) {
          amount = Math.abs(amount);
          type = "CREDIT";
        } else if (!amt[2]) {
          type = "CREDIT";
        }
        const narrationText = narration.join(" ").replace(/\s+/g, " ").trim()
        txns.push({
          type,
          mode: detectMode(narration.join(" ")),
          amount,
          currentBalance: balance.toString(),
          txnDate,
          valueDate,
          transactionTimestamp: `${valueDate}T00:00:00.000Z`,
          narration: narrationText,
          txnId: `BOB_${txnDate}_${txns.length}`,
          reference: extractReferenceFromNarration(narrationText)
        });

        i++;
        break;
      }

      narration.push(lines[i]);
      i++;
    }
  }

  return txns;
}

// DBS BANK
function getTransactionsDBS(text) {
  const lines = text
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let prevBalance = null;

  for (let i = 0; i < lines.length; i++) {

    // Match Transaction Date + Value Date
    const dateMatch = lines[i].match(
      /^(\d{2}-[A-Za-z]{3}-\d{4})(\d{2}-[A-Za-z]{3}-\d{4})/
    );

    if (!dateMatch) continue;

    const txnDate = parseDate(dateMatch[1]);
    const valueDate = parseDate(dateMatch[2]);

    // Transaction description may span next 1–2 lines
    let narration = lines[i].replace(dateMatch[0], "").trim();
    narration += " " + (lines[i + 1] || "");

    // Amount & balance line
    const amountLine = lines[i + 2] || "";

    // Handles:
    // 55.00 55.54
    // 2,500.002,531.54
    const amtMatch = amountLine.match(
      /([\d,]+\.\d{2})\s*([\d,]+\.\d{2})$/
    );

    if (!amtMatch) continue;

    const amount = Number(amtMatch[1].replace(/,/g, ""));
    const balance = Number(amtMatch[2].replace(/,/g, ""));

    let type = "DEBIT";
    if (prevBalance !== null && balance > prevBalance) {
      type = "CREDIT";
    }

    prevBalance = balance;
    const narrationText = narration.trim()

    txns.push({
      type,
      mode: detectMode(narration),
      amount,
      currentBalance: balance.toString(),
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      narration: narrationText,
      txnId: `TXN_${Date.now()}_${txns.length}`,
      reference: extractReferenceFromNarration(narrationText)
    });

    i += 2; // skip narration + amount lines
  }

  return txns;
}
//SBI
function getSBITransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {
    // SBI date line (two dates together)
    const dateMatch = lines[i].match(/^(\d{2}\/\d{2}\/\d{4})\d{2}\/\d{2}\/\d{4}$/);

    if (!dateMatch) {
      i++;
      continue;
    }

    const valueDate = parseDate(dateMatch[1]);
    let narration = "";
    i++;

    // Collect narration lines until amount+balance
    while (i < lines.length) {
      const amtMatch = lines[i].match(
        /(-?\d[\d,]*\.\d{2})\s*(-?\d[\d,]*\.\d{2})$/
      );

      if (amtMatch) {
        let amount = Number(amtMatch[1].replace(/,/g, ""));
        let balance = Number(amtMatch[2].replace(/,/g, ""));
        let type = amount < 0 ? "DEBIT" : "CREDIT";
        const narrationText = narration.trim()
        txns.push({
          type,
          mode: detectMode(narrationText),
          amount: Math.abs(amount),
          currentBalance: balance.toString(),
          narration: narrationText,
          valueDate,
          transactionTimestamp: `${valueDate}T00:00:00.000Z`,
          txnId: `SBI_${Date.now()}_${txns.length}`,
          reference: extractReferenceFromNarration(narrationText)
        });

        i++;
        break;
      }

      narration += " " + lines[i];
      i++;
    }
  }

  return txns;
}

//RBL
function getRBLTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const txns = [];

  const dateRegex = /^\d{2}\/\d{2}\/\d{4}$/;
  const amountBalanceRegex =
    /^\d{2}\/\d{2}\/\d{4}(-?[\d,]+\.\d{2})([\d,]+\.\d{2})$/;

  let i = 0;

  while (i < lines.length) {
    // Transaction starts with value date
    if (!dateRegex.test(lines[i])) {
      i++;
      continue;
    }

    const valueDate = parseDate(lines[i]);
    i++;

    const narrationParts = [];

    while (i < lines.length) {
      // Handle merged amount + balance cases
      const compact = lines[i].replace(/\s/g, "");
      const amtMatch = compact.match(amountBalanceRegex);

      if (amtMatch) {
        let amount = Number(amtMatch[1].replace(/,/g, ""));
        const balance = Number(amtMatch[2].replace(/,/g, ""));

        const type = amount < 0 ? "DEBIT" : "CREDIT";
        amount = Math.abs(amount);

        const narrationText = narrationParts.join(" ").replace(/\s+/g, " ").trim();

        txns.push({
          type,
          mode: detectMode(narrationText),
          amount,
          currentBalance: balance.toString(),
          narration: narrationText,
          valueDate,
          transactionTimestamp: `${valueDate}T00:00:00.000Z`,
          txnId: `RBL_${valueDate}_${txns.length + 1}`,
          reference: extractReferenceFromNarration(narrationText)
        });

        i++;
        break;
      }

      narrationParts.push(lines[i]);
      i++;
    }
  }

  return txns;
}

//PNB
function getPNBTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {
    /**
     * Handles glued formats like:
     * 14/01/2026295.0DR0.0SHORTFAL REC- ACH RTN--12-01-2026
     * 13/01/20261.0DR295.0UPI/DR/117154982940/Pawan
     */
    const m = lines[i].match(
      /^(\d{2}\/\d{2}\/\d{4})([\d,.]+)(DR|CR)([\d,.]+)(.*)$/i
    );

    if (!m) {
      i++;
      continue;
    }

    const valueDate = parseDate(m[1]);
    const amount = Number(m[2].replace(/,/g, ""));
    const type = m[3] === "DR" ? "DEBIT" : "CREDIT";
    const balance = Number(m[4].replace(/,/g, ""));
    let narration = (m[5] || "").trim();

    i++;

    // 🔁 Collect wrapped narration lines until next transaction/date/footer
    while (
      i < lines.length &&
      !/^\d{2}\/\d{2}\/\d{4}\d/.test(lines[i]) && // next txn
      !/^Date:\s*\d{2}\/\d{2}\/\d{4}/i.test(lines[i]) && // footer
      !/\*\*\*generated/i.test(lines[i]) // footer
    ) {
      narration += " " + lines[i];
      i++;
    }
    const narrationText = narration.replace(/\s+/g, " ").trim()

    txns.push({
      type,
      mode: detectMode(narrationText),
      amount,
      currentBalance: balance.toString(),
      narration: narrationText,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      txnId: `PNB_${Date.now()}_${txns.length}`,
      reference: extractReferenceFromNarration(narrationText)

    });
  }

  return txns;
}
//INDIAN BANK
function getIndianBankTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {
    /**
     * Matches:
     * "13 Jan 2026YESB0YBLUPI/SAFE"
     */
    const dateMatch = lines[i].match(
      /^(\d{1,2}\s+[A-Za-z]{3}\s+\d{4})(.*)$/
    );

    if (!dateMatch) {
      i++;
      continue;
    }

    const valueDate = parseDate(dateMatch[1]);
    let narration = dateMatch[2]?.trim() || "";
    let amount = null;
    let balance = null;
    let type = null;

    i++;

    // Collect narration until amount/balance line
    while (i < lines.length) {
      // DEBIT
      let debitMatch = lines[i].match(
        /^INR\s*([\d,.]+)\s*-INR\s*([\d,.]+)$/i
      );

      // CREDIT
      let creditMatch = lines[i].match(
        /^-INR\s*([\d,.]+)\s*INR\s*([\d,.]+)$/i
      );

      if (debitMatch) {
        amount = Number(debitMatch[1].replace(/,/g, ""));
        balance = Number(debitMatch[2].replace(/,/g, ""));
        type = "DEBIT";
        i++;
        break;
      }

      if (creditMatch) {
        amount = Number(creditMatch[1].replace(/,/g, ""));
        balance = Number(creditMatch[2].replace(/,/g, ""));
        type = "CREDIT";
        i++;
        break;
      }

      narration += " " + lines[i];
      i++;
    }
    const narrationText = narration.replace(/\s+/g, " ").trim()

    if (amount !== null && balance !== null) {
      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        narration: narrationText,
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        txnId: `INDIANBANK_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)

      });
    }
  }

  return txns;
}
//AXIS BANK
function getAxisBankTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {
    // Date line: "01-01-2024"
    const dateMatch = lines[i].match(/^(\d{2}-\d{2}-\d{4})$/);

    if (!dateMatch) {
      i++;
      continue;
    }

    const valueDate = parseDate(dateMatch[1]);
    let narration = "";
    let amount = null;
    let balance = null;
    let type = null;

    i++;

    // Collect narration until amount line
    while (i < lines.length) {
      /**
       * Amount lines look like:
       * 2000.00             7278.37
       * or
       *               100.00             7328.37
       */
      const amtMatch = lines[i].match(
        /^([\d,.]+)?\s+([\d,.]+)$/
      );

      if (amtMatch) {
        const first = amtMatch[1];
        const second = amtMatch[2];

        // If first exists → DEBIT
        if (first) {
          amount = Number(first.replace(/,/g, ""));
          balance = Number(second.replace(/,/g, ""));
          type = "DEBIT";
        } else {
          // CREDIT case
          amount = Number(second.replace(/,/g, ""));
          balance = Number(lines[i - 1].replace(/,/g, ""));
          type = "CREDIT";
        }

        i++;
        break;
      }

      narration += " " + lines[i];
      i++;
    }
    const narrationText = narration.replace(/\s+/g, " ").trim()
    if (amount !== null && balance !== null) {
      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        narration: narrationText,
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        txnId: `AXIS_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)

      });
    }
  }

  return txns;
}
//SVC
function getSVCBankTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;
  let prevBalance = null;

  while (i < lines.length) {
    // 1️⃣ Collect narration
    let narration = [];

    while (
      i < lines.length &&
      !/^\d{2}-[A-Za-z]{3}-\d{4}$/.test(lines[i])
    ) {
      narration.push(lines[i]);
      i++;
    }

    if (i >= lines.length) break;

    // 2️⃣ Transaction date
    const txnDate = parseDate(lines[i]);
    i++;

    // 3️⃣ Balance line (contains Cr/Dr)
    if (i >= lines.length) break;
    const balanceMatch = lines[i].match(
      /([\d,]+\.\d{2})\s*(Cr|Dr)/i
    );
    if (!balanceMatch) continue;

    const balance = Number(balanceMatch[1].replace(/,/g, ""));
    i++;

    // 4️⃣ Amount line
    if (i >= lines.length) break;
    const amtMatch = lines[i].match(/([\d,]+\.\d{2})/);
    if (!amtMatch) continue;

    const amount = Number(amtMatch[1].replace(/,/g, ""));
    i++;

    // 5️⃣ Value date
    let valueDate = txnDate;
    if (i < lines.length && /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(lines[i])) {
      valueDate = parseDate(lines[i]);
      i++;
    }

    // 6️⃣ Determine DEBIT / CREDIT using balance movement
    let type = "DEBIT";
    if (prevBalance !== null) {
      type = balance > prevBalance ? "CREDIT" : "DEBIT";
    }
    prevBalance = balance;

    const narrationText = narration.join(" ").replace(/\s+/g, " ").trim();

    txns.push({
      type,
      mode: detectMode(narrationText),
      amount,
      currentBalance: balance.toString(),
      txnDate,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      narration: narrationText,
      reference: extractReferenceFromNarration(narrationText),
      txnId: `SVC_${txnDate}_${txns.length}`
    });
  }

  return txns;
}

//UCO
function getTransactionsUCO(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;
  let prevBalance = null;

  while (i < lines.length) {
    /**
     * Expected row start:
     * 02-06-2025 01-06-2025 UPI 515246743675 ... 55.00 55.54
     */
    const rowStart = lines[i].match(
      /^(\d{2}-\d{2}-\d{4})\s+(\d{2}-\d{2}-\d{4})\s+(.*)$/
    );

    if (!rowStart) {
      i++;
      continue;
    }

    const txnDate = parseDate(rowStart[1]);
    const valueDate = parseDate(rowStart[2]);

    let narration = rowStart[3];
    let j = i + 1;

    // Collect narration lines until amount+balance line appears
    while (
      j < lines.length &&
      !/([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/.test(lines[j])
    ) {
      narration += " " + lines[j];
      j++;
    }

    if (j >= lines.length) {
      i = j;
      continue;
    }

    // Amount + Balance
    const amtBalMatch = lines[j].match(
      /([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/
    );

    if (!amtBalMatch) {
      i = j;
      continue;
    }

    const amount = Number(amtBalMatch[1].replace(/,/g, ""));
    const balance = Number(amtBalMatch[2].replace(/,/g, ""));

    // CREDIT / DEBIT logic — balance-based (primary), keyword fallback
    let type = "DEBIT";
    if (prevBalance !== null) {
      type = balance > prevBalance ? "CREDIT" : "DEBIT";
    } else {
      const lower = narration.toLowerCase();
      if (lower.includes("deposit") || lower.includes("cr")) {
        type = "CREDIT";
      }
    }
    prevBalance = balance;

    const narrationText = narration.replace(/\s+/g, " ").trim();

    txns.push({
      type,
      mode: detectMode(narrationText),
      amount,
      currentBalance: balance.toString(),
      txnDate,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      narration: narrationText,
      reference: extractReferenceFromNarration(narrationText),
      txnId: `UCO_${txnDate}_${txns.length}`
    });

    i = j + 1;
  }

  return txns;
}




//Kotak
function getTransactionsKotak(text) {
  if (!text) return [];

  // Check if it's the new format with (Cr)/(Dr) indicators
  if (/\d{1,3}(?:,\d{3})*\.\d{2}\s*\((?:Cr|Dr)\)/i.test(text)) {
    return getTransactionsKotakNewFormat(text);
  }

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {
    let line = lines[i];

    // 🔹 Skip noise
    if (
      /^Page\s+\d+/i.test(line) ||
      /^Savings Account/i.test(line) ||
      /^Statement Generated/i.test(line) ||
      /^DateDescription/i.test(line)
    ) {
      i++;
      continue;
    }

    // 🔹 Date can appear anywhere
    const dateMatch = line.match(/(\d{2}\s+[A-Za-z]{3}\s+\d{4})/);
    if (!dateMatch) {
      i++;
      continue;
    }

    const valueDate = parseDate(dateMatch[1]);
    let txnText = line.slice(line.indexOf(dateMatch[1]) + dateMatch[1].length).trim();
    i++;

    // 🔹 Collect multiline narration
    while (
      i < lines.length &&
      !lines[i].match(/\d{2}\s+[A-Za-z]{3}\s+\d{4}/) &&
      !/^Page\s+\d+/i.test(lines[i])
    ) {
      txnText += " " + lines[i];
      i++;
    }

    txnText = txnText.replace(/\s+/g, " ").trim();

    let amount = 0;
    let currentBalance = 0;
    let type = "DEBIT";

    // ================================
    // 🔑 KOTAK MERGED NUMBER FIX
    // ================================
    const numbers = txnText.match(/\d{1,3}(?:,\d{3})*\.\d{2}/g);
    if (!numbers || numbers.length === 0) continue;

    // last number is ALWAYS balance
    currentBalance = Number(numbers[numbers.length - 1].replace(/,/g, ""));

    if (txns.length > 0) {
      const prevBal = Number(txns[txns.length - 1].currentBalance);
      amount = Math.abs(currentBalance - prevBal);
      type = currentBalance > prevBal ? "CREDIT" : "DEBIT";
    }

    // remove balance & amount from narration
    txnText = txnText.replace(numbers.join(" "), "").trim();

    // 🔹 Extract reference
    const refMatch = txnText.match(/(UPI|IMPS|NEFT|NACH)[-:/]?\d{6,}/i);
    const reference = refMatch ? refMatch[0] : "";

    const narration = txnText
      .replace(reference, "")
      .replace(/\s+/g, " ")
      .trim();

    txns.push({
      type,
      mode: detectMode(narration),
      amount: Number(amount.toFixed(2)),
      currentBalance: currentBalance.toFixed(2),
      narration,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      txnId: `KOTAK_${Date.now()}_${txns.length}`,
      reference
    });
  }

  return txns;
}

// ================================
// KOTAK NEW FORMAT: DD-MM-YYYY with (Cr)/(Dr) indicators
// Example: 01-09-2025NEFT AXISCN...NEFTINW-1319651503100,000.00(Cr)102,489.23(Cr)
// Amount is calculated from balance differences (more reliable)
// ================================
function getTransactionsKotakNewFormat(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;
  let prevBalance = null; // Track previous balance for amount calculation

  // Date format: DD-MM-YYYY (merged with narration)
  const dateRegex = /^(\d{2}-\d{2}-\d{4})(.*)$/;

  while (i < lines.length) {
    let line = lines[i];

    // Skip noise/headers
    if (
      /^Page\s+\d+/i.test(line) ||
      /^DateNarration/i.test(line) ||
      /^Withdrawal\(Dr\)/i.test(line) ||
      /^Deposit\(Cr\)/i.test(line) ||
      /^Balance$/i.test(line) ||
      /^Period:/i.test(line) ||
      /^Cust Reln/i.test(line) ||
      /^Account No:/i.test(line) ||
      /^Currency:/i.test(line) ||
      /^Branch:/i.test(line) ||
      /^Nominee/i.test(line) ||
      /^Branch Address/i.test(line) ||
      /^Branch Phone/i.test(line) ||
      /^MICR Code/i.test(line) ||
      /^IFSC Code/i.test(line)
    ) {
      i++;
      continue;
    }

    // Check for date at start of line
    const dateMatch = line.match(dateRegex);
    if (!dateMatch) {
      i++;
      continue;
    }

    const dateStr = dateMatch[1]; // DD-MM-YYYY
    const valueDate = parseDate(dateStr);
    let txnText = dateMatch[2] || "";
    i++;

    // Collect multiline narration until next date line or page marker
    while (
      i < lines.length &&
      !dateRegex.test(lines[i]) &&
      !/^Page\s+\d+/i.test(lines[i])
    ) {
      txnText += " " + lines[i];
      i++;
    }

    txnText = txnText.replace(/\s+/g, " ").trim();

    // ================================
    // EXTRACT BALANCE FROM END (always ends with (Cr))
    // Balance is the most reliable field - always properly formatted at end
    // ================================
    const balanceRegex = /(\d{1,3}(?:,\d{3})*\.\d{2})\(Cr\)$/;
    const balanceMatch = txnText.match(balanceRegex);
    if (!balanceMatch) continue;

    const currentBalance = Number(balanceMatch[1].replace(/,/g, ""));
    let remaining = txnText.slice(0, txnText.lastIndexOf(balanceMatch[0])).trim();

    // ================================
    // CALCULATE AMOUNT FROM BALANCE DIFFERENCE (most reliable)
    // Type is determined by balance change: increase = CREDIT, decrease = DEBIT
    // ================================
    let amount = 0;
    let type = "DEBIT";

    if (prevBalance !== null) {
      amount = Math.abs(currentBalance - prevBalance);
      type = currentBalance > prevBalance ? "CREDIT" : "DEBIT";
    } else {
      // First transaction - try to extract amount from text
      // Look for the last (Dr) or (Cr) indicator to determine type
      const typeIndicator = remaining.match(/\((Dr|Cr)\)$/i);
      if (typeIndicator) {
        type = typeIndicator[1].toUpperCase() === "CR" ? "CREDIT" : "DEBIT";
        remaining = remaining.slice(0, remaining.lastIndexOf(typeIndicator[0])).trim();
      }
      // Try to find a reasonable amount at the end
      const amountMatch = remaining.match(/(\d{1,3}(?:,\d{3})*\.\d{2})$/);
      if (amountMatch) {
        amount = Number(amountMatch[1].replace(/,/g, ""));
        remaining = remaining.slice(0, remaining.lastIndexOf(amountMatch[0])).trim();
      }
    }

    // Update previous balance for next iteration
    prevBalance = currentBalance;

    // Remove any trailing (Dr) or (Cr) from remaining
    remaining = remaining.replace(/\((Dr|Cr)\)$/i, "").trim();
    // Remove any trailing amount pattern from remaining
    remaining = remaining.replace(/\d{1,3}(?:,\d{3})*\.\d{2}$/, "").trim();

    // ================================
    // EXTRACT REFERENCE from end of remaining
    // Reference patterns: UPI-XXXX, IMPS-XXXX, NEFTINW-XXXX, KPG-XXXX, CLIN-XXXX, etc.
    // ================================
    const refRegex = /((?:UPI|IMPS|NEFT|NEFTINW|KPG|CLIN|NACH|FOS\d*)[-]?\d+)$/i;
    const refMatch = remaining.match(refRegex);
    const reference = refMatch ? refMatch[1] : "";

    // Clean narration (everything before reference)
    let narration = remaining;
    if (reference) {
      narration = remaining.slice(0, remaining.lastIndexOf(reference)).trim();
    }
    narration = narration.replace(/\s+/g, " ").trim();

    txns.push({
      type,
      mode: detectMode(narration),
      amount: Number(amount.toFixed(2)),
      currentBalance: currentBalance.toFixed(2),
      narration,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      txnId: `KOTAK_${Date.now()}_${txns.length}`,
      reference
    });
  }

  return txns;
}

// ================================
// BANK OF MAHARASHTRA
// Format: [Sr No][DD/MM/YYYY][Narration][Reference][Debit]-[Balance] or [Reference]-[Credit][Balance]
// DEBIT Example: 520387235070333.00-15,518.29UPI (amount before -, balance after -)
// CREDIT Example: 520516357004-11,595.0026,724.29IMPS (- before amount indicates credit)
// ================================
function getBankOfMaharashtraTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;
  let prevBalance = null;

  // Serial number + Date merged: 122/07/2025 = Sr 1, Date 22/07/2025
  // Date format: DD/MM/YYYY
  const snoDateRegex = /^(\d+)(\d{2}\/\d{2}\/\d{4})(.*)$/;

  // Channel types at end of line (longer patterns first for correct matching)
  const channels = [
    "1001-MUMBAI SERVICE BRANCH",
    "9999-CENTRAL OFF",
    "242-DOMBIVALI(W)",
    "Mobile Banking",
    "ATM/POS",
    "IMPS",
    "NEFT",
    "RTGS",
    "UPI"
  ];

  while (i < lines.length) {
    let line = lines[i];

    // Skip headers and noise
    if (
      /^Page\s+\d+/i.test(line) ||
      /^Sr\s*No/i.test(line) ||
      /^A\.\s*Statement/i.test(line) ||
      /^Account Details/i.test(line) ||
      /^Customer Details/i.test(line) ||
      /^Home Branch Details/i.test(line) ||
      /^DebitCreditBalance/i.test(line)
    ) {
      i++;
      continue;
    }

    // Match serial number + date at start
    const dateMatch = line.match(snoDateRegex);
    if (!dateMatch) {
      i++;
      continue;
    }

    const dateStr = dateMatch[2]; // DD/MM/YYYY
    const valueDate = parseDate(dateStr);
    let txnText = dateMatch[3] || "";
    i++;

    // Collect multiline narration until next transaction or page marker
    while (
      i < lines.length &&
      !snoDateRegex.test(lines[i]) &&
      !/^Page\s+\d+/i.test(lines[i])
    ) {
      txnText += " " + lines[i];
      i++;
    }

    txnText = txnText.replace(/\s+/g, " ").trim();

    // ================================
    // PARSE FROM END: [Narration][Reference][Amount pattern][Channel]
    // ================================

    // STEP 1: Remove channel from end
    let channel = "";
    for (const ch of channels) {
      if (txnText.endsWith(ch)) {
        channel = ch;
        txnText = txnText.slice(0, -ch.length).trim();
        break;
      }
    }

    // STEP 2: Extract balance from end (properly formatted number)
    const balanceRegex = /(\d{1,3}(?:,\d{3})*\.\d{2})$/;
    const balanceMatch = txnText.match(balanceRegex);
    if (!balanceMatch) continue;

    const currentBalance = Number(balanceMatch[1].replace(/,/g, ""));
    txnText = txnText.slice(0, txnText.lastIndexOf(balanceMatch[0])).trim();

    // STEP 3: Determine type and extract amount
    // Format patterns:
    // CREDIT: ends with -[amount] (e.g., "-11,595.00")
    // DEBIT: ends with [amount]- (e.g., "333.00-")
    let amount = 0;
    let type = "DEBIT";

    // Check for CREDIT pattern: -[amount] at end
    const creditMatch = txnText.match(/-(\d{1,3}(?:,\d{3})*\.\d{2})$/);
    // Check for DEBIT pattern: [amount]- at end
    const debitMatch = txnText.match(/(\d{1,3}(?:,\d{3})*\.\d{2})-$/);

    if (creditMatch) {
      amount = Number(creditMatch[1].replace(/,/g, ""));
      type = "CREDIT";
      txnText = txnText.slice(0, txnText.lastIndexOf("-" + creditMatch[1])).trim();
    } else if (debitMatch) {
      amount = Number(debitMatch[1].replace(/,/g, ""));
      type = "DEBIT";
      txnText = txnText.slice(0, txnText.lastIndexOf(debitMatch[1])).trim();
    } else if (prevBalance !== null) {
      // Fallback: calculate from balance difference
      amount = Math.abs(currentBalance - prevBalance);
      type = currentBalance > prevBalance ? "CREDIT" : "DEBIT";
    }

    prevBalance = currentBalance;

    // STEP 4: Remove any remaining - separator
    txnText = txnText.replace(/-$/, "").trim();

    // STEP 5: Extract reference number from end (typically 12-15 digit number)
    const refMatch = txnText.match(/(\d{10,18})$/);
    const reference = refMatch ? refMatch[1] : "";
    if (reference) {
      txnText = txnText.slice(0, txnText.lastIndexOf(reference)).trim();
    }

    // Clean narration
    const narration = txnText.replace(/\s+/g, " ").trim();

    txns.push({
      type,
      mode: detectMode(narration),
      amount: Number(amount.toFixed(2)),
      currentBalance: currentBalance.toFixed(2),
      narration,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      txnId: `MAHB_${Date.now()}_${txns.length}`,
      reference,
      channel
    });
  }

  return txns;
}


function getHDFCBankTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;
  let lastBalance = null; // ⭐ added (non-breaking)

  while (i < lines.length) {
    let line = lines[i];

    // 1️⃣ Match date at start (DD/MM/YY)
    const dateMatch = line.match(/^(\d{2}\/\d{2}\/\d{2})(.*)$/);
    if (!dateMatch) {
      i++;
      continue;
    }

    const rawDate = dateMatch[1];
    const valueDate = parseDate(
      `20${rawDate.slice(6, 8)}-${rawDate.slice(3, 5)}-${rawDate.slice(0, 2)}`
    );

    let txnText = dateMatch[2].trim();
    i++;

    // 2️⃣ Collect multi-line narration
    while (
      i < lines.length &&
      !/^\d{2}\/\d{2}\/\d{2}/.test(lines[i]) &&
      !/Page No|Statement of account|HDFC BANK|Account No|Branch Code/i.test(
        lines[i]
      )
    ) {
      txnText += " " + lines[i];
      i++;
    }

    txnText = txnText.replace(/\s+/g, " ").trim();

    // Remove embedded dates
    txnText = txnText.replace(/\b\d{2}\/\d{2}\/\d{2}\b/g, "");

    // 3️⃣ Extract decimal numbers
    const rawNumbers = txnText.match(/[\d,]+\.\d{2}/g) || [];

    const numbers = [];
    for (const num of rawNumbers) {
      const idx = txnText.indexOf(num);
      if (idx > 0 && txnText[idx - 1] === "/") {
        const actualAmount = num.slice(2);
        if (actualAmount) numbers.push(actualAmount);
      } else {
        numbers.push(num);
      }
    }

    if (numbers.length < 2) continue;

    // 4️⃣ Closing balance
    const currentBalance = Number(
      numbers[numbers.length - 1].replace(/,/g, "")
    );

    // 5️⃣ Transaction amount
    const txnAmount = Number(
      numbers[numbers.length - 2].replace(/,/g, "")
    );

    // 6️⃣ CREDIT / DEBIT detection (EXTENDED, NOT REPLACED)
    let type =
      /PAYMENT FROM|REV-|REFUND|NEFT CR|IMPS CR|CREDIT/i.test(txnText)
        ? "CREDIT"
        : "DEBIT";

    // ⭐ Balance-based fallback (handles UPI formats)
    if (lastBalance !== null) {
      if (currentBalance > lastBalance) type = "CREDIT";
      else if (currentBalance < lastBalance) type = "DEBIT";
    }

    lastBalance = currentBalance;

    // 7️⃣ Clean narration
    const cleanNarration = txnText
      .replace(/[\d,]+\.\d{2}/g, "")
      .replace(/\s+/g, " ")
      .trim();

    txns.push({
      type,
      mode: detectMode(cleanNarration),
      amount: txnAmount,
      currentBalance: currentBalance.toFixed(2),
      narration: cleanNarration,
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      txnId: `HDFC_${Date.now()}_${txns.length}`,
      reference: extractReferenceFromNarration(cleanNarration),
    });
  }

  return txns;
}


function getSliceTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let i = 0;

  while (i < lines.length) {

    /* =====================================================
       1️⃣ SBI FORMAT (UNCHANGED)
    ===================================================== */
    let sbiDate = lines[i].match(
      /^(\d{2}\/\d{2}\/\d{4})\d{2}\/\d{2}\/\d{4}$/
    );

    if (sbiDate) {
      const valueDate = parseDate(sbiDate[1]);
      let narration = "";
      i++;

      while (i < lines.length) {
        const m = lines[i].match(
          /(-?\d[\d,]*\.\d{2})\s*(-?\d[\d,]*\.\d{2})$/
        );

        if (m) {
          const signedAmount = Number(m[1].replace(/,/g, ""));
          const balance = Number(m[2].replace(/,/g, ""));

          txns.push({
            type: signedAmount < 0 ? "DEBIT" : "CREDIT",
            mode: detectMode(narration),
            amount: Math.abs(signedAmount),
            currentBalance: balance.toFixed(2),
            narration: narration.trim(),
            valueDate,
            transactionTimestamp: `${valueDate}T00:00:00.000Z`,
            txnId: `SBI_${Date.now()}_${txns.length}`,
            reference: extractReferenceFromNarration(narration)
          });
          i++;
          break;
        }

        narration += " " + lines[i];
        i++;
      }
      continue;
    }

    /* =====================================================
       2️⃣ SLICE FORMAT (FULLY FIXED)
    ===================================================== */
    const dateMatch = lines[i].match(/^(\d{2}\s+[A-Za-z]{3}\s+'?\d{2})(.*)$/);
    if (!dateMatch) {
      i++;
      continue;
    }

    const valueDate = parseDate(dateMatch[1]);
    let narration = dateMatch[2] || "";
    let reference = "";
    let amount = null;
    let balance = null;
    let type = null;

    i++;

    while (i < lines.length) {
      const line = lines[i];

      // stop if next transaction starts
      if (/^\d{2}\s+[A-Za-z]{3}\s+'?\d{2}/.test(line)) break;

      // reference number
      if (/^\d{12,20}$/.test(line)) {
        reference = line;
        i++;
        continue;
      }

      /* ---------- SAME LINE ₹amount₹balance ---------- */
      let m = line.match(/(-)?₹([\d,]+(?:\.\d+)?)\s*₹([\d,]+(?:\.\d+)?)/);
      if (m) {
        type = m[1] ? "DEBIT" : "CREDIT";
        amount = Number(m[2].replace(/,/g, ""));
        balance = Number(m[3].replace(/,/g, ""));
        i++;
        break;
      }

      /* ---------- MULTI-LINE ₹amount ---------- */
      if (/^-?₹[\d,]+(?:\.\d+)?$/.test(line)) {
        const isDebit = line.startsWith("-");
        type = isDebit ? "DEBIT" : "CREDIT";
        amount = Number(line.replace(/[-₹,]/g, ""));
        i++;

        // next line MUST be balance
        if (i < lines.length && /₹[\d,]+(?:\.\d+)?/.test(lines[i])) {
          balance = Number(lines[i].replace(/[₹,]/g, ""));
          i++;
          break;
        }
      }

      narration += " " + line;
      i++;
    }

    if (amount !== null && balance !== null) {
      const narrationText = narration.replace(/\s+/g, " ").trim();

      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toFixed(2),
        narration: narrationText,
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        txnId: `SLICE_${Date.now()}_${txns.length}`,
        reference: reference || extractReferenceFromNarration(narrationText)
      });
    }
  }

  return txns;
}

//ICICI BANK
function getICICIBankTransactions(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let prevBalance = null;
  let i = 0;

  // Serial number + date (DD.MM.YYYY) merged together
  // e.g. "105.08.2025" = S.No 1, Date 05.08.2025
  // e.g. "3307.08.2025" = S.No 33, Date 07.08.2025
  const snoDateRegex = /^(\d+?)(\d{2}\.\d{2}\.\d{4})$/;
  // Merged amount + balance (both with 2 decimal places)
  // e.g. "85.004632.63" = Amount 85.00, Balance 4632.63
  const amtBalRegex = /^([\d,]+\.\d{2})([\d,]+\.\d{2})$/;

  while (i < lines.length) {
    const dateMatch = lines[i].match(snoDateRegex);
    if (!dateMatch) {
      i++;
      continue;
    }

    const dateStr = dateMatch[2]; // DD.MM.YYYY
    const valueDate = parseDate(dateStr.replace(/\./g, "/"));
    i++;

    // Collect narration lines until amount+balance line
    const narrationParts = [];

    while (i < lines.length) {
      // Check if this is an amount+balance line
      const amtMatch = lines[i].match(amtBalRegex);
      if (amtMatch) {
        const amount = Number(amtMatch[1].replace(/,/g, ""));
        const balance = Number(amtMatch[2].replace(/,/g, ""));

        let type = "DEBIT";
        if (prevBalance !== null) {
          type = balance > prevBalance ? "CREDIT" : "DEBIT";
        }
        prevBalance = balance;

        const narrationText = narrationParts.join(" ").replace(/\s+/g, " ").trim();

        txns.push({
          type,
          mode: detectMode(narrationText),
          amount,
          currentBalance: balance.toString(),
          narration: narrationText,
          valueDate,
          transactionTimestamp: `${valueDate}T00:00:00.000Z`,
          txnId: `ICICI_${valueDate}_${txns.length}`,
          reference: extractReferenceFromNarration(narrationText)
        });

        i++;
        break;
      }

      // Stop if next transaction starts
      if (snoDateRegex.test(lines[i])) break;

      narrationParts.push(lines[i]);
      i++;
    }
  }

  return txns;
}

//Generic
function getTransactionsGeneric(text) {
  if (!text) return [];

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);

  const txns = [];
  let prevBalance = null;

  for (let i = 0; i < lines.length; i++) {

    /* =====================================================
       CASE 1: OLD FORMAT (Dr / Cr) — DO NOT TOUCH
    ===================================================== */
    const oldDateMatch = lines[i].match(/\d{2}[\/-]\d{2}[\/-]\d{4}/);
    if (oldDateMatch) {
      const valueDate = parseDate(oldDateMatch[0]);
      const narration = lines[i + 1] || "";
      const amtLine = lines[i + 2] || "";

      const m = amtLine.match(/([\d,]+\.\d{2})\s*(Dr|Cr)/i);
      if (m) {
        txns.push({
          type: m[2].toUpperCase() === "CR" ? "CREDIT" : "DEBIT",
          mode: detectMode(narration),
          amount: Number(m[1].replace(/,/g, "")),
          valueDate,
          transactionTimestamp: `${valueDate}T00:00:00.000Z`,
          narration,
          txnId: `TXN_${Date.now()}_${txns.length}`
        });
        i += 2;
        continue;
      }
    }

    /* =====================================================
       CASE 2: ICICI / AXIS / SBI (DATE ON OWN LINE)
    ===================================================== */
    if (/^\d{2}-\d{2}-\d{4}$/.test(lines[i])) {

      const valueDate = parseDate(lines[i]);
      let narration = "";
      let j = i + 1;

      // Skip B/F
      if (/^B\/F$/i.test(lines[j])) j++;

      // Collect narration until merged amount+balance
      while (
        j < lines.length &&
        !/[\d,]+\.\d{2}[\d,]+\.\d{2}$/.test(lines[j])
      ) {
        narration += (narration ? " " : "") + lines[j];
        j++;
      }

      if (j >= lines.length) {
        i = j;
        continue;
      }

      /* =====================================================
         ICICI MERGED AMOUNT + BALANCE PARSER
         Examples:
         10.000.60
         100.00100.60
         7,900.007,902.60
      ===================================================== */
      const mergedMatch = lines[j].match(
        /^([\d,]+\.\d{2})([\d,]+\.\d{2})$/
      );

      if (!mergedMatch) {
        i = j;
        continue;
      }

      let amount = Number(mergedMatch[1].replace(/,/g, ""));
      let balance = Number(mergedMatch[2].replace(/,/g, ""));
      let type = "DEBIT";

      if (prevBalance !== null) {
        type = balance > prevBalance ? "CREDIT" : "DEBIT";
      }

      prevBalance = balance;
      const narrationText = narration.replace(/\s+/g, " ").trim()
      txns.push({
        type,
        mode: detectMode(narration),
        amount,
        currentBalance: balance.toString(),
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        narration: narrationText,
        txnId: `TXN_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)
      });

      i = j;
      continue;
    }

    /* =====================================================
       CASE 3: TABULAR (PSU Banks)
       DD/MM/YYYY  Description  debit  credit  balance
       Single line with date, narration, and amounts
    ===================================================== */
    const tabularMatch = lines[i].match(
      /^(\d{2}[\/\-]\d{2}[\/\-]\d{4})\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/
    );
    if (tabularMatch) {
      const valueDate = parseDate(tabularMatch[1]);
      const narrationText = tabularMatch[2].replace(/\s+/g, " ").trim();
      const debit = Number(tabularMatch[3].replace(/,/g, ""));
      const credit = Number(tabularMatch[4].replace(/,/g, ""));
      const balance = Number(tabularMatch[5].replace(/,/g, ""));

      let type = "DEBIT";
      let amount = debit;
      if (credit > 0 && debit === 0) {
        type = "CREDIT";
        amount = credit;
      } else if (prevBalance !== null) {
        type = balance > prevBalance ? "CREDIT" : "DEBIT";
        amount = debit > 0 ? debit : credit;
      }

      prevBalance = balance;

      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        narration: narrationText,
        txnId: `TXN_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)
      });
      continue;
    }

    /* =====================================================
       CASE 4: SINGLE-LINE (Yes Bank / Private banks)
       DD Mon YYYY  Description  amount  balance
    ===================================================== */
    const singleLineMatch = lines[i].match(
      /^(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/
    );
    if (singleLineMatch) {
      const valueDate = parseDate(singleLineMatch[1]);
      const narrationText = singleLineMatch[2].replace(/\s+/g, " ").trim();
      const amount = Number(singleLineMatch[3].replace(/,/g, ""));
      const balance = Number(singleLineMatch[4].replace(/,/g, ""));

      let type = "DEBIT";
      if (prevBalance !== null) {
        type = balance > prevBalance ? "CREDIT" : "DEBIT";
      }
      prevBalance = balance;

      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        narration: narrationText,
        txnId: `TXN_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)
      });
      continue;
    }

    /* =====================================================
       CASE 5: DASH COLUMNS (IDFC First / Fintech banks)
       DD-Mon-YYYY  Description  withdrawal|-  deposit|-  balance
    ===================================================== */
    const dashColMatch = lines[i].match(
      /^(\d{2}-[A-Za-z]{3}-\d{4})\s+(.+?)\s+([\d,]+\.\d{2}|-)\s+([\d,]+\.\d{2}|-)\s+([\d,]+\.\d{2})$/
    );
    if (dashColMatch) {
      const valueDate = parseDate(dashColMatch[1]);
      const narrationText = dashColMatch[2].replace(/\s+/g, " ").trim();
      const withdrawal = dashColMatch[3] === "-" ? 0 : Number(dashColMatch[3].replace(/,/g, ""));
      const deposit = dashColMatch[4] === "-" ? 0 : Number(dashColMatch[4].replace(/,/g, ""));
      const balance = Number(dashColMatch[5].replace(/,/g, ""));

      let type = "DEBIT";
      let amount = withdrawal;
      if (deposit > 0 && withdrawal === 0) {
        type = "CREDIT";
        amount = deposit;
      } else if (prevBalance !== null) {
        type = balance > prevBalance ? "CREDIT" : "DEBIT";
        amount = withdrawal > 0 ? withdrawal : deposit;
      }

      prevBalance = balance;

      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        narration: narrationText,
        txnId: `TXN_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)
      });
      continue;
    }

    /* =====================================================
       CASE 6: MULTI-LINE DATE (DD/MM/YYYY or DD-Mon-YYYY)
       Date on own line, narration below, then amounts
    ===================================================== */
    if (
      /^\d{2}[\/\-]\d{2}[\/\-]\d{4}$/.test(lines[i]) ||
      /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(lines[i])
    ) {
      const valueDate = parseDate(lines[i]);
      let narration = "";
      let j = i + 1;

      // Collect narration until amount line
      while (
        j < lines.length &&
        !/^([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/.test(lines[j]) &&
        !/^([\d,]+\.\d{2})([\d,]+\.\d{2})$/.test(lines[j]) &&
        !/^\d{2}[\/\-]/.test(lines[j])
      ) {
        narration += (narration ? " " : "") + lines[j];
        j++;
      }

      if (j >= lines.length || /^\d{2}[\/\-]/.test(lines[j])) {
        i = j;
        continue;
      }

      // Try space-separated amounts
      let amtMatch = lines[j].match(/^([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/);
      // Try merged amounts
      if (!amtMatch) {
        amtMatch = lines[j].match(/^([\d,]+\.\d{2})([\d,]+\.\d{2})$/);
      }

      if (!amtMatch) {
        i = j;
        continue;
      }

      const amount = Number(amtMatch[1].replace(/,/g, ""));
      const balance = Number(amtMatch[2].replace(/,/g, ""));
      let type = "DEBIT";

      if (prevBalance !== null) {
        type = balance > prevBalance ? "CREDIT" : "DEBIT";
      }

      prevBalance = balance;
      const narrationText = narration.replace(/\s+/g, " ").trim();

      txns.push({
        type,
        mode: detectMode(narrationText),
        amount,
        currentBalance: balance.toString(),
        valueDate,
        transactionTimestamp: `${valueDate}T00:00:00.000Z`,
        narration: narrationText,
        txnId: `TXN_${Date.now()}_${txns.length}`,
        reference: extractReferenceFromNarration(narrationText)
      });

      i = j + 1;
      continue;
    }
  }

  return txns;
}

// for exmple 
// on nS151710593500 this data withdrawal  amount is 500 and
// on  nS6408949925.000.006.24\n27  this data withdrawal  amount is 25 and
// on pty\nes\nS47316161900.000. this data withdrawal  amount is 900 

function getIndusIndTransactions(text) {
  if (!text) return [];

  const txns = [];

  // ===============================
  // 1️⃣ NORMALIZE TEXT
  // ===============================
  const cleanText = text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .replace(/DateParticularsChq No\/Ref NoWithdrawalDepositBalance/g, "")
    .trim();

  // ===============================
  // 2️⃣ SPLIT BY DATE (TXN START)
  // ===============================
  const blocks = cleanText.split(
    /(?=\d{2}\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{4})/
  );

  for (const block of blocks) {
    // ===============================
    // 3️⃣ DATE
    // ===============================
    const dateMatch = block.match(
      /^(\d{2}\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{4})/
    );
    if (!dateMatch) continue;

    const valueDate = formatDateToISO(dateMatch[1]);

    // ===============================
    // 4️⃣ AMOUNT LINE (CORE FIX)
    // Format:
    // S <ref> <withdrawal> <deposit> <balance>
    // ===============================
    const amountMatch = block.match(
      /[SD](\d+?)(\d+)\.(\d{2})(\d+)\.(\d{2})(\d+)\.(\d{2})\s*$/
    );
    if (!amountMatch) continue;

    /*
      Groups:
      [1] reference
      [2].[3] withdrawal
      [4].[5] deposit
      [6].[7] balance
    */

    const referenceNo = amountMatch[1];

    const withdrawal = parseFloat(`${amountMatch[2]}.${amountMatch[3]}`);
    const deposit = parseFloat(`${amountMatch[4]}.${amountMatch[5]}`);
    const balance = parseFloat(`${amountMatch[6]}.${amountMatch[7]}`);

    const type = deposit > 0 ? "CREDIT" : "DEBIT";
    const amount = deposit > 0 ? deposit : withdrawal;

    // ===============================
    // 5️⃣ NARRATION (SAFE MULTI-LINE)
    // ===============================
    const narration = block
      .replace(dateMatch[1], "")
      .replace(amountMatch[0], "")
      .replace(/\n/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // ===============================
    // 6️⃣ MODE DETECTION
    // ===============================
    const mode = detectMode(narration);

    txns.push({
      type,
      mode,
      amount,
      withdrawal,
      deposit,
      currentBalance: balance.toFixed(2),
      valueDate,
      transactionTimestamp: `${valueDate}T00:00:00.000Z`,
      narration,
      reference: referenceNo,
      txnId: `INDB_${referenceNo}_${valueDate}`
    });
  }

  return txns;
}


function formatDateToISO(dateStr) {
  if (!dateStr) return null;

  const parts = dateStr.trim().split(/\s+/);
  if (parts.length !== 3) return null;

  let [dd, mon, yyyy] = parts;

  const months = {
    JAN: "01",
    FEB: "02",
    MAR: "03",
    APR: "04",
    MAY: "05",
    JUN: "06",
    JUL: "07",
    AUG: "08",
    SEP: "09",
    OCT: "10",
    NOV: "11",
    DEC: "12"
  };

  mon = mon.toUpperCase();

  if (!months[mon]) return null;

  dd = dd.padStart(2, "0");

  return `${yyyy}-${months[mon]}-${dd}`;
}




function getTransactions(text) {
  const bank = detectBank(text);

  if (bank === "BANK OF BARODA") {
    return getTransactionsBOB(text);
  } else if (bank === "DBS BANK") {
    return getTransactionsDBS(text);
  }
  else if (bank === "STATE BANK OF INDIA") {
    return getSBITransactions(text);
  }
  else if (bank === "RBL BANK") {
    return getRBLTransactions(text);
  }
  else if (bank === "PUNJAB NATIONAL BANK") {
    return getPNBTransactions(text);
  }
  else if (bank === "INDIAN BANK") {
    return getIndianBankTransactions(text);
  }
  else if (bank === "AXIS BANK") {
    return getAxisBankTransactions(text);
  }
  else if (bank === "UCO BANK") {
    return getTransactionsUCO(text);
  }
  else if (bank === "SVC BANK") {
    return getSVCBankTransactions(text);
  }
  else if (bank === "KOTAK MAHINDRA BANK") {
    return getTransactionsKotak(text);
  }
  else if (bank === "HDFC BANK") {
    return getHDFCBankTransactions(text);
  }
  else if (bank === "SLICE SMALL FINANCE BANK") {
    return getSliceTransactions(text);
  }
  else if (bank === "INDUSIND BANK") {
    return getIndusIndTransactions(text);
  }
  else if (bank === "ICICI BANK") {
    return getICICIBankTransactions(text);
  }
  else if (bank === "BANK OF MAHARASHTRA") {
    return getBankOfMaharashtraTransactions(text);
  }
  return getTransactionsGeneric(text);
}


/* ================= EXTRACTION HELPERS ================= */
function extractAccountNumber(text) {
  if (!text) return null;

  const { full } = getHeaderFooterScopes(text);

  // 1️⃣ Labeled (most reliable) — EXISTING LOGIC (UNCHANGED)
  let m = text.match(
    /\b(account\s*(no|number)?)\s*[:\-]?\s*([0-9]{9,18})/i
  );
  if (m) return m[3];

  // 2️⃣ NEW: Account No. <number> (dot separator)
  m = text.match(
    /\baccount\s*no\.?\s*([0-9]{9,18})/i
  );
  if (m) return m[1];

  // 3️⃣ SBI-style unlabeled block — EXISTING
  m = text.match(
    /\b(\d{9,18})\b\s*\n\s*-\s*\n\s*SBIN\d{7}/i
  );
  if (m) return m[1];
  // 2️⃣.5 NEW: A/C number<digits> (Slice / Neo banks, no separator)
  m = text.match(
    /\ba\/?c\s*number\s*([0-9]{9,18})/i
  );
  if (m) return m[1];

  // 4️⃣ Strong fallback — EXISTING
  m = text.match(/\b\d{12,18}\b/);
  return m ? m[0] : null;

}


function extractAccountHolderName(text) {
  if (!text) return null;

  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map(l => l.replace(/\t+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 40);

  /* =========================
     0️⃣➕ PREFIX NAME FORMAT
  ========================= */
  for (const line of lines) {
    const m = line.match(
      /^(mr|mrs|ms)\.?\s*([A-Za-z]+(?:\s+[A-Za-z]+){1,4})$/i
    );
    if (m) {
      return m[2].replace(/\s+/g, " ").trim();
    }
  }

  /* =========================
   0️⃣➕ NAME WITH CKYC FORMAT (SVC / CO-OP BANK)
========================= */
  for (const line of lines) {
    const m = line.match(
      /^([A-Z][A-Z\s]{4,})\s*\(\s*CKYC[-\s]*\d+\s*\)$/i
    );
    if (m) {
      return m[1].replace(/\s+/g, " ").trim();
    }
  }

  /* =========================
     1️⃣ SAME-LINE LABEL
  ========================= */
  for (const line of lines) {
    const m = line.match(
      /\b(customer\s+name|account\s*holder\s*name|account\s*name)\s*[:\-]?\s*([A-Z][A-Z\s]{3,})/i
    );
    if (m) {
      return m[2].replace(/\s+/g, " ").trim();
    }
  }

  /* =========================
     1️⃣➕ LABEL → NEXT LINE
  ========================= */
  for (let i = 0; i < lines.length - 1; i++) {
    if (
      /\b(account\s*holder\s*names?|accountholder\s*names?|customer\s*name)\b/i.test(lines[i])
    ) {
      let name = lines[i + 1];

      // Handle "Miss." / "Mr." / "Mrs." prefix (Bank of Maharashtra format)
      if (/^(Miss|Mr|Mrs|Ms)\.?\s+/i.test(name)) {
        name = name.replace(/\s+/g, " ").trim();
        return name;
      }

      if (lines[i + 2] && /^[A-Za-z]{2,}$/.test(lines[i + 2])) {
        name += " " + lines[i + 2];
      }

      name = name.replace(/\s+/g, " ").trim();

      if (/^[A-Za-z]+(?:\s+[A-Za-z]+){1,4}$/.test(name)) {
        return name;
      }
    }
  }

  /* =========================
     2️⃣ ICICI BANK SPECIFIC FORMAT
     Name appears after branch address, before customer address
  ========================= */
  const fullText = text.replace(/\r/g, "").split("\n").map(l => l.trim()).filter(Boolean);

  // Look for ICICI bank pattern: name appears after branch address section
  for (let i = 0; i < fullText.length - 1; i++) {
    const line = fullText[i];
    // Look for lines ending with PIN code pattern (branch address end)
    if (/,\s*(?:IN|INDIA)?,?\s*\d{6}\s*$/i.test(line) || /AP,\s*IN,\s*\d{6}$/i.test(line)) {
      // Next line should be account holder name (all caps, 2-5 words)
      const nextLine = fullText[i + 1];
      if (nextLine && /^[A-Z][A-Z\s]{4,}$/.test(nextLine)) {
        const name = nextLine.replace(/\s+/g, " ").trim();
        // Verify it's not another address or header
        if (!/\b(BRANCH|BANK|ADDRESS|STATEMENT|ACCOUNT|TRANSACTION|HYDERABAD|MUMBAI|DELHI|CHENNAI)\b/i.test(name)) {
          return name;
        }
      }
    }
  }

  /* =========================
     3️⃣ FALLBACK (EXISTING)
  ========================= */
  const BLOCK_WORDS =
    /\b(bank|branch|address|account|number|type|statement|period|ifsc|micr|customer|balance|date|transaction|joint|cheque|remarks|withdrawal|deposit|amount|serial|narration|particulars|debit|credit|nomination|flag|nominee|mode|operation|gstin|primary|mobile|email|kyc|ckyc|available|total|required|maintained|channel|page|details)\b/i;

  // Also check for merged header words (without word boundaries)
  const MERGED_BLOCK_PATTERNS = /(cheque|number|transaction|remarks|withdrawal|deposit|nomination|flag)/i;

  for (const line of lines) {
    if (
      /^[A-Za-z]+(?:\s+[A-Za-z]+){1,4}$/.test(line) &&
      !BLOCK_WORDS.test(line) &&
      !MERGED_BLOCK_PATTERNS.test(line)
    ) {
      return line.replace(/\s+/g, " ").trim();
    }
  }

  return null;
}




function extractAccountInfo(text) {
  if (!text) return { ifscCode: null, accountType: "UNKNOWN" };

  const { full } = getHeaderFooterScopes(text);
  const fullText = text.toUpperCase();

  /* =========================
     IFSC (AUTHORITATIVE FIRST)
  ========================= */

  let ifscCode = null;

  // 1️⃣ Explicit RTGS / NEFT IFSC
  const labeledIFSC = fullText.match(
    /(RTGS\/NEFT\s+IFSC|NEFT\s+IFSC|IFSC\s+CODE|IFSC)\s*[:\-]?\s*([A-Z]{4}0[A-Z0-9]{6})/
  );
  if (labeledIFSC) {
    ifscCode = labeledIFSC[2];
  }

  // 2️⃣ Header / Footer IFSC
  if (!ifscCode) {
    const headerIFSC = full.match(/[A-Z]{4}0[A-Z0-9]{6}/);
    if (headerIFSC) {
      ifscCode = headerIFSC[0];
    }
  }

  // 3️⃣ Fallback – anywhere
  if (!ifscCode) {
    const anyIFSC = fullText.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/);
    if (anyIFSC) {
      ifscCode = anyIFSC[0];
    }
  }

  // 4️⃣ Fallback – based on bank name (default IFSC when not found in text)
  if (!ifscCode) {
    const bankName = detectBank(text);
    const bankToDefaultIFSC = {
      "ICICI BANK": "ICIC0000001",
      "HDFC BANK": "HDFC0000001",
      "STATE BANK OF INDIA": "SBIN0000001",
      "AXIS BANK": "UTIB0000001",
      "KOTAK MAHINDRA BANK": "KKBK0000001",
      "PUNJAB NATIONAL BANK": "PUNB0000001",
      "BANK OF BARODA": "BARB0000001",
      "CANARA BANK": "CNRB0000001",
      "UNION BANK OF INDIA": "UBIN0000001",
      "INDIAN BANK": "IDIB0000001",
      "BANK OF INDIA": "BKID0000001",
      "CENTRAL BANK OF INDIA": "CBIN0000001",
      "INDIAN OVERSEAS BANK": "IOBA0000001",
      "UCO BANK": "UCBA0000001",
      "BANK OF MAHARASHTRA": "MAHB0000001",
      "PUNJAB & SIND BANK": "PSIB0000001",
      "IDBI BANK": "IBKL0000001",
      "YES BANK": "YESB0000001",
      "INDUSIND BANK": "INDB0000001",
      "FEDERAL BANK": "FDRL0000001",
      "SOUTH INDIAN BANK": "SIBL0000001",
      "RBL BANK": "RATN0000001",
      "BANDHAN BANK": "BDBL0000001",
      "IDFC FIRST BANK": "IDFB0000001",
      "CSB BANK": "CSBK0000001",
      "JAMMU & KASHMIR BANK": "JAKA0000001",
      "KARNATAKA BANK": "KARB0000001",
      "DCB BANK": "DCBL0000001",
      "DHANLAXMI BANK": "DLXB0000001",
      "NAINITAL BANK": "NTBL0000001",
      "AU SMALL FINANCE BANK": "AUBL0000001",
      "EQUITAS SMALL FINANCE BANK": "ESFB0000001",
      "UJJIVAN SMALL FINANCE BANK": "UJVN0000001",
      "JANA SMALL FINANCE BANK": "JSFB0000001",
      "SURYODAY SMALL FINANCE BANK": "SURY0000001",
      "SLICE SMALL FINANCE BANK": "NESF0000001",
      "PAYTM PAYMENTS BANK": "PYTM0000001",
      "AIRTEL PAYMENTS BANK": "AIRP0000001",
      "INDIA POST PAYMENTS BANK": "IPOS0000001",
      "FINO PAYMENTS BANK": "FINO0000001",
      "DBS BANK": "DBSS0000001",
      "SVC BANK": "SVCB0000001",
    };
    if (bankName && bankToDefaultIFSC[bankName]) {
      ifscCode = bankToDefaultIFSC[bankName];
    }
  }

  /* =========================
     ACCOUNT TYPE (ROBUST)
  ========================= */
  let accountType = "UNKNOWN";

  // 0️⃣ Explicit label (NEW – highest priority)
  const labeledAccountType = fullText.match(
    /ACCOUNT\s+TYPE\s*[:\-]?\s*(SAVINGS|CURRENT|SALARY|NRE|NRO|OVERDRAFT)/i
  );
  if (labeledAccountType) {
    accountType = labeledAccountType[1].toUpperCase();
  }

  // ⬇️ Existing logic (UNCHANGED)
  else if (/SALARY\s+ACCOUNT/i.test(fullText))
    accountType = "SALARY";
  else if (/\bNRE\b/i.test(fullText))
    accountType = "NRE";
  else if (/\bNRO\b/i.test(fullText))
    accountType = "NRO";
  else if (/SAVINGS?|SB\b|SAVING\s+ACCOUNT|UPI/i.test(fullText))
    accountType = "SAVINGS";
  else if (/CURRENT\s+ACCOUNT|C\/A\b|CA\b/i.test(fullText))
    accountType = "CURRENT";
  else if (/OVERDRAFT|OD\b/i.test(fullText))
    accountType = "OVERDRAFT";

  return { ifscCode, accountType };
}


function extractStatementPeriod(text) {
  if (!text) return { startDate: null, endDate: null };

  const { full } = getHeaderFooterScopes(text);
  const clean = full.replace(/\t+/g, " ").replace(/\s+/g, " ");

  /* =========================
     ✅ BANK OF MAHARASHTRA FORMAT
     "from to 6025496612522/07/202522/01/2026"
     Account + StartDate + EndDate merged together
  ========================= */
  let m = text.match(
    /from\s+to\s+\d{10,12}(\d{2}\/\d{2}\/\d{4})(\d{2}\/\d{2}\/\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[2])
    };
  }

  /* =========================
     ✅ SLICE / NESF FORMAT
     01 Apr '25 - 31 Mar '26
  ========================= */
  m = clean.match(
    /\b(\d{1,2}\s+[A-Za-z]{3})\s+'(\d{2})\s*(to|-|–)\s*(\d{1,2}\s+[A-Za-z]{3})\s+'(\d{2})/i
  );
  if (m) {
    return {
      startDate: normalizeTextMonthDate(`${m[1]} 20${m[2]}`),
      endDate: normalizeTextMonthDate(`${m[4]} 20${m[5]}`)
    };
  }

  /* =========================
     0️⃣ Period 
  ========================= */
  m = clean.match(
    /\bperiod\b\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\s*(to|-|–)\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[3])
    };
  }

  /* =========================
     From : DD/MM/YYYY To : DD/MM/YYYY
  ========================= */
  m = clean.match(
    /\bfrom\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\s*to\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[2])
    };
  }

  /* =========================
     Period: DD-MM-YYYY to DD-MM-YYYY
     (KOTAK)
  ========================= */
  m = clean.match(
    /\bperiod\b\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\s*(to|-|–)\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[3])
    };
  }

  /* =========================
     AXIS BANK
     for the period from DD/MM/YYYY to DD/MM/YYYY
  ========================= */
  m = clean.match(
    /\bfor\s+the\s+period\b.*?\bfrom\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\s*\bto\b\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[2])
    };
  }

  /* =========================
     For Period: DD-MM-YYYY to DD-MM-YYYY
  ========================= */
  m = clean.match(
    /\bfor\s+period\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\s*(to|-|–)\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[3])
    };
  }

  /* =========================
     From : DD-MM-YYYY To : DD-MM-YYYY
  ========================= */
  m = clean.match(
    /\bfrom\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\s*(to|-|–)\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i
  );
  if (m) {
    return {
      startDate: normalizeNumericDate(m[1]),
      endDate: normalizeNumericDate(m[3])
    };
  }

  /* =========================
     DD-MMM-YYYY to DD-MMM-YYYY
  ========================= */
  m = clean.match(
    /\b(\d{1,2}-[A-Za-z]{3}-\d{4})\s*(to|-|–)\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeDDMMMYYYY(m[1]),
      endDate: normalizeDDMMMYYYY(m[3])
    };
  }

  /* =========================
     DD Mon YYYY to DD Mon YYYY
  ========================= */
  m = clean.match(
    /\b(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})\s*(to|-|–)\s*(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeTextMonthDate(m[1]),
      endDate: normalizeTextMonthDate(m[3])
    };
  }

  /* =========================
     Month DD, YYYY - Month DD, YYYY
  ========================= */
  m = clean.match(
    /\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{4})\s*(to|-|–)\s*([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeMonthDDYYYY(`${m[1]} ${m[2]} ${m[3]}`),
      endDate: normalizeMonthDDYYYY(`${m[5]} ${m[6]} ${m[7]}`)
    };
  }

  /* =========================
     From: DD-MMM-YYYY To: DD-MMM-YYYY
     (UCO / SVC / CO-OP / URBAN BANKS)
  ========================= */
  m = clean.match(
    /\bfrom\s*[:\-]?\s*(\d{1,2}-[A-Za-z]{3}-\d{4})\s*\bto\b\s*[:\-]?\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i
  );
  if (m) {
    return {
      startDate: normalizeDDMMMYYYY(m[1]),
      endDate: normalizeDDMMMYYYY(m[2])
    };
  }

  return { startDate: null, endDate: null };
}


function normalizeTextMonthDate(d) {
  const [dd, mon, yyyy] = d.split(" ");
  const MONTHS = {
    jan: "01", feb: "02", mar: "03", apr: "04",
    may: "05", jun: "06", jul: "07", aug: "08",
    sep: "09", oct: "10", nov: "11", dec: "12"
  };
  return `${yyyy}-${MONTHS[mon.toLowerCase().slice(0, 3)]}-${dd.padStart(2, "0")}`;
}

function normalizeNumericDate(d) {
  const [dd, mm, yyyy] = d.split(/[\/\-]/);
  return `${yyyy.length === 2 ? "20" + yyyy : yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
}

function normalizeDDMMMYYYY(d) {
  const [dd, mon, yyyy] = d.split("-");
  const MONTHS = {
    jan: "01", feb: "02", mar: "03", apr: "04",
    may: "05", jun: "06", jul: "07", aug: "08",
    sep: "09", oct: "10", nov: "11", dec: "12"
  };
  return `${yyyy}-${MONTHS[mon.toLowerCase()]}-${dd.padStart(2, "0")}`;
}
function normalizeMonthDDYYYY(d) {
  const [mon, dd, yyyy] = d.split(" ");
  const MONTHS = {
    january: "01", february: "02", march: "03", april: "04",
    may: "05", june: "06", july: "07", august: "08",
    september: "09", october: "10", november: "11", december: "12"
  };
  return `${yyyy}-${MONTHS[mon.toLowerCase()]}-${dd.padStart(2, "0")}`;
}







function parseDate(d) {
  if (!d) return null;

  d = d.replace(/\s+/g, " ").trim();

  // yyyy-mm-dd
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;

  // dd/mm/yyyy or dd-mm-yyyy
  if (/^\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}$/.test(d)) {
    let [dd, mm, yyyy] = d.split(/[\/-]/);
    if (yyyy.length === 2) yyyy = `20${yyyy}`;
    return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  }

  // dd Mon yyyy  (01 Jun 2025)
  let m = d.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{2,4})$/);
  if (m) {
    return formatMonthDate(m[2], m[1], m[3]);
  }

  // Mon dd yyyy  (Jun 01 2025)
  m = d.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{2,4})$/);
  if (m) {
    return formatMonthDate(m[1], m[2], m[3]);
  }

  const date = new Date(d);
  if (!isNaN(date)) return date.toISOString().split("T")[0];

  return null;
}

function formatMonthDate(month, day, year) {
  const MONTHS = {
    JANUARY: "01", FEBRUARY: "02", MARCH: "03", APRIL: "04",
    MAY: "05", JUNE: "06", JULY: "07", AUGUST: "08",
    SEPTEMBER: "09", OCTOBER: "10", NOVEMBER: "11", DECEMBER: "12",
    JAN: "01", FEB: "02", MAR: "03", APR: "04",
    JUN: "06", JUL: "07", AUG: "08", SEP: "09",
    OCT: "10", NOV: "11", DEC: "12"
  };

  if (year.length === 2) year = `20${year}`;

  return `${year}-${MONTHS[month.toUpperCase()]}-${day.padStart(2, "0")}`;
}




function detectBank(text) {
  if (!text) return "UNKNOWN";

  const normalize = t =>
    t.toLowerCase().replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();

  const lines = text.split(/\r?\n/);

  // Header + Footer only
  const topScope = normalize(lines.slice(0, 120).join(" "));
  const bottomScope = normalize(lines.slice(-120).join(" "));
  const fullScope = `${topScope} ${bottomScope}`;

  /* =========================
     IFSC FIRST (AUTHORITATIVE)
  ========================= */
  const ifscMatch = fullScope.match(/[a-z]{4}0[a-z0-9]{6}/);
  if (ifscMatch) {
    const ifsc = ifscMatch[0].toUpperCase();


    if (ifsc.startsWith("SBIN0")) return "STATE BANK OF INDIA";
    if (ifsc.startsWith("ICIC0")) return "ICICI BANK";
    if (ifsc.startsWith("DBSS0")) return "DBS BANK";
    if (ifsc.startsWith("FDRL0")) return "FEDERAL BANK";


    if (ifsc.startsWith("BARB0")) return "BANK OF BARODA";
    if (ifsc.startsWith("RATN0")) return "RBL BANK";
    if (ifsc.startsWith("CNRB0")) return "CANARA BANK";
    if (ifsc.startsWith("IDIB0")) return "INDIAN BANK";
    if (ifsc.startsWith("PUNB0")) return "PUNJAB NATIONAL BANK";
    if (ifsc.startsWith("UTIB0")) return "AXIS BANK";
    if (ifsc.startsWith("UCBA0")) return "UCO BANK";
    if (ifsc.startsWith("SVCB0")) return "SVC BANK";
    if (ifsc.startsWith("KKBK0")) return "KOTAK MAHINDRA BANK";
    if (ifsc.startsWith("NESF0")) return "SLICE SMALL FINANCE BANK";
    if (ifsc.startsWith("INDB0")) return "INDUSIND BANK";
    if (ifsc.startsWith("HDFC0")) return "HDFC BANK";

    // PSU Banks
    if (ifsc.startsWith("BKID0")) return "BANK OF INDIA";
    if (ifsc.startsWith("UBIN0")) return "UNION BANK OF INDIA";
    if (ifsc.startsWith("CBIN0")) return "CENTRAL BANK OF INDIA";
    if (ifsc.startsWith("MAHB0")) return "BANK OF MAHARASHTRA";
    if (ifsc.startsWith("IOBA0")) return "INDIAN OVERSEAS BANK";
    if (ifsc.startsWith("PSIB0")) return "PUNJAB & SIND BANK";
    if (ifsc.startsWith("IBKL0")) return "IDBI BANK";

    // Private Banks
    if (ifsc.startsWith("YESB0")) return "YES BANK";
    if (ifsc.startsWith("BDBL0")) return "BANDHAN BANK";
    if (ifsc.startsWith("IDFB0")) return "IDFC FIRST BANK";
    if (ifsc.startsWith("SIBL0")) return "SOUTH INDIAN BANK";
    if (ifsc.startsWith("KVBL0")) return "KARUR VYSYA BANK";
    if (ifsc.startsWith("CIUB0")) return "CITY UNION BANK";
    if (ifsc.startsWith("TMBL0")) return "TAMILNAD MERCANTILE BANK";
    if (ifsc.startsWith("CSBK0")) return "CSB BANK";
    if (ifsc.startsWith("JAKA0")) return "JAMMU & KASHMIR BANK";
    if (ifsc.startsWith("KARB0")) return "KARNATAKA BANK";
    if (ifsc.startsWith("DCBL0")) return "DCB BANK";
    if (ifsc.startsWith("DLXB0")) return "DHANLAXMI BANK";
    if (ifsc.startsWith("NTBL0")) return "NAINITAL BANK";

    // Small Finance Banks
    if (ifsc.startsWith("AUBL0")) return "AU SMALL FINANCE BANK";
    if (ifsc.startsWith("ESFB0")) return "EQUITAS SMALL FINANCE BANK";
    if (ifsc.startsWith("UJVN0")) return "UJJIVAN SMALL FINANCE BANK";
    if (ifsc.startsWith("JSFB0")) return "JANA SMALL FINANCE BANK";
    if (ifsc.startsWith("SURY0")) return "SURYODAY SMALL FINANCE BANK";

    // Payments Banks
    if (ifsc.startsWith("PYTM0")) return "PAYTM PAYMENTS BANK";
    if (ifsc.startsWith("AIRP0")) return "AIRTEL PAYMENTS BANK";
    if (ifsc.startsWith("IPOS0")) return "INDIA POST PAYMENTS BANK";
    if (ifsc.startsWith("FINO0")) return "FINO PAYMENTS BANK";
  }

  /* =========================
     HEADER / FOOTER NAME
  ========================= */
  if (
    /\bcustomer\s*id\d{10,}\b/i.test(fullScope) &&
    /\baccount\s*opening\b/i.test(fullScope) &&
    /\ba\/?c\s*number\d{10,}\b/i.test(fullScope)
  ) {
    return "SLICE SMALL FINANCE BANK";
  }
  /* =========================
   INDUSIND BANK (PRODUCT BASED)
========================= */
  if (
    /\bindus\s+comfort\s+optima\b/i.test(fullScope) ||
    /\bproduct\s+description:\s*indus\b/i.test(fullScope) ||
    /\bindusind\b/i.test(fullScope)
  ) {
    return "INDUSIND BANK";
  }


  if (/\bstate\s+bank\s+of\s+india\b|\bsbi\b/.test(fullScope))
    return "STATE BANK OF INDIA";

  if (/\bicici\s+bank\b/.test(fullScope))
    return "ICICI BANK";

  if (/\bdbs\s+bank\b/.test(fullScope))
    return "DBS BANK";

  if (/\bfederal\s+bank\s+lt?d?\b/.test(fullScope))
    return "FEDERAL BANK";


  if (/\bbank\s+of\s+baroda\b|\bbob\b/.test(fullScope))
    return "BANK OF BARODA";

  if (/\brbl\s+bank\b/.test(fullScope))
    return "RBL BANK";

  if (/\bcanara\s+bank\b|\bcanara\s+sb\b/.test(fullScope))
    return "CANARA BANK";

  if (/\bindian\s+bank\b/.test(fullScope))
    return "INDIAN BANK";

  if (/\bpunjab\s+national\s+bank\b|\bpnb\b/.test(fullScope))
    return "PUNJAB NATIONAL BANK";
  if (/\baxis\s+bank\b/.test(fullScope))
    return "AXIS BANK";
  if (/\buco\s+bank\b|\bunited\s+commercial\s+bank\b/.test(fullScope))
    return "UCO BANK";
  if (
    /\bsvc\s+bank\b|\bshamrao\s+vithal\b|\bco[-\s]?operative\s+bank\b/i.test(fullScope)
  ) {
    return "SVC BANK";
  }
  if (/\bkotak\s+mahindra\s+bank\b|\bkotak\s+bank\b|\bkmbl\b|\bkotak\s+mahindra\b/.test(fullScope)) {
    return "KOTAK MAHINDRA BANK";
  }
  if (/\bhdfc\s+bank\b|@okhdfc|hdfcbank/i.test(fullScope)) return "HDFC BANK";

  if (
    /\bslice\s+small\s+finance\s+bank\b|\bnorth\s+east\s+small\s+finance\s+bank\b|\bslice\b/.test(fullScope)
  ) {
    return "SLICE SMALL FINANCE BANK";
  }

  /* =========================
     30+ ADDITIONAL INDIAN BANKS (NAME-BASED)
  ========================= */

  // PSU Banks (careful: "bank of india" must NOT match "state bank of india")
  if (/\bbank\s+of\s+india\b/.test(fullScope) && !/\bstate\s+bank\b/.test(fullScope))
    return "BANK OF INDIA";
  if (/\bunion\s+bank\s+of\s+india\b|\bunion\s+bank\b/.test(fullScope))
    return "UNION BANK OF INDIA";
  if (/\bcentral\s+bank\s+of\s+india\b|\bcentral\s+bank\b/.test(fullScope))
    return "CENTRAL BANK OF INDIA";
  if (/\bbank\s+of\s+maharashtra\b/.test(fullScope))
    return "BANK OF MAHARASHTRA";
  if (/\bindian\s+overseas\s+bank\b|\biob\b/.test(fullScope))
    return "INDIAN OVERSEAS BANK";
  if (/\bpunjab\s+&?\s*sind\s+bank\b|\bpsb\b/.test(fullScope))
    return "PUNJAB & SIND BANK";
  if (/\bidbi\s+bank\b/.test(fullScope))
    return "IDBI BANK";

  // Private Banks
  if (/\byes\s+bank\b/.test(fullScope))
    return "YES BANK";
  if (/\bbandhan\s+bank\b/.test(fullScope))
    return "BANDHAN BANK";
  if (/\bidfc\s+first\s+bank\b|\bidfc\s+first\b/.test(fullScope))
    return "IDFC FIRST BANK";
  if (/\bsouth\s+indian\s+bank\b/.test(fullScope))
    return "SOUTH INDIAN BANK";
  if (/\bkarur\s+vysya\s+bank\b|\bkvb\b/.test(fullScope))
    return "KARUR VYSYA BANK";
  if (/\bcity\s+union\s+bank\b|\bcub\b/.test(fullScope))
    return "CITY UNION BANK";
  if (/\btamilnad\s+mercantile\s+bank\b|\btmb\b/.test(fullScope))
    return "TAMILNAD MERCANTILE BANK";
  if (/\bcsb\s+bank\b|\bcatholic\s+syrian\s+bank\b/.test(fullScope))
    return "CSB BANK";
  if (/\bjammu\s+&?\s*kashmir\s+bank\b|\bj\s*&?\s*k\s+bank\b/.test(fullScope))
    return "JAMMU & KASHMIR BANK";
  if (/\bkarnataka\s+bank\b/.test(fullScope))
    return "KARNATAKA BANK";
  if (/\bdcb\s+bank\b/.test(fullScope))
    return "DCB BANK";
  if (/\bdhanlaxmi\s+bank\b/.test(fullScope))
    return "DHANLAXMI BANK";
  if (/\bnainital\s+bank\b/.test(fullScope))
    return "NAINITAL BANK";

  // Small Finance Banks
  if (/\bau\s+small\s+finance\s+bank\b|\bau\s+bank\b/.test(fullScope))
    return "AU SMALL FINANCE BANK";
  if (/\bequitas\s+small\s+finance\s+bank\b|\bequitas\b/.test(fullScope))
    return "EQUITAS SMALL FINANCE BANK";
  if (/\bujjivan\s+small\s+finance\s+bank\b|\bujjivan\b/.test(fullScope))
    return "UJJIVAN SMALL FINANCE BANK";
  if (/\bjana\s+small\s+finance\s+bank\b|\bjana\s+bank\b/.test(fullScope))
    return "JANA SMALL FINANCE BANK";
  if (/\bsuryoday\s+small\s+finance\s+bank\b|\bsuryoday\b/.test(fullScope))
    return "SURYODAY SMALL FINANCE BANK";

  // Payments Banks
  if (/\bpaytm\s+payments\s+bank\b|\bpaytm\s+bank\b/.test(fullScope))
    return "PAYTM PAYMENTS BANK";
  if (/\bairtel\s+payments\s+bank\b/.test(fullScope))
    return "AIRTEL PAYMENTS BANK";
  if (/\bindia\s+post\s+payments\s+bank\b|\bippb\b/.test(fullScope))
    return "INDIA POST PAYMENTS BANK";
  if (/\bfino\s+payments\s+bank\b|\bfino\b/.test(fullScope))
    return "FINO PAYMENTS BANK";

  return "UNKNOWN";
}

function detectMode(narration) {
  if (/upi/i.test(narration)) return "UPI";
  if (/neft/i.test(narration)) return "NEFT";
  if (/imps/i.test(narration)) return "IMPS";
  if (/rtgs/i.test(narration)) return "RTGS";
  return "OTHERS";
}





/* ================= BRE PAYLOAD ================= */

export function buildBREPayload({ metadata, transactions }) {

  return {
    user_id: `user_${Date.now()}`,
    reference_id: `ref_${Date.now()}`,
    input_data: {
      cutoff_date: new Date().toISOString().split("T")[0],
      raw_data: {
        metadata: {
          currency: "INR",
          bank_name: metadata.bank_name,
          ifsc_code: metadata.ifsc_code,
          account_type: metadata.account_type,
          employer_name: "",
          account_number: metadata.account_number,
          account_holder_name: metadata.account_holder_name,
          statement_fetch_date: metadata.statement_fetch_date,
          statement_start_date: metadata.statement_start_date,
          statement_end_date: metadata.statement_end_date
        },
        transaction_data: transactions
      }
    }
  };
}

// /* ================= FINFACTOR → BRE ================= */

export async function fromFinFactor(customer) {
  const fi = customer.externalApiResponse.fiFetch.response.body[0];
  const obj = fi.fiObjects[0];

  return buildBREPayload({
    metadata: {
      bank_name: fi.fipName,
      ifsc_code: obj.Summary.ifscCode,
      account_type: obj.Summary.type,
      account_number: obj.maskedAccNumber,
      account_holder_name: obj.Profile.Holders.Holder.name,
      statement_fetch_date: obj.Summary.balanceDateTime,
      statement_start_date: obj.Transactions.startDate,
      statement_end_date: obj.Transactions.endDate
    },
    transactions: customer.finfactor.transactions
  });
}

// /* ================= PDF → BRE ================= */

export function fromPDF(parsed) {
  return buildBREPayload({
    metadata: {
      bank_name: parsed.bankName,
      ifsc_code: parsed.accountInfo.ifscCode,
      account_type: parsed.accountInfo.accountType,
      account_number: parsed.account_number,
      account_holder_name: parsed.account_holder_name,
      statement_fetch_date: new Date(),
      statement_start_date: parsed.statementPeriod.startDate,
      statement_end_date: parsed.statementPeriod.endDate
    },
    transactions: parsed.transactions
  });
}

/* ================= ORCHESTRATOR ================= */

export async function processBankStatement({ customerId, pdfBuffer }) {
  let brePayload, source;

  if (customerId) {
    const customer = await CustomerModel.findById(customerId).lean();
    if (customer?.externalApiResponse?.fiFetch) {
      brePayload = await fromFinFactor(customer);
      source = "FINFACTOR";
    }
  }

  if (!brePayload) {
    if (!pdfBuffer) throw new Error("PDF required");
    const parsed = await parsePDFStatement(pdfBuffer);

    // await CustomerModel.findByIdAndUpdate(
    //   customerId,
    //   {
    //     $set: {
    //       "finfactor.transactions": parsed.transactions
    //     }
    //   },
    //   { new: true }
    // );
    brePayload = fromPDF(parsed);
    source = "PDF";
  }

  // try {
  //   const breResponse = await callBRE({ payload: brePayload, customerId: customerId });
  //   return { success: true, source, breResponse };
  // } catch (err) {
  //   return {
  //     success: false,
  //     source,
  //     message: "BRE service unavailable",
  //     error: err?.response?.data || err.message
  //   };
  // }
}



export async function statementFromPDF({ pdfBuffer }) {
  try {
    if (!pdfBuffer) {
      throw new Error("PDF is required");
    }

    // 1️⃣ Parse PDF
    const parsed = await parsePDFStatement(pdfBuffer);
    // // 2️⃣ Save transactions to customer (optional)
    // if (customerId) {
    //   await CustomerModel.findByIdAndUpdate(
    //     customerId,
    //     {
    //       $set: {
    //         "finfactor.transactions": parsed.transactions,
    //         "finfactor.source": "PDF",
    //         "finfactor.updatedAt": new Date()
    //       }
    //     }
    //   );
    // }

    // 3️⃣ Consistent success response
    return {
      success: true,
      source: "PDF",
      transactions: parsed
    };

  } catch (err) {
    return {
      success: false,
      source: "PDF",
      message: err.message
    };
  }
}

