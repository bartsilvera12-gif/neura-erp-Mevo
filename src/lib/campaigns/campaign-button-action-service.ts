import "server-only";
import type { SupabaseAdmin } from "@/lib/chat/types";
import { createFlowEngine } from "@/lib/chat/flow-engine-service";
import {
  insertActiveFlowSessionRow,
  markConversationActiveSessionsEnded,
} from "@/lib/chat/flow-session-service";
import { normalizeWaPhone } from "@/lib/chat/wa-phone";
import { resolveLatestCampaignRecipientForInbound } from "@/lib/campaigns/campaign-recipient-resolve";
import {
  FLOW_POINTER_RESET_EVENT,
  getFirstActiveNodeCodeForFlow,
  isFlowKnownAndActiveInCatalog,
  isNodeActiveInFlow,
  listActiveWhatsappFlowsForEmpresa,
} from "@/lib/chat/resolve-whatsapp-active-flow";
import {
  resolveOutboundTextContextFromConversationId,
  sendOutboundTextMessage,
} from "@/lib/chat/outbound-send-dispatch";
import { persistOutgoingChatMessage } from "@/lib/chat/outgoing-message-persist";
import type { AppSupabaseClient } from "@/lib/supabase/schema";

const LOG_RX = "[campaign-button-action][received]";
const LOG_MT = "[campaign-button-action][matched]";
const LOG_EX = "[campaign-button-action][executed]";
const LOG_NA = "[campaign-button-action][no-action]";
const LOG_ER = "[campaign-button-action][error]";
const LOG_ID = "[campaign-button-action][idempotent-skip]";

const DEBOUNCE_MS = 45_000;

export type CampaignButtonActionRow = {
  id: string;
  empresa_id: string;
  campaign_id: string;
  button_id: string;
  button_label: string | null;
  /** silencio: el toque se registra y el bot NO contesta (encuestas). El próximo mensaje del cliente sigue normal. */
  action_type: "none" | "start_flow" | "send_text" | "silencio";
  flow_code: string | null;
  start_node_code: string | null;
  text_body: string | null;
  metadata: Record<string, unknown>;
};

export function inboundButtonReplyIdFromRaw(raw: Record<string, unknown>): string | null {
  const intr = raw.interactive as
    | { button_reply?: { id?: string }; list_reply?: { id?: string } }
    | undefined;
  if (intr && typeof intr === "object") {
    const id = intr.button_reply?.id?.trim();
    if (id) return id;
    const listId = intr.list_reply?.id?.trim();
    if (listId) return listId;
  }
  /** Meta WhatsApp Cloud: muchos clics de plantilla llegan como `type: "button"` + `button.payload`. */
  const msgType = String(raw.type ?? "").trim().toLowerCase();
  if (msgType === "button") {
    const btn = raw.button as { payload?: string; text?: string } | undefined;
    const id = btn?.payload?.trim() || btn?.text?.trim();
    if (id) return id;
  }
  return null;
}

function inboundButtonReplyTitle(raw: Record<string, unknown>): string | null {
  const intr = raw.interactive as
    | { button_reply?: { title?: string }; list_reply?: { title?: string } }
    | undefined;
  const fromInteractive =
    intr?.button_reply?.title?.trim() || intr?.list_reply?.title?.trim();
  if (fromInteractive) return fromInteractive;
  const msgType = String(raw.type ?? "").trim().toLowerCase();
  if (msgType === "button") {
    const btn = raw.button as { text?: string; payload?: string } | undefined;
    const t = btn?.text?.trim() || btn?.payload?.trim();
    return t || null;
  }
  return null;
}

function inboundPlainTextBody(raw: Record<string, unknown>): string | null {
  const t = String(raw.type ?? "").toLowerCase();
  if (t !== "text") return null;
  const body = (raw as { text?: { body?: string } }).text?.body?.trim();
  return body || null;
}

