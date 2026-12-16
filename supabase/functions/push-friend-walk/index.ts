// push-friend-walk — серверный пуш «друг вышел гулять» (docs/SERVER-PUSH-PLAN.md).
//
// Два режима:
//  1) { actor_id } — зовёт триггер на INSERT в active_walks (через pg_net).
//     Вся логика «можно ли слать и кому» живёт в SQL-функции
//     push_claim_friend_walk (service_role): тихие часы, прогулка реально видима,
//     не чаще раза в 3 часа, только принятые друзья без блокировок, выключатель
//     у получателя. Поэтому посторонний вызов с чужим actor_id ничего лишнего
//     не отправит: максимум — тот же самый пуш, который и так ушёл бы.
//  2) { test: true } — вошедший пользователь шлёт тестовый пуш САМ СЕБЕ
//     (кнопка в DevPanel). Возвращает ответ сервиса доставки — для диагностики.
//
// В пуше НЕТ координат и места — только факт прогулки.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY подставляет среда Supabase.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const EXPO_SEND = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPTS = "https://exp.host/--/api/v2/push/getReceipts";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Lang = "he" | "en" | "ru";
interface Recipient { token: string; lang: Lang; actor_name: string | null; dog_name: string | null }
interface Message { to: string; title: string; body: string; sound: string; channelId: string; data: Record<string, string> }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function clip(s: string | null, max: number): string | null {
  if (!s) return null;
  const t = s.trim();
  return t ? t.slice(0, max) : null;
}

function friendWalkText(lang: Lang, name: string | null, dog: string | null): { title: string; body: string } {
  if (lang === "ru") {
    const who = name ?? "Друг";
    return { title: `🐾 ${dog ?? who} на прогулке`, body: `${who} сейчас гуляет — присоединишься?` };
  }
  if (lang === "en") {
    const who = name ?? "A friend";
    return { title: `🐾 ${dog ?? who} is out for a walk`, body: `${who} is walking right now — want to join?` };
  }
  const who = name ?? "חבר";
  return { title: `🐾 ${dog ?? who} בטיול`, body: `${who} בטיול עכשיו — מצטרפים?` };
}

function testText(lang: Lang): { title: string; body: string } {
  if (lang === "ru") return { title: "🐾 Тест серверного пуша", body: "Если ты это видишь — доставка с сервера работает." };
  if (lang === "en") return { title: "🐾 Server push test", body: "If you see this, server delivery works." };
  return { title: "🐾 בדיקת התראה מהשרת", body: "אם רואים את זה — המשלוח מהשרת עובד." };
}

function build(to: string, t: { title: string; body: string }, kind: string): Message {
  return { to, title: t.title, body: t.body, sound: "afkaf_notify.wav", channelId: "afkaf-ch-notify", data: { kind } };
}

// Шлёт пачками до 100. Возвращает билеты в порядке сообщений.
async function sendAll(messages: Message[]): Promise<any[]> {
  const tickets: any[] = [];
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    try {
      const res = await fetch(EXPO_SEND, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(chunk),
      });
      const out = await res.json();
      const data = Array.isArray(out?.data) ? out.data : [];
      for (let j = 0; j < chunk.length; j++) tickets.push(data[j] ?? { status: "error", message: `http ${res.status}` });
    } catch (e) {
      for (let j = 0; j < chunk.length; j++) tickets.push({ status: "error", message: String(e).slice(0, 120) });
    }
  }
  return tickets;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: any = null;
  try { body = await req.json(); } catch { return json({ error: "Bad JSON" }, 400); }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Токен мёртв (приложение удалено и т.п.) — убрать из базы.
  async function dropDead(messages: Message[], tickets: any[]): Promise<number> {
    const dead = messages.filter((_, i) => tickets[i]?.details?.error === "DeviceNotRegistered").map((m) => m.to);
    if (dead.length) await admin.from("push_tokens").delete().in("token", dead);
    return dead.length;
  }

  try {
    // ── Режим 2: тест самому себе ──────────────────────────────────────────
    if (body?.test === true) {
      const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      const { data: u, error: uErr } = await admin.auth.getUser(jwt);
      if (uErr || !u?.user) return json({ error: "Not signed in" }, 401);

      const { data: rows } = await admin.from("push_tokens").select("token, lang").eq("user_id", u.user.id);
      if (!rows?.length) return json({ ok: false, reason: "no_token" });

      const messages = rows.map((r: any) => build(r.token, testText(r.lang as Lang), "test"));
      const tickets = await sendAll(messages);
      await dropDead(messages, tickets);

      // Квитанции: сервис доставки отвечает не сразу — ждём пару секунд.
      const ids = tickets.filter((t) => t?.status === "ok" && t.id).map((t) => t.id);
      let receipts: unknown = null;
      if (ids.length) {
        await new Promise((r) => setTimeout(r, 4000));
        try {
          const res = await fetch(EXPO_RECEIPTS, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ ids }),
          });
          receipts = (await res.json())?.data ?? null;
        } catch { /* диагностика необязательна */ }
      }
      return json({
        ok: tickets.every((t) => t?.status === "ok"),
        tickets: tickets.map((t) => ({ status: t?.status, message: t?.message, error: t?.details?.error })),
        receipts,
      });
    }

    // ── Режим 1: друг вышел гулять ─────────────────────────────────────────
    const actor = typeof body?.actor_id === "string" ? body.actor_id : "";
    if (!UUID_RE.test(actor)) return json({ error: "Bad actor_id" }, 400);

    const { data, error } = await admin.rpc("push_claim_friend_walk", { p_actor: actor });
    if (error) {
      console.error("claim failed:", error.message);
      return json({ sent: 0 });
    }
    const recipients = (data ?? []) as Recipient[];
    if (!recipients.length) return json({ sent: 0 });

    const messages = recipients.map((r) =>
      build(r.token, friendWalkText(r.lang, clip(r.actor_name, 24), clip(r.dog_name, 24)), "friend_walk")
    );
    const tickets = await sendAll(messages);
    const dropped = await dropDead(messages, tickets);
    const sent = tickets.filter((t) => t?.status === "ok").length;
    const failed = tickets.filter((t) => t?.status !== "ok").map((t) => t?.details?.error ?? t?.message);
    if (failed.length) console.error("push errors:", JSON.stringify(failed).slice(0, 500));
    return json({ sent, dropped });
  } catch (e) {
    console.error("push-friend-walk failed:", String(e).slice(0, 300));
    return json({ sent: 0 });
  }
});
