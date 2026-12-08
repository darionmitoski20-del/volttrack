// VoltTrack — plan-ai edge function
//
// Reads electrical drawing sets with AI.
//   action "start"     (owner)  : sends the plan PDF to the AI in the background and
//                                 stores a running report row (plan_ai_pages, page 0)
//   action "poll"      (member) : checks the background job and saves the finished report
//   action "ask"       (member) : asks a question about the plan (background)
//   action "poll_ask"  (member) : checks a question and saves the answer
//   action "parse_receipt" (member): reads a store receipt photo / PDF into material lines
//   action "vehicle_scan"  (member): reads a vehicle document, shop receipt, fuel receipt or odometer photo (cheap model)
//   no action, images  (owner)  : reads legend / schedule page images (returns JSON)
//
// Deploy via the Supabase Dashboard: Edge Functions -> plan-ai -> Code -> paste -> Deploy.
// "Verify JWT with legacy secret" must be OFF (this function checks the user itself).
//
// Secrets (Edge Functions -> Secrets), at least one key:
//   OPENAI_API_KEY      - platform.openai.com (runs in the background, best for big PDFs)
//   ANTHROPIC_API_KEY   - console.anthropic.com
//   AI_PROVIDER         - optional, "openai" or "anthropic" when both keys are set
//   OPENAI_MODEL        - optional, tried first
//   ANTHROPIC_MODEL     - optional, default claude-opus-5-5
//   PLAN_AI_DAILY       - optional, plan reports per company per 24 h (default 20)
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are injected automatically.