function normalizeButtonToken(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

function actionMatchesInbound(
  action: CampaignButtonActionRow,
  buttonId: string,
  buttonTitle: string | null
): boolean {
  if (action.action_type === "none") return false;
  const nid = normalizeButtonToken(buttonId);
  if (normalizeButtonToken(action.button_id) === nid) return true;
  if (buttonTitle) {
    const nt = normalizeButtonToken(buttonTitle);
    if (normalizeButtonToken(action.button_id) === nt) return true;
    if (action.button_label && normalizeButtonToken(action.button_label) === nt) return true;
  }
  return false;
}

function actionMatchesPlainText(action: CampaignButtonActionRow, text: string): boolean {
  if (action.action_type === "none") return false;
  const nt = normalizeButtonToken(text);
  if (action.button_label && normalizeButtonToken(action.button_label) === nt) return true;
  if (normalizeButtonToken(action.button_id) === nt) return true;
  return false;
}

function idempotencyKeyForInbound(
  buttonId: string | null,
  plainText: string | null,
  buttonTitle: string | null
): string {
  if (buttonId) return buttonId;
  if (plainText) return `text:${normalizeButtonToken(plainText)}`;
  if (buttonTitle) return `title:${normalizeButtonToken(buttonTitle)}`;
  return "";
}

async function loadActionsForCampaign(
  supabase: SupabaseAdmin,
  empresaId: string,
  campaignId: string
): Promise<CampaignButtonActionRow[]> {
  const { data, error } = await supabase
    .from("chat_campaign_button_actions")
    .select("*")
    .eq("empresa_id", empresaId)
    .eq("campaign_id", campaignId);
  if (error) return [];
  return (data ?? []) as CampaignButtonActionRow[];
}

/**
 * `send_text` es una respuesta suelta, no un recorrido del bot: tras enviarla la conversación
 * pasa a atención humana para que quede como pendiente en el inbox y el motor de flujos no
 * siga respondiendo encima del asesor.
 */
async function handOffConversationToInbox(params: {
  supabase: SupabaseAdmin;
  conversationId: string;
  empresaId: string;
}): Promise<void> {
  const { error } = await params.supabase
    .from("chat_conversations")
    .update({
      flow_status: "human",
      human_taken_over: true,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.conversationId)
    .eq("empresa_id", params.empresaId);
  if (error) {
    console.warn(LOG_ER, "handoff_to_inbox_failed", {
      empresa_id: params.empresaId,
      conversation_id: params.conversationId,
      error: error.message,
    });
  }
}

function pickMatchingAction(
  actions: CampaignButtonActionRow[],
  buttonId: string | null,
  buttonTitle: string | null,
  plainText: string | null
): CampaignButtonActionRow | null {
  if (buttonId) {
    const a = actions.find((x) => actionMatchesInbound(x, buttonId, buttonTitle));
    if (a) return a;
  } else if (buttonTitle) {
    const nt = normalizeButtonToken(buttonTitle);
    const a = actions.find(
      (x) =>
        x.action_type !== "none" &&
        ((x.button_label && normalizeButtonToken(x.button_label) === nt) ||
          normalizeButtonToken(x.button_id) === nt)
    );
    if (a) return a;
  }
  if (plainText) {
    const a = actions.find((x) => actionMatchesPlainText(x, plainText));
    if (a) return a;
  }
  return null;
}

async function shouldSkipIdempotent(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  campaignId: string;
  conversationId: string;
  buttonId: string;
  waMessageId: string | null | undefined;
  actionType: string;
}): Promise<boolean> {
  if (params.waMessageId) {
    const { data: evDup } = await params.supabase
      .from("chat_campaign_events")
      .select("event_payload_json")
      .eq("empresa_id", params.empresaId)
      .eq("campaign_id", params.campaignId)
      .eq("event_type", "campaign_button_action_executed")
      .order("created_at", { ascending: false })
      .limit(40);
    const dupHit = (evDup ?? []).some(
      (row) =>
        String((row.event_payload_json as Record<string, unknown> | undefined)?.wa_message_id ?? "") ===
        params.waMessageId
    );
    if (dupHit) return true;
  }

  const since = new Date(Date.now() - DEBOUNCE_MS).toISOString();
  const { data: recent } = await params.supabase
    .from("chat_campaign_events")
    .select("id, created_at, event_payload_json")
    .eq("empresa_id", params.empresaId)
    .eq("campaign_id", params.campaignId)
    .eq("event_type", "campaign_button_action_executed")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(20);

  for (const ev of recent ?? []) {
    const p = ev.event_payload_json as Record<string, unknown> | null;
    if (!p || typeof p !== "object") continue;
    if (String(p.conversation_id ?? "") !== params.conversationId) continue;
    if (String(p.button_id ?? "") !== params.buttonId) continue;
    if (String(p.action_type ?? "") !== params.actionType) continue;
    return true;
  }

  return false;
}

async function recordExecuted(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  campaignId: string;
  recipientId: string;
  contactId: string;
  conversationId: string;
  buttonId: string;
  actionType: string;
  flowCode: string | null;
  startNodeCode: string | null;
  waMessageId: string | null;
  detail?: Record<string, unknown>;
}) {
  await params.supabase.from("chat_campaign_events").insert({
    empresa_id: params.empresaId,
    campaign_id: params.campaignId,
    recipient_id: params.recipientId,
    event_type: "campaign_button_action_executed",
    event_payload_json: {
      contact_id: params.contactId,
      conversation_id: params.conversationId,
      button_id: params.buttonId,
      action_type: params.actionType,
      flow_code: params.flowCode,
      start_node_code: params.startNodeCode,
      wa_message_id: params.waMessageId ?? null,
      ...(params.detail ?? {}),
    },
  });
}

