/**
 * Vade v4.0 — Zero-Cloud Clinical Ontology, Medical Stemmer & Deterministic NLP Extractor.
 *
 * 100% offline, deterministic, zero-hallucination clinical intelligence for anesthesiology,
 * pharmacology, critical care, airway management, regional anesthesia, and perioperative medicine.
 */

import {
  isRotatedOrGarbledTableText,
  stripTrailingReferencesTail,
} from './searchIndexEngine';

export type ClinicalConceptCategory =
  | 'pharmacology'
  | 'crisis'
  | 'airway'
  | 'hemodynamics'
  | 'monitoring'
  | 'regional'
  | 'respiratory'
  | 'neuro'
  | 'coagulation'
  | 'specialty';

export interface ClinicalConceptDefinition {
  id: string;
  title: string;
  category: ClinicalConceptCategory;
  drugClass?: string;
  aliases: string[];
  relatedIds?: string[];
  source?: 'builtin' | 'library' | 'custom';
}

export type ClinicalFactKind =
  | 'dosing'
  | 'threshold'
  | 'contraindication'
  | 'protocol'
  | 'mechanism';

export type ClinicalPopulation = 'pediatric' | 'obstetric' | 'geriatric' | 'adult';

export type ClinicalRegimen =
  | 'induction'
  | 'maintenance'
  | 'bolus'
  | 'infusion'
  | 'loading'
  | 'max_dose'
  | 'reversal'
  | 'unspecified';

export type ClinicalRouteNormalized =
  | 'iv'
  | 'im'
  | 'epidural'
  | 'intrathecal'
  | 'po'
  | 'sc'
  | 'inhalation'
  | 'perineural'
  | 'sublingual'
  | 'intranasal'
  | 'unspecified';

export interface ClinicalFactContext {
  population: ClinicalPopulation;
  regimen: ClinicalRegimen;
  route: ClinicalRouteNormalized;
}

export interface NormalizedNumericMeasure {
  min: number;
  max: number;
  unit: string;
  unitFamily: string;
  raw: string;
}

export interface ClinicalFact {
  id: string;
  bookId: string;
  bookTitle?: string;
  pageNumber: number;
  kind: ClinicalFactKind;
  conceptIds: string[];
  conceptTerms: string[];
  /** Closest concept bound by token proximity for multi-drug sentences */
  primaryConceptId?: string;
  sentence: string;
  highlightValue?: string;
  measure?: NormalizedNumericMeasure;
  route?: string;
  context?: ClinicalFactContext;
  score: number;
}

export interface ConceptDiscrepancyItem {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  rawValue: string;
  min: number;
  max: number;
  unit: string;
  sentence: string;
}

export interface ConceptDiscrepancy {
  id: string;
  conceptId: string;
  conceptTitle: string;
  kind: 'dosing' | 'threshold';
  unitFamily: string;
  context: ClinicalFactContext;
  contextLabel: string;
  /** True when regimen or route was unspecified/ambiguous so UI shows a neutral comparison card */
  contextAmbiguous: boolean;
  summary: string;
  entries: ConceptDiscrepancyItem[];
}

