// relaybot. — classification engine (shared by background, panel, options)
// Pure functions. No DOM, no chrome.* so it runs in the service worker and pages.

// ---- Countries -------------------------------------------------------------
// Canonical country keys + display label + short tag shown in the UI.
export const COUNTRIES = [
  { key: "uk",          label: "United Kingdom", tag: "UK" },
  { key: "italy",       label: "Italy",          tag: "Italy" },
  { key: "malta",       label: "Malta",          tag: "Malta" },
  { key: "europe",      label: "Europe (other)", tag: "EU" },
  { key: "usa",         label: "USA",            tag: "USA" },
  { key: "canada",      label: "Canada",         tag: "Canada" },
  { key: "australia",   label: "Australia",      tag: "AUS" },
  { key: "newzealand",  label: "New Zealand",    tag: "NZ" },
  { key: "malaysia",    label: "Malaysia",       tag: "Malaysia" },
  { key: "southkorea",  label: "South Korea",    tag: "Korea" },
  { key: "japan",       label: "Japan",          tag: "Japan" },
  { key: "other",       label: "Other",          tag: "Other" },
];

export const COUNTRY_LABEL = Object.fromEntries(COUNTRIES.map(c => [c.key, c.label]));
export const COUNTRY_TAG = Object.fromEntries(COUNTRIES.map(c => [c.key, c.tag]));

// Normalise whatever the user typed in a roster ("UK", "u.k.", "england") to a key.
const COUNTRY_ALIASES = {
  uk: "uk", "u.k.": "uk", "u.k": "uk", "united kingdom": "uk", england: "uk",
  britain: "uk", "great britain": "uk", gb: "uk", scotland: "uk", wales: "uk",
  italy: "italy", italia: "italy", it: "italy",
  malta: "malta",
  europe: "europe", eu: "europe", schengen: "europe", germany: "europe",
  france: "europe", spain: "europe", portugal: "europe", netherlands: "europe",
  ireland: "europe", poland: "europe", sweden: "europe", finland: "europe",
  denmark: "europe", norway: "europe", austria: "europe", belgium: "europe",
  switzerland: "europe", greece: "europe", "czech republic": "europe",
  czechia: "europe", hungary: "europe", latvia: "europe", lithuania: "europe",
  estonia: "europe", croatia: "europe", cyprus: "europe", luxembourg: "europe",
  usa: "usa", us: "usa", "u.s.": "usa", "u.s.a.": "usa", america: "usa",
  "united states": "usa", "united states of america": "usa",
  canada: "canada", ca: "canada",
  australia: "australia", aus: "australia", au: "australia",
  "new zealand": "newzealand", nz: "newzealand", newzealand: "newzealand",
  malaysia: "malaysia", my: "malaysia",
  "south korea": "southkorea", korea: "southkorea", "republic of korea": "southkorea",
  southkorea: "southkorea", kr: "southkorea",
  japan: "japan", jp: "japan",
  other: "other", "": "other",
};

export function normaliseCountry(raw) {
  if (!raw) return "other";
  const k = String(raw).trim().toLowerCase();
  return COUNTRY_ALIASES[k] || (COUNTRY_LABEL[k] ? k : "other");
}

// ---- Keyword rules ---------------------------------------------------------
// Each rule: phrase (lowercased), weight, and a human reason shown in the reader.
// Weight drives priority:  >=7 High, >=4 Medium, else flagged-Normal.
// `country` (optional) lets a matched phrase also *infer* the destination.

function R(phrase, weight, reason, country) {
  return { phrase, weight, reason, country: country || null };
}

// Global — admissions
const ADMISSIONS = [
  R("offer letter", 8, "Offer letter"),
  R("letter of offer", 8, "Offer letter"),
  R("conditional offer", 8, "Conditional offer"),
  R("unconditional offer", 9, "Unconditional offer"),
  R("offer of admission", 8, "Offer of admission"),
  R("letter of acceptance", 8, "Letter of acceptance"),
  R("admission offer", 8, "Admission offer"),
  R("you have been accepted", 9, "Acceptance"),
  R("congratulations", 4, "Possible acceptance"),
  R("admitted to", 7, "Admission"),
  R("your application has been accepted", 9, "Application accepted"),
  R("enrolment confirmation", 6, "Enrolment confirmation"),
  R("enrollment confirmation", 6, "Enrolment confirmation"),
  R("confirmation of enrolment", 7, "Confirmation of enrolment"),
  R("offer of place", 8, "Offer of place"),
  R("certificate of admission", 8, "Certificate of admission", "southkorea"),
  R("admission letter", 8, "Admission letter"),
];

