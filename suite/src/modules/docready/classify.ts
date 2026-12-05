/** Category guesses from file names (spec §4.2). Anything uncertain stays "unsorted" for a person to choose. */
import type { DocumentCategory } from '../../repositories/db';

export const CATEGORY_LABELS: Record<DocumentCategory, string> = {
  passport: 'Passport',
  transcript: 'Transcript',
  certificate: 'Certificate',
  offer: 'Offer letter',
  photo: 'Photo',
  other: 'Other',
  unsorted: 'Needs a category',
};
export const CATEGORIES: DocumentCategory[] = ['passport', 'transcript', 'certificate', 'offer', 'photo', 'other'];

// Most specific first: a "HSC marksheet" is a transcript, not a certificate.
const RULES: [DocumentCategory, RegExp][] = [
  ['transcript', /transcript|mark[\s_-]?sheet|marksheet|grade[\s_-]?sheet|academic[\s_-]?record/i],
  ['offer', /offer|admission[\s_-]?letter|acceptance|\bcas\b|\bcoe\b|\bi-?20\b|\bloa\b/i],
  ['certificate', /certificate|\bcert\b|diploma|degree|ielts|toefl|\bpte\b|\bssc\b|\bhsc\b/i],
  ['passport', /passport|pasport|\bpp\b|bio[\s_-]?data|data[\s_-]?page/i],
  ['photo', /photo|picture|selfie|headshot|\bpic\b/i],
];

export function classifyByName(name: string): { category: DocumentCategory; reason: string } {
  const base = name.replace(/\.[a-z0-9]+$/i, '').replace(/[_\-.]+/g, ' ');
  const hits = RULES.filter(([, re]) => re.test(` ${base} `)).map(([c]) => c);
  // "passport photo" could be either: a person decides.
  if (hits.includes('passport') && hits.includes('photo')) return { category: 'unsorted', reason: 'file name fits passport and photo' };
  if (hits.length) return { category: hits[0]!, reason: 'file name' };
  return { category: 'unsorted', reason: 'no match' };
}