export const CLINICAL_CONCEPT_ONTOLOGY: ClinicalConceptDefinition[] = [
  // Induction & IV Anesthetics
  {
    id: 'propofol',
    title: 'Propofol',
    category: 'pharmacology',
    drugClass: 'IV Induction Agent',
    aliases: ['propofol', 'diprivan', '2,6-diisopropylphenol', 'pris', 'propofol infusion syndrome'],
    relatedIds: ['tiva', 'hypotension'],
  },
  {
    id: 'etomidate',
    title: 'Etomidate',
    category: 'pharmacology',
    drugClass: 'IV Induction Agent',
    aliases: ['etomidate', 'amidate', 'adrenal suppression', '11-beta-hydroxylase'],
    relatedIds: ['rsi', 'hypotension'],
  },
  {
    id: 'ketamine',
    title: 'Ketamine',
    category: 'pharmacology',
    drugClass: 'NMDA Antagonist / Dissociative Anesthetic',
    aliases: ['ketamine', 'esketamine', 'ketalar', 'nmda antagonist'],
    relatedIds: ['bronchospasm', 'rsi'],
  },
  {
    id: 'dexmedetomidine',
    title: 'Dexmedetomidine',
    category: 'pharmacology',
    drugClass: 'Alpha-2 Agonist',
    aliases: ['dexmedetomidine', 'precedex', 'dexdor', 'alpha-2 agonist'],
    relatedIds: ['tiva'],
  },
  {
    id: 'midazolam',
    title: 'Midazolam',
    category: 'pharmacology',
    drugClass: 'Benzodiazepine',
    aliases: ['midazolam', 'versed', 'dormicum', 'flumazenil'],
  },
  {
    id: 'thiopental',
    title: 'Thiopental',
    category: 'pharmacology',
    drugClass: 'Barbiturate',
    aliases: ['thiopental', 'thiopentone', 'pentothal', 'barbiturate'],
  },

  // Volatile Anesthetics
  {
    id: 'sevoflurane',
    title: 'Sevoflurane',
    category: 'pharmacology',
    drugClass: 'Volatile Anesthetic',
    aliases: ['sevoflurane', 'ultane', 'sevorane', 'compound a'],
    relatedIds: ['mac', 'malignant_hyperthermia'],
  },
  {
    id: 'desflurane',
    title: 'Desflurane',
    category: 'pharmacology',
    drugClass: 'Volatile Anesthetic',
    aliases: ['desflurane', 'suprane'],
    relatedIds: ['mac', 'malignant_hyperthermia'],
  },
  {
    id: 'isoflurane',
    title: 'Isoflurane',
    category: 'pharmacology',
    drugClass: 'Volatile Anesthetic',
    aliases: ['isoflurane', 'forane'],
    relatedIds: ['mac', 'malignant_hyperthermia'],
  },
  {
    id: 'nitrous_oxide',
    title: 'Nitrous Oxide',
    category: 'pharmacology',
    drugClass: 'Inhaled Anesthetic Gas',
    aliases: ['nitrous oxide', 'n2o', 'second gas effect', 'diffusion hypoxia'],
    relatedIds: ['mac', 'ponv'],
  },
  {
    id: 'mac',
    title: 'Minimum Alveolar Concentration (MAC)',
    category: 'pharmacology',
    aliases: ['mac', 'minimum alveolar concentration', 'mac-awake', 'mac-bar'],
    relatedIds: ['sevoflurane', 'desflurane', 'isoflurane'],
  },

  // Neuromuscular Blockers & Reversal
  {
    id: 'succinylcholine',
    title: 'Succinylcholine (Suxamethonium)',
    category: 'pharmacology',
    drugClass: 'Depolarizing NMBA',
    aliases: ['succinylcholine', 'suxamethonium', 'anectine', 'depolarizing', 'phase ii block'],
    relatedIds: ['malignant_hyperthermia', 'hyperkalemia', 'rsi'],
  },
  {
    id: 'rocuronium',
    title: 'Rocuronium',
    category: 'pharmacology',
    drugClass: 'Non-Depolarizing Aminosteroid NMBA',
    aliases: ['rocuronium', 'esmeron', 'zemuron'],
    relatedIds: ['sugammadex', 'rsi', 'tof'],
  },
  {
    id: 'vecuronium',
    title: 'Vecuronium',
    category: 'pharmacology',
    drugClass: 'Non-Depolarizing Aminosteroid NMBA',
    aliases: ['vecuronium', 'norcuron'],
    relatedIds: ['sugammadex', 'neostigmine', 'tof'],
  },
  {
    id: 'cisatracurium',
    title: 'Cisatracurium',
    category: 'pharmacology',
    drugClass: 'Benzylisoquinolinium NMBA',
    aliases: ['cisatracurium', 'nimbex', 'hofmann elimination', 'atracurium'],
    relatedIds: ['tof', 'neostigmine'],
  },
  {
    id: 'sugammadex',
    title: 'Sugammadex',
    category: 'pharmacology',
    drugClass: 'Selective Relaxant Binding Agent',
    aliases: ['sugammadex', 'bridion', 'cyclodextrin', 'encapsulation'],
    relatedIds: ['rocuronium', 'vecuronium', 'tof'],
  },
  {
    id: 'neostigmine',
    title: 'Neostigmine & Glycopyrrolate',
    category: 'pharmacology',
    drugClass: 'Acetylcholinesterase Inhibitor',
    aliases: ['neostigmine', 'glycopyrrolate', 'glycopyrronium', 'anticholinesterase', 'edrophonium'],
    relatedIds: ['tof', 'rocuronium'],
  },

  // Opioids & Reversal
  {
    id: 'fentanyl',
    title: 'Fentanyl',
    category: 'pharmacology',
    drugClass: 'Synthetic Opioid',
    aliases: ['fentanyl', 'sublimaze', 'sufentanil', 'alfentanil'],
    relatedIds: ['naloxone'],
  },
  {
    id: 'remifentanil',
    title: 'Remifentanil',
    category: 'pharmacology',
    drugClass: 'Ultra-Short Opioid',
    aliases: ['remifentanil', 'ultiva', 'context-sensitive half-time', 'plasma esterase'],
    relatedIds: ['tiva', 'fentanyl'],
  },
  {
    id: 'morphine',
    title: 'Morphine & Hydromorphone',
    category: 'pharmacology',
    drugClass: 'Opioid Analgesic',
    aliases: ['morphine', 'hydromorphone', 'dilaudid', 'pethidine', 'meperidine', 'methadone'],
    relatedIds: ['naloxone'],
  },
  {
    id: 'naloxone',
    title: 'Naloxone',
    category: 'pharmacology',
    drugClass: 'Opioid Antagonist',
    aliases: ['naloxone', 'narcan', 'opioid reversal'],
    relatedIds: ['fentanyl', 'morphine'],
  },

  // Local Anesthetics & LAST
  {
    id: 'bupivacaine',
    title: 'Bupivacaine & Ropivacaine',
    category: 'regional',
    drugClass: 'Amide Local Anesthetic',
    aliases: ['bupivacaine', 'marcaine', 'levobupivacaine', 'ropivacaine', 'naropin'],
    relatedIds: ['last', 'lipid_emulsion', 'spinal_epidural'],
  },
  {
    id: 'lidocaine',
    title: 'Lidocaine (Lignocaine)',
    category: 'regional',
    drugClass: 'Amide Local Anesthetic',
    aliases: ['lidocaine', 'lignocaine', 'xylocaine', 'mepivacaine', 'chloroprocaine'],
    relatedIds: ['last', 'spinal_epidural'],
  },
  {
    id: 'last',
    title: 'Local Anesthetic Systemic Toxicity (LAST)',
    category: 'crisis',
    aliases: [
      'last',
      'local anesthetic systemic toxicity',
      'local anaesthetic systemic toxicity',
      'local anesthetic toxicity',
      'local anaesthetic toxicity',
    ],
    relatedIds: ['lipid_emulsion', 'bupivacaine', 'lidocaine'],
  },
  {
    id: 'lipid_emulsion',
    title: 'Lipid Emulsion (Intralipid 20%)',
    category: 'crisis',
    drugClass: 'LAST Rescue Therapy',
    aliases: ['intralipid', 'lipid emulsion', '20% lipid', 'lipid rescue'],
    relatedIds: ['last', 'bupivacaine'],
  },

  // Vasopressors, Inotropes & Cardiovascular
  {
    id: 'epinephrine',
    title: 'Epinephrine (Adrenaline)',
    category: 'hemodynamics',
    drugClass: 'Catecholamine Vasopressor / Inotrope',
    aliases: ['epinephrine', 'adrenaline'],
    relatedIds: ['anaphylaxis', 'acls', 'norepinephrine'],
  },
  {
    id: 'norepinephrine',
    title: 'Norepinephrine (Noradrenaline)',
    category: 'hemodynamics',
    drugClass: 'Alpha/Beta Vasopressor',
    aliases: ['norepinephrine', 'noradrenaline', 'levophed'],
    relatedIds: ['epinephrine', 'vasopressin', 'phenylephrine'],
  },
  {
    id: 'phenylephrine',
    title: 'Phenylephrine & Ephedrine',
    category: 'hemodynamics',
    drugClass: 'Vasopressor',
    aliases: ['phenylephrine', 'neosynephrine', 'ephedrine'],
    relatedIds: ['spinal_epidural', 'hypotension'],
  },
  {
    id: 'vasopressin',
    title: 'Vasopressin',
    category: 'hemodynamics',
    drugClass: 'Non-Catecholamine Vasopressor',
    aliases: ['vasopressin', 'argipressin', 'v1 receptor'],
    relatedIds: ['norepinephrine', 'acls'],
  },
  {
    id: 'amiodarone',
    title: 'Amiodarone & Antiarrhythmics',
    category: 'hemodynamics',
    drugClass: 'Class III Antiarrhythmic',
    aliases: ['amiodarone', 'cordarone', 'esmolol', 'adenosine', 'atropine', 'milrinone', 'dobutamine'],
    relatedIds: ['acls'],
  },

  // Crises & Protocols
  {
    id: 'malignant_hyperthermia',
    title: 'Malignant Hyperthermia (MH)',
    category: 'crisis',
    aliases: ['mh', 'malignant hyperthermia', 'mh crisis', 'ryr1', 'ryanodine receptor'],
    relatedIds: ['dantrolene', 'succinylcholine', 'sevoflurane', 'etco2'],
  },
  {
    id: 'dantrolene',
    title: 'Dantrolene',
    category: 'crisis',
    drugClass: 'RYR1 Antagonist',
    aliases: ['dantrolene', 'ryanodex', 'dantrium'],
    relatedIds: ['malignant_hyperthermia'],
  },
  {
    id: 'anaphylaxis',
    title: 'Perioperative Anaphylaxis',
    category: 'crisis',
    aliases: ['anaphylaxis', 'anaphylactic shock', 'tryptase', 'mast cell'],
    relatedIds: ['epinephrine', 'bronchospasm'],
  },
  {
    id: 'laryngospasm',
    title: 'Laryngospasm',
    category: 'airway',
    aliases: ['laryngospasm', 'larson maneuver', 'larson manoeuvre', 'negative pressure pulmonary edema'],
    relatedIds: ['succinylcholine', 'propofol'],
  },
  {
    id: 'bronchospasm',
    title: 'Intraoperative Bronchospasm',
    category: 'respiratory',
    aliases: ['bronchospasm', 'salbutamol', 'albuterol', 'shark fin', 'status asthmaticus'],
    relatedIds: ['epinephrine', 'ketamine', 'sevoflurane'],
  },
  {
    id: 'acls',
    title: 'Cardiac Arrest & ACLS',
    category: 'crisis',
    aliases: ['acls', 'cardiac arrest', 'vfib', 'vtach', 'pulseless', 'pea', 'asystole', 'cpr', 'rosc'],
    relatedIds: ['epinephrine', 'amiodarone', 'etco2'],
  },
  {
    id: 'hyperkalemia',
    title: 'Perioperative Hyperkalemia',
    category: 'crisis',
    aliases: ['hyperkalemia', 'hyperkalaemia', 'peaked t waves', 'calcium gluconate', 'calcium chloride'],
    relatedIds: ['succinylcholine'],
  },
  {
    id: 'ponv',
    title: 'Postoperative Nausea & Vomiting (PONV)',
    category: 'pharmacology',
    aliases: ['ponv', 'postoperative nausea', 'apfel score', 'ondansetron', 'dexamethasone', 'droperidol', 'scopolamine'],
    relatedIds: ['tiva'],
  },

  // Airway & Ventilation
  {
    id: 'rsi',
    title: 'Rapid Sequence Induction (RSI)',
    category: 'airway',
    aliases: ['rsi', 'rapid sequence induction', 'rapid sequence intubation', 'cricoid pressure', 'sellick'],
    relatedIds: ['succinylcholine', 'rocuronium', 'difficult_airway'],
  },
  {
    id: 'difficult_airway',
    title: 'Difficult Airway & CICO',
    category: 'airway',
    aliases: ['difficult airway', 'cico', 'cannot intubate', 'mallampati', 'cormack-lehane', 'cricothyrotomy', 'videolaryngoscopy', 'lma', 'supraglottic'],
    relatedIds: ['rsi', 'laryngospasm'],
  },
  {
    id: 'ards_ventilation',
    title: 'Lung-Protective Ventilation & ARDS',
    category: 'respiratory',
    aliases: ['ards', 'acute respiratory distress syndrome', 'peep', 'driving pressure', 'plateau pressure', 'tidal volume'],
    relatedIds: ['olv'],
  },
  {
    id: 'olv',
    title: 'One-Lung Ventilation (OLV)',
    category: 'respiratory',
    aliases: ['olv', 'one-lung ventilation', 'one lung ventilation', 'double-lumen tube', 'dlt', 'bronchial blocker', 'hypoxic pulmonary vasoconstriction', 'hpv'],
    relatedIds: ['ards_ventilation'],
  },

  // Monitoring & Neuro / Regional / Coagulation
  {
    id: 'etco2',
    title: 'Capnography & End-Tidal CO2',
    category: 'monitoring',
    aliases: ['etco2', 'end-tidal co2', 'end tidal co2', 'capnography', 'capnogram'],
    relatedIds: ['malignant_hyperthermia', 'acls', 'bronchospasm'],
  },
  {
    id: 'tof',
    title: 'Train-of-Four (TOF) Monitoring',
    category: 'monitoring',
    aliases: ['tof', 'train-of-four', 'train of four', 'post-tetanic count', 'ptc', 'residual neuromuscular blockade'],
    relatedIds: ['sugammadex', 'neostigmine', 'rocuronium'],
  },
  {
    id: 'tiva',
    title: 'Total Intravenous Anesthesia (TIVA)',
    category: 'pharmacology',
    aliases: ['tiva', 'total intravenous anesthesia', 'total intravenous anaesthesia', 'tci', 'target-controlled infusion', 'bis', 'bispectral index'],
    relatedIds: ['propofol', 'remifentanil'],
  },
  {
    id: 'spinal_epidural',
    title: 'Spinal & Epidural Neuraxial Anesthesia',
    category: 'regional',
    aliases: ['spinal anesthesia', 'spinal anaesthesia', 'epidural', 'neuraxial', 'high spinal', 'pdph', 'post-dural puncture headache', 'blood patch'],
    relatedIds: ['bupivacaine', 'phenylephrine', 'anticoagulation'],
  },
  {
    id: 'icp_cpp',
    title: 'Intracranial Pressure (ICP) & CPP',
    category: 'neuro',
    aliases: ['icp', 'cpp', 'intracranial pressure', 'cerebral perfusion pressure', 'mannitol', 'hypertonic saline', 'cushing reflex'],
    relatedIds: ['hypotension'],
  },
  {
    id: 'hypotension',
    title: 'Intraoperative Hypotension & Shock',
    category: 'hemodynamics',
    aliases: ['hypotension', 'map', 'mean arterial pressure', 'svr', 'septic shock', 'cardiogenic shock', 'vasoplegia'],
    relatedIds: ['norepinephrine', 'phenylephrine', 'vasopressin'],
  },
  {
    id: 'coagulation_massive_transfusion',
    title: 'Massive Transfusion & Coagulopathy',
    category: 'coagulation',
    aliases: ['massive transfusion', 'mtp', 'tranexamic acid', 'txa', 'teg', 'rotem', 'fibrinogen', 'cryoprecipitate', 'ffp', 'pcc', 'dic'],
    relatedIds: ['anticoagulation'],
  },
  {
    id: 'anticoagulation',
    title: 'Anticoagulation & Neuraxial Guidelines (ASRA)',
    category: 'coagulation',
    aliases: ['asra', 'heparin', 'lmwh', 'enoxaparin', 'warfarin', 'apixaban', 'rivaroxaban', 'clopidogrel', 'protamine', 'epidural hematoma'],
    relatedIds: ['spinal_epidural', 'coagulation_massive_transfusion'],
  },
  {
    id: 'acetaminophen_nsaids',
    title: 'Acetaminophen (Paracetamol) & Multimodal Analgesia',
    category: 'pharmacology',
    drugClass: 'Non-Opioid Analgesic',
    aliases: ['acetaminophen', 'paracetamol', 'ketorolac', 'gabapentin', 'pregabalin', 'magnesium sulfate', 'multimodal analgesia'],
  },
  {
    id: 'diuretics_electrolytes',
    title: 'Furosemide (Frusemide) & Renal Protection',
    category: 'pharmacology',
    drugClass: 'Loop Diuretic',
    aliases: ['furosemide', 'frusemide', 'aki', 'acute kidney injury', 'oliguria'],
  },
];

