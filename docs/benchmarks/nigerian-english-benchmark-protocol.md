# Phase 4 — Nigerian English (en-NG) Speech & Latency Benchmark Protocol

> **Why This Benchmark Is Mandatory:** Murf Finch 1.0 (`finch_global_1.0`, hosted in `us-east`) and Murf Falcon 2.1 do not currently list a native `en-NG` locale in Murf's official catalog. Per ADR-002 and Risk `R-01` / `R-02`, we must empirically measure Word Error Rate (WER), Critical Entity Accuracy, Falcon pronunciation intelligibility, and West Africa round-trip latency before committing to Phase 5 PSTN pilot SLAs.

---

## 1. Benchmark Corpus (`NIGERIAN_ENGLISH_HOTEL_CORPUS`)

Defined in `packages/voice-murf/src/nigerian-english-benchmark.ts`: **30 realistic Nigerian hotel caller utterances** spanning:
- **Availability (8 prompts):** Lekki, Ikoyi, Ikeja, Victoria Island, Maitama Abuja, Banana Island, Surulere Lagos, Asokoro.
- **Rates (6 prompts):** Naira amounts (`85000`, `125000`), VAT/breakfast inclusion, Bed & Breakfast vs. room-only, corporate/cancellation policies.
- **Bookings (9 prompts):** Nigerian surnames/names (*Chidi Okafor, Aisha Abdullahi, Tunde Bakare, Ngozi Eze, Olumide Adeyemi, Ibrahim Musa, Emeka Obi*), Nigerian phone digits (`0803`, `0812`, `+234 909`), affirmative & negative booking confirmations.
- **Lookups (4 prompts):** Port Harcourt, numeric & alphanumeric booking codes, *Funke Akindele*, *Zainab Bello*, *Chioma Nwosu*.
- **Escalation (3 prompts):** Bank transfer requests (*"Abeg transfer me to the front desk manager"*), debit card safety handoff, Kano group invoice.

---

## 2. Quantitative Acceptance Gates (`evaluateNigerianEnglishBenchmark`)

| Gate Verdict | Criteria | Engineering Action |
| :--- | :--- | :--- |
| **`GO`** | Critical Entity Accuracy `≥ 85%` **AND** average WER `≤ 15%` **AND** non-tool p50 turn latency `≤ 1,200 ms` | Proceed directly to Phase 5 PSTN pilot using Murf Finch + Murf Falcon with standard readback confirmations. |
| **`GO_WITH_MITIGATIONS`** | Critical Entity Accuracy `75%–84.9%` **AND** average WER `≤ 25%` | Keep Murf Finch + Falcon, enforce mandatory readbacks of names/dates/phone numbers, test over 8 kHz PSTN in Phase 5, and inquire with Murf about EU/closer Finch PoP. |
| **`ESCALATE_FALLBACK_STT`** | Critical Entity Accuracy `< 75%` **OR** average WER `> 25%` | Trigger ADR-002 escalation: retain **Murf Falcon TTS** and enable a tenant-configurable secondary STT adapter behind `SpeechProviderFactory` without altering `apps/voice-worker` or `apps/api`. |

---

## 3. Running Live Murf Verification Once `MURF_API_KEY` Is Added

1. Add `MURF_API_KEY` (and LiveKit credentials `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) into the root `.env`.
2. Verify live Murf Falcon streaming TTS & TTFB:
   ```powershell
   pnpm test:sandbox:murf
   ```
3. Stream recorded 16 kHz mono WAV recordings of the 30 Nigerian English prompts through `MurfFinchSTT` and pass the hypotheses into `evaluateNigerianEnglishBenchmark()` to record your empirical Phase 4 sign-off report.
