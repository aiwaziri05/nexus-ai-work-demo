import { createHmac } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SipTransferModeValue } from '@nexus/contracts';

export interface SipTransferRequest {
  roomName: string;
  participantIdentity: string;
  targetPhone: string;
  mode: SipTransferModeValue;
  outboundTrunkId?: string;
  simulateFailure?: boolean;
}

export interface SipTransferResult {
  success: boolean;
  mode: SipTransferModeValue;
  provider: 'livekit-sip' | 'local-sip-sim';
  transferId?: string;
  errorMessage?: string;
}

export const SIP_TRANSFER_PROVIDER = Symbol('SIP_TRANSFER_PROVIDER');

export interface SipTransferProvider {
  executeTransfer(req: SipTransferRequest): Promise<SipTransferResult>;
}

function base64Url(input: string | Record<string, unknown>): string {
  const str = typeof input === 'string' ? input : JSON.stringify(input);
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function mintLiveKitSipAdminJwt(apiKey: string, apiSecret: string, roomName: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = base64Url({
    iss: apiKey,
    sub: 'nexus-core-api-sip',
    nbf: now,
    exp: now + 120,
    sip: { admin: true, call: true },
    video: { roomAdmin: true, room: roomName },
  });
  const sig = createHmac('sha256', apiSecret)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.${sig}`;
}

/**
 * LiveKit SIP Gateway adapter supporting both:
 * 1. Native `SIP_REFER` (`livekit.SIP/TransferSIPParticipant`) for carriers that support SIP REFER.
 * 2. `WARM_BRIDGE` (`livekit.SIP/CreateSIPParticipant`) dialing out via an outbound SIP trunk
 *    for regional carriers (e.g. Nigerian PSTN trunks) where SIP REFER is disabled.
 *
 * When LiveKit credentials are not configured (unit/E2E tests), operates in deterministic
 * local simulation mode so both success and carrier-failure fallback paths are verifiable.
 */
@Injectable()
export class LiveKitSipTransferAdapter implements SipTransferProvider {
  private readonly logger = new Logger(LiveKitSipTransferAdapter.name);
  private readonly livekitHttpUrl: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly defaultOutboundTrunkId: string;

  constructor(config: ConfigService) {
    const rawWsUrl = (config.get<string>('LIVEKIT_URL') ?? '').trim();
    this.livekitHttpUrl = rawWsUrl
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/+$/, '');
    this.apiKey = (config.get<string>('LIVEKIT_API_KEY') ?? '').trim();
    this.apiSecret = (config.get<string>('LIVEKIT_API_SECRET') ?? '').trim();
    this.defaultOutboundTrunkId = (config.get<string>('SIP_OUTBOUND_TRUNK_ID') ?? '').trim();
  }

  public async executeTransfer(req: SipTransferRequest): Promise<SipTransferResult> {
    if (req.simulateFailure) {
      return {
        success: false,
        mode: req.mode,
        provider: 'local-sip-sim',
        errorMessage: 'Simulated SIP carrier transfer rejection (486 Busy Here / REFER unsupported)',
      };
    }

    const hasLiveKit = Boolean(this.livekitHttpUrl && this.apiKey && this.apiSecret);
    if (!hasLiveKit || process.env.NODE_ENV === 'test') {
      return {
        success: true,
        mode: req.mode,
        provider: 'local-sip-sim',
        transferId: `sim-xfer-${Date.now()}`,
      };
    }

    const jwt = mintLiveKitSipAdminJwt(this.apiKey, this.apiSecret, req.roomName);

    try {
      if (req.mode === 'SIP_REFER') {
        const res = await fetch(
          `${this.livekitHttpUrl}/twirp/livekit.SIP/TransferSIPParticipant`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${jwt}`,
            },
            body: JSON.stringify({
              room_name: req.roomName,
              participant_identity: req.participantIdentity,
              transfer_to: `tel:${req.targetPhone}`,
              play_dialtone: true,
            }),
            signal: AbortSignal.timeout(8_000),
          },
        );

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            success: false,
            mode: req.mode,
            provider: 'livekit-sip',
            errorMessage: `LiveKit SIP REFER failed (${res.status}): ${text.slice(0, 180)}`,
          };
        }

        return {
          success: true,
          mode: req.mode,
          provider: 'livekit-sip',
          transferId: `lk-refer-${Date.now()}`,
        };
      }

      // WARM_BRIDGE dial-out via LiveKit outbound SIP trunk
      const trunkId = req.outboundTrunkId || this.defaultOutboundTrunkId;
      if (!trunkId) {
        return {
          success: false,
          mode: req.mode,
          provider: 'livekit-sip',
          errorMessage: 'SIP_OUTBOUND_TRUNK_ID is required for WARM_BRIDGE transfer',
        };
      }

      const res = await fetch(`${this.livekitHttpUrl}/twirp/livekit.SIP/CreateSIPParticipant`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({
          sip_trunk_id: trunkId,
          sip_call_to: req.targetPhone,
          room_name: req.roomName,
          participant_identity: `human-agent-${Date.now()}`,
          participant_name: 'Hotel Front Desk',
          play_ringtone: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          success: false,
          mode: req.mode,
          provider: 'livekit-sip',
          errorMessage: `LiveKit WARM_BRIDGE dial-out failed (${res.status}): ${text.slice(0, 180)}`,
        };
      }

      const data = (await res.json().catch(() => ({}))) as { sip_call_id?: string };
      return {
        success: true,
        mode: req.mode,
        provider: 'livekit-sip',
        transferId: data.sip_call_id ?? `lk-bridge-${Date.now()}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`LiveKit SIP transfer error (${req.mode}): ${msg}`);
      return {
        success: false,
        mode: req.mode,
        provider: 'livekit-sip',
        errorMessage: msg,
      };
    }
  }
}
