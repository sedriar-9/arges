/**
 * Synthetic demo records for training and trying the suite. Every name, ID,
 * passport-like value and address here is invented; none belongs to a real
 * person. Demo rows are tagged source: 'demo' so they can be removed in one step.
 */
import type { CaseStatus } from '../repositories/db';
import { getRepos, type Repositories } from '../repositories/repos';
import type { CaseData, ClientData } from '../schemas/records';

interface DemoClient {
  externalId: string;
  data: ClientData;
  cases: { status: CaseStatus; deadlineInDays: number; data: CaseData }[];
  tasks: { title: string; dueInDays: number }[];
}

const DEMO: DemoClient[] = [
  {
    externalId: 'DEMO-0001',
    data: {
      displayName: 'Amira Example',
      fullName: 'Amira Example',
      birthDate: '2003-06-15',
      passportNumber: 'X0001234',
      passportExpiry: '2031-02-28',
      address: '1 Sample Street, Exampletown',
      education: 'BSc Statistics, Example State University (2025)',
      givenName: 'Amira',
      familyName: 'Example',
      email: 'amira.example@example.com',
      phone: '+00 1000 000001',
      nationality: 'Testland',
      program: 'MSc Data Science',
      country: 'United Kingdom',
    },
    cases: [
      {
        status: 'in_progress',
        deadlineInDays: 12,
        data: {
          institution: 'Northbridge University (demo)',
          title: 'MSc Data Science, September intake',
          portalUrl: 'https://apply.example.edu/portal',
          reference: 'NB-DEMO-4471',
          checklist: [
            { id: 'c1', label: 'Passport copy', done: true },
            { id: 'c2', label: 'Transcript', done: true },
            { id: 'c3', label: 'English test result', done: false },
            { id: 'c4', label: 'Statement of purpose', done: false },
          ],
        },
      },
      {
        status: 'awaiting',
        deadlineInDays: 30,
        data: {
          institution: 'Lakeside College (demo)',
          title: 'Foundation year',
          portalUrl: 'https://portal.example.org/apply',
          reference: 'LC-DEMO-0192',
          checklist: [{ id: 'c1', label: 'Passport copy', done: true }],
        },
      },
    ],
    tasks: [
      { title: 'Request English test result', dueInDays: 0 },
      { title: 'Review statement of purpose draft', dueInDays: 3 },
    ],
  },
  {
    externalId: 'DEMO-0002',
    data: {
      displayName: 'Bruno Sample',
      fullName: 'Bruno Sample',
      birthDate: '2005-01-09',
      passportNumber: 'Y0098765',
      passportExpiry: '2027-03-01',
      education: 'Higher secondary certificate (2024)',
      givenName: 'Bruno',
      familyName: 'Sample',
      email: 'bruno.sample@example.com',
      phone: '+00 1000 000002',
      nationality: 'Exampleland',
      program: 'BEng Mechanical Engineering',
      country: 'Canada',
    },
    cases: [
      {
        status: 'submitted',
        deadlineInDays: 5,
        data: {
          institution: 'Maple Institute of Technology (demo)',
          title: 'BEng, January intake',
          portalUrl: 'https://apply.example.ca/start',
          reference: 'MIT-DEMO-7781',
          checklist: [
            { id: 'c1', label: 'Passport copy', done: true },
            { id: 'c2', label: 'Transcript', done: true },
          ],
        },
      },
    ],
    tasks: [{ title: 'Check application status', dueInDays: 1 }],
  },
  {
    externalId: 'DEMO-0003',
    data: {
      displayName: 'Chen Placeholder',
      fullName: 'Chen Placeholder',
      birthDate: '1996-11-30',
      passportNumber: 'Z0005550',
      passportExpiry: '2029-08-14',
      givenName: 'Chen',
      familyName: 'Placeholder',
      email: 'chen.placeholder@example.com',
      phone: '+00 1000 000003',
      nationality: 'Sampleland',
      program: 'MBA',
      country: 'Australia',
    },
    cases: [
      {
        status: 'draft',
        deadlineInDays: 45,
        data: {
          institution: 'Harbour Business School (demo)',
          title: 'MBA, February intake',
          portalUrl: 'https://apply.example.com.au/mba',
          checklist: [
            { id: 'c1', label: 'Passport copy', done: false },
            { id: 'c2', label: 'CV', done: false },
            { id: 'c3', label: 'Two references', done: false },
          ],
        },
      },
    ],
    tasks: [{ title: 'Collect passport copy', dueInDays: -1 }],
  },
];

function isoDate(days: number, from: Date): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function isoDue(days: number, from: Date): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  d.setHours(17, 0, 0, 0);
  return d.toISOString();
}

export async function loadDemoData(repos: Repositories = getRepos(), today = new Date()): Promise<{ clients: number }> {
  let clients = 0;
  for (const demo of DEMO) {
    const existing = (await repos.listClients()).some((c) => c.externalId === demo.externalId);
    if (existing) continue;
    const client = await repos.createClient({ externalId: demo.externalId, data: demo.data, source: 'demo' });
    clients++;
    let firstCaseId = '';
    for (const c of demo.cases) {
      const created = await repos.createCase({
        clientId: client.id,
        status: c.status,
        deadline: isoDate(c.deadlineInDays, today),
        data: c.data,
        source: 'demo',
      });
      firstCaseId ||= created.id;
    }
    for (const t of demo.tasks) {
      await repos.createTask({ clientId: client.id, caseId: firstCaseId, data: { title: t.title }, dueAt: isoDue(t.dueInDays, today), source: 'demo' });
    }
  }
  return { clients };
}

export async function removeDemoData(repos: Repositories = getRepos()): Promise<number> {
  const demoClients = (await repos.listClients()).filter((c) => c.source === 'demo');
  for (const c of demoClients) await repos.deleteClient(c.id);
  return demoClients.length;
}

export const DEMO_CLIENT_COUNT = DEMO.length;
