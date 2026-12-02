/**
 * Nigerian English (en-NG) Speech Recognition & Entity Accuracy Benchmark Harness (Phase 4).
 *
 * Evaluates Murf Finch STT accuracy on 30 realistic Nigerian hotel caller utterances covering
 * local geography (Lekki, Ikoyi, Ikeja, Wuse, Port Harcourt), Nigerian guest names, Naira figures,
 * Nigerian phone digits (+234 / 080 / 081 / 090), dates, and hospitality terminology.
 */

export interface NigerianEnglishBenchmarkPrompt {
  id: string;
  category: 'availability' | 'rates' | 'booking' | 'lookup' | 'escalation';
  referenceText: string;
  criticalEntities: string[];
}

export interface BenchmarkEvaluationSample {
  promptId: string;
  hypothesisText: string;
  sttLatencyMs?: number;
}

export interface BenchmarkPromptResult {
  promptId: string;
  wer: number;
  matchedEntities: string[];
  missedEntities: string[];
  entityAccuracy: number;
}

export interface NigerianEnglishBenchmarkReport {
  totalPrompts: number;
  averageWer: number;
  criticalEntityAccuracy: number;
  p50SttLatencyMs: number | null;
  p95SttLatencyMs: number | null;
  gateDecision: 'GO' | 'GO_WITH_MITIGATIONS' | 'ESCALATE_FALLBACK_STT';
  rationale: string;
  results: BenchmarkPromptResult[];
}