// Global — fees / deposit / documents
const FEES = [
  R("tuition fee", 5, "Tuition fee"),
  R("tuition deposit", 6, "Tuition deposit"),
  R("deposit payment", 6, "Deposit"),
  R("pay your deposit", 6, "Deposit requested"),
  R("initial deposit", 6, "Deposit"),
  R("fee payment", 5, "Fee payment"),
  R("registration fee", 5, "Registration fee"),
  R("application fee", 4, "Application fee"),
  R("financial documents", 5, "Financial documents"),
  R("proof of funds", 6, "Proof of funds"),
  R("bank statement", 4, "Bank statement"),
];

// Global — visa
const VISA = [
  R("visa application", 7, "Visa application"),
  R("visa appointment", 8, "Visa appointment"),
  R("appointment date", 6, "Appointment date"),
  R("embassy appointment", 8, "Embassy appointment"),
  R("consulate appointment", 8, "Consulate appointment"),
  R("biometric", 6, "Biometrics"),
  R("biometrics appointment", 8, "Biometrics appointment"),
  R("visa interview", 8, "Visa interview"),
  R("interview appointment", 7, "Interview appointment"),
  R("visa granted", 9, "Visa granted"),
  R("visa approved", 9, "Visa approved"),
  R("visa approval", 8, "Visa approval"),
  R("visa issued", 9, "Visa issued"),
  R("visa refused", 9, "Visa refused"),
  R("visa rejected", 9, "Visa rejected"),
  R("visa decision", 8, "Visa decision"),
  R("residence permit", 7, "Residence permit"),
  R("study permit", 8, "Study permit", "canada"),
  R("passport", 4, "Passport"),
  R("passport ready", 7, "Passport ready"),
  R("your passport is ready", 8, "Passport ready"),
];

// Global — finance (refunds / payments)
const FINANCE = [
  R("refund", 7, "Refund", null),
  R("refunded", 7, "Refund issued"),
  R("refund has been processed", 8, "Refund processed"),
  R("refund request", 6, "Refund request"),
  R("payment received", 6, "Payment received"),
  R("payment confirmation", 6, "Payment confirmation"),
  R("payment successful", 6, "Payment successful"),
  R("invoice", 4, "Invoice"),
  R("receipt", 4, "Receipt"),
  R("bank transfer", 4, "Bank transfer"),
  R("wire transfer", 4, "Wire transfer"),
  R("chargeback", 6, "Chargeback"),
  R("gic", 6, "GIC (funds)", "canada"),
  R("blocked account", 6, "Blocked account", "europe"),
];

// Global — rejections / deadlines
const OUTCOME = [
  R("unfortunately", 4, "Possible rejection"),
  R("we regret to inform", 7, "Rejection"),
  R("application unsuccessful", 7, "Rejection"),
  R("not been successful", 6, "Rejection"),
  R("deadline", 4, "Deadline"),
  R("action required", 4, "Action required"),
  R("documents required", 5, "Documents required"),
  R("additional documents", 5, "More documents needed"),
];

// Country-specific
const UK = [
  R("cas", 9, "CAS", "uk"),
  R("confirmation of acceptance for studies", 9, "CAS", "uk"),
  R("cas statement", 9, "CAS statement", "uk"),
  R("ukvi", 7, "UKVI", "uk"),
  R("brp", 6, "BRP", "uk"),
  R("biometric residence permit", 7, "BRP", "uk"),
  R("ihs", 5, "IHS (health surcharge)", "uk"),
  R("immigration health surcharge", 6, "IHS", "uk"),
  R("atas", 6, "ATAS", "uk"),
  R("tb test", 5, "TB test", "uk"),
  R("pre-sessional", 5, "Pre-sessional", "uk"),
  R("tier 4", 7, "Student visa (Tier 4)", "uk"),
  R("student route", 6, "Student route", "uk"),
];

