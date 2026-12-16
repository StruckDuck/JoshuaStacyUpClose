import { ensureSchema, json, isAuthed, sameOrigin, newToken } from "../../_shared/lib.js";

// Every price is optional. A blank price is stored as NULL, never as $0.
const FIELDS = [
  ["rounds_base", "rounds_base_cents"],
  ["rounds_extra", "rounds_extra_cents"],
  ["station_base", "station_base_cents"],
  ["station_extra", "station_extra_cents"],
  ["show_flat", "show_flat_cents"],
  ["cocktail_base", "cocktail_base_cents"],
  ["cocktail_extra", "cocktail_extra_cents"],
];

function dollars(c) {
  return c === null || c === undefined ? null : c / 100;
}

function view(r) {
  const out = { id: r.id, name: r.name };
  for (const [key, col] of FIELDS) out[key] = dollars(r[col]);
  return out;
}

async function list(env) {
  const { results } = await env.DB.prepare("SELECT * FROM price_profiles2 ORDER BY lower(name)").all();
  return (results || []).map(view);
}

export async function onRequestGet({ request, env }) {
  if (!(await isAuthed(request, env))) return json({ ok: false }, 401);
  if (!env.DB) return json({ ok: false, error: "storage not set up" }, 500);
  await ensureSchema(env.DB);
  return json({ ok: true, profiles: await list(env) });
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return json({ ok: false }, 403);
  if (!(await isAuthed(request, env))) return json({ ok: false }, 401);
  if (!env.DB) return json({ ok: false, error: "storage not set up" }, 500);

  let b;
  try {
    b = await request.json();
  } catch {
    return json({ ok: false }, 400);
  }
  await ensureSchema(env.DB);

  if (b.action === "delete") {
    await env.DB.prepare("DELETE FROM price_profiles2 WHERE id = ?").bind(String(b.id || "")).run();
    return json({ ok: true, profiles: await list(env) });
  }

  if (b.action !== "save") return json({ ok: false }, 400);

  const name = String(b.name == null ? "" : b.name).trim().slice(0, 60);
  if (!name) return json({ ok: false, error: "Give the profile a name." }, 400);

  const cents = {};
  let any = false;
  for (const [key, col] of FIELDS) {
    const raw = b[key];
    if (raw === null || raw === undefined || raw === "") {
      cents[col] = null;
      continue;
    }
    const n = Number(raw);
    if (!isFinite(n) || n < 0 || n > 50000) return json({ ok: false, error: "Check the prices. Each one needs to be a number, or left blank." }, 400);
    cents[col] = Math.round(n * 100);
    any = true;
  }
  if (!any) return json({ ok: false, error: "Fill in at least one price." }, 400);

  const dup = await env.DB
    .prepare("SELECT id FROM price_profiles2 WHERE lower(name) = lower(?) AND id != ?")
    .bind(name, String(b.id || ""))
    .first();
  if (dup) return json({ ok: false, error: "A profile with that name already exists." }, 409);

  const now = Date.now();
  let id = String(b.id || "");
  const existing = id ? await env.DB.prepare("SELECT id FROM price_profiles2 WHERE id = ?").bind(id).first() : null;
  const vals = FIELDS.map(([, col]) => cents[col]);
  if (existing) {
    await env.DB
      .prepare(
        `UPDATE price_profiles2 SET name = ?, ${FIELDS.map(([, col]) => col + " = ?").join(", ")}, updated_at = ? WHERE id = ?`
      )
      .bind(name, ...vals, now, id)
      .run();
  } else {
    id = newToken().slice(0, 16);
    await env.DB
      .prepare(
        `INSERT INTO price_profiles2 (id, name, ${FIELDS.map(([, col]) => col).join(", ")}, created_at, updated_at)
         VALUES (?, ?, ${FIELDS.map(() => "?").join(", ")}, ?, ?)`
      )
      .bind(id, name, ...vals, now, now)
      .run();
  }
  return json({ ok: true, id, profiles: await list(env) });
}