export const NIGERIAN_ENGLISH_HOTEL_CORPUS: NigerianEnglishBenchmarkPrompt[] = [
  {
    id: 'ng-01',
    category: 'availability',
    referenceText: 'Good afternoon, do you have a deluxe king room available at your Lekki branch this Friday for two nights?',
    criticalEntities: ['deluxe king', 'lekki', 'friday', 'two nights'],
  },
  {
    id: 'ng-02',
    category: 'availability',
    referenceText: 'Please check if there are two standard rooms free from December 18 to December 20 in Ikoyi.',
    criticalEntities: ['two', 'standard', 'december 18', 'december 20', 'ikoyi'],
  },
  {
    id: 'ng-03',
    category: 'rates',
    referenceText: 'How much is one night in the executive suite in Naira, does it include breakfast and VAT?',
    criticalEntities: ['executive suite', 'naira', 'breakfast', 'vat'],
  },
  {
    id: 'ng-04',
    category: 'booking',
    referenceText: 'My name is Chidi Okafor and my phone number is 0803 456 7890.',
    criticalEntities: ['chidi okafor', '08034567890'],
  },
  {
    id: 'ng-05',
    category: 'booking',
    referenceText: 'Book the room under Aisha Abdullahi, arriving Abuja Wuse Two on Monday.',
    criticalEntities: ['aisha abdullahi', 'abuja', 'wuse', 'monday'],
  },
  {
    id: 'ng-06',
    category: 'booking',
    referenceText: 'Please reserve a twin room for Tunde Bakare, email tunde dot bakare at gmail dot com.',
    criticalEntities: ['twin room', 'tunde bakare'],
  },
  {
    id: 'ng-07',
    category: 'booking',
    referenceText: 'The guest name is Ngozi Eze, checking in on January 5 for three adults and one child.',
    criticalEntities: ['ngozi eze', 'january 5', 'three adults', 'one child'],
  },
  {
    id: 'ng-08',
    category: 'availability',
    referenceText: 'I am flying into Ikeja airport tonight, do you still have a room near Victoria Island?',
    criticalEntities: ['ikeja', 'tonight', 'victoria island'],
  },
  {
    id: 'ng-09',
    category: 'rates',
    referenceText: 'Is the 125000 Naira rate per night or for the whole weekend?',
    criticalEntities: ['125000', 'naira', 'weekend'],
  },
  {
    id: 'ng-10',
    category: 'lookup',
    referenceText: 'Please check my booking confirmation number 172760 for Port Harcourt.',
    criticalEntities: ['172760', 'port harcourt'],
  },
  {
    id: 'ng-11',
    category: 'booking',
    referenceText: 'My surname is Adeyemi, first name Olumide, phone 0812 900 1122.',
    criticalEntities: ['adeyemi', 'olumide', '08129001122'],
  },
  {
    id: 'ng-12',
    category: 'availability',
    referenceText: 'Do you have connecting rooms available in Maitama Abuja next Saturday?',
    criticalEntities: ['connecting rooms', 'maitama', 'abuja', 'saturday'],
  },
  {
    id: 'ng-13',
    category: 'rates',
    referenceText: 'What is your corporate rate for four nights starting March 10?',
    criticalEntities: ['corporate rate', 'four nights', 'march 10'],
  },
  {
    id: 'ng-14',
    category: 'booking',
    referenceText: 'Yes, please confirm the reservation for Ibrahim Musa from December 22 to December 24.',
    criticalEntities: ['confirm', 'ibrahim musa', 'december 22', 'december 24'],
  },
  {
    id: 'ng-15',
    category: 'lookup',
    referenceText: 'I booked under Funke Akindele, can you confirm my check in time?',
    criticalEntities: ['funke akindele', 'check in'],
  },
  {
    id: 'ng-16',
    category: 'escalation',
    referenceText: 'Abeg transfer me to the front desk manager, I want to pay by bank transfer.',
    criticalEntities: ['front desk', 'bank transfer'],
  },
  {
    id: 'ng-17',
    category: 'availability',
    referenceText: 'Any studio apartment free in Banana Island for five nights?',
    criticalEntities: ['studio', 'banana island', 'five nights'],
  },
  {
    id: 'ng-18',
    category: 'booking',
    referenceText: 'Please add airport pickup from Murtala Muhammed Airport for Emeka Obi.',
    criticalEntities: ['airport pickup', 'murtala muhammed', 'emeka obi'],
  },
  {
    id: 'ng-19',
    category: 'rates',
    referenceText: 'How much is the bed and breakfast plan compared to room only?',
    criticalEntities: ['bed and breakfast', 'room only'],
  },
  {
    id: 'ng-20',
    category: 'lookup',
    referenceText: 'Can you verify booking code MOCK 1004 for Zainab Bello?',
    criticalEntities: ['1004', 'zainab bello'],
  },
  {
    id: 'ng-21',
    category: 'availability',
    referenceText: 'We need three rooms in Surulere Lagos for a conference on April 2.',
    criticalEntities: ['three rooms', 'surulere', 'lagos', 'april 2'],
  },
  {
    id: 'ng-22',
    category: 'booking',
    referenceText: 'Reach me on plus 234 909 555 0144 if the room becomes available.',
    criticalEntities: ['2349095550144'],
  },
  {
    id: 'ng-23',
    category: 'escalation',
    referenceText: 'I want to pay with my debit card right now, can I read the numbers to you?',
    criticalEntities: ['debit card'],
  },
  {
    id: 'ng-24',
    category: 'rates',
    referenceText: 'Does the 85000 Naira standard room include WiFi and swimming pool access?',
    criticalEntities: ['85000', 'naira', 'standard'],
  },
  {
    id: 'ng-25',
    category: 'availability',
    referenceText: 'Is there any ocean view suite open in Victoria Island this Sunday?',
    criticalEntities: ['ocean view', 'victoria island', 'sunday'],
  },
  {
    id: 'ng-26',
    category: 'booking',
    referenceText: 'No, please do not confirm yet, change the checkout date to December 26.',
    criticalEntities: ['do not confirm', 'december 26'],
  },
  {
    id: 'ng-27',
    category: 'lookup',
    referenceText: 'Check the reservation under Chioma Nwosu checking in tomorrow.',
    criticalEntities: ['chioma nwosu', 'tomorrow'],
  },
  {
    id: 'ng-28',
    category: 'availability',
    referenceText: 'Can four guests stay in the family suite at your Asokoro hotel?',
    criticalEntities: ['four guests', 'family suite', 'asokoro'],
  },
  {
    id: 'ng-29',
    category: 'rates',
    referenceText: 'What is the cancellation policy for the flexible rate plan?',
    criticalEntities: ['cancellation policy', 'flexible'],
  },
  {
    id: 'ng-30',
    category: 'escalation',
    referenceText: 'Please connect me to reception in Kano, I need a group invoice for ten rooms.',
    criticalEntities: ['reception', 'kano', 'ten rooms'],
  },
];