const ITALY = [
  R("universitaly", 8, "Universitaly", "italy"),
  R("pre-enrolment", 7, "Pre-enrolment", "italy"),
  R("pre-enrollment", 7, "Pre-enrolment", "italy"),
  R("dichiarazione di valore", 8, "Declaration of value", "italy"),
  R("declaration of value", 7, "Declaration of value", "italy"),
  R("codice fiscale", 6, "Codice fiscale", "italy"),
  R("permesso di soggiorno", 7, "Residence permit (IT)", "italy"),
  R("cimea", 8, "CIMEA", "italy"),
  R("cmia", 8, "CIMEA", "italy"),
  R("statement of comparability", 7, "CIMEA comparability", "italy"),
  R("dsu", 5, "DSU", "italy"),
  R("isee", 5, "ISEE", "italy"),
  R("nulla osta", 7, "Nulla osta", "italy"),
];

const MALTA = [
  R("identity malta", 7, "Identity Malta", "malta"),
  R("single permit", 7, "Single permit", "malta"),
  R("residence card", 6, "Residence card", "malta"),
  R("eresidence", 6, "eResidence", "malta"),
];

const EUROPE = [
  R("aps certificate", 7, "APS certificate", "europe"),
  R("uni-assist", 7, "uni-assist", "europe"),
  R("studienkolleg", 6, "Studienkolleg", "europe"),
  R("zulassung", 7, "Zulassung (admission)", "europe"),
  R("campus france", 7, "Campus France", "europe"),
  R("vfs", 5, "VFS", "europe"),
  R("schengen", 6, "Schengen visa", "europe"),
  R("enrolment certificate", 6, "Enrolment certificate", "europe"),
  R("matriculation", 5, "Matriculation", "europe"),
];

const USA = [
  R("i-20", 9, "I-20", "usa"),
  R("i20", 9, "I-20", "usa"),
  R("sevis", 8, "SEVIS", "usa"),
  R("ds-160", 8, "DS-160", "usa"),
  R("ds160", 8, "DS-160", "usa"),
  R("i-901", 7, "I-901 SEVIS fee", "usa"),
  R("f-1 visa", 8, "F-1 visa", "usa"),
  R("f1 visa", 8, "F-1 visa", "usa"),
  R("visa interview waiver", 7, "Interview waiver", "usa"),
];

const CANADA = [
  R("loa", 7, "Letter of acceptance", "canada"),
  R("provincial attestation letter", 9, "PAL", "canada"),
  R("pal", 8, "PAL", "canada"),
  R("ircc", 7, "IRCC", "canada"),
  R("sds", 6, "SDS", "canada"),
  R("study permit approval", 9, "Study permit approved", "canada"),
  R("port of entry letter", 8, "POE letter", "canada"),
];

const AUSTRALIA = [
  R("coe", 8, "CoE (enrolment)", "australia"),
  R("confirmation of enrolment", 8, "CoE", "australia"),
  R("gte", 7, "GTE", "australia"),
  R("genuine student", 7, "Genuine Student", "australia"),
  R("subclass 500", 8, "Subclass 500 visa", "australia"),
  R("oshc", 5, "OSHC", "australia"),
  R("ecoe", 8, "eCoE", "australia"),
];

const NZ = [
  R("inz", 7, "Immigration NZ", "newzealand"),
  R("offer of place", 8, "Offer of place", "newzealand"),
  R("variation of conditions", 6, "Variation of conditions", "newzealand"),
  R("fees free", 5, "Fees", "newzealand"),
];

const MALAYSIA = [
  R("emgs", 8, "EMGS", "malaysia"),
  R("eval", 8, "eVAL", "malaysia"),
  R("visa approval letter", 8, "VAL", "malaysia"),
  R("val", 7, "VAL", "malaysia"),
  R("single entry visa", 6, "Single entry visa", "malaysia"),
];

const KOREA = [
  R("d-2 visa", 8, "D-2 visa", "southkorea"),
  R("certificate of admission", 8, "Certificate of admission", "southkorea"),
  R("standard admission", 6, "Standard admission", "southkorea"),
  R("confirmation of admission", 7, "Confirmation of admission", "southkorea"),
];

