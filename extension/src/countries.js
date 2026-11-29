// Country keys used by the server, with the labels the inbox shows.
export const COUNTRIES = [
  { key: "uk", label: "United Kingdom", short: "UK" },
  { key: "italy", label: "Italy", short: "Italy" },
  { key: "malta", label: "Malta", short: "Malta" },
  { key: "europe", label: "Europe (other)", short: "Europe" },
  { key: "usa", label: "USA", short: "USA" },
  { key: "canada", label: "Canada", short: "Canada" },
  { key: "australia", label: "Australia", short: "Australia" },
  { key: "newzealand", label: "New Zealand", short: "New Zealand" },
  { key: "malaysia", label: "Malaysia", short: "Malaysia" },
  { key: "southkorea", label: "South Korea", short: "South Korea" },
  { key: "japan", label: "Japan", short: "Japan" },
  { key: "other", label: "Other", short: "Other" },
];
export const COUNTRY_LABEL = Object.fromEntries(COUNTRIES.map(c => [c.key, c.label]));
export const COUNTRY_SHORT = Object.fromEntries(COUNTRIES.map(c => [c.key, c.short]));