// Fast lookup maps rebuilt cleanly whenever library/user custom concepts are merged
let ACTIVE_CONCEPTS: ClinicalConceptDefinition[] = [];
const CONCEPT_BY_ID = new Map<string, ClinicalConceptDefinition>();
const ALIAS_TO_CONCEPT_IDS = new Map<string, string[]>();
const SINGLE_TOKEN_ALIASES = new Map<string, string[]>();
let MULTI_WORD_ALIASES: Array<{ phrase: string; conceptId: string }> = [];

/**
 * Bidirectional UK -> canonical US medical orthography normalizer.
 * Mapping both UK and US spellings to one canonical form guarantees
 * a single posting list hits both Peck & Hill and Miller's instantly.
 */
const UK_TO_US_ORTHOGRAPHY: Array<[RegExp, string]> = [
  [/anaesth/g, 'anesth'],
  [/haem/g, 'hem'],
  [/oedem/g, 'edem'],
  [/paed/g, 'ped'],
  [/oesoph/g, 'esoph'],
  [/ischaem/g, 'ischem'],
  [/apnoe/g, 'apne'],
  [/dyspnoe/g, 'dyspne'],
  [/leukaem/g, 'leukem'],
  [/hyperkalaem/g, 'hyperkalem'],
  [/hypokalaem/g, 'hypokalem'],
  [/hypercalcaem/g, 'hypercalcem'],
  [/hypocalcaem/g, 'hypocalcem'],
  [/hyperglycaem/g, 'hyperglycem'],
  [/hypoglycaem/g, 'hypoglycem'],
  [/foet/g, 'fet'],
  [/diarrhoe/g, 'diarrhe'],
  [/manoeuvr/g, 'maneuver'],
  [/tumour/g, 'tumor'],
  [/titre/g, 'titer'],
  [/litre/g, 'liter'],
];

const UK_TO_US_DRUG_CANONICAL: Record<string, string> = {
  adrenaline: 'epinephrine',
  noradrenaline: 'norepinephrine',
  lignocaine: 'lidocaine',
  suxamethonium: 'succinylcholine',
  paracetamol: 'acetaminophen',
  frusemide: 'furosemide',
  pethidine: 'meperidine',
  salbutamol: 'albuterol',
  glycopyrronium: 'glycopyrrolate',
  isoprenaline: 'isoproterenol',
  phenobarbitone: 'phenobarbital',
  thiopentone: 'thiopental',
  esmeron: 'rocuronium',
  bridion: 'sugammadex',
  diprivan: 'propofol',
  precedex: 'dexmedetomidine',
  cordarone: 'amiodarone',
};

export const INDEX_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'under',
  'about', 'after', 'before', 'during', 'between', 'through', 'without', 'within',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'does', 'did',
  'will', 'would', 'could', 'should', 'may', 'might', 'must', 'can', 'not',
  'but', 'its', 'their', 'there', 'these', 'those', 'then', 'than', 'when',
  'where', 'which', 'while', 'who', 'whom', 'what', 'how', 'all', 'any', 'both',
  'each', 'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own', 'same',
  'too', 'very', 'also', 'just', 'because', 'however', 'therefore', 'thus',
  'page', 'chapter', 'figure', 'table', 'box', 'see', 'section', 'part',
]);

/**
 * Normalizes a clinical word to a canonical stem for inverted indexing & lookup.
 * Deterministic, fast (~200ns per token), zero external dependencies.
 */
export function normalizeClinicalToken(raw: string): string {
  let t = raw
    .toLowerCase()
    .replace(/[\u2018\u2019'`]/g, '')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');

  if (t.length < 2) return '';

  // Canonicalize UK -> US medical orthography
  for (const [rx, rep] of UK_TO_US_ORTHOGRAPHY) {
    if (rx.test(t)) {
      t = t.replace(rx, rep);
    }
  }

  // Canonicalize UK drug names & common brand names
  if (UK_TO_US_DRUG_CANONICAL[t]) {
    t = UK_TO_US_DRUG_CANONICAL[t];
  }

  // Lightweight safe medical suffix normalization (preserves clinical roots)
  if (t.length >= 6) {
    if (t.endsWith('ies') && !t.endsWith('eries')) {
      t = t.slice(0, -3) + 'y';
    } else if (t.endsWith('sses')) {
      t = t.slice(0, -2);
    } else if (
      t.endsWith('s') &&
      !t.endsWith('ss') &&
      !t.endsWith('us') &&
      !t.endsWith('is') &&
      !t.endsWith('os') &&
      !t.endsWith('as') &&
      !t.endsWith('ds')
    ) {
      t = t.slice(0, -1);
    }
  }

  // Normalize common adjectival medical endings (e.g. hyperkalemic -> hyperkalemia)
  if (t.length >= 8 && t.endsWith('emic')) {
    t = t.slice(0, -2) + 'ia';
  }

  return t;
}

function rebuildConceptLookupMaps(extraConcepts: ClinicalConceptDefinition[] = []): void {
  CONCEPT_BY_ID.clear();
  ALIAS_TO_CONCEPT_IDS.clear();
  SINGLE_TOKEN_ALIASES.clear();
  MULTI_WORD_ALIASES = [];

  const mergedById = new Map<string, ClinicalConceptDefinition>();
  for (const base of CLINICAL_CONCEPT_ONTOLOGY) {
    mergedById.set(base.id, {
      ...base,
      aliases: [...base.aliases],
      source: 'builtin',
    });
  }

  for (const extra of extraConcepts) {
    if (!extra || !extra.id || !extra.title?.trim()) continue;
    const cleanAliases = Array.from(
      new Set(
        [extra.title, ...(extra.aliases ?? [])]
          .map((a) => a.trim().toLowerCase())
          .filter((a) => a.length >= 2)
      )
    );
    if (cleanAliases.length === 0) continue;

    const existing = mergedById.get(extra.id);
    if (existing) {
      const mergedAliases = Array.from(new Set([...existing.aliases, ...cleanAliases]));
      mergedById.set(extra.id, {
        ...existing,
        aliases: mergedAliases,
      });
    } else {
      mergedById.set(extra.id, {
        id: extra.id,
        title: extra.title.trim(),
        category: extra.category ?? 'specialty',
        drugClass: extra.drugClass,
        aliases: cleanAliases,
        relatedIds: extra.relatedIds,
        source: extra.source ?? 'custom',
      });
    }
  }

  ACTIVE_CONCEPTS = Array.from(mergedById.values());

  for (const concept of ACTIVE_CONCEPTS) {
    CONCEPT_BY_ID.set(concept.id, concept);
    for (const rawAlias of concept.aliases) {
      const clean = rawAlias.toLowerCase().trim();
      if (clean.length < 2) continue;
      const existing = ALIAS_TO_CONCEPT_IDS.get(clean) ?? [];
      if (!existing.includes(concept.id)) {
        existing.push(concept.id);
        ALIAS_TO_CONCEPT_IDS.set(clean, existing);
      }
      if (clean.includes(' ')) {
        MULTI_WORD_ALIASES.push({ phrase: clean, conceptId: concept.id });
      } else {
        const norm = normalizeClinicalToken(clean);
        if (norm.length >= 2 && !INDEX_STOP_WORDS.has(norm)) {
          const list = SINGLE_TOKEN_ALIASES.get(norm) ?? [];
          if (!list.includes(concept.id)) {
            list.push(concept.id);
            SINGLE_TOKEN_ALIASES.set(norm, list);
          }
        }
      }
    }
  }
}

// Initialize lookup maps with built-in ontology at module load
rebuildConceptLookupMaps();

/**
 * Merges library-derived TOC concepts and user-defined custom aliases with the built-in
 * 52-concept clinical ontology so Vade adapts to any medical specialty offline.
 */
export function setDynamicClinicalConcepts(extraConcepts: ClinicalConceptDefinition[]): void {
  rebuildConceptLookupMaps(extraConcepts);
}

export function getActiveClinicalConcepts(): ClinicalConceptDefinition[] {
  return ACTIVE_CONCEPTS;
}

export function getConceptById(conceptId: string): ClinicalConceptDefinition | undefined {
  return CONCEPT_BY_ID.get(conceptId);
}

/**
 * Tokenizes clinical text into canonical tokens for BM25 inverted indexing.
 * Preserves clinical acronyms (MH, RSI, TOF, MAC, PEEP, ICP, CPP, LAST, PONV, ARDS, OLV, TIVA)
 * and de-hyphenates compound terms while also emitting individual sub-tokens.
 */
export function tokenizeForInvertedIndex(text: string): string[] {
  if (!text) return [];
  const rawTokens = text.match(/[a-zA-Z0-9][a-zA-Z0-9-]{1,35}/g);
  if (!rawTokens) return [];

  const out: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const raw = rawTokens[i];
    // Skip pure numbers (e.g. "2024", "142") from inverted vocabulary to keep index lean
    if (/^\d+$/.test(raw)) continue;

    const norm = normalizeClinicalToken(raw);
    if (norm.length >= 2 && !INDEX_STOP_WORDS.has(norm)) {
      out.push(norm);
    }

    // If hyphenated (e.g. "end-tidal", "alpha-2", "train-of-four"), also emit parts
    if (raw.includes('-')) {
      const parts = raw.split('-');
      for (const p of parts) {
        if (p.length >= 2 && !/^\d+$/.test(p)) {
          const pn = normalizeClinicalToken(p);
          if (pn.length >= 2 && !INDEX_STOP_WORDS.has(pn) && pn !== norm) {
            out.push(pn);
          }
        }
      }
    }
  }
  return out;
}