const JAPAN = [
  R("certificate of eligibility", 9, "Certificate of Eligibility", "japan"),
  R("coe issued", 8, "CoE issued", "japan"),
  R("mext", 7, "MEXT", "japan"),
  R("eligibility", 5, "Eligibility", "japan"),
];

// The full default rulebook.
export const DEFAULT_RULES = [
  ...ADMISSIONS, ...FEES, ...VISA, ...FINANCE, ...OUTCOME,
  ...UK, ...ITALY, ...MALTA, ...EUROPE, ...USA, ...CANADA,
  ...AUSTRALIA, ...NZ, ...MALAYSIA, ...KOREA, ...JAPAN,
];

// Trusted sender domains (substring match on the sender address).
export const DEFAULT_TRUSTED_DOMAINS = [
  "ukvi.gov.uk", "gov.uk", "universitaly.it", "cimea.it", "vfsglobal.com",
  "vfs.com", "ircc.gc.ca", "canada.ca", "studyinaustralia.gov.au",
  "immi.gov.au", "immigration.govt.nz", "emgs.com.my", "ustraveldocs.com",
  "campusfrance.org", "uni-assist.de", "identita.gov.mt",
];

// Map a sender address' TLD to a likely country (last-resort inference).
const TLD_COUNTRY = {
  "uk": "uk", "it": "italy", "mt": "malta", "ca": "canada", "au": "australia",
  "nz": "newzealand", "my": "malaysia", "kr": "southkorea", "jp": "japan",
  "de": "europe", "fr": "europe", "es": "europe", "nl": "europe", "ie": "europe",
  "pt": "europe", "pl": "europe", "se": "europe", "fi": "europe", "dk": "europe",
  "no": "europe", "at": "europe", "be": "europe", "ch": "europe", "gr": "europe",
};

// ---- Classification ---------------------------------------------------------
// mail: { subject, snippet, fromEmail, body? }
// opts: { rules, trustedDomains, rosterCountry }  (all optional)
// returns { flagged, priority: 'high'|'medium'|'normal', reasons:[], score, country, finance:bool }
// Rules are matched as whole words/phrases, so "CAS" doesn't fire on "case"
// and "LOA" doesn't fire on "download". Compiled once per rules array.
const compiled = new WeakMap();
function compile(rules) {
  let c = compiled.get(rules);
  if (!c) {
    c = rules.filter(r => r && r.phrase).map(r => ({
      ...r,
      re: new RegExp(`(?<![\\p{L}\\p{N}])${r.phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "u"),
    }));
    compiled.set(rules, c);
  }
  return c;
}
const FINANCE_PHRASES = new Set(FINANCE.map(f => f.phrase));

export function classify(mail, opts = {}) {
  const rules = compile(opts.rules || DEFAULT_RULES);
  const trusted = opts.trustedDomains || DEFAULT_TRUSTED_DOMAINS;
  const hay = `${mail.subject || ""}\n${mail.snippet || ""}\n${(mail.body || "").slice(0, 6000)}`.toLowerCase();
  const from = (mail.fromEmail || "").toLowerCase();

  let score = 0;
  const reasons = [];
  const seen = new Set();
  let inferred = null;
  let finance = false;

  for (const rule of rules) {
    if (!rule.re.test(hay)) continue;
    score += rule.weight;
    if (!seen.has(rule.reason)) { reasons.push(rule.reason); seen.add(rule.reason); }
    if (rule.country && !inferred) inferred = rule.country;
    if (FINANCE_PHRASES.has(rule.phrase)) finance = true;
  }

  const trustedHit = trusted.find(d => d && (from.endsWith("@" + d.toLowerCase()) || from.endsWith("." + d.toLowerCase())));
  if (trustedHit) {
    score += 4;
    if (!seen.has("Trusted sender")) reasons.push("Trusted sender");
  }

  // Country: roster wins, then keyword inference, then sender domain, then other.
  let country = normaliseCountry(opts.rosterCountry);
  if (country === "other") {
    if (inferred) country = inferred;
    else {
      const tld = from.split(".").pop();
      if (tld && TLD_COUNTRY[tld]) country = TLD_COUNTRY[tld];
    }
  }

  const flagged = score >= 4;
  const priority = score >= 7 ? "high" : score >= 4 ? "medium" : "normal";
  return { flagged, priority, reasons: reasons.slice(0, 6), score, country, finance };
}