async function recordNoAction(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  campaignId: string;
  recipientId: string;
  reason: string;
  receivedButtonId: string | null;
  receivedButtonTitle: string | null;
  plainText: string | null;
  configuredButtonIds: string[];
}) {
  await params.supabase.from("chat_campaign_events").insert({
    empresa_id: params.empresaId,
    campaign_id: params.campaignId,
    recipient_id: params.recipientId,
    event_type: "campaign_button_action_no_action",
    event_payload_json: {
      reason: params.reason,
      received_button_id: params.receivedButtonId,
      received_button_title: params.receivedButtonTitle,
      plain_text_preview: params.plainText ? params.plainText.slice(0, 120) : null,
      configured_button_ids: params.configuredButtonIds.slice(0, 50),
    },
  });
}

async function recordActionError(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  campaignId: string;
  recipientId: string;
  reason: string;
  detail?: Record<string, unknown>;
}) {
  await params.supabase.from("chat_campaign_events").insert({
    empresa_id: params.empresaId,
    campaign_id: params.campaignId,
    recipient_id: params.recipientId,
    event_type: "campaign_button_action_error",
    event_payload_json: {
      reason: params.reason,
      ...(params.detail ?? {}),
    },
  });
}

/**
 * Ejecuta la acción configurada para la campaña/recipient ya resueltos por `markCampaignReplyFromInbound`
 * (misma fila que RESPONDIERON). No re-busca recipient por teléfono.
 */