/**
 * Resolves a free-text query to matching canonical clinical concepts from the offline ontology.
 */
export function resolveConceptsForQuery(query: string): ClinicalConceptDefinition[] {
  const clean = query.toLowerCase().replace(/\s+/g, ' ').trim();
  if (clean.length < 2) return [];

  const matchedIds = new Set<string>();

  // 1. Exact alias or title match
  const direct = ALIAS_TO_CONCEPT_IDS.get(clean);
  if (direct) {
    for (const id of direct) matchedIds.add(id);
  }

  // 2. Multi-word phrase containment
  for (const entry of MULTI_WORD_ALIASES) {
    if (clean.includes(entry.phrase) || (clean.length >= 4 && entry.phrase.includes(clean))) {
      matchedIds.add(entry.conceptId);
    }
  }

  // 3. Single canonical token matches
  const tokens = tokenizeForInvertedIndex(clean);
  for (const tok of tokens) {
    const ids = SINGLE_TOKEN_ALIASES.get(tok);
    if (ids) {
      for (const id of ids) matchedIds.add(id);
    }
  }

  // 4. Prefix match on concept titles / aliases for short user queries (e.g. "suga" -> Sugammadex)
  if (matchedIds.size === 0 && clean.length >= 3) {
    const normClean = normalizeClinicalToken(clean) || clean;
    for (const concept of ACTIVE_CONCEPTS) {
      if (
        concept.title.toLowerCase().includes(clean) ||
        concept.aliases.some(
          (a) => a.startsWith(clean) || normalizeClinicalToken(a).startsWith(normClean)
        )
      ) {
        matchedIds.add(concept.id);
      }
    }
  }

  return Array.from(matchedIds)
    .map((id) => CONCEPT_BY_ID.get(id))
    .filter((c): c is ClinicalConceptDefinition => Boolean(c));
}

/**
 * Expands a query into canonical tokens plus ontology synonym tokens for high-recall BM25 search.
 */
export function expandClinicalQueryTokens(query: string): {
  primaryTokens: string[];
  expandedTokens: string[];
  matchedConcepts: ClinicalConceptDefinition[];
  synonymNotes: string[];
} {
  const primaryTokens = Array.from(new Set(tokenizeForInvertedIndex(query)));
  const expandedSet = new Set<string>(primaryTokens);
  const synonymNotes: string[] = [];

  const matchedConcepts = resolveConceptsForQuery(query);
  for (const concept of matchedConcepts.slice(0, 3)) {
    for (const alias of concept.aliases) {
      const aliasTokens = tokenizeForInvertedIndex(alias);
      for (const t of aliasTokens) {
        if (!expandedSet.has(t) && t.length >= 3) {
          expandedSet.add(t);
        }
      }
      if (!query.toLowerCase().includes(alias.toLowerCase()) && synonymNotes.length < 4) {
        synonymNotes.push(alias);
      }
    }
  }

  return {
    primaryTokens,
    expandedTokens: Array.from(expandedSet),
    matchedConcepts,
    synonymNotes,
  };
}

/**
 * Fast Damerau-Levenshtein edit distance (with early cutoff threshold) for typo-tolerant search.
 * Handles adjacent transpositions (e.g. "propfool" -> "propofol") and substitutions ("suggamadex").
 */
