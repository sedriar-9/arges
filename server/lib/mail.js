// Turning raw mail from the connectors into classified rows.
import { classify, DEFAULT_RULES, normaliseCountry } from "./engine.js";

export const DAY = 86400_000;

export function rulesFrom(settings) {
  return [...DEFAULT_RULES, ...(settings.customRules || [])];
}

// Classify one mail. Spam is checked because university mail sometimes lands
// there, but junk must not be High, so spam is capped at Medium.
export function classifyMail(m, rules, settings) {
  const cls = classify(
    { subject: m.subject, snippet: m.snippet, body: m.body, fromEmail: m.from_email },
    { rules, trustedDomains: settings.trustedDomains }
  );
  return {
    priority: m.spam && cls.priority === "high" ? "medium" : cls.priority,
    reasons: m.spam && cls.flagged ? ["In spam folder", ...cls.reasons] : cls.reasons,
    country: cls.country,
    finance: cls.finance,
    flagged: cls.flagged,
  };
}

export function splitAddress(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: "", email: s.toLowerCase() };
}

// Find the student's own display name in a "To:" header such as
// "Rahul Sharma <rahul@gmail.com>, Office <office@uni.it>".
export function nameFromTo(toRaw, account) {
  for (const part of String(toRaw || "").split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const { name, email } = splitAddress(part);
    if (email === account && name && !name.includes("@") && name.length <= 80) return name;
  }
  return "";
}

export { normaliseCountry };