export async function executeCampaignButtonActionForMatchedRecipient(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  channelId: string;
  conversationId: string;
  contactId: string;
  campaignId: string;
  recipientId: string;
  inboundAtIso: string;
  waMessageId?: string | null;
  rawPayload: Record<string, unknown>;
}): Promise<{ handled: boolean; silenced?: boolean }> {
  const buttonId = inboundButtonReplyIdFromRaw(params.rawPayload);
  const buttonTitle = inboundButtonReplyTitle(params.rawPayload);
  const plainText = inboundPlainTextBody(params.rawPayload);
  const idempotencyKey = idempotencyKeyForInbound(buttonId, plainText, buttonTitle);

  if (!idempotencyKey) {
    const intr = params.rawPayload.interactive as { button_reply?: unknown } | undefined;
    if (intr?.button_reply) {
      console.info(LOG_NA, {
        reason: "missing_button_reply_id_and_title",
        empresa_id: params.empresaId,
        campaign_id: params.campaignId,
      });
    }
    return { handled: false };
  }

  console.info(LOG_RX, {
    empresa_id: params.empresaId,
    campaign_id: params.campaignId,
    recipient_id: params.recipientId,
    conversation_id: params.conversationId,
    contact_id: params.contactId,
    received_button_id: buttonId,
    received_button_title: buttonTitle,
    plain_text_used: plainText ? plainText.slice(0, 80) : null,
    wa_message_id: params.waMessageId ?? null,
  });

  const actions = await loadActionsForCampaign(
    params.supabase,
    params.empresaId,
    params.campaignId
  );
  const configuredIds = actions.map((a) => a.button_id);

  const action = pickMatchingAction(actions, buttonId, buttonTitle, plainText);

  if (!action || action.action_type === "none") {
    console.info(LOG_NA, {
      empresa_id: params.empresaId,
      campaign_id: params.campaignId,
      recipient_id: params.recipientId,
      received_button_id: buttonId,
      received_button_title: buttonTitle,
      plain_text: plainText ? plainText.slice(0, 80) : null,
      configured_button_ids: configuredIds,
      reason: !action ? "no_matching_action" : "action_none",
    });
    await recordNoAction({
      supabase: params.supabase,
      empresaId: params.empresaId,
      campaignId: params.campaignId,
      recipientId: params.recipientId,
      reason: !action ? "no_matching_action" : "action_none",
      receivedButtonId: buttonId,
      receivedButtonTitle: buttonTitle,
      plainText,
      configuredButtonIds: configuredIds,
    });
    return { handled: false };
  }

  const logicalButtonId = action.button_id;

  console.info(LOG_MT, {
    empresa_id: params.empresaId,
    campaign_id: params.campaignId,
    recipient_id: params.recipientId,
    contact_id: params.contactId,
    button_id: logicalButtonId,
    action_type: action.action_type,
    flow_code: action.flow_code ?? null,
    start_node_code: action.start_node_code ?? null,
  });

  const skip = await shouldSkipIdempotent({
    supabase: params.supabase,
    empresaId: params.empresaId,
    campaignId: params.campaignId,
    conversationId: params.conversationId,
    buttonId: logicalButtonId,
    waMessageId: params.waMessageId,
    actionType: action.action_type,
  });

  if (skip) {
    console.info(LOG_ID, {
      empresa_id: params.empresaId,
      campaign_id: params.campaignId,
      recipient_id: params.recipientId,
      button_id: logicalButtonId,
      action_type: action.action_type,
    });
    return {
      handled:
        action.action_type === "start_flow" ||
        action.action_type === "send_text" ||
        action.action_type === "silencio",
      silenced: action.action_type === "silencio",
    };
  }

  if (action.action_type === "silencio") {
    // Encuestas: a lo sumo un texto corto (p. ej. "¡Gracias!"); ni flujo, ni bienvenida, ni pase al
    // inbox. A diferencia de send_text, la conversación queda en el bot: si el cliente vuelve a
    // escribir, sigue el flujo normal.
    const gracias = String(action.text_body ?? "").trim();
    let outboundOk: boolean | null = null;
    if (gracias) {
      const ctx = await resolveOutboundTextContextFromConversationId(
        params.supabase,
        params.conversationId,
        params.empresaId
      );
      const send = await sendOutboundTextMessage(ctx, gracias.slice(0, 4096));
      outboundOk = send.ok;
      if (send.ok) {
        await persistOutgoingChatMessage(params.supabase as unknown as AppSupabaseClient, {
          conversation: { id: params.conversationId, empresa_id: params.empresaId },
          content: gracias.slice(0, 4096),
          messageType: "text",
          waMessageId: send.waMessageId ?? null,
          raw: {
            source: "campaign_button_action",
            campaign_id: params.campaignId,
            button_id: logicalButtonId,
          },
          senderType: "system",
          automationSource: "campaign_button_action",
        });
      } else {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          campaign_id: params.campaignId,
          error: send.error ?? "send_failed",
        });
      }
    }
    await params.supabase.from("chat_campaign_events").insert({
      empresa_id: params.empresaId,
      campaign_id: params.campaignId,
      recipient_id: params.recipientId,
      event_type: "campaign_button_action_executed",
      event_payload_json: {
        action_type: "silencio",
        outbound_ok: outboundOk,
        button_id: logicalButtonId,
        button_title: buttonTitle,
        conversation_id: params.conversationId,
        wa_message_id: params.waMessageId ?? null,
        idempotency_key: idempotencyKey,
      },
    });
    return { handled: true, silenced: true };
  }

  try {
    if (action.action_type === "send_text") {
      const body = String(action.text_body ?? "").trim();
      const ctx = await resolveOutboundTextContextFromConversationId(
        params.supabase,
        params.conversationId,
        params.empresaId
      );
      const send = await sendOutboundTextMessage(ctx, body.slice(0, 4096));
      if (!send.ok) {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          campaign_id: params.campaignId,
          error: send.error ?? "send_failed",
        });
        await recordActionError({
          supabase: params.supabase,
          empresaId: params.empresaId,
          campaignId: params.campaignId,
          recipientId: params.recipientId,
          reason: "send_text_failed",
          detail: { error: send.error ?? null },
        });
        return { handled: false };
      }
      await persistOutgoingChatMessage(params.supabase as unknown as AppSupabaseClient, {
        conversation: { id: params.conversationId, empresa_id: params.empresaId },
        content: body.slice(0, 4096),
        messageType: "text",
        waMessageId: send.waMessageId ?? null,
        raw: {
          source: "campaign_button_action",
          campaign_id: params.campaignId,
          button_id: logicalButtonId,
        },
        senderType: "system",
        automationSource: "campaign_button_action",
      });

      await handOffConversationToInbox({
        supabase: params.supabase,
        conversationId: params.conversationId,
        empresaId: params.empresaId,
      });

      await recordExecuted({
        supabase: params.supabase,
        empresaId: params.empresaId,
        campaignId: params.campaignId,
        recipientId: params.recipientId,
        contactId: params.contactId,
        conversationId: params.conversationId,
        buttonId: logicalButtonId,
        actionType: "send_text",
        flowCode: null,
        startNodeCode: null,
        waMessageId: params.waMessageId ?? null,
        detail: { outbound_ok: true, handed_off_to_inbox: true },
      });
      console.info(LOG_EX, {
        empresa_id: params.empresaId,
        campaign_id: params.campaignId,
        recipient_id: params.recipientId,
        contact_id: params.contactId,
        button_id: logicalButtonId,
        action_type: "send_text",
      });
      return { handled: true };
    }

    if (action.action_type === "start_flow") {
      const fc = String(action.flow_code ?? "").trim();
      if (!(await isFlowKnownAndActiveInCatalog(params.supabase, params.empresaId, fc))) {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          campaign_id: params.campaignId,
          flow_code: fc,
          reason: "flow_not_active",
        });
        await recordActionError({
          supabase: params.supabase,
          empresaId: params.empresaId,
          campaignId: params.campaignId,
          recipientId: params.recipientId,
          reason: "flow_not_active",
          detail: { flow_code: fc },
        });
        return { handled: false };
      }

      let nodeCode = String(action.start_node_code ?? "").trim();
      if (nodeCode) {
        const okNode = await isNodeActiveInFlow(params.supabase, params.empresaId, fc, nodeCode);
        if (!okNode) {
          console.warn(LOG_ER, {
            empresa_id: params.empresaId,
            flow_code: fc,
            start_node_code: nodeCode,
            reason: "node_not_active",
          });
          await recordActionError({
            supabase: params.supabase,
            empresaId: params.empresaId,
            campaignId: params.campaignId,
            recipientId: params.recipientId,
            reason: "node_not_active",
            detail: { flow_code: fc, start_node_code: nodeCode },
          });
          return { handled: false };
        }
      } else {
        nodeCode =
          (await getFirstActiveNodeCodeForFlow(params.supabase, params.empresaId, fc)) ?? "inicio";
      }

      await markConversationActiveSessionsEnded(
        params.supabase,
        params.empresaId,
        params.conversationId,
        "restarted",
        "campaign_button_action"
      );

      const newSid = await insertActiveFlowSessionRow(
        params.supabase,
        params.empresaId,
        params.conversationId,
        fc
      );

      if (!newSid) {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          campaign_id: params.campaignId,
          reason: "session_insert_failed",
        });
        await recordActionError({
          supabase: params.supabase,
          empresaId: params.empresaId,
          campaignId: params.campaignId,
          recipientId: params.recipientId,
          reason: "session_insert_failed",
        });
        return { handled: false };
      }

      const { error: upErr } = await params.supabase
        .from("chat_conversations")
        .update({
          flow_code: fc,
          flow_current_node: nodeCode,
          flow_status: "bot",
          human_taken_over: false,
          active_flow_session_id: newSid,
          updated_at: new Date().toISOString(),
        })
        .eq("id", params.conversationId)
        .eq("empresa_id", params.empresaId);

      if (upErr) {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          message: upErr.message,
          reason: "conversation_update_failed",
        });
        await recordActionError({
          supabase: params.supabase,
          empresaId: params.empresaId,
          campaignId: params.campaignId,
          recipientId: params.recipientId,
          reason: "conversation_update_failed",
          detail: { message: upErr.message },
        });
        return { handled: false };
      }

      await params.supabase.from("chat_flow_events").insert({
        empresa_id: params.empresaId,
        conversation_id: params.conversationId,
        flow_code: fc,
        node_code: nodeCode,
        flow_session_id: newSid,
        event_type: FLOW_POINTER_RESET_EVENT,
        payload: {
          trigger: "campaign_button_action",
          flow_session_id: newSid,
          campaign_id: params.campaignId,
          button_id: logicalButtonId,
        },
      });

      const engine = createFlowEngine({ supabase: params.supabase });
      const sent = await engine.sendCurrentFlowNode({ conversationId: params.conversationId });
      if (!sent.ok) {
        console.warn(LOG_ER, {
          empresa_id: params.empresaId,
          campaign_id: params.campaignId,
          error: sent.error ?? "sendCurrentFlowNode",
        });
        await recordActionError({
          supabase: params.supabase,
          empresaId: params.empresaId,
          campaignId: params.campaignId,
          recipientId: params.recipientId,
          reason: "sendCurrentFlowNode_failed",
          detail: { error: sent.error ?? null },
        });
      }

      await recordExecuted({
        supabase: params.supabase,
        empresaId: params.empresaId,
        campaignId: params.campaignId,
        recipientId: params.recipientId,
        contactId: params.contactId,
        conversationId: params.conversationId,
        buttonId: logicalButtonId,
        actionType: "start_flow",
        flowCode: fc,
        startNodeCode: nodeCode,
        waMessageId: params.waMessageId ?? null,
        detail: { flow_engine_ok: sent.ok },
      });

      console.info(LOG_EX, {
        empresa_id: params.empresaId,
        campaign_id: params.campaignId,
        recipient_id: params.recipientId,
        contact_id: params.contactId,
        button_id: logicalButtonId,
        action_type: "start_flow",
        flow_code: fc,
        start_node_code: nodeCode,
      });

      return { handled: true };
    }
  } catch (e) {
    console.warn(LOG_ER, {
      empresa_id: params.empresaId,
      campaign_id: params.campaignId,
      err: e instanceof Error ? e.message : String(e),
    });
    await recordActionError({
      supabase: params.supabase,
      empresaId: params.empresaId,
      campaignId: params.campaignId,
      recipientId: params.recipientId,
      reason: "exception",
      detail: { message: e instanceof Error ? e.message : String(e) },
    });
    return { handled: false };
  }

  return { handled: false };
}

