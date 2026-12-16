import { ensureSchema, json, clientIp, sameOrigin, validDate, validTime, depositFor, priceForTimes, INCLUDED_MINUTES } from "../_shared/lib.js";

function clean(v, max) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return json({ ok: false }, 403);
  if (!env.DB) return json({ ok: false, error: "unavailable" }, 500);

  let b;
  try {
    b = await request.json();
  } catch {
    return json({ ok: false }, 400);
  }

  const token = String(b.t || "");
  if (token.length < 20 || token.length > 64) return json({ ok: false, error: "not found" }, 404);
  if (b.agree !== true) return json({ ok: false, error: "Please tick the box to agree to sign electronically." }, 400);

  const typed = clean(b.typed_name, 200);
  const phone = clean(b.phone, 40);
  const onsiteName = clean(b.onsite_name, 200);
  const onsitePhone = clean(b.onsite_phone, 40);
  const social = String(b.social || "");
  let ig = clean(b.ig, 60).replace(/^@+/, "");

  if (typed.length < 2) return json({ ok: false, error: "Type your full name to sign." }, 400);
  if (phone.replace(/\D/g, "").length < 7) return json({ ok: false, error: "Enter a phone number." }, 400);
  if (!onsiteName || onsitePhone.replace(/\D/g, "").length < 7) return json({ ok: false, error: "Enter an on-site contact name and phone." }, 400);
  if (!["tag", "post", "none"].includes(social)) return json({ ok: false, error: "Choose a photo and video option." }, 400);
  if (social === "tag" && !ig) return json({ ok: false, error: "Enter your Instagram handle, or choose another option." }, 400);
  if (social !== "tag") ig = "";

  await ensureSchema(env.DB);
  const c = await env.DB.prepare("SELECT * FROM contracts WHERE token = ?").bind(token).first();
  if (!c) return json({ ok: false, error: "not found" }, 404);
  if (c.status === "signed") return json({ ok: false, error: "This agreement is already signed." }, 409);
  if (c.status !== "sent") return json({ ok: false, error: "This agreement is no longer active." }, 409);

  // Anything Joshua left blank is filled in here by the client.
  let event_date = c.event_date, start_time = c.start_time, end_time = c.end_time, venue = c.venue;
  if (!event_date) {
    event_date = String(b.event_date || "");
    if (!validDate(event_date)) return json({ ok: false, error: "Enter the event date." }, 400);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    if (event_date < today) return json({ ok: false, error: "That date has already passed. Check the event date." }, 400);
  }
  if (!start_time) {
    start_time = String(b.start_time || "");
    if (!validTime(start_time)) return json({ ok: false, error: "Enter the start time." }, 400);
  }
  if (!end_time) {
    end_time = String(b.end_time || "");
    if (!validTime(end_time)) return json({ ok: false, error: "Enter the end time." }, 400);
  }
  if (!venue) {
    venue = clean(b.venue, 500);
    if (!venue) return json({ ok: false, error: "Enter the venue name and address." }, 400);
  }

  // When the client's times set the fee, the server works it out. The client must have agreed to this exact total.
  let fee_cents = c.fee_cents, deposit_cents = c.deposit_cents;
  if (c.auto_price && INCLUDED_MINUTES[c.experience]) {
    const base = c.base_fee_cents == null ? c.fee_cents : c.base_fee_cents;
    const r = priceForTimes(c.experience, base, c.overtime_cents || 0, start_time, end_time);
    if (!r || r.error) return json({ ok: false, error: (r && r.error) || "Check your start and end times." }, 400);
    fee_cents = r.feeCents;
    deposit_cents = depositFor(fee_cents);
    if (Number(b.expected_fee_cents) !== fee_cents) {
      return json({ ok: false, error: "The total fee changed. Please check the amounts above, then sign again.", fee_cents, deposit_cents }, 409);
    }
  }

  const now = Date.now();
  const res = await env.DB
    .prepare(
      `UPDATE contracts SET status = 'signed', signed_at = ?, signed_name = ?, signed_ip = ?, signed_ua = ?,
         client_phone = ?, onsite_name = ?, onsite_phone = ?, social_choice = ?, ig_handle = ?,
         event_date = ?, start_time = ?, end_time = ?, venue = ?, fee_cents = ?, deposit_cents = ?
       WHERE token = ? AND status = 'sent'`
    )
    .bind(now, typed, clientIp(request), clean(request.headers.get("User-Agent"), 300), phone, onsiteName, onsitePhone, social, ig,
      event_date, start_time, end_time, venue, fee_cents, deposit_cents, token)
    .run();
  if (!res.meta || res.meta.changes !== 1) return json({ ok: false, error: "This agreement is already signed." }, 409);

  await env.DB
    .prepare("UPDATE inquiries SET status = 'signed', updated_at = ? WHERE id = ? AND status != 'booked'")
    .bind(now, c.inquiry_id)
    .run();

  return json({ ok: true, event_date, start_time, end_time, venue, fee_cents, deposit_cents });
}