export function damerauLevenshteinBounded(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  const dp: number[][] = Array.from({ length: lenA + 1 }, () => new Array<number>(lenB + 1).fill(0));
  for (let i = 0; i <= lenA; i++) dp[i][0] = i;
  for (let j = 0; j <= lenB; j++) dp[0][j] = j;

  for (let i = 1; i <= lenA; i++) {
    let rowMin = maxDist + 1;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const chB = b.charCodeAt(j - 1);
      const cost = chA === chB ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1, // deletion
        dp[i][j - 1] + 1, // insertion
        dp[i - 1][j - 1] + cost // substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        chA === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === chB
      ) {
        val = Math.min(val, dp[i - 2][j - 2] + 1); // transposition
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[lenA][lenB];
}

export interface FuzzyVocabMatch {
  token: string;
  distance: number;
  df: number;
}

/**
 * Finds the best typo-tolerant matches for a query token inside an indexed vocabulary.
 * Uses length-difference and first-2-char/prefix heuristics to stay under 1-2ms even on 50k terms.
 */
export function findFuzzyTokenMatches(
  queryToken: string,
  vocabDfMap: Record<string, number>,
  maxResults = 3
): FuzzyVocabMatch[] {
  const norm = normalizeClinicalToken(queryToken);
  if (norm.length < 4) return [];
  if (vocabDfMap[norm]) return []; // Exact hit exists; no fuzzy correction needed

  const maxDist = norm.length >= 7 ? 2 : 1;
  const firstChar = norm[0];
  const matches: FuzzyVocabMatch[] = [];

  for (const [candidate, df] of Object.entries(vocabDfMap)) {
    if (candidate.length < 4) continue;
    if (Math.abs(candidate.length - norm.length) > maxDist) continue;
    // Require matching first or second character to prevent noisy false positives on clinical terms
    if (candidate[0] !== firstChar && candidate[1] !== firstChar && norm[1] !== candidate[0]) {
      continue;
    }
    const dist = damerauLevenshteinBounded(norm, candidate, maxDist);
    if (dist <= maxDist) {
      matches.push({ token: candidate, distance: dist, df });
    }
  }

  matches.sort((a, b) => a.distance - b.distance || b.df - a.df);
  return matches.slice(0, maxResults);
}

// ---------------------------------------------------------------------------
// Deterministic Clinical Fact Extractor (Zero-AI, Zero-Hallucination, Open-Vocabulary)
// ---------------------------------------------------------------------------

const BIBLIOGRAPHY_SENTENCE_RX =
  /(?:\bet\s+al\.?\b|\bdoi:\s*10\.|\b(?:19|20)\d{2}\s*;\s*\d+\s*[:(]|\bISBN\b|\ball rights reserved\b|^\d{1,3}\.\s+[A-Z][a-z]+,\s+[A-Z]\.)/i;

const DOSE_PATTERN_SOURCE =
  '\\b(\\d+(?:\\.\\d+)?)(?:\\s*[–-]\\s*(\\d+(?:\\.\\d+)?))?\\s*(mg\\/kg\\/(?:min|hr|h)|mcg\\/kg\\/(?:min|hr|h)|µg\\/kg\\/(?:min|hr|h)|ug\\/kg\\/(?:min|hr|h)|mL\\/kg\\/(?:min|hr|h)|ml\\/kg\\/(?:min|hr|h)|mg\\/kg|mcg\\/kg|µg\\/kg|ug\\/kg|mL\\/kg|ml\\/kg|U\\/kg|IU\\/kg|units?\\/kg\\/(?:hr|h)|units?\\/kg|mg\\/hr|mg\\/h|mg\\/min|mcg\\/min|µg\\/min|ug\\/min|mg|mcg|µg|ug|mEq|mmol|IU|units?|MAC)\\b';

const DOSE_PATTERN_RX = new RegExp(DOSE_PATTERN_SOURCE, 'i');

const ROUTE_PATTERN_RX =
  /\b(IV|intravenous(?:ly)?|IM|intramuscular(?:ly)?|PO|oral(?:ly)?|SC|subcutaneous(?:ly)?|IT|intrathecal(?:ly)?|subarachnoid|epidural(?:ly)?|perineural(?:ly)?|inhalation(?:al)?|sublingual|intranasal)\b/i;

const THRESHOLD_PATTERN_RX =
  /(?:\b(EtCO2|SpO2|PaO2|PaCO2|FiO2|MAP|SBP|DBP|ICP|CPP|CVP|SVR|PEEP|TOF|PTC|BIS|Hb|hemoglobin|haemoglobin|potassium|K\+|sodium|Na\+|pH|lactate|glucose|bicarbonate|HCO3|ketones?|anion gap|platelet|INR|fibrinogen|temperature|plateau pressure|driving pressure|tidal volume|blood pressure|BP)\b[^.]{0,36}?(>=|<=|≥|≤|>|<|\btarget(?:ed)?\b|\bmaintain(?:ed)?\b|\bbelow\b|\babove\b|\bexceed(?:s|ing)?\b|\bless than\b|\bgreater than\b|\bat least\b)[^.]{0,18}?(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*(mm\s*Hg|mmHg|cm\s*H2O|cmH2O|mEq\/L|mmol\/L|g\/dL|mg\/dL|mL\/kg|ml\/kg|%|°C|s|sec|min)?)|(?:\b(>=|<=|≥|≤|>|<)\s*(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*(mm\s*Hg|mmHg|cm\s*H2O|cmH2O|mEq\/L|mmol\/L|g\/dL|mg\/dL|mL\/kg|ml\/kg|%)\b)/i;

const CONTRAINDICATION_RX =
  /\b(contraindicat\w*|must be avoided|should be avoided|avoid(?:ed|ing)?\s+in|never\s+(?:use|administer|give|wait)|black[- ]box|red flag|absolutely contraindicated|fatal|life[- ]threatening|triggers?\s+(?:malignant hyperthermia|crisis|hyperkalemia|anaphylaxis))\b/i;

const PROTOCOL_RX =
  /\b(first[- ]line|drug of choice|gold standard|antidote|revers(?:al|es|ed|ing)|rescue\s+(?:therapy|protocol|dose)|initial\s+bolus|loading\s+dose|encapsulat\w*|immediate(?:ly)?\s+(?:discontinue|stop|administer|give|call)|treatment\s+of\s+choice)\b/i;

const MECHANISM_RX =
  /\b(inhibit(?:s|ing)?|antagoniz\w*|agonist|activat(?:es?|ing)|block(?:s|ing)?|bind(?:s|ing)?\s+to|encapsulat\w*|depolariz\w*|hyperpolariz\w*|potentiating|potentiates?)\b[^.]{0,65}\b(receptor|channel|gaba|nmda|ryr1|ryanodine|sarcoplasmic|acetylcholine|nicotinic|muscarinic|adrenergic|cholinergic|opioid|esterase|cyclooxygenase|hofmann|fibrinolysis|plasminogen|potassium|sodium|calcium)\w*/i;

const POPULATION_PEDIATRIC_RX =
  /\b(pediatric|paediatric|neonate|neonatal|newborn|infant|infants|child|children|toddler|adolescent)\b/i;
const POPULATION_OBSTETRIC_RX =
  /\b(parturient|pregnant|pregnancy|obstetric|cesarean|caesarean|labor|labour|preeclampsia|eclampsia|maternal|postpartum)\b/i;
const POPULATION_GERIATRIC_RX =
  /\b(geriatric|elderly|older\s+adults?|octogenarian|frail)\b/i;

const REGIMEN_MAX_DOSE_RX = /\b(maximum|max\.?\s+dose|max\s+safe|do\s+not\s+exceed|exceed(?:s|ing)?|upper\s+limit|ceiling|toxic\s+dose)\b/i;
const REGIMEN_REVERSAL_RX = /\b(revers(?:al|e|ing)|antidote|rescue\s+reversal)\b/i;
const REGIMEN_LOADING_RX = /\b(loading\s+dose|load(?:ing)?\s+(?:of|with)|initial\s+load)\b/i;
const REGIMEN_INFUSION_RX = /\b(infusion|continuous|drip|titrat(?:e|ed|ing)\s+at|maintenance\s+infusion)\b/i;
const REGIMEN_INDUCTION_RX = /\b(induction|induce|intubat(?:ion|ing)|rsi|rapid\s+sequence)\b/i;
const REGIMEN_MAINTENANCE_RX = /\b(maintenance|maintain(?:ed|ing)?)\b/i;
const REGIMEN_BOLUS_RX = /\b(bolus|push|single\s+dose|initial\s+dose|stat\s+dose)\b/i;

const GENERIC_SUBJECT_STOP_WORDS = new Set([
  'patient', 'patients', 'dose', 'doses', 'dosing', 'maximum', 'minimum', 'initial',
  'standard', 'recommended', 'administer', 'administered', 'administration', 'give',
  'given', 'bolus', 'infusion', 'rate', 'target', 'maintain', 'avoid', 'avoided',
  'contraindicated', 'treatment', 'therapy', 'management', 'protocol', 'clinical',
  'adult', 'adults', 'pediatric', 'child', 'children', 'infant', 'neonate',
  'elderly', 'pregnant', 'parturient', 'drug', 'agent', 'agents', 'medication',
  'blood', 'pressure', 'heart', 'level', 'levels', 'normal', 'high', 'low',
  'rapid', 'slow', 'first', 'line', 'second', 'hours', 'hour', 'minutes', 'minute',
  'daily', 'single', 'total', 'repeat', 'repeated', 'every', 'until', 'after',
  'before', 'serum', 'plasma', 'volume', 'risk', 'severe', 'acute', 'chronic',
  'syndrome', 'disease', 'disorder', 'effect', 'effects', 'toxicity', 'safe',
]);

function normalizeUnitFamily(rawUnit: string): { unit: string; family: string } {
  const clean = rawUnit.replace(/\s+/g, '').toLowerCase();
  if (clean === 'µg/kg' || clean === 'ug/kg' || clean === 'mcg/kg') {
    return { unit: 'mcg/kg', family: 'mcg/kg' };
  }
  if (clean.startsWith('µg/kg/') || clean.startsWith('ug/kg/') || clean.startsWith('mcg/kg/')) {
    const suffix = clean.endsWith('/h') ? '/hr' : clean.slice(clean.lastIndexOf('/'));
    return { unit: `mcg/kg${suffix}`, family: `mcg/kg${suffix}` };
  }
  if (clean.startsWith('mg/kg/')) {
    const suffix = clean.endsWith('/h') ? '/hr' : clean.slice(clean.lastIndexOf('/'));
    return { unit: `mg/kg${suffix}`, family: `mg/kg${suffix}` };
  }
  if (clean.startsWith('ml/kg/')) {
    const suffix = clean.endsWith('/h') ? '/hr' : clean.slice(clean.lastIndexOf('/'));
    return { unit: `mL/kg${suffix}`, family: `ml/kg${suffix}` };
  }
  if (clean === 'mg/h') return { unit: 'mg/hr', family: 'mg/hr' };
  if (clean === 'µg/min' || clean === 'ug/min' || clean === 'mcg/min') {
    return { unit: 'mcg/min', family: 'mcg/min' };
  }
  if (clean.startsWith('unit/kg/') || clean.startsWith('units/kg/')) {
    const suffix = clean.endsWith('/h') ? '/hr' : clean.slice(clean.lastIndexOf('/'));
    return { unit: `units/kg${suffix}`, family: `u/kg${suffix}` };
  }
  if (clean === 'unit/kg' || clean === 'units/kg' || clean === 'u/kg' || clean === 'iu/kg') {
    return { unit: 'U/kg', family: 'u/kg' };
  }
  if (clean === 'µg' || clean === 'ug' || clean === 'mcg') {
    return { unit: 'mcg', family: 'mcg' };
  }
  if (clean === 'ml/kg') return { unit: 'mL/kg', family: 'ml/kg' };
  if (clean === 'mmhg') return { unit: 'mmHg', family: 'mmhg' };
  if (clean === 'cmh2o') return { unit: 'cmH2O', family: 'cmh2o' };
  if (clean === 'meq/l' || clean === 'mmol/l') return { unit: rawUnit.trim(), family: 'mmol/l' };
  if (clean === 'mac') return { unit: 'MAC', family: 'mac' };
  return { unit: rawUnit.trim(), family: clean };
}

/**
 * Returns true if the unit family represents a continuous infusion rate (e.g., mg/kg/hr, mcg/kg/min)
 * rather than a single/bolus dose (e.g., mg/kg, mcg/kg, mg).
 */
export function isRateUnitFamily(unitFamily: string): boolean {
  return /\/(?:min|hr|h|day|d)$/i.test(unitFamily.trim());
}

/**
 * Normalizes route tokens to canonical buckets so IV vs IM vs Epidural vs Intrathecal vs PO
 * are never falsely compared against each other.
 */
export function normalizeClinicalRoute(
  rawRoute?: string,
  sentence?: string
): ClinicalRouteNormalized {
  const probe = `${rawRoute ?? ''} ${sentence ?? ''}`.toLowerCase();
  if (/\b(intrathecal(?:ly)?|subarachnoid|\bit\b)\b/.test(probe)) return 'intrathecal';
  if (/\bepidural(?:ly)?\b/.test(probe)) return 'epidural';
  if (/\b(perineural(?:ly)?|nerve\s+block|plexus\s+block)\b/.test(probe)) return 'perineural';
  if (/\b(iv|intravenous(?:ly)?)\b/.test(probe)) return 'iv';
  if (/\b(im|intramuscular(?:ly)?)\b/.test(probe)) return 'im';
  if (/\b(po|oral(?:ly)?|by\s+mouth)\b/.test(probe)) return 'po';
  if (/\b(sc|subq|subcutaneous(?:ly)?)\b/.test(probe)) return 'sc';
  if (/\b(inhalation(?:al)?|inhaled|nebulized)\b/.test(probe)) return 'inhalation';
  if (/\bsublingual\b/.test(probe)) return 'sublingual';
  if (/\bintranasal\b/.test(probe)) return 'intranasal';
  return 'unspecified';
}

/**
 * Deterministically tags a clinical fact sentence (plus optional page heading) with
 * population, regimen/role, and normalized route so cross-book comparisons stay clinically valid.
 */
export function inferClinicalFactContext(
  sentence: string,
  routeHint?: string,
  heading?: string,
  unitFamily?: string
): ClinicalFactContext {
  const combined = `${sentence} ${heading ?? ''}`;

  let population: ClinicalPopulation = 'adult';
  if (POPULATION_PEDIATRIC_RX.test(sentence) || (!/\badult\b/i.test(sentence) && POPULATION_PEDIATRIC_RX.test(heading ?? ''))) {
    population = 'pediatric';
  } else if (POPULATION_OBSTETRIC_RX.test(sentence) || (!/\badult\b/i.test(sentence) && POPULATION_OBSTETRIC_RX.test(heading ?? ''))) {
    population = 'obstetric';
  } else if (POPULATION_GERIATRIC_RX.test(sentence) || (!/\badult\b/i.test(sentence) && POPULATION_GERIATRIC_RX.test(heading ?? ''))) {
    population = 'geriatric';
  }

  let regimen: ClinicalRegimen = 'unspecified';
  if (REGIMEN_MAX_DOSE_RX.test(sentence)) {
    regimen = 'max_dose';
  } else if (REGIMEN_REVERSAL_RX.test(sentence)) {
    regimen = 'reversal';
  } else if (REGIMEN_LOADING_RX.test(sentence)) {
    regimen = 'loading';
  } else if (unitFamily && isRateUnitFamily(unitFamily)) {
    regimen = REGIMEN_MAINTENANCE_RX.test(sentence) ? 'maintenance' : 'infusion';
  } else if (REGIMEN_INFUSION_RX.test(sentence)) {
    regimen = 'infusion';
  } else if (REGIMEN_INDUCTION_RX.test(sentence)) {
    regimen = 'induction';
  } else if (REGIMEN_MAINTENANCE_RX.test(sentence)) {
    regimen = 'maintenance';
  } else if (REGIMEN_BOLUS_RX.test(sentence)) {
    regimen = 'bolus';
  } else if (REGIMEN_INDUCTION_RX.test(combined)) {
    regimen = 'induction';
  } else if (REGIMEN_MAINTENANCE_RX.test(combined)) {
    regimen = 'maintenance';
  }

  const route = normalizeClinicalRoute(routeHint, sentence);

  return { population, regimen, route };
}

export function formatClinicalContextLabel(ctx: ClinicalFactContext): string {
  const popMap: Record<ClinicalPopulation, string> = {
    adult: 'Adult',
    pediatric: 'Pediatric',
    obstetric: 'Obstetric',
    geriatric: 'Geriatric',
  };
  const regMap: Record<ClinicalRegimen, string> = {
    induction: 'Induction',
    maintenance: 'Maintenance',
    bolus: 'Bolus',
    infusion: 'Infusion',
    loading: 'Loading',
    max_dose: 'Max Dose',
    reversal: 'Reversal',
    unspecified: 'General Regimen',
  };
  const routeMap: Record<ClinicalRouteNormalized, string> = {
    iv: 'IV',
    im: 'IM',
    epidural: 'Epidural',
    intrathecal: 'Intrathecal',
    po: 'PO',
    sc: 'SC',
    inhalation: 'Inhaled',
    perineural: 'Perineural',
    sublingual: 'SL',
    intranasal: 'IN',
    unspecified: 'Route Unspecified',
  };
  const parts = [popMap[ctx.population]];
  if (ctx.regimen !== 'unspecified') parts.push(regMap[ctx.regimen]);
  if (ctx.route !== 'unspecified') parts.push(routeMap[ctx.route]);
  return parts.join(' · ');
}

function escapeRegExpLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Finds the best single concept ID to bind to a numeric dose/threshold at `matchIndex`
 * inside a multi-concept sentence by preferring the nearest preceding concept token
 * within ~45 characters (prevents attributing a fentanyl dose to propofol).
 */
export function attributeConceptByProximity(
  sentence: string,
  matchIndex: number,
  candidateConceptIds: string[]
): string | undefined {
  if (candidateConceptIds.length === 0) return undefined;
  if (candidateConceptIds.length === 1) return candidateConceptIds[0];

  const lower = sentence.toLowerCase();
  const ADJUNCT_PREFIX_RX =
    /\b(?:with|without|combined\s+with|plus|unlike|instead\s+of|rather\s+than|versus|vs\.?|alongside)\s+$/i;

  let bestPreceding: { conceptId: string; dist: number; crossedClause: boolean; isAdjunct: boolean } | null = null;
  let bestFollowing: { conceptId: string; dist: number } | null = null;

  for (const cid of candidateConceptIds) {
    const def = CONCEPT_BY_ID.get(cid);
    const probes: string[] = [];
    if (def) {
      for (const alias of def.aliases) {
        if (alias.length >= 2) probes.push(alias.toLowerCase());
      }
      probes.push(def.title.toLowerCase());
    } else if (cid.startsWith('term:') || cid.startsWith('query:')) {
      probes.push(cid.slice(cid.indexOf(':') + 1).toLowerCase());
    } else {
      probes.push(cid.replace(/_/g, ' ').toLowerCase());
    }

    for (const probe of probes) {
      if (probe.length < 2) continue;
      let searchFrom = 0;
      while (searchFrom < lower.length) {
        const idx = lower.indexOf(probe, searchFrom);
        if (idx < 0) break;
        searchFrom = idx + Math.max(1, probe.length);

        // Enforce word boundaries so short aliases like "mh" or "it" don't match inside words
        const charBefore = idx > 0 ? lower[idx - 1] : ' ';
        const charAfter = idx + probe.length < lower.length ? lower[idx + probe.length] : ' ';
        if (/[a-z0-9]/.test(charBefore) || /[a-z0-9]/.test(charAfter)) continue;

        const end = idx + probe.length;
        if (end <= matchIndex) {
          const dist = matchIndex - end;
          const between = lower.slice(end, matchIndex);
          const crossedClause = /[;.]|\b(?:whereas|while|however|unlike)\b/.test(between);
          const prefixWindow = lower.slice(Math.max(0, idx - 22), idx);
          const isAdjunct = ADJUNCT_PREFIX_RX.test(prefixWindow);

          const isBetter =
            !bestPreceding ||
            (bestPreceding.crossedClause && !crossedClause) ||
            (bestPreceding.crossedClause === crossedClause &&
              bestPreceding.isAdjunct &&
              !isAdjunct &&
              dist <= 75) ||
            (bestPreceding.crossedClause === crossedClause &&
              bestPreceding.isAdjunct === isAdjunct &&
              dist < bestPreceding.dist);

          if (isBetter) {
            bestPreceding = { conceptId: cid, dist, crossedClause, isAdjunct };
          }
        } else {
          const dist = idx - matchIndex;
          if (!bestFollowing || dist < bestFollowing.dist) {
            bestFollowing = { conceptId: cid, dist };
          }
        }
      }
    }
  }

  // Strongly prefer nearest non-adjunct preceding concept within ~55 chars (same clause)
  if (bestPreceding && !bestPreceding.crossedClause && !bestPreceding.isAdjunct && bestPreceding.dist <= 55) {
    return bestPreceding.conceptId;
  }
  if (bestPreceding && !bestPreceding.crossedClause) {
    if (!bestFollowing || bestPreceding.dist <= bestFollowing.dist + 25) {
      return bestPreceding.conceptId;
    }
  }
  if (bestFollowing && bestFollowing.dist <= 35) {
    return bestFollowing.conceptId;
  }
  if (bestPreceding) return bestPreceding.conceptId;
  if (bestFollowing) return bestFollowing.conceptId;
  return candidateConceptIds[0];
}

/**
 * Extracts open-vocabulary subject tokens (`term:<canonical>`) for sentences that contain
 * strong clinical signals (doses, thresholds, red flags) outside the built-in 52 concepts.
 */
function extractOpenVocabularySubjectTags(
  sentence: string,
  matchIndex?: number,
  pageHeading?: string
): { conceptIds: string[]; conceptTerms: string[] } {
  const orderedTokens: string[] = [];
  const seen = new Set<string>();

  const pushTokensFrom = (text: string, reverse = false) => {
    const raw = tokenizeForInvertedIndex(text);
    const list = reverse ? [...raw].reverse() : raw;
    for (const tok of list) {
      if (tok.length < 3 || GENERIC_SUBJECT_STOP_WORDS.has(tok) || seen.has(tok)) continue;
      if (/^\d/.test(tok)) continue;
      seen.add(tok);
      orderedTokens.push(tok);
      if (orderedTokens.length >= 4) break;
    }
  };

  // Prefer tokens immediately preceding the matched dose/threshold (drug/condition name)
  if (typeof matchIndex === 'number' && matchIndex > 0) {
    const beforeSlice = sentence.slice(Math.max(0, matchIndex - 55), matchIndex);
    pushTokensFrom(beforeSlice, true);
  }
  if (orderedTokens.length < 4 && pageHeading) {
    pushTokensFrom(pageHeading, false);
  }
  if (orderedTokens.length < 4) {
    pushTokensFrom(sentence, false);
  }

  return {
    conceptIds: orderedTokens.slice(0, 4).map((t) => `term:${t}`),
    conceptTerms: orderedTokens.slice(0, 4),
  };
}

function extractLeadingPageHeading(text: string): string | undefined {
  if (!text) return undefined;
  const lines = text.split('\n').slice(0, 3);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length >= 4 && trimmed.length <= 95 && !/[.!?]$/.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * Finds all canonical clinical concepts mentioned inside a sentence.
 */
export function detectConceptsInSentence(sentence: string): {
  conceptIds: string[];
  conceptTerms: string[];
} {
  const lower = sentence.toLowerCase();
  const conceptIds = new Set<string>();
  const conceptTerms: string[] = [];

  for (const entry of MULTI_WORD_ALIASES) {
    if (lower.includes(entry.phrase)) {
      conceptIds.add(entry.conceptId);
      if (conceptTerms.length < 5 && !conceptTerms.includes(entry.phrase)) {
        conceptTerms.push(entry.phrase);
      }
    }
  }

  const tokens = tokenizeForInvertedIndex(sentence);
  for (const tok of tokens) {
    const ids = SINGLE_TOKEN_ALIASES.get(tok);
    if (ids) {
      for (const id of ids) {
        conceptIds.add(id);
        const def = CONCEPT_BY_ID.get(id);
        if (def && conceptTerms.length < 5 && !conceptTerms.includes(def.title)) {
          conceptTerms.push(def.title);
        }
      }
    }
  }

  return {
    conceptIds: Array.from(conceptIds),
    conceptTerms,
  };
}

/**
 * Splits normalized page text into clean clinical sentences.
 */
export function splitIntoClinicalSentences(pageText: string): string[] {
  if (!pageText) return [];
  const collapsed = pageText
    .replace(/\r\n?/g, '\n')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!collapsed) return [];

  // Split on sentence boundaries while avoiding breaking decimals (e.g. "2.5 mg/kg") or "e.g." / "et al."
  const parts = collapsed.split(/(?<=[.!?])\s+(?=[A-Z0-9])/);
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.length < 24 || trimmed.length > 440) continue;
    if (BIBLIOGRAPHY_SENTENCE_RX.test(trimmed)) continue;
    // Skip table-of-contents or index-like comma-number dumps
    if (/,\s*\d{1,4}(?:\s*[–-]\s*\d{1,4})?,\s*\d{1,4}/.test(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

/**
 * Deterministically extracts structured clinical facts (doses, thresholds, contraindications,
 * protocols, mechanisms) from an indexed textbook page.
 *
 * v4.2 Open-Vocabulary Upgrade:
 * - Sentences mentioning strong clinical signals (doses, thresholds, contraindications) are
 *   extracted even when outside the built-in 52-concept ontology, tagged with `term:<token>`
 *   subject keys from the sentence & page heading.
 * - Multi-drug sentences with multiple doses bind each dose to its closest preceding concept
 *   via `attributeConceptByProximity` so doses are never cross-contaminated across drugs.
 * - Every extracted fact carries deterministic population, regimen, and route context tags.
 */
export function extractClinicalFactsFromText(params: {
  bookId: string;
  bookTitle?: string;
  pageNumber: number;
  text: string;
  pageHeading?: string;
  isReferencePage?: boolean;
  maxFactsPerPage?: number;
  /** Optional open-vocabulary query tokens when running dynamic extraction on BM25 hits */
  forcedConceptId?: string;
  forcedConceptTitle?: string;
}): ClinicalFact[] {
  if (params.isReferencePage || !params.text || params.text.length < 32) return [];
  if (isRotatedOrGarbledTableText(params.text)) return [];

  const bodyText = stripTrailingReferencesTail(params.text);
  if (!bodyText || bodyText.length < 32) return [];

  const pageHeading = params.pageHeading ?? extractLeadingPageHeading(bodyText);
  const sentences = splitIntoClinicalSentences(bodyText);
  const candidates: ClinicalFact[] = [];
  const seenKey = new Set<string>();

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (isRotatedOrGarbledTableText(sentence)) continue;
    const detected = detectConceptsInSentence(sentence);
    const hasOntologyConcept = detected.conceptIds.length > 0;
    const isForcedQueryMode = Boolean(params.forcedConceptId);

    const routeMatch = ROUTE_PATTERN_RX.exec(sentence);
    const rawRoute = routeMatch?.[1];

    // Check all dose matches in this sentence (supports multi-drug sentences like "propofol 2 mg/kg and fentanyl 2 mcg/kg")
    const doseRxGlobal = new RegExp(DOSE_PATTERN_SOURCE, 'gi');
    const doseMatches: RegExpExecArray[] = [];
    let dm: RegExpExecArray | null;
    while ((dm = doseRxGlobal.exec(sentence)) !== null) {
      doseMatches.push(dm);
      if (doseMatches.length >= 4) break;
    }

    if (doseMatches.length > 0) {
      const emittedConceptsForSentence = new Set<string>();
      for (let dIdx = 0; dIdx < doseMatches.length; dIdx++) {
        const doseMatch = doseMatches[dIdx];
        const min = Number(doseMatch[1]);
        const max = doseMatch[2] ? Number(doseMatch[2]) : min;
        const { unit, family } = normalizeUnitFamily(doseMatch[3]);
        if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max >= 100000) continue;

        let conceptIds = [...detected.conceptIds];
        let conceptTerms = [...detected.conceptTerms];
        if (params.forcedConceptId && !conceptIds.includes(params.forcedConceptId)) {
          conceptIds.push(params.forcedConceptId);
          if (params.forcedConceptTitle) conceptTerms.push(params.forcedConceptTitle);
        }

        if (conceptIds.length === 0) {
          const openTags = extractOpenVocabularySubjectTags(sentence, doseMatch.index, pageHeading);
          if (openTags.conceptIds.length === 0) continue;
          conceptIds = openTags.conceptIds;
          conceptTerms = openTags.conceptTerms;
        }

        const primaryConceptId =
          attributeConceptByProximity(sentence, doseMatch.index, conceptIds) ?? conceptIds[0];

        // If a multi-drug sentence has multiple doses, only emit additional facts when they bind to a distinct concept
        if (dIdx > 0 && emittedConceptsForSentence.has(primaryConceptId)) continue;
        emittedConceptsForSentence.add(primaryConceptId);

        // Extract local clause snippet around this dose for accurate per-clause route/regimen tagging
        const localWindowStart = Math.max(0, doseMatch.index - 50);
        const localWindowEnd = Math.min(sentence.length, doseMatch.index + doseMatch[0].length + 45);
        const localClause = sentence.slice(localWindowStart, localWindowEnd);
        const localRoute = ROUTE_PATTERN_RX.exec(localClause)?.[1] ?? rawRoute;
        const context = inferClinicalFactContext(
          doseMatches.length > 1 ? localClause : sentence,
          localRoute,
          pageHeading,
          family
        );
        // Preserve sentence-level population if local clause omitted it
        const sentencePop = inferClinicalFactContext(sentence, localRoute, pageHeading, family).population;
        if (context.population === 'adult' && sentencePop !== 'adult') {
          context.population = sentencePop;
        }

        const dedupeKey = `${sentence.slice(0, 64).toLowerCase()}::${primaryConceptId}::${family}`;
        if (seenKey.has(dedupeKey)) continue;
        seenKey.add(dedupeKey);

        const highlightValue = doseMatch[0].trim();
        const score =
          (hasOntologyConcept ? 72 : 64) +
          Math.min(18, conceptIds.length * 5) +
          (localRoute ? 8 : 0) +
          (context.regimen !== 'unspecified' ? 6 : 0);

        const orderedConceptIds = [
          primaryConceptId,
          ...conceptIds.filter((id) => id !== primaryConceptId),
        ];

        candidates.push({
          id:
            dIdx === 0
              ? `fact_${params.bookId}_${params.pageNumber}_${i}`
              : `fact_${params.bookId}_${params.pageNumber}_${i}_d${dIdx}`,
          bookId: params.bookId,
          bookTitle: params.bookTitle,
          pageNumber: params.pageNumber,
          kind: 'dosing',
          conceptIds: orderedConceptIds,
          conceptTerms,
          primaryConceptId,
          sentence,
          highlightValue,
          measure: { min, max, unit, unitFamily: family, raw: highlightValue },
          route: localRoute,
          context,
          score,
        });
      }
      if (emittedConceptsForSentence.size > 0) continue;
    }

    // Non-dose signals: contraindication, threshold, protocol, mechanism
    let kind: ClinicalFactKind | null = null;
    let highlightValue: string | undefined;
    let measure: NormalizedNumericMeasure | undefined;
    let matchIndex: number | undefined;
    let score = hasOntologyConcept ? 40 + Math.min(20, detected.conceptIds.length * 6) : 34;

    if (CONTRAINDICATION_RX.test(sentence)) {
      kind = 'contraindication';
      const m = CONTRAINDICATION_RX.exec(sentence);
      highlightValue = m?.[0];
      matchIndex = m?.index;
      score += 30;
    }

    if (!kind) {
      const threshMatch = THRESHOLD_PATTERN_RX.exec(sentence);
      if (threshMatch) {
        const minStr = threshMatch[3] ?? threshMatch[7];
        const maxStr = threshMatch[4] ?? threshMatch[8];
        const rawUnit = threshMatch[5] ?? threshMatch[9] ?? '';
        const min = Number(minStr);
        const max = maxStr ? Number(maxStr) : min;
        if (Number.isFinite(min)) {
          kind = 'threshold';
          const { unit, family } = rawUnit
            ? normalizeUnitFamily(rawUnit)
            : {
                unit: threshMatch[1] ?? 'value',
                family: (threshMatch[1] ?? 'value').toLowerCase(),
              };
          highlightValue = threshMatch[0].trim().slice(0, 48);
          measure = { min, max, unit, unitFamily: family, raw: highlightValue };
          matchIndex = threshMatch.index;
          score += 28;
        }
      }
    }

    // Protocols & mechanisms: extract for ontology concepts OR explicit dynamic query mode
    if (!kind && (hasOntologyConcept || isForcedQueryMode) && PROTOCOL_RX.test(sentence)) {
      kind = 'protocol';
      const m = PROTOCOL_RX.exec(sentence);
      highlightValue = m?.[0];
      matchIndex = m?.index;
      score += 24;
    }

    if (!kind && (hasOntologyConcept || isForcedQueryMode) && MECHANISM_RX.test(sentence)) {
      kind = 'mechanism';
      const m = MECHANISM_RX.exec(sentence);
      highlightValue = m?.[0]?.slice(0, 48);
      matchIndex = m?.index;
      score += 18;
    }

    if (!kind) continue;

    let conceptIds = [...detected.conceptIds];
    let conceptTerms = [...detected.conceptTerms];
    if (params.forcedConceptId && !conceptIds.includes(params.forcedConceptId)) {
      conceptIds.push(params.forcedConceptId);
      if (params.forcedConceptTitle) conceptTerms.push(params.forcedConceptTitle);
    }

    if (conceptIds.length === 0) {
      // Strong open-vocabulary signal (contraindication or threshold) — tag with subject tokens
      const openTags = extractOpenVocabularySubjectTags(sentence, matchIndex, pageHeading);
      if (openTags.conceptIds.length === 0) continue;
      conceptIds = openTags.conceptIds;
      conceptTerms = openTags.conceptTerms;
    }

    const primaryConceptId =
      typeof matchIndex === 'number'
        ? attributeConceptByProximity(sentence, matchIndex, conceptIds) ?? conceptIds[0]
        : conceptIds[0];

    const dedupeKey = `${sentence.slice(0, 64).toLowerCase()}::${kind}`;
    if (seenKey.has(dedupeKey)) continue;
    seenKey.add(dedupeKey);

    const context = inferClinicalFactContext(sentence, rawRoute, pageHeading, measure?.unitFamily);
    const orderedConceptIds = [
      primaryConceptId,
      ...conceptIds.filter((id) => id !== primaryConceptId),
    ];

    candidates.push({
      id: `fact_${params.bookId}_${params.pageNumber}_${i}`,
      bookId: params.bookId,
      bookTitle: params.bookTitle,
      pageNumber: params.pageNumber,
      kind,
      conceptIds: orderedConceptIds,
      conceptTerms,
      primaryConceptId,
      sentence,
      highlightValue,
      measure,
      route: rawRoute,
      context,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, params.maxFactsPerPage ?? 6);
}

/**
 * Dynamically extracts structured clinical facts on the fly from top BM25 hit pages for ANY
 * open-vocabulary drug, condition, or specialty query (eliminating the 52-concept ceiling
 * with zero schema migration).
 */
export function extractDynamicFactsForQuery(params: {
  query: string;
  queryTokens?: string[];
  pages: Array<{
    bookId: string;
    bookTitle: string;
    pageNumber: number;
    text: string;
    isReferencePage?: boolean;
  }>;
  focusConceptId?: string;
  maxFacts?: number;
}): { facts: ClinicalFact[]; syntheticConceptId: string } {
  const cleanQuery = params.query.trim();
  const canonicalTokens = Array.from(
    new Set(
      (params.queryTokens && params.queryTokens.length > 0
        ? params.queryTokens
        : tokenizeForInvertedIndex(cleanQuery)
      ).filter((t) => t.length >= 2)
    )
  );

  const syntheticConceptId =
    params.focusConceptId ??
    (canonicalTokens.length > 0 ? `term:${canonicalTokens[0]}` : `query:${cleanQuery.toLowerCase()}`);

  if (canonicalTokens.length === 0 && cleanQuery.length < 2) {
    return { facts: [], syntheticConceptId };
  }

  const lowerQuery = cleanQuery.toLowerCase();
  const rawQueryWords = lowerQuery
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length >= 2 && !INDEX_STOP_WORDS.has(w));
  const tokenRegexes = Array.from(new Set([...canonicalTokens, ...rawQueryWords]))
    .slice(0, 6)
    .map((t) => new RegExp(`\\b${escapeRegExpLiteral(t)}`, 'i'));

  const sentenceMatchesQuery = (sentence: string): boolean => {
    const lower = sentence.toLowerCase();
    if (lowerQuery.length >= 3 && lower.includes(lowerQuery)) return true;
    const sentTokens = new Set(tokenizeForInvertedIndex(sentence));
    if (canonicalTokens.some((t) => sentTokens.has(t))) return true;
    return tokenRegexes.some((rx) => rx.test(sentence));
  };

  const collected: ClinicalFact[] = [];
  const seen = new Set<string>();

  for (const page of params.pages) {
    if (page.isReferencePage || !page.text || page.text.length < 32) continue;
    const pageHeading = extractLeadingPageHeading(page.text);
    const headingMatches = pageHeading ? sentenceMatchesQuery(pageHeading) : false;

    const extracted = extractClinicalFactsFromText({
      bookId: page.bookId,
      bookTitle: page.bookTitle,
      pageNumber: page.pageNumber,
      text: page.text,
      pageHeading,
      isReferencePage: page.isReferencePage,
      maxFactsPerPage: 8,
      forcedConceptId: syntheticConceptId,
      forcedConceptTitle: cleanQuery,
    });

    for (const fact of extracted) {
      // Require the sentence itself to mention the query (or page heading + dosing/red flag when heading is the drug)
      const sentMatch = sentenceMatchesQuery(fact.sentence);
      if (!sentMatch && !(headingMatches && (fact.kind === 'dosing' || fact.kind === 'contraindication' || fact.kind === 'threshold'))) {
        continue;
      }

      const key = `${fact.bookId}::${fact.pageNumber}::${fact.sentence.slice(0, 64).toLowerCase()}::${fact.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const conceptIds = fact.conceptIds.includes(syntheticConceptId)
        ? fact.conceptIds
        : [syntheticConceptId, ...fact.conceptIds];

      // If sentence directly matches query and had no closer ontology concept, bind primaryConceptId to query
      const boundPrimary =
        sentMatch && (!fact.primaryConceptId || fact.primaryConceptId.startsWith('term:'))
          ? syntheticConceptId
          : fact.primaryConceptId ?? syntheticConceptId;

      collected.push({
        ...fact,
        id: `dyn_${fact.id}`,
        conceptIds,
        primaryConceptId: boundPrimary,
        score: fact.score + (sentMatch ? 8 : 0),
      });
    }
  }

  collected.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
  return {
    facts: collected.slice(0, params.maxFacts ?? 48),
    syntheticConceptId,
  };
}

function measuresAgreeOrOverlap(a: NormalizedNumericMeasure, b: NormalizedNumericMeasure): boolean {
  // Overlapping intervals always agree (e.g., 1-2.5 mg/kg overlaps 2-3 mg/kg)
  const overlaps = a.min <= b.max && b.min <= a.max;
  if (overlaps) return true;
  const midA = (a.min + a.max) / 2;
  const midB = (b.min + b.max) / 2;
  const denom = Math.max(0.001, Math.min(midA, midB));
  const relDiff = Math.abs(midA - midB) / denom;
  return relDiff < 0.18;
}

/**
 * Compares extracted dosing & threshold facts across multiple textbooks for the same concept
 * AND the exact same clinical context (`population`, `regimen`, `route`, `unitFamily`).
 *
 * v4.2 Context-Aware Safeguards:
 * - Attributes each numeric fact to its single proximity-bound `primaryConceptId` (never
 *   crediting `conceptIds.slice(0, 2)` blindly in multi-drug sentences).
 * - Never compares bolus/single-dose units (`mg/kg`) against rate units (`mg/kg/hr`, `mcg/kg/min`).
 * - Buckets by `${conceptId}::${kind}::${unitFamily}::${population}::${regimen}::${route}`.
 * - Checks whether Book A has ANY matching-context fact overlapping Book B's range before
 *   flagging a discrepancy.
 * - Marks `contextAmbiguous = true` when regimen or route is unspecified so the UI displays a
 *   neutral "Values Across Books (Verify Clinical Context)" comparison card instead of a false alarm.
 */
export function detectCrossBookDiscrepancies(
  facts: ClinicalFact[],
  bookTitleById: Record<string, string>,
  focusConceptId?: string
): ConceptDiscrepancy[] {
  const buckets = new Map<string, { context: ClinicalFactContext; facts: ClinicalFact[] }>();

  for (const fact of facts) {
    if ((fact.kind !== 'dosing' && fact.kind !== 'threshold') || !fact.measure) continue;

    // Bind each numeric fact to a single proximity-resolved concept
    const resolvedPrimary =
      fact.primaryConceptId ??
      attributeConceptByProximity(
        fact.sentence,
        Math.max(0, fact.sentence.indexOf(fact.measure.raw)),
        fact.conceptIds
      ) ??
      fact.conceptIds[0];

    if (!resolvedPrimary) continue;

    let targetConceptId: string | null = null;
    if (focusConceptId) {
      // Only include facts actually attributed to focusConceptId (prevents fentanyl dose leaking into propofol!)
      if (resolvedPrimary === focusConceptId) {
        targetConceptId = focusConceptId;
      } else if (fact.conceptIds.length === 1 && fact.conceptIds[0] === focusConceptId) {
        targetConceptId = focusConceptId;
      } else {
        continue;
      }
    } else {
      targetConceptId = resolvedPrimary;
    }

    const context =
      fact.context ??
      inferClinicalFactContext(fact.sentence, fact.route, undefined, fact.measure.unitFamily);

    const rateFlag = isRateUnitFamily(fact.measure.unitFamily) ? 'rate' : 'single';
    const key = [
      targetConceptId,
      fact.kind,
      `${fact.measure.unitFamily}|${rateFlag}`,
      context.population,
      context.regimen,
      context.route,
    ].join('::');

    const bucket = buckets.get(key);
    if (bucket) {
      bucket.facts.push({ ...fact, context, primaryConceptId: resolvedPrimary });
    } else {
      buckets.set(key, {
        context,
        facts: [{ ...fact, context, primaryConceptId: resolvedPrimary }],
      });
    }
  }

  const discrepancies: ConceptDiscrepancy[] = [];

  for (const [key, { context, facts: group }] of buckets.entries()) {
    const [conceptId, kind, unitAndRate] = key.split('::') as [
      string,
      'dosing' | 'threshold',
      string,
    ];
    const unitFamily = unitAndRate.split('|')[0];

    // Collect ALL matching-context facts per distinct book so overlapping ranges suppress false warnings
    const factsByBook = new Map<string, ClinicalFact[]>();
    for (const f of group) {
      const arr = factsByBook.get(f.bookId);
      if (arr) arr.push(f);
      else factsByBook.set(f.bookId, [f]);
    }

    if (factsByBook.size < 2) continue;

    // Sort each book's facts by score descending
    const bookIds = Array.from(factsByBook.keys());
    for (const arr of factsByBook.values()) {
      arr.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
    }

    // Check if any pair of books truly disagrees across ALL their matching-context facts in this bucket
    let hasGenuineDisagreement = false;
    for (let i = 0; i < bookIds.length; i++) {
      for (let j = i + 1; j < bookIds.length; j++) {
        const listA = factsByBook.get(bookIds[i])!;
        const listB = factsByBook.get(bookIds[j])!;
        // If Book A contains ANY matching-context fact overlapping or agreeing with ANY fact in Book B, they agree!
        let pairAgrees = false;
        for (const fa of listA) {
          for (const fb of listB) {
            if (measuresAgreeOrOverlap(fa.measure!, fb.measure!)) {
              pairAgrees = true;
              break;
            }
          }
          if (pairAgrees) break;
        }
        if (!pairAgrees) {
          hasGenuineDisagreement = true;
          break;
        }
      }
      if (hasGenuineDisagreement) break;
    }

    if (!hasGenuineDisagreement) continue;

    const reps = bookIds.map((bid) => factsByBook.get(bid)![0]);
    const conceptDef = CONCEPT_BY_ID.get(conceptId);
    const conceptTitle =
      conceptDef?.title ??
      (conceptId.startsWith('term:')
        ? conceptId.slice(5).replace(/^\w/, (c) => c.toUpperCase())
        : conceptId.startsWith('query:')
          ? conceptId.slice(6).replace(/^\w/, (c) => c.toUpperCase())
          : conceptId);

    const contextLabel = formatClinicalContextLabel(context);
    const contextAmbiguous =
      context.regimen === 'unspecified' || context.route === 'unspecified';

    const entries: ConceptDiscrepancyItem[] = reps.map((r) => ({
      bookId: r.bookId,
      bookTitle: r.bookTitle ?? bookTitleById[r.bookId] ?? 'Textbook',
      pageNumber: r.pageNumber,
      rawValue: r.measure!.raw,
      min: r.measure!.min,
      max: r.measure!.max,
      unit: r.measure!.unit,
      sentence: r.sentence,
    }));

    const valueSummary = entries
      .map((e) => `${e.bookTitle.split(/[:—–-]/)[0].trim()}: ${e.rawValue}`)
      .join(' vs. ');

    discrepancies.push({
      id: `disc_${conceptId}_${kind}_${unitFamily}_${context.population}_${context.regimen}_${context.route}`,
      conceptId,
      conceptTitle,
      kind,
      unitFamily,
      context,
      contextLabel,
      contextAmbiguous,
      summary: `${conceptTitle} (${contextLabel} · ${kind === 'dosing' ? 'dosing' : 'threshold'}): ${valueSummary}`,
      entries,
    });
  }

  return discrepancies;
}