function normalizeForWer(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function normalizeForEntityMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function digitsOnly(text: string): string {
  return text.replace(/\D/g, '');
}

/**
 * Standard Levenshtein Word Error Rate: (S + D + I) / N
 */
export function computeWordErrorRate(reference: string, hypothesis: string): number {
  const refWords = normalizeForWer(reference);
  const hypWords = normalizeForWer(hypothesis);
  if (refWords.length === 0) {
    return hypWords.length === 0 ? 0 : 1;
  }

  const rows = refWords.length + 1;
  const cols = hypWords.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(0));

  for (let i = 0; i < rows; i += 1) dp[i]![0] = i;
  for (let j = 0; j < cols; j += 1) dp[0]![j] = j;

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = refWords[i - 1] === hypWords[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
    }
  }

  return Number((dp[refWords.length]![hypWords.length]! / refWords.length).toFixed(4));
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export function evaluateNigerianEnglishBenchmark(
  samples: BenchmarkEvaluationSample[],
  corpus: NigerianEnglishBenchmarkPrompt[] = NIGERIAN_ENGLISH_HOTEL_CORPUS,
): NigerianEnglishBenchmarkReport {
  const promptById = new Map(corpus.map((p) => [p.id, p]));
  const results: BenchmarkPromptResult[] = [];
  const latencies: number[] = [];

  let totalEntities = 0;
  let totalMatchedEntities = 0;

  for (const sample of samples) {
    const prompt = promptById.get(sample.promptId);
    if (!prompt) continue;

    if (typeof sample.sttLatencyMs === 'number') {
      latencies.push(sample.sttLatencyMs);
    }

    const wer = computeWordErrorRate(prompt.referenceText, sample.hypothesisText);
    const normHyp = normalizeForEntityMatch(sample.hypothesisText);
    const hypDigits = digitsOnly(sample.hypothesisText);

    const matchedEntities: string[] = [];
    const missedEntities: string[] = [];

    for (const entity of prompt.criticalEntities) {
      const entityDigits = digitsOnly(entity);
      const isPureDigits = entityDigits.length >= 4 && entityDigits === entity.replace(/\s+/g, '');
      const matched = isPureDigits
        ? hypDigits.includes(entityDigits)
        : normHyp.includes(normalizeForEntityMatch(entity));

      if (matched) {
        matchedEntities.push(entity);
      } else {
        missedEntities.push(entity);
      }
    }

    totalEntities += prompt.criticalEntities.length;
    totalMatchedEntities += matchedEntities.length;

    results.push({
      promptId: prompt.id,
      wer,
      matchedEntities,
      missedEntities,
      entityAccuracy:
        prompt.criticalEntities.length > 0
          ? Number((matchedEntities.length / prompt.criticalEntities.length).toFixed(4))
          : 1,
    });
  }

  const averageWer =
    results.length > 0
      ? Number((results.reduce((s, r) => s + r.wer, 0) / results.length).toFixed(4))
      : 1;
  const criticalEntityAccuracy =
    totalEntities > 0 ? Number((totalMatchedEntities / totalEntities).toFixed(4)) : 0;

  let gateDecision: NigerianEnglishBenchmarkReport['gateDecision'];
  let rationale: string;

  if (criticalEntityAccuracy >= 0.85 && averageWer <= 0.15) {
    gateDecision = 'GO';
    rationale =
      'Critical Entity Accuracy >= 85% and average WER <= 15% on Nigerian English corpus. Safe for Phase 5 PSTN pilot with standard readback confirmations.';
  } else if (criticalEntityAccuracy >= 0.75 && averageWer <= 0.25) {
    gateDecision = 'GO_WITH_MITIGATIONS';
    rationale =
      'Moderate Nigerian English accuracy (75-85% entities). Proceed with Murf Finch + mandatory spoken readbacks for dates, names, and phone numbers, and re-test over 8 kHz PSTN in Phase 5.';
  } else {
    gateDecision = 'ESCALATE_FALLBACK_STT';
    rationale =
      'Critical Entity Accuracy fell below 75% (or WER > 25%) on Nigerian English corpus. Trigger ADR-002 decision: keep Murf Falcon TTS and enable a tenant-configurable fallback STT provider behind SpeechProviderFactory.';
  }

  return {
    totalPrompts: results.length,
    averageWer,
    criticalEntityAccuracy,
    p50SttLatencyMs: percentile(latencies, 50),
    p95SttLatencyMs: percentile(latencies, 95),
    gateDecision,
    rationale,
    results,
  };
}
