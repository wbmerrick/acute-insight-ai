/**
 * Sales demo practice — fictional clinic, fictional patients, hand-written briefs.
 * Seeded by scripts/seed-demo.ts; read (signed-out) by /api/demo/practice.
 * Nothing here is a real person or real medical advice.
 */
import type { ClinicalBrief } from '../../lib/clinical-brief.js';
import { DEFAULT_PRACTICE_CONFIG, type PracticeConfig } from './practice.js';

export const DEMO_PRACTICE_SLUG = 'demo-clinic';
export const DEMO_PRACTICE_NAME = 'Riverbend Family Medicine (Demo)';
export const DEMO_EMAIL_DOMAIN = 'demo.acuteinsight.invalid'; // .invalid can never receive mail

export const DEMO_CONFIG: PracticeConfig = {
  ...DEFAULT_PRACTICE_CONFIG,
  allowedStates: ['KY', 'TN'],
  welcomeMessage: 'Tell Ace what’s going on. Dr. Ellis’s team reviews every intake before your visit.',
  brandColor: '#0e7c66',
  clinicPhone: '(555) 010-0199',
};

/** Shift seed timestamps so the newest one reads as ~20 minutes ago. Order is preserved. */
export function rebaseDemoTimes(dates: Date[], now: Date): Date[] {
  if (dates.length === 0) return [];
  const newest = Math.max(...dates.map((d) => d.getTime()));
  const offset = now.getTime() - 20 * 60_000 - newest;
  return dates.map((d) => new Date(d.getTime() + offset));
}

export interface DemoPatient {
  id: string; // fixed, so re-seeding updates instead of duplicating
  name: string;
  dateOfBirth: string;
  gender: string;
  conditions: string[];
  medications: string[];
  allergies: string[];
}

export interface DemoIntake {
  patientId: string;
  hoursAgo: number;
  chiefComplaint: string;
  responses: { questionId: string; question: string; answer: string }[];
  brief: ClinicalBrief;
}

const pt = (n: number) => `demo-patient-${String(n).padStart(4, '0')}`;

export const DEMO_PATIENTS: DemoPatient[] = [
  { id: pt(1), name: 'Jordan Avery', dateOfBirth: '1996-04-12', gender: 'female', conditions: [], medications: ['Multivitamin'], allergies: [] },
  { id: pt(2), name: 'Marcus Delgado', dateOfBirth: '1967-09-03', gender: 'male', conditions: ['Hypertension', 'Hyperlipidemia'], medications: ['Lisinopril 20 mg daily', 'Atorvastatin 40 mg nightly'], allergies: [] },
  { id: pt(3), name: 'Priya Natarajan', dateOfBirth: '1991-01-27', gender: 'female', conditions: [], medications: ['Oral contraceptive'], allergies: ['Sulfa'] },
  { id: pt(4), name: 'Earl Whitaker', dateOfBirth: '1963-06-18', gender: 'male', conditions: ['Hypertension', 'Type 2 diabetes'], medications: ['Amlodipine 10 mg daily', 'Metformin 1000 mg twice daily'], allergies: ['Penicillin'] },
  { id: pt(5), name: 'Tasha Greene', dateOfBirth: '1984-11-02', gender: 'female', conditions: [], medications: [], allergies: [] },
  { id: pt(6), name: 'Ben Okafor', dateOfBirth: '2001-03-15', gender: 'male', conditions: ['Mild intermittent asthma'], medications: ['Albuterol inhaler as needed'], allergies: [] },
  { id: pt(7), name: 'Linda Marsh', dateOfBirth: '1972-08-21', gender: 'female', conditions: ['Hypothyroidism'], medications: ['Levothyroxine 75 mcg daily'], allergies: [] },
  { id: pt(8), name: 'Carlos Ruiz', dateOfBirth: '1978-12-09', gender: 'male', conditions: ['Type 2 diabetes'], medications: ['Metformin 500 mg twice daily'], allergies: [] },
  { id: pt(9), name: 'Hannah Cole', dateOfBirth: '1993-05-30', gender: 'female', conditions: ['Migraine without aura'], medications: ['Sumatriptan 50 mg as needed'], allergies: [] },
  { id: pt(10), name: 'Derek Simmons', dateOfBirth: '1988-02-14', gender: 'male', conditions: [], medications: [], allergies: [] },
];

const q = (questionId: string, question: string, answer: string) => ({ questionId, question, answer });