/**
 * Compatibilidad: resuelve recipient + ejecuta (sin pasar por mark). Preferir mark + execute en webhooks.
 */
export async function tryHandleCampaignButtonAction(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  channelId: string;
  conversationId: string;
  contactId: string;
  inboundAtIso: string;
  waMessageId?: string | null;
  rawPayload: Record<string, unknown>;
}): Promise<{ handled: boolean }> {
  const { data: contact, error: cErr } = await params.supabase
    .from("chat_contacts")
    .select("phone_number")
    .eq("id", params.contactId)
    .eq("empresa_id", params.empresaId)
    .maybeSingle();

  if (cErr || !contact) {
    console.info(LOG_NA, { reason: "contact_not_found", empresa_id: params.empresaId });
    return { handled: false };
  }

  const phoneDigits = normalizeWaPhone((contact as { phone_number?: string }).phone_number ?? "");
  if (!phoneDigits) {
    console.info(LOG_NA, { reason: "contact_phone_empty", empresa_id: params.empresaId });
    return { handled: false };
  }

  const inboundMs = Date.parse(params.inboundAtIso);
  if (Number.isNaN(inboundMs)) {
    console.info(LOG_NA, { reason: "bad_inbound_ts", empresa_id: params.empresaId });
    return { handled: false };
  }

  const resolved = await resolveLatestCampaignRecipientForInbound({
    supabase: params.supabase,
    empresaId: params.empresaId,
    channelId: params.channelId,
    phoneDigits,
    inboundMs,
  });

  if (!resolved) {
    console.info(LOG_NA, {
      reason: "legacy_resolve_failed",
      empresa_id: params.empresaId,
      channel_id: params.channelId,
    });
    return { handled: false };
  }

  return executeCampaignButtonActionForMatchedRecipient({
    supabase: params.supabase,
    empresaId: params.empresaId,
    channelId: params.channelId,
    conversationId: params.conversationId,
    contactId: params.contactId,
    campaignId: resolved.campaign_id,
    recipientId: resolved.id,
    inboundAtIso: params.inboundAtIso,
    waMessageId: params.waMessageId,
    rawPayload: params.rawPayload,
  });
}