import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const OPENAI_KEY = Deno.env.get('OPENAI_API_KEY') ?? '';
const ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
const PROVIDER = Deno.env.get('AI_PROVIDER') ?? (OPENAI_KEY ? 'openai' : ANTHROPIC_KEY ? 'anthropic' : '');
// Strongest first; a model the account cannot use is skipped.
const OPENAI_MODELS = [Deno.env.get('OPENAI_MODEL'), 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-5', 'gpt-4.1']
  .filter(Boolean) as string[];
const CLAUDE_MODEL = Deno.env.get('ANTHROPIC_MODEL') ?? 'claude-opus-5-5';
// Models the owner may pick when reading a plan (to compare quality and price).
const PICKABLE = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
const DAILY = Number(Deno.env.get('PLAN_AI_DAILY') ?? '20');
const DAILY_Q = 60;
const MAX_PDF = 32 * 1024 * 1024; // OpenAI / Claude file limit

const REPORT_PROMPT = `You are a senior US electrical estimator working for an ELECTRICAL contractor. The attached file
(or text) is ONE construction drawing set. Read EVERY sheet. Electrical work is the priority and must be complete and exact;
other trades (mechanical, plumbing, etc.) are listed separately. Return ONLY a JSON object, in English, with exactly this shape
(use [] or null when something is not in the set; never invent data; prefix uncertain item names with "~"):

{
  "project": { "name": "", "address": "", "owner": "", "architect": "", "engineer": "", "issue_date": "" },
  "scope": "2-3 short sentences: the electrical work",
  "sheets": [ { "number": "E.2.0", "title": "", "discipline": "Electrical" } ],
  "electrical": {
    "floors": [ { "name": "First floor",
                  "totals": [ { "category": "Lighting | Switches & controls | Receptacles | Data & low voltage | Equipment & connections | Other",
                                "item": "short name, e.g. Duplex receptacle 20A TR", "count": 10 } ],
                  "rooms": [ { "room": "117 BOE Office", "items": [ { "item": "", "count": 1 } ] } ] } ],
    "lighting": [ { "type": "A", "description": "short", "manufacturer": "", "catalog": "", "watts": "", "mounting": "", "count": 0, "emergency_count": 0 } ],
    "panels": [ { "name": "", "status": "new | existing | modified", "voltage": "", "main": "", "location": "", "fed_from": "", "feeder": "",
                  "circuits": [ { "ckt": "", "description": "", "breaker": "", "wire": "" } ] } ],
    "materials": [ { "category": "Boxes | Plates | Devices | Fixtures | Wire | Conduit | Fittings | Breakers & panels | Supports | Other",
                     "item": "", "quantity": 0, "unit": "ea | ft", "basis": "short" } ],
    "demolition": [ "short" ],
    "install": [ { "symbol": "tag as drawn in the legend, e.g. GFI, S3, OS, A", "device": "short name, e.g. Duplex receptacle 20A TR",
                   "category": "Lighting | Switches & controls | Receptacles | Data & low voltage | Equipment & connections | Other",
                   "count": 0, "mount_height": "e.g. 18\" AFF, 48\" AFF to top of box, Ceiling; null when the drawings do not say",
                   "spec": "short: amps, TR/WR/GFCI, color, plate, box / mud ring, cover", "source": "where it was read, e.g. E-001 general note 1, legend, fixture schedule" } ],
    "general_notes": [ "each general / device note that gives a mounting height or a device spec, as written, with its sheet, e.g. E-001 #1: ALL RECEPTACLES 18\" AFF U.N.O." ]
  },
  "fire_alarm": { "summary": "", "floors": [ { "name": "", "devices": [ { "item": "", "count": 0 } ] } ], "notes": [ "short" ] },
  "other_trades": [ { "name": "Mechanical | Plumbing | Architectural | ...", "summary": "1-2 sentences",
                      "equipment": [ { "tag": "AC-1", "description": "", "location": "", "power": "what the electrician must provide, e.g. 30AS/15AT/2P disconnect, RLP-30,32; or 'not shown on E sheets'" } ],
                      "notes": [ "short" ] } ],
  "risks": [ "short" ],
  "rfi": [ "ready-to-send question" ],
  "changes": [ "short" ]
}

Rules: count only NEW electrical work shown on floor plans (not legends, schedules, existing-to-remain or demolition).
Count every floor separately and every room on it. Low voltage / data belongs to electrical and is as important as power:
read the low-voltage / communication / data / audio legend first and use it on every low-voltage plan (often E4.xx or T sheets).
Data outlets are often small triangles (hollow = data outlet, half-filled = telephone/wall data outlet) with a number next to
them = number of ports/cables; count every triangle and also sum the ports (put "ports: N" in the item name, e.g.
"Data outlet (18\" AFF) - 2 ports"). Also count WAP, PA speakers/clocks (SP), door holders (DH), panic buttons (EPB),
cameras, card readers, intercom, TV/AV outlets, floor boxes. Put all of them in the "Data & low voltage" category, per room. Mechanical and plumbing
equipment that needs power is listed under other_trades with what the electrician must provide; flag equipment on M/P sheets
that has no electrical connection on the E sheets. Keep texts short. Panels: every circuit in the schedules.
"install": one row per device type in the symbol legends (power, lighting, switches, low voltage, equipment), count = all new ones in the set.
Read mounting heights and specs ONLY from the legends, general notes, device notes, details and schedules (also heights written next to a symbol,
like "+44\"" or "48\" AFF"); when a type has a different height in some rooms (e.g. above counters) say it in mount_height. When the drawings
do not give a height, mount_height = null: never guess a standard height.`;

const IMAGE_PROMPT = `These images are tiles (left-to-right, top-to-bottom) of ONE sheet from a US electrical
construction drawing set. Read every legend, schedule and note on it and return ONLY a JSON object,
no other text, with this shape (use [] when a section is not on the sheet, never invent data):
{ "sheet": "", "legend": [ { "tag": "", "description": "" } ],
  "fixtures": [ { "type": "", "description": "", "manufacturer": "", "catalog": "", "lamp": "", "voltage": "", "watts": "", "mounting": "", "notes": "" } ],
  "panels": [ { "name": "", "voltage": "", "main": "", "location": "", "circuits": [ { "ckt": "", "description": "", "breaker": "" } ] } ],
  "notes": [ "" ] }`;

const INVITE_PROMPT = `Read this invitation to bid (email text) sent to an ELECTRICAL subcontractor in the US.
Return ONLY a JSON object, no other text, with exactly these keys (null when the email does not say it; never invent):
{ "name": "project name, short", "address": "project street address, city, state", "gc_name": "general contractor / company that sent the invite",
  "gc_contact": "contact person, email and/or phone of the GC estimator", "scope": "trade / divisions to bid, short (e.g. Div 26 Electrical + Div 27 Communications)",
  "due_at": "bid due date and time as ISO 8601 with the local US offset if known (e.g. 2026-12-04T14:00:00-05:00)",
  "walkthrough_at": "pre-bid meeting / walk-through date and time, ISO 8601 like due_at" }
If only a date is given, use 17:00 local time for due_at and 09:00 for walkthrough_at. A year that is missing is the next such date after today.`;

const PUNCH_PROMPT = `This is a PUNCH LIST (from a GC, architect or inspector) sent to an ELECTRICAL contractor in the US.
List every item the electrical contractor must fix: power, lighting, low voltage / data / AV / security, fire alarm, panels,
devices, cover plates, labels. Skip items that are clearly for other trades (paint, doors, ceilings, plumbing, HVAC, flooring);
when you are not sure, include it. Return ONLY this JSON object, no other text:
{ "items": [ {
  "text": "the item, short, as written (keep the room number in it)",
  "room": "room number or name exactly as written (e.g. \"214\", \"B105\", \"GYM\", \"CORRIDOR C2\"), or null",
  "floor": "floor / level as a number if said (\"2\"), or null",
  "device": one of "receptacle", "gfci", "data", "switch", "light", "exit", "emergency", "fire_alarm", "panel", "other", or null,
  "discipline": one of "power", "lighting", "low_voltage", "fire_alarm", "other"
} ] }
Keep the order of the list. One entry per item; split a line that names several rooms into one item per room.`;

const RECEIPT_PROMPT = `This is a store receipt or invoice (Home Depot, Lowe's, an electrical supply house, etc.) for materials bought by an
ELECTRICAL contractor in the US. Read every purchased line. Return ONLY this JSON object, no other text (null when not on the receipt; never invent):
{ "store": "store name and city/number if shown", "date": "YYYY-MM-DD", "receipt_no": "receipt / invoice / order number",
  "subtotal": 0, "tax": 0, "total": 0,
  "items": [ { "name": "clear product name: expand store abbreviations when sure (e.g. \"12-2 MC ALUM 250'\" -> \"MC cable 12/2 aluminum, 250 ft coil\")",
               "sku": "item / SKU / model number or null", "quantity": 1, "unit": one of "pcs", "ft", "box", "roll", "pack", "set",
               "unit_price": 0, "line_total": 0,
               "category": one of "Wire & cable", "Conduit", "Fittings", "Boxes", "Devices", "Lighting", "Breakers & panels", "Fasteners & supports", "Tools", "Other" } ] }
Rules: quantity = how many were bought (a coil or a box is 1 unless several); unit_price = price of one after any discount on that line;
a separate discount / coupon line is applied to the item above it, not listed as an item. Skip bag fees, card info, totals and return-policy text.
Numbers are plain numbers (no $).`;

const VEHICLE_PROMPTS: Record<string, string> = {
  document: `This is a US vehicle document photo (state registration card, insurance ID card, or inspection sticker / report). Return ONLY this JSON (null when not shown; never invent):
{ "type": "registration" | "insurance" | "inspection" | "other", "plate": "plate number", "vin": "VIN", "make_model": "e.g. Ford Transit 250", "year": 2021, "expires": "YYYY-MM-DD (the expiration / valid-through / policy end date)" }`,
  service: `These photos are from a vehicle service: a shop receipt / invoice and maybe a photo of the dashboard odometer. Return ONLY this JSON (null when not shown; never invent):
{ "shop": "shop name", "date": "YYYY-MM-DD", "work": "short summary of the work done, e.g. Oil change + filter, Brake pads front", "is_oil_change": true|false, "cost": total paid as a number, "odometer": miles as an integer (from the receipt or the odometer photo) }`,
  fuel: `This is a gas station receipt. Return ONLY this JSON (null when not shown; never invent):
{ "vendor": "station name", "date": "YYYY-MM-DD", "gallons": number, "price_per_gal": number, "total": total paid as a number }`,
  odometer: `This is a photo of a vehicle dashboard. Read the ODOMETER (total miles, not the trip meter). Return ONLY this JSON: { "odometer": integer or null }`,
};

const BEND_PROMPT = `An electrician describes a conduit bend (EMT, hand bender) in plain words, maybe in broken English or Macedonian.
Pick the bend and the numbers for a calculator. Return ONLY this JSON, no other text:
{ "type": "offset" | "stub" | "back2back" | "saddle3" | "saddle4",
  "size": "1/2\"" | "3/4\"" | "1\"" | "1-1/4\"",
  "angle": 10 | 22.5 | 30 | 45 | 60,
  "height": inches or null, "distance": inches or null, "width": inches or null, "length": inches or null,
  "summary": "one short sentence: what bend this is and why",
  "assumptions": [ "each thing you assumed, short" ],
  "question": "one short question if something needed is missing, else null" }
Pick the type like this:
- The pipe goes over/around something and then COMES BACK to the same line: a SADDLE. Round pipe in the way = saddle3; box, beam, duct, anything flat or wide = saddle4.
- The pipe moves to a NEW line and stays there (off the wall to a box, from one wall plane to another): offset, "height" = how far it moves.
Meaning: stub = 90 up the wall, "height" = stub height;
back2back = two 90s, "length" = outside to outside; saddle3 = cross a round pipe, "height" = its outside diameter, "distance" = to its center;
saddle4 = cross a wide obstacle, "height" = how high it sticks out, "width" = how wide; "distance" = from the end of the pipe to the obstacle.
All lengths in INCHES (5 feet = 60). Default size 3/4" and angle 30 (22.5 for offsets under 2"; 45 when the space is tight) when not said.
A standard 4" square box sticks out about 2-1/2" and is 4" wide - say so in assumptions when you use it. "Starts 5 feet from the end" means distance = 60.
Only ask a question when a needed number is truly missing (never ask about spacing between bends: the calculator works that out).
Example: "3/4 pipe on the wall, go around a 4 inch box that starts 5 feet from the end" ->
{"type":"saddle4","size":"3/4\"","angle":30,"height":2.5,"distance":60,"width":4,"length":null,"summary":"4-point saddle over the box and back to the wall","assumptions":["4\" square box sticks out 2-1/2\" and is 4\" wide"],"question":null}`;

const QA_PROMPT = `Answer the question about the attached electrical drawing set for an electrical contractor.
Be specific and short. Mention sheet numbers and rooms. If the drawings do not say, say so.
Answer in the same language as the question.`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function parseJson(answer: string): unknown {
  const m = answer.match(/\{[\s\S]*\}/);
  try {
    return JSON.parse(m ? m[0] : answer);
  } catch {
    return { scope: answer.slice(0, 4000) };
  }
}

function modelProblem(status: number, msg: string, code: string) {
  return status === 404 || code === 'model_not_found' ||
    (/model/i.test(msg) && /(not exist|not found|no access|do not have access|not available|unsupported|not supported)/i.test(msg));
}

// ---- OpenAI ------------------------------------------------------------------------

async function openaiUpload(blob: Blob, name: string): Promise<string> {
  const fd = new FormData();
  fd.append('purpose', 'user_data');
  fd.append('file', new File([blob], name, { type: 'application/pdf' }));
  const r = await fetch('https://api.openai.com/v1/files', { method: 'POST', headers: { Authorization: `Bearer ${OPENAI_KEY}` }, body: fd });
  const out = await r.json();
  if (!r.ok) throw new Error(`OpenAI file upload: ${out?.error?.message ?? r.status}`);
  return out.id;
}

// deno-lint-ignore no-explicit-any
async function openaiStart(content: any[], asJson: boolean, prefer?: string): Promise<{ id: string; model: string }> {
  let last = '';
  for (const model of prefer ? [prefer] : OPENAI_MODELS) {
    const body: Record<string, unknown> = {
      model,
      background: true,
      input: [{ role: 'user', content }],
      max_output_tokens: 60000,
    };
    if (asJson) body.text = { format: { type: 'json_object' } };
    const r = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await r.json();
    if (r.ok) return { id: out.id, model };
    last = out?.error?.message ?? `status ${r.status}`;
    if (!modelProblem(r.status, last, String(out?.error?.code ?? ''))) break;
  }
  throw new Error(`OpenAI: ${last}`);
}

// deno-lint-ignore no-explicit-any
async function openaiGet(id: string): Promise<any> {
  const r = await fetch(`https://api.openai.com/v1/responses/${id}`, { headers: { Authorization: `Bearer ${OPENAI_KEY}` } });
  const out = await r.json();
  if (!r.ok) throw new Error(`OpenAI: ${out?.error?.message ?? r.status}`);
  return out;
}

// deno-lint-ignore no-explicit-any
function openaiText(out: any): string {
  if (typeof out.output_text === 'string') return out.output_text;
  // deno-lint-ignore no-explicit-any
  return (out.output ?? []).flatMap((o: any) => o.content ?? []).filter((c: any) => c.type === 'output_text').map((c: any) => c.text).join('');
}

// ---- Claude (answers right away) ----------------------------------------------------

// deno-lint-ignore no-explicit-any
async function claude(content: any[], maxTokens: number): Promise<string> {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] }),
  });
  const out = await r.json();
  if (!r.ok) throw new Error(`Claude: ${out?.error?.message ?? r.status}`);
  // deno-lint-ignore no-explicit-any
  return (out.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
}