export const DEMO_INTAKES: DemoIntake[] = [
  {
    patientId: pt(4),
    hoursAgo: 0.5,
    chiefComplaint: 'Chest pressure when walking up stairs, started 2 days ago',
    responses: [
      q('onset', 'When did this start?', 'Two days ago. It comes on when I climb the stairs or walk to the mailbox and goes away after I rest a few minutes.'),
      q('character', 'What does it feel like?', 'Like pressure, a weight on my chest. Sometimes it goes into my left arm.'),
      q('assoc', 'Anything else with it?', 'A little short of breath and sweaty when it happens.'),
      q('rest', 'Any at rest right now?', 'Not right now.'),
    ],
    brief: {
      summary: '63M with HTN and T2DM reporting 2 days of exertional substernal pressure radiating to the left arm with dyspnea and diaphoresis, relieved by rest. New-onset exertional angina pattern.',
      flags: ['Possible acute coronary syndrome — new exertional chest pressure with radiation and diaphoresis', 'Multiple cardiac risk factors (age, HTN, DM)'],
      disposition: { level: 'emergency', label: 'Call 911 or go to the ER now', timeframe: 'now', rationale: 'Chest pressure that comes with activity and spreads to your arm can be your heart not getting enough blood. This needs to be checked in an emergency room today.', safetyNet: 'Call 911 now — do not drive yourself — if the pressure comes back, lasts more than a few minutes, or happens at rest.' },
      note: {
        plan: ['Directed to ED via EMS; do not drive', 'Aspirin 325 mg chewed if no allergy/contraindication (patient advised per protocol)', 'Clinic to call ED with history; track for follow-up within 72 h of discharge'],
        assessment: 'New-onset exertional angina with high-risk features — rule out ACS (unstable angina / NSTEMI).',
        objective: ['ECG within 10 minutes of arrival', 'Serial high-sensitivity troponin', 'Vitals incl. BP both arms'],
        hpi: '63-year-old man with hypertension and type 2 diabetes reports 2 days of substernal pressure with exertion (one flight of stairs, short walks) radiating to the left arm, with dyspnea and diaphoresis, resolving within minutes of rest. Currently pain-free. PCN allergy. Meds: amlodipine, metformin.',
      },
      differential: [
        { condition: 'Unstable angina / NSTEMI', likelihood: 'higher', rationale: 'New exertional pressure with radiation, diaphoresis, multiple risk factors.' },
        { condition: 'Stable angina (new diagnosis)', likelihood: 'possible', rationale: 'Predictable exertional pattern relieved by rest — still requires same-day ED evaluation as new onset.' },
        { condition: 'Aortic stenosis', likelihood: 'consider', rationale: 'Exertional chest pain in older adult; check for murmur.' },
      ],
      workup: [
        { item: '12-lead ECG', rationale: 'Ischemic changes' },
        { item: 'High-sensitivity troponin ×2', rationale: 'Myocardial injury' },
        { item: 'BMP, CBC, A1c, lipid panel', rationale: 'Risk stratification and renal function before contrast' },
      ],
      source: 'model',
    },
  },
  {
    patientId: pt(1),
    hoursAgo: 2,
    chiefComplaint: 'Sore throat, fever, and it hurts to swallow — 3 days',
    responses: [
      q('onset', 'How long?', 'Three days, getting worse.'),
      q('fever', 'Fever?', '101.4 this morning.'),
      q('cough', 'Cough or runny nose?', 'No cough, no runny nose.'),
      q('neck', 'Neck glands or white spots?', 'Neck is tender and swollen, I saw white spots on my tonsils.'),
      q('airway', 'Trouble breathing or swallowing saliva?', 'No, just painful.'),
    ],
    brief: {
      summary: '30F with 3 days of odynophagia, fever to 101.4°F, tonsillar exudate and tender anterior cervical nodes, no cough. Centor 4.',
      flags: ['Centor 4 — test for Group A strep'],
      disposition: { level: 'urgent', label: 'Same-day visit — telehealth or urgent care', timeframe: 'today', rationale: 'Your symptoms fit a throat infection that often needs a quick strep test and may need antibiotics.', safetyNet: 'Go to the ER now if you can’t swallow your own saliva, start drooling, your voice becomes muffled, or you have trouble breathing.' },
      note: {
        plan: ['Rapid strep (RADT) today; culture if negative and suspicion high', 'If positive: amoxicillin 500 mg BID × 10 days (no PCN allergy)', 'Analgesics/antipyretics, fluids; return precautions for airway symptoms'],
        assessment: 'Acute exudative pharyngitis, Centor 4 — likely GAS; consider mononucleosis if strep-negative.',
        objective: ['Temperature', 'Oropharynx — exudate, uvular deviation', 'Anterior cervical lymphadenopathy', 'No stridor / trismus / drooling'],
        hpi: '30-year-old woman with 3 days of progressive sore throat, odynophagia, and fever to 101.4°F. Reports tonsillar white patches and tender, swollen anterior neck. Denies cough, rhinorrhea, dyspnea, or inability to handle secretions. NKDA. Meds: multivitamin.',
      },
      differential: [
        { condition: 'Group A streptococcal pharyngitis', likelihood: 'higher', rationale: 'Centor 4: fever, exudate, tender anterior nodes, no cough.' },
        { condition: 'Infectious mononucleosis', likelihood: 'possible', rationale: 'Exudative pharyngitis in young adult.' },
        { condition: 'Peritonsillar abscess', likelihood: 'consider', rationale: 'Excluded if no trismus, uvular deviation or muffled voice.' },
      ],
      workup: [{ item: 'Rapid strep antigen ± throat culture', rationale: 'Confirm GAS before antibiotics' }],
      source: 'model',
    },
  },
  {
    patientId: pt(3),
    hoursAgo: 4,
    chiefComplaint: 'Burning when I pee and going constantly since yesterday',
    responses: [
      q('symptoms', 'What are you noticing?', 'Burning, urgency, going every 30 minutes. Some lower belly pressure.'),
      q('red', 'Fever, back/side pain, or vomiting?', 'No fever, no back pain, no vomiting.'),
      q('preg', 'Any chance of pregnancy?', 'No — on the pill and had my period last week.'),
      q('discharge', 'Vaginal discharge or itching?', 'No.'),
    ],
    brief: {
      summary: '35F with 1 day of dysuria, frequency, urgency and suprapubic pressure; no fever, flank pain, vaginal symptoms; not pregnant. Sulfa allergy.',
      flags: ['Sulfa allergy — avoid TMP-SMX'],
      disposition: { level: 'telehealth', label: 'Telehealth visit within 24 hours', timeframe: 'within 24 hours', rationale: 'This sounds like a simple bladder infection, which can usually be treated after a video visit.', safetyNet: 'Get seen today if you develop fever, back or side pain, vomiting, or blood in your urine.' },
      note: {
        plan: ['Nitrofurantoin monohydrate/macrocrystals 100 mg BID × 5 days (sulfa allergy — no TMP-SMX)', 'Phenazopyridine 200 mg TID × 2 days PRN', 'UA/culture if recurrence or failure at 48–72 h'],
        assessment: 'Acute uncomplicated cystitis in a non-pregnant woman.',
        objective: ['Self-reported vitals; afebrile', 'Optional: home dipstick'],
        hpi: '35-year-old woman with 1 day of dysuria, urinary frequency (q30 min), urgency, and suprapubic pressure. Denies fever, flank pain, nausea/vomiting, hematuria, vaginal discharge or pruritus. LMP last week, on OCPs. Allergy: sulfa.',
      },
      differential: [
        { condition: 'Acute uncomplicated cystitis', likelihood: 'higher', rationale: 'Classic triad without systemic or vaginal symptoms.' },
        { condition: 'Urethritis (STI)', likelihood: 'consider', rationale: 'If symptoms persist or exposure risk.' },
      ],
      workup: [{ item: 'None required for uncomplicated cystitis', rationale: 'Culture only if recurrent or treatment failure' }],
      source: 'model',
    },
  },
  {
    patientId: pt(6),
    hoursAgo: 7,
    chiefComplaint: 'Rolled my ankle playing basketball, swollen',
    responses: [
      q('when', 'When did it happen?', 'Last night. Rolled it inward going for a rebound.'),
      q('walk', 'Could you walk right after?', 'I limped off but could take a few steps. Hurts to put full weight on it this morning.'),
      q('where', 'Where is the pain?', 'Outside of the ankle, swollen and bruised. Pressing on the bone on the outside back edge really hurts.'),
    ],
    brief: {
      summary: '25M with inversion ankle injury last night; lateral swelling and ecchymosis; posterior lateral malleolar bone tenderness — Ottawa positive.',
      flags: ['Ottawa ankle rule positive — imaging indicated'],
      disposition: { level: 'urgent', label: 'Be seen today', timeframe: 'today', rationale: 'Pain right on the ankle bone after a twist means you need an X-ray to rule out a fracture.', safetyNet: 'Go to the ER if your foot becomes numb, cold, or pale, or the pain becomes severe.' },
      note: {
        plan: ['Ankle X-ray (AP, lateral, mortise)', 'If no fracture: RICE, NSAID, lace-up brace, early weight bearing as tolerated', 'If fracture: splint, non-weight-bearing, ortho referral'],
        assessment: 'Acute lateral ankle inversion injury, Ottawa-positive — r/o lateral malleolar fracture vs. ATFL sprain.',
        objective: ['Bony tenderness posterior edge lateral malleolus', 'Ability to bear weight 4 steps', 'Neurovascular status'],
        hpi: '25-year-old man inverted his right ankle playing basketball last night. Able to take a few limping steps afterward; now pain with full weight bearing. Lateral swelling and bruising with point tenderness at the posterior edge of the lateral malleolus. Asthma (albuterol PRN). NKDA.',
      },
      differential: [
        { condition: 'Lateral ankle sprain (ATFL)', likelihood: 'higher', rationale: 'Inversion mechanism, lateral swelling.' },
        { condition: 'Lateral malleolus (Weber A/B) fracture', likelihood: 'possible', rationale: 'Posterior malleolar bone tenderness.' },
        { condition: 'Fifth metatarsal base fracture', likelihood: 'consider', rationale: 'Check midfoot tenderness.' },
      ],
      workup: [{ item: 'Ankle X-ray 3 views', rationale: 'Ottawa positive' }],
      source: 'model',
    },
  },
  {
    patientId: pt(2),
    hoursAgo: 20,
    chiefComplaint: 'Need refill on blood pressure meds, almost out',
    responses: [
      q('meds', 'Which medications?', 'Lisinopril 20 and atorvastatin 40.'),
      q('bp', 'Home blood pressure readings?', 'Usually 128–134 over 80s.'),
      q('side', 'Any side effects or new symptoms?', 'No cough, no swelling, feel fine.'),
      q('labs', 'Last labs?', 'About 14 months ago.'),
    ],
    brief: {
      summary: '59M with HTN and HLD requesting refills; home BP 128–134/80s; asymptomatic; labs overdue (~14 months).',
      flags: ['Labs overdue — BMP and lipids due on ACE inhibitor/statin'],
      disposition: { level: 'routine', label: 'Routine scheduled visit', timeframe: 'at your convenience', rationale: 'Your blood pressure sounds well controlled. We’ll refill your medicines and get your yearly labs.', safetyNet: 'Seek care right away for chest pain, severe headache, vision changes, or facial/lip swelling.' },
      note: {
        plan: ['Refill lisinopril 20 mg and atorvastatin 40 mg × 90 days', 'Order BMP, lipid panel, A1c; schedule annual visit', 'Continue home BP log'],
        assessment: 'Essential hypertension, controlled. Hyperlipidemia on statin. Health maintenance labs overdue.',
        objective: ['Home BP log review', 'In-office BP at annual visit'],
        hpi: '59-year-old man with hypertension and hyperlipidemia requests refills of lisinopril 20 mg and atorvastatin 40 mg. Home BP 128–134/80s. Denies cough, angioedema, myalgias, chest pain. Last labs ~14 months ago.',
      },
      differential: [],
      workup: [{ item: 'BMP, lipid panel, A1c', rationale: 'Monitoring on ACE-I/statin; diabetes screening' }],
      source: 'model',
    },
  },
  {
    patientId: pt(8),
    hoursAgo: 26,
    chiefComplaint: 'Red, hot, swollen spot on my shin that is spreading',
    responses: [
      q('onset', 'When did it start?', 'Two days ago after I scraped it on a ladder. Redness has doubled since yesterday.'),
      q('fever', 'Fever or chills?', 'Felt chilled last night, 100.6.'),
      q('pus', 'Any pus or a pocket of fluid?', 'No pus. Just red, warm and tender.'),
    ],
    brief: {
      summary: '48M with T2DM, 2 days of spreading erythema, warmth and tenderness of the shin after abrasion, low-grade fever 100.6°F; no purulence.',
      flags: ['Spreading redness with fever in a patient with diabetes'],
      disposition: { level: 'urgent', label: 'Be seen today', timeframe: 'today', rationale: 'A skin infection that is spreading with a fever should be examined and treated today.', safetyNet: 'Go to the ER if the redness spreads quickly, you get a high fever, the skin turns dark or blisters, or pain seems far worse than it looks.' },
      note: {
        plan: ['In-person exam today; mark borders', 'Non-purulent cellulitis: cephalexin 500 mg QID × 5–7 days', 'Glucose check; recheck in 48 h; ED if systemic toxicity or rapid spread'],
        assessment: 'Non-purulent cellulitis of the lower leg in a patient with diabetes, low-grade fever, no sepsis features reported.',
        objective: ['Vitals', 'Erythema margins marked', 'Fluctuance (abscess) or crepitus', 'Point-of-care glucose'],
        hpi: '48-year-old man with type 2 diabetes scraped his shin on a ladder 2 days ago; now spreading erythema, warmth, tenderness (doubled in 24 h), chills and Tmax 100.6°F. No purulence. NKDA. Meds: metformin.',
      },
      differential: [
        { condition: 'Non-purulent cellulitis', likelihood: 'higher', rationale: 'Spreading erythema after skin break with fever.' },
        { condition: 'Early abscess', likelihood: 'possible', rationale: 'Assess for fluctuance.' },
        { condition: 'Necrotizing soft-tissue infection', likelihood: 'consider', rationale: 'Diabetes — pain out of proportion or crepitus would change disposition.' },
      ],
      workup: [{ item: 'Point-of-care glucose; CBC if febrile at visit', rationale: 'Glycemic control, systemic response' }],
      source: 'model',
    },
  },
  {
    patientId: pt(5),
    hoursAgo: 30,
    chiefComplaint: 'Lower back pain after moving furniture',
    responses: [
      q('onset', 'When did it start?', 'Four days ago after lifting a dresser.'),
      q('leg', 'Pain or numbness down the leg?', 'No, it stays in my low back.'),
      q('red', 'Trouble controlling bladder/bowels, numbness in groin, fever?', 'No to all.'),
    ],
    brief: {
      summary: '42F with 4 days of mechanical low back pain after lifting; no radicular symptoms; no red flags.',
      flags: [],
      disposition: { level: 'selfcare', label: 'Self-care at home', timeframe: 'monitor', rationale: 'This sounds like a back muscle strain, which usually improves on its own in a few weeks with movement and over-the-counter pain relief.', safetyNet: 'Get care right away if you lose control of your bladder or bowels, have numbness in the groin, leg weakness, or fever.' },
      note: {
        plan: ['Stay active, avoid bed rest; heat', 'NSAID (ibuprofen 400–600 mg TID with food) × 1–2 weeks if no contraindication', 'No imaging; follow up if not improving in 4–6 weeks'],
        assessment: 'Acute mechanical low back pain (lumbar strain), no red flags.',
        objective: ['None required for self-care disposition'],
        hpi: '42-year-old woman with 4 days of axial low back pain after lifting a dresser. Denies radiation, paresthesias, weakness, saddle anesthesia, bowel/bladder dysfunction, fever, or trauma. No PMH. NKDA.',
      },
      differential: [{ condition: 'Lumbar muscle strain', likelihood: 'higher', rationale: 'Lifting mechanism, axial pain, no neuro findings.' }],
      workup: [],
      source: 'model',
    },
  },
  {
    patientId: pt(9),
    hoursAgo: 46,
    chiefComplaint: 'Migraines more often lately, sumatriptan not lasting',
    responses: [
      q('freq', 'How often now?', 'About 6–8 a month, used to be 2.'),
      q('pattern', 'Same as your usual migraines?', 'Yes, same one-sided throbbing with light sensitivity. No new symptoms.'),
      q('red', 'Worst headache of your life, weakness, vision loss, fever?', 'No.'),
    ],
    brief: {
      summary: '33F with known migraine without aura, frequency up from ~2 to 6–8/month; typical features; no red flags; using sumatriptan.',
      flags: ['Rising abortive use — screen for medication-overuse headache'],
      disposition: { level: 'telehealth', label: 'Telehealth visit within a few days', timeframe: 'within 3 days', rationale: 'Your headaches sound like your usual migraines, just more often. A video visit can review prevention options.', safetyNet: 'Go to the ER for a sudden “worst ever” headache, weakness, trouble speaking, vision loss, or headache with fever and stiff neck.' },
      note: {
        plan: ['Start preventive therapy (e.g., propranolol 40 mg BID or topiramate 25 mg nightly, titrate) — shared decision', 'Limit triptan to ≤ 9 days/month; headache diary', 'Follow-up 6–8 weeks'],
        assessment: 'Migraine without aura, increasing frequency (6–8/month) — candidate for prophylaxis; assess for medication-overuse.',
        objective: ['Video neuro screen', 'BP'],
        hpi: '33-year-old woman with migraine without aura reports increase from ~2 to 6–8 attacks/month, stereotyped (unilateral throbbing, photophobia). Denies thunderclap onset, focal deficits, fever. Uses sumatriptan 50 mg PRN with shorter relief. NKDA.',
      },
      differential: [
        { condition: 'Episodic migraine, increasing frequency', likelihood: 'higher', rationale: 'Stereotyped attacks.' },
        { condition: 'Medication-overuse headache', likelihood: 'possible', rationale: 'Frequent triptan use.' },
      ],
      workup: [],
      source: 'model',
    },
  },
  {
    patientId: pt(7),
    hoursAgo: 70,
    chiefComplaint: 'Tired all the time and gaining weight',
    responses: [
      q('dur', 'How long?', 'About 3 months.'),
      q('thyroid', 'Taking your thyroid pill every day?', 'Yes, but sometimes with my coffee and calcium in the morning.'),
      q('other', 'Other symptoms?', 'Cold all the time, dry skin, constipation.'),
    ],
    brief: {
      summary: '54F with hypothyroidism on levothyroxine 75 mcg, 3 months of fatigue, weight gain, cold intolerance, constipation; co-ingesting with coffee and calcium.',
      flags: ['Levothyroxine taken with calcium/coffee — absorption'],
      disposition: { level: 'routine', label: 'Routine visit with labs', timeframe: 'within 1–2 weeks', rationale: 'Your symptoms may mean your thyroid dose needs adjusting — a blood test will tell us.', safetyNet: 'Seek care sooner for chest pain, shortness of breath, confusion, or severe swelling.' },
      note: {
        plan: ['TSH, free T4, CBC, BMP', 'Counsel: take levothyroxine on empty stomach, 4 h apart from calcium, 30–60 min before coffee', 'Adjust dose per TSH; recheck 6–8 weeks after change'],
        assessment: 'Symptomatic hypothyroidism, likely under-replacement from impaired absorption.',
        objective: ['Weight, HR, BP', 'Thyroid exam'],
        hpi: '54-year-old woman with hypothyroidism on levothyroxine 75 mcg reports 3 months of fatigue, weight gain, cold intolerance, dry skin, constipation. Takes dose with coffee and calcium. NKDA.',
      },
      differential: [
        { condition: 'Under-replaced hypothyroidism', likelihood: 'higher', rationale: 'Classic symptoms; absorption interference.' },
        { condition: 'Anemia', likelihood: 'consider', rationale: 'Fatigue.' },
        { condition: 'Depression', likelihood: 'consider', rationale: 'Screen PHQ-2.' },
      ],
      workup: [{ item: 'TSH, free T4, CBC', rationale: 'Dose adequacy; alternative causes of fatigue' }],
      source: 'model',
    },
  },
  {
    patientId: pt(10),
    hoursAgo: 96,
    chiefComplaint: 'Cough and congestion for 4 days',
    responses: [
      q('symptoms', 'What symptoms?', 'Runny nose, sore throat at first, now a cough. Low energy.'),
      q('fever', 'Fever or trouble breathing?', 'Maybe 99.8 the first day. Breathing fine.'),
      q('exposure', 'Anyone sick around you?', 'My kids had colds last week.'),
    ],
    brief: {
      summary: '38M with 4 days of rhinorrhea, initial sore throat, now cough; minimal fever; no dyspnea; sick contacts. Viral URI.',
      flags: [],
      disposition: { level: 'selfcare', label: 'Self-care at home', timeframe: 'monitor', rationale: 'This sounds like a common cold, which usually clears in 7–10 days without antibiotics.', safetyNet: 'Get seen if you have trouble breathing, fever over 102°F, symptoms lasting more than 10 days, or you start improving and then get worse.' },
      note: {
        plan: ['Supportive care: fluids, honey, saline rinse, OTC analgesics', 'No antibiotics indicated', 'Return if > 10 days, double-sickening, or dyspnea'],
        assessment: 'Acute viral upper respiratory infection.',
        objective: ['None required for self-care disposition'],
        hpi: '38-year-old man with 4 days of rhinorrhea, sore throat (resolved) and cough, Tmax 99.8°F on day 1. Denies dyspnea or chest pain. Children with recent colds. No PMH. NKDA.',
      },
      differential: [{ condition: 'Viral URI', likelihood: 'higher', rationale: 'Typical course, sick contacts.' }],
      workup: [],
      source: 'model',
    },
  },
];