/** Prefijo de los botones de encuestas enviadas sin plantilla (dentro de las 24 h, por script). */
export const ENCUESTA_BUTTON_PREFIX = "encuesta_";
const ENCUESTA_GRACIAS = "¡Gracias por tu respuesta! 🙌";

/**
 * Encuesta enviada como mensaje interactivo (no campaña): al tocar un botón `encuesta_*` se agradece
 * y el bot no sigue el flujo con ese toque. Si el cliente vuelve a escribir, sigue el flujo normal.
 */
export async function responderEncuestaInteractiva(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  conversationId: string;
  buttonId: string;
}): Promise<void> {
  const ctx = await resolveOutboundTextContextFromConversationId(
    params.supabase,
    params.conversationId,
    params.empresaId
  );
  const send = await sendOutboundTextMessage(ctx, ENCUESTA_GRACIAS);
  if (!send.ok) {
    console.warn(LOG_ER, { conversation_id: params.conversationId, encuesta: params.buttonId, error: send.error ?? "send_failed" });
    return;
  }
  await persistOutgoingChatMessage(params.supabase as unknown as AppSupabaseClient, {
    conversation: { id: params.conversationId, empresa_id: params.empresaId },
    content: ENCUESTA_GRACIAS,
    messageType: "text",
    waMessageId: send.waMessageId ?? null,
    raw: { source: "encuesta_interactiva", button_id: params.buttonId },
    senderType: "system",
    automationSource: "campaign_button_action",
  });

  // Que el próximo mensaje arranque el flujo desde la bienvenida (como tras terminar una compra).
  // Excepción: si estaba por mandar el comprobante (nodo image_input), no le borramos la compra.
  const { data: conv } = await params.supabase
    .from("chat_conversations")
    .select("flow_code, flow_current_node, active_flow_session_id")
    .eq("id", params.conversationId)
    .eq("empresa_id", params.empresaId)
    .maybeSingle();
  const flowCode = (conv as { flow_code?: string | null } | null)?.flow_code ?? null;
  const nodeCode = (conv as { flow_current_node?: string | null } | null)?.flow_current_node ?? null;
  const sidEnc = (conv as { active_flow_session_id?: string | null } | null)?.active_flow_session_id ?? null;
  if (sidEnc) {
    // Compra en revisión manual sin aprobar: no se toca la sesión.
    const { data: revRow } = await params.supabase
      .from("chat_comprobante_validaciones")
      .select("estado_validacion")
      .eq("empresa_id", params.empresaId)
      .eq("conversation_id", params.conversationId)
      .eq("flow_session_id", sidEnc)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if ((revRow as { estado_validacion?: string } | null)?.estado_validacion === "revision_manual") return;
  }
  if (flowCode && nodeCode) {
    const { data: node } = await params.supabase
      .from("chat_flow_nodes")
      .select("node_type")
      .eq("empresa_id", params.empresaId)
      .eq("flow_code", flowCode)
      .eq("node_code", nodeCode)
      .maybeSingle();
    if ((node as { node_type?: string } | null)?.node_type === "image_input") return;
  }
  await markConversationActiveSessionsEnded(
    params.supabase,
    params.empresaId,
    params.conversationId,
    "abandoned",
    `encuesta:${params.buttonId}`
  );
  await params.supabase
    .from("chat_conversations")
    .update({ active_flow_session_id: null, flow_current_node: null, updated_at: new Date().toISOString() })
    .eq("id", params.conversationId)
    .eq("empresa_id", params.empresaId);
}