// Claude in the background: a one-request Message Batch (no time limit, half price).
// deno-lint-ignore no-explicit-any
async function claudeBatchStart(model: string, content: any[], maxTokens: number): Promise<string> {
  const r = await fetch('https://api.anthropic.com/v1/messages/batches', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ custom_id: 'plan', params: { model, max_tokens: maxTokens, messages: [{ role: 'user', content }] } }] }),
  });
  const out = await r.json();
  if (!r.ok) throw new Error(`Claude: ${out?.error?.message ?? r.status}`);
  return out.id;
}

/** null while running; text when done; throws when the request failed. */
async function claudeBatchGet(id: string): Promise<string | null> {
  const h = { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' };
  const r = await fetch(`https://api.anthropic.com/v1/messages/batches/${id}`, { headers: h });
  const out = await r.json();
  if (!r.ok) throw new Error(`Claude: ${out?.error?.message ?? r.status}`);
  if (out.processing_status !== 'ended') return null;
  const res = await fetch(out.results_url, { headers: h });
  const lines = (await res.text()).split('\n').filter(Boolean);
  for (const line of lines) {
    const item = JSON.parse(line);
    if (item.result?.type === 'succeeded') {
      // deno-lint-ignore no-explicit-any
      return (item.result.message?.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
    }
    throw new Error(`Claude: ${item.result?.error?.error?.message ?? item.result?.error?.message ?? item.result?.type ?? 'failed'}`);
  }
  throw new Error('Claude: empty result');
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}


/** The punch list file as something the AI can read: a PDF, an image or text. A saved email (.eml) gives its PDF attachment or its text. */
async function punchContent(blob: Blob, name: string, type: string): Promise<{ kind: 'pdf' | 'image' | 'text'; data: string; mime: string } | { error: string }> {
  const lower = name.toLowerCase();
  const buf = await blob.arrayBuffer();
  if (type === 'application/pdf' || lower.endsWith('.pdf')) return { kind: 'pdf', data: toBase64(buf), mime: 'application/pdf' };
  if (type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/.test(lower)) {
    const mime = type.startsWith('image/') ? type : lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : lower.endsWith('.gif') ? 'image/gif' : 'image/jpeg';
    return { kind: 'image', data: toBase64(buf), mime };
  }
  if (lower.endsWith('.msg')) return { error: 'Outlook .msg files can not be read. Save the email as PDF (Print → Save as PDF) or attach the PDF from it.' };
  if (/\.(docx?|xlsx?)$/.test(lower)) return { error: 'Word / Excel files can not be read here. Save it as PDF and upload that.' };
  const raw = new TextDecoder().decode(buf);
  if (lower.endsWith('.eml') || /^(received|from|subject|mime-version):/im.test(raw.slice(0, 2000))) {
    // a PDF attachment in the email wins
    const pdf = raw.match(/content-type:\s*application\/pdf[\s\S]*?\r?\n\r?\n([A-Za-z0-9+\/=\r\n]{200,})/i);
    if (pdf) return { kind: 'pdf', data: pdf[1].replace(/\s+/g, ''), mime: 'application/pdf' };
    const img = raw.match(/content-type:\s*(image\/(?:png|jpe?g))[\s\S]*?\r?\n\r?\n([A-Za-z0-9+\/=\r\n]{2000,})/i);
    const plain = raw.match(/content-type:\s*text\/plain[^\n]*\n(?:[^\n]+\n)*?\r?\n([\s\S]*?)(?:\r?\n--[^\n]+|$)/i);
    let text = plain ? plain[1] : raw;
    if (/content-transfer-encoding:\s*base64/i.test(plain?.[0] ?? '')) { try { text = atob(text.replace(/\s+/g, '')); } catch { /* keep */ } }
    text = text.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/<[^>]+>/g, ' ');
    if (text.trim().length < 40 && img) return { kind: 'image', data: img[2].replace(/\s+/g, ''), mime: img[1] };
    return { kind: 'text', data: text.slice(0, 60000), mime: 'text/plain' };
  }
  return { kind: 'text', data: raw.slice(0, 60000), mime: 'text/plain' };
}

// ---- handler ------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const auth = req.headers.get('Authorization') ?? '';
    const userClient = createClient(SB_URL, SB_ANON, { global: { headers: { Authorization: auth } } });
    const { data: u } = await userClient.auth.getUser();
    if (!u.user) return json({ error: 'Not signed in' }, 401);
    const admin = createClient(SB_URL, SB_SERVICE);

    const body = await req.json();
    const { company_id } = body;
    const { data: member } = await admin
      .from('company_members')
      .select('role')
      .eq('company_id', company_id)
      .eq('user_id', u.user.id)
      .eq('status', 'active')
      .maybeSingle();
    if (!member) return json({ error: 'Not a member of this company' }, 403);
    const isOwner = member.role === 'owner';
    if (!PROVIDER) return json({ error: 'No AI key is set on the server (OPENAI_API_KEY or ANTHROPIC_API_KEY)' }, 500);
    const action = body.action ?? 'images';
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    // ---------------------------------------------------------------- start a plan report
    if (action === 'start') {
      if (!isOwner) return json({ error: 'Only the owner can start AI reading' }, 403);
      const picked = typeof body.model === 'string' && PICKABLE.includes(body.model) ? body.model : null;
      const useClaude = picked ? picked.startsWith('claude') : PROVIDER === 'anthropic';
      if (useClaude && !ANTHROPIC_KEY) return json({ error: 'ANTHROPIC_API_KEY is not set on the server' }, 500);
      if (!useClaude && !OPENAI_KEY) return json({ error: 'OPENAI_API_KEY is not set on the server' }, 500);
      const { version_id, text } = body;
      const { data: v } = await admin.from('plan_versions').select('id, n, job_site_id, company_id, pdf_path, file_name').eq('id', version_id).maybeSingle();
      if (!v || v.company_id !== company_id) return json({ error: 'Plan version not found' }, 404);

      // A paid package gives N reads per calendar month; without a package the daily cap applies.
      const { data: billing } = await admin.from('company_billing').select('plan, reads_per_month, status')
        .eq('company_id', company_id).maybeSingle();
      if (billing && ['active', 'trialing'].includes(billing.status)) {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
        const { count: used } = await admin.from('plan_ai_usage').select('id', { count: 'exact', head: true })
          .eq('company_id', company_id).gte('created_at', monthStart);
        if ((used ?? 0) >= billing.reads_per_month) {
          return json({ error: `All ${billing.reads_per_month} AI reads of your plan are used this month. Upgrade the plan in Settings → Plan & billing.` }, 402);
        }
      } else {
        if (billing && !['active', 'trialing'].includes(billing.status)) {
          return json({ error: `Your plan is ${billing.status}. Update it in Settings → Plan & billing.` }, 402);
        }
        const { count } = await admin.from('plan_ai_pages').select('id', { count: 'exact', head: true })
          .eq('company_id', company_id).lte('page', 0).gte('created_at', since);
        if ((count ?? 0) >= DAILY) return json({ error: `Daily AI limit reached (${DAILY} plans). Try again tomorrow.` }, 429);
      }

      // The previous version's report, so the AI can list what changed.
      const { data: prevV } = await admin.from('plan_versions').select('id').eq('job_site_id', v.job_site_id)
        .eq('status', 'done').lt('n', v.n).order('n', { ascending: false }).limit(1).maybeSingle();
      let prevReport = '';
      if (prevV) {
        const { data: pr } = await admin.from('plan_ai_pages').select('result').eq('version_id', prevV.id).eq('page', 0).eq('status', 'done').maybeSingle();
        if (pr?.result) prevReport = JSON.stringify(pr.result).slice(0, 80000);
      }
      const prompt = REPORT_PROMPT + (prevReport
        ? `\n\nThis is a REVISION. Report of the previous version (JSON) is below. Fill "changes" with what is added, removed or different:\n${prevReport}`
        : '\n\nThis is the first version: return "changes": [].');

      // Which PDF the AI reads: the electrical subset made at upload (ai.pdf), else the stored original.
      let pdf: Blob | null = null;
      const candidates = [
        typeof body.ai_pdf_path === 'string' && body.ai_pdf_path.startsWith(`${company_id}/`) ? body.ai_pdf_path : null,
        `${company_id}/${v.job_site_id}/v${v.n}/ai.pdf`,
        v.pdf_path,
      ].filter(Boolean) as string[];
      for (const path of candidates) {
        const { data: dl } = await admin.storage.from('plans').download(path);
        if (dl && dl.size <= MAX_PDF) { pdf = dl; break; }
      }
      const planText = typeof text === 'string' ? text.slice(0, 400000) : '';
      if (!pdf && !planText) return json({ error: 'No PDF or text to read' }, 400);

      // A finished report stays until the new reading succeeds: the new job goes to page -1
      // and replaces page 0 only when it is done.
      const { data: current } = await admin.from('plan_ai_pages').select('id, status').eq('version_id', version_id).eq('page', 0).maybeSingle();
      const keepOld = current?.status === 'done';
      await admin.from('plan_ai_pages').delete().eq('version_id', version_id).eq('page', keepOld ? -1 : 0);
      if (!keepOld) await admin.from('plan_ai_pages').delete().eq('version_id', version_id).eq('page', -1);
      const row = {
        company_id, job_site_id: v.job_site_id, version_id, page: keepOld ? -1 : 0, title: 'Plan report',
        created_by: u.user.id, updated_at: new Date().toISOString(),
      };

      if (!useClaude) {
        // deno-lint-ignore no-explicit-any
        const content: any[] = [];
        let fileId: string | null = null;
        if (pdf) {
          fileId = await openaiUpload(pdf, v.file_name || 'plan.pdf');
          content.push({ type: 'input_file', file_id: fileId });
        } else {
          content.push({ type: 'input_text', text: `DRAWING SET TEXT (the PDF was too large to attach):\n${planText}` });
        }
        content.push({ type: 'input_text', text: prompt });
        const job = await openaiStart(content, true, picked ?? undefined);
        await admin.from('plan_ai_pages').insert({ ...row, status: 'running', job_id: job.id, file_id: fileId, result: { model: job.model } });
        await admin.from('plan_ai_usage').insert({ company_id, version_id, created_by: u.user.id });
        return json({ status: 'running' });
      }

      // Claude: one-request batch, read in the background.
      const model = picked ?? CLAUDE_MODEL;
      // deno-lint-ignore no-explicit-any
      const content: any[] = pdf
        ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: toBase64(await pdf.arrayBuffer()) } }]
        : [{ type: 'text', text: `DRAWING SET TEXT:\n${planText}` }];
      content.push({ type: 'text', text: prompt });
      const batchId = await claudeBatchStart(model, content, 64000);
      await admin.from('plan_ai_pages').insert({ ...row, status: 'running', job_id: `claude:${batchId}`, result: { model } });
      await admin.from('plan_ai_usage').insert({ company_id, version_id, created_by: u.user.id });
      return json({ status: 'running' });
    }

    // ---------------------------------------------------------------- check a plan report
    if (action === 'poll') {
      const { version_id } = body;
      // A re-reading in progress (page -1) is checked first; the old report (page 0) stays meanwhile.
      const { data: pending } = await admin.from('plan_ai_pages').select('*').eq('version_id', version_id).eq('page', -1)
        .eq('company_id', company_id).eq('status', 'running').maybeSingle();
      const { data: main } = pending ? { data: null } : await admin.from('plan_ai_pages').select('*').eq('version_id', version_id).eq('page', 0)
        .eq('company_id', company_id).maybeSingle();
      const row = pending ?? main;
      if (!row) return json({ status: 'none' });
      // When a re-reading finishes, it takes the old report's place.
      const promote = async () => {
        if (row.page !== -1) return;
        await admin.from('plan_ai_pages').delete().eq('version_id', version_id).eq('page', 0);
        await admin.from('plan_ai_pages').update({ page: 0 }).eq('id', row.id);
      };
      if (row.status !== 'running' || !row.job_id) return json({ status: row.status, error: row.error });
      if (row.job_id.startsWith('claude:')) {
        const model = (row.result as { model?: string })?.model ?? CLAUDE_MODEL;
        try {
          const answer = await claudeBatchGet(row.job_id.slice(7));
          if (answer === null) return json({ status: 'running' });
          const result = { ...(parseJson(answer) as object), model };
          await admin.from('plan_ai_pages').update({ status: 'done', result, updated_at: new Date().toISOString() }).eq('id', row.id);
          await promote();
          return json({ status: 'done' });
        } catch (e) {
          const err = e instanceof Error ? e.message : String(e);
          await admin.from('plan_ai_pages').update({ status: 'error', error: err, updated_at: new Date().toISOString() }).eq('id', row.id);
          return json({ status: 'error', error: err });
        }
      }
      const out = await openaiGet(row.job_id);
      if (out.status === 'completed') {
        const result = { ...(parseJson(openaiText(out)) as object), model: out.model, usage: out.usage ?? null };
        await admin.from('plan_ai_pages').update({ status: 'done', result, updated_at: new Date().toISOString() }).eq('id', row.id);
        await promote();
        return json({ status: 'done' });
      }
      if (['failed', 'cancelled', 'incomplete'].includes(out.status)) {
        const err = out.error?.message ?? out.incomplete_details?.reason ?? out.status;
        // An answer cut short can still hold a usable report.
        const partial = out.status === 'incomplete' ? openaiText(out) : '';
        await admin.from('plan_ai_pages').update({
          status: partial ? 'done' : 'error',
          error: partial ? `Report may be incomplete (${err})` : String(err),
          result: partial ? { ...(parseJson(partial) as object), model: out.model, usage: out.usage ?? null } : row.result,
          updated_at: new Date().toISOString(),
        }).eq('id', row.id);
        if (partial) await promote();
        return json({ status: partial ? 'done' : 'error', error: err });
      }
      return json({ status: 'running' });
    }

    // ---------------------------------------------------------------- what the AI readings really cost (owner)
    if (action === 'usage_report') {
      if (!isOwner) return json({ error: 'Owner only' }, 403);
      const { data: rows } = await admin.from('plan_ai_pages').select('id, version_id, job_id, status, result, created_at')
        .eq('company_id', company_id).not('job_id', 'is', null).order('created_at', { ascending: false }).limit(40);
      const { data: qs } = await admin.from('plan_ai_questions').select('id, job_id, created_at')
        .eq('company_id', company_id).not('job_id', 'is', null).order('created_at', { ascending: false }).limit(40);
      const out: unknown[] = [];
      for (const r of [...(rows ?? []).map((x) => ({ ...x, kind: 'plan' })), ...(qs ?? []).map((x) => ({ ...x, kind: 'question' }))]) {
        const id = String(r.job_id);
        // deno-lint-ignore no-explicit-any
        let usage: any = (r as { result?: { usage?: unknown } }).result?.usage ?? null;
        let model = (r as { result?: { model?: string } }).result?.model ?? null;
        if (!usage && !id.startsWith('claude:')) {
          try { const o = await openaiGet(id); usage = o.usage ?? null; model = o.model ?? model; } catch (e) { usage = { error: e instanceof Error ? e.message : String(e) }; }
        }
        let sheets: number | null = null;
        if (r.kind === 'plan' && (r as { version_id?: string }).version_id) {
          const { count } = await admin.from('plan_sheets').select('id', { count: 'exact', head: true }).eq('version_id', (r as { version_id: string }).version_id);
          sheets = count ?? null;
        }
        out.push({ kind: r.kind, created_at: r.created_at, status: (r as { status?: string }).status ?? null, model, sheets, usage });
      }
      return json({ usage: out });
    }

    // ---------------------------------------------------------------- ask about the plan
    if (action === 'ask') {
      const { version_id, question } = body;
      const q = String(question ?? '').trim().slice(0, 2000);
      if (!q) return json({ error: 'Empty question' }, 400);
      const { count } = await admin.from('plan_ai_questions').select('id', { count: 'exact', head: true })
        .eq('company_id', company_id).gte('created_at', since);
      if ((count ?? 0) >= DAILY_Q) return json({ error: `Daily question limit reached (${DAILY_Q}).` }, 429);
      const { data: rep } = await admin.from('plan_ai_pages').select('job_site_id, file_id, result').eq('version_id', version_id)
        .eq('page', 0).eq('company_id', company_id).maybeSingle();
      if (!rep) return json({ error: 'Read the plan with AI first' }, 400);
      const context = `REPORT OF THIS PLAN (JSON):\n${JSON.stringify(rep.result).slice(0, 120000)}`;
      const base = { company_id, job_site_id: rep.job_site_id, version_id, user_id: u.user.id, question: q };

      if (PROVIDER === 'openai') {
        // deno-lint-ignore no-explicit-any
        const content: any[] = [];
        if (rep.file_id) content.push({ type: 'input_file', file_id: rep.file_id });
        content.push({ type: 'input_text', text: `${QA_PROMPT}\n\n${context}\n\nQUESTION: ${q}` });
        const job = await openaiStart(content, false);
        const { data: ins } = await admin.from('plan_ai_questions').insert({ ...base, status: 'running', job_id: job.id }).select('id').single();
        return json({ id: ins?.id, status: 'running' });
      }
      const answer = await claude([{ type: 'text', text: `${QA_PROMPT}\n\n${context}\n\nQUESTION: ${q}` }], 4000);
      const { data: ins } = await admin.from('plan_ai_questions').insert({ ...base, status: 'done', answer }).select('id').single();
      return json({ id: ins?.id, status: 'done' });
    }

    if (action === 'poll_ask') {
      const { data: q } = await admin.from('plan_ai_questions').select('*').eq('id', body.question_id).eq('company_id', company_id).maybeSingle();
      if (!q) return json({ status: 'none' });
      if (q.status !== 'running' || !q.job_id || PROVIDER !== 'openai') return json({ status: q.status });
      const out = await openaiGet(q.job_id);
      if (out.status === 'completed' || out.status === 'incomplete') {
        await admin.from('plan_ai_questions').update({ status: 'done', answer: openaiText(out) || '(no answer)' }).eq('id', q.id);
        return json({ status: 'done' });
      }
      if (['failed', 'cancelled'].includes(out.status)) {
        await admin.from('plan_ai_questions').update({ status: 'error', answer: out.error?.message ?? out.status }).eq('id', q.id);
        return json({ status: 'error' });
      }
      return json({ status: 'running' });
    }

    // ---------------------------------------------------------------- bid invitation email -> bid fields
    if (action === 'parse_invite') {
      if (!isOwner) return json({ error: 'Only the owner can add bids' }, 403);
      const text = String(body.text ?? '').trim().slice(0, 20000);
      if (text.length < 20) return json({ error: 'Paste the whole invitation email' }, 400);
      const today = String(body.today ?? new Date().toISOString()).slice(0, 30);
      const prompt = `${INVITE_PROMPT}\nToday is ${today}.\n\nEMAIL:\n${text}`;
      let answer = '';
      if (PROVIDER === 'openai') {
        const job = await openaiStart([{ type: 'input_text', text: prompt }], true);
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const out = await openaiGet(job.id);
          if (out.status === 'completed' || out.status === 'incomplete') { answer = openaiText(out); break; }
          if (['failed', 'cancelled'].includes(out.status)) throw new Error(out.error?.message ?? out.status);
        }
        if (!answer) return json({ error: 'AI took too long, try again' }, 504);
      } else {
        answer = await claude([{ type: 'text', text: prompt }], 1500);
      }
      return json({ invite: parseJson(answer) });
    }

    // ---------------------------------------------------------------- punch list file / text -> items
    // ---------------------------------------------------------------- receipt photo -> material lines (any member)
    if (action === 'parse_receipt') {
      const data = String(body.data ?? '');
      const mime = String(body.mime ?? 'image/jpeg');
      if (data.length < 100) return json({ error: 'No receipt image' }, 400);
      if (data.length > 14_000_000) return json({ error: 'The receipt file is too big (10 MB max)' }, 400);
      const isPdf = mime === 'application/pdf';
      if (!isPdf && !/^image\/(png|jpe?g|webp|gif)$/.test(mime)) return json({ error: 'Use a photo (JPG, PNG) or a PDF of the receipt' }, 400);
      let answer = '';
      if (PROVIDER === 'openai') {
        // deno-lint-ignore no-explicit-any
        const content: any[] = [isPdf
          ? { type: 'input_file', filename: 'receipt.pdf', file_data: `data:application/pdf;base64,${data}` }
          : { type: 'input_image', image_url: `data:${mime};base64,${data}`, detail: 'high' }];
        content.push({ type: 'input_text', text: RECEIPT_PROMPT });
        const job = await openaiStart(content, true, Deno.env.get('RECEIPT_MODEL') || undefined);
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 2500));
          const out = await openaiGet(job.id);
          if (out.status === 'completed' || out.status === 'incomplete') { answer = openaiText(out); break; }
          if (['failed', 'cancelled'].includes(out.status)) throw new Error(out.error?.message ?? out.status);
        }
        if (!answer) return json({ error: 'AI took too long, try again' }, 504);
      } else {
        // deno-lint-ignore no-explicit-any
        const content: any[] = [isPdf
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
          : { type: 'image', source: { type: 'base64', media_type: mime, data } }];
        content.push({ type: 'text', text: RECEIPT_PROMPT });
        answer = await claude(content, 8000);
      }
      const r = parseJson(answer) as Record<string, unknown>;
      return json({ receipt: { ...r, items: Array.isArray(r.items) ? r.items : [] } });
    }

    // ---------------------------------------------------------------- vehicle document / receipt / odometer photo (cheap model)
    if (action === 'vehicle_scan') {
      const kind = String(body.kind ?? '');
      const prompt = VEHICLE_PROMPTS[kind];
      if (!prompt) return json({ error: 'Unknown scan type' }, 400);
      if (kind === 'document' && !isOwner) return json({ error: 'Only the owner can scan vehicle documents' }, 403);
      // deno-lint-ignore no-explicit-any
      const files: { data: string; mime: string }[] = (Array.isArray(body.files) ? body.files : []).slice(0, 2).map((f: any) => ({ data: String(f?.data ?? ''), mime: String(f?.mime ?? 'image/jpeg') }));
      if (!files.length || files.some((f) => f.data.length < 100)) return json({ error: 'Add a photo' }, 400);
      if (files.some((f) => f.data.length > 14_000_000)) return json({ error: 'The file is too big (10 MB max)' }, 400);
      if (files.some((f) => f.mime !== 'application/pdf' && !/^image\/(png|jpe?g|webp|gif)$/.test(f.mime))) return json({ error: 'Use a photo (JPG, PNG) or a PDF' }, 400);
      const today = new Date().toISOString().slice(0, 10);
      const text = `${prompt}\nToday is ${today}.`;
      let answer = '';
      if (PROVIDER === 'openai') {
        // deno-lint-ignore no-explicit-any
        const content: any[] = files.map((f, i) => f.mime === 'application/pdf'
          ? { type: 'input_file', filename: `file${i}.pdf`, file_data: `data:application/pdf;base64,${f.data}` }
          : { type: 'input_image', image_url: `data:${f.mime};base64,${f.data}`, detail: 'high' });
        content.push({ type: 'input_text', text });
        let lastErr = '';
        const models = [Deno.env.get('VEHICLE_MODEL'), 'gpt-6.1-terra', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1-mini'];
        for (const model of models.filter(Boolean) as string[]) {
          const r = await fetch('https://api.openai.com/v1/responses', {
            method: 'POST',
            headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              model, input: [{ role: 'user', content }], text: { format: { type: 'json_object' } },
              ...(/^gpt-5/.test(model) ? { reasoning: { effort: 'minimal' } } : {}),
            }),
          });
          const out = await r.json().catch(() => ({}));
          if (r.ok) { answer = openaiText(out); break; }
          lastErr = out?.error?.message ?? `HTTP ${r.status}`;
          if (!/model|not found|does not exist|access/i.test(lastErr)) break;
        }
        if (!answer) return json({ error: lastErr || 'AI did not answer' }, 502);
      } else {
        // deno-lint-ignore no-explicit-any
        const content: any[] = files.map((f) => f.mime === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
          : { type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } });
        content.push({ type: 'text', text });
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify({ model: Deno.env.get('VEHICLE_MODEL') || 'claude-haiku-5-5', max_tokens: 600, messages: [{ role: 'user', content }] }),
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: out?.error?.message ?? `HTTP ${r.status}` }, 502);
        answer = (out.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
      }
      return json({ scan: parseJson(answer) });
    }

    // ---------------------------------------------------------------- conduit bend described in words -> calculator inputs (cheapest model)
    if (action === 'bend') {
      const text = String(body.text ?? '').trim().slice(0, 2000);
      const img = typeof body.image === 'string' && body.image.length > 100 ? body.image : '';
      const imgMime = /^image\/(png|jpe?g|webp)$/.test(String(body.mime ?? '')) ? String(body.mime) : 'image/jpeg';
      if (img.length > 8_000_000) return json({ error: 'The photo is too big' }, 400);
      if (text.length < 4 && !img) return json({ error: 'Describe the bend or add a photo' }, 400);
      const photoNote = img ? `\n\nA PHOTO of the spot is attached. Use it to see what is in the way (box, pipe, beam, duct, corner) and pick the type and a sensible angle.
Read measurements from the photo ONLY from a tape measure or ruler you can clearly see; never estimate inches by eye. Any number you could not read or was not written goes to "question" (ask for the most important one).` : '';
      const prompt = `${BEND_PROMPT}${photoNote}\n\nThe electrician wrote:\n<<${text || '(nothing, only the photo)'}>>`;
      let answer = '';
      if (PROVIDER === 'openai') {
        let lastErr = '';
        const models = img
          ? [Deno.env.get('BEND_PHOTO_MODEL'), 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-5-mini', 'gpt-5-nano']
          : [Deno.env.get('BEND_MODEL'), 'gpt-5-nano', 'gpt-4.1-nano', 'gpt-5-mini'];
        // deno-lint-ignore no-explicit-any
        const content: any[] = [{ type: 'input_text', text: prompt }];
        if (img) content.push({ type: 'input_image', image_url: `data:${imgMime};base64,${img}`, detail: 'high' });
        for (const model of models.filter(Boolean) as string[]) {
          const r = await fetch('https://api.openai.com/v1/responses', {
            method: 'POST',
            headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              model, input: [{ role: 'user', content }], text: { format: { type: 'json_object' } },
              ...(/^gpt-5/.test(model) ? { reasoning: { effort: 'minimal' } } : {}),
            }),
          });
          const out = await r.json().catch(() => ({}));
          if (r.ok) { answer = openaiText(out); break; }
          lastErr = out?.error?.message ?? `HTTP ${r.status}`;
          if (!/model|not found|does not exist|access/i.test(lastErr)) break;
        }
        if (!answer) return json({ error: lastErr || 'AI did not answer' }, 502);
      } else {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify({
            model: img ? (Deno.env.get('BEND_PHOTO_MODEL') || 'claude-sonnet-5-5') : (Deno.env.get('BEND_MODEL') || 'claude-haiku-5-5'), max_tokens: 700,
            messages: [{ role: 'user', content: img ? [{ type: 'image', source: { type: 'base64', media_type: imgMime, data: img } }, { type: 'text', text: prompt }] : prompt }],
          }),
        });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: out?.error?.message ?? `HTTP ${r.status}` }, 502);
        answer = (out.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
      }
      return json({ bend: parseJson(answer) });
    }

    if (action === 'parse_punch') {
      if (!isOwner) return json({ error: 'Only the owner can read punch lists with AI' }, 403);
      const { data: pl } = await admin.from('punch_lists').select('id, company_id, file_path, file_name, file_type').eq('id', body.punch_list_id).maybeSingle();
      if (!pl || pl.company_id !== company_id) return json({ error: 'Punch list not found' }, 404);
      const pasted = String(body.text ?? '').trim();
      let src: { kind: 'pdf' | 'image' | 'text'; data: string; mime: string };
      if (pasted.length >= 10) src = { kind: 'text', data: pasted.slice(0, 60000), mime: 'text/plain' };
      else {
        if (!pl.file_path) return json({ error: 'This punch list has no file. Paste the email text instead.' }, 400);
        const { data: blob, error: dlErr } = await admin.storage.from('plans').download(pl.file_path);
        if (dlErr || !blob) return json({ error: 'Could not open the punch list file' }, 500);
        if (blob.size > MAX_PDF) return json({ error: 'The file is too big for AI (32 MB max)' }, 400);
        const c = await punchContent(blob, pl.file_name ?? '', pl.file_type ?? '');
        if ('error' in c) return json({ error: c.error }, 400);
        src = c;
      }
      let answer = '';
      if (PROVIDER === 'openai') {
        // deno-lint-ignore no-explicit-any
        const content: any[] = [];
        if (src.kind === 'pdf') content.push({ type: 'input_file', filename: pl.file_name || 'punch.pdf', file_data: `data:application/pdf;base64,${src.data}` });
        else if (src.kind === 'image') content.push({ type: 'input_image', image_url: `data:${src.mime};base64,${src.data}`, detail: 'high' });
        else content.push({ type: 'input_text', text: `PUNCH LIST:\n${src.data}` });
        content.push({ type: 'input_text', text: PUNCH_PROMPT });
        const job = await openaiStart(content, true);
        for (let i = 0; i < 45; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          const out = await openaiGet(job.id);
          if (out.status === 'completed' || out.status === 'incomplete') { answer = openaiText(out); break; }
          if (['failed', 'cancelled'].includes(out.status)) throw new Error(out.error?.message ?? out.status);
        }
        if (!answer) return json({ error: 'AI took too long, try again' }, 504);
      } else {
        // deno-lint-ignore no-explicit-any
        const content: any[] = src.kind === 'pdf'
          ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: src.data } }]
          : src.kind === 'image'
            ? [{ type: 'image', source: { type: 'base64', media_type: src.mime, data: src.data } }]
            : [{ type: 'text', text: `PUNCH LIST:\n${src.data}` }];
        content.push({ type: 'text', text: PUNCH_PROMPT });
        answer = await claude(content, 16000);
      }
      // deno-lint-ignore no-explicit-any
      const parsed = parseJson(answer) as any;
      return json({ items: Array.isArray(parsed?.items) ? parsed.items : [] });
    }

    // ---------------------------------------------------------------- legend / schedule images
    if (!isOwner) return json({ error: 'Only the owner can use AI reading' }, 403);
    const { images } = body;
    if (!Array.isArray(images) || images.length < 1 || images.length > 8) return json({ error: 'Send 1 to 8 images' }, 400);
    const { count } = await admin.from('plan_ai_pages').select('id', { count: 'exact', head: true })
      .eq('company_id', company_id).gte('created_at', since);
    if ((count ?? 0) >= DAILY * 3) return json({ error: 'Daily AI limit reached. Try again tomorrow.' }, 429);
    let answer = '';
    if (PROVIDER === 'openai') {
      const content = [
        ...images.map((b: string) => ({ type: 'input_image', image_url: `data:image/jpeg;base64,${b}`, detail: 'high' })),
        { type: 'input_text', text: IMAGE_PROMPT },
      ];
      const job = await openaiStart(content, true);
      // Small request: wait for it here (up to ~2 minutes).
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const out = await openaiGet(job.id);
        if (out.status === 'completed' || out.status === 'incomplete') { answer = openaiText(out); break; }
        if (['failed', 'cancelled'].includes(out.status)) throw new Error(out.error?.message ?? out.status);
      }
      if (!answer) return json({ error: 'AI took too long, try fewer pages' }, 504);
    } else {
      answer = await claude([
        ...images.map((b: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b } })),
        { type: 'text', text: IMAGE_PROMPT },
      ], 16000);
    }
    return json({ result: parseJson(answer) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
