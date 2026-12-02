# LiveKit SIP Telephony Setup & Nigerian PSTN Operations Guide (Phase 5)

This guide covers provisioning **LiveKit Inbound & Outbound SIP Trunks**, mapping dialed phone numbers (DIDs) to tenant AI agents, configuring **SIP TLS + SRTP**, and validating human handoff across Telnyx, Twilio, and regional Nigerian (`+234`) SIP carriers.

---

## 1. Architecture Flow

```text
PSTN Caller (+234...)
   │  SIP TLS + SRTP (G.711 µ-law / A-law 8 kHz or Opus)
   ▼
Carrier SIP Trunk (Telnyx / Twilio / Regional +234 Carrier)
   ▼
LiveKit Cloud SIP Gateway (Inbound Trunk + Dispatch Rule)
   │  Creates isolated room `sip-call-<id>` + dispatches `@nexus/voice-worker`
   ▼
@nexus/voice-worker (Node.js / TypeScript)
   ├── 1. POST /v1/telephony/dispatch/resolve (maps dialed `toNumber` -> tenantId + agentConfigId)
   ├── 2. POST /v1/tenants/:tenantId/sessions + POST /v1/tenants/:tenantId/calls (RINGING)
   ├── 3. Speaks mandatory consent disclosure & greeting -> POST .../answer (ACTIVE)
   ├── 4. Murf Finch STT -> Core API (Gemini + Mews PMS) -> Murf Falcon TTS (Judith)
   ├── 5. On human handoff -> POST .../transfer (SIP_REFER or WARM_BRIDGE -> CallbackTicket fallback)
   └── 6. On hangup/drop -> POST .../complete (idempotent cleanup + encrypted transcript + usage_records)
```

---

## 2. Provisioning LiveKit SIP Trunks (CLI / IaC)

Install the [LiveKit CLI (`lk`)](https://docs.livekit.io/home/cli/cli-setup/) and authenticate against your LiveKit Cloud project:

```bash
# 1. Create Inbound SIP Trunk (edit numbers & carrier IP allowlist first)
lk sip inbound create docker/livekit-sip/inbound-trunk.example.json

# 2. Create Outbound SIP Trunk (required for WARM_BRIDGE transfer when carrier lacks SIP REFER)
lk sip outbound create docker/livekit-sip/outbound-trunk.example.json

# 3. Create Dispatch Rule (insert the inbound trunk ID returned by step 1)
lk sip dispatch create docker/livekit-sip/dispatch-rule.example.json
```

Save the outbound trunk ID into your deployment environment:
```env
SIP_OUTBOUND_TRUNK_ID=ST_xxxxxxxxxxxx
```

---

## 3. Mapping a Tenant DID in Core API

Register the dialed DID in `apps/api` so every inbound call routes deterministically to the right hotel and escalation number:

```bash
curl -X POST http://127.0.0.1:3000/v1/tenants/<TENANT_ID>/sip-routes \
  -H "Content-Type: application/json" \
  -H "x-api-key: $ADMIN_API_KEY" \
  -d '{
    "didNumber": "+2342018881234",
    "sipTrunkId": "ST_xxxxxxxxxxxx",
    "transferMode": "SIP_REFER",
    "escalationPhone": "+2348001234567",
    "recordingConsentRequired": true
  }'
```

---

## 4. Human Transfer Modes (`SIP_REFER` vs `WARM_BRIDGE`)

| Mode | LiveKit SIP RPC | When to Use |
| :--- | :--- | :--- |
| **`SIP_REFER`** | `livekit.SIP/TransferSIPParticipant` | Default for Telnyx / Twilio trunks that support native SIP REFER; releases media cleanly once transferred. |
| **`WARM_BRIDGE`** | `livekit.SIP/CreateSIPParticipant` | Required for regional carriers where SIP REFER is disabled; dials the hotel front desk via `SIP_OUTBOUND_TRUNK_ID` and bridges into the room. |
| **`CallbackTicket` Fallback** | Automatic DB record (`callback_tickets`) | Triggered automatically if the transfer returns SIP `486 Busy` / `503` / timeout or no escalation number is configured — zero lost guests. |

---

## 5. Nigerian `+234` Carrier & Narrowband 8 kHz Checklist

1. **NCC KYC Lead Time:** Provisioning local Nigerian `+234` DIDs requires corporate CAC/address KYC verification with the carrier; initiate paperwork before pilot launch.
2. **SIP Security:** Always require **SIP TLS (port 5061)** + **SRTP (`SIP_MEDIA_ENCRYPT_REQUIRE`)** and restrict `allowed_addresses` to your carrier's published signaling CIDR blocks (never leave `0.0.0.0/0` in production).
3. **8 kHz PSTN Audio:** Mobile PSTN calls arrive as G.711 µ-law/A-law 8 kHz; LiveKit transcodes cleanly to PCM for `MurfFinchSTT`, and `krisp_enabled: true` suppresses roadside/hotel lobby background noise.
4. **Re-run WER Gate Over Real PSTN:** Before enabling write capabilities (`createReservation`), run at least 20 real mobile-network calls across 2 Nigerian carriers (e.g., MTN + Airtel) and verify >= 90% clean completion and `usage_records` reconciliation within `±2%`.