/** Botón "Comprar boletas" de plantillas mandadas por script (sin campaña del ERP). */
export const COMPRAR_BOLETAS_BUTTON_TEXTS = ["comprar boletas"];

export function esBotonComprarBoletas(raw: Record<string, unknown>): boolean {
  const t = (inboundButtonReplyTitle(raw) ?? inboundButtonReplyIdFromRaw(raw) ?? "").trim().toLowerCase();
  return COMPRAR_BOLETAS_BUTTON_TEXTS.includes(t.replace(/\s+/g, " "));
}

/**
 * Arranca una compra nueva salteando bienvenida y "+18": va directo al nodo que pregunta la
 * cantidad (save_as_field = cantidad) del flujo activo. El toque del cliente abre la ventana de
 * 24 h, así que el bot ya puede escribirle.
 */
export async function iniciarCompraEnNodoCantidad(params: {
  supabase: SupabaseAdmin;
  empresaId: string;
  conversationId: string;
  preferFlowCode: string | null;
  /**
   * Si viene, se manda este texto EN LUGAR del mensaje del nodo de cantidad y el nodo queda
   * marcado como enviado: la próxima respuesta del cliente (un número) se captura como cantidad.
   */
  textoEnVezDelNodo?: string;
}): Promise<boolean> {
  const nodoCantidadDe = async (flow: string): Promise<string> => {
    const { data: nodo } = await params.supabase
      .from("chat_flow_nodes")
      .select("node_code")
      .eq("empresa_id", params.empresaId)
      .eq("flow_code", flow)
      .eq("is_active", true)
      .eq("save_as_field", "cantidad")
      .order("sort_order", { ascending: true })
      .limit(1)
      .maybeSingle();
    return String((nodo as { node_code?: string } | null)?.node_code ?? "").trim();
  };
  let fc = (params.preferFlowCode ?? "").trim();
  let nodeCode = "";
  if (fc && (await isFlowKnownAndActiveInCatalog(params.supabase, params.empresaId, fc))) {
    nodeCode = await nodoCantidadDe(fc);
  }
  // El chat puede estar en un flujo sin compra (p. ej. una encuesta): usar el flujo del sorteo activo.
  if (!nodeCode) {
    const cat = await listActiveWhatsappFlowsForEmpresa(params.supabase, params.empresaId);
    const candidatos = cat.kind === "single" ? cat.allActiveCodes : [];
    for (const c of candidatos) {
      const n = await nodoCantidadDe(c);
      if (n) {
        fc = c;
        nodeCode = n;
        break;
      }
    }
    if (!nodeCode && cat.kind === "single") {
      fc = cat.flowCode;
      nodeCode = (await getFirstActiveNodeCodeForFlow(params.supabase, params.empresaId, fc)) || "inicio";
    }
  }
  if (!fc || !nodeCode) return false;

  await markConversationActiveSessionsEnded(
    params.supabase,
    params.empresaId,
    params.conversationId,
    "restarted",
    "boton_comprar_boletas"
  );
  const newSid = await insertActiveFlowSessionRow(
    params.supabase,
    params.empresaId,
    params.conversationId,
    fc
  );
  if (!newSid) return false;
  const { error: upErr } = await params.supabase
    .from("chat_conversations")
    .update({
      flow_code: fc,
      flow_current_node: nodeCode,
      flow_status: "bot",
      human_taken_over: false,
      active_flow_session_id: newSid,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.conversationId)
    .eq("empresa_id", params.empresaId);
  if (upErr) return false;
  await params.supabase.from("chat_flow_events").insert({
    empresa_id: params.empresaId,
    conversation_id: params.conversationId,
    flow_code: fc,
    node_code: nodeCode,
    flow_session_id: newSid,
    event_type: FLOW_POINTER_RESET_EVENT,
    payload: { trigger: "boton_comprar_boletas", flow_session_id: newSid },
  });
  const texto = (params.textoEnVezDelNodo ?? "").trim();
  if (texto) {
    const ctx = await resolveOutboundTextContextFromConversationId(
      params.supabase,
      params.conversationId,
      params.empresaId
    );
    const send = await sendOutboundTextMessage(ctx, texto.slice(0, 4096));
    if (!send.ok) return false;
    await persistOutgoingChatMessage(params.supabase as unknown as AppSupabaseClient, {
      conversation: { id: params.conversationId, empresa_id: params.empresaId },
      content: texto.slice(0, 4096),
      messageType: "text",
      waMessageId: send.waMessageId ?? null,
      raw: { source: "boton_compra_vip", node_code: nodeCode },
      senderType: "system",
      automationSource: "flow_engine",
    });
    await params.supabase.from("chat_flow_events").insert({
      empresa_id: params.empresaId,
      conversation_id: params.conversationId,
      flow_code: fc,
      node_code: nodeCode,
      flow_session_id: newSid,
      event_type: "node_sent",
      payload: { trigger: "boton_compra_vip", texto_personalizado: true },
    });
    return true;
  }
  const engine = createFlowEngine({ supabase: params.supabase });
  const sent = await engine.sendCurrentFlowNode({ conversationId: params.conversationId });
  return sent.ok;
}

/** Botones del mensaje VIP del Subaru (mandado por script): id `vip_subaru_*`. */
export const VIP_SUBARU_BUTTON_PREFIX = "vip_subaru_";
export const VIP_SUBARU_TEXTO = `🔐 ¡TU ACCESO VIP YA ESTÁ ACTIVO!

🏆 MEVO TEMARIO PREMIUM

🚘 1 Subaru.
💵 1 premio de Gs. 3.000.000.
💵 2 premios de Gs. 2.000.000 c/u.
💵 6 premios de Gs. 500.000 c/u.

🔥 ¡Todo por 100mil’i!

🚨 Solo 2.000 lugares, sin ampliación. ¡Aprovechá tu prioridad antes de que se habilite al público!

¿Cuántos números te preparo? 👀`;
